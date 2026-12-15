import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT

import render
from provisioning.inventory import machines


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

    def test_invalid_vm_plans_fail_before_render(self):
        for old, new in (
            ("template_id = 9000", "template_id = 100"),
            ("vmid = 201", "vmid = 200"),
            ("parallel = 5", "parallel = 0"),
            ("vmid_start = 100", "vmid_start = 999999999"),
            ('wan_bridge = "vmbr0"', 'wan_bridge = "vmbr1"'),
            ('bridge = "vmbr42"', 'bridge = "bad,tag=42"'),
            ('clone_mode = "full"', 'clone_mode = "auto"'),
            ("[proxmox]\nenabled = true", "[proxmox]\nenabled = 1"),
        ):
            with (
                self.subTest(setting=new),
                self.assertRaisesRegex(ValueError, "proxmox"),
            ):
                self.load(self.enabled.replace(old, new))
