#!/usr/bin/env python3
"""Validate collector bind addresses and render per-gateway mTLS inputs."""

import argparse
import ipaddress
import sys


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


def render_inputs(addresses: list[str], base: str) -> str:
    return ''.join(
        f'''input(type="imtcp" address="{ip}" port="6514" ruleset="forcadAuditCollector"
      streamDriver.name="gtls" streamDriver.mode="1"
      streamDriver.authMode="x509/name" streamDriver.prioritizeSAN="on"
      permittedPeer="*.audit.forcad" streamDriver.checkExtendedKeyPurpose="on"
      streamDriver.CAFile="{base}/ca.pem"
      streamDriver.CertFile="{base}/server.crt"
      streamDriver.KeyFile="{base}/server.key")
'''
        for ip in addresses
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file', help='newline-delimited IP list')
    parser.add_argument('--config', action='store_true', help='output rsyslog TLS inputs instead')
    args = parser.parse_args()
    try:
        with open(args.file, encoding='ascii') as stream:
            addresses = parse_gateways(stream.readlines())
    except (OSError, UnicodeError, ValueError) as error:
        parser.error(str(error))
    if args.config:
        sys.stdout.write(render_inputs(addresses, '/etc/forcad/audit-collector'))
    else:
        print('\n'.join(addresses))


if __name__ == '__main__':
    main()
