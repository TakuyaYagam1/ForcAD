"""Submit live demo flags as Danositos' team.

Run from the repository root or this directory while the local demo Compose
stack is up::

    python3 example_game_service/farm.py

The farm reads the demo PostgreSQL volume through ``docker exec`` and submits
currently live flags to the public ``/flags/`` receiver. It is a local demo
operator helper, not a checker or an exploit.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_TEAM_NAME = "danosito's ai farm"
DEFAULT_ORIGIN = "http://127.0.0.1:18080"
DEFAULT_POSTGRES_CONTAINER = "forcad-demo-postgres-1"
DEFAULT_INTERVAL = 2.0
DEFAULT_BATCH_SIZE = 100


def parse_env(contents: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw in contents.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"')
    return values


def quote_sql_literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def accepted_count(results: list[dict[str, Any]]) -> int:
    return sum(
        1
        for result in results
        if isinstance(result.get("msg"), str) and result["msg"].startswith("Flag accepted!")
    )


def read_demo_file(root: Path, relative: str) -> str:
    path = root / relative
    try:
        return path.read_text()
    except OSError as exc:
        raise SystemExit(f"Cannot read {path}: {exc}") from exc


def demo_team_token(root: Path, team_name: str) -> str:
    config = read_demo_file(root, ".demo/config/config.yml")
    blocks = re.split(r"(?=^    - ip:)", config, flags=re.MULTILINE)
    expected = re.compile(r"^      name:\s*" + re.escape(team_name) + r"\s*$", re.MULTILINE)
    for block in blocks:
        if not expected.search(block):
            continue
        match = re.search(r"^      token:\s*([0-9a-f]{16})\s*$", block, re.MULTILINE)
        if match:
            return match.group(1)
    raise SystemExit(f"Team {team_name!r} was not found in .demo/config/config.yml")


def run_psql(root: Path, env: dict[str, str], sql: str) -> str:
    command = [
        "docker",
        "exec",
        os.environ.get("FORCAD_FARM_POSTGRES_CONTAINER", DEFAULT_POSTGRES_CONTAINER),
        "psql",
        env["POSTGRES_DB"],
        "-U",
        env["POSTGRES_USER"],
        "-At",
        "-c",
        sql,
    ]
    try:
        result = subprocess.run(
            command,
            cwd=root,
            check=True,
            capture_output=True,
            text=True,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise SystemExit(f"PostgreSQL query failed: {exc}") from exc
    return result.stdout.strip()


def live_flags(root: Path, env: dict[str, str], team_name: str, limit: int) -> list[str]:
    owner = quote_sql_literal(team_name)
    query = f"""
SELECT f.flag
FROM Flags AS f
JOIN Teams AS owner ON owner.id = f.team_id
JOIN GameConfig AS config ON config.id = 1
WHERE owner.name <> {owner}
  AND f.round >= config.real_round - config.flag_lifetime
  AND NOT EXISTS (
    SELECT 1
    FROM StolenFlags AS stolen
    JOIN Teams AS attacker ON attacker.id = stolen.attacker_id
    WHERE stolen.flag_id = f.id AND attacker.name = {owner}
  )
ORDER BY f.round, f.id
LIMIT {limit};
"""
    result = run_psql(root, env, query)
    return [line for line in result.splitlines() if line]


def fetch_json(origin: str, path: str) -> Any:
    try:
        with urllib.request.urlopen(origin + path, timeout=5) as response:
            return json.load(response)
    except (OSError, urllib.error.URLError) as exc:
        raise SystemExit(f"Demo API {path} failed: {exc}") from exc


def submit_flags(origin: str, token: str, flags: list[str]) -> list[dict[str, Any]]:
    request = urllib.request.Request(
        origin.rstrip("/") + "/flags/",
        data=json.dumps(flags).encode(),
        method="PUT",
        headers={
            "Content-Type": "application/json",
            "X-Team-Token": token,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            payload = json.load(response)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")
        raise SystemExit(f"Flag receiver returned HTTP {exc.code}: {body}") from exc
    except (OSError, urllib.error.URLError) as exc:
        raise SystemExit(f"Flag submission failed: {exc}") from exc
    if not isinstance(payload, list):
        raise SystemExit("Flag receiver returned a non-list response")
    return [item for item in payload if isinstance(item, dict)]


def run(root: Path, origin: str, team_name: str, interval: float, batch_size: int) -> None:
    env = parse_env(read_demo_file(root, ".demo/config/runtime/postgres_environment.env"))
    for key in ("POSTGRES_DB", "POSTGRES_USER"):
        if not env.get(key):
            raise SystemExit(f"Missing {key} in .demo/config/runtime/postgres_environment.env")

    token = os.environ.get("FORCAD_FARM_TOKEN") or demo_team_token(root, team_name)
    print(f"Starting flag farm for {team_name} against {origin}", flush=True)
    print("Press Ctrl-C to stop.", flush=True)

    while True:
        runtime = fetch_json(origin, "/api/v1/client/status/")
        phase = runtime.get("phase") if isinstance(runtime, dict) else None
        if phase == "finished":
            print("Game finished; farm stopped.", flush=True)
            return
        if phase != "running":
            print(f"Waiting for running game (phase={phase!r})", flush=True)
            time.sleep(interval)
            continue

        flags = live_flags(root, env, team_name, batch_size)
        if flags:
            results = submit_flags(origin, token, flags)
            print(
                f"submitted={len(flags)} accepted={accepted_count(results)}",
                flush=True,
            )
        time.sleep(interval)


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default=os.environ.get("FORCAD_FARM_ORIGIN", DEFAULT_ORIGIN))
    parser.add_argument("--team", default=os.environ.get("FORCAD_FARM_TEAM", DEFAULT_TEAM_NAME))
    parser.add_argument("--interval", type=float, default=DEFAULT_INTERVAL)
    parser.add_argument("--batch-size", type=int, default=DEFAULT_BATCH_SIZE)
    args = parser.parse_args()
    if args.interval <= 0 or args.batch_size < 1 or args.batch_size > 100:
        parser.error("--interval must be positive and --batch-size must be between 1 and 100")

    try:
        run(root, args.origin, args.team, args.interval, args.batch_size)
    except KeyboardInterrupt:
        print("Farm stopped.", flush=True)


if __name__ == "__main__":
    main()
