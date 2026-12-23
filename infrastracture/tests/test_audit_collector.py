import json
import tempfile
import unittest
from pathlib import Path

import helpers  # noqa: F401

from audit_collector import (
    RetentionPolicy,
    collector_install_args,
    load_inventory,
    parse_gateways,
    render_collector_config,
    render_inputs,
    validate_inventory,
)


class AuditCollectorTests(unittest.TestCase):
    def test_inventory_accepts_current_mapping_without_legacy_csv_header(self):
        gateways = parse_gateways(["10.183.101.1\n", "10.183.102.1\n"])
        identities = validate_inventory(
            [
                {"name": "team-101", "vmid": 410, "ip_cidr": "10.183.101.2/24", "gateway": "10.183.101.1"},
                {"name": "team-102", "vmid": 411, "ip_cidr": "10.183.102.2/24", "gateway": "10.183.102.1"},
            ],
            gateways,
        )
        self.assertEqual([identity.name for identity in identities], ["team-101", "team-102"])
        self.assertEqual(identities[0].vmid, 410)

    def test_inventory_rejects_gateway_identity_mismatch(self):
        gateways = parse_gateways(["10.183.101.1\n"])
        with self.assertRaisesRegex(ValueError, "gateway"):
            validate_inventory(
                [{"name": "team-101", "ip_cidr": "10.183.102.2/24", "gateway": "10.183.101.1"}],
                gateways,
            )

    def test_rendered_config_contains_verified_archive_bounds(self):
        identities = validate_inventory(
            [{"name": "team-101", "ip_cidr": "10.183.101.2/24", "gateway": "10.183.101.1"}],
            ["10.183.101.1"],
        )
        policy = RetentionPolicy(days=30, max_bytes=2_000_000_000)
        config = render_collector_config(identities, policy=policy)
        self.assertIn("retention_days=30", config)
        self.assertIn("max_size_bytes=2000000000", config)
        self.assertIn(
            "automatic deletion: enabled only after archive+checksum+fsync succeeds",
            config,
        )
        self.assertIn('permittedPeer="team-101.audit.forcad"', config)

    def test_install_args_require_explicit_policy(self):
        args = collector_install_args(
            ["10.183.101.1"], "/private/inventory.json", "/private/export", RetentionPolicy(14, 500000000)
        )
        self.assertEqual(
            args,
            [
                "--gateway-ip", "10.183.101.1", "--identity-map", "/private/inventory.json",
                "--export-dir", "/private/export", "--retention-days", "14",
                "--max-size-bytes", "500000000",
            ],
        )

    def test_load_inventory_reads_json_mapping(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "inventory.json"
            path.write_text(json.dumps({"teams": [{"name": "team-101", "ip_cidr": "10.183.101.2/24", "gateway": "10.183.101.1"}]}))
            identities = load_inventory(path, ["10.183.101.1"])
        self.assertEqual(identities[0].ip, "10.183.101.2")

    def test_gateway_inputs_bind_source_and_certificate_identity(self):
        identities = validate_inventory(
            [{"name": "team-101", "ip_cidr": "10.183.101.2/24", "gateway": "10.183.101.1"}],
            ["10.183.101.1"],
        )
        inputs = render_inputs(identities, "/etc/forcad/audit-collector")
        self.assertIn('if $fromhost-ip != "10.183.101.2" then stop', inputs)
        self.assertIn('permittedPeer="team-101.audit.forcad"', inputs)


if __name__ == "__main__":
    unittest.main()
