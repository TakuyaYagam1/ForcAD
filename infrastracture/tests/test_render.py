import base64
import copy
import csv
import hashlib
import importlib.util
import io
import ipaddress
import json
import os
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path, PurePosixPath
from unittest import mock

import yaml
from helpers import ROOT, common, source_bundle

import render

spec = importlib.util.spec_from_file_location("generate", ROOT / "vpn/generate.py")
generate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(generate)


def extract_archive(bundle, destination):
    """Extract regular files while keeping the test portable before Python 3.12."""
    destination = Path(destination)
    for member in bundle.getmembers():
        name = PurePosixPath(member.name)
        if name.is_absolute() or ".." in name.parts or not member.isfile():
            raise AssertionError(f"Unsafe archive member: {member.name}")
        target = destination.joinpath(*name.parts)
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        stream = bundle.extractfile(member)
        if stream is None:
            raise AssertionError(f"Unreadable archive member: {member.name}")
        descriptor = os.open(
            target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, member.mode & 0o755
        )
        with stream, os.fdopen(descriptor, "wb") as output:
            shutil.copyfileobj(stream, output)
            os.fchmod(output.fileno(), member.mode & 0o755)


class RenderTests(unittest.TestCase):
    def setUp(self):
        self.config = render.load_config(ROOT / "settings.example.toml")

    def _audit_config(self):
        config = {**self.config, "audit_collector": {
            "enabled": True,
            "export_dir": "/root/forcad-audit-export",
            "listen_port": 6514,
            "retention_days": 30,
            "max_size_gb": 10,
        }}
        config["proxmox"] = {**self.config["proxmox"], "enabled": True}
        return config

    def test_audit_collector_is_disabled_without_extra_bundle_files(self):
        config = render.load_config(ROOT / "settings.example.toml")
        with mock.patch.object(render, "fresh_forcad_files", return_value={}):
            files = render.render(config)
        self.assertFalse(config["audit_collector"]["enabled"])
        self.assertIn("router/audit-collector/uninstall.sh", files)
        self.assertFalse(
            any(
                path.startswith("router/audit-collector/")
                and path != "router/audit-collector/uninstall.sh"
                for path in files
            )
        )

    def test_audit_collector_requires_proxmox_and_validates_policy(self):
        source = (ROOT / "settings.example.toml").read_text()
        source = source.replace(
            '[audit_collector]\nenabled = false\nexport_dir = "/root/forcad-audit-export"\n'
            'listen_port = 6514\nretention_days = 7\nmax_size_gb = 50\n',
            "",
        )
        invalid = (
            '[audit_collector]\nenabled = "true"\n'
            'export_dir = "/root/audit-export"\nlisten_port = 6514\n'
            'retention_days = 30\nmax_size_gb = 10\n',
            '[audit_collector]\nenabled = false\n'
            'export_dir = "/root"\nlisten_port = 6514\n'
            'retention_days = 30\nmax_size_gb = 10\n',
            '[audit_collector]\nenabled = false\n'
            'export_dir = "relative"\nlisten_port = 6514\n'
            'retention_days = 30\nmax_size_gb = 10\n',
            '[audit_collector]\nenabled = false\n'
            'export_dir = "/root/audit-export"\nlisten_port = 70000\n'
            'retention_days = 30\nmax_size_gb = 10\n',
            '[audit_collector]\nenabled = false\n'
            'export_dir = "/root/audit-export"\nlisten_port = 6514\n'
            'retention_days = 0\nmax_size_gb = 10\n',
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            for section in invalid:
                with self.subTest(section=section):
                    path.write_text(source + "\n" + section)
                    with self.assertRaises(ValueError):
                        render.load_config(path)

            path.write_text(
                source
                + '\n[audit_collector]\n'
                'enabled = true\nexport_dir = "/root/audit-export"\n'
                'listen_port = 6514\nretention_days = 30\nmax_size_gb = 10\n'
            )
            with self.assertRaisesRegex(ValueError, "proxmox"):
                render.load_config(path)

    def test_enabled_audit_collector_rejects_empty_or_root_export_dir(self):
        source = (ROOT / "settings.example.toml").read_text()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            for export_dir in ("", "/root"):
                with self.subTest(export_dir=export_dir):
                    settings = source.replace(
                        "enabled = false",
                        "enabled = true",
                    ).replace(
                        'export_dir = "/root/forcad-audit-export"',
                        f'export_dir = "{export_dir}"',
                    )
                    path.write_text(settings)
                    with self.assertRaisesRegex(ValueError, "export_dir"):
                        render.load_config(path)

    def test_enabled_audit_collector_renders_exact_24_team_and_npc_inventory(self):
        config = self._audit_config()
        config["teams"] = {
            "members_per_team": 6,
            "entries": [
                {
                    "name": f"Team{number}",
                    "logo": None,
                    "highlighted": False,
                    "kind": "player",
                    "token": None,
                }
                for number in range(1, 25)
            ] + [{
                "name": "NPC",
                "logo": None,
                "highlighted": False,
                "kind": "npc",
                "token": None,
            }],
        }
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "audit_collector"
            source.mkdir()
            (source / "install.sh").write_text("#!/bin/sh\n")
            (source / "collector.conf.in").write_text("port=6514\n")
            (source / "forcad-ssh-flows.service").write_text("participants=@@PARTICIPANTS@@\n")
            (source / "ca.key").write_text("must not ship\n")
            with mock.patch.object(render, "AUDIT_COLLECTOR_SOURCE", source), \
                 mock.patch.object(render, "fresh_forcad_files", return_value={}):
                files = render.render(config)
        rows = list(csv.DictReader(
            io.StringIO(files["router/audit-collector/network.csv"])
        ))
        self.assertEqual(len(rows), 25)
        self.assertEqual(
            [row["vmid"] for row in rows],
            [str(vmid) for vmid in range(410, 435)],
        )
        self.assertEqual(rows[0]["name"], "team-101")
        self.assertEqual(rows[-1]["name"], "npc-125")
        self.assertEqual(rows[0]["bridge"], "vmbr42")
        self.assertEqual(rows[-1]["vlan"], "125")
        self.assertEqual(
            files["router/audit-collector/gateway-ips.txt"].splitlines(),
            [f"10.183.{number}.1" for number in range(101, 126)],
        )
        self.assertIn("router/audit-collector/install.sh", files)
        self.assertNotIn("router/audit-collector/ca.key", files)

    def test_router_wan_ssh_is_limited_to_listed_hosts(self):
        self.config["router"]["wan_ssh_sources"] = ["45.135.94.122"]
        rules = render.router_rules(self.config)
        self.assertIn(
            "iifname $wan_if ip saddr 45.135.94.122 ip daddr $wan_ip "
            "tcp dport 22 ct state new counter accept",
            rules,
        )
        self.config["router"]["wan_ssh_sources"] = []
        self.assertNotIn(
            "tcp dport 22 ct state new counter accept", render.router_rules(self.config)
        )

    def test_public_origin_uses_router_wan_or_external_tls_domain(self):
        self.assertEqual(render.board_origin(self.config), "http://203.0.113.10")
        config = copy.deepcopy(self.config)
        config["env"]["public_scheme"] = "https"
        config["board_tls"].update(enabled=True, domain="board.example.org")
        self.assertEqual(render.board_origin(config), "https://board.example.org")
        environment = render.forcad_environment(config)
        self.assertIn('FORCAD_NGINX_BIND="10.183.2.10"', environment)
        self.assertIn('FORCAD_NGINX_TLS_BIND="10.183.2.10"', environment)
        self.assertIn('PUBLIC_ORIGIN="https://board.example.org"', environment)
        self.assertIn(
            'PUBLIC_ORIGINS="https://board.example.org,http://10.183.2.10"',
            environment,
        )
        files = render.fresh_forcad_files(config)
        self.assertIn(
            'PUBLIC_ORIGINS="https://board.example.org,http://10.183.2.10"\n',
            files["forcad/host/environment.env"],
        )

    def test_https_origin_requires_tls_and_public_listener(self):
        source = (ROOT / "settings.example.toml").read_text().replace(
            'public_scheme = "http"', 'public_scheme = "https"'
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(source)
            with self.assertRaisesRegex(ValueError, "public listener"):
                render.load_config(path)
            path.write_text(
                source.replace(
                    "[board_tls]\nenabled = false",
                    "[board_tls]\nenabled = true",
                ).replace("public_ports = [80, 443]", "public_ports = []")
            )
            with self.assertRaisesRegex(ValueError, "public listener"):
                render.load_config(path)

    def test_revision_requires_immutable_commit_sha(self):
        source = (ROOT / "settings.example.toml").read_text()
        revision = next(
            line for line in source.splitlines() if line.startswith("revision = ")
        )
        source = source.replace(revision, 'revision = "main"')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(source)
            with self.assertRaisesRegex(ValueError, "immutable"):
                render.load_config(path)

    def test_installer_fetches_sha_detached_and_verifies_head(self):
        script = render.fresh_forcad_bundle(self.config)["forcad/install.sh"]
        self.assertNotIn('git clone --depth 1 --branch "$revision"', script)
        self.assertIn('git -C "$target" fetch --depth 1 origin "$revision"', script)
        self.assertIn('git -C "$target" checkout --detach --quiet "$revision"', script)
        self.assertIn('git -C "$target" rev-parse --verify HEAD', script)

    def test_wan_diagnostics_require_related_vulnbox_tuples(self):
        rules = render.router_rules(self.config)
        wan_diagnostics = (
            "iifname $wan_if ct state related ct original ip daddr $wan_ip "
            "meta l4proto icmp icmp type { destination-unreachable, time-exceeded, "
            "parameter-problem } counter accept"
        )
        team_diagnostics = (
            "iifname $team_ifs ct state related "
            "ct original ip saddr { $attack_net, $forcad_ip } "
            "ct original ip daddr $vulnboxes meta l4proto icmp "
            "icmp type { destination-unreachable, time-exceeded, parameter-problem } "
            "counter accept"
        )
        generic_related = "ct state related meta l4proto != icmp counter accept"
        input_rules = rules.split("    # Recheck", 1)[0]
        self.assertIn(wan_diagnostics, rules)
        self.assertIn(team_diagnostics, rules)
        self.assertIn("ct state established counter accept", input_rules)
        self.assertLess(rules.index(wan_diagnostics), rules.index(generic_related))
        self.assertLess(rules.index(team_diagnostics), rules.index("jump phase_rules"))
        self.assertNotIn("ct state established,related counter accept", input_rules)
        self.assertNotIn(
            "ct state related meta l4proto icmp icmp type { destination-unreachable, "
            "time-exceeded, parameter-problem } counter accept",
            rules,
        )

    def test_public_wan_ssh_does_not_open_other_router_ports(self):
        self.config["router"]["wan_ssh_public"] = True
        rules = render.router_rules(self.config)
        self.assertIn(
            "iifname $wan_if ip daddr $wan_ip tcp dport 22 ct state new counter accept",
            rules,
        )
        self.assertIn("type filter hook input priority -10; policy drop;", rules)
        self.assertNotIn("iifname $wan_if ip daddr $wan_ip tcp dport 80", rules)

    def test_router_registry_accepts_only_team_networks(self):
        rules = render.router_rules(self.config)
        self.assertIn(
            "iifname $team_ifs ip saddr $team_nets tcp dport 5000 counter accept",
            rules,
        )
        self.assertIn("type filter hook input priority -10; policy drop;", rules)
        with mock.patch.object(render, "fresh_forcad_files", return_value={}):
            files = render.render(self.config)
        self.assertIn("router/registry.yml", files)
        self.assertIn(
            "remoteurl: https://registry-1.docker.io", files["router/registry.yml"]
        )

        host = json.loads(files["router/host.json"])
        self.assertNotIn("registry_enabled", host)
        self.assertNotIn("registry_max_size_gb", host)

    def test_legacy_router_settings_enable_registry_by_default(self):
        example = (ROOT / "settings.example.toml").read_text().replace(
            "[router.registry]\nenabled = true\nmax_size_gb = 10\n", ""
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(example)
            config = render.load_config(path)
            with mock.patch.object(render, "fresh_forcad_files", return_value={}):
                files = render.render(config)

        self.assertIs(config["router"]["registry"]["enabled"], True)
        self.assertEqual(config["router"]["registry"]["max_size_gb"], 10)
        self.assertIn(
            "iifname $team_ifs ip saddr $team_nets tcp dport 5000 counter accept",
            files["router/common.nft"],
        )
        self.assertIn("router/registry.yml", files)
        host = json.loads(files["router/host.json"])
        self.assertNotIn("registry_enabled", host)
        self.assertNotIn("registry_max_size_gb", host)

    def test_disabled_router_registry_is_omitted_from_rendered_router(self):
        example = (ROOT / "settings.example.toml").read_text().replace(
            "[router.registry]\nenabled = true", "[router.registry]\nenabled = false"
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(example)
            config = render.load_config(path)
            with mock.patch.object(render, "fresh_forcad_files", return_value={}):
                files = render.render(config)

        rules = files["router/common.nft"]
        self.assertNotIn("tcp dport 5000 counter accept", rules)
        self.assertIn("iifname $vpn_if ip saddr $admin_net counter accept", rules)
        self.assertNotIn("router/registry.yml", files)
        host = json.loads(files["router/host.json"])
        self.assertIs(host["registry_enabled"], False)
        self.assertNotIn("registry_max_size_gb", host)

    def test_router_registry_size_defaults_and_custom_value_is_rendered(self):
        example = (ROOT / "settings.example.toml").read_text()
        registry = "[router.registry]\nenabled = true\nmax_size_gb = 10\n"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(
                example.replace(registry, "[router.registry]\nenabled = true\n")
            )
            enabled_only = render.load_config(path)
            self.assertEqual(enabled_only["router"]["registry"]["max_size_gb"], 10)

            for size in (1, 16384):
                path.write_text(
                    example.replace("max_size_gb = 10", f"max_size_gb = {size}")
                )
                self.assertEqual(
                    render.load_config(path)["router"]["registry"]["max_size_gb"],
                    size,
                )

            path.write_text(
                example.replace(
                    registry,
                    "[router.registry]\nmax_size_gb = 25\n",
                )
            )
            missing_enabled = render.load_config(path)
            self.assertIs(missing_enabled["router"]["registry"]["enabled"], True)
            self.assertEqual(missing_enabled["router"]["registry"]["max_size_gb"], 25)
            host = json.loads(render.host_bundle(missing_enabled)["router/host.json"])
            self.assertEqual(host["registry_max_size_gb"], 25)
            self.assertNotIn("registry_enabled", host)

    def test_router_registry_settings_reject_invalid_values_and_keys(self):
        example = (ROOT / "settings.example.toml").read_text()
        marker = "[router.registry]\nenabled = true\nmax_size_gb = 10\n"
        invalid_settings = (
            'enabled = "true"\n',
            "enabled = 1\n",
            "enabled = true\nmax_size_gb = true\n",
            "enabled = true\nmax_size_gb = 0\n",
            "enabled = true\nmax_size_gb = 16385\n",
            "enabled = true\nmax_size_gb = 1.5\n",
            "enabled = true\nmax_size_gb = 10\nextra = false\n",
            "extra = false\n",
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            for registry in invalid_settings:
                with self.subTest(registry=registry):
                    path.write_text(
                        example.replace(marker, "[router.registry]\n" + registry)
                    )
                    with self.assertRaisesRegex(ValueError, "router.registry"):
                        render.load_config(path)

    def test_public_wan_ssh_requires_boolean(self):
        example = (ROOT / "settings.example.toml").read_text().replace(
            "wan_ssh_public = false", 'wan_ssh_public = "true"'
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(example)
            with self.assertRaisesRegex(ValueError, "router.wan_ssh_public"):
                render.load_config(path)

    def test_router_wan_ssh_rejects_broad_or_invalid_sources(self):
        example = (ROOT / "settings.example.toml").read_text()
        for source in ("0.0.0.0/0", "0.0.0.0", "45.135.94.122; accept"):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "settings.toml"
                path.write_text(
                    example.replace(
                        "wan_ssh_sources = []",
                        f'wan_ssh_sources = ["{source}"]',
                    )
                )
                with self.assertRaisesRegex(ValueError, "router.wan_ssh_sources"):
                    render.load_config(path)

    def test_role_updates_after_clone_mode_overrides_keep_existing_peers(self):
        original = (ROOT / "settings.example.toml").read_text().replace(
            "[proxmox]\nenabled = false", "[proxmox]\nenabled = true"
        )
        with tempfile.TemporaryDirectory() as directory:
            settings = Path(directory) / "settings.toml"
            output = Path(directory) / "runtime"
            settings.write_text(original)
            config = render.load_config(settings)
            files = render.render(config)
            files["settings.toml"] = original
            render.write_bundle(output, files)
            render.generate_wireguard(config, output)
            admin = output / "wireguard/admins/admin-01.conf"
            attack = output / "vpn/server/wg-attack.conf"
            previous = (admin.read_bytes(), attack.read_bytes())

            # A single failed clone was retried without re-rendering runtime.
            updated = original.replace("admins = 1", "admins = 2")
            settings.write_text(
                updated + '\n[proxmox.vulnbox.clone_modes]\n"411" = "full"\n'
            )
            render.extend_admins(render.load_config(settings), settings, output)
            self.assertTrue((output / "wireguard/admins/admin-02.conf").is_file())
            snapshot = output / "settings.toml"
            self.assertEqual(snapshot.read_bytes(), settings.read_bytes())
            vpn_archive = (output / "vpn.tar.gz").read_bytes()

            # Remove the override, change both defaults and update only the router.
            settings.write_text(
                updated.replace('clone_mode = "linked"', 'clone_mode = "full"')
                .replace('clone_mode = "full"', 'clone_mode = "linked"', 1)
                .replace("wan_ssh_sources = []", 'wan_ssh_sources = ["192.0.2.10"]')
            )
            render.refresh_router(render.load_config(settings), settings, output)
            self.assertIn("192.0.2.10", (output / "router/common.nft").read_text())
            self.assertEqual(snapshot.read_bytes(), settings.read_bytes())
            self.assertEqual((output / "vpn.tar.gz").read_bytes(), vpn_archive)
            self.assertEqual((admin.read_bytes(), attack.read_bytes()), previous)

    def test_clone_override_does_not_authorize_other_vm_changes(self):
        original = (ROOT / "settings.example.toml").read_text().replace(
            "[proxmox]\nenabled = false", "[proxmox]\nenabled = true"
        )
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "runtime"
            settings = Path(directory) / "settings.toml"
            (output / "router").mkdir(parents=True)
            firewall = output / "router/common.nft"
            firewall.write_text("unchanged\n")
            snapshot = output / "settings.toml"
            snapshot.write_text(original)
            changed = original.replace('vpn_bridge = "vmbr40"', 'vpn_bridge = "vmbr70"')
            changed += '\n[proxmox.vulnbox.clone_modes]\n"411" = "full"\n'
            settings.write_text(changed)
            with self.assertRaisesRegex(ValueError, "Only router"):
                render.refresh_router(render.load_config(settings), settings, output)
            settings.write_text(changed.replace("admins = 1", "admins = 2"))
            with self.assertRaisesRegex(ValueError, "Only an increase"):
                render.extend_admins(render.load_config(settings), settings, output)
            self.assertEqual(snapshot.read_text(), original)
            self.assertEqual(firewall.read_text(), "unchanged\n")

    def test_refresh_router_preserves_wireguard_and_other_archives(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            output = base / "runtime"
            router = output / "router"
            router.mkdir(parents=True)
            (router / "common.nft").write_text("old firewall\n")
            (router / "other.conf").write_text("keep\n")
            wireguard = output / "wireguard"
            wireguard.mkdir()
            (wireguard / "secret").write_text("fixed identity\n")
            (output / "vpn.tar.gz").write_bytes(b"fixed vpn bundle\n")
            (output / "forcad.tar.gz").write_bytes(b"fixed forcad bundle\n")
            old_settings = (ROOT / "settings.example.toml").read_text()
            (output / "settings.toml").write_text(old_settings)
            config = base / "settings.toml"
            config.write_text(
                old_settings.replace(
                    "wan_ssh_sources = []", 'wan_ssh_sources = ["45.135.94.122"]'
                ).replace("wan_ssh_public = false", "wan_ssh_public = true")
            )
            command = [
                sys.executable,
                str(ROOT / "render.py"),
                "--config",
                str(config),
                "--output",
                str(output),
                "--refresh-router",
            ]
            result = subprocess.run(command, capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(
                "iifname $wan_if ip daddr $wan_ip tcp dport 22",
                (router / "common.nft").read_text(),
            )
            with tarfile.open(output / "router.tar.gz") as archive:
                self.assertIn(
                    b"iifname $wan_if ip daddr $wan_ip tcp dport 22",
                    archive.extractfile("router/common.nft").read(),
                )
            self.assertEqual((router / "other.conf").read_text(), "keep\n")
            self.assertEqual((wireguard / "secret").read_text(), "fixed identity\n")
            self.assertEqual((output / "vpn.tar.gz").read_bytes(), b"fixed vpn bundle\n")
            self.assertEqual(
                (output / "forcad.tar.gz").read_bytes(), b"fixed forcad bundle\n"
            )
            self.assertEqual((output / "settings.toml").read_text(), config.read_text())

    def test_refresh_router_registry_toggle_updates_only_router_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            output = base / "runtime"
            settings = base / "settings.toml"
            example_settings = (ROOT / "settings.example.toml").read_text()
            original_settings = example_settings.replace(
                "[router.registry]\nenabled = true\nmax_size_gb = 10\n", ""
            )
            settings.write_text(original_settings)
            original_config = render.load_config(settings)
            files = render.render(original_config)
            files["settings.toml"] = original_settings
            render.write_bundle(output, files)

            old_host = b"# prior router host\n"
            host_file = output / "router/host.py"
            host_file.write_bytes(old_host)
            commands_file = output / "router/COMMANDS.md"
            commands_file.write_text("old commands\n")
            (output / "router/routerlib/registry.py").unlink(missing_ok=True)

            local_file = output / "router/local.conf"
            local_file.write_text("keep this file\n")
            wireguard_key = output / "wireguard/server/wg-attack.conf"
            wireguard_key.parent.mkdir(parents=True)
            wireguard_key.write_bytes(b"fixed private key\n")
            (output / "vpn.tar.gz").write_bytes(b"fixed vpn archive\n")
            (output / "forcad.tar.gz").write_bytes(b"fixed forcad archive\n")
            render.create_archives(output, roles=("router",))

            with tarfile.open(output / "router.tar.gz", "r:gz") as archive:
                self.assertIn("router/registry.yml", archive.getnames())

            command = [
                sys.executable,
                str(ROOT / "render.py"),
                "--config",
                str(settings),
                "--output",
                str(output),
                "--refresh-router",
            ]
            registry_settings = "[router.registry]\nenabled = true\nmax_size_gb = 10\n"
            for enabled, max_size_gb in ((True, 10), (False, 10), (True, 25), (True, 12)):
                updated_settings = example_settings.replace(
                    registry_settings,
                    "[router.registry]\n"
                    f"enabled = {str(enabled).lower()}\n"
                    f"max_size_gb = {max_size_gb}\n",
                )
                settings.write_text(updated_settings)
                completed = subprocess.run(
                    command, capture_output=True, text=True, check=False
                )
                self.assertEqual(completed.returncode, 0, completed.stderr)

                with tarfile.open(output / "router.tar.gz", "r:gz") as archive:
                    names = set(archive.getnames())
                    if enabled:
                        self.assertIn("router/registry.yml", names)
                    else:
                        self.assertNotIn("router/registry.yml", names)
                    self.assertIn("router/local.conf", names)
                    self.assertIn("router/host.py", names)
                    host_code = archive.extractfile("router/host.py").read()
                    self.assertNotEqual(host_code, old_host)
                    self.assertEqual(host_code, (ROOT / "router/host.py").read_bytes())
                    self.assertEqual(
                        archive.extractfile("router/COMMANDS.md").read(),
                        (ROOT / "COMMANDS.md").read_bytes(),
                    )
                    self.assertIn("router/routerlib/registry.py", names)
                    self.assertEqual(
                        archive.extractfile("router/routerlib/registry.py").read(),
                        (ROOT / "router/routerlib/registry.py").read_bytes(),
                    )
                    host = json.loads(archive.extractfile("router/host.json").read())
                    if enabled:
                        self.assertNotIn("registry_enabled", host)
                        if max_size_gb == 10:
                            self.assertNotIn("registry_max_size_gb", host)
                        else:
                            self.assertEqual(host["registry_max_size_gb"], max_size_gb)
                    else:
                        self.assertIs(host["registry_enabled"], False)
                        self.assertNotIn("registry_max_size_gb", host)
                    rules = archive.extractfile("router/common.nft").read().decode()
                    if enabled:
                        self.assertIn("tcp dport 5000 counter accept", rules)
                    else:
                        self.assertNotIn("tcp dport 5000 counter accept", rules)
                    self.assertIn(
                        "iifname $vpn_if ip saddr $admin_net counter accept", rules
                    )

                self.assertEqual(
                    (output / "router/local.conf").read_text(), "keep this file\n"
                )
                self.assertEqual(
                    (output / "settings.toml").read_text(), updated_settings
                )
                self.assertEqual(
                    (output / "vpn.tar.gz").read_bytes(), b"fixed vpn archive\n"
                )
                self.assertEqual(
                    (output / "forcad.tar.gz").read_bytes(), b"fixed forcad archive\n"
                )
                self.assertEqual(wireguard_key.read_bytes(), b"fixed private key\n")

    def test_refresh_router_refuses_symlinked_registry_package_files(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            output = base / "runtime"
            router = output / "router"
            router.mkdir(parents=True)
            original_settings = (ROOT / "settings.example.toml").read_text()
            snapshot = output / "settings.toml"
            snapshot.write_text(original_settings)
            firewall = router / "common.nft"
            firewall.write_text("old firewall\n")
            external = base / "external-host.json"
            external.write_text("keep\n")
            host = router / "host.json"
            host.symlink_to(external)
            updated_settings = base / "settings.toml"
            updated_settings.write_text(
                original_settings.replace(
                    "[router.registry]\nenabled = true",
                    "[router.registry]\nenabled = false",
                )
            )

            with self.assertRaisesRegex(ValueError, "symlink|regular file"):
                render.refresh_router(
                    render.load_config(updated_settings), updated_settings, output
                )

            self.assertTrue(host.is_symlink())
            self.assertEqual(external.read_text(), "keep\n")
            self.assertEqual(firewall.read_text(), "old firewall\n")
            self.assertEqual(snapshot.read_text(), original_settings)

    def test_refresh_router_keeps_snapshot_when_archive_creation_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            output = base / "runtime"
            settings = base / "settings.toml"
            original_settings = (ROOT / "settings.example.toml").read_text()
            settings.write_text(original_settings)
            original_config = render.load_config(settings)
            files = render.render(original_config)
            files["settings.toml"] = original_settings
            render.write_bundle(output, files)
            render.create_archives(output, roles=("router",))

            updated_settings = original_settings.replace(
                "enabled = true", "enabled = false", 1
            )
            settings.write_text(updated_settings)
            config = render.load_config(settings)
            create_archive = render.create_archives
            attempts = 0

            def fail_first_archive(*args, **kwargs):
                nonlocal attempts
                attempts += 1
                if attempts == 1:
                    raise OSError("archive failed")
                return create_archive(*args, **kwargs)

            snapshot = output / "settings.toml"
            old_firewall = (output / "router/common.nft").read_bytes()
            with mock.patch.object(
                render, "create_archives", side_effect=fail_first_archive
            ):
                with self.assertRaisesRegex(OSError, "archive failed"):
                    render.refresh_router(config, settings, output)
                self.assertEqual(snapshot.read_text(), original_settings)
                self.assertEqual((output / "router/common.nft").read_bytes(), old_firewall)
                with tarfile.open(output / "router.tar.gz", "r:gz") as archive:
                    self.assertIn("router/registry.yml", archive.getnames())

                render.refresh_router(config, settings, output)

            self.assertEqual(attempts, 2)
            self.assertEqual(snapshot.read_text(), updated_settings)
            with tarfile.open(output / "router.tar.gz", "r:gz") as archive:
                self.assertNotIn("router/registry.yml", archive.getnames())
                host = json.loads(archive.extractfile("router/host.json").read())
                self.assertIs(host["registry_enabled"], False)

    def test_refresh_router_rolls_back_when_a_file_write_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            output = base / "runtime"
            settings = base / "settings.toml"
            original = (ROOT / "settings.example.toml").read_text()
            settings.write_text(original)
            config = render.load_config(settings)
            files = render.render(config)
            files["settings.toml"] = original
            render.write_bundle(output, files)
            render.create_archives(output, roles=("router",))
            firewall = output / "router/common.nft"
            old_firewall = firewall.read_bytes()
            updated = original.replace(
                "wan_ssh_sources = []", 'wan_ssh_sources = ["192.0.2.10"]'
            )
            settings.write_text(updated)
            original_write = render._write_refresh_file
            writes = 0

            def fail_second_write(path, content):
                nonlocal writes
                writes += 1
                if writes == 2:
                    raise OSError("write failed")
                return original_write(path, content)

            with mock.patch.object(render, "_write_refresh_file", side_effect=fail_second_write):
                with self.assertRaisesRegex(OSError, "write failed"):
                    render.refresh_router(render.load_config(settings), settings, output)

            self.assertEqual(writes, 2)
            self.assertEqual(firewall.read_bytes(), old_firewall)
            self.assertEqual((output / "settings.toml").read_text(), original)

    def test_allocations_are_unique_and_do_not_use_server_addresses(self):
        self.config["teams"]["entries"] = [
            {"name": f"team-{number:02}", "logo": None, "highlighted": False}
            for number in range(1, 33)
        ]
        allocated = render.teams(self.config)
        peers = [ip for team in allocated for ip in team["peers"]]
        self.assertEqual(len(peers), 160)
        self.assertEqual(len(set(peers)), 160)
        self.assertNotIn("10.183.200.1", peers)
        for team in allocated:
            subnet = ipaddress.ip_network(team["vpn_cidr"])
            self.assertTrue(
                all(ipaddress.ip_address(ip) in subnet for ip in team["peers"])
            )

    def test_npc_gets_target_network_without_participant_identity(self):
        entries = [
            {"name": f"team-{number:02}", "logo": None, "highlighted": False}
            for number in range(1, 19)
        ]
        entries.append(
            {
                "name": "npc-test",
                "logo": None,
                "highlighted": False,
                "kind": "npc",
            }
        )
        self.config["teams"]["entries"] = entries

        inventory = render.teams(self.config)
        npc = inventory[-1]
        self.assertEqual(npc["id"], 19)
        self.assertEqual(npc["kind"], "npc")
        self.assertEqual(npc["vlan"], 119)
        self.assertEqual(npc["network"], "10.183.119.0/24")
        self.assertEqual(npc["vulnbox"], "10.183.119.2")
        self.assertIsNone(npc["vpn_cidr"])
        self.assertEqual(npc["peers"], [])
        self.assertEqual(
            [team["vpn_cidr"] for team in inventory[:-1]],
            [f"10.183.200.{offset}/29" for offset in range(0, 18 * 8, 8)],
        )

        files = render.render(self.config)
        self.assertIn("    kind: npc\n", files["forcad/config.yml"])
        self.assertIn("    ip: 10.183.119.2\n", files["forcad/config.yml"])
        self.assertNotIn("10.183.119.0/24", files["forcad/config.yml"])
        self.assertIn("10.183.119.2", files["router/network.json"])
        rendered_inventory = json.loads(files["teams.json"])
        self.assertNotIn("kind", rendered_inventory[0])
        self.assertEqual(rendered_inventory[-1]["kind"], "npc")
        self.assertIn("10.183.119.2", files["router/common.nft"])
        self.assertIn(
            "oifname \"ens21.119\" ip daddr 10.183.119.2 "
            "ip saddr { $forcad_ip, $attack_net, $admin_net } snat to 10.183.119.1",
            files["router/common.nft"],
        )
        self.assertNotIn("ip saddr None", files["router/common.nft"])
        self.assertNotIn(
            "ct original ip daddr 10.183.119.2 meta l4proto tcp",
            files["router/common.nft"],
        )
        self.assertNotIn("ip daddr None", files["vpn/firewall.nft"])

    def test_team_kind_defaults_to_player_and_rejects_invalid_or_multiple_npcs(self):
        example = (ROOT / "settings.example.toml").read_text()
        player_only = example.replace(
            '[[teams.entries]]\nname = "NPC"\nlogo = ""\n'
            'kind = "npc"\nhighlighted = true\n\n',
            "",
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(player_only)
            config = render.load_config(path)
            self.assertEqual(
                [entry["kind"] for entry in config["teams"]["entries"]],
                ["player", "player"],
            )
            self.assertNotIn("kind:", render.forcad_config(config))

            first_npc = player_only.replace(
                'name = "danosito\'s ai farm"',
                'name = "danosito\'s ai farm"\nkind = "npc"',
            )
            path.write_text(
                first_npc.replace(
                    'name = "pod egidoy"',
                    'name = "pod egidoy"\nkind = "npc"',
                )
            )
            with self.assertRaisesRegex(ValueError, "at most one NPC"):
                render.load_config(path)

            path.write_text(
                first_npc.replace(
                    '[[teams.entries]]\nname = "pod egidoy"\n'
                    "# Logo path relative to public/teams/.\n"
                    'logo = "egida.png"\nhighlighted = true\n\n',
                    "",
                )
            )
            with self.assertRaisesRegex(ValueError, "at least one player team"):
                render.load_config(path)

            path.write_text(
                player_only.replace(
                    "highlighted = false", 'highlighted = false\nkind = "bot"', 1
                )
            )
            with self.assertRaisesRegex(ValueError, "kind must be player or npc"):
                render.load_config(path)

    def test_configured_team_tokens_stay_in_forcad_config(self):
        first = "0123456789012345"
        last = "fedcba9876543210"
        example = (ROOT / "settings.example.toml").read_text().replace(
            "highlighted = false", f'highlighted = false\ntoken = "{first}"', 1
        ).replace(
            'kind = "npc"', f'kind = "npc"\ntoken = "{last}"'
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(example)
            files = render.render(render.load_config(path))

        config = yaml.safe_load(files["forcad/config.yml"])
        self.assertEqual([team["token"] for team in config["teams"]], [first, None, last])
        self.assertNotIn(first, files["teams.json"])
        self.assertNotIn(last, files["teams.json"])

    def test_team_tokens_reject_invalid_values_and_duplicates(self):
        example = (ROOT / "settings.example.toml").read_text()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            for value in ("true", '""', '"abcd"', '"FEDCBA9876543210"'):
                with self.subTest(value=value):
                    path.write_text(
                        example.replace(
                            "highlighted = false", f"highlighted = false\ntoken = {value}", 1
                        )
                    )
                    with self.assertRaisesRegex(ValueError, r"teams\.entries\[1\]\.token"):
                        render.load_config(path)

            path.write_text(
                example.replace(
                    "[[teams.entries]]",
                    '[[teams.entries]]\ntoken = "0000000000000001"',
                    2,
                )
            )
            with self.assertRaisesRegex(ValueError, r"teams\.entries\[2\]\.token"):
                render.load_config(path)

    def test_rejects_invalid_and_injectable_config(self):
        example = (ROOT / "settings.example.toml").read_text()
        bad_inputs = [
            example.replace('source = "example_game_service/checker"', 'source = "../"'),
            example.replace("extra_checks = 0", "extra_checks = -1"),
            example.replace("extra_checks = 0", "extra_checks = 9"),
            example.replace("extra_checks = 0", "extra_checks = true"),
            example.replace("extra_checks = 0", "extra_checks = 1.5"),
            example.replace("extra_checks = 0", "extra_checks = 2").replace(
                'mode = "classic"', 'mode = "blitz"'
            ),
            example.replace("extra_checks = 0", "extra_checks = 2").replace(
                "round_time = 60", "round_time = 13"
            ),
            example.replace(
                'wan_interface = "ens18"', 'wan_interface = "ens18; reboot"'
            ),
            example.replace('team_trunk = "ens21"', 'team_trunk = "ens19"'),
            example.replace("members_per_team = 5", "members_per_team = 14"),
            example.replace("game_tcp_ports = [8080, 8081]", "game_tcp_ports = [22]"),
            example.replace("game_udp_ports = []", "game_udp_ports = [0]"),
            example.replace("game_udp_ports = []", "game_udp_ports = [53, 53]"),
            example.replace("admin_port = 56768", "admin_port = 56767"),
            example.replace('203.0.113.1"', '203.0.114.1"'),
            example.replace("203.0.113.", "10.183.1."),
            example.replace("203.0.113.", "10.183.200."),
            example.replace(
                'admin_vpn = "10.183.202.0/24"',
                'admin_vpn = "10.183.200.0/24"',
            ),
            example.replace(
                'participant_vpn = "10.183.200.0/23"',
                'participant_vpn = "10.183.200.0/29"',
            ),
            example.replace("team_vlan_start = 101", "team_vlan_start = 4094"),
            example.replace("vpn.example.org", "vpn.example.org:51820"),
            example.replace("admins = 1", "admins = 1\nteamz = 20"),
            example.replace(
                'public_host = "10.183.2.10"', 'public_host = "10.183.3.11"'
            ),
            example.replace('logo = "danosito.jpg"', 'logo = "../danosito.jpg"'),
            example.replace('name = "danosito\'s ai farm"', 'name = "../outside"'),
            example.replace('name = "danosito\'s ai farm"', 'name = "team\\n[Peer]"'),
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            for text in bad_inputs:
                with self.subTest(config=text):
                    path.write_text(text)
                    with self.assertRaises(ValueError):
                        render.load_config(path)

    def test_seven_members_have_unique_routed_addresses(self):
        example = (ROOT / "settings.example.toml").read_text()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(
                example.replace("members_per_team = 5", "members_per_team = 7")
                .replace(
                    'participant_vpn = "10.183.200.0/23"',
                    'participant_vpn = "10.183.200.0/27"',
                )
            )
            config = render.load_config(path)
        inventory = [team for team in render.teams(config) if team["kind"] == "player"]
        peers = [peer for team in inventory for peer in team["peers"]]
        self.assertEqual(len(inventory), 2)
        self.assertEqual(len(set(peers)), 14)
        self.assertNotIn("10.183.200.1", peers)
        for team in inventory:
            network = ipaddress.ip_network(team["vpn_cidr"])
            self.assertEqual(network.prefixlen, 28)
            self.assertEqual(len(team["peers"]), 7)
            self.assertTrue(
                all(ipaddress.ip_address(peer) in network for peer in team["peers"])
            )
        config["network"]["participant_vpn"] = "10.183.200.0/29"
        with self.assertRaisesRegex(ValueError, "one /28 per team"):
            render.network_layout(config)

    def test_twelve_teams_route_ten_members_each_inside_the_existing_pool(self):
        example = (ROOT / "settings.example.toml").read_text()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(example.replace("members_per_team = 5", "members_per_team = 10"))
            config = render.load_config(path)
        config["teams"]["entries"] = [
            {**config["teams"]["entries"][0], "name": f"Team{i}"}
            for i in range(1, 13)
        ]
        teams = render.teams(config)
        addresses = set()
        for i, team in enumerate(teams):
            self.assertEqual(team["vpn_cidr"], f"10.183.200.{16 * i}/28")
            self.assertEqual(len(team["peers"]), 10)
            addresses.update(team["peers"])
        self.assertEqual(len(addresses), 120)
        self.assertNotIn("10.183.200.1", addresses)

    def test_extra_checks_are_optional_and_rendered(self):
        example = (ROOT / "settings.example.toml").read_text()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            for source in (example, example.replace("extra_checks = 0\n", "")):
                with self.subTest(explicit_setting="extra_checks" in source):
                    path.write_text(source)
                    config = render.load_config(path)
                    self.assertEqual(config["game"]["extra_checks"], 0)
                    self.assertNotIn("extra_checks:", render.forcad_config(config))
            path.write_text(example.replace("extra_checks = 0", "extra_checks = 2"))
            config = render.load_config(path)
            self.assertIn("  extra_checks: 2\n", render.forcad_config(config))

    def test_public_scoreboard_freeze_rounds_are_rendered_and_bounded(self):
        example = (ROOT / "settings.example.toml").read_text()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(example)
            config = render.load_config(path)
            self.assertEqual(config["game"]["public_scoreboard_freeze_rounds"], 0)
            self.assertIn(
                "  public_scoreboard_freeze_rounds: 0\n",
                render.forcad_config(config),
            )

            for value in ("-1", "true", "1.5", "300"):
                with self.subTest(value=value):
                    path.write_text(
                        example.replace(
                            "public_scoreboard_freeze_rounds = 0",
                            f"public_scoreboard_freeze_rounds = {value}",
                        )
                    )
                    with self.assertRaises(ValueError):
                        render.load_config(path)

            path.write_text(
                example.replace(
                    "public_scoreboard_freeze_rounds = 0",
                    "public_scoreboard_freeze_rounds = 5",
                )
            )
            config = render.load_config(path)
            self.assertIn(
                "  public_scoreboard_freeze_rounds: 5\n",
                render.forcad_config(config),
            )

    def test_team_networks_do_not_overlap_other_configured_networks(self):
        self.config["teams"]["entries"] = [
            {"name": f"team-{number:02}", "logo": None, "highlighted": False}
            for number in range(1, 33)
        ]
        allocated = render.teams(self.config)
        networks = [ipaddress.ip_network(team["network"]) for team in allocated]
        self.assertEqual(str(networks[0]), "10.183.101.0/24")
        self.assertEqual(str(networks[-1]), "10.183.132.0/24")
        layout = render.network_layout(self.config)
        networks += [
            layout["router_vpn"],
            layout["forcad"],
            layout["participant_vpn"],
            layout["admin_vpn"],
        ]
        for index, network in enumerate(networks):
            self.assertFalse(
                any(network.overlaps(other) for other in networks[index + 1 :])
            )
        for team in allocated:
            network = ipaddress.ip_network(team["network"])
            self.assertEqual(team["gateway"], str(network[1]))
            self.assertEqual(team["vulnbox"], str(network[2]))

    def test_wan_can_use_a_nonoverlapping_private_network(self):
        example = (ROOT / "settings.example.toml").read_text()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(example.replace("203.0.113.", "10.0.2."))
            self.assertEqual(
                render.load_config(path)["router"]["wan_address"], "10.0.2.10/24"
            )

    def test_custom_network_settings_drive_generated_files(self):
        example = (ROOT / "settings.example.toml").read_text()
        custom = (
            example.replace("10.183.1.0/30", "192.168.10.0/30")
            .replace("10.183.2.0/24", "172.25.2.0/24")
            .replace('public_host = "10.183.2.10"', 'public_host = "172.25.2.20"')
            .replace("10.183.200.0/23", "172.26.200.0/24")
            .replace("10.183.202.0/24", "172.26.201.0/24")
            .replace("10.183.101.0/24", "172.27.101.0/24")
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(custom)
            config = render.load_config(path)
            files = render.render(config)
        self.assertIn("address 192.168.10.1/30", files["router/interfaces"])
        self.assertIn("address 172.25.2.20/24", files["forcad/interfaces"])
        self.assertIn("address 172.27.101.1/24", files["router/interfaces"])
        self.assertIn("172.26.200.0/24", files["router/interfaces"])
        self.assertIn("172.27.101.2", files["forcad/config.yml"])
        for guide in ("players_data/API.md", "players_data/API.ru.md"):
            self.assertIn("export FORCAD_URL='http://203.0.113.10'", files[guide])
        self.assertIn("172.25.2.1:9109", files["forcad/routers.yml"])
        self.assertIn("define attack_net = 172.26.200.0/24", files["vpn/firewall.nft"])
        self.assertIn("define router_ip = 192.168.10.1", files["vpn/firewall.nft"])
        self.assertIn("172.25.2.1:9911", files["forcad/game-sensors.yml"])
        self.assertIn("172.25.2.1:9109", files["router/network-metrics.service"])
        for name in ("forcad/.env", "forcad/host/environment.env"):
            self.assertIn('FORCAD_ADMIN_CIDR="172.26.201.0/24"\n', files[name])
        host = json.loads(files["forcad/host.json"])
        self.assertEqual(
            host["checks"]["forcad_url"],
            "http://172.25.2.20/api/v1/client/status/",
        )
        self.assertNotIn("10.183.", "\n".join(files["router/interfaces"].splitlines()))
        inventory = json.loads(files["router/network.json"])
        self.assertEqual(
            inventory["teams"][0],
            {
                "team_ip": "172.27.101.2",
                "networks": ["172.27.101.2/32", "172.26.200.0/29"],
            },
        )
        self.assertNotIn("10.183.", files["router/network.json"])

    def test_router_phases_limit_participants_to_own_box_then_npc(self):
        entries = [
            {"name": f"team-{number}", "logo": None, "highlighted": False}
            for number in range(1, 3)
        ]
        entries.append(
            {"name": "npc", "logo": None, "highlighted": False, "kind": "npc"}
        )
        self.config["teams"]["entries"] = entries
        self.config["game_tcp_ports"] = [8081, 8082]
        files = render.render(self.config)
        first, second, npc = render.teams(self.config)
        prefix = "add rule inet forcad_router phase_rules "

        def own(team, box, ports):
            return (
                f"{prefix}ct original ip saddr {team['vpn_cidr']} "
                f"ct original ip daddr {box} meta l4proto tcp "
                f"ct original proto-dst {ports} jump allowed_flow"
            )

        def echo(team, box):
            return (
                f"{prefix}ct original ip saddr {team['vpn_cidr']} "
                f"ct original ip daddr {box} meta l4proto icmp "
                "icmp type { echo-request, echo-reply } jump allowed_flow"
            )

        closing = (
            f"{prefix}ct original ip saddr $attack_net "
            "ct original ip daddr $vulnboxes counter drop"
        )
        pre_game = files["router/pre-game.nft"]
        for team in (first, second):
            self.assertIn(own(team, team["vulnbox"], "{ 8081, 8082 }"), pre_game)
            self.assertIn(echo(team, team["vulnbox"]), pre_game)
            self.assertNotIn(own(team, team["vulnbox"], "{ 22 }"), pre_game)
            self.assertNotIn(echo(team, npc["vulnbox"]), pre_game)
        self.assertNotIn(echo(first, second["vulnbox"]), pre_game)
        self.assertTrue(pre_game.rstrip().endswith(closing))

        npc_attack = files["router/npc-attack.nft"]
        for team in (first, second):
            self.assertIn(own(team, team["vulnbox"], "{ 22 }"), npc_attack)
            self.assertIn(own(team, team["vulnbox"], "{ 8081, 8082 }"), npc_attack)
            self.assertIn(echo(team, team["vulnbox"]), npc_attack)
            self.assertIn(own(team, npc["vulnbox"], "{ 8081, 8082 }"), npc_attack)
            self.assertIn(echo(team, npc["vulnbox"]), npc_attack)
            self.assertNotIn(own(team, npc["vulnbox"], "{ 22 }"), npc_attack)
        self.assertNotIn(own(first, second["vulnbox"], "{ 8081, 8082 }"), npc_attack)
        self.assertNotIn(echo(first, second["vulnbox"]), npc_attack)
        self.assertTrue(npc_attack.rstrip().endswith(closing))

        self.assertEqual(
            files["router/game.nft"],
            '#!/usr/sbin/nft -f\ninclude "/etc/forcad/router/common.nft"\n',
        )
        self.assertEqual(
            files["router/active.nft"], 'include "/etc/forcad/router/pre-game.nft"\n'
        )

    def board_tls_settings(self, block):
        text = (ROOT / "settings.example.toml").read_text()
        start = text.index("[board_tls]")
        end = text.index("\n# Values written to the generated ForcAD config.yml.")
        return text[:start] + "[board_tls]\n" + block + text[end:]

    def load_board_tls(self, block):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(self.board_tls_settings(block))
            return render.load_config(path)

    @staticmethod
    def openssl(*args, data):
        return subprocess.run(
            ["openssl", *args], input=data, capture_output=True, check=True
        ).stdout.decode()

    def test_board_tls_is_off_by_default(self):
        files = render.render(self.config)
        self.assertEqual(self.config["board_tls"]["enabled"], False)
        for name in ("forcad/.env", "forcad/host/environment.env"):
            self.assertNotIn("FORCAD_TLS", files[name])
            self.assertNotIn("FORCAD_NGINX_TLS", files[name])
        self.assertNotIn("dnat to $forcad_ip", files["router/common.nft"])

    def test_self_signed_board_tls_covers_router_and_board_addresses(self):
        config = self.load_board_tls(
            'enabled = true\nmode = "self-signed"\ndomain = "board.example.org"\n'
            'public_ports = [80, 443]\ncert_file = ""\nkey_file = ""\n'
        )
        files = render.render(config)
        values = dict(
            line.split("=", 1) for line in files["forcad/.env"].splitlines()
        )
        cert = base64.b64decode(values["FORCAD_TLS_CERT_B64"].strip('"'))
        key = base64.b64decode(values["FORCAD_TLS_KEY_B64"].strip('"'))
        text = self.openssl("x509", "-noout", "-text", data=cert)
        wan_ip = ipaddress.IPv4Interface(config["router"]["wan_address"]).ip
        for name in (f"IP Address:{wan_ip}", "IP Address:10.183.2.10", "DNS:board.example.org"):
            self.assertIn(name, text)
        self.assertEqual(
            self.openssl("x509", "-noout", "-pubkey", data=cert),
            self.openssl("pkey", "-pubout", data=key),
        )
        self.assertEqual(values["FORCAD_NGINX_TLS_BIND"], '"10.183.2.10"')
        self.assertEqual(values["FORCAD_NGINX_TLS_PORT"], '"443"')
        rules = files["router/common.nft"]
        self.assertIn(
            "iifname $wan_if ip daddr $wan_ip tcp dport { 80, 443 } dnat to $forcad_ip",
            rules,
        )
        self.assertIn(
            "iifname $wan_if oifname $forcad_if ip daddr $forcad_ip ct status dnat "
            "meta l4proto tcp tcp dport { 80, 443 } counter accept",
            rules,
        )
        self.assertIn(
            "iifname $forcad_if oifname $wan_if ip saddr $forcad_ip ct status dnat "
            "ct direction reply meta l4proto tcp ct original proto-dst { 80, 443 } "
            "ct state established,related counter accept",
            rules,
        )

    def test_board_tls_without_public_ports_stays_internal(self):
        config = self.load_board_tls(
            'enabled = true\nmode = "self-signed"\ndomain = ""\npublic_ports = []\n'
            'cert_file = ""\nkey_file = ""\n'
        )
        files = render.render(config)
        self.assertIn("FORCAD_TLS_CERT_B64", files["forcad/.env"])
        self.assertNotIn("dnat to $forcad_ip", files["router/common.nft"])

    def test_board_tls_files_mode_uses_the_supplied_pair(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            for name in ("a", "b"):
                subprocess.run(
                    [
                        "openssl", "req", "-x509", "-newkey", "ec",
                        "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
                        "-days", "2", "-subj", "/CN=files.example",
                        "-keyout", str(base / f"{name}.key"),
                        "-out", str(base / f"{name}.crt"),
                    ],
                    check=True,
                    capture_output=True,
                )
            block = (
                'enabled = true\nmode = "files"\ndomain = ""\npublic_ports = [443]\n'
                'cert_file = "a.crt"\nkey_file = "a.key"\n'
            )
            original = render.safe_asset

            def resolve(value, directory_name, location):
                if directory_name == "public/tls":
                    return base / value
                return original(value, directory_name, location)

            with mock.patch.object(render, "safe_asset", resolve):
                config = self.load_board_tls(block)
                files = render.render(config)
                values = dict(
                    line.split("=", 1) for line in files["forcad/.env"].splitlines()
                )
                self.assertEqual(
                    base64.b64decode(values["FORCAD_TLS_CERT_B64"].strip('"')),
                    (base / "a.crt").read_bytes(),
                )
                config["board_tls"]["key_file"] = "b.key"
                with self.assertRaisesRegex(ValueError, "key does not match"):
                    render.render(config)

    def test_board_tls_rejects_invalid_settings(self):
        valid = {
            "enabled": "true",
            "mode": '"self-signed"',
            "domain": '""',
            "public_ports": "[443]",
            "cert_file": '""',
            "key_file": '""',
        }
        cases = {
            "mode": ('"acme"', "board_tls.mode"),
            "domain": ('"bad_domain"', "board_tls.domain"),
            "public_ports": ("[8080]", "board_tls.public_ports"),
            "cert_file": ('"x.crt"', "cert_file"),
            "enabled": ('"yes"', "board_tls.enabled"),
        }
        for field, (value, message) in cases.items():
            with self.subTest(field=field):
                block = "".join(
                    f"{key} = {value if key == field else text}\n"
                    for key, text in valid.items()
                )
                with self.assertRaisesRegex(ValueError, message):
                    self.load_board_tls(block)
        with self.assertRaisesRegex(ValueError, "board_tls.cert_file"):
            self.load_board_tls(
                'enabled = true\nmode = "files"\ndomain = ""\npublic_ports = []\n'
                'cert_file = ""\nkey_file = ""\n'
            )

    def test_first_step_uses_only_configured_installation_peers(self):
        self.config["router"].update(
            wan_interface="wan0", vpn_interface="vpn0", forcad_interface="board0"
        )
        self.config["network"].update(
            router_vpn="192.168.10.0/30", forcad="172.25.2.0/24"
        )
        self.config["env"]["public_host"] = "172.25.2.20"

        files = render.render(self.config)
        rules = files["router/first_step_installation.nft"]
        self.assertIn('define wan_if = "wan0"', rules)
        self.assertIn('define vpn_if = "vpn0"', rules)
        self.assertIn('define forcad_if = "board0"', rules)
        self.assertIn("define vpn_ip = 192.168.10.2", rules)
        self.assertIn("define forcad_ip = 172.25.2.20", rules)
        self.assertIn("policy drop", rules)
        self.assertIn("tcp dport { 53, 80, 443 }", rules)
        self.assertIn("udp dport 53", rules)
        self.assertIn("ip saddr { $vpn_ip, $forcad_ip } counter masquerade", rules)
        self.assertNotIn("10.183.", rules)
        self.assertNotIn("include ", rules)
        self.assertNotIn("first_step_installation.nft", files["router/active.nft"])

    def test_network_inventory_contains_only_team_addresses_and_traffic_networks(self):
        for count in (1, 5, 32):
            with self.subTest(teams=count):
                self.config["teams"]["entries"] = [
                    {"name": f"team-{number}", "logo": "", "highlighted": False}
                    for number in range(count)
                ]
                files = render.render(self.config)
                expected = {
                    "teams": [
                        {
                            "team_ip": f"10.183.{101 + number}.2",
                            "networks": [
                                f"10.183.{101 + number}.2/32",
                                f"10.183.200.{number * 8}/29",
                            ],
                        }
                        for number in range(count)
                    ]
                }
                self.assertEqual(json.loads(files["router/network.json"]), expected)


    def test_output_is_private_and_never_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "bundle"
            render.write_bundle(target, {"nested/deeper/file": "original\n"})
            for path in [target, *target.rglob("*")]:
                self.assertEqual(
                    stat.S_IMODE(path.stat().st_mode), 0o700 if path.is_dir() else 0o600
                )
            with self.assertRaises(FileExistsError):
                render.write_bundle(target, {"nested/deeper/file": "replacement\n"})
            self.assertEqual((target / "nested/deeper/file").read_text(), "original\n")
            link = Path(directory) / "link"
            link.symlink_to(target, target_is_directory=True)
            with self.assertRaises(FileExistsError):
                render.write_bundle(link, {})

    def test_write_bundle_rejects_unsafe_paths_before_writing(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "bundle"

            with self.assertRaisesRegex(ValueError, "Unsafe bundle path"):
                render.write_bundle(
                    output,
                    {
                        "safe/file": "ok\n",
                        "../escaped/private.conf": "PrivateKey = test\n",
                    },
                )

            self.assertFalse(output.exists())
            self.assertFalse((root / "escaped/private.conf").exists())

    def test_team_names_keep_spaces_apostrophes_and_unicode(self):
        example = (ROOT / "settings.example.toml").read_text()
        expected = "東京 team's"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(
                example.replace('name = "danosito\'s ai farm"', f'name = "{expected}"')
            )

            config = render.load_config(path)

        self.assertEqual(render.teams(config)[0]["name"], expected)

    def test_wireguard_peer_comment_rejects_newline_injection(self):
        with self.assertRaisesRegex(ValueError, "control characters"):
            generate.server(
                "private",
                "10.0.0.1/24",
                51820,
                [("team\n[Peer]", "10.0.0.2", "public", "psk")],
            )

    def test_archives_are_role_prefixed_private_and_extractable(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "runtime"
            output.mkdir(mode=0o700)
            files_by_role = {
                "vpn": {
                    "host.py": "vpn host\n",
                    "firewall.nft": "vpn firewall\n",
                    "server/wg-admin.conf": "PrivateKey = test\n",
                },
                "router": {
                    "host.py": "router host\n",
                    "network.json": "{}\n",
                    "rules/firewall.nft": "router firewall\n",
                },
                "forcad": {
                    "host.py": "forcad host\n",
                    "config.yml": "teams: []\n",
                    "checkers/check.py": "print('ok')\n",
                },
            }
            expected = {
                role: {f"{role}/{name}": content for name, content in files.items()}
                for role, files in files_by_role.items()
            }
            expected["vpn"]["vpn/server/wg-admin.conf"] = "PrivateKey = test\n"
            for role, files in files_by_role.items():
                render.write_bundle(output / role, files)
            wireguard_server = output / "wireguard/server"
            wireguard_server.mkdir(mode=0o700, parents=True)
            (wireguard_server / "wg-admin.conf").write_text("PrivateKey = test\n")

            render.create_archives(output, wireguard_server=wireguard_server)

            extract_to = Path(directory) / "extracted"
            extract_to.mkdir()
            for role in ("vpn", "router", "forcad"):
                archive = output / f"{role}.tar.gz"
                self.assertEqual(stat.S_IMODE(archive.stat().st_mode), 0o600)
                with tarfile.open(archive, "r:gz") as bundle:
                    names = bundle.getnames()
                    self.assertCountEqual(names, expected[role])
                    self.assertTrue(all(name.startswith(f"{role}/") for name in names))
                    extract_archive(bundle, extract_to)
            for archive_files in expected.values():
                for name, content in archive_files.items():
                    extracted = extract_to / name
                    self.assertTrue(extracted.is_file())
                    self.assertEqual(extracted.read_text(), content)

    def test_installed_public_assets_are_readable_and_config_stays_private(self):
        files = render.fresh_forcad_files(self.config)
        script = files["forcad/install.sh"]
        copy_assets = script[
            script.index('install -m 0600 "$bundle_dir/config.yml"') : script.index(
                'if [[ -d "$bundle_dir/checkers" ]]'
            )
        ]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "runtime"
            render.write_bundle(output, files)
            render.create_archives(output, roles=("forcad",))
            extracted = root / "extracted"
            with tarfile.open(output / "forcad.tar.gz") as archive:
                extract_archive(archive, extracted)
            target = root / "installed"
            for name in ("config", "deployment/docker", "public/teams"):
                (target / name).mkdir(parents=True, exist_ok=True)
            subprocess.run(
                [
                    "bash",
                    "-c",
                    'set -euo pipefail\numask 077\nbundle_dir="$1"\ntarget="$2"\n'
                    + copy_assets,
                    "install-assets",
                    str(extracted / "forcad"),
                    str(target),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            public = target / "public"
            for path in (public, *public.rglob("*")):
                self.assertEqual(
                    stat.S_IMODE(path.stat().st_mode),
                    0o755 if path.is_dir() else 0o644,
                    str(path.relative_to(target)),
                )
                if path.is_file():
                    self.assertEqual(
                        path.read_bytes(),
                        files[f"forcad/{path.relative_to(target).as_posix()}"],
                    )
            for name in ("config/config.yml", "deployment/docker/.env"):
                self.assertEqual(stat.S_IMODE((target / name).stat().st_mode), 0o600)

    def test_archive_collision_preserves_existing_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "runtime"
            output.mkdir(mode=0o700)
            render.write_bundle(
                output / "vpn", {"server/wg-admin.conf": "PrivateKey = bundled\n"}
            )
            wireguard_server = output / "wireguard/server"
            wireguard_server.mkdir(mode=0o700, parents=True)
            (wireguard_server / "wg-admin.conf").write_text("PrivateKey = external\n")
            archive = output / "vpn.tar.gz"
            archive.write_bytes(b"existing archive\n")

            with self.assertRaisesRegex(ValueError, "differs from bundle"):
                render.create_archives(
                    output, roles=("vpn",), wireguard_server=wireguard_server
                )

            self.assertEqual(archive.read_bytes(), b"existing archive\n")
            self.assertEqual(list(output.glob(".vpn.*.tmp")), [])

    def test_archive_collision_cleans_standalone_wireguard_output(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory) / "runtime"
            runtime.mkdir(mode=0o700)
            render.write_bundle(
                runtime / "vpn", {"server/wg-attack.conf": "old server config\n"}
            )
            archive = runtime / "vpn.tar.gz"
            archive.write_bytes(b"existing archive\n")
            output = runtime / "wireguard"
            counter = 0

            def fake_wg(command, value=None):
                nonlocal counter
                counter += 1
                return base64.b64encode(counter.to_bytes(32, "big")).decode()

            with (
                mock.patch.object(generate, "wg", side_effect=fake_wg),
                self.assertRaisesRegex(ValueError, "differs from bundle"),
            ):
                generate.generate(self.config, output)

            self.assertFalse(output.exists())
            self.assertEqual(archive.read_bytes(), b"existing archive\n")

    def test_extending_admins_preserves_existing_wireguard_peers(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "runtime"
            original_settings = (ROOT / "settings.example.toml").read_text()
            original = Path(directory) / "old.toml"
            updated = Path(directory) / "new.toml"
            original.write_text(original_settings)
            updated.write_text(original_settings.replace("admins = 1", "admins = 10"))
            old_config = render.load_config(original)
            files = render.render(old_config)
            files["settings.toml"] = original_settings
            render.write_bundle(output, files)
            render.generate_wireguard(old_config, output)
            attack = (output / "vpn/server/wg-attack.conf").read_bytes()
            existing_admin = (output / "wireguard/admins/admin-01.conf").read_bytes()
            existing_server = (output / "vpn/server/wg-admin.conf").read_bytes()

            render.extend_admins(render.load_config(updated), updated, output)

            self.assertEqual((output / "vpn/server/wg-attack.conf").read_bytes(), attack)
            self.assertEqual(
                (output / "wireguard/admins/admin-01.conf").read_bytes(),
                existing_admin,
            )
            self.assertTrue(
                (output / "vpn/server/wg-admin.conf")
                .read_bytes()
                .startswith(existing_server)
            )
            self.assertEqual(
                (output / "vpn/server/wg-admin.conf").read_bytes(),
                (output / "wireguard/server/wg-admin.conf").read_bytes(),
            )
            self.assertEqual(
                len(list((output / "wireguard/admins").glob("*.conf"))), 10
            )
            self.assertEqual(
                (output / "vpn/host.json").read_text(),
                render.render(render.load_config(updated))["vpn/host.json"],
            )
            with self.assertRaisesRegex(ValueError, "increase"):
                render.extend_admins(render.load_config(updated), updated, output)

    def test_extend_admins_rolls_back_when_archive_creation_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            output = base / "runtime"
            original = base / "old.toml"
            updated = base / "new.toml"
            original_settings = (ROOT / "settings.example.toml").read_text()
            original.write_text(original_settings)
            updated_settings = original_settings.replace("admins = 1", "admins = 2")
            updated.write_text(updated_settings)
            old_config = render.load_config(original)
            render.write_bundle(
                output,
                {**render.render(old_config), "settings.toml": original_settings},
            )
            render.generate_wireguard(old_config, output)
            files = {
                path: path.read_bytes()
                for path in (
                    output / "wireguard/server/wg-admin.conf",
                    output / "vpn/server/wg-admin.conf",
                    output / "vpn/host.json",
                    output / "settings.toml",
                    output / "vpn.tar.gz",
                )
                if path.exists()
            }
            with mock.patch.object(
                render, "create_archives", side_effect=OSError("archive failed")
            ):
                with self.assertRaisesRegex(OSError, "archive failed"):
                    render.extend_admins(render.load_config(updated), updated, output)

            self.assertFalse((output / "wireguard/admins/admin-02.conf").exists())
            for path, content in files.items():
                self.assertEqual(path.read_bytes(), content)

    def test_render_cli_writes_three_archives(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "runtime"
            existing = Path(directory) / "existing"
            existing.mkdir()
            marker = existing / "keep"
            marker.write_text("preserve\n")
            refused = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "render.py"),
                    "--config",
                    str(ROOT / "settings.example.toml"),
                    "--output",
                    str(existing),
                ],
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(refused.returncode, 0)
            self.assertEqual(marker.read_text(), "preserve\n")

            fake_bin = Path(directory) / "bin"
            fake_bin.mkdir()
            host_arch = "amd64"
            router_arch = "arm64"
            fake_go = fake_bin / "go"
            fake_go.write_text(
                f"#!{sys.executable}\n"
                "import json\n"
                "from pathlib import Path\n"
                "import sys\n"
                f"host_arch = {host_arch!r}\n"
                "args = sys.argv[1:]\n"
                "if args[:1] == ['env']:\n"
                "    print(json.dumps({'GOHOSTOS': 'linux', 'GOHOSTARCH': host_arch}))\n"
                "elif args[:1] == ['build']:\n"
                "    output = Path(args[args.index('-o') + 1])\n"
                "    output.write_bytes(bytes.fromhex('7f454c46') + b' fixture\\n')\n"
                "elif args[:1] == ['run']:\n"
                "    print('create table inet forcad_monitoring')\n"
                "else:\n"
                "    raise SystemExit(f'Unexpected fake Go command: {args!r}')\n"
            )
            fake_go.chmod(0o700)
            fake_wg = fake_bin / "wg"
            fake_wg.write_text(
                f"#!{sys.executable}\n"
                "import base64\n"
                "import sys\n"
                "from pathlib import Path\n"
                "counter = Path(__file__).with_suffix('.count')\n"
                "try:\n"
                "    number = int(counter.read_text()) + 1\n"
                "except FileNotFoundError:\n"
                "    number = 1\n"
                "counter.write_text(str(number))\n"
                "if sys.argv[1] not in {'genkey', 'genpsk', 'pubkey'}:\n"
                "    raise SystemExit(2)\n"
                "print(base64.b64encode(number.to_bytes(32, 'big')).decode())\n"
            )
            fake_wg.chmod(0o700)
            environment = dict(os.environ, PATH=f"{fake_bin}:{os.environ['PATH']}")

            subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "render.py"),
                    "--config",
                    str(ROOT / "settings.example.toml"),
                    "--output",
                    str(output),
                    "--router-arch",
                    router_arch,
                ],
                env=environment,
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertEqual(
                {path.name for path in output.glob("*.tar.gz")},
                {"vpn.tar.gz", "router.tar.gz", "forcad.tar.gz"},
            )
            with tarfile.open(output / "router.tar.gz", "r:gz") as bundle_archive:
                name = "router/first_step_installation.nft"
                self.assertEqual(
                    bundle_archive.extractfile(name).read(), (output / name).read_bytes()
                )

            wireguard = output / "wireguard"
            server_files = ("wg-attack.conf", "wg-admin.conf")
            server_contents = {}
            for name in server_files:
                generated = (wireguard / "server" / name).read_bytes()
                bundled = (output / "vpn/server" / name).read_bytes()
                self.assertIn(b"PrivateKey = ", generated)
                self.assertEqual(bundled, generated)
                self.assertEqual(
                    stat.S_IMODE((output / "vpn/server" / name).stat().st_mode),
                    0o600,
                )
                server_contents[name] = generated

            participants = list((wireguard / "participants").rglob("*.conf"))
            admins = list((wireguard / "admins").glob("*.conf"))
            config = render.load_config(ROOT / "settings.example.toml")
            self.assertEqual(
                len(participants),
                sum(entry["kind"] == "player" for entry in config["teams"]["entries"])
                * config["teams"]["members_per_team"],
            )
            self.assertEqual(len(admins), config["admins"])
            with tarfile.open(output / "vpn.tar.gz", "r:gz") as bundle_archive:
                names = bundle_archive.getnames()
                for name, content in server_contents.items():
                    archived = f"vpn/server/{name}"
                    self.assertEqual(names.count(archived), 1)
                    self.assertEqual(
                        bundle_archive.extractfile(archived).read(), content
                    )
                self.assertFalse(
                    any(
                        name.startswith(("vpn/participants/", "vpn/admins/"))
                        for name in names
                    )
                )

            before_repeat = {
                name: (output / "vpn/server" / name).read_bytes()
                for name in server_files
            }
            repeated = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "render.py"),
                    "--config",
                    str(ROOT / "settings.example.toml"),
                    "--output",
                    str(output),
                    "--router-arch",
                    router_arch,
                ],
                env=environment,
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(repeated.returncode, 0)
            self.assertEqual(
                before_repeat,
                {
                    name: (output / "vpn/server" / name).read_bytes()
                    for name in server_files
                },
            )

            extracted = Path(directory) / "extracted"
            extracted.mkdir()
            with tarfile.open(output / "vpn.tar.gz", "r:gz") as bundle_archive:
                extract_archive(bundle_archive, extracted)
            host_root = Path(directory) / "host"
            host_root.mkdir()
            wireguard_dir = host_root / "etc/wireguard"
            wireguard_dir.mkdir(mode=0o700, parents=True)
            unrelated = wireguard_dir / "wg-unrelated.conf"
            unrelated.write_text("unrelated config\n")
            unrelated.chmod(0o600)
            vpn = source_bundle("vpn", extracted / "vpn", host_root)
            self.assertTrue(vpn.files_only)

            with (
                mock.patch.object(
                    common, "run", side_effect=AssertionError("runtime command")
                ),
                mock.patch(
                    "vpn.host.run", side_effect=AssertionError("runtime command")
                ),
                mock.patch(
                    "hostlib.base.run", side_effect=AssertionError("runtime command")
                ),
            ):
                vpn.plan()
                vpn.install()
                installed = {
                    name: (wireguard_dir / name).read_bytes() for name in server_files
                }
                self.assertEqual(installed, server_contents)
                for name in server_files:
                    self.assertEqual(
                        stat.S_IMODE((wireguard_dir / name).stat().st_mode), 0o600
                    )

                vpn.plan()
                vpn.install()
                self.assertEqual(
                    {
                        name: (wireguard_dir / name).read_bytes()
                        for name in server_files
                    },
                    installed,
                )
                vpn.uninstall()

            for name in server_files:
                self.assertFalse((wireguard_dir / name).exists())
            self.assertEqual(unrelated.read_text(), "unrelated config\n")
            self.assertEqual(stat.S_IMODE(unrelated.stat().st_mode), 0o600)
            with tarfile.open(output / "router.tar.gz", "r:gz") as bundle:
                inventory = bundle.getmember("router/network.json")
                self.assertEqual(inventory.mode, 0o600)
                self.assertEqual(
                    bundle.extractfile(inventory).read(),
                    (output / "router/network.json").read_bytes(),
                )
                self.assertEqual(bundle.getmember("router/forcad").mode, 0o700)
                self.assertEqual(
                    bundle.extractfile("router/forcad").read(4), b"\x7fELF"
                )
                self.assertEqual(bundle.getmember("router/network.nft").mode, 0o600)
                self.assertTrue(
                    bundle.extractfile("router/network.nft")
                    .read()
                    .startswith(b"create table inet forcad_monitoring\n")
                )

    def test_failed_metrics_build_removes_partial_output(self):
        for error in (
            ValueError("Install Go"),
            subprocess.CalledProcessError(1, ["go", "build"], stderr="build failed"),
            subprocess.CalledProcessError(
                1, ["forcad", "network-rules"], stderr="invalid inventory"
            ),
        ):
            with (
                self.subTest(error=str(error)),
                tempfile.TemporaryDirectory() as directory,
            ):
                output = Path(directory) / "runtime"
                with (
                    mock.patch.object(
                        sys,
                        "argv",
                        [
                            "render.py",
                            "--config",
                            str(ROOT / "settings.example.toml"),
                            "--output",
                            str(output),
                        ],
                    ),
                    mock.patch.object(
                        render, "build_router_metrics", side_effect=error
                    ),
                    mock.patch.object(render, "create_archives") as archives,
                    mock.patch("sys.stderr"),
                    self.assertRaises(SystemExit) as failure,
                ):
                    render.main()
                self.assertEqual(failure.exception.code, 1)
                self.assertFalse(output.exists())
                archives.assert_not_called()

    def test_failed_wireguard_generation_cleans_output_and_hides_subprocess_stderr(
        self,
    ):
        leaked_key = "PrivateKey = must-not-be-logged"
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "runtime"
            with (
                mock.patch.object(
                    sys,
                    "argv",
                    [
                        "render.py",
                        "--config",
                        str(ROOT / "settings.example.toml"),
                        "--output",
                        str(output),
                    ],
                ),
                mock.patch.object(render, "build_router_metrics"),
                mock.patch.object(render, "create_archives") as archives,
                mock.patch(
                    "vpn.generate.subprocess.run",
                    side_effect=subprocess.CalledProcessError(
                        1, ["wg", "genkey"], stderr=leaked_key
                    ),
                ),
                mock.patch("sys.stderr", new_callable=io.StringIO) as stderr,
                self.assertRaises(SystemExit) as failure,
            ):
                render.main()

            self.assertEqual(failure.exception.code, 1)
            self.assertFalse(output.exists())
            archives.assert_not_called()
            self.assertIn("WireGuard genkey failed", stderr.getvalue())
            self.assertNotIn(leaked_key, stderr.getvalue())

    def test_cross_compile_generates_rules_with_native_go(self):
        with tempfile.TemporaryDirectory() as directory:
            router = Path(directory) / "router"
            router.mkdir()
            (router / "network.json").write_text('{"teams": []}')
            calls = []

            def run(command, **kwargs):
                calls.append((command, dict(kwargs.get("env", {}))))
                if command[1] == "env":
                    return subprocess.CompletedProcess(
                        command, 0, '{"GOHOSTOS": "darwin", "GOHOSTARCH": "amd64"}'
                    )
                if command[1] == "build":
                    (router / "forcad").write_bytes(b"linux-arm64")
                    return subprocess.CompletedProcess(command, 0, "")
                self.assertEqual(command[1], "run")
                return subprocess.CompletedProcess(
                    command, 0, "create table inet forcad_monitoring\n"
                )

            with (
                mock.patch.object(render.shutil, "which", return_value="/usr/bin/go"),
                mock.patch.object(render.subprocess, "run", side_effect=run),
            ):
                render.build_router_metrics(directory, "arm64")
            self.assertEqual(calls[1][1]["GOOS"], "linux")
            self.assertEqual(calls[1][1]["GOARCH"], "arm64")
            self.assertEqual(calls[1][1]["CGO_ENABLED"], "0")
            self.assertEqual(calls[2][1]["GOOS"], "darwin")
            self.assertEqual(calls[2][1]["GOARCH"], "amd64")
            self.assertEqual((router / "forcad").read_bytes(), b"linux-arm64")
            self.assertEqual(
                (router / "network.nft").read_text(),
                "create table inet forcad_monitoring\n",
            )

    def test_render_has_no_secrets_and_supports_udp_only_game(self):
        self.config["env"]["monitoring"] = True
        self.config["game_tcp_ports"] = []
        self.config["game_udp_ports"] = [31337]
        files = render.render(self.config)
        content = "\n".join(value for value in files.values() if isinstance(value, str))
        self.assertNotIn("@@", content)
        self.assertNotIn("PrivateKey = ", content)
        self.assertNotIn("PresharedKey = ", content)
        self.assertNotIn("flush ruleset", content)
        self.assertIn("meta l4proto udp ct original proto-dst { 31337 }", content)
        self.assertIn("10.183.200.0/29", files["forcad/config.yml"])
        self.assertIn("10.183.101.2/32", files["forcad/config.yml"])
        self.assertIn(
            'logo_path: "/team-logos/danosito.jpg"', files["forcad/config.yml"]
        )
        task = yaml.safe_load(files["forcad/config.yml"])["tasks"][0]
        self.assertIn("forcad/checkers/" + task["checker"], files)
        self.assertIn("forcad/checkers/protocol.py", files)
        self.assertIn("forcad/checkers/client.py", files)
        self.assertIn("forcad/worker/requirements.txt", files)
        self.assertFalse(any("example_game_service/service" in key for key in files))
        self.assertIn("forcad/public/teams/danosito.jpg", files)
        self.assertIn("Fresh installation", files["forcad/install.sh"])
        self.assertLess(
            files["forcad/install.sh"].index("apt-get update"),
            files["forcad/install.sh"].index("git init"),
        )
        self.assertIn("docker volume ls -q", files["forcad/install.sh"])
        self.assertIn(
            "./control.sh monitoring down --remove-orphans",
            files["forcad/install.sh"],
        )
        self.assertIn(
            "./control.sh down --remove-orphans", files["forcad/install.sh"]
        )
        self.assertIn("docker volume rm", files["forcad/install.sh"])
        self.assertIn(".forcad-managed-packages", files["forcad/install.sh"])
        self.assertNotIn("down -v --remove-orphans", files["forcad/install.sh"])
        self.assertNotIn("down -v --remove-orphans", files["forcad/uninstall.sh"])
        self.assertIn("down --remove-orphans", files["forcad/uninstall.sh"])
        self.assertIn('rm -rf -- "$target"', files["forcad/uninstall.sh"])
        self.assertIn("apt-get purge -y", files["forcad/uninstall.sh"])
        self.assertIn("--discard-backups", files["forcad/uninstall.sh"])
        self.assertNotIn("update.sh", files)
        self.assertIn(
            "down ip route del 10.183.200.0/23 via 10.183.1.2 dev ens19 || true",
            files["router/interfaces"],
        )
        self.assertIn(
            "down ip route del 10.183.202.0/24 via 10.183.1.2 dev ens19 || true",
            files["router/interfaces"],
        )
        bundle = render.host_bundle(self.config)
        self.assertIn("vpn/vpnlib/lifecycle.py", bundle)

    def test_team_without_logo_is_rendered_without_logo_path(self):
        self.config["teams"]["entries"][0]["logo"] = ""
        rendered = render.forcad_config(self.config)
        team_section = rendered.split("teams:\n", 1)[1]
        first_team = team_section.split("  - name:", 2)[1]
        self.assertNotIn("logo_path:", first_team)

    def test_forcad_uninstaller_requires_confirmation_and_removes_only_owned_packages(
        self,
    ):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "forcad"
            target.mkdir()
            package_file = target / ".forcad-managed-packages"
            package_file.write_text("forcad-example\n")
            package_hash = hashlib.sha256(package_file.read_bytes()).hexdigest()
            marker = target / ".forcad-fresh-install"
            marker.write_text(
                "https://github.com/TakuyaYagam1/ForcAD.git main\n"
                f"packages_sha256={package_hash}\n"
            )
            (target / ".forcad-host-backup").write_text("20261016-130000-example\n")
            (target / ".forcad-docker-state").write_text("active\nenabled\n")
            control = target / "control.sh"
            control.write_text(
                '#!/usr/bin/env bash\nprintf "control %s\\n" "$*" >> "$CALL_LOG"\n'
            )
            control.chmod(0o755)

            bundle = root / "bundle"
            host = bundle / "host"
            host.mkdir(parents=True)
            host_uninstall = host / "uninstall.sh"
            host_uninstall.write_text("#!/usr/bin/env bash\nexit 0\n")
            host_uninstall.chmod(0o755)

            config = dict(self.config)
            config["forcad"] = dict(self.config["forcad"], install_path=str(target))
            uninstaller = render.fresh_forcad_bundle(config)["forcad/uninstall.sh"]
            uninstaller = uninstaller.replace(
                'if [[ "$EUID" -ne 0 ]]; then exec sudo -- bash "$0" "$@"; fi\n',
                "",
            )
            script = bundle / "uninstall.sh"
            script.write_text(uninstaller)

            fake_bin = root / "bin"
            fake_bin.mkdir()
            call_log = root / "calls.log"
            for command in ("apt-get", "systemctl", "rmdir", "docker"):
                executable = fake_bin / command
                executable.write_text(
                    "#!/usr/bin/env bash\n"
                    f'printf "{command} %s\\n" "$*" >> "$CALL_LOG"\n'
                )
                executable.chmod(0o755)
            environment = dict(os.environ, PATH=f"{fake_bin}:{os.environ['PATH']}")
            environment["CALL_LOG"] = str(call_log)

            refused = subprocess.run(
                ["bash", str(script)],
                env=environment,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(refused.returncode, 2)
            self.assertTrue(target.is_dir())
            self.assertFalse(call_log.exists())

            completed = subprocess.run(
                ["bash", str(script), "--confirm"],
                input="y\n",
                env=environment,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(completed.returncode, 0, completed.stderr)
            self.assertFalse(target.exists())
            calls = call_log.read_text()
            self.assertIn("apt-get purge -y -- forcad-example", calls)
            self.assertIn("systemctl enable docker.service", calls)
            self.assertIn("systemctl start docker.service", calls)
            self.assertNotIn("autoremove", calls)

    @unittest.skipUnless(shutil.which("wg"), "wireguard-tools is required")
    def test_new_wireguard_bundle_has_distinct_keys_and_exact_peer_addresses(self):
        self.config["teams"]["entries"] = self.config["teams"]["entries"][:2]
        self.config["teams"]["members_per_team"] = 2
        self.config["admins"] = 2
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "wireguard"
            generate.generate(self.config, output)
            configs = list(output.rglob("*.conf"))
            self.assertEqual(len(configs), 8)
            private_keys = []
            for path in configs:
                content = path.read_text()
                private = next(
                    line.removeprefix("PrivateKey = ")
                    for line in content.splitlines()
                    if line.startswith("PrivateKey = ")
                )
                private_keys.append(private)
                public = generate.wg("pubkey", private + "\n")
                self.assertEqual(len(public), 44)
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
                if path.parent.name != "server":
                    self.assertIn("AllowedIPs = 10.183.1.0/30", content)
                    self.assertIn("10.183.101.0/24", content)
                    self.assertNotIn("AllowedIPs = 10.0.0.0/8", content)
                    matching_server = (
                        "wg-admin.conf"
                        if path.parent.name == "admins"
                        else "wg-attack.conf"
                    )
                    self.assertIn(
                        "PublicKey = " + public,
                        (output / "server" / matching_server).read_text(),
                    )
            self.assertTrue(
                len(set(private_keys)) == len(private_keys),
                "Private keys must be distinct",
            )
            server = (output / "server/wg-attack.conf").read_text()
            for address in [
                "10.183.200.2",
                "10.183.200.3",
                "10.183.200.9",
                "10.183.200.10",
            ]:
                self.assertIn(f"AllowedIPs = {address}/32\n", server)
            self.assertNotIn("PostUp", server)
            self.assertNotIn("PreUp", server)
            with self.assertRaises(FileExistsError):
                generate.generate(self.config, output)

            self.config["network"].update(
                router_vpn="192.168.10.0/30",
                forcad="172.25.2.0/24",
                participant_vpn="172.26.200.0/24",
                admin_vpn="172.27.201.0/24",
                team_network_base="172.27.101.0/24",
            )
            self.config["env"]["public_host"] = "172.25.2.20"
            custom_root = Path(directory) / "custom"
            custom_root.mkdir()
            custom_output = custom_root / "wireguard"
            generate.generate(self.config, custom_output)
            participant = (custom_output / "server/wg-attack.conf").read_text()
            admin = (custom_output / "server/wg-admin.conf").read_text()
            client_path = next((custom_output / "participants").rglob("member-01.conf"))
            client = client_path.read_text()
            self.assertIn("Address = 172.26.200.1/24", participant)
            self.assertIn("Address = 172.27.201.1/24", admin)
            self.assertIn("AllowedIPs = 192.168.10.0/30", client)
            self.assertIn("172.25.2.0/24", client)
            self.assertIn("172.27.101.0/24", client)


if __name__ == "__main__":
    unittest.main()
