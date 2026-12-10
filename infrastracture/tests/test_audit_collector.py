import gzip
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'router' / 'audit-collector'


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / f'{name}.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


GATEWAYS = load('gateways')
HEALTH = load('health')
FLOWS = load('ssh-flows')
VIEW = load('view-events')
spec = importlib.util.spec_from_file_location(
    'validate_network', ROOT.parents[1] / 'cloud-init-vulnboxes' / 'lib' / 'validate-network.py'
)
NETWORK = importlib.util.module_from_spec(spec)
spec.loader.exec_module(NETWORK)


class CollectorGatewaysTest(unittest.TestCase):
    def test_inventory_validation_accepts_generated_header(self):
        header = 'vmid;name;ip_cidr;gateway;bridge;vlan;cores;memory;apt_mirror;docker_mirror;disk\n'
        entry = '410;team1;10.21.1.2/24;10.21.1.1;vmbr42;101;;;;;\n'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            inventory = root / 'inventory.csv'
            inventory.write_text(header + entry)
            client = root / 'clients' / 'team1'
            client.mkdir(parents=True)
            (client / 'client.crt').touch()
            (client / 'client.key').touch()
            NETWORK.validate(inventory, root / 'clients')

    def test_inventory_normalizes_deduplicates_and_scopes_tls_inputs(self):
        gateways = GATEWAYS.parse_gateways([
            '# gateways\n', '10.22.1.1\n', '10.21.1.1\n', '10.21.1.1\n'
        ])
        self.assertEqual(gateways, ['10.21.1.1', '10.22.1.1'])
        identities = [('team-a', '10.21.1.2', '10.21.1.1'),
                      ('team-b', '10.22.1.2', '10.22.1.1')]
        inputs = GATEWAYS.render_inputs(identities, '/etc/forcad/audit-collector')
        self.assertEqual(inputs.count('input(type="imtcp"'), 2)
        self.assertNotIn('address="0.0.0.0"', inputs)
        self.assertIn('address="10.22.1.1" port="6514"', inputs)
        self.assertEqual(inputs.count('streamDriver.authMode="x509/name"'), 2)
        self.assertEqual(inputs.count('streamDriver.mode="1"'), 2)
        self.assertIn('permittedPeer="team-a.audit.forcad"', inputs)
        self.assertIn('permittedPeer="team-b.audit.forcad"', inputs)
        self.assertNotIn('permittedPeer="*.audit.forcad"', inputs)
        self.assertIn('if $fromhost-ip != "10.21.1.2" then stop', inputs)
        self.assertIn('set $!forcad_vm = "team-a"', inputs)

    def test_inventory_identity_mapping_rejects_ambiguous_or_untrusted_entries(self):
        header = 'vmid;name;ip_cidr;gateway;bridge;vlan;cores;memory;apt_mirror;docker_mirror;disk\n'
        row = '410;team-a;10.21.1.2/24;10.21.1.1;vmbr32;101;;;;;\n'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'inventory.csv'
            path.write_text(header + row, encoding='utf-8')
            self.assertEqual(GATEWAYS.parse_identities(str(path), ['10.21.1.1']),
                             [('team-a', '10.21.1.2', '10.21.1.1')])
            for contents in (header + row + row,
                             header + row.replace('team-a', 'team-*.audit'),
                             header + row.replace('10.21.1.1', '10.21.1.3')):
                path.write_text(contents, encoding='utf-8')
                with self.subTest(contents=contents), self.assertRaises(ValueError):
                    GATEWAYS.parse_identities(str(path), ['10.21.1.1'])

    def test_refuses_bad_gateway_addresses(self):
        for entry in ['1.2.3.4\n10.2.0.1', '127.0.0.1', '0.0.0.0',
                      '224.0.0.1', '169.254.1.1', 'bad', '::1']:
            with self.subTest(entry=entry), self.assertRaises(ValueError):
                GATEWAYS.parse_gateways([entry])
        with self.assertRaises(ValueError):
            GATEWAYS.parse_gateways([])
        with self.assertRaises(ValueError):
            GATEWAYS.parse_gateways([f'10.0.{n}.1' for n in range(33)])


class SSHFlowTests(unittest.TestCase):
    def test_selects_original_vpn_ssh_tuple_and_preserves_reply_mapping(self):
        network = FLOWS.ipaddress.ip_network('10.183.200.0/24')
        targets = {'10.183.101.2'}
        event = ('[2026-12-05 12:00:00.000000] [NEW] tcp 6 120 SYN_SENT '
                 'src=10.183.200.3 dst=10.183.101.2 sport=45123 dport=22 '
                 'src=10.183.101.2 dst=10.183.101.1 sport=22 dport=45123')
        self.assertTrue(FLOWS.matching_event(event, network, targets))
        self.assertFalse(FLOWS.matching_event(event.replace('dport=22', 'dport=8080', 1), network, targets))
        self.assertFalse(FLOWS.matching_event(event.replace('10.183.200.3', '10.183.201.3'), network, targets))
        self.assertFalse(FLOWS.matching_event(event.replace('10.183.101.2', '10.183.102.2', 1), network, targets))


class CollectorHealthTest(unittest.TestCase):
    def test_reads_compressed_events(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'events.jsonl.gz'
            with gzip.open(path, 'wt', encoding='utf-8') as stream:
                stream.write(json.dumps({'facility': 'local6', 'message': 'probe'}) + '\n')
            HEALTH.wait_for_events(path, {'probe'}, HEALTH.time.monotonic() + 1)

    def test_verifies_audit_and_ssh_facilities_from_written_json_records(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'events.log'
            path.write_text('legacy malformed event\n' + ''.join(json.dumps(item) + '\n' for item in [
                {'facility': 'local6', 'message': 'forcad-health-audit-123'},
                {'facility': 'authpriv', 'message': 'forcad-health-auth-123'},
                {'facility': 'auth', 'message': 'forcad-health-ssh-auth-123'},
            ]), encoding='utf-8')
            HEALTH.wait_for_events(path, {'forcad-health-audit-123', 'forcad-health-auth-123',
                                         'forcad-health-ssh-auth-123'}, HEALTH.time.monotonic() + 1)
            with self.assertRaises(RuntimeError):
                HEALTH.wait_for_events(path, {'not-present'}, HEALTH.time.monotonic())

    def test_missing_facility_does_not_count_as_persisted_audit_event(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'events.log'
            path.write_text(json.dumps({'facility': 'daemon', 'message': 'probe'}) + '\n',
                            encoding='utf-8')
            with self.assertRaises(RuntimeError):
                HEALTH.wait_for_events(path, {'probe'}, HEALTH.time.monotonic())


class EventViewerTest(unittest.TestCase):
    def test_reads_compressed_file(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'events.jsonl.gz'
            with gzip.open(path, 'wt', encoding='utf-8') as stream:
                stream.write(json.dumps({'message': 'probe'}) + '\n')
            with gzip.open(path, 'rt', encoding='utf-8') as stream:
                output, errors = io.StringIO(), io.StringIO()
                VIEW.show_events(stream, output, errors)
            self.assertIn('probe', output.getvalue())
            self.assertEqual(errors.getvalue(), '')

    def test_source_metadata_is_shown_once_until_it_changes(self):
        base = {'source_ip': '10.183.103.2', 'vm_id': 'team3',
                'hostname_claim': 'team3', 'received_utc': '2026-12-08T04:31:01Z',
                'facility': 'local6', 'program': 'audispd'}
        rows = [dict(base, message='type=SYSCALL'),
                dict(base, message='type=EXECVE'),
                dict(base, hostname_claim='renamed', message='type=EOE')]
        output, errors = io.StringIO(), io.StringIO()
        VIEW.show_events([json.dumps(row) + '\n' for row in rows] + ['bad json\n'],
                         output, errors)
        lines = output.getvalue().splitlines()
        self.assertEqual(len(lines), 5)
        self.assertEqual(lines[0], 'source_ip=10.183.103.2 vm_id=team3 hostname_claim=team3')
        self.assertIn('local6/audispd: type=SYSCALL', lines[1])
        self.assertIn('local6/audispd: type=EXECVE', lines[2])
        self.assertEqual(lines[3], 'source_ip=10.183.103.2 vm_id=team3 hostname_claim=renamed')
        self.assertIn('line 4', errors.getvalue())


if __name__ == '__main__':
    unittest.main()
