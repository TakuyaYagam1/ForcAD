"""Coordinate file transactions with reversible router runtime changes."""

import fcntl
import hashlib
import json
import os
from contextlib import contextmanager
from copy import deepcopy

from hostlib.common import ROUTER_ACTIVE_INCLUDES, regular
from hostlib.files import atomic_write, rollback_files

from .network import Network
from .system import (
    GAME_METRICS,
    MONITORING_TABLE,
    NETWORK_METRICS,
    NETWORK_RULES,
    System,
)


class Lifecycle:
    def __init__(self, bundle):
        self.bundle = bundle
        self.network = Network(bundle)
        self.system = System(bundle)
        self.journal = bundle.path("/var/backups/forcad/router/live.json")

    @contextmanager
    def locked(self):
        regular(self.journal)
        lock = regular(self.bundle.path("/run/lock/forcad-router.lock"))
        lock.parent.mkdir(parents=True, exist_ok=True)
        with lock.open("a") as stream:
            os.fchmod(stream.fileno(), 0o600)
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield

    def load(self, resume=False):
        if not regular(self.journal).exists():
            if self.bundle.manifest.exists():
                installed = json.loads(regular(self.bundle.manifest).read_text())
                if installed["options"].get("router_live"):
                    raise ValueError(
                        "Live recovery journal is missing; restore live.json from backup before continuing"
                    )
            return None
        envelope = json.loads(self.journal.read_text())
        record = envelope["record"]
        encoded = json.dumps(record, sort_keys=True).encode()
        if (
            envelope.get("sha256") != hashlib.sha256(encoded).hexdigest()
            or record.get("format") != 1
            or not isinstance(record.get("baseline"), dict)
        ):
            raise ValueError(
                f"Incomplete or corrupt router recovery journal: {self.journal}. "
                "Inspect its saved state before continuing."
            )
        phase = record.get("phase")
        if phase != "active" and not (
            resume
            and phase == "uninstalling"
            and isinstance(record.get("before"), dict)
        ):
            hint = (
                "Preview continuation with uninstall.sh --resume --dry-run."
                if phase == "uninstalling"
                else "Inspect its saved state before continuing."
            )
            raise ValueError(
                f"Incomplete or corrupt router recovery journal: {self.journal}. "
                f"Recorded phase: {phase}. {hint}"
            )
        return record

    def save(self, record):
        envelope = {
            "record": record,
            "sha256": hashlib.sha256(
                json.dumps(record, sort_keys=True).encode()
            ).hexdigest(),
        }
        atomic_write(
            self.journal,
            (json.dumps(envelope, indent=2) + "\n").encode(),
            0o600,
            os.geteuid(),
            os.getegid(),
        )

    def snapshot(self, options, network_config=None):
        return {
            "network": self.network.snapshot(config=network_config),
            "system": self.system.snapshot(options),
        }

    def checkpoint(self, paths, directories):
        backup, saved = self.bundle.backup(paths, "apply", directories)
        return backup, saved, list(paths), directories

    @staticmethod
    def save_runtime(checkpoint, state):
        atomic_write(
            checkpoint[0] / "live-before.json",
            (json.dumps(state, indent=2) + "\n").encode(),
            0o600,
            os.geteuid(),
            os.getegid(),
        )

    def archive_journal(self, checkpoint):
        if self.journal.exists():
            atomic_write(
                checkpoint[0] / "live.json",
                self.journal.read_bytes(),
                0o600,
                os.geteuid(),
                os.getegid(),
            )

    def game_mode_changed(self):
        installed = json.loads(regular(self.bundle.manifest).read_text())
        name = "/etc/forcad/router/active.nft"
        path = regular(self.bundle.path(name))
        if not path.exists():
            return False
        data = path.read_bytes()
        record = next(item for item in installed["files"] if item["path"] == name)
        return (
            data.strip()
            in ROUTER_ACTIVE_INCLUDES
            and hashlib.sha256(data).hexdigest() != record["sha256"]
        )

    def check_drift(self, previous, before, force=False, removing=False):
        if "applied" not in previous:
            raise ValueError(
                "Router journal has no applied snapshot; recover its original backup first"
            )
        self.network.check_restore(
            previous["baseline"]["network"],
            previous["applied"]["network"],
            before["network"],
            force=force,
        )
        self.system.check_restore(
            previous["baseline"]["system"],
            previous["applied"]["system"],
            before["system"],
            force=force or removing,
            allow_game_switch=self.game_mode_changed(),
            allow_unit_changes=True,
        )

    def restore_files(self, checkpoint):
        backup, saved, paths, directories = checkpoint
        rollback_files(self.bundle.root, backup, saved, paths, directories)

    def recover(
        self, checkpoint, before, options, previous, error, allowed_current=None
    ):
        failures = []
        for action in (
            lambda: self.system.stop(options),
            lambda: self.restore_files(checkpoint),
            lambda: self.network.restore(
                before["network"],
                **({"allowed_current": allowed_current} if allowed_current else {}),
            ),
            lambda: self.system.restore(before["system"]),
        ):
            try:
                action()
            except Exception as failure:  # noqa: BLE001 - attempt every rollback action
                failures.append(str(failure))
        if failures:
            raise ValueError(
                f"Operation failed: {error}. Recovery incomplete: {'; '.join(failures)}. "
                f"Keep {self.journal} and backups for recovery from the host console."
            ) from error
        if previous:
            self.save(previous)
        else:
            self.journal.unlink(missing_ok=True)
        raise ValueError(
            f"Operation failed; previous files and live state restored: {error}"
        ) from error

    def recover_monitoring(self, checkpoint, before, options, previous, error):
        failures = []
        for action in (
            lambda: self.system.stop_monitoring(before["system"], options),
            lambda: self.restore_files(checkpoint),
            lambda: self.system.restore_monitoring(before["system"], options),
        ):
            try:
                action()
            except Exception as failure:  # noqa: BLE001 - attempt every rollback action
                failures.append(str(failure))
        if failures:
            raise ValueError(
                f"Monitoring update failed: {error}. Recovery incomplete: "
                f"{'; '.join(failures)}. Keep {self.journal} and backups for "
                "recovery from the host console."
            ) from error
        self.save(previous)
        raise ValueError(
            f"Monitoring update failed; previous files and live state restored: {error}"
        ) from error

    @staticmethod
    def _check_monitoring_destinations(
        bundle, recorded_paths, staged_paths, system_snapshot
    ):
        for destination in staged_paths:
            installed_path = "/" + destination.relative_to(bundle.root).as_posix()
            if installed_path not in recorded_paths and (
                destination.exists() or destination.is_symlink()
            ):
                raise ValueError(
                    f"Refusing to replace an unowned monitoring file: {installed_path}"
                )

        units = system_snapshot["units"]
        for unit, path in (
            (NETWORK_RULES, "/etc/systemd/system/network-rules.service"),
            (NETWORK_METRICS, "/etc/systemd/system/network-metrics.service"),
            (GAME_METRICS, "/etc/systemd/system/game-metrics.service"),
        ):
            if path in recorded_paths:
                continue
            state = units.get(unit)
            if state is None or state["load_state"] != "not-found":
                raise ValueError(
                    f"Refusing to adopt an unowned monitoring unit: {unit}"
                )

    def install_monitoring(self):
        from hostlib.packages import Dependencies

        bundle = self.bundle
        with self.locked():
            bundle.test_files()
            recorded_paths = {
                "/" + path.relative_to(bundle.root).as_posix()
                for path in bundle.changes
            }
            previous = self.load()
            if previous is None or not previous["options"].get("router_live"):
                raise ValueError("Monitoring requires a live router installation")
            if previous["config"] != bundle.config:
                raise ValueError(
                    "Monitoring requires the same installed router configuration"
                )
            base_options = deepcopy(previous["options"])
            if bundle.options != base_options:
                raise ValueError(
                    "Monitoring requires the matching installed router options"
                )

            before_dependencies = self.snapshot(base_options)
            if previous["baseline"]["network"].get("config") != before_dependencies[
                "network"
            ].get("config"):
                raise ValueError(
                    "Router network or DNS configuration changed; restore the live base first"
                )
            self.check_drift(previous, before_dependencies)
            self.network.preflight(before_dependencies["network"])
            self.system.preflight(before_dependencies["system"], base_options)

            bundle.options = {
                **base_options,
                "network_metrics": True,
                "game_metrics": True,
            }
            bundle.plan_monitoring()
            system_before_dependencies = self.system.snapshot(bundle.options)
            self._check_monitoring_destinations(
                bundle,
                recorded_paths,
                bundle.changes,
                system_before_dependencies,
            )

            Dependencies(bundle).install_monitoring()

            after_dependencies = self.snapshot(base_options)
            self.check_drift(previous, after_dependencies)
            if after_dependencies["network"] != before_dependencies["network"]:
                raise ValueError(
                    "Router network changed while installing monitoring dependencies"
                )

            bundle.validate_monitoring()
            self.system.preflight_monitoring(
                system_before_dependencies, bundle.options
            )
            before = {
                "network": after_dependencies["network"],
                "system": system_before_dependencies,
            }

            staged_rules = bundle.changes.get(
                bundle.path("/etc/forcad/monitoring/network.nft")
            )
            rules_path = bundle.path("/etc/forcad/monitoring/network.nft")
            rules_recorded = "/etc/forcad/monitoring/network.nft" in recorded_paths
            preserve_monitoring_table = bool(
                staged_rules
                and rules_recorded
                and rules_path.is_file()
                and rules_path.read_bytes() == staged_rules[0]
                and before["system"]["units"][NETWORK_RULES]["active_state"]
                == "active"
                and MONITORING_TABLE in before["system"]["table_inventory"]
            )

            baseline = deepcopy(previous["baseline"])
            for section in ("units", "tables"):
                baseline["system"].setdefault(section, {})
                for name, state in before["system"][section].items():
                    baseline["system"][section].setdefault(name, deepcopy(state))
            baseline["system"]["options"] = deepcopy(before["system"]["options"])

            paths = list(dict.fromkeys([*bundle.changes, bundle.manifest]))
            checkpoint = self.checkpoint(paths, bundle.directory_changes(paths))
            self.save_runtime(checkpoint, before)
            self.archive_journal(checkpoint)
            record = {
                "format": 1,
                "phase": "applying",
                "config": bundle.config,
                "options": bundle.options,
                "baseline": baseline,
                "before": before,
                "checkpoint": str(checkpoint[0]),
            }
            self.save(record)
            try:
                bundle.install_files(extend=True)
                self.system.apply_monitoring(
                    bundle.options,
                    before["system"],
                    preserve_monitoring_table=preserve_monitoring_table,
                )
                after = self.snapshot(bundle.options)
                if after["network"] != before["network"]:
                    raise ValueError(
                        "Router network changed during monitoring installation"
                    )
                record["applied"] = after
                record["phase"] = "active"
                record.pop("before")
                record.pop("checkpoint")
                self.save(record)
                self.archive_journal(checkpoint)
            except BaseException as error:  # noqa: BLE001 - rollback interrupted mutations
                self.recover_monitoring(
                    checkpoint, before, bundle.options, previous, error
                )
        print("PASS network and game monitoring exporters enabled.")

    def install(self):
        bundle = self.bundle
        with self.locked():
            previous = self.load()
            if previous:
                for key in ("devices", "addresses", "routes"):
                    if previous["config"][key] != bundle.config[key]:
                        raise ValueError(
                            "Router network layout changed; uninstall the current "
                            "installation before applying a different layout."
                        )
                # Older live installations always managed the registry. Keep its
                # state in rollback snapshots when switching the mirror off.
                old = previous["options"]
                if not bundle.options["registry_enabled"] and (
                    old.get("registry_enabled", True) or old.get("registry_managed", False)
                ):
                    bundle.options["registry_managed"] = True
            before = self.snapshot(bundle.options)
            if previous:
                if previous["baseline"]["network"].get("config") != before[
                    "network"
                ].get("config"):
                    raise ValueError(
                        "Router network or DNS configuration changed; uninstall before applying a different layout"
                    )
                self.check_drift(previous, self.snapshot(previous["options"]))
            self.network.preflight(before["network"])
            self.system.preflight(before["system"], bundle.options)
            if bundle.options["registry_enabled"]:
                self.system.prepare_registry(bundle.options["registry_max_size_gb"])
            baseline = deepcopy(before if previous is None else previous["baseline"])
            if previous:
                # Capture newly selected monitoring resources before first use.
                for section in ("units", "tables"):
                    for name, state in before["system"].get(section, {}).items():
                        baseline["system"].setdefault(section, {}).setdefault(
                            name, state
                        )
                baseline["system"]["options"] = before["system"]["options"]
            paths = list(dict.fromkeys([*bundle.changes, bundle.manifest]))
            checkpoint = self.checkpoint(paths, bundle.directory_changes(paths))
            self.save_runtime(checkpoint, before)
            self.archive_journal(checkpoint)
            record = {
                "format": 1,
                "phase": "applying",
                "config": bundle.config,
                "options": bundle.options,
                "baseline": baseline,
                "before": before,
                "checkpoint": str(checkpoint[0]),
            }
            self.save(record)
            try:
                bundle.install_files()
                self.system.prepare(bundle.options, before["system"])
                self.network.apply(before["network"])
                self.system.apply(bundle.options, before["system"])
                self.network.verify()
                self.system.verify(bundle.options)
                record["applied"] = self.snapshot(bundle.options)
                record["phase"] = "active"
                record.pop("before")
                self.save(record)
                self.archive_journal(checkpoint)
            except BaseException as error:  # noqa: BLE001 - roll back interrupted mutations
                self.recover(checkpoint, before, bundle.options, previous, error)
        print("PASS router settings applied and selected services enabled and running.")
        print("Run bash test.sh to check connectivity to VPN, ForcAD and vulnboxes.")

    def preflight_uninstall(self, force=False, resume=False):
        with self.locked():
            previous = self.load(resume=resume)
            plan = self.bundle.preflight_uninstall(force=force)
            if previous is None:
                return
            if not plan["installed"]:
                raise ValueError(
                    "Live installation has no file manifest; recover its saved files first"
                )
            options = previous["options"]
            before = self.snapshot(
                options, previous["baseline"]["network"].get("config")
            )
            self.check_drift(previous, before, force=force, removing=True)

    def uninstall(self, force=False, dry_run=False, resume=False):
        bundle = self.bundle
        with self.locked():
            previous = self.load(resume=resume)
            plan = bundle.preflight_uninstall(force=force)
            if previous is None:
                bundle.uninstall_files(force=force, dry_run=dry_run)
                bundle.finish_uninstall(force=force, dry_run=dry_run)
                print(
                    "No recorded live installation; manually applied settings are unchanged."
                )
                return
            if not plan["installed"]:
                raise ValueError(
                    "Live installation has no file manifest; recover its saved files first"
                )
            options = previous["options"]
            before = self.snapshot(
                options, previous["baseline"]["network"].get("config")
            )
            self.check_drift(previous, before, force=force, removing=True)
            if dry_run:
                bundle.uninstall_files(force=force, dry_run=True)
                print(
                    "Would restore recorded router addresses, routes, sysctls, DNS, rules and services."
                )
                return
            paths = [bundle.path(item["path"]) for item in plan["actions"]]
            checkpoint = self.checkpoint(paths, plan["directories"])
            self.save_runtime(checkpoint, before)
            self.archive_journal(checkpoint)
            self.save(
                {
                    **previous,
                    "phase": "uninstalling",
                    "before": before,
                    "checkpoint": str(checkpoint[0]),
                }
            )
            try:
                self.system.stop(options)
                bundle.uninstall_files(force=force)
                self.network.restore(
                    previous["baseline"]["network"],
                    applied=previous["applied"]["network"],
                    force=force,
                )
                self.system.restore(previous["baseline"]["system"])
                self.journal.unlink()
            except BaseException as error:  # noqa: BLE001 - roll back interrupted mutations
                self.recover(
                    checkpoint,
                    before,
                    options,
                    previous,
                    error,
                    allowed_current=previous["baseline"]["network"],
                )
            bundle.finish_uninstall(force=force)
        print("PASS router services removed; original files and live state restored.")
