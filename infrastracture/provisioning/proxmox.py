"""Single-node Proxmox lifecycle. A VMID or a display name never proves ownership."""

import hashlib
import json
import os
import secrets
import stat
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from .guest import GuestProvisioningError, configure, read_guest_file
from .profiles import cloud_init
from .template import TEMPLATE_INPUTS, create_template, template_phase


def command(*args, data=None, timeout=120):
    result = subprocess.run(
        args, input=data, capture_output=True, check=True, timeout=timeout
    )
    return result.stdout.decode()


def _save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(json.dumps(data, sort_keys=True).encode())
            stream.flush()
            os.fsync(stream.fileno())
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def _private_file(path, data):
    # Never overwrite an existing snippet or follow a replaced path on retry.
    if path.is_symlink():
        raise ValueError(f"Refusing symlink: {path}")
    if path.exists():
        info = path.stat()
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_mode & 0o077
            or info.st_uid != os.geteuid()
            or path.read_bytes() != data
        ):
            raise ValueError(f"Existing private file differs: {path}")
        return
    with tempfile.NamedTemporaryFile(dir=path.parent) as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
        os.link(stream.name, path)


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def _network(nic):
    value = f"virtio={nic['mac']},bridge={nic['bridge']}"
    if nic["tag"] is not None:
        value += f",tag={nic['tag']}"
    if nic["trunks"]:
        value += ",trunks=" + ";".join(map(str, nic["trunks"]))
    return value


class Proxmox:
    def __init__(
        self, settings, runtime, state, node, run=command, audit_collector=None
    ):
        self.settings = settings
        self.runtime = runtime
        self.state = state
        self.node = node
        self.run = run
        self.audit_collector = (
            settings.get("audit_collector")
            if audit_collector is None
            else audit_collector
        )
        self.template = {
            "role": "template",
            "vmid": settings["template_id"],
            "name": "forcad-debian13",
            "image_sha512": settings["image_sha512"],
            "customization": {
                path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                for path in TEMPLATE_INPUTS
            },
            "storage": settings["storage"],
        }

    def _get(self, resource, *args):
        return json.loads(
            self.run("pvesh", "get", resource, *args, "--output-format", "json")
        )

    def _inventory(self):
        return {
            int(vm["vmid"]): vm
            for vm in self._get("/cluster/resources", "--type", "vm")
        }

    def _path(self, vm):
        return self.state / f"{vm['vmid']}.json"

    def _record(self, vm):
        path = self._path(vm)
        return json.loads(path.read_text()) if path.exists() else None

    def _owned(self, vm, row, record):
        vmid = vm["vmid"]
        if not record or row["type"] != "qemu" or row["node"] != self.node:
            raise ValueError(
                f"VMID {vmid}: occupied or on another node; ownership not established"
            )
        if vm["role"] == "template" and row["status"] != "stopped":
            raise ValueError(f"VMID {vmid}: template must be stopped")
        return self._config_phase(vm, record)

    @staticmethod
    def _parse_config(value):
        if not isinstance(value, str):
            return None
        parts = value.split(",")
        if not parts or "=" not in parts[0]:
            return None
        first_key, first_value = parts[0].split("=", 1)
        options = {"model": first_key, "value": first_value}
        for part in parts[1:]:
            if "=" not in part:
                return None
            key, item = part.split("=", 1)
            if not key or key in options:
                return None
            options[key] = item
        return options

    @staticmethod
    def _volume(value):
        if not isinstance(value, str):
            return None
        return value.split(",", 1)[0].removeprefix("file=")

    def _validate_guest_config(self, vm, cfg, record):
        vmid = vm["vmid"]
        if cfg.get("cores") != vm["cores"] or cfg.get("memory") != vm["memory_mb"]:
            raise ValueError(f"VMID {vmid}: live resource configuration differs")
        expected_nics = {f"net{index}" for index in range(len(vm["nics"]))}
        actual_nics = {
            key for key in cfg if key.startswith("net") and key[3:].isdigit()
        }
        if actual_nics != expected_nics:
            raise ValueError(f"VMID {vmid}: live network configuration differs")
        for index, nic in enumerate(vm["nics"]):
            actual = self._parse_config(cfg.get(f"net{index}"))
            expected = self._parse_config(_network(nic))
            if actual != expected:
                raise ValueError(f"VMID {vmid}: live network configuration differs")
        disk = cfg.get("scsi0")
        actual_volume = self._volume(disk)
        expected_volume = record.get("disk_volume")
        if (
            not isinstance(expected_volume, str)
            or actual_volume != expected_volume
            or not actual_volume.startswith(f"{self.settings['storage']}:")
            or f"size={vm['disk_gb']}G" not in disk.split(",")[1:]
        ):
            raise ValueError(f"VMID {vmid}: live disk configuration differs")
        cloudinit = cfg.get("ide2")
        if (
            not isinstance(cloudinit, str)
            or not cloudinit.startswith(f"{self.settings['storage']}:")
            or "cloudinit" not in cloudinit.split(",", 1)[0].rsplit(":", 1)[-1]
        ):
            raise ValueError(f"VMID {vmid}: live cloud-init drive is invalid")
        snippets = record.get("snippets")
        expected_snippets = {
            f"{self.settings['snippet_storage']}:snippets/"
            + record["marker"]
            + f"-{kind}.yaml"
            for kind in ("user", "network")
        }
        if not isinstance(snippets, dict) or set(snippets) != expected_snippets:
            raise ValueError(f"VMID {vmid}: cloud-init snippet receipt is invalid")
        expected_custom = ",".join(
            f"{kind}={self.settings['snippet_storage']}:snippets/"
            f"{record['marker']}-{kind}.yaml"
            for kind in ("user", "network")
        )
        if cfg.get("cicustom") != expected_custom:
            raise ValueError(f"VMID {vmid}: cloud-init customization is invalid")
        private = record.get("private_snippet")
        if private is not None and (
            not isinstance(private, dict) or private.get("cleanup") != "done"
        ):
            raise ValueError(f"VMID {vmid}: private cloud-init snippet is not cleaned")
        private_volume = private.get("volume") if private else None
        for kind in ("user", "network"):
            volume = (
                f"{self.settings['snippet_storage']}:snippets/"
                f"{record['marker']}-{kind}.yaml"
            )
            path = Path(self.run("pvesm", "path", volume).strip())
            filename = volume.rsplit("/", 1)[-1]
            if (
                not path.is_absolute()
                or path.name != filename
                or path.is_symlink()
                or path.parent.is_symlink()
            ):
                raise ValueError(f"VMID {vmid}: cloud-init snippet path is invalid")
            parent = path.parent.stat(follow_symlinks=False)
            if (
                not stat.S_ISDIR(parent.st_mode)
                or parent.st_uid != os.geteuid()
                or stat.S_IMODE(parent.st_mode) & 0o077
            ):
                raise ValueError(
                    f"VMID {vmid}: cloud-init snippet directory is not private"
                )
            if volume == private_volume and private["cleanup"] == "done":
                if path.exists():
                    raise ValueError(
                        f"VMID {vmid}: private cloud-init snippet is not cleaned"
                    )
                continue
            if not path.exists():
                raise ValueError(f"VMID {vmid}: cloud-init snippet is missing")
            info = path.stat(follow_symlinks=False)
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) & 0o077
                or hashlib.sha256(path.read_bytes()).hexdigest() != snippets[volume]
            ):
                raise ValueError(f"VMID {vmid}: cloud-init snippet is invalid")

    def _config_phase(self, vm, record):
        vmid = vm["vmid"]
        cfg = self._get(f"/nodes/{self.node}/qemu/{vmid}/config")
        if (
            cfg.get("description", "").strip() != record["marker"]
            or cfg.get("name") != vm["name"]
            or record["name"] != vm["name"]
            or record["role"] != vm["role"]
        ):
            raise ValueError(f"VMID {vmid}: ownership does not match local state")
        if cfg.get("lock"):
            raise ValueError(f"VMID {vmid}: locked by Proxmox")
        if vm["role"] == "template":
            phase = template_phase(self.settings, cfg, record["phase"])
            if "scsi0" not in cfg:
                return phase
            storage = f"/nodes/{self.node}/storage/{self.settings['storage']}"
            disk = cfg["scsi0"].partition(",")[0].removeprefix("file=")
            volumes = self._get(
                f"{storage}/content", "--content", "images", "--vmid", str(vmid)
            )
            if not any(item["volid"] == disk for item in volumes):
                raise ValueError(
                    f"VMID {vmid}: scsi0 volume missing from storage; inspect before retrying"
                )
            # Classic LVM supports full copies only and never renames vm-* to base-*.
            if (
                phase == "convert-disk"
                and self._get(f"{storage}/status")["type"] == "lvm"
            ):
                return "ready"
            return phase
        if cfg.get("template"):
            raise ValueError(f"VMID {vmid}: unexpected template instead of a guest")
        if record["phase"] == "ready":
            self._validate_guest_config(vm, cfg, record)
        return record["phase"]

    def _preflight(self, vms):
        for content, key in [("images", "storage"), ("snippets", "snippet_storage")]:
            results = self.run("pvesm", "status", "--content", content).splitlines()
            if not any(
                len(f) >= 3 and f[0] == self.settings[key] and f[2] == "active"
                for f in map(str.split, results)
            ):
                raise ValueError(
                    f"{self.settings[key]}: no active storage for {content}"
                )
        if vms:
            bridges = {
                row["iface"]: row
                for row in self._get(f"/nodes/{self.node}/network")
                if row.get("type") == "bridge"
            }
            for vm in vms:
                for nic in vm["nics"]:
                    bridge = nic["bridge"]
                    if bridge not in bridges or not int(
                        bridges[bridge].get("active", 1)
                    ):
                        raise ValueError(f"{bridge}: missing or inactive Linux bridge")
                    if (nic["tag"] or nic["trunks"]) and not int(
                        bridges[bridge].get("bridge_vlan_aware", 0)
                    ):
                        raise ValueError(f"{bridge}: team bridge must be VLAN-aware")

    def _check_clone_modes(self, vms, inventory):
        # The storage's content types do not tell us whether this particular
        # template can be cloned. Check all requested modes before the first VM.
        modes = {vm["clone_mode"] for vm in vms if vm["vmid"] not in inventory}
        vmid = self.template["vmid"]
        for mode in sorted(modes):
            feature = "clone" if mode == "linked" else "copy"
            result = self._get(
                f"/nodes/{self.node}/qemu/{vmid}/feature", "--feature", feature
            )
            if result.get("hasFeature") not in (True, 1):
                raise ValueError(
                    f"Template {vmid}: {mode} clone unsupported (missing {feature} feature)"
                )

    def _check_router_ownership(self):
        router = {
            "role": "router",
            "vmid": self.settings["router"]["vmid"],
            "name": "forcad-router",
        }
        inventory = self._inventory()
        row = inventory.get(router["vmid"])
        record = self._record(router)
        if row is None:
            raise ValueError(
                f"Router VMID {router['vmid']}: ownership not established"
            )
        if not record or record.get("phase") != "ready":
            raise ValueError(
                f"Router VMID {router['vmid']}: configured running ownership is required"
            )
        # The audit path has only the router identity contract, not its rendered
        # NIC and cloud-init data. Still re-check ownership and lock state.
        self._config_phase(router, {**record, "phase": "configured"})
        if row.get("status") != "running":
            raise ValueError(
                f"Router VMID {router['vmid']}: configured running ownership is required"
            )

    def _audit_profile(self, vm):
        identity = vm.get("audit_identity")
        if not identity:
            return None
        audit = self.audit_collector
        if not isinstance(audit, dict):
            raise ValueError("Audit collector configuration is unavailable")
        export_dir = audit.get("export_dir")
        if not isinstance(export_dir, str) or not export_dir.rstrip("/"):
            raise ValueError("audit_collector.export_dir must not be empty")
        base = export_dir.rstrip("/")
        self._check_router_ownership()
        router_vmid = self.settings["router"]["vmid"]
        try:
            ca = read_guest_file(router_vmid, f"{base}/ca.pem", self.run)
            cert = read_guest_file(
                router_vmid,
                f"{base}/clients/{identity['client_name']}/client.crt",
                self.run,
            )
            key = read_guest_file(
                router_vmid,
                f"{base}/clients/{identity['client_name']}/client.key",
                self.run,
            )
        except GuestProvisioningError as error:
            raise ValueError(
                f"Audit credentials unavailable for {vm['name']}: {error}"
            ) from None
        try:
            return {
                "enabled": True,
                "collector_gateway": identity["collector_gateway"],
                "listen_port": identity["listen_port"],
                "client_name": identity["client_name"],
                "ca_pem": ca.decode("utf-8"),
                "client_cert": cert.decode("utf-8"),
                "client_key": key.decode("utf-8"),
            }
        except UnicodeDecodeError:
            raise ValueError(f"Audit credentials for {vm['name']} are not UTF-8 PEM") from None

    def _fingerprint(self, vm, keys):
        if vm["role"] == "template":
            return _digest(vm)
        archive = None
        if vm["role"] != "vulnbox":
            path = self.runtime / (vm["role"] + ".tar.gz")
            if path.is_symlink() or not path.is_file():
                raise ValueError(f"Missing regular role archive: {path}")
            with path.open("rb") as stream:
                archive = hashlib.file_digest(stream, "sha256").hexdigest()
        return _digest(
            [
                vm,
                keys,
                archive,
                self.template,
                self.settings["snippet_storage"],
            ]
        )

    def _check(self, vm, inventory, fingerprint):
        record = self._record(vm)
        row = inventory.get(vm["vmid"])
        if not row:
            if record and not self._empty_reservation(vm, record):
                raise ValueError(
                    f"VMID {vm['vmid']}: recorded VM missing; check local state"
                )
            return "reserved"
        phase = self._owned(vm, row, record)
        if record["fingerprint"] != fingerprint:
            if vm["role"] == "template":
                raise ValueError(
                    f"Template {vm['vmid']}: inputs changed; use a new template_id "
                    "for a new deployment or reuse the original template inputs"
                )
            raise ValueError(
                f"VMID {vm['vmid']}: inputs changed; refusing to reconfigure a provisioned VM"
            )
        if vm["role"] != "template" and phase == "ready" and row["status"] != "running":
            raise ValueError(
                f"VMID {vm['vmid']} is provisioned but stopped; start it explicitly"
            )
        if phase in ("reserved", "cloned") and row["status"] != "stopped":
            raise ValueError(
                f"VMID {vm['vmid']}: incomplete VM must be stopped before setup"
            )
        return phase

    def _empty_reservation(self, vm, record):
        return (
            record["phase"] == "reserved"
            and record["role"] == vm["role"]
            and record["name"] == vm["name"]
            and not record.get("snippets")
            and not (self.state / f"{vm['vmid']}.password").exists()
        )

    def _reserve(self, vm, fingerprint):
        record = self._record(vm)
        # _check permits changed inputs only for an empty reservation whose
        # VMID is absent. Never change the marker of an existing VM.
        if not record or record["fingerprint"] != fingerprint:
            record = {
                "role": vm["role"],
                "name": vm["name"],
                "phase": "reserved",
                "marker": "forcad-" + secrets.token_hex(16),
                "fingerprint": fingerprint,
            }
            _save(self._path(vm), record)
        return record

    def _phase(self, vm, record, phase):
        record["phase"] = phase
        _save(self._path(vm), record)

    def _snippets(self, vm, record, keys):
        password_hash = None
        if vm.get("kind") == "player":
            password = self.state / f"{vm['vmid']}.password"
            if not password.exists():
                _private_file(password, (secrets.token_urlsafe(18) + "\n").encode())
            if password.is_symlink() or password.stat().st_mode & 0o077:
                raise ValueError(f"Unsafe password file: {password}")
            salt = record["marker"][-16:]
            password_hash = self.run(
                "openssl",
                "passwd",
                "-6",
                "-salt",
                salt,
                "-stdin",
                data=password.read_bytes(),
            ).strip()
        user, network = cloud_init(vm, keys, password_hash)
        snippets = []
        record["snippets"] = {}
        for kind, body in [("user", user), ("network", network)]:
            filename = f"{record['marker']}-{kind}.yaml"
            volume = f"{self.settings['snippet_storage']}:snippets/{filename}"
            path = Path(self.run("pvesm", "path", volume).strip())
            if not path.is_absolute() or path.name != filename:
                raise ValueError("Unexpected snippets volume path")
            if path.parent.is_symlink():
                raise ValueError("Snippet storage directory must not be a symlink")
            path.parent.mkdir(mode=0o700, exist_ok=True)
            info = path.parent.stat(follow_symlinks=False)
            if (
                not stat.S_ISDIR(info.st_mode)
                or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) & 0o077
            ):
                raise ValueError("Snippet storage directory is not private")
            _private_file(path, body.encode())
            record["snippets"][volume] = hashlib.sha256(body.encode()).hexdigest()
            if kind == "user" and vm.get("audit") is not None:
                record["private_snippet"] = {
                    "volume": volume,
                    "digest": record["snippets"][volume],
                    "cleanup": "pending",
                }
            snippets.append(f"{kind}={volume}")
        _save(self._path(vm), record)
        return ",".join(snippets)

    def _cleanup_private_snippet(self, vm, record):
        private = record.get("private_snippet")
        if private is None:
            return
        if not isinstance(private, dict):
            raise ValueError("Invalid private snippet receipt")
        volume = private.get("volume")
        digest = private.get("digest")
        cleanup = private.get("cleanup")
        if (
            not isinstance(volume, str)
            or not isinstance(digest, str)
            or cleanup not in {None, "pending", "done"}
        ):
            raise ValueError("Invalid private snippet receipt")
        if cleanup != "done":
            private["cleanup"] = "pending"
            _save(self._path(vm), record)
        path = Path(self.run("pvesm", "path", volume).strip())
        filename = volume.rsplit("/", 1)[-1]
        if not path.is_absolute() or path.name != filename:
            raise ValueError("Unexpected private snippet path")
        if path.is_symlink():
            raise ValueError("Refusing symlink private snippet")
        if path.exists():
            info = path.stat()
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.geteuid()
                or info.st_mode & 0o077
                or hashlib.sha256(path.read_bytes()).hexdigest() != digest
            ):
                raise ValueError("Modified private snippet; refusing removal")
            path.unlink()
        private["cleanup"] = "done"
        _save(self._path(vm), record)

    def _deploy(self, vm, keys, fingerprint, row):
        record = self._reserve(vm, fingerprint)
        vmid = str(vm["vmid"])
        if record["phase"] == "ready":
            print(f"{vmid} {vm['name']}: already provisioned")
            return
        print(f"{vmid} {vm['name']}: {record['phase']}", flush=True)
        if not row:
            full = vm["clone_mode"] == "full"
            self.run(
                "qm",
                "clone",
                str(self.template["vmid"]),
                vmid,
                "--name",
                vm["name"],
                "--description",
                record["marker"],
                "--full",
                "1" if full else "0",
                *(["--storage", self.settings["storage"]] if full else []),
                timeout=1800,
            )
        if record["phase"] == "reserved":
            self._phase(vm, record, "cloned")
        deploy_vm = vm
        audit_profile = self._audit_profile(vm)
        if audit_profile is not None:
            deploy_vm = {**vm, "audit": audit_profile}
        if record["phase"] == "cloned":
            snippets = self._snippets(deploy_vm, record, keys)
            args = [
                "--cores",
                str(vm["cores"]),
                "--memory",
                str(vm["memory_mb"]),
                "--cicustom",
                snippets,
            ]
            for index, nic in enumerate(vm["nics"]):
                args.extend([f"--net{index}", _network(nic)])
            self.run("qm", "set", vmid, *args)
            # A previous invocation may have resized successfully before losing
            # contact with the node. PVE rejects a second resize to the same size.
            desired_size = f"{vm['disk_gb']}G"
            config = self._get(f"/nodes/{self.node}/qemu/{vmid}/config")
            disk_volume = self._volume(config.get("scsi0"))
            if not isinstance(disk_volume, str) or not disk_volume.startswith(
                f"{self.settings['storage']}:"
            ):
                raise ValueError(f"VMID {vmid}: live disk configuration differs")
            record["disk_volume"] = disk_volume
            _save(self._path(vm), record)
            if f"size={desired_size}" not in config["scsi0"].split(","):
                self.run("qm", "disk", "resize", vmid, "scsi0", desired_size)
            self.run("qm", "cloudinit", "update", vmid)
            self._phase(vm, record, "configured")
        if not row or row["status"] == "stopped":
            self.run("qm", "start", vmid)
        configure(deploy_vm, self.runtime, self.run)
        self._cleanup_private_snippet(vm, record)
        self._phase(vm, record, "ready")
        print(f"{vmid} {vm['name']}: ready", flush=True)

    def apply(self, vms, keys):
        self._preflight(vms)
        inventory = self._inventory()
        template_hash = self._fingerprint(self.template, keys)
        phase = self._check(self.template, inventory, template_hash)
        fingerprints = {}
        for vm in vms:
            fingerprint = self._fingerprint(vm, keys)
            self._check(vm, inventory, fingerprint)
            fingerprints[vm["vmid"]] = fingerprint
        record = self._reserve(self.template, template_hash)
        if phase != "ready":
            create_template(
                self.settings,
                record["marker"],
                self.run,
                phase=phase,
                checkpoint=lambda step: self._phase(self.template, record, step),
            )
            if self._config_phase(self.template, record) != "ready":
                raise ValueError(
                    f"Template {self.template['vmid']}: scsi0 conversion incomplete; "
                    "check storage before cloning"
                )
        if record["phase"] != "ready":
            self._phase(self.template, record, "ready")
        self._check_clone_modes(vms, inventory)
        boxes = []
        for vm in vms:
            if vm["role"] == "vulnbox":
                boxes.append(vm)
            else:
                self._deploy(
                    vm, keys, fingerprints[vm["vmid"]], inventory.get(vm["vmid"])
                )
        failures = []
        with ThreadPoolExecutor(max_workers=self.settings["parallel"]) as pool:
            futures = {
                pool.submit(
                    self._deploy,
                    vm,
                    keys,
                    fingerprints[vm["vmid"]],
                    inventory.get(vm["vmid"]),
                ): vm
                for vm in boxes
            }
            for future in as_completed(futures):
                try:
                    future.result()
                except (
                    ValueError,
                    RuntimeError,
                    OSError,
                    subprocess.SubprocessError,
                ) as error:
                    failures.append(
                        f"{futures[future]['name']}: {failure_message(error)}"
                    )
        if failures:
            raise RuntimeError("; ".join(failures))

    def status(self, vms):
        inventory = self._inventory()
        complete = True
        for vm in [self.template, *vms]:
            row = inventory.get(vm["vmid"])
            record = self._record(vm)
            if row:
                phase = self._owned(vm, row, record)
            else:
                phase = record["phase"] if record else "not managed"
            status = row["status"] if row else "absent"
            print(vm["vmid"], vm["name"], status, phase)
            if (
                phase != "ready"
                or not row
                or (vm["role"] != "template" and status != "running")
            ):
                complete = False
        return complete

    def _destroy_cleanup(self, vm, record):
        journal = record.get("destroy_cleanup")
        if not isinstance(journal, dict):
            raise ValueError(f"VMID {vm['vmid']}: missing destroy cleanup journal")
        snippets = journal.get("snippets")
        if not isinstance(snippets, list):
            raise ValueError(f"VMID {vm['vmid']}: invalid destroy cleanup journal")
        for item in snippets:
            if not isinstance(item, dict):
                raise ValueError(f"VMID {vm['vmid']}: invalid destroy cleanup journal")
            if item.get("done"):
                continue
            volume = item.get("volume")
            digest = item.get("digest")
            if not isinstance(volume, str) or not isinstance(digest, str):
                raise ValueError(f"VMID {vm['vmid']}: invalid destroy cleanup journal")
            path = Path(self.run("pvesm", "path", volume).strip())
            filename = volume.rsplit("/", 1)[-1]
            if (
                not path.is_absolute()
                or path.name != filename
                or not filename.startswith(record["marker"] + "-")
            ):
                raise ValueError(f"VMID {vm['vmid']}: modified snippet; refusing removal")
            if path.is_symlink():
                raise ValueError(f"VMID {vm['vmid']}: refusing symlink snippet")
            if path.exists():
                info = path.stat(follow_symlinks=False)
                if (
                    not stat.S_ISREG(info.st_mode)
                    or info.st_uid != os.geteuid()
                    or info.st_mode & 0o077
                    or hashlib.sha256(path.read_bytes()).hexdigest() != digest
                ):
                    raise ValueError(
                        f"VMID {vm['vmid']}: modified snippet; refusing removal"
                    )
                path.unlink()
            item["done"] = True
            _save(self._path(vm), record)

        password = journal.get("password")
        if not isinstance(password, dict):
            raise ValueError(f"VMID {vm['vmid']}: invalid destroy cleanup journal")
        if not password.get("done"):
            path = self.state / f"{vm['vmid']}.password"
            if path.is_symlink():
                raise ValueError(f"VMID {vm['vmid']}: refusing symlink password")
            if path.exists():
                info = path.stat(follow_symlinks=False)
                if (
                    not stat.S_ISREG(info.st_mode)
                    or info.st_uid != os.geteuid()
                    or info.st_mode & 0o077
                ):
                    raise ValueError(f"VMID {vm['vmid']}: unsafe password file")
                path.unlink()
            password["done"] = True
            _save(self._path(vm), record)

        self._path(vm).unlink()

    def destroy(self, vms):
        inventory = self._inventory()
        selected = []
        reservations = []
        for vm in reversed(vms):
            vmid = vm["vmid"]
            row = inventory.get(vmid)
            record = self._record(vm)
            if not record and not row:
                continue
            if not row:
                if (
                    record
                    and record.get("phase") in {"destroying", "destroyed"}
                    and isinstance(record.get("destroy_cleanup"), dict)
                ):
                    selected.append((vm, record, False))
                    continue
                if record and self._empty_reservation(vm, record):
                    reservations.append(vm)
                    continue
                raise ValueError(f"VMID {vmid}: missing VM; inspect its receipt")
            self._owned(vm, row, record)
            if row["status"] != "stopped":
                raise ValueError(f"VMID {vmid}: must be stopped before removal")
            journal_snippets = []
            private = record.get("private_snippet")
            private_volume = private.get("volume") if isinstance(private, dict) else None
            private_cleanup = private.get("cleanup") if isinstance(private, dict) else None
            for volume, digest in record.get("snippets", {}).items():
                path = Path(self.run("pvesm", "path", volume).strip())
                if (
                    not path.is_absolute()
                    or path.is_symlink()
                    or not path.name.startswith(record["marker"] + "-")
                ):
                    raise ValueError(f"VMID {vmid}: modified snippet; refusing removal")
                if not path.exists():
                    if volume == private_volume and private_cleanup in {"pending", "done"}:
                        journal_snippets.append(
                            {"volume": volume, "digest": digest, "done": True}
                        )
                        continue
                    raise ValueError(f"VMID {vmid}: modified snippet; refusing removal")
                if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                    raise ValueError(f"VMID {vmid}: modified snippet; refusing removal")
                journal_snippets.append(
                    {"volume": volume, "digest": digest, "done": False}
                )
            selected.append(
                (
                    vm,
                    record,
                    True,
                    journal_snippets,
                )
            )
        if reservations:
            current = self._inventory()
            for vm in reservations:
                if vm["vmid"] in current:
                    raise ValueError(
                        f"VMID {vm['vmid']}: no longer free; retry removal"
                    )
            for vm in reservations:
                self._path(vm).unlink()
                print(f"{vm['vmid']} {vm['name']}: released unused reservation")
        for selected_item in selected:
            vm, record, has_vm, *journal = selected_item
            if has_vm:
                record["phase"] = "destroying"
                record["destroy_cleanup"] = {
                    "snippets": journal[0],
                    "password": {"done": False},
                }
                _save(self._path(vm), record)
                self.run("qm", "destroy", str(vm["vmid"]), timeout=600)
                record["phase"] = "destroyed"
                _save(self._path(vm), record)
            self._destroy_cleanup(vm, record)
            print(f"{vm['vmid']} {vm['name']}: removed")


def failure_message(error):
    # Guest command arguments and output can contain private installation data.
    if isinstance(error, subprocess.CalledProcessError):
        return f"{error.cmd[0]} failed with exit code {error.returncode}"
    if isinstance(error, subprocess.TimeoutExpired):
        return f"{error.cmd[0]} timed out"
    return str(error)
