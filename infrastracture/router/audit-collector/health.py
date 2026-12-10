#!/usr/bin/env python3
"""Probe mTLS on a team client, then check persisted events on the router."""

import argparse
import gzip
import ipaddress
import json
import socket
import ssl
import sys
import time
import uuid
from pathlib import Path


def open_event_log(path: Path):
    if path.suffix == '.gz':
        return gzip.open(path, 'rt', encoding='utf-8')
    return path.open(encoding='utf-8')


def wait_for_events(path: Path, markers: set[str], deadline: float) -> None:
    while time.monotonic() < deadline:
        if path.is_file():
            try:
                with open_event_log(path) as stream:
                    remaining = set(markers)
                    for line in stream:
                        try:
                            event = json.loads(line)
                        except json.JSONDecodeError:
                            # Earlier collector versions wrote malformed JSON lines.
                            continue
                        if event.get('facility') in ('local6', 'authpriv', 'auth'):
                            remaining.discard(event.get('message', '').strip())
                        if not remaining:
                            return
            except (EOFError, gzip.BadGzipFile):
                # The writer may still be finishing a gzip member.
                pass
        time.sleep(0.1)
    raise RuntimeError(f'No persisted TLS event(s) {markers} in {path}')


def tls_context(ca: Path, cert: Path | None = None, key: Path | None = None) -> ssl.SSLContext:
    context = ssl.create_default_context(cafile=str(ca))
    if cert is not None and key is not None:
        context.load_cert_chain(str(cert), str(key))
    return context


def probe(args: argparse.Namespace) -> None:
    nonce = uuid.uuid4().hex
    ca = Path(args.ca)
    context = tls_context(ca, Path(args.cert), Path(args.key))
    bogus_context = tls_context(ca)
    markers = {f'forcad-health-audit-{nonce}', f'forcad-health-auth-{nonce}',
               f'forcad-health-ssh-auth-{nonce}'}
    with socket.create_connection((str(args.gateway_ip), 6514), timeout=5) as raw:
        source = raw.getsockname()[0]
        with context.wrap_socket(raw, server_hostname=str(args.gateway_ip)) as connection:
            for priority, marker in ((182, f'forcad-health-audit-{nonce}'),
                                     (86, f'forcad-health-auth-{nonce}'),
                                     (38, f'forcad-health-ssh-auth-{nonce}')):
                connection.sendall(f'<{priority}>Dec  5 12:00:00 forcad-health probe: {marker}\n'.encode())
    print(f'source_ip={source} markers={",".join(sorted(markers))}', flush=True)
    bogus = f'forcad-no-cert-{nonce}'
    try:
        with socket.create_connection((str(args.gateway_ip), 6514), timeout=5) as raw:
            with bogus_context.wrap_socket(raw, server_hostname=str(args.gateway_ip)) as connection:
                connection.settimeout(3)
                connection.sendall(f'<182>Dec  5 12:00:00 forcad-health probe: {bogus}\n'.encode())
                # TLS 1.3 may send the certificate-required alert after wrap_socket.
                if connection.recv(1):
                    raise RuntimeError('No-cert connection unexpectedly received data')
    except (ssl.SSLError, ConnectionResetError, BrokenPipeError, socket.timeout):
        pass
    print(f'no_cert_marker={bogus}', flush=True)


def check(args: argparse.Namespace) -> None:
    source = str(args.source_ip)
    path = Path(args.logs) / source / 'events.jsonl.gz'
    markers = set(args.markers.split(','))
    if not markers or not all(markers):
        raise ValueError('Provide the three probe markers from client output')
    wait_for_events(path, markers, time.monotonic() + 10)
    # Allow the timed compressor flush to include any rejected-connection probe.
    time.sleep(2)
    deadline = time.monotonic() + 10
    while True:
        try:
            with open_event_log(path) as stream:
                if any(args.no_cert_marker in line for line in stream):
                    raise RuntimeError('Unauthenticated event reached the audit log')
            break
        except (EOFError, gzip.BadGzipFile) as error:
            if time.monotonic() >= deadline:
                raise RuntimeError(f'Compressed audit log is not readable: {error}') from error
            time.sleep(0.1)
    print(f'PASS: authenticated TLS, local6 + authpriv + auth persisted at {path}; no-cert rejected')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='operation', required=True)
    client = sub.add_parser('probe', help='run on a team VLAN client with issued certificate')
    client.add_argument('gateway_ip', type=ipaddress.IPv4Address)
    client.add_argument('--ca', required=True)
    client.add_argument('--cert', required=True)
    client.add_argument('--key', required=True)
    client.set_defaults(run=probe)
    router = sub.add_parser('check', help='run on the router after probe; use probe output')
    router.add_argument('source_ip', type=ipaddress.IPv4Address)
    router.add_argument('markers', help='comma-separated markers= from probe output')
    router.add_argument('no_cert_marker', help='no_cert_marker= from probe output')
    router.add_argument('--logs', default='/var/log/forcad/audit')
    router.set_defaults(run=check)
    args = parser.parse_args()
    args.run(args)


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, ValueError, json.JSONDecodeError) as error:
        sys.exit(f'Collector health FAIL: {error}')
