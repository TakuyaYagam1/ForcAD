"""Parse ForcAD monitoring credentials from docker/.env."""

import re
import secrets
import sys
from pathlib import Path

from .common import regular


def _credential_values(original: bytes, key: bytes) -> list[bytes]:
    pattern = (
        rb"(?m)^[ \t]*(?:export[ \t]+)?" + re.escape(key) + rb"[ \t]*=[ \t]*([^\r\n]*)"
    )
    return [_without_env_comment(value) for value in re.findall(pattern, original)]


def _without_env_comment(value: bytes) -> bytes:
    quote = None
    for index, character in enumerate(value):
        if quote is not None:
            if character == quote:
                quote = None
        elif character in (ord('"'), ord("'")):
            quote = character
        elif character == ord("#") and (index == 0 or value[index - 1] in b" \t"):
            return value[:index].rstrip()
    return value.strip()


def _empty_credential(value: bytes) -> bool:
    if not value:
        return True
    if len(value) >= 2 and value[:1] in (b'"', b"'") and value[-1:] == value[:1]:
        return not value[1:-1].strip()
    return False


def legacy_monitoring_enabled(path: Path) -> bool:
    try:
        environment = regular(path).read_bytes()
    except FileNotFoundError:
        return False
    values = _credential_values(environment, b"GRAFANA_ADMIN_PASSWORD")
    return len(values) == 1 and not _empty_credential(values[0])


def credentials(original: bytes, *, create: bool = True) -> bytes:
    additions = []
    for key in (b"GRAFANA_ADMIN_PASSWORD", b"GRAFANA_CHECKER_DB_PASSWORD"):
        values = _credential_values(original, key)
        if not values and create:
            additions.append(key + b'="' + secrets.token_hex(32).encode() + b'"\n')
            continue
        if len(values) != 1 or _empty_credential(values[0]):
            raise ValueError(
                f"Missing, empty or duplicate {key.decode()} in deployment/docker/.env"
            )
        if key == b"GRAFANA_CHECKER_DB_PASSWORD" and not re.fullmatch(
            rb"([\"']?)[0-9a-f]{32,}\1", values[0]
        ):
            raise ValueError(
                "GRAFANA_CHECKER_DB_PASSWORD must be a literal lowercase hex secret (32+ characters)"
            )
    if not additions:
        return original
    return (
        original
        + (b"\n" if original and not original.endswith(b"\n") else b"")
        + b"".join(additions)
    )


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python3 -m hostlib.monitoring_env PATH")
    print("true" if legacy_monitoring_enabled(Path(sys.argv[1])) else "false")


if __name__ == "__main__":
    main()
