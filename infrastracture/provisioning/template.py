"""Create the owned Debian 13 Proxmox template."""

import hashlib
import json
import re
import shutil
import tempfile
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlsplit

_TEMPLATE_NAME = "forcad-debian13"
_MAX_DISK_BYTES = 8 * 1024**3
_TEMPLATES = Path(__file__).with_name("templates")
TEMPLATE_INPUTS = (
    _TEMPLATES / "99-forcad-eni.cfg",
    _TEMPLATES / "customize-guest.sh",
    _TEMPLATES / "install-go.sh",
)


def validate_image(image: str) -> bool:
    """Validate an absolute local path or HTTPS URL; return whether it is remote."""
    if not isinstance(image, str) or not image:
        raise ValueError("image must be an absolute path or HTTPS URL")
    try:
        address = urlsplit(image)
        port = address.port
    except ValueError:
        raise ValueError("image must be an absolute path or HTTPS URL") from None

    if address.scheme:
        if (
            address.scheme != "https"
            or not address.hostname
            or address.username is not None
            or address.password is not None
            or address.query
            or address.fragment
            or port == 0
        ):
            raise ValueError(
                "image must be an HTTPS URL without credentials or query data"
            )
        return True

    if not Path(image).is_absolute():
        raise ValueError("local image path must be absolute")
    return False


def _image_digest(path):
    digest = hashlib.sha512()
    with path.open("rb") as image_file:
        for block in iter(lambda: image_file.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _stage_image(image, is_url, destination, run):
    if is_url:
        run(
            "curl",
            "--fail",
            "--location",
            "--silent",
            "--show-error",
            "--retry",
            "3",
            "--connect-timeout",
            "20",
            "--max-time",
            "1800",
            "--output",
            str(destination),
            image,
            timeout=1800,
        )
        if not destination.is_file():
            raise ValueError("image download did not produce a file")
        return

    source = Path(image)
    if not source.is_file():
        raise FileNotFoundError("local Debian image is not a regular file")
    shutil.copyfile(source, destination)


def _validate_qcow(path, run):
    output = run("qemu-img", "info", "--output=json", str(path), timeout=30)
    try:
        image_info = json.loads(output)
    except (TypeError, json.JSONDecodeError):
        raise ValueError("qemu-img returned invalid image metadata") from None

    if not isinstance(image_info, dict) or image_info.get("format") != "qcow2":
        raise ValueError("Debian image must be QCOW2")
    if image_info.get("backing-filename") or image_info.get("full-backing-filename"):
        raise ValueError("QCOW2 image must not use a backing file")

    virtual_size = image_info.get("virtual-size")
    if type(virtual_size) is not int or virtual_size <= 0:
        raise ValueError("QCOW2 image has an invalid virtual size")
    if virtual_size > _MAX_DISK_BYTES:
        raise ValueError("QCOW2 template disk must not exceed 8 GiB")


def template_phase(settings, config, recorded):
    """Recover a lost qm reply without replacing a disk or adopting extra devices."""
    vmid = settings["template_id"]
    phases = ("reserved", "created", "imported", "bootable")
    marked = bool(config.get("template"))
    base_disk = False
    unexpected = f"VMID {vmid}: unexpected template configuration"
    if recorded not in phases and not (marked and recorded == "ready"):
        raise ValueError(unexpected)
    for device, value in config.items():
        if not re.fullmatch(
            r"(?:ide|scsi|sata|virtio|unused|net|efidisk|tpmstate)\d+", device
        ):
            continue
        if device not in ("scsi0", "ide2"):
            raise ValueError(unexpected)
        volume = value.partition(",")[0].removeprefix("file=")
        storage, _, path = volume.partition(":")
        if device == "scsi0":
            base_disk = Path(path).name.startswith("base-")
            if base_disk and not marked:
                raise ValueError(unexpected)
            name = rf"{'base' if base_disk else 'vm'}-{vmid}-disk-\d+"
        else:
            name = f"vm-{vmid}-cloudinit"
        if storage != settings["storage"] or not re.fullmatch(
            rf"(?:{vmid}/)?{name}(?:\.(?:qcow2|raw|vmdk))?", path
        ):
            raise ValueError(unexpected)
    if "ide2" in config:
        if "scsi0" not in config or config.get("boot") != "order=scsi0":
            raise ValueError(unexpected)
        actual = "bootable"
    elif "scsi0" in config:
        actual = "imported"
    else:
        actual = "created"
    # qm records the template flag before converting the attached disks.
    if marked:
        if actual != "bootable":
            raise ValueError(unexpected)
        return "ready" if base_disk else "convert-disk"
    if phases.index(actual) < phases.index(recorded):
        raise ValueError(unexpected)
    return actual


def _import_disk(settings, description, run, phase, checkpoint):
    vmid = str(settings["template_id"])
    storage = settings["storage"]
    image = settings["image"]
    expected_digest = settings["image_sha512"].lower()
    is_url = image.lower().startswith("https://")

    with tempfile.TemporaryDirectory(prefix="forcad-template-") as temporary_directory:
        staged_image = Path(temporary_directory) / "debian-13.qcow2"
        _stage_image(image, is_url, staged_image, run)
        if _image_digest(staged_image) != expected_digest:
            raise ValueError("Debian image SHA-512 does not match image_sha512")

        _validate_qcow(staged_image, run)
        eni_config, guest_customizer, go_installer = TEMPLATE_INPUTS
        guest_customizer_path = "/root/forcad-customize-guest.sh"
        go_installer_path = "/root/forcad-install-go.sh"
        run(
            "virt-customize",
            "-a",
            str(staged_image),
            "--smp",
            "2",
            "--memsize",
            "2048",
            "--upload",
            f"{eni_config}:/etc/cloud/cloud.cfg.d/99-forcad-eni.cfg",
            "--upload",
            f"{guest_customizer}:{guest_customizer_path}",
            "--upload",
            f"{go_installer}:{go_installer_path}",
            "--run-command",
            f"bash {guest_customizer_path}",
            timeout=3600,
        )

        if phase == "reserved":
            run(
                "qm",
                "create",
                vmid,
                "--name",
                _TEMPLATE_NAME,
                "--description",
                description,
                "--ostype",
                "l26",
                "--machine",
                "q35",
                "--bios",
                "seabios",
                "--cpu",
                "host",
                "--scsihw",
                "virtio-scsi-single",
                "--agent",
                "enabled=1",
                "--serial0",
                "socket",
                "--vga",
                "serial0",
                "--citype",
                "nocloud",
                timeout=300,
            )
            if checkpoint:
                checkpoint("created")
        disk_spec = (
            f"{storage}:0,import-from={staged_image},discard=on,iothread=1,ssd=1"
        )
        run(
            "qm",
            "set",
            vmid,
            "--scsi0",
            disk_spec,
            timeout=300,
        )


def create_template(
    settings, description, run: Callable[..., str], *, phase="reserved", checkpoint=None
) -> None:
    """Resume at the last verified Proxmox operation, never reimport an attached disk."""
    vmid = str(settings["template_id"])
    if phase == "convert-disk":
        run("qm", "template", vmid, "--disk", "scsi0", timeout=300)
        return
    if phase in ("reserved", "created"):
        _import_disk(settings, description, run, phase, checkpoint)
        if checkpoint:
            checkpoint("imported")
        phase = "imported"
    if phase == "imported":
        run(
            "qm",
            "set",
            vmid,
            "--ide2",
            f"{settings['storage']}:cloudinit",
            "--boot",
            "order=scsi0",
            timeout=300,
        )
        if checkpoint:
            checkpoint("bootable")
    elif phase != "bootable":
        raise ValueError(f"VMID {vmid}: unknown template phase")
    run("qm", "template", vmid, timeout=300)
