"""Translate the game's existing address plan into single-node Proxmox guests."""

import ipaddress
import re
from pathlib import Path

import render

from .template import validate_image

ROLES = ("router", "vpn", "forcad", "vulnbox")
MAX_VMID = 999_999_999


def validate(settings, team_count):
    if not isinstance(settings, dict) or type(settings.get("enabled")) is not bool:
        raise ValueError("proxmox.enabled must be a boolean")
    if settings == {"enabled": False}:
        return
    render.exact_keys(
        settings,
        (
            "enabled",
            "deployment",
            "template_id",
            "storage",
            "snippet_storage",
            "operator_keys_file",
            "parallel",
            "clone_mode",
            "image",
            "image_sha512",
            "wan_bridge",
            "vpn_bridge",
            "forcad_bridge",
            *ROLES,
        ),
        "proxmox",
    )
    for key in ("deployment", "storage", "snippet_storage"):
        if not isinstance(settings[key], str) or not re.fullmatch(
            r"[a-zA-Z][a-zA-Z0-9_-]{0,30}", settings[key]
        ):
            raise ValueError(f"proxmox.{key}: invalid identifier")
    if settings["clone_mode"] not in ("full", "linked"):
        raise ValueError("proxmox.clone_mode must be full or linked")
    render.integer(settings["parallel"], 1, 32, "proxmox.parallel")
    render.integer(settings["template_id"], 100, MAX_VMID, "proxmox.template_id")
    if (
        not isinstance(settings["operator_keys_file"], str)
        or not Path(settings["operator_keys_file"]).is_absolute()
    ):
        raise ValueError(
            "proxmox.operator_keys_file must be an absolute path on the node"
        )
    validate_image(settings["image"])
    if not isinstance(settings["image_sha512"], str) or not re.fullmatch(
        r"[0-9a-fA-F]{128}", settings["image_sha512"]
    ):
        raise ValueError("proxmox.image_sha512 must be a SHA512 digest")
    ids = {settings["template_id"]}
    for role in ROLES:
        spec = settings[role]
        key = "vmid_start" if role == "vulnbox" else "vmid"
        fields = [key, "cores", "memory_mb", "disk_gb"]
        if role == "vulnbox" and isinstance(spec, dict):
            spec.setdefault("interface", "ens18")
            spec.setdefault("clone_mode", settings["clone_mode"])
            spec.setdefault("clone_modes", {})
            fields.extend(("bridge", "interface", "clone_mode", "clone_modes"))
            render.interface(spec["interface"])
            if spec["clone_mode"] not in ("full", "linked"):
                raise ValueError("proxmox.vulnbox.clone_mode must be full or linked")
        render.exact_keys(spec, fields, f"proxmox.{role}")
        count = team_count if role == "vulnbox" else 1
        render.integer(spec[key], 100, MAX_VMID - count + 1, f"proxmox.{role}.{key}")
        if role == "vulnbox":
            overrides = spec["clone_modes"]
            location = "proxmox.vulnbox.clone_modes"
            if not isinstance(overrides, dict):
                raise ValueError(f"{location} must be a mapping")
            first_vmid = spec[key]
            for vmid, mode in overrides.items():
                if (
                    not isinstance(vmid, str)
                    or not re.fullmatch(r"[1-9][0-9]{0,8}", vmid)
                    or not first_vmid <= int(vmid) < first_vmid + count
                ):
                    raise ValueError(
                        f"{location}: VMIDs must be canonical IDs in the vulnbox range"
                    )
                if mode not in ("full", "linked"):
                    raise ValueError(f"{location}[{vmid!r}] must be full or linked")
        render.integer(spec["cores"], 1, 128, f"proxmox.{role}.cores")
        render.integer(spec["memory_mb"], 512, 16_777_216, f"proxmox.{role}.memory_mb")
        render.integer(spec["disk_gb"], 8, 65536, f"proxmox.{role}.disk_gb")
        for vmid in range(spec[key], spec[key] + count):
            if vmid in ids:
                raise ValueError(f"proxmox: duplicate VMID {vmid}")
            ids.add(vmid)
    bridges = [settings[k] for k in ("wan_bridge", "vpn_bridge", "forcad_bridge")]
    bridges.append(settings["vulnbox"]["bridge"])
    if not all(
        isinstance(b, str) and re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{0,14}", b)
        for b in bridges
    ):
        raise ValueError("proxmox: invalid bridge name")
    if len(set(bridges)) != len(bridges):
        raise ValueError(
            "proxmox: use separate bridges for WAN, VPN, ForcAD and team VLANs"
        )


def _nic(name, bridge, address=None, gateway=None, *, tag=None, trunks=()):
    return {
        "name": name,
        "bridge": bridge,
        "address": address,
        "gateway": str(gateway) if gateway else None,
        "tag": tag,
        "trunks": list(trunks),
    }


def machines(config):
    settings = config["proxmox"]
    if not settings["enabled"]:
        raise ValueError("VM provisioning is disabled; set proxmox.enabled = true")
    teams = render.teams(config)
    router = config["router"]
    layout = render.network_layout(config)
    dns = config["dns_servers"]
    boxes = settings["vulnbox"]
    registry = router["registry"]
    if (
        registry["enabled"]
        and settings["router"]["disk_gb"] * 2**30 <= registry["max_size_gb"] * 10**9
    ):
        raise ValueError("proxmox.router.disk_gb must fit both the registry and the OS")
    vms = []

    def add(role, vmid, name, nics, interfaces, **extra):
        # Locally administered unicast addresses, stable across independent renders.
        for index, nic in enumerate(nics):
            mac = bytes([2]) + vmid.to_bytes(4, "big") + bytes([index])
            nic["mac"] = mac.hex(":")
        vms.append(
            {
                "role": role,
                "clone_mode": settings[role].get("clone_mode", settings["clone_mode"]),
                "vmid": vmid,
                "name": name,
                "nics": nics,
                "dns": dns,
                "interfaces": interfaces,
                "install_args": [],
                **{
                    key: settings[role][key]
                    for key in ("cores", "memory_mb", "disk_gb")
                },
                **extra,
            }
        )

    transit = layout["router_vpn"].prefixlen
    board = layout["forcad"].prefixlen
    add(
        "router",
        settings["router"]["vmid"],
        "forcad-router",
        [
            _nic(
                router["wan_interface"],
                settings["wan_bridge"],
                router["wan_address"],
                router["wan_gateway"],
            ),
            _nic(
                router["vpn_interface"],
                settings["vpn_bridge"],
                f"{layout['router_vpn_router']}/{transit}",
            ),
            _nic(
                router["forcad_interface"],
                settings["forcad_bridge"],
                f"{layout['forcad_router']}/{board}",
            ),
            _nic(
                router["team_trunk"], boxes["bridge"], trunks=[t["vlan"] for t in teams]
            ),
        ],
        render.interfaces(config, "router"),
        install_args=[
            flag
            for key, flag in (
                ("router_metrics", "--network-metrics"),
                ("game_metrics", "--game-metrics"),
            )
            if config["env"][key]
        ],
    )
    add(
        "vpn",
        settings["vpn"]["vmid"],
        "forcad-vpn",
        [
            _nic(
                config["vpn"]["interface"],
                settings["vpn_bridge"],
                f"{layout['router_vpn_vpn']}/{transit}",
                layout["router_vpn_router"],
            ),
        ],
        render.interfaces(config, "vpn"),
    )
    add(
        "forcad",
        settings["forcad"]["vmid"],
        "forcad-board",
        [
            _nic(
                config["forcad"]["interface"],
                settings["forcad_bridge"],
                f"{layout['forcad_host']}/{board}",
                layout["forcad_router"],
            ),
        ],
        render.interfaces(config, "forcad"),
    )
    box_interface = boxes["interface"]
    clone_modes = boxes["clone_modes"]
    for i, team in enumerate(teams):
        vmid = boxes["vmid_start"] + i
        address = (
            f"{team['vulnbox']}/{ipaddress.IPv4Network(team['network']).prefixlen}"
        )
        gateway = team["gateway"]
        name = f"{'npc' if team['kind'] == 'npc' else 'team'}-{team['vlan']}"
        interfaces = (
            "auto lo\niface lo inet loopback\n\n"
            f"auto {box_interface}\niface {box_interface} inet static\n"
            f"    address {address}\n    gateway {gateway}\n    dns-nameservers {' '.join(dns)}\n"
        )
        audit_identity = (
            {
                "client_name": name,
                "collector_gateway": gateway,
                "listen_port": config["audit_collector"]["listen_port"],
            }
            if config["audit_collector"]["enabled"]
            else None
        )
        extra = {
            "clone_mode": clone_modes.get(str(vmid), boxes["clone_mode"]),
            "kind": team["kind"],
            "team": team["name"],
            "mirror": f"http://{gateway}:5000" if router["registry"]["enabled"] else "",
        }
        if audit_identity is not None:
            extra["audit_identity"] = audit_identity
        add(
            "vulnbox",
            vmid,
            name,
            [
                _nic(
                    box_interface, boxes["bridge"], address, gateway, tag=team["vlan"]
                ),
            ],
            interfaces,
            **extra,
        )
    return vms
