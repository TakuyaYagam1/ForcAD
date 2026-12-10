#!/usr/bin/env python3
"""Show collector events without repeating source metadata on every line."""

import argparse
import gzip
import json
import sys
from pathlib import Path


def one_line(value):
    return str(value).replace("\r", "\\r").replace("\n", "\\n")


def show_events(lines, output, errors):
    previous_source = None
    for number, line in enumerate(lines, 1):
        try:
            event = json.loads(line)
            if not isinstance(event, dict):
                raise ValueError("expected a JSON object")
        except (json.JSONDecodeError, ValueError) as exc:
            print(f"skipping malformed event on line {number}: {exc}", file=errors)
            continue

        source = tuple(event.get(key, "?") for key in
                       ("source_ip", "vm_id", "hostname_claim"))
        if source != previous_source:
            print(f"source_ip={one_line(source[0])} vm_id={one_line(source[1])} "
                  f"hostname_claim={one_line(source[2])}",
                  file=output)
            previous_source = source

        message = one_line(event.get("message", ""))
        when = one_line(event.get("received_utc", "?"))
        facility = one_line(event.get("facility", "?"))
        program = one_line(event.get("program", "?"))
        print(f"{when} {facility}/{program}: {message}", file=output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("events", type=Path,
                        help="path to events.jsonl.gz or a legacy events.log")
    args = parser.parse_args()
    opener = gzip.open if args.events.suffix == ".gz" else open
    with opener(args.events, "rt", encoding="utf-8") as events:
        try:
            show_events(events, sys.stdout, sys.stderr)
        except (EOFError, gzip.BadGzipFile) as error:
            parser.exit(1, f"incomplete or damaged compressed log: {error}\n")


if __name__ == "__main__":
    main()
