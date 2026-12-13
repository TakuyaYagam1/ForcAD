"""Run against local Skills or a team in the isolated demo. Never log PUT data."""

import json
import os
from pathlib import Path
import secrets
import string
import subprocess
import sys
import uuid

CHECKER = Path(__file__).parent / "checker" / "checker.py"
HOST = "127.0.0.1:" + os.environ.get("SKILLS_PORT", "8081")


def run(action, *args, expected=101):
    try:
        result = subprocess.run(
            [sys.executable, str(CHECKER), action, HOST, *args],
            capture_output=True,
            text=True,
            timeout=20,
        )
    except subprocess.TimeoutExpired:
        raise SystemExit(f"{action}: exceeded 20 seconds") from None
    if result.returncode != expected:
        raise SystemExit(f"{action}: expected {expected}, got {result.returncode}")
    return result


def main():
    run("check")
    print("CHECK: UP")
    for place, field in (("1", "credential_id"), ("2", "portfolio_id")):
        flag = "S" + "".join(secrets.choice(string.ascii_uppercase + string.digits) for _ in range(30)) + "="
        put = run("put", secrets.token_hex(20), flag, place)
        private = put.stderr.strip()
        try:
            state = json.loads(private)
            public = put.stdout.strip()
            if str(uuid.UUID(public)) != state[field] or flag in private:
                raise ValueError
            if not state["username"] or not state["password"]:
                raise ValueError
        except (ValueError, KeyError, TypeError):
            raise SystemExit(f"place {place}: invalid PFR output") from None
        run("get", private, flag, place)
        wrong = flag[:-2] + ("A" if flag[-2] != "A" else "B") + "="
        run("get", private, wrong, place, expected=102)
        print(f"place {place}: PUT/GET UP, wrong flag CORRUPT")


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] in {f"10.183.{n}.2" for n in range(101, 133)}:
        HOST = sys.argv[1]
        CHECKER = Path("/checkers/checker.py")
    elif len(sys.argv) != 1:
        raise SystemExit("Run without arguments locally or pass a demo team IP inside the worker")
    main()
