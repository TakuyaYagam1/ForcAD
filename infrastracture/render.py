#!/usr/bin/env python3
"""Generate private host bundles and WireGuard configs without applying them."""

import argparse
import base64
import csv
import hashlib
import io
import ipaddress
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import tarfile
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FORCAD_COMPOSE_PROJECT = "forcad"
NON_PUBLIC = (
    "0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, "
    "172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, "
    "198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4, 240.0.0.0/4"
)
BOARD_TLS_DEFAULTS = {
    "enabled": False,
    "mode": "self-signed",
    "domain": "",
    "public_ports": [80, 443],
    "cert_file": "",
    "key_file": "",
}
AUDIT_COLLECTOR_SOURCE = ROOT / "audit_collector"
AUDIT_COLLECTOR_DEFAULTS = {
    "enabled": False,
    "export_dir": "/root/forcad-audit-export",
    "listen_port": 6514,
    "retention_days": 30,
    "max_size_gb": 10,
}


def exact_keys(value, names, location):
    if not isinstance(value, dict) or set(value) != set(names):
        raise ValueError(f"{location}: expected keys {', '.join(sorted(names))}")


def network_layout(config):
    settings = config["network"]
    participant_prefix = 28 if config["teams"]["members_per_team"] > 5 else 29
    parsed = {
        name: ipaddress.IPv4Network(settings[name], strict=True)
        for name in ("router_vpn", "forcad", "participant_vpn", "admin_vpn")
    }
    team_base = ipaddress.IPv4Network(settings["team_network_base"], strict=True)
    if not 29 <= parsed["router_vpn"].prefixlen <= 30:
        raise ValueError("network.router_vpn must leave two usable host addresses")
    if not 24 <= parsed["forcad"].prefixlen <= 30:
        raise ValueError("network.forcad must be between /24 and /30")
    if not 24 <= parsed["admin_vpn"].prefixlen <= 30:
        raise ValueError("network.admin_vpn must be between /24 and /30")
    if not 23 <= parsed["participant_vpn"].prefixlen <= participant_prefix:
        raise ValueError(
            f"network.participant_vpn must fit one /{participant_prefix} per team"
        )
    if team_base.prefixlen != 24:
        raise ValueError("network.team_network_base must be a /24 network")

    team_networks = []
    base_address = int(team_base.network_address)
    entries = config["teams"]["entries"]
    player_count = sum(entry.get("kind", "player") == "player" for entry in entries)
    for number in range(len(entries)):
        address = base_address + number * 256
        if address > 0xFFFFFFFF:
            raise ValueError("Team network allocation exceeds the IPv4 address space")
        team_networks.append(ipaddress.IPv4Network((address, 24)))
    all_networks = [*parsed.values(), *team_networks]
    for index, network in enumerate(all_networks):
        if any(network.overlaps(other) for other in all_networks[index + 1 :]):
            raise ValueError("Configured internal networks must not overlap")

    def first_host(network):
        return ipaddress.IPv4Address(int(network.network_address) + 1)

    def second_host(network):
        return ipaddress.IPv4Address(int(network.network_address) + 2)

    public_host = ipaddress.IPv4Address(config["env"]["public_host"])
    if public_host not in parsed["forcad"] or public_host in {
        parsed["forcad"].network_address,
        parsed["forcad"].broadcast_address,
        first_host(parsed["forcad"]),
    }:
        raise ValueError("env.public_host must be a usable host in network.forcad")
    group_size = 1 << (32 - participant_prefix)
    if parsed["participant_vpn"].num_addresses // group_size < player_count:
        raise ValueError(
            f"network.participant_vpn must provide one /{participant_prefix} per team"
        )
    participant_groups = list(
        parsed["participant_vpn"].subnets(new_prefix=participant_prefix)
    )
    participant_server = first_host(parsed["participant_vpn"])
    for group in participant_groups[:player_count]:
        available = sum(address != participant_server for address in group.hosts())
        if available < config["teams"]["members_per_team"]:
            raise ValueError("network.participant_vpn has too few addresses for a team")
    admin_server = first_host(parsed["admin_vpn"])
    if parsed["admin_vpn"].num_addresses - 3 < config["admins"]:
        raise ValueError(
            "network.admin_vpn has too few addresses for configured admins"
        )
    vlan_start = settings["team_vlan_start"]
    if vlan_start + len(team_networks) - 1 > 4094:
        raise ValueError("network.team_vlan_start allocates a VLAN above 4094")
    return {
        **parsed,
        "team_networks": team_networks,
        "router_vpn_router": first_host(parsed["router_vpn"]),
        "router_vpn_vpn": second_host(parsed["router_vpn"]),
        "forcad_router": first_host(parsed["forcad"]),
        "forcad_host": public_host,
        "participant_server": participant_server,
        "participant_prefix": participant_prefix,
        "admin_server": admin_server,
        "team_vlan_start": vlan_start,
        "allowed_networks": [
            parsed["router_vpn"],
            parsed["forcad"],
            parsed["participant_vpn"],
            parsed["admin_vpn"],
            *team_networks,
        ],
    }


def integer(value, low, high, name):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{name}: expected an integer from {low} to {high}")


def validate_team_name(value, location="team name"):
    if (
        not isinstance(value, str)
        or not value.strip()
        or len(value) > 128
        or value in {".", ".."}
        or any(char in value for char in "/\\")
        or any(
            ord(char) < 0x20 or 0x7F <= ord(char) <= 0x9F or char in "\u2028\u2029"
            for char in value
        )
    ):
        raise ValueError(
            f"{location} must be 1 to 128 printable characters without path separators"
        )
    return value


def interface(value):
    if (
        not isinstance(value, str)
        or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,14}", value)
        or value == "lo"
    ):
        raise ValueError("Interface names must be simple Linux device names, not lo")


def relative_asset(value, directory, location):
    if (
        not isinstance(value, str)
        or not value
        or value.startswith("/")
        or "\\" in value
        or any(part in {"", ".", ".."} for part in value.split("/"))
    ):
        raise ValueError(f"{location} must be a safe relative path")
    return ROOT.parent / directory / value


def safe_asset(value, directory, location):
    base = ROOT.parent / directory
    target = relative_asset(value, directory, location)
    resolved_base = base.resolve()
    resolved_target = target.resolve()
    if (
        not resolved_target.is_relative_to(resolved_base)
        or not resolved_target.is_file()
    ):
        raise ValueError(f"{location} does not name a regular file under {directory}")
    cursor = target
    while cursor != base.parent:
        if cursor.is_symlink():
            raise ValueError(f"{location} cannot use symlinks")
        cursor = cursor.parent
    return target


def load_config(path, *, require_assets=True):
    validate_asset = safe_asset if require_assets else relative_asset
    with Path(path).open("rb") as stream:
        config = tomllib.load(stream)
    required = {
        "teams",
        "admins",
        "game_tcp_ports",
        "game_udp_ports",
        "management_tcp_ports",
        "dns_servers",
        "env",
        "game",
        "tasks",
        "router",
        "vpn",
        "forcad",
        "network",
    }
    if set(config) - {"board_tls", "audit_collector", "proxmox"} != required:
        raise ValueError("settings: unexpected or missing top-level keys")
    audit = config.setdefault("audit_collector", dict(AUDIT_COLLECTOR_DEFAULTS))
    if not isinstance(audit, dict):
        raise ValueError("audit_collector: expected a table")
    for key, default in AUDIT_COLLECTOR_DEFAULTS.items():
        audit.setdefault(key, default)
    exact_keys(
        audit,
        tuple(AUDIT_COLLECTOR_DEFAULTS),
        "audit_collector",
    )
    if type(audit["enabled"]) is not bool:
        raise ValueError("audit_collector.enabled must be a boolean")
    if not isinstance(audit["export_dir"], str):
        raise ValueError("audit_collector.export_dir must be a string")
    export = audit["export_dir"]
    if audit["enabled"] and not export:
        raise ValueError(
            "audit_collector.export_dir must be nonempty when audit_collector.enabled"
        )
    if export and (
        not export.startswith("/")
        or "\\" in export
        or any(part in {"", ".", ".."} for part in export[1:].split("/"))
        or any(ord(char) < 32 or ord(char) == 127 for char in export)
    ):
        raise ValueError(
            "audit_collector.export_dir must be a safe absolute directory path"
        )
    if export in {"/etc", "/var", "/usr", "/root", "/home", "/opt", "/srv", "/tmp"}:
        raise ValueError(
            "audit_collector.export_dir must be a removable private directory"
        )
    collector_dir = "/etc/forcad/audit-collector"
    if export and (
        export == collector_dir
        or export.startswith(collector_dir + "/")
        or collector_dir.startswith(export + "/")
    ):
        raise ValueError(
            "audit_collector.export_dir must be separate from collector credentials"
        )
    integer(audit["listen_port"], 1, 65535, "audit_collector.listen_port")
    integer(audit["retention_days"], 1, 3650, "audit_collector.retention_days")
    integer(audit["max_size_gb"], 1, 16384, "audit_collector.max_size_gb")
    config.setdefault(
        "board_tls",
        {**BOARD_TLS_DEFAULTS, "public_ports": list(BOARD_TLS_DEFAULTS["public_ports"])},
    )
    if isinstance(config["router"], dict):
        config["router"].setdefault("wan_ssh_sources", [])
        config["router"].setdefault("wan_ssh_public", False)
        registry = config["router"].setdefault("registry", {})
        if isinstance(registry, dict):
            registry.setdefault("enabled", True)
            registry.setdefault("max_size_gb", 10)
    exact_keys(
        config["network"],
        (
            "router_vpn",
            "forcad",
            "participant_vpn",
            "admin_vpn",
            "team_network_base",
            "team_vlan_start",
        ),
        "network",
    )
    exact_keys(
        config["router"],
        (
            "wan_interface",
            "wan_address",
            "wan_gateway",
            "vpn_interface",
            "forcad_interface",
            "team_trunk",
            "wan_ssh_sources",
            "wan_ssh_public",
            "registry",
        ),
        "router",
    )
    exact_keys(
        config["router"]["registry"],
        ("enabled", "max_size_gb"),
        "router.registry",
    )
    exact_keys(
        config["vpn"],
        ("interface", "endpoint", "participant_port", "admin_port"),
        "vpn",
    )
    exact_keys(config["teams"], ("members_per_team", "entries"), "teams")
    exact_keys(
        config["env"],
        (
            "public_host",
            "public_scheme",
            "brand_name",
            "brand_logo",
            "brand_primary",
            "brand_accent",
            "monitoring",
            "router_metrics",
            "game_metrics",
        ),
        "env",
    )
    if isinstance(config["game"], dict):
        config["game"].setdefault("extra_checks", 0)
    exact_keys(
        config["game"],
        (
            "mode",
            "round_time",
            "extra_checks",
            "rounds",
            "public_scoreboard_freeze_rounds",
            "start_time",
            "timezone",
            "default_score",
            "flag_lifetime",
            "game_hardness",
            "inflation",
            "volga_attacks_mode",
            "checkers_path",
            "env_path",
            "get_period",
        ),
        "game",
    )
    if isinstance(config["tasks"], dict):
        config["tasks"].setdefault("source", "checkers")
    exact_keys(config["tasks"], ("entries", "source"), "tasks")
    checker_root = config["tasks"]["source"]
    if checker_root not in ("checkers", "example_game_service/checker"):
        raise ValueError("tasks.source must be checkers or example_game_service/checker")
    exact_keys(
        config["forcad"],
        ("interface", "repository_url", "revision", "install_path"),
        "forcad",
    )
    team_config = config["teams"]
    integer(team_config["members_per_team"], 1, 13, "teams.members_per_team")
    entries = team_config["entries"]
    if not isinstance(entries, list) or not 1 <= len(entries) <= 32:
        raise ValueError("teams.entries must contain 1 to 32 teams")
    names = set()
    tokens = set()
    npc_count = 0
    for index, team in enumerate(entries, 1):
        if isinstance(team, dict):
            team.setdefault("kind", "player")
            team.setdefault("token", None)
        exact_keys(
            team,
            ("name", "logo", "highlighted", "kind", "token"),
            f"teams.entries[{index}]",
        )
        validate_team_name(team["name"], f"teams.entries[{index}].name")
        if team["name"] in names:
            raise ValueError(f"Duplicate team name: {team['name']}")
        names.add(team["name"])
        token = team["token"]
        if token is not None:
            if (
                not isinstance(token, str)
                or re.fullmatch(r"[0-9a-f]{16}", token) is None
                or token in tokens
            ):
                raise ValueError(
                    f"teams.entries[{index}].token must be a unique "
                    "16-character lowercase hexadecimal string"
                )
            tokens.add(token)
        if not isinstance(team["kind"], str) or team["kind"] not in {
            "player",
            "npc",
        }:
            raise ValueError(f"teams.entries[{index}].kind must be player or npc")
        npc_count += team["kind"] == "npc"
        if type(team["highlighted"]) is not bool:
            raise ValueError(f"teams.entries[{index}].highlighted must be a boolean")
        if team["logo"] == "":
            team["logo"] = None
        elif team["logo"] is not None:
            validate_asset(team["logo"], "public/teams", f"teams.entries[{index}].logo")
    if npc_count > 1:
        raise ValueError("teams.entries may contain at most one NPC")
    if npc_count == len(entries):
        raise ValueError("teams.entries must contain at least one player team")
    from provisioning.inventory import validate as validate_proxmox

    proxmox = config.setdefault("proxmox", {"enabled": False})
    validate_proxmox(proxmox, len(entries))
    if audit["enabled"] and not proxmox["enabled"]:
        raise ValueError("audit_collector.enabled requires proxmox.enabled = true")
    env = config["env"]
    for field in (
        "public_host",
        "brand_name",
        "brand_logo",
        "brand_primary",
        "brand_accent",
    ):
        if not isinstance(env[field], str) or not env[field].strip():
            raise ValueError(f"env.{field} must be a nonempty string")
    try:
        ipaddress.IPv4Address(env["public_host"])
    except ipaddress.AddressValueError as error:
        raise ValueError("env.public_host must be an IPv4 address") from error
    network = config["network"]
    for field in (
        "router_vpn",
        "forcad",
        "participant_vpn",
        "admin_vpn",
        "team_network_base",
    ):
        if not isinstance(network[field], str):
            raise TypeError(f"network.{field} must be an IPv4 network")
    integer(network["team_vlan_start"], 1, 4094, "network.team_vlan_start")
    if any(char in env["brand_name"] for char in '\r\n\x00"\\'):
        raise ValueError("env.brand_name contains unsupported characters")
    if env["public_scheme"] not in {"http", "https"}:
        raise ValueError("env.public_scheme must be http or https")
    if env["public_scheme"] == "https" and not (
        config["board_tls"]["enabled"] and 443 in config["board_tls"]["public_ports"]
    ):
        raise ValueError(
            "env.public_scheme=https requires enabled TLS and a public listener on port 443"
        )
    for field in ("monitoring", "router_metrics", "game_metrics"):
        if type(env[field]) is not bool:
            raise ValueError(f"env.{field} must be a boolean")
    if not re.fullmatch(r"#[0-9A-Fa-f]{6}", env["brand_primary"]):
        raise ValueError("env.brand_primary must use #RRGGBB")
    if not re.fullmatch(r"#[0-9A-Fa-f]{6}", env["brand_accent"]):
        raise ValueError("env.brand_accent must use #RRGGBB")
    validate_asset(env["brand_logo"], "public/brand", "env.brand_logo")
    validate_board_tls(config["board_tls"], validate_asset)
    game = config["game"]
    integer(game["extra_checks"], 0, 8, "game.extra_checks")
    if game["extra_checks"] and game["mode"] != "classic":
        raise ValueError("game.extra_checks requires classic mode")
    if game["mode"] not in {"classic", "blitz"}:
        raise ValueError("game.mode must be classic or blitz")
    for field in ("round_time", "default_score", "flag_lifetime"):
        integer(game[field], 1, 2_147_483_647, f"game.{field}")
    if game["rounds"] is not None:
        integer(game["rounds"], 1, 2_147_483_647, "game.rounds")
    integer(
        game["public_scoreboard_freeze_rounds"],
        0,
        2_147_483_647,
        "game.public_scoreboard_freeze_rounds",
    )
    if (
        game["rounds"] is not None
        and game["public_scoreboard_freeze_rounds"] >= game["rounds"]
    ):
        raise ValueError(
            "game.public_scoreboard_freeze_rounds must be less than game.rounds"
        )
    if game["get_period"] is not None:
        integer(game["get_period"], 1, 2_147_483_647, "game.get_period")
    if not isinstance(game["start_time"], str) or not game["start_time"].strip():
        raise ValueError("game.start_time must be a nonempty string")
    if not isinstance(game["timezone"], str) or not game["timezone"].strip():
        raise ValueError("game.timezone must be a nonempty string")
    if type(game["game_hardness"]) not in (float, int) or game["game_hardness"] <= 1:
        raise ValueError("game.game_hardness must be greater than 1")
    for field in ("inflation", "volga_attacks_mode"):
        if type(game[field]) is not bool:
            raise ValueError(f"game.{field} must be a boolean")
    for field in ("checkers_path", "env_path"):
        if not isinstance(game[field], str) or not game[field].startswith("/"):
            raise ValueError(f"game.{field} must be an absolute path")
    task_entries = config["tasks"]["entries"]
    if not isinstance(task_entries, list) or not task_entries:
        raise ValueError("tasks.entries must contain at least one task")
    task_names = set()
    for index, task in enumerate(task_entries, 1):
        exact_keys(
            task,
            (
                "name",
                "checker",
                "checker_timeout",
                "checker_type",
                "puts",
                "gets",
                "places",
                "default_score",
                "env_path",
                "get_period",
            ),
            f"tasks.entries[{index}]",
        )
        if (
            not isinstance(task["name"], str)
            or not task["name"].strip()
            or task["name"] in task_names
        ):
            raise ValueError(f"tasks.entries[{index}].name must be unique and nonempty")
        task_names.add(task["name"])
        checker = task["checker"]
        validate_asset(checker, checker_root, f"tasks.entries[{index}].checker")
        if (
            not isinstance(task["checker_type"], str)
            or not task["checker_type"].strip()
        ):
            raise ValueError(f"tasks.entries[{index}].checker_type must be nonempty")
        for field, low, high in (
            ("checker_timeout", 1, 2_147_483_647),
            ("puts", 0, 1024),
            ("gets", 0, 1024),
            ("places", 1, 2_147_483_647),
            ("default_score", 1, 2_147_483_647),
        ):
            integer(task[field], low, high, f"tasks.entries[{index}].{field}")
        if task["puts"] + task["gets"] > 1024:
            raise ValueError(
                f"tasks.entries[{index}]: puts + gets must not exceed 1024"
            )
        if task["env_path"] is not None and (
            not isinstance(task["env_path"], str)
            or not task["env_path"].startswith("/")
        ):
            raise ValueError(
                f"tasks.entries[{index}].env_path must be an absolute path"
            )
        if game["extra_checks"] and task["checker_timeout"] + 3 >= game["round_time"]:
            raise ValueError("Extra checks require round_time > checker_timeout + 3")
        if task["get_period"] is not None:
            integer(
                task["get_period"],
                1,
                2_147_483_647,
                f"tasks.entries[{index}].get_period",
            )
    for field in ("repository_url", "revision", "install_path"):
        if (
            not isinstance(config["forcad"][field], str)
            or not config["forcad"][field].strip()
        ):
            raise ValueError(f"forcad.{field} must be a nonempty string")
    install_path = config["forcad"]["install_path"]
    if (
        not install_path.startswith("/")
        or install_path == "/"
        or any(part in {"", ".", ".."} for part in install_path.split("/")[1:])
        or any(char in install_path for char in "\r\n\x00")
    ):
        raise ValueError("forcad.install_path must be an absolute non-root path")
    if not re.fullmatch(r"https://[^\s]+\.git", config["forcad"]["repository_url"]):
        raise ValueError(
            "forcad.repository_url must be an HTTPS Git URL ending in .git"
        )
    if not re.fullmatch(r"[0-9a-f]{40}", config["forcad"]["revision"]):
        raise ValueError("forcad.revision must be an immutable 40-character lowercase commit SHA")
    integer(config["admins"], 1, 253, "admins")
    for name in ("game_tcp_ports", "game_udp_ports", "management_tcp_ports"):
        ports = config[name]
        if not isinstance(ports, list):
            raise TypeError(f"{name}: expected a port list")
        for port in ports:
            integer(port, 1, 65535, name)
        if len(ports) != len(set(ports)):
            raise ValueError(f"{name}: duplicate port")
    if not config["management_tcp_ports"]:
        raise ValueError("management_tcp_ports must not be empty")
    if set(config["game_tcp_ports"]) & set(config["management_tcp_ports"]):
        raise ValueError("Game TCP ports must not overlap team management ports")
    for name in ("participant_port", "admin_port"):
        integer(config["vpn"][name], 1, 65535, f"vpn.{name}")
    if config["vpn"]["participant_port"] == config["vpn"]["admin_port"]:
        raise ValueError("Participant and admin VPN ports must differ")
    router = config["router"]
    router_interfaces = [
        router[key]
        for key in ("wan_interface", "vpn_interface", "forcad_interface", "team_trunk")
    ]
    for name in [
        *router_interfaces,
        config["vpn"]["interface"],
        config["forcad"]["interface"],
    ]:
        interface(name)
    if len(set(router_interfaces)) != 4:
        raise ValueError("Router interfaces must be distinct")
    if len(router["team_trunk"]) + 4 > 15:
        raise ValueError("Team trunk name is too long for VLAN interface names")
    if config["vpn"]["interface"] in {"wg-attack", "wg-admin"}:
        raise ValueError("VPN transit interface must differ from WireGuard interfaces")
    wan = ipaddress.IPv4Interface(router["wan_address"])
    gateway = ipaddress.IPv4Address(router["wan_gateway"])
    if gateway not in wan.network or gateway == wan.ip:
        raise ValueError("WAN gateway must be a different address in the WAN subnet")
    if wan.network.prefixlen < 31 and (
        {gateway, wan.ip} & {wan.network.network_address, wan.network.broadcast_address}
    ):
        raise ValueError("WAN address and gateway must be host addresses")
    layout = network_layout(config)
    if (
        any(wan.network.overlaps(internal) for internal in layout["allowed_networks"])
        or wan.network.overlaps(layout["router_vpn"])
        or wan.ip.is_loopback
        or wan.ip.is_multicast
        or wan.ip.is_unspecified
    ):
        raise ValueError(
            "WAN must not overlap an internal network or use a special host address"
        )
    sources = router["wan_ssh_sources"]
    if not isinstance(sources, list) or len(sources) > 16:
        raise ValueError("router.wan_ssh_sources must be a list of up to 16 IPv4 hosts")
    for source in sources:
        try:
            address = ipaddress.IPv4Address(source) if isinstance(source, str) else None
        except ipaddress.AddressValueError as error:
            raise ValueError("router.wan_ssh_sources must contain IPv4 hosts") from error
        if (
            address is None
            or address.is_unspecified
            or address.is_loopback
            or address.is_multicast
            or address.is_link_local
            or address.is_reserved
            or address == wan.ip
        ):
            raise ValueError("router.wan_ssh_sources must contain usable IPv4 hosts")
    if len(sources) != len(set(sources)):
        raise ValueError("router.wan_ssh_sources must not repeat addresses")
    if not isinstance(router["wan_ssh_public"], bool):
        raise ValueError("router.wan_ssh_public must be a boolean")
    if type(router["registry"]["enabled"]) is not bool:
        raise ValueError("router.registry.enabled must be a boolean")
    integer(
        router["registry"]["max_size_gb"],
        1,
        16384,
        "router.registry.max_size_gb",
    )
    endpoint = config["vpn"]["endpoint"]
    if not isinstance(endpoint, str) or len(endpoint) > 253:
        raise ValueError(
            "VPN endpoint must be an IPv4 address or DNS name without a port"
        )
    if not all(
        re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label)
        for label in endpoint.split(".")
    ):
        raise ValueError(
            "VPN endpoint must be an IPv4 address or DNS name without a port"
        )
    if not isinstance(config["dns_servers"], list) or not config["dns_servers"]:
        raise ValueError("dns_servers must be a nonempty IPv4 list")
    for address in config["dns_servers"]:
        parsed = ipaddress.IPv4Address(address)
        if not parsed.is_global:
            raise ValueError(
                "DNS servers must be public IPv4 addresses reachable through WAN"
            )
    return config


def teams(config):
    result = []
    layout = network_layout(config)
    subnets = iter(
        layout["participant_vpn"].subnets(new_prefix=layout["participant_prefix"])
    )
    team_config = config["teams"]
    for number, entry in enumerate(team_config["entries"], 1):
        name = validate_team_name(entry["name"])
        kind = entry.get("kind", "player")
        vlan = layout["team_vlan_start"] + number - 1
        group = next(subnets) if kind == "player" else None
        peers = (
            [
                str(ip)
                for ip in group.hosts()
                if ip != layout["participant_server"]
            ][: team_config["members_per_team"]]
            if group is not None
            else []
        )
        team_network = layout["team_networks"][number - 1]
        result.append(
            {
                "id": number,
                "name": name,
                "kind": kind,
                "logo": entry["logo"],
                "highlighted": entry["highlighted"],
                "vlan": vlan,
                "interface": f"{config['router']['team_trunk']}.{vlan}",
                "network": str(team_network),
                "gateway": str(team_network.network_address + 1),
                "vulnbox": str(team_network.network_address + 2),
                "vpn_cidr": str(group) if group is not None else None,
                "peers": peers,
            }
        )
    return result


def nft_set(values, quote=False):
    return (
        "{ "
        + ", ".join(json.dumps(value) if quote else str(value) for value in values)
        + " }"
    )

def phase_file(config, include, *, own_management, npc=False):
    """Restricted participant access applied before the open game rules."""
    prefix = "add rule inet forcad_router phase_rules "
    npc_boxes = [team["vulnbox"] for team in teams(config) if team["kind"] == "npc"]
    lines = []
    for team in teams(config):
        if team["kind"] != "player":
            continue
        targets = [(team["vulnbox"], own_management)]
        if npc:
            targets += [(box, False) for box in npc_boxes]
        for box, management in targets:
            source = (
                f"{prefix}ct original ip saddr {team['vpn_cidr']} "
                f"ct original ip daddr {box} "
            )
            if management:
                ports = nft_set(config["management_tcp_ports"])
                lines.append(
                    f"{source}meta l4proto tcp ct original proto-dst {ports} "
                    "jump allowed_flow"
                )
            for protocol in ("tcp", "udp"):
                ports = config[f"game_{protocol}_ports"]
                if ports:
                    lines.append(
                        f"{source}meta l4proto {protocol} "
                        f"ct original proto-dst {nft_set(ports)} jump allowed_flow"
                    )
            lines.append(
                f"{source}meta l4proto icmp "
                "icmp type { echo-request, echo-reply } jump allowed_flow"
            )
    lines.append(
        f"{prefix}ct original ip saddr $attack_net "
        "ct original ip daddr $vulnboxes counter drop"
    )
    return "#!/usr/sbin/nft -f\n" + include + "\n" + "\n".join(lines) + "\n"


def network_inventory(team_list):
    return {
        "teams": [
            {
                "team_ip": team["vulnbox"],
                "networks": [
                    f"{team['vulnbox']}/32",
                    *(
                        [team["vpn_cidr"]]
                        if team["vpn_cidr"] is not None
                        else []
                    ),
                ],
            }
            for team in team_list
        ]
    }


def network_inventory_comment(inventory):
    canonical = bytearray()
    for team in sorted(inventory["teams"], key=lambda item: item["team_ip"]):
        canonical.extend(team["team_ip"].encode())
        canonical.append(0)
        for network in sorted(team["networks"]):
            canonical.extend(network.encode())
            canonical.append(0)
        canonical.extend(b"\n")
    return "forcad_inventory_sha256_" + hashlib.sha256(canonical).hexdigest()


def template(relative, **values):
    content = (ROOT / relative).read_text()
    for name, value in values.items():
        content = content.replace(f"@@{name}@@", value)
    if re.search(r"@@[A-Z_]+@@", content):
        raise ValueError(f"Unresolved placeholder in {relative}")
    return content


def ownership_rules(config, action):
    ports = nft_set(config["management_tcp_ports"])
    return "\n".join(
        f"        ct original ip saddr {team['vpn_cidr']} ct original ip daddr {team['vulnbox']} "
        f"meta l4proto tcp ct original proto-dst {ports} {action}"
        for team in teams(config)
        if team["kind"] == "player"
    )


def board_rules(config):
    """DNAT and forwarding of the public board ports from the Router WAN address."""
    section = config["board_tls"]
    if not (section["enabled"] and section["public_ports"]):
        return "", ""
    ports = nft_set(sorted(section["public_ports"]))
    dnat = f"        iifname $wan_if ip daddr $wan_ip tcp dport {ports} dnat to $forcad_ip"
    forward = (
        "        # The public board is reachable from WAN; replies return the same way.\n"
        "        iifname $wan_if oifname $forcad_if ip daddr $forcad_ip ct status dnat "
        f"meta l4proto tcp tcp dport {ports} counter accept\n"
        "        iifname $forcad_if oifname $wan_if ip saddr $forcad_ip ct status dnat "
        "ct direction reply meta l4proto tcp "
        f"ct original proto-dst {ports} ct state established,related counter accept"
    )
    return dnat, forward


def router_rules(config):
    router = config["router"]
    team_list = teams(config)
    inventory = network_inventory(team_list)
    layout = network_layout(config)
    definitions = {
        "wan_if": json.dumps(router["wan_interface"]),
        "wan_ip": str(ipaddress.IPv4Interface(router["wan_address"]).ip),
        "vpn_if": json.dumps(router["vpn_interface"]),
        "vpn_ip": str(layout["router_vpn_vpn"]),
        "forcad_if": json.dumps(router["forcad_interface"]),
        "forcad_ip": str(layout["forcad_host"]),
        "attack_net": str(layout["participant_vpn"]),
        "admin_net": str(layout["admin_vpn"]),
        "wg_ports": nft_set(
            [
                config["vpn"]["participant_port"],
                config["vpn"]["admin_port"],
            ]
        ),
        "team_ifs": nft_set([team["interface"] for team in team_list], quote=True),
        "team_nets": nft_set([team["network"] for team in team_list]),
        "vulnboxes": nft_set([team["vulnbox"] for team in team_list]),
        "non_public_nets": "{ " + NON_PUBLIC + " }",
    }
    game_rules = []
    for protocol in ("tcp", "udp"):
        ports = config[f"game_{protocol}_ports"]
        if ports:
            game_rules.append(
                f"        meta l4proto {protocol} ct original proto-dst {nft_set(ports)} jump allowed_flow"
            )
    board_dnat, board_forward = board_rules(config)
    return template(
        "router/common.nft.in",
        DEFINITIONS="\n".join(
            f"define {name} = {value}" for name, value in definitions.items()
        ),
        SOURCE_CHECKS="\n".join(
            f'        iifname "{team["interface"]}" ip saddr != {team["vulnbox"]} counter drop'
            for team in team_list
        ),
        WAN_SSH_RULES=(
            "        iifname $wan_if ip daddr $wan_ip "
            "tcp dport 22 ct state new counter accept"
            if router["wan_ssh_public"]
            else "\n".join(
                f"        iifname $wan_if ip saddr {source} ip daddr $wan_ip "
                "tcp dport 22 ct state new counter accept"
                for source in router["wan_ssh_sources"]
            )
        ),
        GAME_PORTS="\n".join(game_rules),
        BOARD_DNAT=board_dnat,
        REGISTRY_ACCESS=(
            "        iifname $team_ifs ip saddr $team_nets "
            "tcp dport 5000 counter accept"
            if router["registry"]["enabled"]
            else ""
        ),
        AUDIT_ACCESS=(
            "\n".join(
                f'        iifname "{team["interface"]}" ip saddr {team["vulnbox"]} '
                f'tcp dport {config["audit_collector"]["listen_port"]} counter accept'
                for team in team_list
            )
            if config["audit_collector"]["enabled"]
            else ""
        ),
        BOARD_FORWARD=board_forward,
        OWN_MANAGEMENT=ownership_rules(config, "jump allowed_flow"),
        RELAY_SET_SIZE=str(min(len(team_list) ** 2, 4096)),
        RELAY_COMMENT=network_inventory_comment(inventory),
        SNAT="\n".join(
            f'        oifname "{team["interface"]}" ip daddr {team["vulnbox"]} '
            f"ip saddr {{ $forcad_ip, $attack_net, $admin_net }} snat to {team['gateway']}"
            for team in team_list
        ),
    )


def router_installation_rules(config):
    router = config["router"]
    layout = network_layout(config)
    return template(
        "router/first_step_installation.nft.in",
        WAN_IF=json.dumps(router["wan_interface"]),
        VPN_IF=json.dumps(router["vpn_interface"]),
        FORCAD_IF=json.dumps(router["forcad_interface"]),
        VPN_IP=str(layout["router_vpn_vpn"]),
        FORCAD_IP=str(layout["forcad_host"]),
    )


def vpn_rules(config):
    layout = network_layout(config)
    return template(
        "vpn/firewall.nft.in",
        DEFINITIONS=f'''define transit_if = "{config["vpn"]["interface"]}"
define router_ip = {layout["router_vpn_router"]}
define attack_net = {layout["participant_vpn"]}
define admin_net = {layout["admin_vpn"]}
define wg_ports = {nft_set([config["vpn"]["participant_port"], config["vpn"]["admin_port"]])}''',
        GROUPS="\n".join(
            f"        ip saddr {team['vpn_cidr']} ip daddr {team['vpn_cidr']} counter accept"
            for team in teams(config)
            if team["kind"] == "player"
        ),
    )


def interfaces(config, role):
    dns = " ".join(config["dns_servers"])
    layout = network_layout(config)
    header = "# Merge with the host's existing /etc/network/interfaces.\n# Do not configure the same device in two network managers.\n\nauto lo\niface lo inet loopback\n"
    if role != "router":
        name = config[role]["interface"]
        if role == "vpn":
            address = f"{layout['router_vpn_vpn']}/{layout['router_vpn'].prefixlen}"
            gateway = str(layout["router_vpn_router"])
        else:
            address = f"{layout['forcad_host']}/{layout['forcad'].prefixlen}"
            gateway = str(layout["forcad_router"])
        return (
            header
            + f"\nauto {name}\niface {name} inet static\n    address {address}\n    gateway {gateway}\n    dns-nameservers {dns}\n"
        )
    router = config["router"]
    participant_net = layout["participant_vpn"]
    admin_net = layout["admin_vpn"]
    result = (
        header
        + f"""
auto {router["wan_interface"]}
iface {router["wan_interface"]} inet static
    address {router["wan_address"]}
    gateway {router["wan_gateway"]}
    dns-nameservers {dns}

auto {router["vpn_interface"]}
iface {router["vpn_interface"]} inet static
    address {layout["router_vpn_router"]}/{layout["router_vpn"].prefixlen}
    up ip route replace {participant_net} via {layout["router_vpn_vpn"]} dev {router["vpn_interface"]}
    up ip route replace {admin_net} via {layout["router_vpn_vpn"]} dev {router["vpn_interface"]}
    down ip route del {participant_net} via {layout["router_vpn_vpn"]} dev {router["vpn_interface"]} || true
    down ip route del {admin_net} via {layout["router_vpn_vpn"]} dev {router["vpn_interface"]} || true

auto {router["forcad_interface"]}
iface {router["forcad_interface"]} inet static
    address {layout["forcad_router"]}/{layout["forcad"].prefixlen}

auto {router["team_trunk"]}
iface {router["team_trunk"]} inet manual
"""
    )
    for team in teams(config):
        result += f"\nauto {team['interface']}\niface {team['interface']} inet static\n    address {team['gateway']}/{ipaddress.IPv4Network(team['network']).prefixlen}\n    vlan-raw-device {router['team_trunk']}\n"
    return result


def firewall_service(role):
    path = "active.nft" if role == "router" else "firewall.nft"
    return f"""[Unit]
Description=ForcAD {role} firewall
DefaultDependencies=no
After=local-fs.target
Before=network-pre.target shutdown.target
Wants=network-pre.target
Conflicts=shutdown.target

[Service]
Type=oneshot
ExecStart=/usr/sbin/nft -f /etc/forcad/{role}/{path}
ExecReload=/usr/sbin/nft -f /etc/forcad/{role}/{path}
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
"""


def game_capture_filter(participant_vpn, inventory):
    # A port-only BPF would lose non-initial IP fragments.
    hosts = " or ".join(f"host {team['vulnbox']}" for team in inventory)
    return f"ip and net {participant_vpn} and ({hosts})"


def game_metrics(config):
    inventory = teams(config)
    layout = network_layout(config)
    peer_map = ",\n".join(
        f"    [{peer}] = {team['vulnbox']}"
        for team in inventory
        for peer in team["peers"]
    )
    profile_members = ",\n".join(
        f'    [{peer}] = "member-{number:02}"'
        for team in inventory for number, peer in enumerate(team["peers"], 1)
    )
    profile_teams = ",\n".join(
        f'    [{peer}] = {json.dumps(team["name"], ensure_ascii=False)}'
        for team in inventory for peer in team["peers"]
    )
    targets = ", ".join(team["vulnbox"] for team in inventory)
    ports = ", ".join(
        f"{port}/{protocol}"
        for protocol in ("tcp", "udp")
        for port in config[f"game_{protocol}_ports"]
    )
    return {
        "router/game-metrics.zeek": (ROOT / "router/game-metrics.zeek").read_text(),
        "router/game-inventory.zeek": (
            "# Public mapping; keep synchronized with WireGuard and ForcAD.\n"
            f"redef Forcad::peers = {{\n{peer_map}\n}};\n"
            f"redef Forcad::profile_members = {{\n{profile_members}\n}};\n"
            f"redef Forcad::profile_teams = {{\n{profile_teams}\n}};\n"
            f"redef Forcad::vulnboxes = {{ {targets} }};\n"
            f"redef Forcad::game_ports = {{ {ports} }};\n"
            f'redef Telemetry::metrics_address = "{layout["forcad_router"]}";\n'
            "redef Telemetry::metrics_port = 9911/tcp;\n"
            'redef Telemetry::metrics_endpoint_name = "router";\n'
        ),
        "router/game-metrics.service": template(
            "router/game-metrics.service.in",
            INTERFACE=config["router"]["vpn_interface"],
            FILTER=game_capture_filter(layout["participant_vpn"], inventory),
        ),
        "forcad/game-sensors.yml": (f'- targets: ["{layout["forcad_router"]}:9911"]\n'),
    }


def yaml_value(value):
    return json.dumps(value, ensure_ascii=False)


def forcad_config(config):
    game = config["game"]
    lines = ["game:"]
    for key, value in game.items():
        # Older releases reject unknown fields, even when the feature is off.
        if key == "extra_checks" and value == 0:
            continue
        if value is not None:
            lines.append(f"  {key}: {yaml_value(value)}")
    lines.append("tasks:")
    for task in config["tasks"]["entries"]:
        lines.append("  - name: " + yaml_value(task["name"]))
        for key, value in task.items():
            if key == "name" or value is None:
                continue
            lines.append(f"    {key}: {yaml_value(value)}")
    lines.append("teams:")
    for team, entry in zip(teams(config), config["teams"]["entries"], strict=True):
        lines.append("  - name: " + yaml_value(team["name"]))
        lines.append(f"    ip: {team['vulnbox']}")
        if team["kind"] == "npc":
            lines.append("    kind: npc")
        lines.append(f"    highlighted: {str(team['highlighted']).lower()}")
        if team["logo"]:
            lines.append("    logo_path: " + yaml_value("/team-logos/" + team["logo"]))
        lines.append("    token: " + yaml_value(entry.get("token")))
        lines.append("    traffic_cidrs:")
        lines.append(f"      - {team['vulnbox']}/32")
        if team["vpn_cidr"] is not None:
            lines.append(f"      - {team['vpn_cidr']}")
    return "\n".join(lines) + "\n"


def validate_board_tls(section, validate_asset):
    exact_keys(section, tuple(BOARD_TLS_DEFAULTS), "board_tls")
    if type(section["enabled"]) is not bool:
        raise ValueError("board_tls.enabled must be a boolean")
    if section["mode"] not in {"self-signed", "files"}:
        raise ValueError(
            "board_tls.mode must be self-signed or files (acme is not implemented yet)"
        )
    domain = section["domain"]
    if not isinstance(domain, str) or (
        domain
        and not re.fullmatch(
            r"(?=.{1,253}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}",
            domain,
        )
    ):
        raise ValueError("board_tls.domain must be empty or a lowercase DNS name")
    ports = section["public_ports"]
    if (
        not isinstance(ports, list)
        or len(set(ports)) != len(ports)
        or any(type(port) is not int or port not in (80, 443) for port in ports)
    ):
        raise ValueError("board_tls.public_ports may list 80 and 443 once each")
    for field in ("cert_file", "key_file"):
        if section["mode"] == "self-signed" and section[field] != "":
            raise ValueError(f"board_tls.{field} is only used in files mode")
        if section["mode"] == "files" and section["enabled"]:
            validate_asset(section[field], "public/tls", f"board_tls.{field}")


def openssl(*args, data=None):
    return subprocess.run(
        ["openssl", *args], input=data, capture_output=True, check=True
    ).stdout


def board_tls_material(config):
    """PEM certificate and key for the board, or None when TLS is disabled."""
    section = config["board_tls"]
    if not section["enabled"]:
        return None
    if section["mode"] == "files":
        cert = safe_asset(section["cert_file"], "public/tls", "board_tls.cert_file")
        key = safe_asset(section["key_file"], "public/tls", "board_tls.key_file")
        cert, key = cert.read_bytes(), key.read_bytes()
        try:
            matched = openssl("x509", "-noout", "-pubkey", data=cert) == openssl(
                "pkey", "-pubout", data=key
            )
        except subprocess.CalledProcessError:
            raise ValueError("board_tls: cert_file or key_file is not valid PEM") from None
        if not matched:
            raise ValueError("board_tls: key does not match the certificate")
        return cert, key
    wan_ip = str(ipaddress.IPv4Interface(config["router"]["wan_address"]).ip)
    names = {f"IP:{wan_ip}", f"IP:{network_layout(config)['forcad_host']}"}
    host = config["env"]["public_host"]
    try:
        names.add(f"IP:{ipaddress.ip_address(host)}")
    except ValueError:
        names.add(f"DNS:{host}")
    domain = section["domain"]
    if domain:
        names.add(f"DNS:{domain}")
    with tempfile.TemporaryDirectory() as directory:
        key_path, cert_path = Path(directory) / "board.key", Path(directory) / "board.crt"
        openssl(
            "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
            "-nodes", "-days", "90", "-subj", f"/CN={domain or wan_ip}",
            "-addext", "subjectAltName=" + ",".join(sorted(names)),
            "-keyout", str(key_path), "-out", str(cert_path),
        )
        return cert_path.read_bytes(), key_path.read_bytes()


def board_tls_environment(config):
    material = board_tls_material(config)
    if material is None:
        return {}
    cert, key = material
    return {
        "FORCAD_TLS_CERT_B64": base64.b64encode(cert).decode(),
        "FORCAD_TLS_KEY_B64": base64.b64encode(key).decode(),
        "FORCAD_NGINX_TLS_BIND": config["env"]["public_host"],
        "FORCAD_NGINX_TLS_PORT": "443",
    }


def board_origin(config):
    env = config["env"]
    section = config["board_tls"]
    public_host = section["domain"] if section["enabled"] and section["domain"] else str(
        ipaddress.IPv4Interface(config["router"]["wan_address"]).ip
    )
    return f"{env['public_scheme']}://{public_host}"


def private_origin(config):
    return f"http://{config['env']['public_host']}"


def forcad_environment(config):
    env = config["env"]
    values = {
        "COMPOSE_PROJECT_NAME": FORCAD_COMPOSE_PROJECT,
        "FORCAD_NGINX_BIND": env["public_host"],
        "FORCAD_ADMIN_CIDR": config["network"]["admin_vpn"],
        "PUBLIC_ORIGIN": board_origin(config),
        "PUBLIC_ORIGINS": ",".join((board_origin(config), private_origin(config))),
        "PUBLIC_SCHEME": env["public_scheme"],
        "VITE_BRAND_NAME": env["brand_name"],
        "VITE_BRAND_LOGO": "/brand/" + env["brand_logo"],
        "VITE_BRAND_PRIMARY": env["brand_primary"],
        "VITE_BRAND_ACCENT": env["brand_accent"],
    }
    values.update(board_tls_environment(config))
    return "".join(f'{key}="{value}"\n' for key, value in values.items())


def forcad_assets(config):
    files = {}
    brand_logo = config["env"]["brand_logo"]
    files[f"forcad/public/brand/{brand_logo}"] = safe_asset(
        brand_logo, "public/brand", "env.brand_logo"
    ).read_bytes()
    for team in teams(config):
        if team["logo"]:
            logo = team["logo"]
            files[f"forcad/public/teams/{logo}"] = safe_asset(
                logo, "public/teams", f"team {team['name']} logo"
            ).read_bytes()
    checker_root = config["tasks"]["source"]
    copied = set()
    for task in config["tasks"]["entries"]:
        checker = safe_asset(
            task["checker"], checker_root, f"task {task['name']} checker"
        )
        folder = checker.parent
        for path in sorted(folder.rglob("*")):
            if not path.is_file() or path.is_symlink():
                continue
            relative = path.relative_to(ROOT.parent / checker_root)
            if "__pycache__" in relative.parts or relative in copied:
                continue
            copied.add(relative)
            files[f"forcad/checkers/{relative.as_posix()}"] = path.read_bytes()
    requirements = ROOT.parent / "deployment/docker/worker/requirements.txt"
    files["forcad/worker/requirements.txt"] = requirements.read_bytes()
    return files


def host_bundle(config):
    result = {}
    router = config["router"]
    inventory = teams(config)
    layout = network_layout(config)
    for role in ("router", "vpn", "forcad"):
        bundle_root = f"{role}/"
        result[f"{bundle_root}COMMANDS.md"] = (ROOT / "COMMANDS.md").read_text()
        host = {"role": role, "teams": inventory}
        if role == "router":
            host["audit_collector"] = config["audit_collector"]
            host["devices"] = [
                router[key]
                for key in (
                    "wan_interface",
                    "vpn_interface",
                    "forcad_interface",
                    "team_trunk",
                )
            ]
            host["addresses"] = [
                [router["wan_interface"], router["wan_address"]],
                [
                    router["vpn_interface"],
                    f"{layout['router_vpn_router']}/{layout['router_vpn'].prefixlen}",
                ],
                [
                    router["forcad_interface"],
                    f"{layout['forcad_router']}/{layout['forcad'].prefixlen}",
                ],
                *[
                    [
                        team["interface"],
                        f"{team['gateway']}/{ipaddress.IPv4Network(team['network']).prefixlen}",
                    ]
                    for team in inventory
                ],
            ]
            host["routes"] = [
                {
                    "dst": "default",
                    "gateway": router["wan_gateway"],
                    "dev": router["wan_interface"],
                },
                *[
                    {
                        "dst": str(net),
                        "gateway": str(layout["router_vpn_vpn"]),
                        "dev": router["vpn_interface"],
                    }
                    for net in (layout["participant_vpn"], layout["admin_vpn"])
                ],
            ]
            host["ping"] = [
                str(layout["router_vpn_vpn"]),
                str(layout["forcad_host"]),
                *[team["vulnbox"] for team in inventory],
            ]
            if not router["registry"]["enabled"]:
                host["registry_enabled"] = False
            elif router["registry"]["max_size_gb"] != 10:
                host["registry_max_size_gb"] = router["registry"]["max_size_gb"]
        else:
            name = config[role]["interface"]
            if role == "vpn":
                address = f"{layout['router_vpn_vpn']}/{layout['router_vpn'].prefixlen}"
                gateway = str(layout["router_vpn_router"])
            else:
                address = f"{layout['forcad_host']}/{layout['forcad'].prefixlen}"
                gateway = str(layout["forcad_router"])
            host["devices"] = [name]
            host["addresses"] = [[name, address]]
            host["routes"] = [{"dst": "default", "gateway": gateway, "dev": name}]
            host["ping"] = [gateway]
            if role == "vpn":
                host["wireguard"] = {
                    "wg-attack": {
                        "address": (
                            f"{layout['participant_server']}/"
                            f"{layout['participant_vpn'].prefixlen}"
                        ),
                        "port": config["vpn"]["participant_port"],
                        "peers": [
                            peer + "/32" for team in inventory for peer in team["peers"]
                        ],
                    },
                    "wg-admin": {
                        "address": (
                            f"{layout['admin_server']}/{layout['admin_vpn'].prefixlen}"
                        ),
                        "port": config["vpn"]["admin_port"],
                        "peers": [
                            f"{layout['admin_vpn'].network_address + number + 2}/32"
                            for number in range(config["admins"])
                        ],
                    },
                }
                host["addresses"] += [
                    [name, value["address"]]
                    for name, value in host["wireguard"].items()
                ]
        host["checks"] = {
            "forcad_url": f"http://{layout['forcad_host']}/api/v1/client/status/",
            "metrics_address": str(layout["forcad_router"]),
        }
        result[f"{bundle_root}host.json"] = json.dumps(host, indent=2) + "\n"
        result[f"{bundle_root}host.py"] = (ROOT / role / "host.py").read_text()
        if role == "router":
            result[f"{bundle_root}audit-collector/uninstall.sh"] = (
                ROOT / "audit_collector/uninstall.sh"
            ).read_text()
        for module in sorted((ROOT / "hostlib").glob("*.py")):
            result[f"{bundle_root}hostlib/{module.name}"] = module.read_text()
        if role == "router":
            for module in sorted((ROOT / "router/routerlib").glob("*.py")):
                result[f"{bundle_root}routerlib/{module.name}"] = module.read_text()
        if role == "vpn":
            for module in sorted((ROOT / "vpn/vpnlib").glob("*.py")):
                result[f"{bundle_root}vpnlib/{module.name}"] = module.read_text()
        result[f"{bundle_root}APPLY.txt"] = (ROOT / role / "APPLY.txt").read_text()
        result[f"{bundle_root}UNINSTALL.txt"] = (
            ROOT / role / "UNINSTALL.txt"
        ).read_text()
        for action in ("install", "test", "uninstall"):
            if role in {"router", "vpn"}:
                result[f"{bundle_root}{action}.sh"] = template(
                    "templates/host.sh.in", ROLE=role, ACTION=action
                )
                continue
            script_root = f"{role}/host/" if role == "forcad" else bundle_root
            host_script = (
                f'"$bundle_dir/../host.py" {action} "$@"'
                if role == "forcad"
                else f'"$bundle_dir/host.py" {action} "$@"'
            )
            sudo_script = (
                f'exec sudo -- python3 "$bundle_dir/../host.py" {action} "$@"'
                if role == "forcad"
                else f'exec sudo -- python3 "$bundle_dir/host.py" {action} "$@"'
            )
            result[f"{script_root}{action}.sh"] = f"""#!/usr/bin/env bash
set -euo pipefail
bundle_dir="$(cd -- "$(dirname -- "${{BASH_SOURCE[0]}}")" && pwd)"
if [[ "$EUID" -ne 0 && "${{1:-}}" != "--help" ]]; then
    {sudo_script}
fi
exec python3 {host_script}
"""
    return result


def fresh_forcad_bundle(config):
    settings = config["forcad"]
    replacements = {
        "INSTALL_PATH": shlex.quote(settings["install_path"]),
        "COMPOSE_PROJECT_NAME": shlex.quote(FORCAD_COMPOSE_PROJECT),
        "REPOSITORY_URL": shlex.quote(settings["repository_url"]),
        "REVISION": shlex.quote(settings["revision"]),
        "INSTALL_MARKER": shlex.quote(
            settings["repository_url"] + " " + settings["revision"]
        ),
        "MONITORING": "true" if config["env"]["monitoring"] else "false",
        "METRICS_OPTIONS": " ".join(
            option
            for enabled, option in (
                (config["env"]["router_metrics"], "--network-metrics"),
                (config["env"]["game_metrics"], "--game-metrics"),
            )
            if enabled
        ),
    }
    return {
        f"forcad/{name}": template(f"forcad/{name}.in", **replacements)
        for name in ("install.sh", "test.sh", "uninstall.sh")
    }


def monitoring_assets():
    from forcad.monitoring import ASSETS

    source = ROOT.parent / "deployment/monitoring"
    files = {
        f"forcad/monitoring/{name}": (source / name).read_text() for name in ASSETS
    }
    files["forcad/monitoring.py"] = (ROOT / "forcad/monitoring.py").read_text()
    return files


def fresh_forcad_files(config):
    files = {
        "forcad/config.yml": forcad_config(config),
        "forcad/.env": forcad_environment(config),
        "forcad/install_checkers.py": (ROOT / "forcad/install_checkers.py").read_text(),
        "forcad/host/environment.env": (
            'FORCAD_NGINX_BIND="'
            + config["env"]["public_host"]
            + '"\n'
            + f'PUBLIC_ORIGIN="{board_origin(config)}"\n'
            + f'PUBLIC_ORIGINS="{board_origin(config)},{private_origin(config)}"\n'
            + 'PUBLIC_SCHEME="'
            + config["env"]["public_scheme"]
            + '"\n'
            + f'FORCAD_ADMIN_CIDR="{config["network"]["admin_vpn"]}"\n'
        ),
    }
    files.update(fresh_forcad_bundle(config))
    files.update(monitoring_assets())
    files.update(forcad_assets(config))
    files.update(
        {
            "forcad/host/APPLY.txt": (ROOT / "forcad/APPLY.txt").read_text(),
            "forcad/host/UNINSTALL.txt": (ROOT / "forcad/UNINSTALL.txt").read_text(),
        }
    )
    return files


def network_metric_files(config):
    address = network_layout(config)["forcad_router"]
    return {
        "router/network.json": json.dumps(network_inventory(teams(config)), indent=2) + "\n",
        "router/network-metrics.service": template(
            "router/network-metrics.service", LISTEN_ADDRESS=str(address)
        ),
        "router/network-rules.service": (ROOT / "router/network-rules.service").read_text(),
        "forcad/routers.yml": f'- targets: ["{address}:9109"]\n',
    }


def monitoring_bundle(config):
    """Update add-ons on an existing deployment without reading or creating keys."""
    files = host_bundle(config)
    for role in ("router", "vpn", "forcad"):
        files[f"{role}/monitoring-bundle"] = "Monitoring add-ons only.\n"
    # Read-only inputs for drift checks and verified rollback, never applied by an add-on.
    files.update(network_reference_files(config))
    files.update(game_metrics(config))
    files.update(monitoring_assets())
    files.update(fresh_forcad_bundle(config))
    files.update(network_metric_files(config))
    return files


def network_reference_files(config):
    files = {}
    for role in ("router", "vpn", "forcad"):
        files[f"{role}/interfaces"] = interfaces(config, role)
    sysctl = """net.ipv4.ip_forward=1
net.ipv4.conf.all.send_redirects=0
net.ipv4.conf.default.send_redirects=0
net.ipv4.conf.all.accept_redirects=0
net.ipv4.conf.default.accept_redirects=0
net.ipv4.conf.all.accept_source_route=0
net.ipv4.conf.default.accept_source_route=0
net.ipv4.conf.all.rp_filter=2
net.ipv4.conf.default.rp_filter=2
net.ipv6.conf.all.disable_ipv6=1
net.ipv6.conf.default.disable_ipv6=1
"""
    for role in ("router", "vpn"):
        files[f"{role}/sysctl.conf"] = sysctl
    return files


def audit_inventory_csv(config):
    from provisioning.inventory import machines

    rows = []
    for machine in machines(config):
        if machine["role"] != "vulnbox":
            continue
        nic = machine["nics"][0]
        rows.append(
            (
                machine["vmid"],
                machine["name"],
                nic["address"],
                nic["gateway"],
                nic["bridge"],
                nic["tag"],
                machine["cores"],
                machine["memory_mb"],
                "",
                machine.get("mirror", ""),
                machine["disk_gb"],
            )
        )
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(
        (
            "vmid",
            "name",
            "ip_cidr",
            "gateway",
            "bridge",
            "vlan",
            "cores",
            "memory",
            "apt_mirror",
            "docker_mirror",
            "disk",
        )
    )
    writer.writerows(rows)
    return stream.getvalue()


def audit_collector_files(config):
    audit = config["audit_collector"]
    if not audit["enabled"]:
        return {}
    if not config["proxmox"]["enabled"]:
        raise ValueError("audit_collector.enabled requires proxmox.enabled = true")
    if not AUDIT_COLLECTOR_SOURCE.is_dir():
        raise ValueError(f"Missing audit collector source: {AUDIT_COLLECTOR_SOURCE}")
    files = {
        "router/audit-collector/gateway-ips.txt": "".join(
            f"{team['gateway']}\n" for team in teams(config)
        ),
        "router/audit-collector/network.csv": audit_inventory_csv(config),
        "router/audit-collector/targets.txt": "".join(
            f"{team['vulnbox']}\n"
            for team in teams(config)
            if team["kind"] == "player"
        ),
    }
    secret_suffixes = {".key", ".pem", ".crt", ".csr", ".p12", ".pfx", ".srl"}
    for path in sorted(AUDIT_COLLECTOR_SOURCE.rglob("*")):
        if (
            not path.is_file()
            or path.is_symlink()
            or "__pycache__" in path.parts
            or path.suffix.lower() in secret_suffixes
            or path.suffix.lower() in {".pyc", ".pyo"}
        ):
            continue
        relative = path.relative_to(AUDIT_COLLECTOR_SOURCE)
        if relative.as_posix() == "forcad-ssh-flows.service":
            continue
        if any(part in {"", ".", ".."} for part in relative.parts):
            raise ValueError(f"Unsafe audit collector source path: {relative}")
        files[f"router/audit-collector/{relative.as_posix()}"] = path.read_bytes()
    service = (AUDIT_COLLECTOR_SOURCE / "forcad-ssh-flows.service").read_text()
    files["router/audit-collector/forcad-ssh-flows.service"] = service.replace(
        "@@PARTICIPANTS@@", config["network"]["participant_vpn"]
    )
    return files


def render(config):
    files = network_reference_files(config)
    for role in ("router", "vpn"):
        files[f"{role}/forcad-{role}-firewall.service"] = firewall_service(role)
        files[f"{role}/networking.conf"] = (
            "[Unit]\n"
            f"Requires=forcad-{role}-firewall.service\n"
            f"After=forcad-{role}-firewall.service\n"
        )
    files["router/common.nft"] = router_rules(config)
    if config["router"]["registry"]["enabled"]:
        files["router/registry.yml"] = (ROOT / "router/registry.yml").read_text()
    files["router/first_step_installation.nft"] = router_installation_rules(config)
    include = 'include "/etc/forcad/router/common.nft"\n'
    files["router/game.nft"] = "#!/usr/sbin/nft -f\n" + include
    files["router/pre-game.nft"] = phase_file(config, include, own_management=False)
    files["router/npc-attack.nft"] = phase_file(
        config, include, own_management=True, npc=True
    )
    files["router/active.nft"] = 'include "/etc/forcad/router/pre-game.nft"\n'
    files["vpn/firewall.nft"] = vpn_rules(config)
    files["vpn/firewall.conf"] = (ROOT / "vpn/firewall.conf").read_text()
    if config["audit_collector"]["enabled"]:
        files.update(audit_collector_files(config))
    files.update(network_metric_files(config))
    files.update(game_metrics(config))
    files.update(host_bundle(config))
    files.update(fresh_forcad_files(config))
    origin = board_origin(config)
    for guide in ("players_data/API.md", "players_data/API.ru.md"):
        files[guide] = (ROOT.parent / guide).read_text(encoding="utf-8").replace(
            "http://<forcad-host>", origin
        )
    files["teams.json"] = (
        json.dumps(
            [
                {
                    key: value
                    for key, value in team.items()
                    if key != "kind" or value == "npc"
                }
                for team in teams(config)
            ],
            indent=2,
        )
        + "\n"
    )
    return files


def write_bundle(output, files):
    output = Path(output)
    entries = []
    for relative, content in files.items():
        if (
            not isinstance(relative, str)
            or not relative
            or relative.startswith("/")
            or "\\" in relative
            or re.match(r"^[A-Za-z]:", relative)
            or any(part in {"", ".", ".."} for part in relative.split("/"))
            or any(
                ord(char) < 0x20 or 0x7F <= ord(char) <= 0x9F or char in "\u2028\u2029"
                for char in relative
            )
        ):
            raise ValueError(f"Unsafe bundle path: {relative!r}")
        entries.append((Path(*relative.split("/")), content))

    output.mkdir(mode=0o700, parents=False, exist_ok=False)
    previous_umask = os.umask(0o077)
    try:
        for relative, content in entries:
            path = output / relative
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if isinstance(content, bytes):
                descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(descriptor, "wb") as stream:
                    stream.write(content)
            else:
                with open(
                    path,
                    "x",
                    encoding="utf-8",
                    opener=lambda name, flags: os.open(name, flags, 0o600),
                ) as stream:
                    stream.write(content)
    except BaseException:
        shutil.rmtree(output)
        raise
    finally:
        os.umask(previous_umask)


def create_archives(output, roles=("vpn", "router", "forcad"), wireguard_server=None):
    output = Path(output)
    for role in roles:
        bundle = output / role
        archive = output / f"{role}.tar.gz"
        if not bundle.is_dir():
            continue
        descriptor, temporary_name = tempfile.mkstemp(
            prefix=f".{role}.", suffix=".tmp", dir=output
        )
        temporary = Path(temporary_name)
        try:
            with (
                os.fdopen(descriptor, "wb") as stream,
                tarfile.open(fileobj=stream, mode="w:gz") as tar,
            ):
                for path in sorted(bundle.rglob("*")):
                    if path.is_symlink():
                        raise ValueError(f"Cannot archive symlink: {path}")
                    if path.is_file():
                        tar.add(path, arcname=Path(role) / path.relative_to(bundle))
                if role == "vpn" and wireguard_server is not None:
                    for path in sorted(Path(wireguard_server).glob("*")):
                        if path.is_symlink() or not path.is_file():
                            raise ValueError(f"Invalid WireGuard server file: {path}")
                        bundled = bundle / "server" / path.name
                        if bundled.exists():
                            if (
                                bundled.is_symlink()
                                or bundled.read_bytes() != path.read_bytes()
                            ):
                                raise ValueError(
                                    f"WireGuard server config differs from bundle: {path.name}"
                                )
                            continue
                        tar.add(path, arcname=Path(role) / "server" / path.name)
            os.replace(temporary, archive)
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise


def build_router_metrics(output, architecture):
    go = shutil.which("go")
    if go is None:
        raise ValueError(
            "Install Go (version required by backend/go.mod) to build router metrics"
        )
    backend = ROOT.parent / "backend"
    router = Path(output).resolve() / "router"
    host = json.loads(
        subprocess.run(
            [go, "env", "-json", "GOHOSTOS", "GOHOSTARCH"],
            cwd=backend,
            check=True,
            capture_output=True,
            text=True,
        ).stdout
    )
    environment = dict(os.environ, CGO_ENABLED="0", GOOS="linux", GOARCH=architecture)
    binary = router / "forcad"
    print(f"Building router metrics for linux/{architecture}...", flush=True)
    subprocess.run(
        [go, "build", "-mod=readonly", "-trimpath", "-o", str(binary), "./cmd/forcad"],
        cwd=backend,
        env=environment,
        check=True,
        capture_output=True,
        text=True,
    )
    binary.chmod(0o700)
    command = [str(binary)]
    if (host["GOHOSTOS"], host["GOHOSTARCH"]) != ("linux", architecture):
        # Generate rules with a native executable when cross-compiling the router.
        command = [go, "run", "-mod=readonly", "-trimpath", "./cmd/forcad"]
        environment.update(GOOS=host["GOHOSTOS"], GOARCH=host["GOHOSTARCH"])
    rules = subprocess.run(
        [*command, "network-rules", "--config", str(router / "network.json")],
        cwd=backend,
        env=environment,
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    with open(
        router / "network.nft",
        "x",
        encoding="utf-8",
        opener=lambda name, flags: os.open(name, flags, 0o600),
    ) as stream:
        stream.write(rules)


def generate_wireguard(config, output):
    from vpn.generate import generate

    output = Path(output)
    keys = output / "wireguard"
    generate(config, keys, archives=False)
    write_bundle(
        output / "vpn/server",
        {
            name: (keys / "server" / name).read_bytes()
            for name in ("wg-attack.conf", "wg-admin.conf")
        },
    )


def _validate_refresh_paths(root, paths):
    for path in paths:
        path = Path(path)
        try:
            relative = path.relative_to(root)
        except ValueError as error:
            raise ValueError(
                "Router refresh path is outside the runtime bundle"
            ) from error
        parent = root
        for part in relative.parts[:-1]:
            parent /= part
            if parent.is_symlink() or (parent.exists() and not parent.is_dir()):
                raise ValueError(f"Router refresh requires regular directories: {parent}")
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise ValueError(f"Router refresh requires regular files: {path}")


def _write_refresh_file(path, content):
    if path.is_file() and path.read_text(encoding="utf-8") == content:
        return
    descriptor, temporary_name = tempfile.mkstemp(prefix=".refresh.", dir=path.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(content)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _write_refresh_bytes(path, content, mode=0o600):
    descriptor, temporary_name = tempfile.mkstemp(prefix=".refresh.", dir=path.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(content)
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _snapshot_refresh_files(paths):
    snapshot = {}
    for path in paths:
        path = Path(path)
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise ValueError(f"Refresh requires regular files: {path}")
        snapshot[path] = (
            None
            if not path.exists()
            else (path.read_bytes(), stat.S_IMODE(path.stat().st_mode))
        )
    return snapshot


def _restore_refresh_files(snapshot):
    for path, state in snapshot.items():
        if path.is_symlink() or path.exists():
            path.unlink()
        if state is not None:
            content, mode = state
            _write_refresh_bytes(path, content, mode)


def _run_refresh_transaction(paths, operation):
    snapshot = _snapshot_refresh_files(paths)
    try:
        operation()
    except BaseException:
        _restore_refresh_files(snapshot)
        raise


def load_runtime_snapshot(path, config, *, require_assets=True):
    """Load the snapshot for comparison, ignoring settings used only by qm clone."""
    snapshot = load_config(path, require_assets=require_assets)
    previous = snapshot["proxmox"]
    current = config["proxmox"]
    if "vulnbox" in previous and "vulnbox" in current:
        previous["clone_mode"] = current["clone_mode"]
        for key in ("clone_mode", "clone_modes"):
            previous["vulnbox"][key] = current["vulnbox"][key]
    return snapshot


def refresh_router(config, settings, output):
    output = Path(output)
    snapshot = output / "settings.toml"
    router_root = output / "router"
    firewall = router_root / "common.nft"
    archive = output / "router.tar.gz"
    if (
        output.is_symlink()
        or not output.is_dir()
        or router_root.is_symlink()
        or not router_root.is_dir()
        or any(
            path.is_symlink() or not path.is_file()
            for path in (snapshot, firewall)
        )
        or archive.is_symlink()
        or (archive.exists() and not archive.is_file())
    ):
        raise ValueError("Router refresh requires an existing, regular runtime bundle")
    original = load_runtime_snapshot(snapshot, config)
    original["router"]["wan_ssh_sources"] = config["router"]["wan_ssh_sources"]
    original["router"]["wan_ssh_public"] = config["router"]["wan_ssh_public"]
    # Bundles predating the size limit also need the new installer when
    # refreshing with the default settings.
    registry_changed = (
        original["router"]["registry"] != config["router"]["registry"]
        or not (router_root / "routerlib/registry.py").is_file()
    )
    original["router"]["registry"] = config["router"]["registry"]
    if original != config:
        raise ValueError(
            "Only router WAN SSH and registry settings may change in a router refresh"
        )

    updates = {firewall: router_rules(config)}
    snapshot_content = Path(settings).read_text()
    registry_path = router_root / "registry.yml"
    if registry_changed:
        package = host_bundle(config)
        updates.update(
            {
                output / name: content
                for name, content in package.items()
                if name.startswith("router/")
            }
        )
        if config["router"]["registry"]["enabled"]:
            updates[registry_path] = (ROOT / "router/registry.yml").read_text()

    _validate_refresh_paths(output, [*updates, snapshot, registry_path])
    refresh_paths = [*updates, snapshot, registry_path, archive]

    def apply():
        for path, content in updates.items():
            path.parent.mkdir(mode=0o700, exist_ok=True)
            _write_refresh_file(path, content)
        if registry_changed and not config["router"]["registry"]["enabled"]:
            registry_path.unlink(missing_ok=True)
        create_archives(output, roles=("router",))
        _write_refresh_file(snapshot, snapshot_content)

    _run_refresh_transaction(refresh_paths, apply)


def extend_admins(config, settings, output):
    """Add administrator peers without rotating deployed WireGuard keys."""
    from vpn.generate import client, keypair, wg

    output = Path(output)
    snapshot = output / "settings.toml"
    existing = load_runtime_snapshot(snapshot, config)
    previous_count = existing["admins"]
    existing["admins"] = config["admins"]
    if existing != config or config["admins"] <= previous_count:
        raise ValueError("Only an increase in administrator peers is supported")

    server_path = output / "wireguard/server/wg-admin.conf"
    bundled_path = output / "vpn/server/wg-admin.conf"
    host_path = output / "vpn/host.json"
    admin_dir = output / "wireguard/admins"
    for path in (snapshot, server_path, bundled_path, host_path, admin_dir):
        if path.is_symlink() or not path.exists():
            raise ValueError(f"Missing or unsafe existing runtime path: {path}")
    original = server_path.read_text()
    if bundled_path.read_text() != original:
        raise ValueError("Bundled admin server differs from WireGuard server")
    if original.count("\n# admin-") != previous_count:
        raise ValueError("Existing admin peer count does not match settings")
    private_match = re.search(r"(?m)^PrivateKey = ([A-Za-z0-9+/=]+)$", original)
    if private_match is None:
        raise ValueError("Existing admin server has no private key")
    server_public = wg("pubkey", private_match[1] + "\n")
    layout = network_layout(config)
    allowed_ips = ", ".join(str(network) for network in layout["allowed_networks"])
    updated = original
    added = {}
    for number in range(1, config["admins"] + 1):
        name = f"admin-{number:02}"
        address = layout["admin_vpn"].network_address + number + 1
        path = admin_dir / f"{name}.conf"
        if number <= previous_count:
            if path.is_symlink() or not path.is_file():
                raise ValueError(f"Missing existing administrator peer: {name}")
            continue
        if path.exists() or path.is_symlink():
            raise ValueError(f"Refusing to replace administrator peer: {name}")
        private, public = keypair()
        psk = wg("genpsk")
        added[path] = client(
            private,
            address,
            server_public,
            psk,
            config["vpn"]["endpoint"],
            config["vpn"]["admin_port"],
            allowed_ips,
        )
        updated += (
            f"\n# {name}\n[Peer]\nPublicKey = {public}\n"
            f"PresharedKey = {psk}\nAllowedIPs = {address}/32\n"
        )
    generated = render(config)
    new_host = generated["vpn/host.json"]
    if host_path.read_text() != render(load_config(snapshot))["vpn/host.json"]:
        raise ValueError("Existing VPN host settings differ from rendered settings")
    updates = {
        **added,
        server_path: updated,
        bundled_path: updated,
        host_path: new_host,
        snapshot: Path(settings).read_text(),
    }
    refresh_paths = [*updates, output / "vpn.tar.gz"]

    def apply():
        for path, content in updates.items():
            _write_refresh_file(path, content)
        create_archives(output, roles=("vpn",), wireguard_server=output / "wireguard/server")

    _run_refresh_transaction(refresh_paths, apply)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=ROOT / "settings.toml")
    parser.add_argument("--output", type=Path, default=ROOT / "runtime")
    parser.add_argument(
        "--router-arch",
        choices=("amd64", "arm64"),
        default="amd64",
        help="router CPU architecture (Linux; default: amd64)",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--monitoring", action="store_true",
                      help="write add-ons for already installed hosts to a new output directory, without generating keys")
    mode.add_argument(
        "--refresh-router",
        action="store_true",
        help="refresh WAN SSH rules and router archive in an existing runtime, preserving VPN keys",
    )
    mode.add_argument(
        "--extend-admins",
        action="store_true",
        help="add admin VPN peers in an existing runtime without rotating keys",
    )
    args = parser.parse_args()
    output_created = False
    try:
        config = load_config(args.config, require_assets=not args.monitoring)
        if config["proxmox"]["enabled"] and args.router_arch != "amd64":
            raise ValueError("Proxmox provisioning requires an amd64 router bundle")
        if args.refresh_router:
            refresh_router(config, args.config, args.output)
            print(f"Refreshed router bundle in {args.output}; WireGuard keys unchanged.")
            return
        if args.extend_admins:
            extend_admins(config, args.config, args.output)
            print(f"Extended admin VPN peers in {args.output}; existing keys unchanged.")
            return
        if args.monitoring:
            write_bundle(args.output, monitoring_bundle(config))
            output_created = True
            build_router_metrics(args.output, args.router_arch)
            create_archives(args.output)
            print(f"Rendered monitoring add-ons in {args.output}; no WireGuard keys or game credentials included.")
            return
        files = render(config)
        files["settings.toml"] = args.config.read_text()
        write_bundle(args.output, files)
        output_created = True
        build_router_metrics(args.output, args.router_arch)
        generate_wireguard(config, args.output)
        create_archives(args.output)
    except (ValueError, TypeError, OSError, subprocess.CalledProcessError) as error:
        if output_created and Path(args.output).is_dir():
            shutil.rmtree(args.output)
        detail = (
            error.stderr
            if isinstance(error, subprocess.CalledProcessError)
            else str(error)
        )
        parser.exit(1, f"Render failed: {detail or error}\n")
    print(
        f"Rendered {len(config['teams']['entries'])} teams into {args.output}. No host configuration was applied."
    )


if __name__ == "__main__":
    main()
