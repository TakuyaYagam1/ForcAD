"""Bound the Docker Hub mirror without mounting over the host's data."""

import os
import pwd
import stat
import subprocess
import tempfile
from pathlib import Path

from hostlib.common import regular

IMAGE = Path("/var/lib/forcad-registry/cache.raw")
MOUNT = "/var/lib/docker-registry"
DROP_IN = "/etc/systemd/system/docker-registry.service.d/forcad-cache.conf"
UNIT = f"""[Unit]
RequiresMountsFor={IMAGE.parent}

[Service]
MountImages={IMAGE}:{MOUNT}:rw,nodev,nosuid,noexec
ExecStartPre=/usr/bin/mountpoint -q {MOUNT}
""".encode()


def prepare_image(path, max_size_gb, uid, gid):
    """Publish a new sparse filesystem only after mkfs succeeds. Never resize live data."""
    if type(max_size_gb) is not int or not 1 <= max_size_gb <= 16384:
        raise ValueError("Invalid registry max_size_gb")
    size = max_size_gb * 1_000_000_000
    regular(path)
    path.parent.mkdir(mode=0o700, exist_ok=True)
    parent = path.parent.stat()
    if parent.st_uid != os.geteuid() or parent.st_mode & 0o022:
        raise ValueError(f"Unsafe registry cache directory: {path.parent}")
    if path.exists():
        info = path.stat()
        if (
            not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or info.st_uid != os.geteuid() or info.st_mode & 0o077
        ):
            raise ValueError(f"Unsafe registry cache image: {path}")
        if info.st_size != size:
            raise ValueError(
                f"{path} does not match router.registry.max_size_gb={max_size_gb}; "
                "disable the mirror and move the old image aside before changing size"
            )
        return

    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".cache-") as image:
        image.truncate(size)
        subprocess.run(
            ["mkfs.ext4", "-q", "-m", "0", "-E", f"root_owner={uid}:{gid}", image.name],
            check=True,
        )
        os.fsync(image.fileno())
        os.link(image.name, path)


def prepare(max_size_gb):
    account = pwd.getpwnam("docker-registry")
    prepare_image(IMAGE, max_size_gb, account.pw_uid, account.pw_gid)
