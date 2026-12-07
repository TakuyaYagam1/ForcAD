#!/usr/bin/env python3
"""Validate collector bind addresses and render per-gateway mTLS inputs."""

import argparse
import csv
import ipaddress
import re
import sys
from itertools import chain


def parse_gateways(lines: list[str]) -> list[str]:
    addresses: set[ipaddress.IPv4Address] = set()
    for raw in lines:
        text = raw.strip()
        if not text or text.startswith('#'):
            continue
        address = ipaddress.IPv4Address(text)
        if address.is_unspecified or address.is_loopback or address.is_multicast or address.is_link_local:
            raise ValueError(f'not a team gateway address: {text}')
        addresses.add(address)
    if not 1 <= len(addresses) <= 32:
        raise ValueError('require 1 to 32 unique IPv4 gateway addresses')
    return [str(ip) for ip in sorted(addresses)]


def parse_identities(path: str, gateways: list[str]) -> list[tuple[str, str, str]]:
    identities = []
    seen_names, seen_ips, seen_gateways = set(), set(), set()
    with open(path, newline='', encoding='utf-8-sig') as stream:
        lines = (line for line in stream if line.strip() and not line.startswith('#'))
        header = next(lines, None)
        if header is None:
            raise ValueError('empty VM inventory')
        separator = ';' if ';' in header else ','
        reader = csv.DictReader(chain((header,), lines), delimiter=separator, strict=True)
        if tuple(reader.fieldnames or ()) != (
            'vmid', 'name', 'ip_cidr', 'gateway', 'bridge', 'vlan', 'cores',
            'memory', 'apt_mirror', 'docker_mirror', 'disk',
        ):
            raise ValueError('VM inventory columns must match inventory.example.csv')
        for row in reader:
            if None in row or any(value is None for value in row.values()):
                raise ValueError('malformed VM inventory row')
            name = row['name']
            if not name or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', name) or len(name) > 63:
                raise ValueError(f'invalid client name: {name!r}')
            interface = ipaddress.IPv4Interface(row['ip_cidr'])
            gateway = ipaddress.IPv4Address(row['gateway'])
            ip = str(interface.ip)
            gateway_text = str(gateway)
            if gateway == interface.ip or gateway not in interface.network or gateway_text not in gateways:
                raise ValueError(f'{name}: gateway is not in the VM network and configured gateway list')
            if name in seen_names or ip in seen_ips or gateway_text in seen_gateways:
                raise ValueError(f'{name}: duplicate client name, IP, or gateway')
            seen_names.add(name)
            seen_ips.add(ip)
            seen_gateways.add(gateway_text)
            identities.append((name, ip, gateway_text))
    if not identities:
        raise ValueError('VM inventory has no identities')
    return identities


def render_inputs(identities: list[tuple[str, str, str]], base: str) -> str:
    return ''.join(
        f'''ruleset(name="forcadAuditVM{index}") {{
    if $fromhost-ip != "{ip}" then stop
    set $!forcad_vm = "{name}";
    call forcadAuditCollector
}}
input(type="imtcp" address="{gateway}" port="6514" ruleset="forcadAuditVM{index}"
      streamDriver.name="gtls" streamDriver.mode="1"
      streamDriver.authMode="x509/name" streamDriver.prioritizeSAN="on"
      permittedPeer="{name}.audit.forcad" streamDriver.checkExtendedKeyPurpose="on"
      streamDriver.CAFile="{base}/ca.pem"
      streamDriver.CertFile="{base}/server.crt"
      streamDriver.KeyFile="{base}/server.key")
'''
        for index, (name, ip, gateway) in enumerate(identities)
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file', help='newline-delimited IP list')
    parser.add_argument('--config', action='store_true', help='output rsyslog TLS inputs instead')
    parser.add_argument('--client-names', action='store_true', help='validate inventory and output client names')
    parser.add_argument('--identity-map', help='trusted operator VM inventory CSV')
    args = parser.parse_args()
    try:
        with open(args.file, encoding='ascii') as stream:
            addresses = parse_gateways(stream.readlines())
        if args.config or args.client_names:
            if not args.identity_map:
                raise ValueError('--config and --client-names require --identity-map')
            identities = parse_identities(args.identity_map, addresses)
    except (OSError, UnicodeError, ValueError, csv.Error) as error:
        parser.error(str(error))
    if args.config:
        sys.stdout.write(render_inputs(identities, '/etc/forcad/audit-collector'))
    elif args.client_names:
        print('\n'.join(name for name, _, _ in identities))
    else:
        print('\n'.join(addresses))


if __name__ == '__main__':
    main()
