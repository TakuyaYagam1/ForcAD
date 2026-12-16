import base64
import copy
import json
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from helpers import ROOT, checks, common, files, small_config, source_bundle

import render
from forcad import host as forcad_host
from hostlib import base as host_base


class HostTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.work = Path(self.scratch.name)
        self.config = small_config(render.load_config(ROOT / "settings.example.toml"))
        self.files = render.render(self.config)
        self.bundle = self.work / "bundle"
        render.write_bundle(self.bundle, self.files)
        self.root = self.work / "host"
        self.root.mkdir()

    def make(self, role):
        return source_bundle(role, self.bundle / role, self.root)

    def write(self, path, data, mode=0o640):
        target = self.root / path.lstrip("/")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(data)
        target.chmod(mode)
        return target

    def test_network_metrics_inventory_is_readable_without_dac_capabilities(self):
        (self.bundle / "router/network.nft").write_text(
            "create table inet forcad_monitoring\n"
        )
        (self.bundle / "router/forcad").write_bytes(b"exporter")
        installer = self.make("router")
        installer.plan(network_metrics=True)
        installer.install()

        inventory = self.root / "etc/forcad/monitoring/network.json"
        rules = self.root / "etc/forcad/monitoring/network.nft"
        self.assertEqual(stat.S_IMODE(inventory.stat().st_mode), 0o644)
        self.assertEqual(stat.S_IMODE(rules.stat().st_mode), 0o600)
        self.assertIn("teams", json.loads(inventory.read_text()))

    def test_install_is_idempotent_and_keeps_a_private_backup(self):
        old = self.write("/etc/network/interfaces", "auto lo\niface lo inet loopback\n")
        installer = self.make("router")
        installer.plan()
        with patch.object(
            common, "run", side_effect=AssertionError("install must not run commands")
        ):
            installer.install()
            backups = list((self.root / "var/backups/forcad/router").glob("install-*"))
            self.assertEqual(len(backups), 1)
            backup = backups[0] / "etc/network/interfaces"
            self.assertEqual(backup.read_text(), "auto lo\niface lo inet loopback\n")
            self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o600)
            before = old.stat().st_mtime_ns
            repeated = self.make("router")
            repeated.plan()
            repeated.install()
            self.assertEqual(old.stat().st_mtime_ns, before)
            self.assertEqual(len(list(backups[0].parent.glob("install-*"))), 1)
        self.assertIn("ens18", old.read_text())

    def test_failure_restores_overwritten_files_and_removes_new_files(self):
        old = self.write("/etc/network/interfaces", "iface lo inet loopback\n", 0o640)
        installer = self.make("router")
        installer.plan()
        original = files.atomic_write
        calls = 0

        def fail_once(*args):
            nonlocal calls
            calls += 1
            if calls == 3:
                raise OSError("fixture write failure")
            return original(*args)

        with (
            patch.object(files, "atomic_write", side_effect=fail_once),
            self.assertRaisesRegex(OSError, "fixture"),
        ):
            installer.install()
        self.assertEqual(old.read_text(), "iface lo inet loopback\n")
        self.assertEqual(stat.S_IMODE(old.stat().st_mode), 0o640)
        self.assertFalse((self.root / "etc/sysctl.d/90-forcad-router.conf").exists())
        self.assertFalse(installer.manifest.exists())

    def test_refuses_symlink_and_extra_interface_before_writing(self):
        target = self.write(
            "/etc/network/interfaces", "iface management0 inet static\n"
        )
        with self.assertRaisesRegex(ValueError, "extra devices"):
            self.make("router").plan()
        self.assertIn("management0", target.read_text())
        target.unlink()
        target.symlink_to(self.bundle / "router/interfaces")
        with self.assertRaisesRegex(ValueError, "symlink"):
            self.make("router").plan()

    def test_preserves_empty_includes_and_rejects_active_snippets(self):
        original = "source /etc/network/interfaces.d/*\niface lo inet loopback\n"
        target = self.write("/etc/network/interfaces", original)
        installer = self.make("router")
        installer.plan()
        self.assertTrue(
            installer.changes[target][0].startswith(
                b"source /etc/network/interfaces.d/*"
            )
        )
        self.write(
            "/etc/network/interfaces.d/management", "iface management0 inet static\n"
        )
        with self.assertRaisesRegex(ValueError, "manual merge"):
            self.make("router").plan()

    def test_reinstall_preserves_game_mode(self):
        active = self.write(
            "/etc/forcad/router/active.nft", 'include "/etc/forcad/router/game.nft"\n'
        )
        installer = self.make("router")
        installer.plan()
        self.assertEqual(installer.changes[active][0], active.read_bytes())

    def vpn_configs(self):
        installer = self.make("vpn")
        directory = self.bundle / "vpn/server"
        directory.mkdir()
        for name, expected in installer.config["wireguard"].items():
            private = base64.b64encode(bytes(range(32))).decode()
            content = f"[Interface]\nPrivateKey = {private}\nAddress = {expected['address']}\nListenPort = {expected['port']}\n"
            for number, peer in enumerate(expected["peers"]):
                public = base64.b64encode(bytes([number + 1]) * 32).decode()
                content += f"\n[Peer]\nPublicKey = {public}\nAllowedIPs = {peer}\n"
            (directory / f"{name}.conf").write_text(content)
        return installer, directory

    def test_vpn_requires_server_files_and_preserves_private_keys(self):
        with self.assertRaisesRegex(ValueError, "server"):
            self.make("vpn").plan()
        installer, directory = self.vpn_configs()
        installer.plan()
        server = (directory / "wg-attack.conf").read_text()
        self.write(
            "/etc/wireguard/wg-attack.conf",
            server.replace(base64.b64encode(bytes(range(32))).decode(), "other-key"),
        )
        with self.assertRaisesRegex(ValueError, "private key"):
            self.make("vpn").plan()

    def test_vpn_rejects_old_addresses_peers_and_firewall_hooks(self):
        installer, directory = self.vpn_configs()
        path = directory / "wg-attack.conf"
        good = path.read_text()
        attack = installer.config["wireguard"]["wg-attack"]
        for bad in (
            good.replace(
                f"Address = {attack['address']}", "Address = 10.200.0.1/24"
            ),
            good.replace(
                f"AllowedIPs = {attack['peers'][0]}",
                "AllowedIPs = 10.200.0.2/32",
                1,
            ),
            good.replace("[Interface]", "[Interface]\nPostUp = iptables -F"),
        ):
            with self.subTest(content=bad):
                path.write_text(bad)
                with self.assertRaises(ValueError):
                    installer.plan()

    def test_merges_identity_and_targets_without_replacing_other_settings(self):
        expected = render.teams(self.config)
        document = {
            "teams": [
                {
                    "name": "existing",
                    "token": "keep",
                    "ip": team["vulnbox"],
                    "traffic_cidrs": [team["vulnbox"] + "/32"],
                }
                for team in expected
            ],
            "game": {"round_time": 42},
        }
        merged = common.merge_teams(copy.deepcopy(document), expected)
        self.assertEqual(merged["game"], document["game"])
        self.assertTrue(all(team["token"] == "keep" for team in merged["teams"]))
        self.assertIn("10.183.200.0/29", merged["teams"][0]["traffic_cidrs"])
        document["teams"][0]["ip"] = "192.168.1.2"
        with self.assertRaisesRegex(ValueError, "match"):
            common.merge_teams(document, expected)
        groups = [{"targets": ["other:9109"], "labels": {"site": "keep"}}]
        expected_groups = copy.deepcopy(groups) + [{"targets": ["10.183.2.1:9109"]}]
        self.assertEqual(
            common.merge_targets(groups, "10.183.2.1:9109"), expected_groups
        )
        self.assertEqual(
            common.merge_targets(groups, "10.183.2.1:9109"), expected_groups
        )
        self.assertEqual(
            common.merge_env(
                "BRAND=keep\nPUBLIC_SCHEME=https\n", {"PUBLIC_SCHEME": "http"}
            ),
            b"BRAND=keep\nPUBLIC_SCHEME=http\n",
        )
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            common.merge_env(
                "PUBLIC_SCHEME=http\nPUBLIC_SCHEME=https\n", {"PUBLIC_SCHEME": "http"}
            )

    def test_npc_without_vpn_does_not_gain_invalid_traffic_cidr(self):
        config = render.load_config(ROOT / "settings.example.toml")
        npc = next(team for team in render.teams(config) if team["kind"] == "npc")
        cidr = npc["vulnbox"] + "/32"
        document = {"teams": [{"ip": npc["vulnbox"], "traffic_cidrs": [cidr]}]}
        self.assertEqual(
            common.merge_teams(document, [npc])["teams"][0]["traffic_cidrs"],
            [cidr],
        )

    def test_forcad_applies_monitoring_targets_and_restores_them_on_uninstall(self):
        repo = "/srv/ForcAD"
        self.write(repo + "/control.sh", "#!/bin/sh\n")
        document = {
            "teams": [
                {"ip": team["vulnbox"], "name": "original", "token": "keep"}
                for team in render.teams(self.config)
            ]
        }
        original_config = json.dumps(document)
        self.write(repo + "/config/config.yml", original_config)
        env = self.write(
            repo + "/deployment/docker/.env", "GRAFANA_ADMIN_PASSWORD=keep\n"
        )
        original_router_targets = (
            '[{"targets":["other:9109"],"labels":{"site":"keep"}}]'
        )
        router_targets = self.write(
            repo + "/deployment/monitoring/file_sd/routers.yml",
            original_router_targets,
        )
        original_sensor_targets = '[{"targets":["sensor:9911"]}]'
        sensor_targets = self.write(
            repo + "/deployment/monitoring/file_sd/game-sensors.yml",
            original_sensor_targets,
        )
        installer = self.make("forcad")
        existing_router_groups = [
            {"targets": ["other:9109"], "labels": {"site": "keep"}}
        ]
        expected_router_groups = copy.deepcopy(existing_router_groups) + [
            {"targets": ["10.183.2.1:9109"]}
        ]
        with (
            patch.object(
                forcad_host,
                "read_yaml",
                side_effect=[
                    document,
                    existing_router_groups,
                    [{"targets": ["sensor:9911"]}],
                ],
            ),
            patch.object(
                forcad_host,
                "dump_yaml",
                side_effect=lambda value: json.dumps(value).encode(),
            ),
        ):
            installer.plan(repo=repo, network_metrics=True, game_metrics=True)
            installer.install()

        self.assertEqual(
            json.loads(router_targets.read_text()),
            expected_router_groups,
        )
        self.assertEqual(
            json.loads(sensor_targets.read_text()),
            [{"targets": ["sensor:9911"]}, {"targets": ["10.183.2.1:9911"]}],
        )
        self.assertIn("GRAFANA_ADMIN_PASSWORD=keep", env.read_text())
        self.assertTrue(
            all(
                team["token"] == "keep"
                for team in json.loads(
                    (self.root / "srv/ForcAD/config/config.yml").read_text()
                )["teams"]
            )
        )
        installer.uninstall()
        self.assertEqual(
            (self.root / "srv/ForcAD/config/config.yml").read_text(),
            original_config,
        )
        self.assertEqual(env.read_text(), "GRAFANA_ADMIN_PASSWORD=keep\n")
        self.assertEqual(router_targets.read_text(), original_router_targets)
        self.assertEqual(sensor_targets.read_text(), original_sensor_targets)
        self.assertFalse(
            (self.root / "srv/ForcAD/config/runtime/network/routers.yml").exists()
        )

    def test_script_wrappers_are_portable_and_need_no_project_imports(self):
        for role in ("router", "vpn", "forcad"):
            script_dir = self.bundle / role / ("host" if role == "forcad" else "")
            for action in ("install", "test", "uninstall"):
                output = common.run("bash", str(script_dir / f"{action}.sh"), "--help")
                self.assertIn("--live", output)
        self.assertFalse(any(self.root.iterdir()))

    def test_forcad_live_check_waits_for_starting_container(self):
        bundle = self.make("forcad")
        outputs = [
            json.dumps(
                [{"Service": "grafana", "State": "running", "Health": "starting"}]
            ),
            json.dumps(
                [{"Service": "grafana", "State": "running", "Health": "healthy"}]
            ),
        ]
        with (
            patch.object(forcad_host, "run", side_effect=outputs) as run,
            patch.object(forcad_host.time, "sleep"),
        ):
            bundle.wait_for_containers(
                "/opt/forcad/backend/bin/forcad",
                Path("/opt/forcad"),
                "monitoring",
                {"grafana"},
            )
        self.assertEqual(run.call_count, 2)

    def test_forcad_live_check_accepts_completed_checker_db_setup(self):
        bundle = self.make("forcad")
        output = json.dumps(
            [
                {"Service": "grafana", "State": "running", "Health": "healthy"},
                {"Service": "checker-db-access", "State": "exited", "ExitCode": 0},
            ]
        )
        with patch.object(forcad_host, "run", return_value=output):
            bundle.wait_for_containers(
                "/opt/forcad/backend/bin/forcad",
                Path("/opt/forcad"),
                "monitoring",
                {"grafana"},
            )

    def test_forcad_live_check_includes_logs_when_container_is_unhealthy(self):
        bundle = self.make("forcad")
        output = json.dumps(
            [{"Service": "grafana", "State": "running", "Health": "unhealthy"}]
        )
        with (
            patch.object(
                forcad_host,
                "run",
                side_effect=[output, "grafana failed to load provisioning"],
            ) as run,
            self.assertRaisesRegex(ValueError, "failed readiness check") as error,
        ):
            bundle.wait_for_containers(
                "/opt/forcad/backend/bin/forcad",
                Path("/opt/forcad"),
                "monitoring",
                {"grafana"},
            )
        self.assertIn("grafana failed to load provisioning", str(error.exception))
        self.assertIn("logs", " ".join(run.call_args_list[-1].args))

    def test_forcad_live_check_uses_installed_mode_for_all_metric_combinations(self):
        bundle = self.make("forcad")
        repo = self.work / "managed-forcad"
        repo.mkdir()
        environment = repo / "deployment/docker/.env"
        environment.parent.mkdir(parents=True)
        environment.write_text("GRAFANA_ADMIN_PASSWORD=legacy\n")
        mode = repo / ".forcad-monitoring"
        metrics = ((False, False), (True, False), (False, True), (True, True))

        for monitoring in (False, True):
            mode.write_bytes(b"true\n" if monitoring else b"false\n")
            for network_metrics, game_metrics in metrics:
                with self.subTest(
                    monitoring=monitoring,
                    network_metrics=network_metrics,
                    game_metrics=game_metrics,
                ):
                    bundle.options = {
                        "repo": str(repo),
                        "network_metrics": network_metrics,
                        "game_metrics": game_metrics,
                    }
                    expected_command = "monitoring" if monitoring else "compose"
                    expected_services = {"api", "receiver", "worker", "ticker", "nginx"}
                    if monitoring:
                        expected_services |= {"prometheus", "grafana"}
                    with (
                        patch.object(forcad_host, "run"),
                        patch.object(bundle, "wait_for_containers") as wait,
                        patch.object(bundle, "http"),
                    ):
                        bundle.test_live_role()

                    self.assertEqual(wait.call_args.args[2], expected_command)
                    self.assertEqual(wait.call_args.args[3], expected_services)

    def test_forcad_live_check_parses_legacy_monitoring_values(self):
        bundle = self.make("forcad")
        repo = self.work / "legacy-forcad"
        repo.mkdir()
        environment = repo / "deployment/docker/.env"
        environment.parent.mkdir(parents=True)
        cases = (
            ("plain value", b"GRAFANA_ADMIN_PASSWORD=legacy\n", "monitoring"),
            (
                "export and whitespace",
                b" export GRAFANA_ADMIN_PASSWORD \t = \t legacy \n",
                "monitoring",
            ),
            (
                "quoted value",
                b'GRAFANA_ADMIN_PASSWORD="legacy"\n',
                "monitoring",
            ),
            (
                "quoted value with comment",
                b'GRAFANA_ADMIN_PASSWORD="legacy" # retained\n',
                "monitoring",
            ),
            ("empty", b"GRAFANA_ADMIN_PASSWORD=\n", "compose"),
            ("quoted empty", b'GRAFANA_ADMIN_PASSWORD=""\n', "compose"),
            ("single-quoted empty", b"GRAFANA_ADMIN_PASSWORD=''\n", "compose"),
            (
                "comment-only value with leading space",
                b"GRAFANA_ADMIN_PASSWORD= # disabled\n",
                "compose",
            ),
            (
                "comment-only value with leading tab",
                b"GRAFANA_ADMIN_PASSWORD=\t# disabled\n",
                "compose",
            ),
            (
                "hash-prefixed literal",
                b"GRAFANA_ADMIN_PASSWORD=#abc\n",
                "monitoring",
            ),
            (
                "hash-prefixed literal with spaces",
                b"GRAFANA_ADMIN_PASSWORD=# disabled\n",
                "monitoring",
            ),
            (
                "quoted hash literal",
                b'GRAFANA_ADMIN_PASSWORD="# disabled"\n',
                "monitoring",
            ),
            (
                "hash inside value",
                b"GRAFANA_ADMIN_PASSWORD=VAL#literal\n",
                "monitoring",
            ),
            (
                "comment after value",
                b"GRAFANA_ADMIN_PASSWORD=VAL # comment\n",
                "monitoring",
            ),
            (
                "comment line",
                b"# GRAFANA_ADMIN_PASSWORD=legacy\n",
                "compose",
            ),
            ("malformed assignment", b"GRAFANA_ADMIN_PASSWORD\n", "compose"),
            (
                "duplicate assignments",
                b"GRAFANA_ADMIN_PASSWORD=first\nGRAFANA_ADMIN_PASSWORD=second\n",
                "compose",
            ),
            ("missing file", None, "compose"),
        )

        for case, contents, expected_command in cases:
            with self.subTest(case=case):
                if contents is None:
                    environment.unlink(missing_ok=True)
                else:
                    environment.write_bytes(contents)
                bundle.options = {
                    "repo": str(repo),
                    "network_metrics": True,
                    "game_metrics": False,
                }
                with (
                    patch.object(forcad_host, "run"),
                    patch.object(bundle, "wait_for_containers") as wait,
                    patch.object(bundle, "http"),
                ):
                    bundle.test_live_role()

                self.assertEqual(wait.call_args.args[2], expected_command)

    def test_forcad_live_check_prefers_explicit_monitoring_record(self):
        bundle = self.make("forcad")
        repo = self.work / "marked-forcad"
        repo.mkdir()
        environment = repo / "deployment/docker/.env"
        environment.parent.mkdir(parents=True)
        cases = (
            (b"false\n", b"GRAFANA_ADMIN_PASSWORD=legacy\n", "compose"),
            (b"true\n", b"# GRAFANA_ADMIN_PASSWORD=legacy\n", "monitoring"),
        )

        for marker, contents, expected_command in cases:
            with self.subTest(marker=marker, contents=contents):
                (repo / ".forcad-monitoring").write_bytes(marker)
                environment.write_bytes(contents)
                bundle.options = {
                    "repo": str(repo),
                    "network_metrics": False,
                    "game_metrics": False,
                }
                with (
                    patch.object(forcad_host, "run"),
                    patch.object(bundle, "wait_for_containers") as wait,
                    patch.object(bundle, "http"),
                ):
                    bundle.test_live_role()

                self.assertEqual(wait.call_args.args[2], expected_command)

    def test_forcad_live_check_rejects_invalid_monitoring_record(self):
        bundle = self.make("forcad")
        repo = self.work / "invalid-forcad"
        repo.mkdir()
        (repo / ".forcad-monitoring").write_bytes(b"enabled\n")
        bundle.options = {
            "repo": str(repo),
            "network_metrics": True,
            "game_metrics": True,
        }

        with (
            patch.object(forcad_host, "run"),
            self.assertRaisesRegex(ValueError, "Invalid monitoring record"),
        ):
            bundle.test_live_role()

    def test_forcad_live_check_reads_monitoring_targets_from_compose_config(self):
        bundle = self.make("forcad")
        repo = self.root / "srv/ForcAD"
        bundle.options = {
            "repo": str(repo),
            "network_metrics": True,
            "game_metrics": False,
        }
        bundle.test_live_role = MagicMock()
        addresses = json.dumps(
            [
                {
                    "ifname": "ens18",
                    "addr_info": [{"local": "10.183.2.10", "prefixlen": 24}],
                }
            ]
        )
        routes = json.dumps(
            [{"dst": "default", "gateway": "10.183.2.1", "dev": "ens18"}]
        )
        with (
            patch.object(host_base, "run", side_effect=[addresses, routes, ""]),
            patch.object(
                host_base,
                "read_yaml",
                return_value=[{"targets": ["10.183.2.1:9109"]}],
            ) as read_yaml,
            patch.object(host_base, "http") as http,
        ):
            bundle.test_live()

        self.assertEqual(
            read_yaml.call_args.args[0],
            repo / "deployment/monitoring/file_sd/routers.yml",
        )
        http.assert_called_once_with(
            "http://10.183.2.1:9109/metrics", metrics="network-metrics"
        )

    def test_metrics_reject_failed_scrapes_and_stale_heartbeats(self):
        response = MagicMock()
        response.status = 200
        response.__enter__.return_value = response
        opener = MagicMock()
        opener.open.return_value = response
        with patch.object(checks.urllib.request, "build_opener", return_value=opener):
            response.read.return_value = b"forcad_network_scrape_success 0\nforcad_network_source_scrape_success 1\n"
            with self.assertRaisesRegex(ValueError, "failed collection"):
                checks.http("http://10.183.2.1:9109/metrics", "network-metrics")
            response.read.return_value = b"forcad_network_scrape_success 1\nforcad_network_source_scrape_success 1\n"
            checks.http("http://10.183.2.1:9109/metrics", "network-metrics")
            response.read.return_value = b"forcad_game_sync_timestamp_seconds 0\n"
            with self.assertRaisesRegex(ValueError, "stale"):
                checks.http("http://10.183.2.1:9911/metrics", "game-metrics")


if __name__ == "__main__":
    unittest.main()
