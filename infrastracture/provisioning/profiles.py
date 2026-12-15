"""Build NoCloud user-data and network-config for provisioned guests."""

import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

VULNBOX_PACKAGES = (
    "docker.io",
    "docker-compose",
    "docker-buildx",
    "make",
    "git",
    "diffutils",
)
SHA512_CRYPT = re.compile(
    r"\$6\$(?:rounds=\d+\$)?[./A-Za-z0-9]{1,16}\$[./A-Za-z0-9]{86}\Z"
)


def _network_config(vm: dict[str, Any]) -> dict[str, Any]:
    nics = vm["nics"]
    if not nics:
        raise ValueError("a guest must have at least one NIC")

    gateway_count = sum(nic["gateway"] is not None for nic in nics)
    if gateway_count != 1:
        raise ValueError("a guest must have exactly one default-gateway NIC")

    config = []
    for nic in nics:
        address = nic["address"]
        gateway = nic["gateway"]
        if gateway is not None and address is None:
            raise ValueError("a default gateway requires a static NIC address")

        if address is None:
            subnet = {"type": "manual"}
        else:
            subnet = {"type": "static", "address": address}
            if gateway is not None:
                subnet["gateway"] = gateway
                if vm["dns"]:
                    subnet["dns_nameservers"] = vm["dns"]

        config.append(
            {
                "type": "physical",
                "name": nic["name"],
                "mac_address": nic["mac"].lower(),
                "subnets": [subnet],
            }
        )

    return {"version": 1, "config": config}


def _daemon_config(mirror: str) -> dict[str, Any]:
    config: dict[str, Any] = {
        "log-driver": "json-file",
        "log-opts": {"max-size": "10m", "max-file": "3"},
    }
    if not isinstance(mirror, str):
        raise ValueError("vulnbox mirror must be a URL or an empty string")
    if not mirror:
        return config

    parsed = urlsplit(mirror)
    try:
        parsed.port
    except ValueError:
        raise ValueError("vulnbox mirror must be a valid HTTP(S) URL") from None
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
    ):
        raise ValueError("vulnbox mirror must be a valid HTTP(S) URL")

    config["registry-mirrors"] = [mirror]
    if parsed.scheme == "http":
        config["insecure-registries"] = [parsed.netloc]
    return config


def _json_text(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def _vulnbox_setup() -> str:
    script = Path(__file__).parent / "profiles" / "vulnbox.sh"
    return script.read_text(encoding="utf-8")


def cloud_init(
    vm: dict[str, Any],
    public_keys: list[str],
    password_hash: str | None,
) -> tuple[str, str]:
    """Return NoCloud user-data and version-1 network-config documents."""
    role = vm["role"]
    if role not in {"router", "vpn", "forcad", "vulnbox"}:
        raise ValueError(f"unsupported VM role: {role!r}")

    is_vulnbox = role == "vulnbox"
    kind = vm.get("kind") if is_vulnbox else None
    if is_vulnbox and kind not in {"player", "npc"}:
        raise ValueError("vulnbox kind must be 'player' or 'npc'")
    is_player = is_vulnbox and kind == "player"
    if is_player:
        if not isinstance(password_hash, str) or not SHA512_CRYPT.fullmatch(
            password_hash
        ):
            raise ValueError("player VMs require a SHA512-crypt password hash")
    elif password_hash is not None:
        raise ValueError("password hashes are allowed only for player VMs")

    organizer = {
        "name": "organizator",
        "shell": "/bin/bash",
        "groups": ["sudo", "docker"] if is_vulnbox else ["sudo"],
        "lock_passwd": True,
        "sudo": "ALL=(ALL) NOPASSWD:ALL",
        "ssh_authorized_keys": public_keys,
    }
    users = [organizer]
    if is_player:
        users.append(
            {
                "name": "user",
                "shell": "/bin/bash",
                "groups": ["sudo", "docker"],
                "lock_passwd": False,
                "hashed_passwd": password_hash,
                "sudo": "ALL=(ALL) NOPASSWD:ALL",
            }
        )

    sshd_config = "\n".join(
        (
            "PermitRootLogin no",
            f"PasswordAuthentication {'yes' if is_player else 'no'}",
            "KbdInteractiveAuthentication no",
            "PermitEmptyPasswords no",
            "",
            "Match User organizator",
            "    PasswordAuthentication no",
            "    KbdInteractiveAuthentication no",
            "    AuthenticationMethods publickey",
            "Match all",
            "",
        )
    )
    udev_rules = (
        "\n".join(
            f'SUBSYSTEM=="net", ACTION=="add", ATTR{{address}}=="{nic["mac"].lower()}", '
            f'NAME="{nic["name"]}"'
            for nic in vm["nics"]
        )
        + "\n"
    )
    write_files = [
        {
            "path": "/etc/network/interfaces",
            "permissions": "0644",
            "content": vm["interfaces"],
        },
        {
            "path": "/etc/cloud/cloud.cfg.d/99-disable-network-config.cfg",
            "permissions": "0644",
            "content": "network:\n  config: disabled\n",
        },
        {
            "path": "/etc/udev/rules.d/70-forcad-net.rules",
            "permissions": "0644",
            "content": udev_rules,
        },
        {
            "path": "/etc/ssh/sshd_config.d/00-forcad.conf",
            "permissions": "0644",
            "content": sshd_config,
        },
    ]
    runcmd = [
        "set -e",
        ["/bin/rm", "-f", "/etc/network/interfaces.d/50-cloud-init"],
        ["systemctl", "restart", "ssh.service"],
        ["systemctl", "restart", "networking.service"],
    ]
    if is_vulnbox:
        write_files.extend(
            (
                {
                    "path": "/etc/docker/daemon.json",
                    "permissions": "0644",
                    "content": _json_text(_daemon_config(vm["mirror"])),
                },
                {
                    "path": "/usr/local/sbin/forcad-vulnbox-setup",
                    "permissions": "0755",
                    "content": _vulnbox_setup(),
                },
            )
        )
        runcmd.extend(
            (
                ["systemctl", "enable", "docker.service"],
                ["systemctl", "restart", "docker.service"],
                ["/usr/local/sbin/forcad-vulnbox-setup"],
            )
        )

    user_data = {
        "hostname": vm["name"],
        "preserve_hostname": False,
        "manage_etc_hosts": True,
        "ssh_pwauth": is_player,
        "disable_root": True,
        "users": users,
        "write_files": write_files,
        "runcmd": runcmd,
    }
    if is_vulnbox:
        user_data["groups"] = ["docker"]
        user_data["package_update"] = True
        user_data["package_upgrade"] = False
        user_data["packages"] = VULNBOX_PACKAGES
    user_text = "#cloud-config\n" + _json_text(user_data)
    network_text = _json_text(_network_config(vm))
    return user_text, network_text
