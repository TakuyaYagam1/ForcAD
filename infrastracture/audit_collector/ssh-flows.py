#!/usr/bin/env python3
"""Persist participant-to-vulnbox SSH conntrack events for audit correlation."""

import argparse
import ipaddress
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

TUPLE = re.compile(r"\b(src|dst|sport|dport)=([^\s]+)")
NETLINK_BUFFER_BYTES = 8 * 1024 * 1024


def matching_event(line, participant_network, targets):
    fields = TUPLE.findall(line)
    if len(fields) < 8 or "tcp" not in line:
        return False
    original = dict(fields[:4])
    try:
        return (
            ipaddress.ip_address(original["src"]) in participant_network
            and original["dst"] in targets
            and original["dport"] == "22"
        )
    except (KeyError, ValueError):
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--participants", type=ipaddress.IPv4Network, required=True)
    parser.add_argument("--targets", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    targets = {
        str(ipaddress.IPv4Address(line.strip()))
        for line in args.targets.read_text(encoding="ascii").splitlines() if line.strip()
    }
    if not targets:
        parser.error("empty target inventory")
    args.output.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (
        args.output.open("a", encoding="utf-8", buffering=1) as output,
        subprocess.Popen(
            ["conntrack", "-E", "--buffer-size", str(NETLINK_BUFFER_BYTES),
             "-e", "NEW,DESTROY", "-p", "tcp", "--dport", "22",
             "-o", "timestamp,extended"],
            stdout=subprocess.PIPE, text=True, bufsize=1,
        ) as process,
    ):
        if process.stdout is None:
            raise RuntimeError("conntrack output stream unavailable")
        for line in process.stdout:
            if matching_event(line, args.participants, targets):
                output.write(json.dumps({
                    "received_utc": datetime.now(timezone.utc).isoformat(),
                    "conntrack": line.rstrip("\n"),
                }) + "\n")
        if process.wait() != 0:
            sys.exit("conntrack event stream failed")


if __name__ == "__main__":
    main()
