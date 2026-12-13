"""Prepare the private demo using the infrastructure renderer."""

import json
import os
import posixpath
import re
import secrets
import sys
from pathlib import Path

import tomllib
import yaml

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "infrastracture"))
import render
from demo_compose import compose_teams
from demo_keys import prepare_keys


def validate_settings(output, settings_path):
    if not output.exists():
        return
    marker = output / "settings.toml"
    if not marker.is_file():
        raise SystemExit("Existing demo bundle has no settings.toml")
    old = tomllib.loads(marker.read_text())
    new = tomllib.loads(settings_path.read_text())
    previous = old["teams"].pop("entries")
    current = new["teams"].pop("entries")
    if old != new or current[: len(previous)] != previous:
        raise SystemExit(
            "Existing demo settings may only append teams; topology edits require a separate demo"
        )


def game_matches(document, generated):
    if not isinstance(document, dict):
        return False
    game = document.get("game")
    tasks = document.get("tasks")
    if not isinstance(game, dict) or not isinstance(tasks, list):
        return False
    if len(tasks) != len(generated["tasks"]) or any(
        not isinstance(task, dict) for task in tasks
    ):
        return False
    for key, value in generated["game"].items():
        # An explicit period on every task makes the game default unused.
        if (
            key == "get_period"
            and game.get(key) is None
            and all(task.get("get_period") is not None for task in tasks)
        ):
            continue
        if game.get(key, 0 if key == "extra_checks" else None) != value:
            return False
    for actual, expected in zip(tasks, generated["tasks"]):
        for key, value in expected.items():
            if key == "checker":
                value = posixpath.join(generated["game"]["checkers_path"], value)
            current = actual.get(key)
            if (
                key == "checker"
                and isinstance(current, str)
                and not current.startswith("/")
            ):
                current = posixpath.join(game["checkers_path"], current)
            if current != value:
                return False
    return True


def main():
    root = Path(sys.argv[1]).resolve()
    state = root / ".demo"
    config = state / "config/config.yml"
    settings_path = root / "deployment/demo/settings.toml"
    network = render.load_config(settings_path)
    generated = yaml.safe_load(render.forcad_config(network))
    existing = config.read_bytes() if config.exists() else None
    document = yaml.safe_load(existing) if existing is not None else generated
    if existing is not None and not game_matches(document, generated):
        raise SystemExit(
            "Existing demo game config differs from settings.toml; keep the database and config together"
        )
    teams = sorted(
        document["teams"], key=lambda team: tuple(map(int, team["ip"].split(".")))
    )
    inventory = render.teams(network)
    new_ips = [team["vulnbox"] for team in inventory]
    if not 2 <= len(inventory) <= 32 or any(team["kind"] != "player" for team in inventory):
        raise SystemExit("Demo supports 2..32 player teams")
    if [team["ip"] for team in teams] != new_ips[: len(teams)]:
        raise SystemExit("Existing teams are not a prefix of the demo inventory")
    output = state / "network"
    validate_settings(output, settings_path)
    environment = state / "compose.env"
    current = environment.read_text() if environment.exists() else ""
    keys = {line.partition("=")[0] for line in current.splitlines()}
    required = ["GRAFANA_ADMIN_PASSWORD", "GRAFANA_CHECKER_DB_PASSWORD"]
    if existing is not None and not keys.issuperset(required):
        raise SystemExit("Restore the matching .demo/compose.env before reusing database volumes")
    changed = existing is None
    previous_count = len(teams)
    for team in generated["teams"][previous_count:]:
        teams.append(team)
        changed = True
    document["teams"] = teams
    for index, team in enumerate(teams):
        if team.get("token") is None:
            if existing is not None and index < previous_count:
                raise SystemExit(
                    "Existing database: copy its team tokens into config.yml before using the demo"
                )
            team["token"] = secrets.token_hex(8)
            changed = True
        if not re.fullmatch(r"[0-9a-f]{16}", team["token"]):
            raise SystemExit("Expected a 16-character hexadecimal team token")
        cidrs = [new_ips[index] + "/32", inventory[index]["vpn_cidr"]]
        if team.get("traffic_cidrs") != cidrs:
            raise SystemExit("Existing team traffic networks differ from the demo inventory")
    state.mkdir(mode=0o700, exist_ok=True)
    config.parent.mkdir(mode=0o700, exist_ok=True)
    files = render.render(network)
    participant_vpn = render.network_layout(network)["participant_vpn"]
    files["compose.yml"] = compose_teams(
        root, inventory, render.game_capture_filter(participant_vpn, inventory)
    )
    files["network.json"] = (
        json.dumps(
            {
                "teams": [
                    {"team_ip": team["ip"], "networks": team["traffic_cidrs"]}
                    for team in teams
                ]
            },
            indent=2,
        )
        + "\n"
    )
    prometheus = yaml.safe_load(
        (root / "deployment/monitoring/prometheus.yml").read_text()
    )
    for job in prometheus["scrape_configs"]:
        if job["job_name"] == "forcad_worker":
            job.pop("dns_sd_configs")
            job["static_configs"] = [{"targets": ["localhost:9091"]}]
    files["prometheus.yml"] = yaml.safe_dump(prometheus, sort_keys=False)
    if not output.exists():
        # Demo starts in game mode so the traffic graphs are populated.
        render.write_bundle(output, {**files, "phase": "game\n"})
    else:
        for relative, content in files.items():
            path = output / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            if isinstance(content, bytes):
                path.write_bytes(content)
            else:
                path.write_text(content)
    prepare_keys(network, output)
    missing = [key for key in required if key not in keys]
    if missing:
        with environment.open("a") as settings:
            environment.chmod(0o600)
            if current and not current.endswith("\n"):
                settings.write("\n")
            for key in missing:
                settings.write(f"{key}={secrets.token_hex(32)}\n")
    # Bind only these public files into the non-root collectors.
    for relative in (
        "prometheus.yml",
        "forcad/routers.yml",
        "forcad/game-sensors.yml",
        "router/game-metrics.zeek",
        "router/game-inventory.zeek",
    ):
        (output / relative).chmod(0o644)
    if changed:
        if existing is not None:
            backup = config.with_name("config_backup_demo_network.yml")
            if not backup.exists():
                backup.write_bytes(existing)
        config.write_text(yaml.safe_dump(document, sort_keys=False, allow_unicode=True))
    (output / "settings.toml").write_text(settings_path.read_text())
    print(
        f"Prepared router, VPN, {len(teams)} teams and players, admin VPN and game sensor. Existing keys and game data retained."
    )


if __name__ == "__main__":
    os.umask(0o077)
    main()
