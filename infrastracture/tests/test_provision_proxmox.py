import hashlib
import json
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from helpers import ROOT

import render
from provisioning import __main__ as provisioning_main
from provisioning import proxmox
from provisioning.inventory import machines

_AUDIT_CA = b"-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n"
_AUDIT_CERT = b"-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----\n"
_AUDIT_KEY = b"-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----\n"


class Node:
    """Record mutations at the qm/pvesh boundary without using a real hypervisor."""

    def __init__(self, path):
        self.path = path
        self.vms = {}
        self.commands = []
        self.features = {"clone", "copy"}
        self.storage_type = "zfspool"
        self.volumes = set()
        self.interrupt_before_base = False
        self.skip_conversion = False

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
            if args[2].endswith("/storage/SSD-NVME/content"):
                return json.dumps([{"volid": name} for name in self.volumes])
            if args[2].endswith("/storage/SSD-NVME/status"):
                return json.dumps({"type": self.storage_type})
            if args[2].endswith("/feature"):
                feature = args[args.index("--feature") + 1]
                return json.dumps({"hasFeature": feature in self.features})
            return json.dumps(self.vms[int(args[2].split("/")[-2])])
        if args[:2] == ("pvesm", "status"):
            return "Name Type Status\nlocal dir active\nSSD-NVME zfspool active"
        if args[:2] == ("pvesm", "path"):
            return str(self.path / args[2].split("/")[-1])
        if args[0] == "openssl":
            return subprocess.run(
                args, input=kwargs["data"], capture_output=True, check=True
            ).stdout.decode()
        if args[0] == "qemu-img":
            return json.dumps({"format": "qcow2", "virtual-size": 3 * 1024**3})
        if args[0] == "virt-customize":
            return ""
        if args[0] != "qm":
            raise AssertionError(args[:2])
        if args[1] == "create":
            vmid = int(args[2])
            if vmid in self.vms:
                raise AssertionError("duplicate create")
            self.vms[vmid] = {
                "name": args[args.index("--name") + 1],
                "description": args[args.index("--description") + 1],
                "status": "stopped",
            }
        elif args[1] == "set":
            vmid = int(args[2])
            cfg = self.vms[vmid]
            for key, suffix in (("scsi0", "disk-0"), ("ide2", "cloudinit")):
                if "--" + key in args:
                    if key in cfg:
                        raise AssertionError("attempted to replace an attached volume")
                    storage = args[args.index("--" + key) + 1].split(":")[0]
                    cfg[key] = f"{storage}:vm-{vmid}-{suffix},size=3G"
                    self.volumes.add(cfg[key].split(",")[0])
            if "--cores" in args:
                cfg["cores"] = int(args[args.index("--cores") + 1])
            if "--memory" in args:
                cfg["memory"] = int(args[args.index("--memory") + 1])
            if "--cicustom" in args:
                cfg["cicustom"] = args[args.index("--cicustom") + 1]
            for index in range(8):
                option = f"--net{index}"
                if option in args:
                    cfg[f"net{index}"] = args[args.index(option) + 1]
            if "--boot" in args:
                cfg["boot"] = args[args.index("--boot") + 1]
        elif args[1] == "template":
            cfg = self.vms[int(args[2])]
            if not (
                cfg.get("scsi0")
                and cfg.get("ide2")
                and cfg.get("boot") == "order=scsi0"
            ):
                raise AssertionError("cannot convert incomplete template")
            if cfg.get("template") and args[3:] != ("--disk", "scsi0"):
                raise AssertionError("PVE refuses to convert a template without --disk")
            cfg["template"] = 1
            if self.interrupt_before_base:
                self.interrupt_before_base = False
                raise subprocess.TimeoutExpired(args, 300)
            if self.storage_type != "lvm" and not self.skip_conversion:
                source = cfg["scsi0"].split(",")[0]
                self.volumes.remove(source)
                cfg["scsi0"] = cfg["scsi0"].replace(":vm-", ":base-")
                self.volumes.add(cfg["scsi0"].split(",")[0])
        elif args[1] == "clone":
            vmid = int(args[3])
            if vmid in self.vms:
                raise AssertionError("duplicate clone")
            self.vms[vmid] = {
                "name": args[args.index("--name") + 1],
                "description": args[args.index("--description") + 1],
                "status": "stopped",
            }
            self.vms[vmid]["scsi0"] = "SSD-NVME:test,size=3G"
            self.vms[vmid]["ide2"] = "SSD-NVME:cloudinit,size=3G"
        elif args[1] == "disk":
            self.vms[int(args[3])]["scsi0"] = "SSD-NVME:test,size=" + args[5]
        elif args[1] == "start":
            self.vms[int(args[2])]["status"] = "running"
        elif args[1] == "destroy":
            del self.vms[int(args[2])]
        elif args[1] != "cloudinit":
            raise AssertionError(args[:2])
        return ""


class ProxmoxTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.node = Node(root)
        config = render.load_config(ROOT / "settings.example.toml")
        self.config = config
        self.settings = config["proxmox"]
        self.settings["enabled"] = True
        image = root / "debian.qcow2"
        image.write_bytes(b"fixture")
        self.settings.update(
            image=str(image),
            image_sha512=hashlib.sha512(image.read_bytes()).hexdigest(),
        )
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

        def configure(vm, runtime, run):
            self.configured.append(vm["role"])

        patcher = patch.object(proxmox, "configure", side_effect=configure)
        patcher.start()
        self.addCleanup(patcher.stop)

    def interrupt_template(self, stage):
        def interrupted(*args, **kwargs):
            result = self.node(*args, **kwargs)
            if args[0] == "qm" and stage in args:
                raise subprocess.TimeoutExpired(args, 300)
            return result

        with patch.object(self.pve, "run", side_effect=interrupted):
            with self.assertRaises(subprocess.TimeoutExpired):
                self.pve.apply([], [])
        return self.node.vms[self.settings["template_id"]]

    def test_resume_template_after_lost_create_reply(self):
        cfg = self.interrupt_template("create")
        self.assertFalse(self.pve.status([]))
        self.pve.apply([], [])
        self.assertTrue(cfg["template"])
        self.assertTrue(self.pve.status([]))

    def test_resume_template_without_importing_disk_twice(self):
        cfg = self.interrupt_template("--scsi0")
        Path(self.settings["image"]).unlink()
        self.pve.apply([], [])
        self.assertTrue(cfg["template"])

    def test_resume_template_after_cloudinit_attached(self):
        cfg = self.interrupt_template("--ide2")
        self.node.commands.clear()
        self.pve.apply([], [])
        self.assertTrue(cfg["template"])
        self.assertEqual(
            [cmd[1] for cmd in self.node.commands if cmd[0] == "qm"], ["template"]
        )

    def test_template_conversion_timeout_does_not_repeat_conversion(self):
        self.interrupt_template("template")
        self.node.commands.clear()
        self.pve.apply([], [])
        self.assertTrue(self.pve.status([]))
        self.assertFalse(any(cmd[0] == "qm" for cmd in self.node.commands))

    def test_interrupted_base_conversion_only_retries_the_existing_disk(self):
        self.node.interrupt_before_base = True
        with self.assertRaises(subprocess.TimeoutExpired):
            self.pve.apply([], [])
        cfg = self.node.vms[self.settings["template_id"]]
        self.assertEqual(cfg["template"], 1)
        self.assertFalse(self.pve.status([]))
        self.node.commands.clear()
        Path(self.settings["image"]).unlink()
        self.pve.apply([], [])
        self.assertTrue(self.pve.status([]))
        self.assertIn(":base-", cfg["scsi0"])
        self.assertEqual(
            [cmd for cmd in self.node.commands if cmd[0] == "qm"],
            [("qm", "template", str(self.settings["template_id"]), "--disk", "scsi0")],
        )

    def test_template_flag_without_base_never_permits_cloning(self):
        self.node.skip_conversion = True
        for _ in range(2):
            with self.assertRaisesRegex(ValueError, "scsi0"):
                self.pve.apply(self.vms, ["ssh-ed25519 test"])
            self.assertFalse(self.pve.status([]))
            self.assertEqual(list(self.node.vms), [self.settings["template_id"]])
        self.assertFalse(any(cmd[:2] == ("qm", "clone") for cmd in self.node.commands))

    def test_missing_disk_after_rename_is_not_recreated(self):
        self.node.interrupt_before_base = True
        with self.assertRaises(subprocess.TimeoutExpired):
            self.pve.apply([], [])
        self.node.volumes = {
            name.replace(":vm-", ":base-") for name in self.node.volumes
        }
        self.node.commands.clear()
        with self.assertRaisesRegex(ValueError, "scsi0"):
            self.pve.apply([], [])
        self.assertFalse(any(cmd[0] == "qm" for cmd in self.node.commands))

    def test_ready_template_rechecks_disk_ownership_and_layout(self):
        self.pve.apply([], [])
        cfg = self.node.vms[self.settings["template_id"]]
        self.node.commands.clear()
        for change in (
            {"scsi0": "SSD-NVME:base-999-disk-0"},
            {"scsi0": "SSD-NVME:base-9000-disk-2"},
            {"boot": "order=ide2"},
            {"scsi1": "SSD-NVME:vm-9000-disk-1"},
        ):
            with self.subTest(change=change), patch.dict(cfg, change):
                with self.assertRaises(ValueError):
                    self.pve.apply([], [])
        self.assertFalse(any(cmd[0] == "qm" for cmd in self.node.commands))

    def test_classic_lvm_full_clone_needs_no_base_rename(self):
        self.node.storage_type = "lvm"
        self.node.features = {"copy"}
        self.pve.apply(self.vms[:1], ["ssh-ed25519 test"])
        self.assertTrue(self.pve.status(self.vms[:1]))
        self.assertEqual(self.configured, ["router"])

    def test_only_stopped_owned_partial_template_can_resume_or_be_removed(self):
        cfg = self.interrupt_template("--scsi0")
        for change in (
            {"description": "changed"},
            {"status": "running"},
            {"lock": "create"},
            {"scsi0": "another:vm-9-disk-0"},
            {"scsi1": "SSD-NVME:vm-9000-disk-1"},
        ):
            with self.subTest(change=change), patch.dict(cfg, change):
                with self.assertRaises(ValueError):
                    self.pve.apply([], [])
                with self.assertRaises(ValueError):
                    self.pve.destroy([self.pve.template])
        self.pve.destroy([self.pve.template])
        self.assertEqual(self.node.vms, {})

    def test_unsupported_mode_stops_before_any_guest_is_reserved(self):
        for feature in ("clone", "copy"):
            with self.subTest(feature=feature):
                self.node.features = {"clone", "copy"} - {feature}
                with self.assertRaisesRegex(ValueError, feature):
                    self.pve.apply(self.vms, ["ssh-ed25519 test"])
                self.assertEqual(list(self.node.vms), [self.settings["template_id"]])
                self.assertEqual(len(list(self.state.glob("*.json"))), 1)
        self.node.features = {"copy"}
        self.pve.apply(self.vms[:1], ["ssh-ed25519 test"])
        self.assertEqual(self.configured, ["router"])

    def fail_clone(self, vm):
        def failed(*args, **kwargs):
            if args[:2] == ("qm", "clone"):
                raise subprocess.CalledProcessError(1, args)
            return self.node(*args, **kwargs)

        with patch.object(self.pve, "run", side_effect=failed):
            with self.assertRaises(RuntimeError):
                self.pve.apply([vm], ["ssh-ed25519 test"])

    def own_router(self, pve, vm=None):
        router = self.vms[0] if vm is None else vm
        marker = "forcad-router-owned"
        proxmox._save(
            pve._path(router),
            {
                "role": "router",
                "name": router["name"],
                "phase": "ready",
                "marker": marker,
                "fingerprint": "router-fingerprint",
            },
        )
        self.node.vms[router["vmid"]] = {
            "name": router["name"],
            "description": marker,
            "status": "running",
        }

    def test_reservation_without_guest_allows_corrected_clone_mode(self):
        box = self.vms[3]
        self.fail_clone(box)
        box["clone_mode"] = "full"
        self.pve.apply([box], ["ssh-ed25519 test"])
        self.assertTrue(self.pve.status([box]))
        self.assertEqual(self.configured, ["vulnbox"])

    def test_retry_one_failed_box_and_reapply_mixed_batch(self):
        boxes = self.vms[3:]
        failed_id = boxes[1]["vmid"]

        def fail_one(*args, **kwargs):
            if args[:2] == ("qm", "clone") and args[3] == str(failed_id):
                raise subprocess.CalledProcessError(1, args)
            return self.node(*args, **kwargs)

        with patch.object(self.pve, "run", side_effect=fail_one):
            with self.assertRaises(RuntimeError):
                self.pve.apply(boxes, ["ssh-ed25519 test"])
        self.settings["vulnbox"]["clone_modes"] = {str(failed_id): "full"}
        updated = machines(self.config)[3:]
        self.node.commands.clear()
        self.pve.apply(
            [vm for vm in updated if vm["vmid"] == failed_id], ["ssh-ed25519 test"]
        )
        self.pve.apply(updated, ["ssh-ed25519 test"])
        (clone,) = [cmd for cmd in self.node.commands if cmd[:2] == ("qm", "clone")]
        self.assertEqual(clone[3], str(failed_id))
        self.assertEqual(clone[clone.index("--full") + 1], "1")
        self.assertEqual(len(self.configured), len(boxes))
        self.assertTrue(self.pve.status(updated))

    def test_existing_guest_at_reserved_id_is_never_replaced(self):
        box = self.vms[3]
        self.fail_clone(box)
        self.node.vms[box["vmid"]] = {
            "status": "stopped",
            "name": box["name"],
            "description": "another deployment",
        }
        box["clone_mode"] = "full"
        self.node.commands.clear()
        with self.assertRaisesRegex(ValueError, "ownership"):
            self.pve.apply([box], ["ssh-ed25519 test"])
        with self.assertRaisesRegex(ValueError, "ownership"):
            self.pve.destroy([box])
        self.assertFalse(any(cmd[0] == "qm" for cmd in self.node.commands))

    def test_existing_clone_cannot_change_mode(self):
        box = self.vms[3]
        self.pve.apply([box], ["ssh-ed25519 test"])
        box["clone_mode"] = "full"
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            self.pve.apply([box], ["ssh-ed25519 test"])
        self.assertEqual(self.configured, ["vulnbox"])

    def test_destroy_releases_only_missing_reservations(self):
        box = self.vms[3]
        self.fail_clone(box)
        self.node.commands.clear()
        self.pve.destroy([box])
        self.assertFalse((self.state / f"{box['vmid']}.json").exists())
        self.assertFalse(any(cmd[0] == "qm" for cmd in self.node.commands))
        self.pve.apply([box], ["ssh-ed25519 test"])
        del self.node.vms[box["vmid"]]
        with self.assertRaisesRegex(ValueError, "missing VM"):
            self.pve.destroy([box])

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

    def test_ready_guest_rechecks_live_resource_and_cloud_init_contract(self):
        vm = self.vms[-1]
        self.pve.apply([vm], ["ssh-ed25519 test"])
        cfg = self.node.vms[vm["vmid"]]
        self.node.commands.clear()
        changes = (
            {"cores": vm["cores"] - 1},
            {"memory": vm["memory_mb"] - 1},
            {
                "net0": cfg["net0"].replace(
                    f"bridge={vm['nics'][0]['bridge']}", "bridge=vmbr0"
                )
            },
            {
                "net0": cfg["net0"].replace(
                    vm["nics"][0]["mac"], "02:00:00:00:00:01"
                )
            },
            {
                "net0": cfg["net0"].replace(
                    f"tag={vm['nics'][0]['tag']}", "tag=999"
                )
            },
            {"scsi0": "SSD-NVME:test,size=8G"},
            {"scsi0": "SSD-NVME:foreign,size=3G"},
            {"ide2": "local:broken"},
            {"cicustom": "user=local:snippets/foreign.yaml"},
            {"net1": cfg["net0"]},
        )
        for change in changes:
            with self.subTest(change=change), patch.dict(cfg, change):
                with self.assertRaisesRegex(ValueError, "VMID"):
                    self.pve.apply([vm], ["ssh-ed25519 test"])
        self.assertFalse(
            any(command[:2] == ("qm", "start") for command in self.node.commands)
        )

    def test_ready_guest_rejects_modified_cloud_init_snippet(self):
        vm = self.vms[-1]
        self.pve.apply([vm], ["ssh-ed25519 test"])
        snippet = self.node.path / f"{self.pve._record(vm)['marker']}-network.yaml"
        snippet.write_bytes(b"modified")
        with self.assertRaisesRegex(ValueError, "snippet"):
            self.pve.apply([vm], ["ssh-ed25519 test"])

    def test_ready_guest_rejects_missing_cloud_init_snippet(self):
        vm = self.vms[-1]
        self.pve.apply([vm], ["ssh-ed25519 test"])
        snippet = self.node.path / f"{self.pve._record(vm)['marker']}-network.yaml"
        snippet.unlink()
        with self.assertRaisesRegex(ValueError, "snippet"):
            self.pve.apply([vm], ["ssh-ed25519 test"])

    def test_ready_guest_rejects_insecure_cloud_init_snippet_permissions(self):
        vm = self.vms[-1]
        self.pve.apply([vm], ["ssh-ed25519 test"])
        snippet = self.node.path / f"{self.pve._record(vm)['marker']}-network.yaml"
        snippet.chmod(0o644)
        with self.assertRaisesRegex(ValueError, "snippet"):
            self.pve.apply([vm], ["ssh-ed25519 test"])

    def test_ready_guest_rejects_cloud_init_snippet_symlink(self):
        vm = self.vms[-1]
        self.pve.apply([vm], ["ssh-ed25519 test"])
        snippet = self.node.path / f"{self.pve._record(vm)['marker']}-network.yaml"
        replacement = self.node.path / "replacement.yaml"
        replacement.write_bytes(snippet.read_bytes())
        snippet.unlink()
        snippet.symlink_to(replacement)
        with self.assertRaisesRegex(ValueError, "snippet"):
            self.pve.apply([vm], ["ssh-ed25519 test"])

    def test_ready_guest_rejects_cloud_init_snippet_wrong_path(self):
        vm = self.vms[-1]
        self.pve.apply([vm], ["ssh-ed25519 test"])
        volume = next(iter(self.pve._record(vm)["snippets"]))

        def wrong_path(*args, **kwargs):
            if args[:3] == ("pvesm", "path", volume):
                return str(self.node.path / "wrong-name.yaml")
            return self.node(*args, **kwargs)

        with patch.object(self.pve, "run", side_effect=wrong_path):
            with self.assertRaisesRegex(ValueError, "snippet"):
                self.pve.apply([vm], ["ssh-ed25519 test"])

    def test_ready_guest_rejects_unowned_cloud_init_snippet(self):
        vm = self.vms[-1]
        self.pve.apply([vm], ["ssh-ed25519 test"])
        with patch.object(proxmox.os, "geteuid", return_value=os.geteuid() + 1):
            with self.assertRaisesRegex(ValueError, "snippet"):
                self.pve.apply([vm], ["ssh-ed25519 test"])

    def test_snippet_parent_must_be_private_and_not_a_symlink(self):
        vm = self.vms[0]
        parent = self.node.path / "snippets"
        parent.mkdir(mode=0o700)
        parent.chmod(0o755)
        original = self.node.path
        self.node.path = parent
        try:
            with self.assertRaisesRegex(ValueError, "private"):
                self.pve.apply([vm], ["ssh-ed25519 test"])
        finally:
            self.node.path = original

        parent.chmod(0o700)
        self.node.path = parent
        try:
            with patch.object(proxmox.os, "geteuid", return_value=os.geteuid() + 1):
                with self.assertRaisesRegex(ValueError, "private"):
                    self.pve.apply([vm], ["ssh-ed25519 test"])
        finally:
            self.node.path = original

        link = self.node.path / "snippet-link"
        link.symlink_to(parent, target_is_directory=True)
        self.node.path = link
        try:
            with self.assertRaisesRegex(ValueError, "symlink"):
                self.pve.apply([vm], ["ssh-ed25519 test"])
        finally:
            self.node.path = original

    def test_destroy_resumes_journaled_cleanup_after_filesystem_error(self):
        vm = self.vms[0]
        self.pve.apply([vm], ["ssh-ed25519 test"])
        row = self.node.vms[vm["vmid"]]
        row["status"] = "stopped"
        original_unlink = Path.unlink
        failed = {"value": True}

        def fail_once(path, *args, **kwargs):
            if path.suffix == ".yaml" and failed["value"]:
                failed["value"] = False
                raise OSError("filesystem temporarily unavailable")
            return original_unlink(path, *args, **kwargs)

        with patch.object(Path, "unlink", autospec=True, side_effect=fail_once):
            with self.assertRaisesRegex(OSError, "temporarily unavailable"):
                self.pve.destroy([vm])

        receipt = json.loads((self.state / f"{vm['vmid']}.json").read_text())
        self.assertIn(receipt["phase"], {"destroying", "destroyed"})
        self.assertNotIn(vm["vmid"], self.node.vms)

        self.pve.destroy([vm])
        self.assertFalse((self.state / f"{vm['vmid']}.json").exists())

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

    def test_audit_enabled_deploy_reads_router_credentials(self):
        config = {
            **self.config,
            "audit_collector": {
                "enabled": True,
                "export_dir": "/root/forcad-audit-export",
                "listen_port": 6514,
                "retention_days": 7,
                "max_size_gb": 50,
            },
        }
        settings = config["proxmox"]
        vms = machines(config)
        pve = proxmox.Proxmox(
            settings,
            self.runtime,
            self.state,
            "pve",
            self.node,
            audit_collector=config["audit_collector"],
        )
        self.own_router(pve, vms[0])

        with patch.object(
            proxmox, "read_guest_file", side_effect=[_AUDIT_CA, _AUDIT_CERT, _AUDIT_KEY]
        ) as read_guest_file, patch.object(proxmox, "configure") as configure:
            pve.apply([vms[3]], ["ssh-ed25519 test"])

        self.assertEqual(read_guest_file.call_count, 3)
        self.assertTrue(configure.call_args.args[0]["audit"]["enabled"])

    def test_enabled_audit_rejects_empty_export_dir_at_cli_boundary(self):
        config = {
            "audit_collector": {
                "enabled": True,
                "export_dir": "",
            }
        }
        with self.assertRaisesRegex(ValueError, "export_dir"):
            provisioning_main._validate_audit_config(config)

    def test_vulnbox_audit_does_not_read_credentials_from_unowned_router(self):
        config = {
            **self.config,
            "audit_collector": {
                "enabled": True,
                "export_dir": "/root/forcad-audit-export",
                "listen_port": 6514,
                "retention_days": 7,
                "max_size_gb": 50,
            },
        }
        vms = machines(config)
        pve = proxmox.Proxmox(
            config["proxmox"],
            self.runtime,
            self.state,
            "pve",
            self.node,
            audit_collector=config["audit_collector"],
        )
        self.node.vms[vms[0]["vmid"]] = {
            "name": vms[0]["name"],
            "description": "foreign-router",
            "status": "running",
        }

        with patch.object(
            proxmox,
            "read_guest_file",
            side_effect=[_AUDIT_CA, _AUDIT_CERT, _AUDIT_KEY],
        ) as read_guest_file:
            with self.assertRaisesRegex(RuntimeError, "ownership"):
                pve.apply([vms[3]], ["ssh-ed25519 test"])

        read_guest_file.assert_not_called()

    def test_audit_user_snippet_is_removed_after_bootstrap(self):
        config = {
            **self.config,
            "audit_collector": {
                "enabled": True,
                "export_dir": "/root/forcad-audit-export",
                "listen_port": 6514,
                "retention_days": 7,
                "max_size_gb": 50,
            },
        }
        vms = machines(config)
        pve = proxmox.Proxmox(
            config["proxmox"],
            self.runtime,
            self.state,
            "pve",
            self.node,
            audit_collector=config["audit_collector"],
        )
        self.own_router(pve, vms[0])

        with (
            patch.object(
                proxmox,
                "read_guest_file",
                side_effect=[_AUDIT_CA, _AUDIT_CERT, _AUDIT_KEY],
            ),
            patch.object(proxmox, "configure"),
        ):
            pve.apply([vms[3]], ["ssh-ed25519 test"])

        snippets = list(self.node.path.glob("*.yaml"))
        self.assertEqual(len(snippets), 1)
        self.assertNotIn(_AUDIT_KEY, snippets[0].read_bytes())

    def test_audit_bootstrap_retry_keeps_cleanup_idempotent(self):
        config = {
            **self.config,
            "audit_collector": {
                "enabled": True,
                "export_dir": "/root/forcad-audit-export",
                "listen_port": 6514,
                "retention_days": 7,
                "max_size_gb": 50,
            },
        }
        vms = machines(config)
        pve = proxmox.Proxmox(
            config["proxmox"],
            self.runtime,
            self.state,
            "pve",
            self.node,
            audit_collector=config["audit_collector"],
        )
        self.own_router(pve, vms[0])

        with (
            patch.object(
                proxmox,
                "read_guest_file",
                side_effect=[
                    _AUDIT_CA,
                    _AUDIT_CERT,
                    _AUDIT_KEY,
                    _AUDIT_CA,
                    _AUDIT_CERT,
                    _AUDIT_KEY,
                ],
            ),
            patch.object(
                proxmox,
                "configure",
                side_effect=[RuntimeError("bootstrap interrupted"), None],
            ),
        ):
            with self.assertRaises(RuntimeError):
                pve.apply([vms[3]], ["ssh-ed25519 test"])
            pve.apply([vms[3]], ["ssh-ed25519 test"])

        self.assertEqual(len(list(self.node.path.glob("*.yaml"))), 1)

    def test_audit_enabled_configured_clone_reloads_credentials_before_guest_configure(
        self,
    ):
        config = {
            **self.config,
            "audit_collector": {
                "enabled": True,
                "export_dir": "/root/forcad-audit-export",
                "listen_port": 6514,
                "retention_days": 7,
                "max_size_gb": 50,
            },
        }
        settings = {
            **config["proxmox"],
            "audit_collector": config["audit_collector"],
        }
        vm = machines(config)[3]
        pve = proxmox.Proxmox(settings, self.runtime, self.state, "pve", self.node)
        self.own_router(pve)
        keys = ["ssh-ed25519 test"]
        marker = "forcad-partial"
        proxmox._save(
            pve._path(vm),
            {
                "role": vm["role"],
                "name": vm["name"],
                "phase": "configured",
                "marker": marker,
                "fingerprint": pve._fingerprint(vm, keys),
                "snippets": {},
            },
        )
        row = {
            "name": vm["name"],
            "description": marker,
            "status": "running",
        }
        self.node.vms[vm["vmid"]] = row

        with patch.object(
            proxmox, "read_guest_file", side_effect=[_AUDIT_CA, _AUDIT_CERT, _AUDIT_KEY]
        ) as read_guest_file, patch.object(proxmox, "configure") as configure:
            pve._deploy(vm, keys, pve._fingerprint(vm, keys), row)

        self.assertEqual(read_guest_file.call_count, 3)
        self.assertTrue(configure.call_args.args[0]["audit"]["enabled"])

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
