#!/usr/bin/env python3
"""Fail closed before creating any VM when operator inventory disagrees with rendered networks."""

import csv
import ipaddress
import re
import sys
from itertools import chain
from pathlib import Path

SAFE_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
INVENTORY_COLUMNS = (
    "vmid", "name", "ip_cidr", "gateway", "bridge", "vlan", "cores", "memory",
    "apt_mirror", "docker_mirror", "disk",
)
NETWORK_COLUMNS = ("name", "ip_cidr", "gateway", "vlan")


def rows(path, columns):
    with open(path, newline="", encoding="utf-8-sig") as stream:
        lines = (line for line in stream if line.strip() and not line.startswith("#"))
        try:
            header = next(lines)
        except StopIteration:
            raise ValueError(f"{path}: empty CSV") from None
        separator = ";" if ";" in header else ","
        reader = csv.DictReader(chain((header,), lines), delimiter=separator, strict=True)
        if tuple(reader.fieldnames or ()) != columns:
            raise ValueError(f"{path}: expected columns {';'.join(columns)}")
        for row in reader:
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"{path}: malformed CSV row")
            yield row


def network_key(row):
    interface = ipaddress.ip_interface(row["ip_cidr"])
    gateway = ipaddress.ip_address(row["gateway"])
    if interface.version != 4 or gateway.version != 4 or gateway not in interface.network:
        raise ValueError(f"{row['ip_cidr']}: invalid IPv4 network/gateway {gateway}")
    vlan = row["vlan"]
    if vlan and (not vlan.isdecimal() or not 1 <= int(vlan) <= 4094):
        raise ValueError(f"invalid VLAN: {vlan!r}")
    return str(interface), str(gateway), vlan


def validate(inventory, network, clients):
    rendered = set()
    for row in rows(network, NETWORK_COLUMNS):
        key = network_key(row)
        if key in rendered:
            raise ValueError(f"{network}: duplicate network {key}")
        rendered.add(key)
    seen_names, seen_ids, seen_networks = set(), set(), set()
    count = 0
    for row in rows(inventory, INVENTORY_COLUMNS):
        name, vmid = row["name"], row["vmid"]
        if not SAFE_NAME.fullmatch(name) or not vmid.isdecimal():
            raise ValueError(f"unsafe VM name or VMID: {name!r}, {vmid!r}")
        if name in seen_names or vmid in seen_ids:
            raise ValueError(f"duplicate VM name or VMID: {name}, {vmid}")
        seen_names.add(name)
        seen_ids.add(vmid)
        key = network_key(row)
        if key in seen_networks:
            raise ValueError(f"duplicate VM network: {key}")
        seen_networks.add(key)
        if key not in rendered:
            raise ValueError(f"{name}: {key} missing in rendered network.csv")
        for field in ("bridge", "cores", "memory", "disk"):
            if not re.fullmatch(r"[a-zA-Z0-9_.-]*", row[field]):
                raise ValueError(f"{name}: unsafe {field}")
        for field in ("apt_mirror", "docker_mirror"):
            if row[field] and not re.fullmatch(r"https?://[a-zA-Z0-9_.:/{}-]+", row[field]):
                raise ValueError(f"{name}: unsafe {field}")
        directory = Path(clients) / name
        if not (directory / "client.crt").is_file() or not (directory / "client.key").is_file():
            raise ValueError(f"{name}: missing client.crt/client.key")
        count += 1
    if not count:
        raise ValueError("inventory has no VMs")


if __name__ == "__main__":
    try:
        validate(*sys.argv[1:])
    except (ValueError, OSError, csv.Error) as exc:
        sys.exit(f"ERROR: {exc}")
