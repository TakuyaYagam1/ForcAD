#!/usr/bin/env python3
"""Validate collector gateways and render rsyslog TLS listener inputs."""

import argparse
import sys
from pathlib import Path

if __package__:
    from .core import load_inventory, parse_gateways, render_inputs
else:
    from core import load_inventory, parse_gateways, render_inputs


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", help="newline-delimited IPv4 gateway list")
    parser.add_argument("--config", action="store_true", help="render rsyslog TLS inputs")
    parser.add_argument("--client-names", action="store_true", help="output validated client names")
    parser.add_argument("--identity-map", help="trusted JSON or CSV VM inventory")
    parser.add_argument("--listen-port", type=int, default=6514)
    args = parser.parse_args()
    try:
        gateways = parse_gateways(Path(args.file).read_text(encoding="ascii").splitlines())
        if args.config or args.client_names:
            if not args.identity_map:
                raise ValueError("--config and --client-names require --identity-map")
            identities = load_inventory(args.identity_map, gateways)
            if args.config:
                sys.stdout.write(render_inputs(identities, "/etc/forcad/audit-collector", args.listen_port))
            else:
                sys.stdout.write("\n".join(identity.name for identity in identities) + "\n")
        else:
            sys.stdout.write("\n".join(gateways) + "\n")
    except (OSError, UnicodeError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
