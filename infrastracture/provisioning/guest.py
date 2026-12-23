"""Configure a newly started Proxmox guest through the guest agent."""

import base64
import binascii
import hashlib
import ipaddress
import json
import os
import stat
import subprocess
import time
from pathlib import Path
from typing import BinaryIO, Callable

from .profiles import validate_audit

_CHUNK_SIZE = 512 * 1024
_MAX_CREDENTIAL_SIZE = 64 * 1024
_PING_ATTEMPTS = 60
_PING_INTERVAL = 1
_PING_TIMEOUT = 3
_GUEST_EXEC_TIMEOUT = 30
_GUEST_EXEC_CALL_TIMEOUT = 35
_GUEST_STATUS_TIMEOUT = 30
_CLOUD_INIT_TIMEOUT = 20 * 60
_INSTALL_TIMEOUT = 45 * 60
_ROLES = {"router", "vpn", "forcad", "vulnbox"}
_INSTALL_FLAGS = {"--network-metrics", "--game-metrics"}


class GuestProvisioningError(RuntimeError):
    """A guest did not reach or retain its requested provisioned state."""


_STATUS_SCRIPT = r"""set -eu
umask 077
role=$1
digest=$2
root=/var/lib/forcad-provisioning
if [ -L "$root" ]; then exit 40; fi
if [ -e "$root" ]; then
    [ -d "$root" ] || exit 41
    [ "$(stat -c '%u:%g:%a' -- "$root")" = 0:0:700 ] || exit 42
else
    mkdir -m 0700 -- "$root"
    chown 0:0 -- "$root"
fi
state="$root/$role.state"
if [ -L "$state" ]; then exit 43; fi
if [ -e "$state" ]; then
    [ -f "$state" ] || exit 44
    [ "$(stat -c '%u:%g:%a' -- "$state")" = 0:0:600 ] || exit 45
    IFS=' ' read -r phase recorded extra < "$state"
    [ -z "${extra:-}" ] || exit 46
    [ "$recorded" = "$digest" ] || exit 47
    [ "$phase" = installed ] || exit 48
    archive="$root/$role.tar.gz"
    bundle="$root/$role"
    log="$root/$role.install.log"
    [ ! -e "$root/$role.upload" ] && [ ! -L "$root/$role.upload" ] || exit 59
    [ -f "$archive" ] && [ ! -L "$archive" ] || exit 49
    [ "$(stat -c '%u:%g:%a' -- "$archive")" = 0:0:600 ] || exit 50
    actual=$(sha256sum -- "$archive")
    [ "${actual%% *}" = "$digest" ] || exit 51
    [ -d "$bundle" ] && [ ! -L "$bundle" ] || exit 52
    [ "$(stat -c '%u:%g:%a' -- "$bundle")" = 0:0:700 ] || exit 53
    [ -f "$bundle/install.sh" ] && [ ! -L "$bundle/install.sh" ] || exit 54
    [ -f "$bundle/test.sh" ] && [ ! -L "$bundle/test.sh" ] || exit 55
    [ -f "$log" ] && [ ! -L "$log" ] || exit 56
    [ "$(stat -c '%u:%g:%a' -- "$log")" = 0:0:600 ] || exit 57
    printf 'installed\n'
else
    bundle="$root/$role"
    log="$root/$role.install.log"
    [ ! -e "$bundle" ] && [ ! -L "$bundle" ] || exit 58
    [ ! -e "$log" ] && [ ! -L "$log" ] || exit 59
    printf 'new\n'
fi"""

_PREPARE_SCRIPT = r"""set -eu
umask 077
role=$1
digest=$2
root=/var/lib/forcad-provisioning
state="$root/$role.state"
archive="$root/$role.tar.gz"
upload="$root/$role.upload"
bundle="$root/$role"
[ -d "$root" ] && [ ! -L "$root" ]
[ "$(stat -c '%u:%g:%a' -- "$root")" = 0:0:700 ]
[ ! -e "$state" ] && [ ! -L "$state" ]
[ ! -e "$bundle" ] && [ ! -L "$bundle" ]
if [ -e "$archive" ] || [ -L "$archive" ]; then
    [ -f "$archive" ] && [ ! -L "$archive" ]
    [ "$(stat -c '%u:%g:%a' -- "$archive")" = 0:0:600 ]
    [ ! -e "$upload" ] && [ ! -L "$upload" ]
    actual=$(sha256sum -- "$archive")
    [ "${actual%% *}" = "$digest" ]
    printf 'reuse\n'
    exit 0
fi
if [ -e "$upload" ] || [ -L "$upload" ]; then
    [ -f "$upload" ] && [ ! -L "$upload" ]
    [ "$(stat -c '%u:%g:%a' -- "$upload")" = 0:0:600 ]
    : > "$upload"
else
    : > "$upload"
    chmod 0600 -- "$upload"
    chown 0:0 -- "$upload"
fi
printf 'upload\n'"""

_APPEND_SCRIPT = r"""set -eu
role=$1
root=/var/lib/forcad-provisioning
upload="$root/$role.upload"
[ -d "$root" ] && [ ! -L "$root" ]
[ "$(stat -c '%u:%g:%a' -- "$root")" = 0:0:700 ]
[ -f "$upload" ] && [ ! -L "$upload" ]
[ "$(stat -c '%u:%g:%a' -- "$upload")" = 0:0:600 ]
cat >> "$upload" """

_VERIFY_SCRIPT = r"""set -eu
role=$1
digest=$2
root=/var/lib/forcad-provisioning
state="$root/$role.state"
upload="$root/$role.upload"
archive="$root/$role.tar.gz"
bundle="$root/$role"
[ -d "$root" ] && [ ! -L "$root" ]
[ "$(stat -c '%u:%g:%a' -- "$root")" = 0:0:700 ]
[ ! -e "$state" ] && [ ! -L "$state" ]
[ ! -e "$bundle" ] && [ ! -L "$bundle" ]
if [ -e "$archive" ] || [ -L "$archive" ]; then
    [ -f "$archive" ] && [ ! -L "$archive" ]
    [ "$(stat -c '%u:%g:%a' -- "$archive")" = 0:0:600 ]
    [ ! -e "$upload" ] && [ ! -L "$upload" ]
    actual=$(sha256sum -- "$archive")
    [ "${actual%% *}" = "$digest" ]
else
    [ -f "$upload" ] && [ ! -L "$upload" ]
    [ "$(stat -c '%u:%g:%a' -- "$upload")" = 0:0:600 ]
    actual=$(sha256sum -- "$upload")
    [ "${actual%% *}" = "$digest" ]
    mv -- "$upload" "$archive"
fi
printf 'verified\n'"""

_INSTALL_SCRIPT = r"""set -eu
umask 077
role=$1
digest=$2
shift 2
root=/var/lib/forcad-provisioning
state="$root/$role.state"
archive="$root/$role.tar.gz"
bundle="$root/$role"
log="$root/$role.install.log"
[ -d "$root" ] && [ ! -L "$root" ]
[ "$(stat -c '%u:%g:%a' -- "$root")" = 0:0:700 ]
[ ! -e "$state" ] && [ ! -L "$state" ]
[ -f "$archive" ] && [ ! -L "$archive" ]
[ "$(stat -c '%u:%g:%a' -- "$archive")" = 0:0:600 ]
[ ! -e "$bundle" ] && [ ! -L "$bundle" ]
[ ! -e "$log" ] && [ ! -L "$log" ]
actual=$(sha256sum -- "$archive")
[ "${actual%% *}" = "$digest" ]
printf 'installing %s\n' "$digest" > "$state"
chmod 0600 -- "$state"
chown 0:0 -- "$state"
: > "$log"
chmod 0600 -- "$log"
chown 0:0 -- "$log"
tar --no-same-owner --no-same-permissions -xzf "$archive" -C "$root"
[ -d "$bundle" ] && [ ! -L "$bundle" ]
[ "$(stat -c '%u:%g:%a' -- "$bundle")" = 0:0:700 ]
[ -f "$bundle/install.sh" ] && [ ! -L "$bundle/install.sh" ]
[ -f "$bundle/test.sh" ] && [ ! -L "$bundle/test.sh" ]
(
    cd -- "$bundle"
    # Run apt and system service installers with the normal root umask.
    # The bundle directory and log above remain private to root.
    umask 022
    bash install.sh "$@" >> "$log" 2>&1
)
printf 'installed %s\n' "$digest" > "$state"
chmod 0600 -- "$state"
chown 0:0 -- "$state"
"""

_GUEST_RUNTIME_CHECK_SCRIPT = r"""set -eu
role=$1
command -v python3 >/dev/null 2>&1 || exit 11
command -v go >/dev/null 2>&1 || exit 12
command -v git >/dev/null 2>&1 || exit 13
command -v make >/dev/null 2>&1 || exit 14
command -v diff >/dev/null 2>&1 || exit 15
command -v infocmp >/dev/null 2>&1 || exit 16
command -v nvim >/dev/null 2>&1 || exit 17
go version >/dev/null 2>&1 || exit 18
infocmp xterm-kitty >/dev/null 2>&1 || exit 19
systemctl is-active --quiet ssh.service >/dev/null 2>&1 || exit 20
if [ "$role" = vulnbox ]; then
    command -v docker >/dev/null 2>&1 || exit 21
    docker info >/dev/null 2>&1 || exit 22
    docker compose version >/dev/null 2>&1 || exit 23
    docker buildx version >/dev/null 2>&1 || exit 24
fi"""

_READ_FILE_SCRIPT = r"""set -eu
path=$1
max_size=$2
[ -f "$path" ] && [ ! -L "$path" ]
[ "$(stat -c '%u:%g' -- "$path")" = 0:0 ]
size=$(stat -c '%s' -- "$path")
[ "$size" -le "$max_size" ]
base64 --wrap=0 -- "$path"
"""


_RUNTIME_CHECK_FAILURES = {
    11: "required Python interpreter 'python3' is missing",
    12: "required Go command 'go' is missing",
    13: "required Git command 'git' is missing",
    14: "required Make command 'make' is missing",
    15: "required command 'diff' is missing",
    16: "required command 'infocmp' is missing",
    17: "required Neovim command 'nvim' is missing",
    18: "Go version check failed",
    19: "xterm-kitty terminfo entry is missing",
    20: "ssh.service is not active",
    21: "Docker command is missing",
    22: "Docker daemon is unavailable",
    23: "Docker Compose is unavailable",
    24: "Docker Buildx is unavailable",
}


_SCRIPT_LABELS = {
    "status": "guest-provision-status",
    "prepare": "guest-provision-prepare",
    "append": "guest-provision-append",
    "verify": "guest-provision-verify",
    "install": "guest-provision-install",
    "runtime": "guest-provision-runtime-check",
    "read-file": "audit-credential-read",
}


def _script_args(script: str, label: str, *parameters: str) -> list[str]:
    return ["bash", "-c", script, label, *parameters]


def _checked_command(
    run: Callable[..., str],
    *args: str,
    timeout: float,
    stage: str,
    data: bytes | None = None,
) -> str:
    if not all(isinstance(argument, str) for argument in args):
        raise GuestProvisioningError(f"{stage}: command arguments must be strings")
    try:
        output = run(*args, timeout=timeout, data=data)
    except subprocess.CalledProcessError as exc:
        raise GuestProvisioningError(
            f"{stage}: Proxmox command failed with exit code {exc.returncode}"
        ) from None
    except subprocess.TimeoutExpired:
        raise GuestProvisioningError(f"{stage}: Proxmox command timed out") from None
    if not isinstance(output, str):
        raise GuestProvisioningError(f"{stage}: invalid Proxmox guest response")
    return output


def _decode_response(output: str, stage: str) -> dict:
    try:
        response = json.loads(output)
    except (json.JSONDecodeError, TypeError):
        raise GuestProvisioningError(f"{stage}: invalid guest response") from None
    if not isinstance(response, dict):
        raise GuestProvisioningError(f"{stage}: invalid guest response")
    return response


def _finish_guest_command(response: dict, stage: str) -> str:
    exitcode = response.get("exitcode")
    output = response.get("out-data", "")
    if isinstance(exitcode, bool) or not isinstance(exitcode, int):
        raise GuestProvisioningError(f"{stage}: command did not return an exit code")
    if not isinstance(output, str):
        raise GuestProvisioningError(f"{stage}: command returned invalid output")
    if exitcode != 0:
        if stage == _SCRIPT_LABELS["runtime"]:
            reason = _RUNTIME_CHECK_FAILURES.get(exitcode)
            if reason is not None:
                raise GuestProvisioningError(f"{stage}: {reason}")
        raise GuestProvisioningError(
            f"{stage}: guest command failed with exit code {exitcode}"
        )
    return output


def _guest_exec(
    vmid: int,
    run: Callable[..., str],
    args: list[str],
    *,
    timeout: int = _GUEST_STATUS_TIMEOUT,
    data: bytes | None = None,
    stage: str = "guest command",
) -> str:
    if timeout <= 0:
        raise GuestProvisioningError(f"{stage}: timeout must be positive")
    if data is not None and not isinstance(data, bytes):
        raise GuestProvisioningError(f"{stage}: stdin must be bytes")

    deadline = time.monotonic() + timeout
    command_timeout = min(_GUEST_EXEC_TIMEOUT, timeout)
    command = ["qm", "guest", "exec", str(vmid), "--timeout", str(command_timeout)]
    if data is not None:
        command.extend(["--pass-stdin", "1"])
    command.extend(["--", *args])
    output = _checked_command(
        run,
        *command,
        timeout=min(_GUEST_EXEC_CALL_TIMEOUT, command_timeout + 5),
        stage=stage,
        data=data,
    )
    response = _decode_response(output, stage)
    if "exitcode" in response:
        return _finish_guest_command(response, stage)

    pid = response.get("pid")
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        raise GuestProvisioningError(f"{stage}: command did not return an exit code")

    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise GuestProvisioningError(f"{stage}: timed out")
        time.sleep(min(1, remaining))
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise GuestProvisioningError(f"{stage}: timed out")
        status = _checked_command(
            run,
            "qm",
            "guest",
            "exec-status",
            str(vmid),
            str(pid),
            timeout=min(5, remaining),
            stage=stage,
            data=None,
        )
        response = _decode_response(status, stage)
        if "exitcode" in response:
            return _finish_guest_command(response, stage)
        if response.get("exited") is True:
            raise GuestProvisioningError(f"{stage}: command exited without a result")


def read_guest_file(vmid: int, path: str, run: Callable[..., str]) -> bytes:
    """Read one bounded, root-owned guest file through QGA without logging its contents."""
    if (
        not isinstance(path, str)
        or not path.startswith("/")
        or "\x00" in path
        or "\\" in path
        or any(ord(char) < 32 or ord(char) == 127 for char in path)
        or any(part in {"", ".", ".."} for part in path[1:].split("/"))
    ):
        raise GuestProvisioningError("audit credential path is invalid")
    encoded = _guest_exec(
        vmid,
        run,
        [
            "bash",
            "-c",
            _READ_FILE_SCRIPT,
            _SCRIPT_LABELS["read-file"],
            path,
            str(_MAX_CREDENTIAL_SIZE),
        ],
        stage="audit-credential-read",
    ).strip()
    if len(encoded) > ((_MAX_CREDENTIAL_SIZE + 2) // 3) * 4:
        raise GuestProvisioningError("audit credential data is too large")
    try:
        value = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise GuestProvisioningError("audit credential data is invalid") from None
    if len(value) > _MAX_CREDENTIAL_SIZE:
        raise GuestProvisioningError("audit credential data is too large")
    return value


def _wait_for_guest_agent(vmid: int, run: Callable[..., str]) -> None:
    for attempt in range(_PING_ATTEMPTS):
        try:
            run(
                "qm",
                "guest",
                "cmd",
                str(vmid),
                "ping",
                timeout=_PING_TIMEOUT,
                data=None,
            )
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if attempt + 1 == _PING_ATTEMPTS:
                break
            time.sleep(_PING_INTERVAL)
    raise GuestProvisioningError(f"Guest agent did not become ready for VMID {vmid}")


def _validate_vm(vm: dict) -> tuple[str, int, str, list[dict], list[str]]:
    role = vm["role"]
    if not isinstance(role, str) or role not in _ROLES:
        raise GuestProvisioningError("VM has an unsupported role")
    try:
        validate_audit(vm.get("audit"), role)
    except ValueError as exc:
        raise GuestProvisioningError(f"VM audit profile is invalid: {exc}") from None
    vmid = vm["vmid"]
    if isinstance(vmid, bool) or not isinstance(vmid, int) or vmid <= 0:
        raise GuestProvisioningError("VMID must be a positive integer")
    name = vm["name"]
    nics = vm["nics"]
    if not nics:
        raise GuestProvisioningError("VM must have at least one NIC")

    install_args = vm["install_args"]
    if not isinstance(install_args, list) or any(
        not isinstance(argument, str) for argument in install_args
    ):
        raise GuestProvisioningError("Installer arguments must be a string list")
    if role == "router":
        if any(argument not in _INSTALL_FLAGS for argument in install_args):
            raise GuestProvisioningError("Router installer argument is unsupported")
        if len(set(install_args)) != len(install_args):
            raise GuestProvisioningError("Router installer arguments must be unique")
    elif install_args:
        raise GuestProvisioningError(
            "Installer arguments are only supported for router"
        )
    return role, vmid, name, nics, install_args


def _check_guest_identity(
    vmid: int,
    name: str,
    nics: list[dict],
    run: Callable[..., str],
) -> None:
    hostname = _guest_exec(
        vmid, run, ["hostnamectl", "--static"], stage="hostname-check"
    ).strip()
    if hostname != name:
        raise GuestProvisioningError("Guest hostname does not match the VM name")

    output = _guest_exec(
        vmid, run, ["ip", "-j", "address", "show"], stage="network-check"
    )
    try:
        interfaces = json.loads(output)
    except json.JSONDecodeError:
        raise GuestProvisioningError("Guest returned invalid network state") from None
    if not isinstance(interfaces, list):
        raise GuestProvisioningError("Guest returned invalid network state")

    actual = {}
    for interface in interfaces:
        if not isinstance(interface, dict) or not isinstance(
            interface.get("ifname"), str
        ):
            raise GuestProvisioningError("Guest returned invalid network state")
        addresses = interface.get("addr_info", [])
        if not isinstance(addresses, list):
            raise GuestProvisioningError("Guest returned invalid network state")
        actual[interface["ifname"]] = addresses

    for nic in nics:
        nic_name = nic["name"]
        if nic_name not in actual:
            raise GuestProvisioningError("Guest is missing an expected NIC")
        address = nic["address"]
        if address is None:
            continue
        expected = ipaddress.ip_interface(address)
        found = any(
            isinstance(item, dict)
            and item.get("family") == "inet"
            and item.get("local") == str(expected.ip)
            and item.get("prefixlen") == expected.network.prefixlen
            for item in actual[nic_name]
        )
        if not found:
            raise GuestProvisioningError(
                "Guest NIC is missing its expected IPv4 address"
            )


def _open_archive(runtime: Path, role: str) -> BinaryIO:
    path = runtime / f"{role}.tar.gz"
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        raise GuestProvisioningError(
            "The matching role archive is unavailable"
        ) from None
    stream = os.fdopen(descriptor, "rb")
    if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
        stream.close()
        raise GuestProvisioningError("The matching role archive is not a regular file")
    if os.fstat(stream.fileno()).st_size <= 0:
        stream.close()
        raise GuestProvisioningError("The matching role archive is empty")
    return stream


def _archive_digest(stream: BinaryIO) -> str:
    digest = hashlib.file_digest(stream, "sha256").hexdigest()
    stream.seek(0)
    return digest


def _role_script(
    vmid: int,
    run: Callable[..., str],
    role: str,
    digest: str,
    script: str,
    label: str,
    *parameters: str,
    timeout: int = _GUEST_STATUS_TIMEOUT,
    data: bytes | None = None,
) -> str:
    return _guest_exec(
        vmid,
        run,
        _script_args(script, _SCRIPT_LABELS[label], role, digest, *parameters),
        timeout=timeout,
        data=data,
        stage=_SCRIPT_LABELS[label],
    )


def _install_role(
    runtime: Path,
    run: Callable[..., str],
    role: str,
    vmid: int,
    install_args: list[str],
) -> None:
    with _open_archive(runtime, role) as archive:
        digest = _archive_digest(archive)
        state = _role_script(
            vmid,
            run,
            role,
            digest,
            _STATUS_SCRIPT,
            "status",
        ).strip()
        if state == "installed":
            return
        if state != "new":
            raise GuestProvisioningError("guest-provision-status: invalid state")

        prepared = _role_script(
            vmid,
            run,
            role,
            digest,
            _PREPARE_SCRIPT,
            "prepare",
        ).strip()
        if prepared == "upload":
            while True:
                block = archive.read(_CHUNK_SIZE)
                if not block:
                    break
                _role_script(
                    vmid,
                    run,
                    role,
                    digest,
                    _APPEND_SCRIPT,
                    "append",
                    timeout=_GUEST_STATUS_TIMEOUT,
                    data=block,
                )
        elif prepared != "reuse":
            raise GuestProvisioningError("guest-provision-prepare: invalid state")

        _role_script(
            vmid,
            run,
            role,
            digest,
            _VERIFY_SCRIPT,
            "verify",
        )
        _role_script(
            vmid,
            run,
            role,
            digest,
            _INSTALL_SCRIPT,
            "install",
            *install_args,
            timeout=_INSTALL_TIMEOUT,
        )


def _check_guest_runtime(vmid: int, role: str, run: Callable[..., str]) -> None:
    try:
        _guest_exec(
            vmid,
            run,
            _script_args(
                _GUEST_RUNTIME_CHECK_SCRIPT,
                _SCRIPT_LABELS["runtime"],
                role,
            ),
            stage=_SCRIPT_LABELS["runtime"],
        )
    except GuestProvisioningError as exc:
        raise GuestProvisioningError(f"VMID {vmid}: {exc}") from None


def configure(vm: dict, runtime: Path, run: Callable[..., str]) -> None:
    """Wait for a started VM, validate it, and install its matching role bundle."""
    role, vmid, name, nics, install_args = _validate_vm(vm)
    runtime = Path(runtime)
    _wait_for_guest_agent(vmid, run)
    _guest_exec(
        vmid,
        run,
        ["cloud-init", "status", "--wait"],
        timeout=_CLOUD_INIT_TIMEOUT,
        stage="cloud-init-wait",
    )
    _check_guest_identity(vmid, name, nics, run)
    _check_guest_runtime(vmid, role, run)

    if role == "vulnbox":
        return
    _install_role(runtime, run, role, vmid, install_args)
