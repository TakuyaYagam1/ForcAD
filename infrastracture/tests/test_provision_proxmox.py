import json
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from helpers import ROOT

import render
from provisioning import proxmox
from provisioning.inventory import machines


class Node:
    """Record mutations at the qm/pvesh boundary without using a real hypervisor."""

    def __init__(self, path):
        self.path = path
        self.vms = {}
        self.commands = []

    def __call__(self, *args, **kwargs):
        self.commands.append(args)
        if args[:2] == ("pvesh", "get"):
            if args[2] == "/cluster/resources":
                return json.dumps(
                    [
                        dict(vmid=i, type="qemu", node="pve", status=row["status"])
                        for i, row in self.vms.items()
                    ]
                )
            if args[2].endswith("/network"):
                return json.dumps(
                    [
                        {
                            "iface": "vmbr" + str(i),
                            "type": "bridge",
                            "bridge_vlan_aware": 1,
                        }
                        for i in (0, 40, 41, 42)
                    ]
                )
            return json.dumps(self.vms[int(args[2].split("/")[-2])])
        if args[:2] == ("pvesm", "status"):
            return "Name Type Status\nlocal dir active\nSSD-NVME zfspool active"
        if args[:2] == ("pvesm", "path"):
            return str(self.path / args[2].split("/")[-1])
        if args[0] == "openssl":
            return subprocess.run(
                args, input=kwargs["data"], capture_output=True, check=True
            ).stdout.decode()
        if args[0] != "qm":
            raise AssertionError(args[:2])
        if args[1] == "clone":
            vmid = int(args[3])
            if vmid in self.vms:
                raise AssertionError("duplicate clone")
            self.vms[vmid] = {
                "name": args[args.index("--name") + 1],
                "description": args[args.index("--description") + 1],
                "status": "stopped",
            }
            self.vms[vmid]["scsi0"] = "SSD-NVME:test,size=3G"
        elif args[1] == "disk":
            self.vms[int(args[3])]["scsi0"] = "SSD-NVME:test,size=" + args[5]
        elif args[1] == "start":
            self.vms[int(args[2])]["status"] = "running"
        elif args[1] == "destroy":
            del self.vms[int(args[2])]
        elif args[1] not in ("set", "disk", "cloudinit"):
            raise AssertionError(args[:2])
        return ""


class ProxmoxTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.node = Node(root)
        config = render.load_config(ROOT / "settings.example.toml")
        self.settings = config["proxmox"]
        self.settings["enabled"] = True
        self.vms = machines(config)
        self.runtime = root / "runtime"
        self.runtime.mkdir()
        for role in ("router", "vpn", "forcad"):
            (self.runtime / (role + ".tar.gz")).write_bytes(role.encode())
        self.state = root / "state"
        self.state.mkdir(mode=0o700)
        self.pve = proxmox.Proxmox(
            self.settings, self.runtime, self.state, "pve", self.node
        )
        self.configured = []

        def create_template(settings, description, run):
            self.node.vms[settings["template_id"]] = dict(
                name="forcad-debian13",
                template=1,
                status="stopped",
                description=description,
            )

        def configure(vm, runtime, run):
            self.configured.append(vm["role"])

        for name, func in (
            ("create_template", create_template),
            ("configure", configure),
        ):
            patcher = patch.object(proxmox, name, side_effect=func)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_apply_and_repeat_without_password_rotation(self):
        self.pve.apply(self.vms, ["ssh-ed25519 test"])
        self.assertEqual(self.configured[:3], ["router", "vpn", "forcad"])
        self.assertEqual(self.configured.count("vulnbox"), len(self.vms) - 3)
        self.assertTrue(
            any(
                "trunks=101;102;103" in arg for cmd in self.node.commands for arg in cmd
            )
        )
        self.assertTrue(
            any("tag=103" in arg for cmd in self.node.commands for arg in cmd)
        )
        passwords = list(self.state.glob("*.password"))
        self.assertEqual(len(passwords), 2)
        for file in passwords:
            self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
            self.assertNotIn(file.read_text().strip(), str(self.node.commands))
        previous = {f: f.read_bytes() for f in passwords}
        self.node.commands.clear()
        self.pve.apply(self.vms, ["ssh-ed25519 test"])
        self.assertFalse(any(c[0] == "qm" for c in self.node.commands))
        self.assertEqual(previous, {f: f.read_bytes() for f in passwords})

    def test_changed_template_tools_block_clones_from_the_previous_image(self):
        self.pve.apply([], [])
        changed = self.node.path / "customize-guest.sh"
        changed.write_text("apt-get install kitty-terminfo\n")
        inputs = tuple(
            changed if item.name == changed.name else item
            for item in proxmox.TEMPLATE_INPUTS
        )
        with patch.object(proxmox, "TEMPLATE_INPUTS", inputs):
            updated = proxmox.Proxmox(
                self.settings, self.runtime, self.state, "pve", self.node
            )
            with self.assertRaisesRegex(ValueError, "inputs changed"):
                updated.apply(self.vms, ["ssh-ed25519 test"])
        self.assertEqual(list(self.node.vms), [self.settings["template_id"]])

    def test_edited_role_archive_does_not_reinstall(self):
        self.pve.apply(self.vms[:1], ["ssh-ed25519 test"])
        (self.runtime / "router.tar.gz").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            self.pve.apply(self.vms, ["ssh-ed25519 test"])
        self.assertEqual(self.configured, ["router"])
        self.assertEqual(len(self.node.vms), 2)

    def test_linked_clones_do_not_request_full_copy_storage(self):
        router, npc = self.vms[0], self.vms[-1]
        router["clone_mode"] = "full"
        npc["clone_mode"] = "linked"
        self.pve.apply([router, npc], ["ssh-ed25519 test"])
        full, linked = [c for c in self.node.commands if c[:2] == ("qm", "clone")]
        self.assertEqual(full[full.index("--full") + 1], "1")
        self.assertEqual(full[full.index("--storage") + 1], self.settings["storage"])
        self.assertEqual(linked[linked.index("--full") + 1], "0")
        self.assertNotIn("--storage", linked)
        self.assertTrue(self.pve.status([router, npc]))
        self.assertFalse(self.pve.status(self.vms))

    def test_missing_vlan_support_blocks_template_creation(self):
        with patch.object(
            self.pve,
            "_get",
            return_value=[
                {"iface": f"vmbr{i}", "type": "bridge"} for i in (0, 40, 41, 42)
            ],
        ):
            with self.assertRaisesRegex(ValueError, "VLAN-aware"):
                self.pve.apply(self.vms, ["ssh-ed25519 test"])
        self.assertEqual(self.node.vms, {})

    def test_resume_after_resize_uses_same_disk_and_existing_snippets(self):
        def interrupt(*args, **kwargs):
            if args[:3] == ("qm", "cloudinit", "update"):
                raise subprocess.TimeoutExpired(args, 30)
            return self.node(*args, **kwargs)

        with patch.object(self.pve, "run", side_effect=interrupt):
            with self.assertRaises(subprocess.TimeoutExpired):
                self.pve.apply(self.vms[:1], ["ssh-ed25519 test"])
        self.pve.apply(self.vms[:1], ["ssh-ed25519 test"])
        self.assertEqual(self.configured, ["router"])
        self.assertEqual(
            sum(cmd[:2] == ("qm", "disk") for cmd in self.node.commands), 1
        )
        self.assertEqual(len(list(self.node.path.glob("*.yaml"))), 2)

    def test_last_guest_collision_blocks_entire_plan(self):
        self.node.vms[self.vms[-1]["vmid"]] = dict(
            name="someone-else", status="stopped"
        )
        with self.assertRaisesRegex(ValueError, "VMID"):
            self.pve.apply(self.vms, ["ssh-ed25519 test"])
        self.assertEqual(len(self.node.vms), 1)
        self.assertFalse(any(c[0] == "qm" for c in self.node.commands))

    def test_destroy_requires_stopped_guest_and_matching_ownership(self):
        guests = self.vms[-2:]
        self.pve.apply(guests, ["ssh-ed25519 test"])
        with self.assertRaisesRegex(ValueError, "stopped"):
            self.pve.destroy(guests)
        for row in self.node.vms.values():
            row["status"] = "stopped"
        guest = self.node.vms[guests[-1]["vmid"]]
        marker = guest["description"]
        guest["description"] = "foreign"
        with self.assertRaisesRegex(ValueError, "ownership"):
            self.pve.destroy(guests)
        self.assertEqual(len(self.node.vms), 3)
        guest["description"] = marker
        self.pve.destroy(guests)
        self.assertEqual(list(self.node.vms), [self.settings["template_id"]])
        self.assertFalse(list(self.node.path.glob("*.yaml")))

    def test_interrupted_setup_only_retries_unfinished_guest(self):
        guests = self.vms[3:]
        with patch.object(
            proxmox, "configure", side_effect=[RuntimeError("interrupted")]
        ):
            with self.assertRaises(RuntimeError):
                self.pve.apply(guests[:1], ["ssh-ed25519 test"])
        (password,) = self.state.glob("*.password")
        old = password.read_bytes()
        self.pve.apply(guests[:1], ["ssh-ed25519 test"])
        self.assertEqual(password.read_bytes(), old)
        self.assertEqual(
            sum(cmd[:2] == ("qm", "clone") for cmd in self.node.commands), 1
        )
