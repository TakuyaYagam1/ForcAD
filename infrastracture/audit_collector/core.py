"""Inventory validation and deterministic collector configuration rendering."""

from __future__ import annotations

import csv
import ipaddress
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping, Sequence

CLIENT_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
DEFAULT_RETENTION_DAYS = 30
DEFAULT_MAX_SIZE_BYTES = 10_000_000_000


@dataclass(frozen=True)
class InventoryIdentity:
    """One VM identity bound to one source address and one team gateway."""

    name: str
    ip: str
    gateway: str
    vmid: int | None = None
    vlan: int | None = None
    bridge: str | None = None


@dataclass(frozen=True)
class RetentionPolicy:
    """Explicit bounds for operator-managed evidence retention.

    Event files are archived locally before deletion. The archive workflow
    verifies the checksum and fsyncs both archive metadata and data first.
    """

    days: int = DEFAULT_RETENTION_DAYS
    max_bytes: int = DEFAULT_MAX_SIZE_BYTES

    def __post_init__(self) -> None:
        if type(self.days) is not int or not 1 <= self.days <= 3650:
            raise ValueError("retention days must be an integer from 1 to 3650")
        if type(self.max_bytes) is not int or not 1_000_000 <= self.max_bytes <= 10**15:
            raise ValueError("max size must be an integer from 1000000 to 1000000000000000")

    def directives(self) -> str:
        return (
            f"# retention_days={self.days}\n"
            f"# max_size_bytes={self.max_bytes}\n"
            "# automatic deletion: enabled only after archive+checksum+fsync succeeds\n"
            "# Archives remain local under audit_collector.export_dir/audit-archive; they are not external backups.\n"
        )


def parse_gateways(lines: Iterable[str]) -> list[str]:
    """Parse and validate a newline-delimited local IPv4 gateway list."""

    addresses: set[ipaddress.IPv4Address] = set()
    for raw in lines:
        text = raw.strip()
        if not text or text.startswith("#"):
            continue
        address = ipaddress.IPv4Address(text)
        if address.is_unspecified or address.is_loopback or address.is_multicast or address.is_link_local:
            raise ValueError(f"not a team gateway address: {text}")
        addresses.add(address)
    if not 1 <= len(addresses) <= 32:
        raise ValueError("require 1 to 32 unique IPv4 gateway addresses")
    return [str(ip) for ip in sorted(addresses)]


def _rows(records: object) -> list[Mapping[str, object]]:
    if isinstance(records, Mapping):
        records = records.get("teams", records.get("identities", records))
    if isinstance(records, (str, bytes)) or not isinstance(records, Sequence):
        raise ValueError("inventory must contain a sequence of mappings")
    rows = list(records)
    if not rows or not all(isinstance(row, Mapping) for row in rows):
        raise ValueError("inventory must contain a non-empty sequence of mappings")
    return rows  # type: ignore[return-value]


def _value(row: Mapping[str, object], *keys: str) -> object:
    for key in keys:
        value = row.get(key)
        if value not in (None, ""):
            return value
    return None


def validate_inventory(records: object, gateways: Iterable[str]) -> tuple[InventoryIdentity, ...]:
    """Validate derived inventory without requiring a legacy CSV schema."""

    gateway_list = parse_gateways(gateways)
    gateway_set = set(gateway_list)
    seen_names: set[str] = set()
    seen_ips: set[str] = set()
    seen_gateways: set[str] = set()
    identities: list[InventoryIdentity] = []
    for row in _rows(records):
        raw_name = _value(row, "name", "client", "client_name", "id")
        raw_ip = _value(row, "ip", "ip_address", "team_ip", "vulnbox", "ip_cidr", "address")
        raw_gateway = _value(row, "gateway", "gateway_ip", "team_gateway")
        if not all(isinstance(value, str) for value in (raw_name, raw_ip, raw_gateway)):
            raise ValueError("inventory rows require name, IP, and gateway")
        name = raw_name
        if len(name) > 63 or not CLIENT_NAME.fullmatch(name):
            raise ValueError(f"invalid client name: {name!r}")
        try:
            interface = ipaddress.IPv4Interface(raw_ip if "/" in raw_ip else f"{raw_ip}/32")
            gateway = ipaddress.IPv4Address(raw_gateway)
        except ValueError as error:
            raise ValueError(f"{name}: invalid IPv4 identity or gateway") from error
        if "/" not in raw_ip:
            # A bare host address needs the gateway's network to establish the
            # identity binding; current generated inventories include a CIDR.
            raise ValueError(f"{name}: IP must include its network prefix")
        ip = str(interface.ip)
        gateway_text = str(gateway)
        if gateway == interface.ip or gateway not in interface.network or gateway_text not in gateway_set:
            raise ValueError(f"{name}: gateway is not in the VM network and configured gateway list")
        if name in seen_names or ip in seen_ips or gateway_text in seen_gateways:
            raise ValueError(f"{name}: duplicate client name, IP, or gateway")
        vmid = _value(row, "vmid", "id_vmid")
        if vmid is not None:
            try:
                vmid = int(vmid)
            except (TypeError, ValueError) as error:
                raise ValueError(f"{name}: invalid VMID") from error
            if vmid < 100:
                raise ValueError(f"{name}: invalid VMID")
        vlan = _value(row, "vlan", "tag")
        if vlan is not None:
            try:
                vlan = int(vlan)
            except (TypeError, ValueError) as error:
                raise ValueError(f"{name}: invalid VLAN") from error
            if not 1 <= vlan <= 4094:
                raise ValueError(f"{name}: invalid VLAN")
        bridge = _value(row, "bridge")
        if bridge is not None and (not isinstance(bridge, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{0,14}", bridge)):
            raise ValueError(f"{name}: invalid bridge")
        seen_names.add(name)
        seen_ips.add(ip)
        seen_gateways.add(gateway_text)
        identities.append(InventoryIdentity(name, ip, gateway_text, vmid, vlan, bridge))
    return tuple(identities)


def _load_rows(path: Path) -> object:
    if path.suffix.lower() == ".json":
        return json.loads(path.read_text(encoding="utf-8"))
    with path.open(newline="", encoding="utf-8-sig") as stream:
        reader = csv.DictReader((line for line in stream if line.strip() and not line.lstrip().startswith("#")))
        if not reader.fieldnames:
            raise ValueError("empty inventory")
        return list(reader)


def load_inventory(path: str | Path, gateways: Iterable[str]) -> tuple[InventoryIdentity, ...]:
    """Load JSON or generic CSV mappings and apply the same validation."""

    return validate_inventory(_load_rows(Path(path)), gateways)


def _identity_parts(identity: InventoryIdentity | Sequence[str]) -> tuple[str, str, str]:
    if isinstance(identity, InventoryIdentity):
        return identity.name, identity.ip, identity.gateway
    if len(identity) != 3:
        raise ValueError("identity tuples must contain name, IP, and gateway")
    return tuple(str(value) for value in identity)  # type: ignore[return-value]


def render_inputs(
    identities: Iterable[InventoryIdentity | Sequence[str]],
    base: str = "/etc/forcad/audit-collector",
    listen_port: int = 6514,
) -> str:
    if type(listen_port) is not int or not 1 <= listen_port <= 65535:
        raise ValueError("listen port must be a TCP port")
    """Render mutually authenticated rsyslog listeners for each identity."""

    rows = [_identity_parts(identity) for identity in identities]
    return "".join(
        f'''ruleset(name="forcadAuditVM{index}") {{
    if $fromhost-ip != "{ip}" then stop
    set $!forcad_vm = "{name}";
    call forcadAuditCollector
}}
input(type="imtcp" address="{gateway}" port="{listen_port}" ruleset="forcadAuditVM{index}"
      streamDriver.name="gtls" streamDriver.mode="1"
      streamDriver.authMode="x509/name" streamDriver.prioritizeSAN="on"
      permittedPeer="{name}.audit.forcad" streamDriver.checkExtendedKeyPurpose="on"
      streamDriver.CAFile="{base}/ca.pem"
      streamDriver.CertFile="{base}/server.crt"
      streamDriver.KeyFile="{base}/server.key")
'''
        for index, (name, ip, gateway) in enumerate(rows)
    )


def render_collector_config(
    identities: Iterable[InventoryIdentity | Sequence[str]],
    base: str = "/etc/forcad/audit-collector",
    policy: RetentionPolicy | None = None,
    listen_port: int = 6514,
) -> str:
    """Render complete rsyslog configuration with explicit evidence bounds."""

    policy = policy or RetentionPolicy()
    return f'''# Generated by the ForcAD audit collector bundle.
# Retention is an operator-controlled bound; this file never deletes evidence.
{policy.directives()}
module(load="imtcp")

template(name="forcadAuditPath" type="list") {{
    constant(value="/var/log/forcad/audit/")
    property(name="fromhost-ip" securePath="replace")
    constant(value="/events.jsonl.gz")
}}

template(name="forcadAuditEvent" type="list") {{
    constant(value="{{\\"received_utc\\":\\"")
    property(name="timegenerated" dateFormat="rfc3339" date.inUTC="on" format="json")
    constant(value="\\",\\"source_ip\\":\\"")
    property(name="fromhost-ip" format="json")
    constant(value="\\",\\"vm_id\\":\\"")
    property(name="$!forcad_vm" format="json")
    constant(value="\\",\\"facility\\":\\"")
    property(name="syslogfacility-text" format="json")
    constant(value="\\",\\"hostname_claim\\":\\"")
    property(name="hostname" format="json")
    constant(value="\\",\\"program\\":\\"")
    property(name="programname" format="json")
    constant(value="\\",\\"message\\":\\"")
    property(name="msg" format="json")
    constant(value="\\"}}\\n")
}}

ruleset(name="forcadAuditCollector") {{
    if $syslogfacility-text == "local6" or $syslogfacility-text == "authpriv" or $syslogfacility-text == "auth" then {{
        action(type="omfile" dynaFile="forcadAuditPath" template="forcadAuditEvent"
               createDirs="on" dirCreateMode="0750" fileCreateMode="0640"
               dirOwner="root" dirGroup="adm" fileOwner="root" fileGroup="adm"
               zipLevel="6" veryRobustZip="on" ioBufferSize="64k"
               flushOnTXEnd="off" asyncWriting="on" flushInterval="1" sync="on")
    }}
    stop
}}

{render_inputs(identities, base, listen_port)}'''


def collector_install_args(
    gateways: Iterable[str],
    identity_map: str,
    export_dir: str | None,
    policy: RetentionPolicy,
) -> list[str]:
    """Build explicit installer arguments for a rendered router bundle."""

    validated = parse_gateways(gateways)
    if not isinstance(identity_map, str) or not identity_map:
        raise ValueError("identity map path is required")
    args: list[str] = []
    for gateway in validated:
        args.extend(("--gateway-ip", gateway))
    args.extend(("--identity-map", identity_map))
    if export_dir is not None:
        if not isinstance(export_dir, str) or not export_dir.startswith("/"):
            raise ValueError("export directory must be absolute")
        args.extend(("--export-dir", export_dir))
    args.extend(("--retention-days", str(policy.days), "--max-size-bytes", str(policy.max_bytes)))
    return args
