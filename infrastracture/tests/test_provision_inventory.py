import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from helpers import ROOT

import render
from provisioning import __main__ as cli
from provisioning.inventory import machines, validate


class InventoryTests(unittest.TestCase):
    def setUp(self):
        self.source = (ROOT / "settings.example.toml").read_text()
        self.enabled = self.source.replace(
            "[proxmox]\nenabled = false", "[proxmox]\nenabled = true"
        )

    def load(self, text):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "settings.toml"
            path.write_text(text)
            return render.load_config(path)

    def test_existing_settings_and_disabled_mode_keep_manual_deployment(self):
        for text in (self.source, self.source.split("[proxmox]")[0]):
            config = self.load(text)
            self.assertFalse(config["proxmox"]["enabled"])
            self.assertIn("router/host.json", render.render(config))
            with self.assertRaisesRegex(ValueError, "disabled"):
                machines(config)

    def test_twenty_teams_and_npc_use_existing_vlans_and_gateways(self):
        config = self.load(self.enabled)
        config["teams"]["entries"] = [
            {"name": f"Team {i}", "kind": "player", "logo": "", "highlighted": False}
            for i in range(20)
        ] + [{"name": "NPC", "kind": "npc", "logo": "", "highlighted": False}]
        vms = machines(config)
        self.assertEqual(len(vms), 24)
        self.assertEqual(len({vm["vmid"] for vm in vms}), 24)
        macs = [nic["mac"] for vm in vms for nic in vm["nics"]]
        self.assertEqual(len(set(macs)), 27)
        self.assertEqual(vms, machines(config))
        router, vpn, board, *boxes = vms
        self.assertEqual([vm["role"] for vm in vms[:3]], ["router", "vpn", "forcad"])
        wan, transit, internal, trunk = router["nics"]
        self.assertEqual(wan["gateway"], config["router"]["wan_gateway"])
        self.assertEqual(transit["bridge"], vpn["nics"][0]["bridge"])
        self.assertEqual(internal["bridge"], board["nics"][0]["bridge"])
        self.assertEqual(vpn["nics"][0]["gateway"], "10.183.1.1")
        self.assertEqual(board["nics"][0]["address"], "10.183.2.10/24")
        self.assertIsNone(trunk["address"])
        self.assertEqual(trunk["trunks"], list(range(101, 122)))
        self.assertEqual(boxes[-1]["kind"], "npc")
        for vm, team in zip(boxes, render.teams(config), strict=True):
            (nic,) = vm["nics"]
            self.assertEqual(nic["bridge"], trunk["bridge"])
            self.assertEqual(nic["tag"], team["vlan"])
            self.assertEqual(nic["address"], team["vulnbox"] + "/24")
            self.assertEqual(vm["mirror"], f"http://{team['gateway']}:5000")
        config["router"]["registry"]["enabled"] = False
        self.assertTrue(all(not vm["mirror"] for vm in machines(config)[3:]))

    def test_other_node_can_use_its_own_bridges_ids_and_box_interface(self):
        text = (
            self.enabled.replace('wan_bridge = "vmbr0"', 'wan_bridge = "public0"')
            .replace('vpn_bridge = "vmbr40"', 'vpn_bridge = "transit0"')
            .replace('forcad_bridge = "vmbr41"', 'forcad_bridge = "board0"')
            .replace('bridge = "vmbr42"', 'bridge = "teams0"')
            .replace('interface = "eth0"', 'interface = "box0"')
            .replace("vmid_start = 410", "vmid_start = 700")
            .replace('clone_mode = "linked"', 'clone_mode = "full"')
        )
        router, vpn, board, *boxes = machines(self.load(text))
        self.assertEqual(
            [nic["bridge"] for nic in router["nics"]],
            ["public0", "transit0", "board0", "teams0"],
        )
        self.assertEqual(vpn["nics"][0]["bridge"], "transit0")
        self.assertEqual(board["nics"][0]["bridge"], "board0")
        self.assertEqual([box["vmid"] for box in boxes], [700, 701, 702])
        for box in boxes:
            self.assertEqual(box["nics"][0]["name"], "box0")
            self.assertEqual(box["nics"][0]["bridge"], "teams0")
            self.assertIn("iface box0 inet static", box["interfaces"])
            self.assertEqual(box["clone_mode"], "full")

    def test_box_profile_without_overrides_inherits_clone_mode(self):
        old = self.enabled.replace('interface = "eth0"\n', "").replace(
            'clone_mode = "linked"\n', ""
        )
        for mode in ("full", "linked"):
            with self.subTest(mode=mode):
                config = self.load(
                    old.replace('clone_mode = "full"', f'clone_mode = "{mode}"')
                )
                for box in machines(config)[3:]:
                    self.assertEqual(box["clone_mode"], mode)
                    self.assertIn("iface ens18 inet static", box["interfaces"])

    def test_vulnbox_clone_modes_override_selected_vms_only(self):
        config = self.load(
            self.enabled
            + '\n[proxmox.vulnbox.clone_modes]\n"410" = "full"\n"412" = "full"\n'
        )
        vms = machines(config)

        self.assertEqual(
            [vm["clone_mode"] for vm in vms],
            ["full", "full", "full", "full", "linked", "full"],
        )
        self.assertEqual(vms[-1]["kind"], "npc")

    def test_clone_mode_overrides_reject_invalid_ids_and_modes(self):
        invalid = (
            {"0410": "full"},
            {"413": "full"},
            {410: "full"},
            {"410": 1},
            {"410": "snapshot"},
            [],
        )
        for clone_modes in invalid:
            with self.subTest(clone_modes=clone_modes):
                config = self.load(self.enabled)
                config["proxmox"]["vulnbox"]["clone_modes"] = clone_modes
                with self.assertRaisesRegex(ValueError, "clone_modes"):
                    validate(config["proxmox"], len(render.teams(config)))

    def test_plan_from_settings_needs_no_node_access_or_credentials(self):
        with tempfile.TemporaryDirectory() as work:
            config = Path(work) / "settings.toml"
            token = "deadc0defeedcafe"
            config.write_text(
                self.enabled.replace(
                    'logo = "egida.png"', f'logo = "egida.png"\ntoken = "{token}"'
                )
            )
            cli = [sys.executable, "-B", "-m", "provisioning", "--config", str(config)]
            plan = subprocess.run(
                [*cli, "plan", "--json"],
                cwd=ROOT,
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertNotIn(token, plan.stdout)
            self.assertEqual(
                [vm["role"] for vm in json.loads(plan.stdout)],
                ["router", "vpn", "forcad", "vulnbox", "vulnbox", "vulnbox"],
            )
            refusal = subprocess.run(
                [*cli, "destroy", "--confirm", "wrong"],
                cwd=ROOT,
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(refusal.returncode, 0)
            self.assertIn("requires --confirm", refusal.stderr)
            self.assertEqual(list(Path(work).iterdir()), [config])

    def test_plan_filters_to_one_vmid(self):
        with tempfile.TemporaryDirectory() as work:
            config = Path(work) / "settings.toml"
            config.write_text(self.enabled)
            vmid = machines(self.load(self.enabled))[-1]["vmid"]
            result = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    "-m",
                    "provisioning",
                    "--config",
                    str(config),
                    "plan",
                    "--role",
                    "vulnbox",
                    "--vmid",
                    str(vmid),
                    "--json",
                ],
                cwd=ROOT,
                check=True,
                capture_output=True,
                text=True,
            )

        plan = json.loads(result.stdout)
        self.assertEqual(len(plan), 1)
        self.assertEqual(plan[0]["vmid"], vmid)
        self.assertEqual(plan[0]["kind"], "npc")

    def test_unknown_vmid_and_role_mismatch_fail_before_pve_operations(self):
        with tempfile.TemporaryDirectory() as work:
            config = Path(work) / "settings.toml"
            config.write_text(self.enabled)
            box_vmid = machines(self.load(self.enabled))[-1]["vmid"]
            cases = (
                ("status", "1", None, "Unknown VMID"),
                ("apply", "1", None, "Unknown VMID"),
                ("status", str(box_vmid), "router", "role"),
            )
            for action, vmid, role, message in cases:
                with self.subTest(action=action, vmid=vmid, role=role):
                    argv = [
                        "provisioning",
                        "--config",
                        str(config),
                        action,
                        "--vmid",
                        vmid,
                    ]
                    if role:
                        argv.extend(("--role", role))
                    with (
                        patch.object(sys, "argv", argv),
                        patch.object(cli, "Proxmox") as proxmox,
                        patch.object(cli.os, "geteuid") as geteuid,
                        patch.object(sys, "stderr", new_callable=io.StringIO) as errors,
                        self.assertRaises(SystemExit) as failure,
                    ):
                        cli.main()

                    self.assertEqual(failure.exception.code, 1)
                    self.assertIn(message, errors.getvalue())
                    proxmox.assert_not_called()
                    geteuid.assert_not_called()

    def test_vmid_is_not_available_for_template_or_destroy(self):
        for argv in (
            ["provisioning", "template", "--vmid", "410"],
            [
                "provisioning",
                "destroy",
                "--confirm",
                "forcad",
                "--vmid",
                "410",
            ],
        ):
            with self.subTest(argv=argv):
                with (
                    patch.object(sys, "argv", argv),
                    patch.object(sys, "stderr", new_callable=io.StringIO) as errors,
                    self.assertRaises(SystemExit) as failure,
                ):
                    cli.main()

                self.assertEqual(failure.exception.code, 2)
                self.assertIn("unrecognized arguments", errors.getvalue())

    def test_template_accepts_no_role_and_reaches_the_node_check(self):
        with tempfile.TemporaryDirectory() as work:
            config = Path(work) / "settings.toml"
            config.write_text(self.enabled)
            with (
                patch.object(
                    sys, "argv", ["provisioning", "--config", str(config), "template"]
                ),
                patch.object(cli.os, "geteuid", return_value=1000),
                patch.object(sys, "stderr", new_callable=io.StringIO) as errors,
                self.assertRaises(SystemExit) as failure,
            ):
                cli.main()
            self.assertEqual(failure.exception.code, 1)
            self.assertIn("Run this operation as root", errors.getvalue())

    def test_retry_can_change_clone_mode_overrides_without_changing_runtime(self):
        with tempfile.TemporaryDirectory() as work:
            runtime = Path(work)
            snapshot = runtime / "settings.toml"
            snapshot.write_text(self.enabled)
            changed = self.load(
                self.enabled + '\n[proxmox.vulnbox.clone_modes]\n"411" = "full"\n'
            )

            cli._check_runtime(changed, runtime)
            self.assertEqual(snapshot.read_text(), self.enabled)

            changed["network"]["team_vlan_start"] += 1
            with self.assertRaisesRegex(ValueError, "differs from"):
                cli._check_runtime(changed, runtime)

    def test_retry_can_switch_clone_mode_without_regenerating_wireguard(self):
        with tempfile.TemporaryDirectory() as work:
            runtime = Path(work)
            snapshot = runtime / "settings.toml"
            snapshot.write_text(self.enabled)
            changed = self.load(
                self.enabled.replace('clone_mode = "linked"', 'clone_mode = "full"')
            )
            cli._check_runtime(changed, runtime)
            self.assertEqual(changed["proxmox"]["vulnbox"]["clone_mode"], "full")
            self.assertEqual(snapshot.read_text(), self.enabled)
            changed["network"]["team_vlan_start"] += 1
            with self.assertRaisesRegex(ValueError, "differs from"):
                cli._check_runtime(changed, runtime)

    def test_invalid_vm_plans_fail_before_render(self):
        for old, new in (
            ("template_id = 9000", "template_id = 410"),
            ("vmid = 401", "vmid = 402"),
            ("parallel = 5", "parallel = 0"),
            ("vmid_start = 410", "vmid_start = 999999999"),
            ('wan_bridge = "vmbr0"', 'wan_bridge = "vmbr40"'),
            ('clone_mode = "linked"', 'clone_mode = "unknown"'),
            ('bridge = "vmbr42"', 'bridge = "bad,tag=42"'),
            ('clone_mode = "full"', 'clone_mode = "auto"'),
            ("[proxmox]\nenabled = true", "[proxmox]\nenabled = 1"),
        ):
            with (
                self.subTest(setting=new),
                self.assertRaisesRegex(ValueError, "proxmox"),
            ):
                self.load(self.enabled.replace(old, new))


@unittest.skipUnless(shutil.which("make"), "GNU make is not installed")
class MakeProvisionTests(unittest.TestCase):
    TARGETS = {
        "provision-plan": ["plan"],
        "provision": ["apply"],
        "deploy-router": ["apply", "--role", "router"],
        "deploy-vpn": ["apply", "--role", "vpn"],
        "deploy-forcad": ["apply", "--role", "forcad"],
        "deploy-vulnboxes": ["apply", "--role", "vulnbox"],
        "provision-status": ["status"],
    }

    def run_make(self, target, *, environment=None, assignments=(), flags=()):
        # Substitute a shell builtin for the provisioner; never contact a node.
        result = subprocess.run(
            [
                "make",
                "-s",
                "--no-print-directory",
                *flags,
                "-f",
                str(ROOT / "Makefile"),
                r"PROVISION=printf '%s\n'",
                *assignments,
                target,
            ],
            env={"PATH": os.environ["PATH"], **(environment or {})},
            check=False,
            capture_output=True,
            text=True,
        )
        return result, result.stdout.splitlines() or None

    def test_inherited_vmid_does_not_filter_even_with_make_e(self):
        for target, expected in self.TARGETS.items():
            for flags in ((), ("-e",)):
                with self.subTest(target=target, flags=flags):
                    result, arguments = self.run_make(
                        target, environment={"VMID": "411"}, flags=flags
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(arguments, expected)

    def test_command_line_vmid_filters_all_provision_targets(self):
        for target, expected in self.TARGETS.items():
            with self.subTest(target=target):
                result, arguments = self.run_make(
                    target,
                    environment={"VMID": "999"},
                    assignments=("VMID=411",),
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(arguments, [*expected, "--vmid", "411"])

    def test_empty_command_line_vmid_fails_instead_of_widening(self):
        for target in self.TARGETS:
            with self.subTest(target=target):
                result, arguments = self.run_make(target, assignments=("VMID=",))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("VMID must not be empty", result.stderr)
                self.assertIsNone(arguments)

    def test_vmid_is_one_shell_argument(self):
        vmid = "411 with spaces"
        result, arguments = self.run_make("provision", assignments=(f"VMID={vmid}",))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(arguments, ["apply", "--vmid", vmid])

    def test_template_and_destroy_reject_explicit_vmid_including_empty(self):
        for target, message in (
            ("template", "template does not support VMID"),
            ("provision-destroy", "provision-destroy does not support VMID"),
        ):
            for vmid in ("411", ""):
                with self.subTest(target=target, vmid=vmid):
                    result, arguments = self.run_make(
                        target, assignments=(f"VMID={vmid}",)
                    )
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(message, result.stderr)
                    self.assertIsNone(arguments)

    def test_destroy_refuses_inherited_nonempty_vmid(self):
        for flags in ((), ("-e",)):
            with self.subTest(flags=flags):
                result, arguments = self.run_make(
                    "provision-destroy",
                    environment={"VMID": "411"},
                    flags=flags,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("provision-destroy does not support VMID", result.stderr)
                self.assertIsNone(arguments)

    def test_template_keeps_refusing_inherited_nonempty_vmid(self):
        result, arguments = self.run_make("template", environment={"VMID": "411"})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("template does not support VMID", result.stderr)
        self.assertIsNone(arguments)
