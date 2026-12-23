"""Plan and check router host files."""

import json
import subprocess
import tempfile
from pathlib import Path

from routerlib import registry
from routerlib.lifecycle import Lifecycle

from hostlib.base import BundleBase
from hostlib.cli import main as run_cli
from hostlib.common import ROUTER_ACTIVE_INCLUDES, ROUTER_PHASES, run

COLLECTOR_INSTALL = Path("audit-collector/install.sh")
COLLECTOR_UNINSTALL = Path("audit-collector/uninstall.sh")


class Bundle(BundleBase):
    ROLE = "router"

    def has_live_installation(self):
        if self.path("/var/backups/forcad/router/live.json").exists():
            return True
        return self.manifest.exists() and json.loads(self.manifest.read_text())[
            "options"
        ].get("router_live", False)

    def install(self):
        if self.files_only and self.has_live_installation():
            raise ValueError(
                "Router has a live installation; rerun without --files-only"
            )
        if self.files_only:
            if self.root == Path("/") and self.options["registry_enabled"]:
                registry.prepare(self.options["registry_max_size_gb"])
            return super().install()
        self.options["router_live"] = True
        lifecycle = Lifecycle(self)
        previous = lifecycle.load()
        saved = {}
        for path in (self.manifest, lifecycle.journal):
            if path.exists():
                saved[path] = (path.read_bytes(), path.stat().st_mode & 0o777)
        result = lifecycle.install()
        audit = self.config.get("audit_collector", {"enabled": False})
        old_audit = (previous or {}).get("config", {}).get(
            "audit_collector", {"enabled": False}
        )
        try:
            if audit.get("enabled"):
                self._install_collector(audit)
            elif old_audit.get("enabled"):
                self._uninstall_collector(old_audit["export_dir"])
        except BaseException as error:  # noqa: BLE001 - restore router after collector failure
            self._restore_after_collector_failure(
                lifecycle,
                saved,
                error,
                old_audit,
                audit,
            )
        return result

    def uninstall(self, force=False, dry_run=False, resume=False):
        if self.files_only:
            if resume:
                raise ValueError("--resume requires live router uninstall")
            if self.has_live_installation():
                raise ValueError(
                    "Router has a live installation; rerun without --files-only"
                )
            return super().uninstall(force=force, dry_run=dry_run)
        lifecycle = Lifecycle(self)
        previous = lifecycle.load(resume=resume)
        audit = (previous or {}).get("config", {}).get(
            "audit_collector", self.config.get("audit_collector", {})
        )
        if audit.get("enabled") and not dry_run:
            lifecycle.preflight_uninstall(force=force, resume=resume)
            self._uninstall_collector(audit.get("export_dir"))
        return lifecycle.uninstall(force=force, dry_run=dry_run, resume=resume)

    def _install_collector(self, audit):
        collector = self.directory / COLLECTOR_INSTALL
        if not collector.is_file():
            raise ValueError(f"Missing collector install helper: {collector}")
        args = [
            "bash", str(collector),
            "--gateway-list", str(self.directory / "audit-collector/gateway-ips.txt"),
            "--identity-map", str(self.directory / "audit-collector/network.csv"),
            "--export-dir", audit["export_dir"],
            "--listen-port", str(audit["listen_port"]),
            "--retention-days", str(audit["retention_days"]),
            "--max-size-bytes", str(audit["max_size_gb"] * 1_000_000_000),
        ]
        subprocess.run(args, check=True)

    def _uninstall_collector(self, export_dir):
        helper = self.directory / COLLECTOR_UNINSTALL
        if not helper.is_file():
            raise ValueError(f"Missing collector uninstall helper: {helper}")
        args = ["bash", str(helper)]
        if export_dir:
            args.extend(["--export-dir", export_dir])
        subprocess.run(args, check=True)

    def _restore_after_collector_failure(
        self, lifecycle, saved, error, old_audit, audit
    ):
        failures = []
        old_enabled = old_audit.get("enabled", False)
        new_enabled = audit.get("enabled", False)
        old_export = old_audit.get("export_dir")
        new_export = audit.get("export_dir")
        if old_enabled:
            if new_enabled and new_export != old_export:
                try:
                    self._uninstall_collector(new_export)
                except BaseException as failure:  # noqa: BLE001 - attempt every cleanup
                    failures.append(str(failure))
            if new_enabled:
                try:
                    self._install_collector(old_audit)
                except BaseException as failure:  # noqa: BLE001 - restore prior collector
                    failures.append(str(failure))
        elif new_enabled:
            try:
                self._uninstall_collector(new_export)
            except BaseException as failure:  # noqa: BLE001 - attempt every cleanup
                failures.append(str(failure))
        try:
            lifecycle.uninstall(force=True)
        except BaseException as failure:  # noqa: BLE001 - preserve recovery evidence
            failures.append(str(failure))
        else:
            try:
                for path in (self.manifest, lifecycle.journal):
                    state = saved.get(path)
                    if state is None:
                        path.unlink(missing_ok=True)
                    else:
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_bytes(state[0])
                        path.chmod(state[1])
            except BaseException as failure:  # noqa: BLE001 - preserve recovery evidence
                failures.append(str(failure))
        if failures:
            raise ValueError(
                f"Collector installation failed: {error}. Router recovery incomplete: "
                + "; ".join(failures)
            ) from error
        raise error

    def test(self, live=False):
        super().test(live=live or not self.files_only)
        if live or not self.files_only:
            Lifecycle(self).system.verify(self.options)

    def plan_role(self, repo, wireguard_dir, network_metrics, game_metrics):
        base = "/etc/forcad/router"
        unit = "forcad-router-firewall.service"
        self.copy("sysctl.conf", "/etc/sysctl.d/90-forcad-router.conf", 0o644)
        self.copy(unit, f"/etc/systemd/system/{unit}", 0o644)
        self.copy(
            "networking.conf",
            "/etc/systemd/system/networking.service.d/forcad.conf",
            0o644,
        )
        for name in ("common.nft", *(f"{phase}.nft" for phase in ROUTER_PHASES)):
            self.copy(name, f"{base}/{name}")
        self.options["registry_enabled"] = self.config.get("registry_enabled", True)
        if self.options["registry_enabled"]:
            self.options["registry_max_size_gb"] = self.config.get("registry_max_size_gb", 10)
            self.copy("registry.yml", "/etc/docker/registry/config.yml", 0o644)
            self.put(registry.DROP_IN, registry.UNIT, 0o644)
        active = self.path(f"{base}/active.nft")
        if active.exists():
            content = self.path(f"{base}/active.nft").read_bytes()
            if content.strip() not in ROUTER_ACTIVE_INCLUDES:
                raise ValueError(
                    "Existing active.nft contains custom rules; preserve and review them first"
                )
            self.put(f"{base}/active.nft", content)
        else:
            self.copy("active.nft", f"{base}/active.nft")
        self._plan_monitoring(network_metrics, game_metrics)

    def _plan_monitoring(self, network_metrics, game_metrics):
        if network_metrics:
            self.copy("network.json", "/etc/forcad/monitoring/network.json", 0o644)
            self.copy("network.nft", "/etc/forcad/monitoring/network.nft")
            json.loads((self.directory / "network.json").read_text())
            self.copy("forcad", "/usr/local/bin/forcad", 0o755)
            for name in ("network-rules.service", "network-metrics.service"):
                self.copy(name, f"/etc/systemd/system/{name}", 0o644)
        if game_metrics:
            for name in ("game-metrics.zeek", "game-inventory.zeek"):
                self.copy(name, f"/etc/forcad/monitoring/{name}", 0o644)
            self.copy(
                "game-metrics.service",
                "/etc/systemd/system/game-metrics.service",
                0o644,
            )

    def plan_monitoring(self):
        self.changes.clear()
        self._plan_monitoring(network_metrics=True, game_metrics=True)

    def _validate_monitoring_rules(self, work):
        if not self.options["network_metrics"]:
            return
        rules = work / "network.nft"
        rules.write_bytes(
            b"add table inet forcad_monitoring\ndelete table inet forcad_monitoring\n"
            + self.changes[self.path("/etc/forcad/monitoring/network.nft")][0]
        )
        run("nft", "-c", "-f", str(rules))

    def validate_monitoring(self):
        with tempfile.TemporaryDirectory(prefix="forcad-monitoring-check-") as directory:
            self._validate_monitoring_rules(Path(directory))
        if self.options["game_metrics"]:
            zeek = Path("/opt/zeek/bin/zeek")
            if not zeek.is_file():
                raise ValueError("Install Zeek at /opt/zeek before using monitoring")
            run(
                str(zeek),
                "-b",
                "-a",
                str(self.directory / "game-metrics.zeek"),
                str(self.directory / "game-inventory.zeek"),
            )

    def validate_role(self, work):
        for path, (data, _) in self.changes.items():
            if path.suffix == ".nft" and path.parent == Path("/etc/forcad/router"):
                (work / path.name).write_bytes(
                    data.replace(b"/etc/forcad/router/", (str(work) + "/").encode())
                )
        run("nft", "-c", "-f", str(work / "active.nft"))
        self._validate_monitoring_rules(work)

    def install_monitoring(self):
        if self.files_only or not self.manifest.exists():
            raise ValueError("Monitoring requires a live router installation")
        return Lifecycle(self).install_monitoring()

    def test_live_role(self):
        run(
            "systemctl",
            "is-active",
            "--quiet",
            "forcad-router-firewall.service",
        )
        run("nft", "list", "table", "inet", "forcad_router")
        for line in (
            self.path("/etc/sysctl.d/90-forcad-router.conf").read_text().splitlines()
        ):
            key, value = line.split("=", 1)
            if run("sysctl", "-n", key).strip() != value:
                raise ValueError(f"Live sysctl differs: {key}")
        run("nft", "list", "table", "ip", "forcad_nat")


def main():
    run_cli(Bundle, Path(__file__).resolve().parent)


if __name__ == "__main__":
    main()
