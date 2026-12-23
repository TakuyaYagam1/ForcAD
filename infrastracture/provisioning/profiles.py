"""Build NoCloud user-data and network-config for provisioned guests."""

import ipaddress
import json
import re
from typing import Any
from urllib.parse import urlsplit

VULNBOX_PACKAGES = (
    "docker.io",
    "docker-cli",
    "docker-compose",
    "docker-buildx",
)
AUDIT_PACKAGES = ("auditd", "rsyslog-gnutls")
AUDIT_CLIENT_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
_AUDIT_FIELDS = {
    "enabled",
    "collector_gateway",
    "listen_port",
    "client_name",
    "ca_pem",
    "client_cert",
    "client_key",
}
SHA512_CRYPT = re.compile(
    r"\$6\$(?:rounds=\d+\$)?[./A-Za-z0-9]{1,16}\$[./A-Za-z0-9]{86}\Z"
)


def validate_audit(audit: Any, role: str) -> dict[str, Any] | None:
    """Validate and return an enabled Vulnbox audit profile."""
    if audit is None:
        return None
    if not isinstance(audit, dict):
        raise ValueError("vm.audit must be a mapping")
    enabled = audit.get("enabled")
    if type(enabled) is not bool:
        raise ValueError("vm.audit.enabled must be a boolean")
    if not enabled:
        return None
    if role != "vulnbox":
        raise ValueError("vm.audit is supported only for vulnbox guests")
    if set(audit) != _AUDIT_FIELDS:
        raise ValueError("enabled vm.audit must contain exactly the audit fields")

    gateway = audit["collector_gateway"]
    if not isinstance(gateway, str):
        raise ValueError("vm.audit.collector_gateway must be an IPv4 address")
    try:
        parsed_gateway = ipaddress.IPv4Address(gateway)
    except ipaddress.AddressValueError:
        raise ValueError("vm.audit.collector_gateway must be an IPv4 address") from None
    if str(parsed_gateway) != gateway:
        raise ValueError("vm.audit.collector_gateway must be canonical")

    listen_port = audit["listen_port"]
    if (
        isinstance(listen_port, bool)
        or not isinstance(listen_port, int)
        or not 1 <= listen_port <= 65535
    ):
        raise ValueError("vm.audit.listen_port must be a TCP port")

    client_name = audit["client_name"]
    if (
        not isinstance(client_name, str)
        or len(client_name) > 63
        or not AUDIT_CLIENT_NAME.fullmatch(client_name)
    ):
        raise ValueError("vm.audit.client_name must be a lowercase DNS name")

    for field in ("ca_pem", "client_cert"):
        value = audit[field]
        if (
            not isinstance(value, str)
            or "\x00" in value
            or not value.startswith("-----BEGIN CERTIFICATE-----")
            or "-----END CERTIFICATE-----" not in value
        ):
            raise ValueError(f"vm.audit.{field} must be PEM data")

    value = audit["client_key"]
    if (
        not isinstance(value, str)
        or "\x00" in value
        or re.match(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----", value) is None
        or re.search(r"-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----", value) is None
    ):
        raise ValueError("vm.audit.client_key must be PEM data")

    return {
        "enabled": True,
        "collector_gateway": gateway,
        "listen_port": listen_port,
        "client_name": client_name,
        "ca_pem": audit["ca_pem"],
        "client_cert": audit["client_cert"],
        "client_key": audit["client_key"],
    }


def _audit_files(audit: dict[str, Any]) -> list[dict[str, str]]:
    gateway = audit["collector_gateway"]
    port = audit["listen_port"]
    forwarding = (
        "# Audit dispatcher emits local6; sshd authentication uses auth/authpriv.\n"
        "if ($syslogfacility-text == 'local6' or "
        "$syslogfacility-text == 'authpriv' or "
        "$syslogfacility-text == 'auth') then {\n"
        "    action(type=\"omfwd\" "
        f"target=\"{gateway}\" port=\"{port}\" protocol=\"tcp\" "
        "StreamDriver=\"gtls\" StreamDriverMode=\"1\" "
        "StreamDriverAuthMode=\"x509/name\" "
        "StreamDriverPermittedPeers=\"router.audit.forcad\" "
        "StreamDriver.CAFile=\"/etc/rsyslog.d/forcad-collector-ca.pem\" "
        "StreamDriver.CertFile=\"/etc/rsyslog.d/forcad-client.crt\" "
        "StreamDriver.KeyFile=\"/etc/rsyslog.d/forcad-client.key\" "
        "queue.type=\"LinkedList\" queue.filename=\"forcad-forward\" "
        "queue.spoolDirectory=\"/var/spool/rsyslog\" "
        "queue.maxDiskSpace=\"1g\" queue.size=\"10000\" "
        "queue.saveOnShutdown=\"on\" action.resumeRetryCount=\"-1\")\n"
        "}\n"
    )
    audit_rules = (
        "-a always,exit -F arch=b64 -S execve -S execveat "
        "-F auid>=1000 -F auid!=4294967295 -k forcad-exec\n"
        "-a always,exit -F arch=b32 -S execve -S execveat "
        "-F auid>=1000 -F auid!=4294967295 -k forcad-exec\n"
    )
    audit_plugin = (
        "active = yes\n"
        "direction = out\n"
        "path = /usr/sbin/audisp-syslog\n"
        "type = always\n"
        "args = LOG_INFO LOG_LOCAL6\n"
        "format = string\n"
    )
    readiness = (
        "[Unit]\n"
        "Description=ForcAD audit forwarding readiness\n"
        "Requires=auditd.service rsyslog.service\n"
        "After=auditd.service rsyslog.service\n"
        "\n"
        "[Service]\n"
        "Type=oneshot\n"
        "RemainAfterExit=yes\n"
        "ExecStart=/bin/sh -eu -c 'systemctl is-active --quiet auditd.service && "
        "systemctl is-active --quiet rsyslog.service && test -s "
        "/etc/audit/rules.d/50-forcad-exec.rules'\n"
        "\n"
        "[Install]\n"
        "WantedBy=multi-user.target\n"
    )
    return [
        {
            "path": "/etc/rsyslog.d/forcad-collector-ca.pem",
            "permissions": "0600",
            "content": audit["ca_pem"],
        },
        {
            "path": "/etc/rsyslog.d/forcad-client.crt",
            "permissions": "0600",
            "content": audit["client_cert"],
        },
        {
            "path": "/etc/rsyslog.d/forcad-client.key",
            "permissions": "0600",
            "content": audit["client_key"],
        },
        {
            "path": "/etc/rsyslog.d/50-forcad-forward.conf",
            "permissions": "0600",
            "content": forwarding,
        },
        {
            "path": "/etc/audit/rules.d/50-forcad-exec.rules",
            "permissions": "0600",
            "content": audit_rules,
        },
        {
            "path": "/etc/audit/plugins.d/syslog.conf",
            "permissions": "0644",
            "content": audit_plugin,
        },
        {
            "path": "/etc/systemd/system/forcad-audit-ready.service",
            "permissions": "0644",
            "content": readiness,
        },
    ]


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


def cloud_init(
    vm: dict[str, Any],
    public_keys: list[str],
    password_hash: str | None,
) -> tuple[str, str]:
    """Return NoCloud user-data and version-1 network-config documents."""
    role = vm["role"]
    if role not in {"router", "vpn", "forcad", "vulnbox"}:
        raise ValueError(f"unsupported VM role: {role!r}")
    audit = validate_audit(vm.get("audit"), role)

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
        write_files.append(
            {
                "path": "/etc/docker/daemon.json",
                "permissions": "0644",
                "content": _json_text(_daemon_config(vm["mirror"])),
            }
        )
        runcmd.extend(
            (
                ["systemctl", "enable", "docker.service"],
                ["systemctl", "restart", "docker.service"],
            )
        )
        if audit is not None:
            write_files.extend(_audit_files(audit))
            runcmd.extend(
                (
                    ["systemctl", "enable", "--now", "auditd.service"],
                    ["/usr/sbin/augenrules", "--load"],
                    ["systemctl", "enable", "--now", "rsyslog.service"],
                    [
                        "/bin/sh",
                        "-eu",
                        "-c",
                        "mkdir -p /var/spool/rsyslog && rsyslogd -N1"
                        " && systemctl restart rsyslog.service"
                        " && systemctl restart auditd.service"
                        " && augenrules --load"
                        " && auditctl -l | grep -q forcad-exec"
                        " && auditctl -s",
                    ],
                    ["systemctl", "enable", "--now", "forcad-audit-ready.service"],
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
        user_data["packages"] = list(VULNBOX_PACKAGES)
        if audit is not None:
            user_data["packages"].extend(AUDIT_PACKAGES)
    user_text = "#cloud-config\n" + _json_text(user_data)
    network_text = _json_text(_network_config(vm))
    return user_text, network_text
