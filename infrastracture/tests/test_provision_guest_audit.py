"""Check guest audit profile validation and command safety."""

import base64
import json
import unittest
from pathlib import Path

import helpers  # noqa: F401

from provisioning import guest

CA_PEM = "-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n"
CLIENT_CERT = "-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----\n"
CLIENT_KEY = "-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----\n"


def audit_profile(**changes):
    profile = {
        "enabled": True,
        "collector_gateway": "192.0.2.1",
        "listen_port": 6514,
        "client_name": "team-101",
        "ca_pem": CA_PEM,
        "client_cert": CLIENT_CERT,
        "client_key": CLIENT_KEY,
    }
    profile.update(changes)
    return profile


def make_vm(audit=None):
    vm = {
        "role": "vulnbox",
        "vmid": 101,
        "name": "box1",
        "nics": [
            {"name": "enp1s0", "address": "192.0.2.10/24"},
            {"name": "enp2s0", "address": None},
        ],
        "install_args": [],
    }
    if audit is not None:
        vm["audit"] = audit
    return vm


class RecordingRunner:
    def __init__(self):
        self.calls = []

    @staticmethod
    def result(output="", exitcode=0):
        return json.dumps({"exitcode": exitcode, "out-data": output})

    def __call__(self, *args, timeout=None, data=None):
        self.calls.append(args)
        if args[:3] == ("qm", "guest", "cmd"):
            return ""
        if args[:3] != ("qm", "guest", "exec"):
            raise AssertionError(f"unexpected command: {args!r}")
        command = args[args.index("--") + 1 :]
        if command[:3] == ("cloud-init", "status", "--wait"):
            return self.result()
        if command[:2] == ("hostnamectl", "--static"):
            return self.result("box1\n")
        if command[:4] == ("ip", "-j", "address", "show"):
            return self.result(
                json.dumps(
                    [
                        {
                            "ifname": "enp1s0",
                            "addr_info": [
                                {
                                    "family": "inet",
                                    "local": "192.0.2.10",
                                    "prefixlen": 24,
                                }
                            ],
                        },
                        {"ifname": "enp2s0", "addr_info": []},
                    ]
                )
            )
        if command[:2] == ("bash", "-c"):
            if command[3] != "guest-provision-runtime-check":
                raise AssertionError(f"unexpected script: {command!r}")
            return self.result()
        raise AssertionError(f"unexpected guest command: {command!r}")


class GuestAuditTests(unittest.TestCase):
    def test_guest_validation_rejects_bad_audit_identity(self):
        for field, value in (
            ("client_name", "Team 101"),
            ("collector_gateway", "not-an-ip"),
        ):
            with self.subTest(field=field), self.assertRaises(
                guest.GuestProvisioningError
            ):
                guest._validate_vm(make_vm(audit_profile(**{field: value})))

    def test_audit_credentials_never_enter_guest_command_arguments(self):
        runner = RecordingRunner()
        guest.configure(make_vm(audit_profile()), Path("."), runner)
        argv = json.dumps(runner.calls)
        self.assertNotIn(CA_PEM, argv)
        self.assertNotIn(CLIENT_CERT, argv)
        self.assertNotIn(CLIENT_KEY, argv)

    def test_read_guest_file_accepts_safe_absolute_posix_path(self):
        calls = []

        def run(*args, timeout=None, data=None):
            calls.append(args)
            return json.dumps(
                {
                    "exitcode": 0,
                    "out-data": base64.b64encode(b"credential").decode(),
                }
            )

        self.assertEqual(
            guest.read_guest_file(402, "/var/lib/audit/ca.pem", run), b"credential"
        )
        command = calls[0][calls[0].index("--") + 1 :]
        self.assertEqual(command[:2], ("bash", "-c"))
        self.assertEqual(command[-2:], ("/var/lib/audit/ca.pem", str(guest._MAX_CREDENTIAL_SIZE)))

    def test_read_guest_file_requires_bounded_root_owned_regular_file(self):
        calls = []

        def run(*args, timeout=None, data=None):
            calls.append(args)
            return json.dumps(
                {
                    "exitcode": 0,
                    "out-data": base64.b64encode(b"credential").decode(),
                }
            )

        self.assertEqual(
            guest.read_guest_file(402, "/var/lib/audit/ca.pem", run), b"credential"
        )
        command = calls[0][calls[0].index("--") + 1 :]
        self.assertEqual(command[:2], ("bash", "-c"))
        self.assertIn('[ -f "$path" ]', command[2])
        self.assertIn('[ ! -L "$path" ]', command[2])
        self.assertIn('[ "$(stat -c \'%u:%g\' -- "$path")" = 0:0 ]', command[2])
        self.assertIn(str(guest._MAX_CREDENTIAL_SIZE), command)

    def test_read_guest_file_rejects_unsafe_posix_paths(self):
        def run(*args, timeout=None, data=None):
            raise AssertionError("unsafe paths must be rejected before QGA")

        for path in (
            "var/lib/audit/ca.pem",
            "/var/lib/audit/../ca.pem",
            "/var/lib//audit/ca.pem",
            "/var/lib/audit/./ca.pem",
            "/var/lib/audit/ca.pem/",
            "/var/lib/audit/ca\\pem",
        ):
            with self.subTest(path=path), self.assertRaises(
                guest.GuestProvisioningError
            ):
                guest.read_guest_file(402, path, run)


if __name__ == "__main__":
    unittest.main()
