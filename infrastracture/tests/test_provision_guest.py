"""Exercise guest provisioning through a fake Proxmox command runner."""

import hashlib
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import helpers  # noqa: F401

from provisioning import guest


class GuestRunner:
    def __init__(
        self,
        *,
        hostname="router1",
        addresses=None,
        install_state="new",
        prepare_state="upload",
        status_exit=0,
        cloud_init_exit=0,
        ping_failures=0,
        cloud_init_pid=False,
        runtime_failure_code=None,
        runtime_stderr="private runtime diagnostic",
    ):
        self.calls = []
        self.hostname = hostname
        self.addresses = addresses or [
            {
                "ifname": "enp1s0",
                "addr_info": [
                    {"family": "inet", "local": "192.0.2.10", "prefixlen": 24}
                ],
            },
            {"ifname": "enp2s0", "addr_info": []},
        ]
        self.install_state = install_state
        self.prepare_state = prepare_state
        self.status_exit = status_exit
        self.cloud_init_exit = cloud_init_exit
        self.ping_failures = ping_failures
        self.cloud_init_pid = cloud_init_pid
        self.runtime_failure_code = runtime_failure_code
        self.runtime_stderr = runtime_stderr
        self.chunks = []
        self.install_count = 0
        self.runtime_roles = []

    @staticmethod
    def result(output="", exitcode=0, error=""):
        return json.dumps({"exitcode": exitcode, "out-data": output, "err-data": error})

    def __call__(self, *args, timeout=None, data=None):
        self.calls.append((args, timeout, data))
        if args[:3] == ("qm", "guest", "cmd"):
            if self.ping_failures:
                self.ping_failures -= 1
                raise subprocess.CalledProcessError(1, args)
            return ""

        if args[:3] == ("qm", "guest", "exec-status"):
            return self.result()

        if args[:3] != ("qm", "guest", "exec"):
            raise AssertionError(f"unexpected command: {args!r}")

        command = args[args.index("--") + 1 :]
        if command[:3] == ("cloud-init", "status", "--wait"):
            if self.cloud_init_pid:
                self.cloud_init_pid = False
                return json.dumps({"pid": 417})
            return self.result(
                exitcode=self.cloud_init_exit,
                error="private guest diagnostic",
            )
        if command[:2] == ("hostnamectl", "--static"):
            return self.result(self.hostname + "\n")
        if command[:4] == ("ip", "-j", "address", "show"):
            return self.result(json.dumps(self.addresses))

        if command[:2] == ("bash", "-c"):
            label = command[3]
            if label == "guest-provision-status":
                return self.result(
                    self.install_state + "\n",
                    exitcode=self.status_exit,
                    error="private state diagnostic",
                )
            if label == "guest-provision-prepare":
                return self.result(self.prepare_state + "\n")
            if label == "guest-provision-append":
                self.chunks.append(data)
                return self.result()
            if label == "guest-provision-verify":
                return self.result()
            if label == "guest-provision-install":
                self.install_count += 1
                return self.result()
            if label == "guest-provision-runtime-check":
                self.runtime_roles.append(command[4])
                if self.runtime_failure_code is not None:
                    return self.result(
                        exitcode=self.runtime_failure_code,
                        error=self.runtime_stderr,
                    )
                return self.result()

        raise AssertionError(f"unexpected guest command: {command!r}")


def make_vm(role="router", *, nics=None, install_args=None):
    return {
        "role": role,
        "vmid": 101,
        "name": "router1" if role == "router" else "box1",
        "nics": nics
        or [
            {"name": "enp1s0", "address": "192.0.2.10/24"},
            {"name": "enp2s0", "address": None},
        ],
        "install_args": install_args or [],
    }


def guest_command(call):
    args = call[0]
    if args[:3] != ("qm", "guest", "exec"):
        return ()
    return args[args.index("--") + 1 :]


class GuestProvisioningTests(unittest.TestCase):
    def test_all_guest_shell_scripts_pass_bash_syntax(self):
        scripts = (
            guest._STATUS_SCRIPT,
            guest._PREPARE_SCRIPT,
            guest._APPEND_SCRIPT,
            guest._VERIFY_SCRIPT,
            guest._INSTALL_SCRIPT,
            guest._GUEST_RUNTIME_CHECK_SCRIPT,
            guest._READ_FILE_SCRIPT,
        )
        for script in scripts:
            with self.subTest(script=script[:24]):
                result = subprocess.run(
                    ["bash", "-n"],
                    input=script,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_router_streams_only_its_archive_in_bounded_binary_chunks(self):
        marker = b"private-router-payload"
        payload = b"\x00" + marker + b"\xff" + b"x" * (512 * 1024 + 19)
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "router.tar.gz").write_bytes(payload)
            (runtime / "vpn.tar.gz").write_bytes(b"private-vpn-payload")
            (runtime / "forcad.tar.gz").write_bytes(b"private-forcad-payload")
            runner = GuestRunner()

            result = guest.configure(
                make_vm(install_args=["--network-metrics"]), runtime, runner
            )

        self.assertIsNone(result)
        self.assertEqual(b"".join(runner.chunks), payload)
        self.assertGreater(len(runner.chunks), 1)
        self.assertTrue(all(0 < len(chunk) <= 512 * 1024 for chunk in runner.chunks))
        self.assertEqual(runner.install_count, 1)

        calls = runner.calls
        self.assertEqual(calls[0][0][:5], ("qm", "guest", "cmd", "101", "ping"))
        guest_commands = [guest_command(call) for call in calls]
        install = next(
            command
            for command in guest_commands
            if command[:2] == ("bash", "-c") and command[3] == "guest-provision-install"
        )
        self.assertEqual(install[6:], ("--network-metrics",))
        verify = next(
            command
            for command in guest_commands
            if command[:2] == ("bash", "-c") and command[3] == "guest-provision-verify"
        )
        self.assertEqual(verify[5], hashlib.sha256(payload).hexdigest())
        self.assertLess(guest_commands.index(verify), guest_commands.index(install))
        cloud_init_index = guest_commands.index(("cloud-init", "status", "--wait"))
        hostname_index = guest_commands.index(("hostnamectl", "--static"))
        addresses_index = guest_commands.index(("ip", "-j", "address", "show"))
        runtime_index = next(
            index
            for index, command in enumerate(guest_commands)
            if command[:2] == ("bash", "-c")
            and command[3] == "guest-provision-runtime-check"
        )
        state_index = next(
            index
            for index, command in enumerate(guest_commands)
            if command[:2] == ("bash", "-c") and command[3] == "guest-provision-status"
        )
        self.assertLess(cloud_init_index, hostname_index)
        self.assertLess(hostname_index, addresses_index)
        self.assertLess(addresses_index, runtime_index)
        self.assertLess(runtime_index, state_index)
        append_calls = [
            call
            for call in calls
            if guest_command(call)[:2] == ("bash", "-c")
            and guest_command(call)[3] == "guest-provision-append"
        ]
        self.assertTrue(append_calls)
        for args, _, data in append_calls:
            self.assertIsInstance(data, bytes)
            self.assertLessEqual(len(data), 512 * 1024)
            pass_stdin = args.index("--pass-stdin")
            self.assertEqual(args[pass_stdin + 1], "1")

        argv = " ".join(arg for args, _, _ in calls for arg in args)
        self.assertNotIn(marker.decode(), argv)
        self.assertNotIn("private-vpn-payload", argv)
        self.assertNotIn("private-forcad-payload", argv)
        self.assertTrue(
            all(isinstance(arg, str) for args, _, _ in calls for arg in args)
        )

    def test_verified_staging_archive_can_be_reused_after_transfer_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "forcad.tar.gz").write_bytes(b"private ForcAD bundle")
            runner = GuestRunner(
                hostname="box1",
                prepare_state="reuse",
            )

            guest.configure(make_vm("forcad"), runtime, runner)

        self.assertEqual(runner.chunks, [])
        self.assertEqual(runner.install_count, 1)

    def test_runtime_check_runs_for_all_roles(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            for role in ("router", "vpn", "forcad", "vulnbox"):
                if role != "vulnbox":
                    (runtime / f"{role}.tar.gz").write_bytes(b"bundle")
                hostname = "router1" if role == "router" else "box1"
                runner = GuestRunner(hostname=hostname)

                with self.subTest(role=role):
                    guest.configure(make_vm(role), runtime, runner)

                self.assertEqual(runner.runtime_roles, [role])
                runtime_index = next(
                    index
                    for index, call in enumerate(runner.calls)
                    if guest_command(call)[:2] == ("bash", "-c")
                    and guest_command(call)[3] == "guest-provision-runtime-check"
                )
                if role == "vulnbox":
                    self.assertEqual(runner.chunks, [])
                    self.assertEqual(runner.install_count, 0)
                else:
                    status_index = next(
                        index
                        for index, call in enumerate(runner.calls)
                        if guest_command(call)[:2] == ("bash", "-c")
                        and guest_command(call)[3] == "guest-provision-status"
                    )
                    self.assertLess(runtime_index, status_index)

    def test_missing_common_tool_aborts_before_role_install(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "router.tar.gz").write_bytes(b"bundle")
            result = subprocess.run(
                [
                    shutil.which("bash"),
                    "-c",
                    guest._GUEST_RUNTIME_CHECK_SCRIPT,
                    "guest-provision-runtime-check",
                    "router",
                ],
                env={"PATH": str(runtime)},
                capture_output=True,
                text=True,
                check=False,
            )
            runner = GuestRunner(runtime_failure_code=result.returncode)

            with self.assertRaises(guest.GuestProvisioningError) as raised:
                guest.configure(make_vm(), runtime, runner)

        self.assertIn("VMID 101", str(raised.exception))
        self.assertIn("Python interpreter", str(raised.exception))
        self.assertEqual(runner.runtime_roles, ["router"])
        self.assertEqual(runner.install_count, 0)
        self.assertFalse(runner.chunks)
        self.assertFalse(
            any(
                guest_command(call)[:2] == ("bash", "-c")
                and guest_command(call)[3] == "guest-provision-status"
                for call in runner.calls
            )
        )

    def test_runtime_script_fails_when_a_common_tool_is_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            result = subprocess.run(
                [
                    shutil.which("bash"),
                    "-c",
                    guest._GUEST_RUNTIME_CHECK_SCRIPT,
                    "guest-provision-runtime-check",
                    "router",
                ],
                env={"PATH": directory},
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stderr, "")

    def test_runtime_failures_have_vmids_and_safe_reasons(self):
        cases = (
            ("router", "python3", None, "Python interpreter"),
            ("router", "go", None, "Go command"),
            ("router", "git", None, "Git command"),
            ("router", "make", None, "Make command"),
            ("router", "diff", None, "diff"),
            ("router", "infocmp", None, "infocmp"),
            ("router", "nvim", None, "Neovim"),
            ("router", None, "go", "Go version check"),
            ("router", None, "infocmp", "xterm-kitty terminfo"),
            ("router", None, "systemctl", "ssh.service"),
            ("vulnbox", "docker", None, "Docker command"),
            ("vulnbox", None, "docker-info", "Docker daemon"),
            ("vulnbox", None, "docker-compose", "Docker Compose"),
            ("vulnbox", None, "docker-buildx", "Docker Buildx"),
        )
        commands = (
            "python3",
            "go",
            "git",
            "make",
            "diff",
            "infocmp",
            "nvim",
            "systemctl",
            "docker",
        )
        for role, missing, failing, reason in cases:
            with self.subTest(role=role, missing=missing, failing=failing):
                with tempfile.TemporaryDirectory() as directory:
                    for command in commands:
                        if command == missing:
                            continue
                        if failing == command:
                            script = "#!/bin/sh\nexit 1\n"
                        elif (
                            failing
                            and failing.startswith("docker-")
                            and command == "docker"
                        ):
                            subcommand = failing.removeprefix("docker-")
                            script = f'#!/bin/sh\n[ "$1" != "{subcommand}" ]\n'
                        else:
                            script = "#!/bin/sh\nexit 0\n"
                        tool = Path(directory) / command
                        tool.write_text(script)
                        tool.chmod(0o755)

                    result = subprocess.run(
                        [
                            shutil.which("bash"),
                            "-c",
                            guest._GUEST_RUNTIME_CHECK_SCRIPT,
                            "guest-provision-runtime-check",
                            role,
                        ],
                        env={"PATH": directory},
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    runner = GuestRunner(
                        runtime_failure_code=result.returncode,
                        runtime_stderr="private guest diagnostic",
                    )
                    with self.assertRaises(guest.GuestProvisioningError) as raised:
                        guest._check_guest_runtime(101, role, runner)

                message = str(raised.exception)
                self.assertIn(reason, message)
                self.assertIn("VMID 101", message)
                self.assertNotIn("private guest diagnostic", message)

    def test_unknown_runtime_exit_code_stays_generic(self):
        runner = GuestRunner(
            runtime_failure_code=97,
            runtime_stderr="untrusted runtime output",
        )

        with self.assertRaises(guest.GuestProvisioningError) as raised:
            guest._check_guest_runtime(101, "router", runner)

        self.assertIn("VMID 101", str(raised.exception))
        self.assertIn(
            "guest command failed with exit code 97",
            str(raised.exception),
        )
        self.assertNotIn("untrusted runtime output", str(raised.exception))

    def test_runtime_script_checks_docker_only_for_vulnbox(self):
        with tempfile.TemporaryDirectory() as directory:
            for command in (
                "python3",
                "go",
                "git",
                "make",
                "diff",
                "infocmp",
                "nvim",
                "systemctl",
            ):
                tool = Path(directory) / command
                tool.write_text("#!/bin/sh\nexit 0\n")
                tool.chmod(0o755)

            results = {}
            for role in ("router", "vulnbox"):
                results[role] = subprocess.run(
                    [
                        shutil.which("bash"),
                        "-c",
                        guest._GUEST_RUNTIME_CHECK_SCRIPT,
                        "guest-provision-runtime-check",
                        role,
                    ],
                    env={"PATH": directory},
                    capture_output=True,
                    text=True,
                    check=False,
                )

        self.assertEqual(results["router"].returncode, 0)
        self.assertNotEqual(results["vulnbox"].returncode, 0)

    def test_runtime_failure_redacts_guest_stderr(self):
        runner = GuestRunner(
            runtime_failure_code=18,
            runtime_stderr="credential=guest-secret",
        )

        with self.assertRaises(guest.GuestProvisioningError) as raised:
            guest._check_guest_runtime(101, "router", runner)

        self.assertIn("VMID 101", str(raised.exception))
        self.assertIn("Go version check failed", str(raised.exception))
        self.assertNotIn("credential=guest-secret", str(raised.exception))

    def test_matching_success_digest_skips_transfer_and_install(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "vpn.tar.gz").write_bytes(b"private vpn bundle")
            runner = GuestRunner(hostname="box1", install_state="installed")

            guest.configure(make_vm("vpn"), runtime, runner)

        self.assertEqual(runner.chunks, [])
        self.assertEqual(runner.install_count, 0)
        status = next(
            guest_command(call)
            for call in runner.calls
            if guest_command(call)[:2] == ("bash", "-c")
            and guest_command(call)[3] == "guest-provision-status"
        )
        self.assertEqual(status[5], hashlib.sha256(b"private vpn bundle").hexdigest())
        labels = [
            command[3]
            for call in runner.calls
            if (command := guest_command(call))[:2] == ("bash", "-c")
        ]
        self.assertEqual(
            labels,
            ["guest-provision-runtime-check", "guest-provision-status"],
        )

    def test_cloud_init_failure_stops_before_guest_identity_checks(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "router.tar.gz").write_bytes(b"bundle")
            runner = GuestRunner(cloud_init_exit=1)

            with self.assertRaises(guest.GuestProvisioningError) as raised:
                guest.configure(make_vm(), runtime, runner)

        self.assertIn("cloud-init-wait", str(raised.exception))
        self.assertIn("exit code 1", str(raised.exception))
        self.assertNotIn("private guest diagnostic", str(raised.exception))
        self.assertFalse(
            any(
                guest_command(call)[:2] == ("hostnamectl", "--static")
                for call in runner.calls
            )
        )
        self.assertEqual(runner.install_count, 0)

    def test_existing_install_state_error_aborts_without_reinstall(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "router.tar.gz").write_bytes(b"bundle")
            runner = GuestRunner(status_exit=1)

            with self.assertRaises(guest.GuestProvisioningError) as raised:
                guest.configure(make_vm(), runtime, runner)

        self.assertIn("guest-provision-status", str(raised.exception))
        self.assertIn("exit code 1", str(raised.exception))
        self.assertNotIn("private state diagnostic", str(raised.exception))
        self.assertEqual(runner.install_count, 0)
        self.assertFalse(runner.chunks)

    def test_hostname_mismatch_stops_before_archive_transfer(self):
        runner = GuestRunner(hostname="different")
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "router.tar.gz").write_bytes(b"bundle")

            with self.assertRaises(guest.GuestProvisioningError):
                guest.configure(make_vm(), runtime, runner)

        self.assertFalse(runner.chunks)
        self.assertEqual(runner.install_count, 0)

    def test_missing_expected_address_or_nic_fails_before_install(self):
        cases = (
            [
                {
                    "ifname": "enp1s0",
                    "addr_info": [
                        {"family": "inet", "local": "192.0.2.10", "prefixlen": 24}
                    ],
                },
            ],
            [
                {"ifname": "enp1s0", "addr_info": []},
                {"ifname": "enp2s0", "addr_info": []},
            ],
        )
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "router.tar.gz").write_bytes(b"bundle")
            for addresses in cases:
                with self.subTest(addresses=addresses):
                    runner = GuestRunner(addresses=addresses)
                    with self.assertRaises(guest.GuestProvisioningError):
                        guest.configure(make_vm(), runtime, runner)
                    self.assertEqual(runner.install_count, 0)
                    self.assertFalse(runner.chunks)

    def test_guest_exec_pid_is_polled_and_ping_wait_is_bounded(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "router.tar.gz").write_bytes(b"bundle")
            runner = GuestRunner(cloud_init_pid=True)
            guest.configure(make_vm(), runtime, runner)

        self.assertTrue(
            any(
                args[:3] == ("qm", "guest", "exec-status")
                for args, _, _ in runner.calls
            )
        )

        failed = GuestRunner(ping_failures=2)
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.object(guest, "_PING_ATTEMPTS", 2),
            patch.object(guest.time, "sleep"),
        ):
            with self.assertRaises(guest.GuestProvisioningError) as raised:
                guest.configure(make_vm(), Path(directory), failed)

        self.assertEqual(
            str(raised.exception),
            "Guest agent did not become ready for VMID 101",
        )
        self.assertEqual(failed.ping_failures, 0)
        self.assertFalse(any(guest_command(call) for call in failed.calls))


if __name__ == "__main__":
    unittest.main()
