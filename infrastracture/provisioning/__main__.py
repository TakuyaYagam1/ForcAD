"""Plan locally, then provision on the Proxmox node holding the role bundles."""

import argparse
import fcntl
import json
import os
import socket
import subprocess
import sys
from pathlib import Path

import render

from .inventory import ROLES, machines
from .proxmox import Proxmox, command, failure_message


def operator_keys(path):
    keys = []
    for line in Path(path).read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) < 2 or not parts[0].startswith(("ssh-", "ecdsa-", "sk-")):
            raise ValueError(
                "Expected bare OpenSSH public keys in proxmox.operator_keys_file"
            )
        key = " ".join(parts[:2])
        command("ssh-keygen", "-l", "-f", "-", data=(key + "\n").encode())
        keys.append(key)
    if not keys:
        raise ValueError("No organizer SSH public keys provided")
    return keys


def show_plan(settings, vms):
    count = f"{len(vms)} VM" if len(vms) == 1 else f"{len(vms)} VMs"
    print(f"Template {settings['template_id']} | {settings['storage']} | {count}")
    for vm in vms:
        print(
            f"{vm['vmid']} {vm['name']}  {vm['clone_mode']}  {vm['cores']} vCPU  {vm['memory_mb']} MiB  {vm['disk_gb']} GiB",
            vm.get("team", ""),
        )
        for nic in vm["nics"]:
            address = nic["address"] or "trunk " + ",".join(map(str, nic["trunks"]))
            tag = f" VLAN {nic['tag']}" if nic["tag"] else ""
            print(f"  {nic['name']} {nic['bridge']}{tag}  {address}")


def _check_runtime(config, runtime):
    snapshot = render.load_config(runtime / "settings.toml", require_assets=False)
    # Copy vs linked affects only qm clone, not the rendered role archives.
    # Existing guests still require an exact match against their own receipts.
    previous = snapshot["proxmox"]
    if previous["enabled"]:
        previous["clone_mode"] = config["proxmox"]["clone_mode"]
        current_box = config["proxmox"]["vulnbox"]
        previous["vulnbox"]["clone_mode"] = current_box["clone_mode"]
        previous["vulnbox"]["clone_modes"] = current_box["clone_modes"]
    if snapshot != config:
        raise ValueError(
            "settings.toml differs from the rendered runtime; check the deployment before continuing"
        )


def execute(args):
    config = render.load_config(args.config, require_assets=False)
    vms = machines(config)
    settings = config["proxmox"]
    if args.vmid is not None:
        vm = next((vm for vm in vms if vm["vmid"] == args.vmid), None)
        if vm is None:
            raise ValueError(f"Unknown VMID {args.vmid}")
        if args.role and vm["role"] != args.role:
            raise ValueError(f"VMID {args.vmid} has role {vm['role']}, not {args.role}")
        vms = [vm]
    elif args.role:
        vms = [vm for vm in vms if vm["role"] == args.role]
    if args.action == "plan":
        if args.json:
            print(json.dumps(vms, indent=2, ensure_ascii=False))
        else:
            show_plan(settings, vms)
        return 0

    deployment = settings["deployment"]
    if args.action == "destroy" and args.confirm != deployment:
        raise ValueError("Removal requires --confirm matching proxmox.deployment")
    if os.geteuid() != 0:
        raise ValueError("Run this operation as root on the Proxmox node")
    if args.action == "apply":
        _check_runtime(config, args.runtime)
    base = Path("/var/lib/forcad-provisioning")
    state = base / deployment
    for directory in (base, state):
        if args.action in ("template", "apply"):
            directory.mkdir(mode=0o700, exist_ok=True)
        if (
            directory.is_symlink()
            or not directory.is_dir()
            or directory.stat().st_uid
            or directory.stat().st_mode & 0o077
        ):
            raise ValueError(
                f"Expected private root-owned provisioning state at {directory}"
            )
    fd = os.open(base, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        pve = Proxmox(settings, args.runtime, state, socket.gethostname().split(".")[0])
        if args.action == "status":
            return 0 if pve.status(vms) else 1
        if args.action == "destroy":
            pve.destroy([pve.template, *vms] if args.include_template else vms)
        elif args.action == "template":
            pve.apply([], [])
        else:
            pve.apply(vms, operator_keys(settings["operator_keys_file"]))
    finally:
        os.close(fd)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=render.ROOT / "settings.toml")
    parser.add_argument("--runtime", type=Path, default=render.ROOT / "runtime")
    parser.set_defaults(role=None, vmid=None)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("template", help="create or reuse the managed Debian template")
    for action in ("plan", "apply", "status", "destroy"):
        sub = commands.add_parser(action)
        sub.add_argument("--role", choices=ROLES)
        if action in ("plan", "apply", "status"):
            sub.add_argument("--vmid", type=int)
        if action == "plan":
            sub.add_argument("--json", action="store_true")
        if action == "destroy":
            sub.add_argument("--confirm", required=True, metavar="DEPLOYMENT")
            sub.add_argument("--include-template", action="store_true")
    args = parser.parse_args()
    if args.action == "destroy" and args.include_template and args.role:
        parser.error("--include-template requires all roles")
    try:
        return execute(args)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Provisioning failed: {failure_message(error)}\n")


if __name__ == "__main__":
    os.umask(0o077)
    sys.exit(main())
