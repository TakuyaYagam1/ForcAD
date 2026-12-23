"""Check guest profiles without running cloud-init or touching a VM."""

import json
import unittest

import helpers  # noqa: F401

from provisioning.profiles import cloud_init

ORG_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyForTests operator@example"
PASSWORD_HASH = "$6$salt$" + "a" * 86
DNS = ["192.0.2.53", "192.0.2.54"]
INTERFACES = (
    "auto lo\n"
    "iface lo inet loopback\n\n"
    "auto ens18\n"
    "iface ens18 inet static\n"
    "    address 192.0.2.10/24\n"
    "    gateway 192.0.2.1\n"
    "    dns-nameservers 192.0.2.53 192.0.2.54\n\n"
    "auto ens19\n"
    "iface ens19 inet manual\n"
)


def audit_profile(*, enabled=True):
    return {
        "enabled": enabled,
        "collector_gateway": "192.0.2.1",
        "listen_port": 6514,
        "client_name": "team-101",
        "ca_pem": "-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n",
        "client_cert": (
            "-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----\n"
        ),
        "client_key": (
            "-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----\n"
        ),
    }


def make_vm(role, *, kind=None, mirror=""):
    vm = {
        "role": role,
        "vmid": 120,
        "name": "box-1",
        "cores": 2,
        "memory_mb": 2048,
        "disk_gb": 20,
        "nics": [
            {
                "name": "ens18",
                "bridge": "vmbr0",
                "mac": "52:54:00:12:34:56",
                "address": "192.0.2.10/24",
                "gateway": "192.0.2.1",
                "tag": None,
                "trunks": [],
            },
            {
                "name": "ens19",
                "bridge": "vmbr1",
                "mac": "52:54:00:12:34:57",
                "address": None,
                "gateway": None,
                "tag": None,
                "trunks": [101, 102],
            },
        ],
        "dns": DNS,
        "mirror": mirror,
        "interfaces": INTERFACES,
        "install_args": [],
    }
    if kind is not None:
        vm["kind"] = kind
    return vm


def render(vm, password_hash=None):
    user_text, network_text = cloud_init(vm, [ORG_KEY], password_hash)
    if not user_text.startswith("#cloud-config\n"):
        raise AssertionError("user-data must start with the cloud-config header")
    user_data = json.loads(user_text.split("\n", 1)[1])
    network_data = json.loads(network_text)
    return user_data, network_data


class CloudInitProfileTests(unittest.TestCase):
    def test_network_config_matches_nics_and_keeps_trunks_manual(self):
        user_data, network_data = render(make_vm("router"))

        self.assertEqual(user_data.get("packages", []), [])
        self.assertNotIn("package_update", user_data)
        self.assertEqual(user_data["hostname"], "box-1")
        self.assertFalse(user_data["preserve_hostname"])
        self.assertEqual(network_data["version"], 1)
        physical = [
            entry for entry in network_data["config"] if entry["type"] == "physical"
        ]
        self.assertEqual([entry["name"] for entry in physical], ["ens18", "ens19"])
        self.assertEqual(physical[0]["mac_address"], "52:54:00:12:34:56")
        self.assertEqual(
            physical[0]["subnets"],
            [
                {
                    "type": "static",
                    "address": "192.0.2.10/24",
                    "gateway": "192.0.2.1",
                    "dns_nameservers": DNS,
                }
            ],
        )
        self.assertEqual(physical[1]["subnets"], [{"type": "manual"}])
        self.assertNotIn("dhcp", json.dumps(network_data).lower())

    def test_cloud_init_preserves_rendered_interfaces_and_disables_future_network_generation(
        self,
    ):
        user_data, _ = render(make_vm("forcad"))
        files = {entry["path"]: entry for entry in user_data["write_files"]}

        self.assertEqual(files["/etc/network/interfaces"]["content"], INTERFACES)
        self.assertIn(
            "config: disabled",
            files["/etc/cloud/cloud.cfg.d/99-disable-network-config.cfg"]["content"],
        )
        self.assertIn(
            'ATTR{address}=="52:54:00:12:34:57", NAME="ens19"',
            files["/etc/udev/rules.d/70-forcad-net.rules"]["content"],
        )
        self.assertEqual(user_data["runcmd"][0], "set -e")
        self.assertIn(
            ["/bin/rm", "-f", "/etc/network/interfaces.d/50-cloud-init"],
            user_data["runcmd"],
        )
        self.assertIn(
            ["systemctl", "restart", "networking.service"], user_data["runcmd"]
        )

    def test_service_profiles_create_only_key_authorized_organizer(self):
        for role in ("router", "vpn", "forcad"):
            with self.subTest(role=role):
                user_data, _ = render(make_vm(role))
                users = {user["name"]: user for user in user_data["users"]}

                self.assertEqual(set(users), {"organizator"})
                organizer = users["organizator"]
                self.assertEqual(organizer["ssh_authorized_keys"], [ORG_KEY])
                self.assertEqual(organizer["groups"], ["sudo"])
                self.assertNotIn("package_update", user_data)
                self.assertFalse(user_data.get("packages"))
                self.assertNotIn("groups", user_data)
                self.assertTrue(organizer["lock_passwd"])
                self.assertNotIn("passwd", organizer)
                self.assertNotIn("hashed_passwd", organizer)
                self.assertFalse(user_data["ssh_pwauth"])
                self.assertTrue(user_data["disable_root"])
                paths = {entry["path"] for entry in user_data["write_files"]}
                self.assertNotIn("/etc/docker/daemon.json", paths)
                self.assertNotIn("install_args", user_data)

                sshd = next(
                    entry["content"]
                    for entry in user_data["write_files"]
                    if entry["path"] == "/etc/ssh/sshd_config.d/00-forcad.conf"
                )
                self.assertIn("PermitRootLogin no", sshd)
                self.assertIn("PasswordAuthentication no", sshd)
                self.assertIn("Match User organizator", sshd)

    def test_player_password_is_limited_to_player_account(self):
        user_data, _ = render(make_vm("vulnbox", kind="player"), PASSWORD_HASH)
        users = {user["name"]: user for user in user_data["users"]}

        self.assertEqual(set(users), {"organizator", "user"})
        player = users["user"]
        self.assertEqual(player["hashed_passwd"], PASSWORD_HASH)
        self.assertEqual(player["groups"], ["sudo", "docker"])
        self.assertEqual(player["sudo"], "ALL=(ALL) NOPASSWD:ALL")
        self.assertFalse(player["lock_passwd"])
        self.assertNotIn("ssh_authorized_keys", player)
        self.assertEqual(users["organizator"]["ssh_authorized_keys"], [ORG_KEY])
        self.assertEqual(users["organizator"]["groups"], ["sudo", "docker"])
        self.assertEqual(user_data["groups"], ["docker"])
        self.assertTrue(users["organizator"]["lock_passwd"])
        self.assertTrue(user_data["ssh_pwauth"])
        self.assertTrue(user_data["disable_root"])
        sshd = next(
            entry["content"]
            for entry in user_data["write_files"]
            if entry["path"] == "/etc/ssh/sshd_config.d/00-forcad.conf"
        )
        self.assertIn("PasswordAuthentication yes", sshd)
        self.assertIn("Match User organizator", sshd)
        self.assertIn("AuthenticationMethods publickey", sshd)

    def test_npc_gets_vulnbox_tools_without_a_player_account(self):
        user_data, _ = render(make_vm("vulnbox", kind="npc"))
        users = {user["name"]: user for user in user_data["users"]}
        files = {entry["path"]: entry for entry in user_data["write_files"]}
        self.assertEqual(set(users), {"organizator"})
        self.assertFalse(user_data["ssh_pwauth"])
        self.assertEqual(users["organizator"]["groups"], ["sudo", "docker"])
        self.assertEqual(user_data["groups"], ["docker"])
        self.assertTrue(user_data["package_update"])
        self.assertEqual(
            user_data["packages"],
            ["docker.io", "docker-cli", "docker-compose", "docker-buildx"],
        )
        self.assertNotIn("auditd", user_data["packages"])
        self.assertNotIn("rsyslog", user_data["packages"])
        self.assertNotIn("/etc/audit/rules.d/50-forcad-exec.rules", files)
        self.assertNotIn("/etc/rsyslog.d/50-forcad-forward.conf", files)

        daemon = json.loads(files["/etc/docker/daemon.json"]["content"])
        self.assertNotIn("registry-mirrors", daemon)
        self.assertEqual(daemon["log-driver"], "json-file")
        self.assertEqual(daemon["log-opts"], {"max-size": "10m", "max-file": "3"})

    def test_enabled_audit_profile_configures_vulnbox_forwarding(self):
        vm = make_vm("vulnbox", kind="npc")
        vm["audit"] = audit_profile()
        user_data, _ = render(vm)
        files = {entry["path"]: entry for entry in user_data["write_files"]}

        self.assertIn("auditd", user_data["packages"])
        self.assertIn("rsyslog-gnutls", user_data["packages"])
        for path in (
            "/etc/rsyslog.d/forcad-collector-ca.pem",
            "/etc/rsyslog.d/forcad-client.crt",
            "/etc/rsyslog.d/forcad-client.key",
        ):
            self.assertEqual(files[path]["permissions"], "0600")
        forwarding = files["/etc/rsyslog.d/50-forcad-forward.conf"]
        self.assertIn('target="192.0.2.1"', forwarding["content"])
        self.assertIn('port="6514"', forwarding["content"])
        self.assertIn('StreamDriverAuthMode="x509/name"', forwarding["content"])
        self.assertNotIn("KEY", forwarding["content"])
        rules = files["/etc/audit/rules.d/50-forcad-exec.rules"]["content"]
        self.assertIn("-S execve", rules)
        self.assertIn("-S execveat", rules)
        self.assertIn("/etc/systemd/system/forcad-audit-ready.service", files)
        self.assertIn(
            ["systemctl", "enable", "--now", "forcad-audit-ready.service"],
            user_data["runcmd"],
        )

    def test_disabled_audit_profile_writes_no_audit_configuration(self):
        vm = make_vm("vulnbox", kind="npc")
        vm["audit"] = audit_profile(enabled=False)
        user_data, _ = render(vm)
        paths = {entry["path"] for entry in user_data["write_files"]}
        self.assertNotIn("auditd", user_data["packages"])
        self.assertNotIn("rsyslog-gnutls", user_data["packages"])
        self.assertFalse(any("audit" in path for path in paths))
        self.assertNotIn("forcad-audit-ready.service", json.dumps(user_data))

    def test_audit_profile_rejects_invalid_name_or_gateway(self):
        for key, value in (
            ("client_name", "Team 101"),
            ("collector_gateway", "not-an-ip"),
        ):
            vm = make_vm("vulnbox", kind="npc")
            profile = audit_profile()
            profile[key] = value
            vm["audit"] = profile
            with self.subTest(key=key), self.assertRaises(ValueError):
                cloud_init(vm, [ORG_KEY], None)

    def test_vulnbox_mirror_is_applied_only_when_configured(self):
        user_data, _ = render(
            make_vm("vulnbox", kind="npc", mirror="http://192.0.2.1:5000"),
        )
        files = {entry["path"]: entry for entry in user_data["write_files"]}
        daemon = json.loads(files["/etc/docker/daemon.json"]["content"])

        self.assertEqual(daemon["registry-mirrors"], ["http://192.0.2.1:5000"])
        self.assertEqual(daemon["insecure-registries"], ["192.0.2.1:5000"])
        self.assertEqual(daemon["log-opts"], {"max-size": "10m", "max-file": "3"})

    def test_password_hash_is_required_and_only_accepted_for_players(self):
        with self.assertRaises(ValueError):
            cloud_init(make_vm("vulnbox", kind="player"), [ORG_KEY], None)
        with self.assertRaises(ValueError):
            cloud_init(make_vm("vulnbox", kind="player"), [ORG_KEY], "not-a-crypt-hash")
        with self.assertRaises(ValueError):
            cloud_init(make_vm("vulnbox", kind="npc"), [ORG_KEY], PASSWORD_HASH)
        with self.assertRaises(ValueError):
            cloud_init(make_vm("router"), [ORG_KEY], PASSWORD_HASH)


if __name__ == "__main__":
    unittest.main()
