import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from helpers import ROOT

sys.path.insert(0, str(ROOT / 'router'))
from router.host import Bundle  # noqa: E402

spec = importlib.util.spec_from_file_location('audit_export', ROOT / 'router/audit-collector/export-credentials.py')
export_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(export_module)


class AuditAutomationTest(unittest.TestCase):
    def test_collector_runs_after_router_install(self):
        bundle = object.__new__(Bundle)
        bundle.files_only = False
        bundle.options = {}
        bundle.config = {'audit_collector': {'enabled': True, 'export_dir': '/root/export'}}
        bundle.directory = Path('/bundle')
        events = []
        with mock.patch('router.host.Lifecycle') as lifecycle, mock.patch('router.host.subprocess.run') as run:
            lifecycle.return_value.install.side_effect = lambda: events.append('router')
            run.side_effect = lambda *a, **k: events.append('collector')
            bundle.install()
        self.assertEqual(events, ['router', 'collector'])
        args = run.call_args.args[0]
        self.assertEqual(args[-4:], ['--identity-map', '/bundle/audit-collector/network.csv', '--export-dir', '/root/export'])

    def test_disabled_does_not_run_collector(self):
        bundle = object.__new__(Bundle)
        bundle.files_only = False
        bundle.options = {}
        bundle.config = {}
        with mock.patch('router.host.Lifecycle'), mock.patch('router.host.subprocess.run') as run:
            bundle.install()
        run.assert_not_called()

    def test_files_only_does_not_run_collector(self):
        bundle = object.__new__(Bundle)
        bundle.files_only = True
        bundle.config = {'audit_collector': {'enabled': True, 'export_dir': '/root/export'}}
        with mock.patch.object(Bundle, 'has_live_installation', return_value=False), \
             mock.patch('hostlib.base.BundleBase.install'), \
             mock.patch('router.host.subprocess.run') as run:
            bundle.install()
        run.assert_not_called()

    def test_export_rejects_bad_paths_and_names_before_writing(self):
        for path, names in [('relative/path', ['vm']), ('/root/../etc', ['vm']), ('/root/export', ['../vm'])]:
            with self.subTest(path=path, names=names), self.assertRaises(ValueError):
                export_module.export(Path('/etc/forcad/audit-collector'), path, names)

    def test_export_keeps_existing_foreign_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / 'source'
            target = root / 'export'
            (source / 'clients/vm').mkdir(parents=True)
            (source / 'ca.pem').write_text('ca')
            (source / 'clients/vm/client.crt').write_text('certificate')
            (source / 'clients/vm/client.key').write_text('key')
            target.mkdir()
            (target / 'other').write_text('preserve')
            # Keep the real export checks, but model files issued by root.
            root_files = {
                source / 'ca.pem',
                source / 'clients/vm/client.crt',
                source / 'clients/vm/client.key',
                target / 'ca.pem',
                target / 'clients/vm/client.crt',
                target / 'clients/vm/client.key',
            }
            real_stat = Path.stat

            def root_file_stat(path, *args, **kwargs):
                info = real_stat(path, *args, **kwargs)
                if path in root_files:
                    fields = list(info)
                    fields[4] = 0
                    return os.stat_result(fields)
                return info

            # Temporary test directories can have unprivileged or sticky parents.
            with mock.patch.object(export_module, 'private_directory', side_effect=lambda p: p.mkdir(parents=True, exist_ok=True)), \
                 mock.patch.object(Path, 'stat', root_file_stat):
                export_module.export(source, str(target), ['vm'])
                export_module.export(source, str(target), ['vm'])
                self.assertEqual((target / 'other').read_text(), 'preserve')
                self.assertEqual((target / 'clients/vm/client.key').read_text(), 'key')
                self.assertFalse((target / 'ca.key').exists())
                self.assertEqual((target / 'clients/vm/client.key').stat().st_mode & 0o777, 0o600)
                (target / 'ca.pem').write_text('different')
                with self.assertRaisesRegex(ValueError, 'Export differs'):
                    export_module.export(source, str(target), ['vm'])

    @unittest.skipUnless(getattr(os, 'geteuid', lambda: -1)() == 0, 'export requires root')
    def test_export_protects_real_directories_and_rejects_symlinks(self):
        with tempfile.TemporaryDirectory(dir='/root') as temporary:
            root = Path(temporary)
            source = root / 'source'
            (source / 'clients/vm').mkdir(parents=True)
            (source / 'ca.pem').write_text('ca')
            (source / 'clients/vm/client.crt').write_text('certificate')
            (source / 'clients/vm/client.key').write_text('key')
            target = root / 'export'
            export_module.export(source, str(target), ['vm'])
            self.assertEqual(target.stat().st_mode & 0o777, 0o700)
            self.assertEqual((target / 'clients/vm').stat().st_mode & 0o777, 0o700)
            (target / 'clients/vm/client.key').unlink()
            (target / 'clients/vm/client.key').symlink_to(root / 'other')
            with self.assertRaisesRegex(ValueError, 'symlink'):
                export_module.export(source, str(target), ['vm'])

    @unittest.skipUnless(getattr(os, 'geteuid', lambda: -1)() == 0, 'purge command requires root')
    def test_explicit_purge_preserves_export_and_logs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            base = root / 'collector'
            (base / 'clients/vm').mkdir(parents=True)
            (base / 'ca.key').write_text('secret')
            (base / 'clients/vm/client.key').write_text('secret')
            exported = root / 'export.key'
            exported.write_text('export')
            logs = root / 'audit.log'
            logs.write_text('log')
            script = (ROOT / 'router/audit-collector/purge-credentials.sh').read_text()
            script = script.replace('base=/etc/forcad/audit-collector', f'base={base}')
            script = script.replace('/etc/rsyslog.d/30-forcad-audit-collector.conf', str(root / 'rsyslog.conf'))
            command = root / 'purge.sh'
            command.write_text(script)
            self.assertNotEqual(subprocess.run(['bash', str(command)], capture_output=True).returncode, 0)
            self.assertTrue((base / 'ca.key').exists())
            subprocess.run(['bash', str(command), '--purge-credentials'], check=True, capture_output=True)
            self.assertFalse((base / 'ca.key').exists())
            self.assertFalse((base / 'clients').exists())
            self.assertTrue(exported.exists())
            self.assertTrue(logs.exists())

    @unittest.skipUnless(getattr(os, 'geteuid', lambda: -1)() == 0, 'issuer requires root')
    def test_existing_client_is_preserved_and_broken_pair_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary) / 'collector'
            base.mkdir()
            subprocess.run(['openssl', 'req', '-new', '-x509', '-newkey', 'rsa:2048',
                            '-nodes', '-days', '1', '-subj', '/CN=Test CA',
                            '-keyout', str(base / 'ca.key'), '-out', str(base / 'ca.pem')],
                           check=True, capture_output=True)
            script = (ROOT / 'router/audit-collector/issue-client.sh').read_text()
            script = script.replace('base=/etc/forcad/audit-collector', f'base={base}')
            issuer = Path(temporary) / 'issuer.sh'
            issuer.write_text(script)
            def issue(name):
                return subprocess.run(['bash', str(issuer), '--ensure', name], capture_output=True)
            self.assertEqual(issue('vm-a').returncode, 0)
            original = (base / 'clients/vm-a/client.key').read_bytes()
            self.assertEqual(issue('vm-a').returncode, 0)
            self.assertEqual((base / 'clients/vm-a/client.key').read_bytes(), original)
            self.assertEqual(issue('vm-b').returncode, 0)
            (base / 'clients/vm-a/client.crt').unlink()
            self.assertNotEqual(issue('vm-a').returncode, 0)
            self.assertEqual((base / 'clients/vm-a/client.key').read_bytes(), original)
