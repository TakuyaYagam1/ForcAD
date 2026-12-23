"""File-backed lifecycle tests with isolated runtime adapters."""

import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from helpers import small_config, source_bundle

import render


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        work = Path(self.scratch.name)
        self.root = work / "host"
        self.root.mkdir()
        self.directory = work / "bundle"
        config = render.load_config(
            Path(render.__file__).parent / "settings.example.toml"
        )
        small_config(config)
        render.write_bundle(self.directory, render.render(config))
        self.original = self.root / "etc/network/interfaces"
        self.original.parent.mkdir(parents=True)
        self.original.write_text("auto lo\niface lo inet loopback\n")
        self.old_interfaces = self.original.read_bytes()
        self.make()
        from routerlib.lifecycle import Lifecycle

        self.Lifecycle = Lifecycle
        self.runtime = {
            "network": {"addresses": ["old"]},
            "system": {
                "units": {"firewall": "inactive"},
                "tables": {"router": None},
                "options": {},
            },
        }
        self.network = Mock()
        self.system = Mock()
        self.network.snapshot.side_effect = lambda **kwargs: copy.deepcopy(
            self.runtime["network"]
        )
        self.system.snapshot.side_effect = lambda options: copy.deepcopy(
            self.runtime["system"]
        )
        for name, adapter in (("Network", self.network), ("System", self.system)):
            patcher = patch(f"routerlib.lifecycle.{name}", return_value=adapter)
            patcher.start()
            self.addCleanup(patcher.stop)

    def make(self):
        bundle = source_bundle("router", self.directory / "router", self.root)
        bundle.files_only = False
        bundle.plan()
        return bundle

    def make_audit(self, enabled=True):
        bundle = self.make()
        bundle.config["audit_collector"]["enabled"] = enabled
        bundle.config["audit_collector"]["export_dir"] = str(
            self.root / "root/forcad-audit-export"
        )
        collector = bundle.directory / "audit-collector"
        collector.mkdir(exist_ok=True)
        (collector / "install.sh").write_text("#!/bin/sh\n")
        (collector / "uninstall.sh").write_text("#!/bin/sh\n")
        return bundle

    def test_rendered_bundle_uses_bundled_collector_uninstall_helper(self):
        from router import host as router_host

        settings = render.load_config(
            Path(render.__file__).parent / "settings.example.toml"
        )
        small_config(settings)
        settings["proxmox"]["enabled"] = True
        settings["audit_collector"]["enabled"] = True
        directory = self.directory.parent / "rendered-audit"
        render.write_bundle(directory, render.render(settings))
        bundle = source_bundle("router", directory / "router", self.root)
        helper = bundle.directory / "audit-collector/uninstall.sh"
        self.assertTrue(helper.is_file())
        with patch.object(router_host.subprocess, "run") as run:
            bundle._uninstall_collector("/root/forcad-audit-export")
        self.assertEqual(
            run.call_args.args[0][:2],
            ["bash", str(helper)],
        )

    def test_disabled_rendered_bundle_contains_collector_uninstall_helper(self):
        from router import host as router_host

        settings = render.load_config(
            Path(render.__file__).parent / "settings.example.toml"
        )
        small_config(settings)
        directory = self.directory.parent / "rendered-disabled-audit"
        render.write_bundle(directory, render.render(settings))
        bundle = source_bundle("router", directory / "router", self.root)
        helper = bundle.directory / "audit-collector/uninstall.sh"
        self.assertTrue(helper.is_file())
        self.assertIn("forcad-audit-archive.service", helper.read_text())
        with patch.object(router_host.subprocess, "run") as run:
            bundle._uninstall_collector("/root/forcad-audit-export")
        self.assertEqual(
            run.call_args.args[0][:2],
            ["bash", str(helper)],
        )

    def test_install_starts_services_and_uninstall_restores_first_baseline(self):
        first = self.make()
        first.install()
        self.system.prepare.assert_called_once()
        self.network.apply.assert_called_once()
        registry_config = first.path("/etc/docker/registry/config.yml")
        self.assertIn(b"remoteurl: https://registry-1.docker.io", registry_config.read_bytes())
        self.system.apply.assert_called_once()
        self.network.verify.assert_called_once()
        self.runtime["network"] = {"addresses": ["installed"]}
        self.runtime["system"]["tables"]["router"] = "installed rules"
        second = self.make()
        second.install()
        journal = self.Lifecycle(second).load()
        self.assertEqual(journal["baseline"]["network"], {"addresses": ["old"]})
        self.assertIsNone(journal["baseline"]["system"]["tables"]["router"])
        second.uninstall()
        self.network.restore.assert_called_once_with(
            {"addresses": ["old"]}, applied={"addresses": ["installed"]}, force=False
        )
        self.assertEqual(self.original.read_bytes(), self.old_interfaces)
        self.assertFalse(second.manifest.exists())
        self.assertFalse(self.Lifecycle(second).journal.exists())
        self.assertFalse(registry_config.exists())

    def test_registry_toggle_preserves_uninstall_and_cached_layers(self):
        registry = self.root / "etc/docker/registry/config.yml"
        registry.parent.mkdir(parents=True)
        registry.write_bytes(b"original config")
        layer = self.root / "var/lib/docker-registry/layer"
        layer.parent.mkdir(parents=True)
        layer.write_bytes(b"cached")
        settings = render.load_config(Path(render.__file__).parent / "settings.example.toml")
        small_config(settings)
        for index, enabled in enumerate((False, True, False, False, True)):
            with self.subTest(step=index, enabled=enabled):
                settings["router"]["registry"]["enabled"] = enabled
                self.directory = self.directory.parent / f"bundle-{index}"
                render.write_bundle(self.directory, render.render(settings))
                bundle = self.make()
                self.assertEqual(registry in bundle.changes, enabled)
                bundle.install()
                bundle.test_files()
                options = self.Lifecycle(bundle).load()["options"]
                self.assertEqual(options["registry_enabled"], enabled)
                if not enabled:
                    self.assertEqual(options.get("registry_managed", False), index > 0)
                if index == 0:
                    self.assertEqual(registry.read_bytes(), b"original config")
                self.assertEqual(layer.read_bytes(), b"cached")
        bundle.uninstall()
        self.assertEqual(registry.read_bytes(), b"original config")
        self.assertEqual(layer.read_bytes(), b"cached")

    def test_apply_failure_restores_files_and_before_live_state(self):
        bundle = self.make()
        self.system.apply.side_effect = ValueError("service startup failed")
        with self.assertRaisesRegex(
            ValueError, "previous files and live state restored"
        ):
            bundle.install()
        self.assertEqual(self.original.read_bytes(), self.old_interfaces)
        self.assertFalse(bundle.manifest.exists())
        self.network.restore.assert_called_once_with(self.runtime["network"])
        self.system.restore.assert_called_once_with(self.runtime["system"])
        self.assertFalse(self.Lifecycle(bundle).journal.exists())

    def test_collector_install_failure_restores_router_lifecycle(self):
        from router import host as router_host

        bundle = self.make_audit()
        with (
            patch.object(
                router_host.subprocess,
                "run",
                side_effect=[
                    ValueError("collector startup failed"),
                    None,
                ],
            ) as run,
            self.assertRaisesRegex(ValueError, "collector startup failed"),
        ):
            bundle.install()
        self.assertEqual(self.original.read_bytes(), self.old_interfaces)
        self.assertFalse(bundle.manifest.exists())
        self.assertFalse(self.Lifecycle(bundle).journal.exists())
        self.assertEqual(run.call_count, 2)
        self.assertEqual(
            run.call_args_list[1].args[0][:2],
            ["bash", str(bundle.directory / router_host.COLLECTOR_UNINSTALL)],
        )

    def test_collector_failure_restores_existing_router_installation(self):
        from router import host as router_host

        first = self.make_audit()
        with patch.object(router_host.subprocess, "run"):
            first.install()
        old_manifest = first.manifest.read_bytes()
        old_journal = self.Lifecycle(first).journal.read_bytes()
        second = self.make_audit()
        with (
            patch.object(
                router_host.subprocess,
                "run",
                side_effect=[ValueError("collector startup failed"), None],
            ) as run,
            self.assertRaisesRegex(ValueError, "collector startup failed"),
        ):
            second.install()
        self.assertEqual(second.manifest.read_bytes(), old_manifest)
        self.assertEqual(self.Lifecycle(second).journal.read_bytes(), old_journal)
        self.assertEqual(run.call_count, 2)
        self.assertEqual(
            run.call_args_list[1].args[0][0:2],
            ["bash", str(second.directory / router_host.COLLECTOR_INSTALL)],
        )

    def test_router_uninstall_checks_drift_before_removing_collector(self):
        from router import host as router_host

        bundle = self.make_audit()
        with patch.object(router_host.subprocess, "run"):
            bundle.install()
        with (
            patch.object(router_host.subprocess, "run") as run,
            patch.object(
                self.Lifecycle,
                "check_drift",
                side_effect=ValueError("collector drift"),
            ),
            self.assertRaisesRegex(ValueError, "collector drift"),
        ):
            bundle.uninstall()
        run.assert_not_called()
        self.assertTrue(bundle.manifest.exists())
        self.assertTrue(self.Lifecycle(bundle).journal.exists())

    def test_router_uninstall_removes_collector_without_touching_router_state(self):
        from router import host as router_host

        bundle = self.make_audit()
        with patch.object(router_host.subprocess, "run"):
            bundle.install()
        unrelated = self.root / "etc/forcad/router/custom.nft"
        unrelated.parent.mkdir(parents=True, exist_ok=True)
        unrelated.write_text("keep\n")
        with patch.object(router_host.subprocess, "run") as run:
            bundle.uninstall()
        self.assertFalse(bundle.manifest.exists())
        self.assertFalse(self.Lifecycle(bundle).journal.exists())
        self.assertEqual(unrelated.read_text(), "keep\n")
        self.assertEqual(
            run.call_args.args[0][:2],
            ["bash", str(bundle.directory / router_host.COLLECTOR_UNINSTALL)],
        )

    def test_router_collector_uninstall_restarts_rsyslog_after_cleanup(self):
        helper = Path(render.__file__).parent / "audit_collector/uninstall.sh"
        source = helper.read_text()
        stop = source.index("systemctl stop rsyslog.service")
        deletion = source.index("safe_tree /etc/forcad/audit-collector")
        reload = source.index("systemctl daemon-reload", deletion)
        start = source.index("systemctl start rsyslog.service", reload)
        self.assertLess(stop, deletion)
        self.assertLess(deletion, reload)
        self.assertLess(reload, start)

    def test_disabling_audit_collector_removes_existing_collector(self):
        from router import host as router_host

        enabled = self.make_audit()
        with patch.object(router_host.subprocess, "run"):
            enabled.install()
        disabled = self.make_audit(enabled=False)
        with patch.object(router_host.subprocess, "run") as run:
            disabled.install()
        self.assertEqual(
            run.call_args.args[0][:2],
            ["bash", str(disabled.directory / router_host.COLLECTOR_UNINSTALL)],
        )

    def test_uninstall_does_not_require_install_prerequisites(self):
        bundle = self.make()
        bundle.install()
        self.system.preflight.side_effect = ValueError("metrics dependency removed")
        self.system.preflight.reset_mock()
        bundle.uninstall()
        self.system.preflight.assert_not_called()
        self.system.stop.assert_called()
        self.system.restore.assert_called_once()
        self.assertFalse(bundle.path("/var/backups/forcad/router").exists())

    def test_failed_reinstall_keeps_previous_installation(self):
        self.make().install()
        before = self.original.read_bytes()
        source = self.directory / "router/interfaces"
        source.write_bytes(source.read_bytes() + b"# updated\n")
        self.system.apply.side_effect = ValueError("failure")
        bundle = self.make()
        with self.assertRaisesRegex(
            ValueError, "previous files and live state restored"
        ):
            bundle.install()
        self.assertEqual(self.original.read_bytes(), before)
        self.assertEqual(self.Lifecycle(bundle).load()["phase"], "active")
        self.assertTrue(bundle.manifest.exists())

    def test_uninstall_drift_and_dry_run_do_not_stop_services(self):
        bundle = self.make()
        bundle.install()
        self.system.reset_mock()
        bundle.uninstall(dry_run=True)
        self.system.stop.assert_not_called()
        self.assertTrue(bundle.manifest.exists())
        self.original.write_text("# manual change\n")
        with self.assertRaisesRegex(ValueError, "Files changed"):
            bundle.uninstall()
        self.system.stop.assert_not_called()
        self.assertTrue(self.Lifecycle(bundle).journal.exists())

    def test_live_installation_cannot_be_removed_with_files_only(self):
        bundle = self.make()
        bundle.install()
        bundle.files_only = True
        with self.assertRaisesRegex(ValueError, "live installation"):
            bundle.uninstall()
        self.system.stop.assert_not_called()

    def test_next_install_after_uninstall_captures_new_baseline(self):
        bundle = self.make()
        bundle.install()
        bundle.uninstall()
        self.runtime["network"] = {"addresses": ["new manual state"]}
        bundle = self.make()
        bundle.install()
        self.assertEqual(
            self.Lifecycle(bundle).load()["baseline"]["network"],
            {"addresses": ["new manual state"]},
        )

    def test_preflight_failure_changes_no_installed_files(self):
        bundle = self.make()
        self.system.preflight.side_effect = ValueError("foreign firewall")
        with self.assertRaisesRegex(ValueError, "foreign firewall"):
            bundle.install()
        self.assertEqual(self.original.read_bytes(), self.old_interfaces)
        self.assertFalse(bundle.manifest.exists())
        self.system.prepare.assert_not_called()

    def test_incomplete_recovery_keeps_journal_and_backup(self):
        bundle = self.make()
        self.system.apply.side_effect = ValueError("start failed")
        self.system.restore.side_effect = ValueError("restore failed")
        with self.assertRaisesRegex(ValueError, "Recovery incomplete"):
            bundle.install()
        self.assertTrue(self.Lifecycle(bundle).journal.exists())
        with self.assertRaisesRegex(ValueError, "Incomplete or corrupt"):
            self.Lifecycle(bundle).load()

    def interrupted_uninstall(self):
        bundle = self.make()
        bundle.install()
        lifecycle = self.Lifecycle(bundle)
        record = lifecycle.load()
        record["phase"] = "uninstalling"
        record["before"] = copy.deepcopy(self.runtime)
        lifecycle.save(record)
        self.system.reset_mock()
        return bundle, lifecycle, record

    def test_resume_uninstall_requires_explicit_option(self):
        bundle, lifecycle, _ = self.interrupted_uninstall()
        with self.assertRaisesRegex(ValueError, "uninstalling"):
            bundle.uninstall()
        self.system.stop.assert_not_called()
        original_journal = lifecycle.journal.read_bytes()
        bundle.uninstall(resume=True, dry_run=True)
        self.system.stop.assert_not_called()
        self.assertEqual(lifecycle.journal.read_bytes(), original_journal)
        bundle.uninstall(resume=True)
        self.system.stop.assert_called()
        self.assertFalse(bundle.manifest.exists())
        self.assertFalse(lifecycle.journal.exists())
        self.assertEqual(self.original.read_bytes(), self.old_interfaces)

    def test_resume_does_not_accept_corrupt_journal(self):
        bundle, lifecycle, _ = self.interrupted_uninstall()
        lifecycle.journal.write_text(
            lifecycle.journal.read_text().replace('"uninstalling"', '"active"')
        )
        with self.assertRaisesRegex(ValueError, "corrupt"):
            bundle.uninstall(resume=True)
        self.system.stop.assert_not_called()

    def test_resume_does_not_accept_interrupted_install(self):
        bundle, lifecycle, record = self.interrupted_uninstall()
        record["phase"] = "applying"
        lifecycle.save(record)
        with self.assertRaisesRegex(ValueError, "applying"):
            bundle.uninstall(resume=True)
        self.system.stop.assert_not_called()

    def test_failed_resume_keeps_unfinished_journal(self):
        bundle, lifecycle, record = self.interrupted_uninstall()
        self.network.restore.side_effect = [ValueError("restore failed"), None]
        with self.assertRaisesRegex(
            ValueError, "previous files and live state restored"
        ):
            bundle.uninstall(resume=True)
        self.assertTrue(bundle.manifest.exists())
        self.assertEqual(lifecycle.load(resume=True), record)

    def test_resume_requires_original_file_manifest(self):
        bundle, _, _ = self.interrupted_uninstall()
        bundle.manifest.unlink()
        with self.assertRaisesRegex(ValueError, "no file manifest"):
            bundle.uninstall(resume=True)
        self.system.stop.assert_not_called()

    def test_missing_journal_cannot_downgrade_live_uninstall_to_files_only(self):
        bundle = self.make()
        bundle.install()
        self.Lifecycle(bundle).journal.unlink()
        with self.assertRaisesRegex(ValueError, "journal is missing"):
            bundle.uninstall()
        self.assertTrue(bundle.manifest.exists())
        self.system.stop.assert_not_called()
        bundle.files_only = True
        with self.assertRaisesRegex(ValueError, "live installation"):
            bundle.uninstall()

    def test_runtime_before_force_uninstall_is_kept_in_backup(self):
        bundle = self.make()
        bundle.install()
        self.runtime["network"] = {"manual": "settings"}
        bundle.uninstall(force=True)
        records = list(
            (self.root / "var/backups/forcad/router").glob("apply-*/live-before.json")
        )
        self.assertTrue(
            any('"manual": "settings"' in path.read_text() for path in records)
        )

    def test_failed_uninstall_restores_installed_files_and_live_state(self):
        bundle = self.make()
        bundle.install()
        installed = self.original.read_bytes()
        self.runtime["network"] = {"addresses": ["installed"]}
        self.system.restore.side_effect = [ValueError("restore service failed"), None]
        with self.assertRaisesRegex(
            ValueError, "previous files and live state restored"
        ):
            bundle.uninstall()
        self.assertEqual(self.original.read_bytes(), installed)
        self.assertTrue(bundle.manifest.exists())
        self.network.restore.assert_called_with(
            {"addresses": ["installed"]}, allowed_current={"addresses": ["old"]}
        )
        self.assertEqual(self.Lifecycle(bundle).load()["phase"], "active")
