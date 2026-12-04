"""Exercise rendered-network validation and actual Proxmox snippet generation."""

import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

SOURCE = Path(__file__).resolve().parents[1] / "cloud-init-vulnboxes"


@unittest.skipUnless(shutil.which("bash") and shutil.which("openssl"), "bash and openssl required")
class VulnboxCloudInitTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.scripts = self.root / "scripts"
        shutil.copytree(SOURCE, self.scripts)
        self.clients = self.root / "clients" / "team01-box"
        self.clients.mkdir(parents=True)
        self.ca = self.root / "ca.pem"
        ca_key = self.root / "ca.key"
        key = self.clients / "client.key"
        csr = self.root / "client.csr"
        extensions = self.root / "extensions.cnf"
        extensions.write_text("subjectAltName=DNS:team01-box.audit.forcad\nextendedKeyUsage=clientAuth\n")
        for args in (
            ("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=Test CA", "-keyout", str(ca_key), "-out", str(self.ca)),
            ("req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=team01-box.audit.forcad", "-keyout", str(key), "-out", str(csr)),
            ("x509", "-req", "-in", str(csr), "-CA", str(self.ca), "-CAkey", str(ca_key), "-CAcreateserial", "-days", "1", "-extfile", str(extensions), "-out", str(self.clients / "client.crt")),
        ):
            subprocess.run(("openssl", *args), check=True, capture_output=True)
        self.network = self.root / "network.csv"
        self.network.write_text('name;ip_cidr;gateway;vlan\n"red; team";10.183.101.2/24;10.183.101.1;101\n')
        self.inventory = self.scripts / "inventory.csv"
        self.inventory.write_text("vmid;name;ip_cidr;gateway;bridge;vlan;cores;memory;apt_mirror;docker_mirror;disk\n410;team01-box;10.183.101.2/24;10.183.101.1;vmbr32;101;;;;;\n")
        (self.scripts / "organizator.pub").write_text("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyForTestingOnly organizer\n")
        config = (self.scripts / "config.example.env").read_text()
        config += (
            f'\nORG_PASSWORD="test-only-private-password"\nAUDIT_CA_FILE="{self.ca}"\n'
            f'AUDIT_CLIENT_CERT_DIR="{self.clients.parent}"\n'
            f'OUT_DIR="{self.root / "out"}"\n'
        )
        (self.scripts / "config.env").write_text(config)
        bindir = self.root / "bin"
        bindir.mkdir()
        for command, script in {
            "id": '#!/bin/sh\n[ "$1" = -u ] && echo 0\n',
            "qm": '#!/bin/sh\nif [ "$1" = config ]; then echo "template: 1"; fi\nif [ "$1" = status ] && [ "$2" != 9000 ]; then exit 1; fi\n',
            "pvesm": f'#!/bin/sh\nif [ "$1" = status ]; then printf "Name Type Status\\nlocal dir active\\n"; else echo "{self.root}/snippets/$(printf "%s" "$2" | sed "s@.*/@@")"; fi\n',
        }.items():
            path = bindir / command
            path.write_text(script)
            path.chmod(path.stat().st_mode | stat.S_IXUSR)
        (self.root / "snippets").mkdir()
        self.env = {**os.environ, "PATH": f"{bindir}{os.pathsep}{os.environ['PATH']}"}

    def deploy(self, *args):
        return subprocess.run(
            ("bash", str(self.scripts / "deploy.sh"), "--network", str(self.network), *args),
            check=False, cwd=self.scripts, env=self.env, text=True, capture_output=True,
        )
    def test_refuses_unrendered_or_duplicate_network_before_deployment(self):
        self.inventory.write_text(self.inventory.read_text().replace("10.183.101.1", "10.183.101.254"))
        failure = self.deploy("--dry-run")
        self.assertNotEqual(failure.returncode, 0)
        self.assertIn("missing in rendered network.csv", failure.stderr)
        self.assertFalse((self.root / "out").exists())
        self.inventory.write_text(self.inventory.read_text().replace("10.183.101.254", "10.183.101.1") + "411;team02-box;10.183.101.2/24;10.183.101.1;vmbr32;101;;;;;\n")
        failure = self.deploy("--dry-run")
        self.assertNotEqual(failure.returncode, 0)
        self.assertIn("duplicate VM network", failure.stderr)

    def test_refuses_mismatched_client_key_before_cloning(self):
        shutil.copyfile(self.root / "ca.key", self.clients / "client.key")
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("certificate and key do not match", result.stderr)
        self.assertFalse(list((self.root / "snippets").iterdir()))

    def test_dry_run_does_not_persist_sensitive_snippets_or_passwords(self):
        result = self.deploy("--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("BEGIN PRIVATE KEY", result.stdout)
        self.assertNotIn("test-only-private-password", result.stdout)
        self.assertNotIn("BEGIN PRIVATE KEY", result.stderr)
        self.assertNotIn("test-only-private-password", result.stderr)
        self.assertFalse((self.root / "out").exists())
        self.assertFalse(list((self.root / "snippets").iterdir()))

    def test_generated_cloud_init_installs_audit_and_authenticated_tls(self):
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        snippet = self.root / "snippets" / "ad-team01-box-410-user.yaml"
        self.assertTrue(snippet.exists())
        self.assertEqual(stat.S_IMODE(snippet.stat().st_mode), 0o600)
        data = yaml.safe_load(snippet.read_text())
        self.assertEqual(data["hostname"], "team01-box")
        files = {f["path"]: f for f in data["write_files"]}
        rules = files["/etc/audit/rules.d/50-forcad-exec.rules"]["content"]
        for arch in ("b64", "b32"):
            self.assertIn(f"-F arch={arch} -S execve -S execveat", rules)
        self.assertIn("args = LOG_INFO LOG_LOCAL6", files["/etc/audit/plugins.d/syslog.conf"]["content"])
        forwarding = files["/etc/rsyslog.d/50-forcad-forward.conf"]["content"]
        for term in ('local6', 'authpriv', 'auth', 'target="10.183.101.1"', 'port="6514"', 'StreamDriver="gtls"', 'StreamDriverAuthMode="x509/name"', 'StreamDriverPermittedPeers="router.audit.forcad"', 'queue.filename="forcad-forward"', 'queue.saveOnShutdown="on"'):
            self.assertIn(term, forwarding)
        self.assertEqual(files["/etc/rsyslog.d/forcad-client.key"]["permissions"], "0600")
        self.assertIn("BEGIN PRIVATE KEY", files["/etc/rsyslog.d/forcad-client.key"]["content"])
        self.assertIn("BEGIN CERTIFICATE", files["/etc/rsyslog.d/forcad-collector-ca.pem"]["content"])
        audit_setup = next(command[2] for command in data["runcmd"] if len(command) == 3 and command[:2] == ["sh", "-c"])
        self.assertIn("rsyslogd -N1 && systemctl restart rsyslog", audit_setup)
        self.assertIn("augenrules --load && auditctl -l | grep -q forcad-exec", audit_setup)
        self.assertIn("auditctl -s", audit_setup)
        self.assertTrue(list((self.root / "out").glob("credentials-*.csv")))


if __name__ == "__main__":
    unittest.main()
