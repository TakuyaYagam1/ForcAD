"""Integration test for collector TLS identity binding (opt-in on Linux)."""

import gzip
import importlib.util
import json
import os
import socket
import ssl
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'router' / 'audit-collector'
spec = importlib.util.spec_from_file_location('gateways', ROOT / 'gateways.py')
gateways = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateways)


@unittest.skipUnless(os.environ.get('RUN_AUDIT_TLS_TEST') == '1', 'requires Linux rsyslog with GnuTLS')
class CollectorTLSIdentityTest(unittest.TestCase):
    def test_connections_are_bound_to_certificate_and_source(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)

            def openssl(*args):
                subprocess.run(['openssl', *map(str, args)], check=True, stdout=subprocess.DEVNULL,
                               stderr=subprocess.PIPE)

            openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN=Test CA', '-keyout', root / 'ca.key', '-out', root / 'ca.pem')
            for name in ('server', 'team-a', 'team-b'):
                openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes',
                        '-subj', f'/CN={name}.audit.forcad', '-keyout', root / f'{name}.key',
                        '-out', root / f'{name}.csr')
                extensions = root / f'{name}.ext'
                purpose = 'serverAuth' if name == 'server' else 'clientAuth'
                extensions.write_text(f'subjectAltName=DNS:{name}.audit.forcad\nextendedKeyUsage={purpose}\n')
                openssl('x509', '-req', '-in', root / f'{name}.csr', '-CA', root / 'ca.pem',
                        '-CAkey', root / 'ca.key', '-CAcreateserial', '-days', '1',
                        '-extfile', extensions, '-out', root / f'{name}.crt')

            with socket.socket() as reservation:
                reservation.bind(('127.0.0.1', 0))
                port = reservation.getsockname()[1]
            config = (ROOT / 'collector.conf.in').read_text()
            config = config.replace('/var/log/forcad/audit/', f'{root}/logs/')
            config = config.replace('               dirOwner="root" dirGroup="adm" fileOwner="root" fileGroup="adm"\n', '')
            inputs = gateways.render_inputs([
                ('team-a', '127.0.0.3', '127.0.0.1'),
                ('team-b', '127.0.0.4', '127.0.0.2'),
            ], str(root)).replace('port="6514"', f'port="{port}"')
            config_file = root / 'rsyslog.conf'
            config_file.write_text(config + '\n' + inputs)
            command = ['rsyslogd', '-n', '-i', str(root / 'rsyslog.pid'), '-f', str(config_file)]
            if os.environ.get('RSYSLOG_TEST_MODULE_PATH'):
                command.extend(['-M', os.environ['RSYSLOG_TEST_MODULE_PATH']])
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            self.addCleanup(lambda: process.poll() is None and process.terminate())
            try:
                time.sleep(1)
                if process.poll() is not None:
                    self.fail(f'rsyslog failed to start: {process.stderr.read().decode()}')

                def send(cert, source, address, marker):
                    context = ssl.create_default_context(cafile=str(root / 'ca.pem'))
                    context.load_cert_chain(root / f'{cert}.crt', root / f'{cert}.key')
                    try:
                        with socket.create_connection((address, port), timeout=3,
                                                      source_address=(source, 0)) as raw:
                            with context.wrap_socket(raw, server_hostname='server.audit.forcad') as tls:
                                tls.sendall(f'<182>Dec  5 12:00:00 forged-host test: {marker}\n'.encode())
                    except (OSError, ssl.SSLError):
                        pass  # Rejection may be reported during or after the handshake.

                send('team-a', '127.0.0.3', '127.0.0.1', 'valid-a "vm_id":"team-b"')
                send('team-b', '127.0.0.4', '127.0.0.2', 'valid-b')
                send('team-a', '127.0.0.4', '127.0.0.2', 'wrong-cert')
                send('team-b', '127.0.0.3', '127.0.0.1', 'wrong-cert-reverse')
                send('team-a', '127.0.0.4', '127.0.0.1', 'wrong-source')
                paths = [root / 'logs/127.0.0.3/events.jsonl.gz',
                         root / 'logs/127.0.0.4/events.jsonl.gz']
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline and not all(path.exists() for path in paths):
                    time.sleep(0.1)
                self.assertTrue(all(path.exists() for path in paths), 'legitimate logs were not written')
                deadline = time.monotonic() + 5
                while True:
                    try:
                        records = []
                        for path in paths:
                            with gzip.open(path, 'rt', encoding='utf-8') as stream:
                                records.append([json.loads(line) for line in stream])
                        if all(records):
                            break
                    except (EOFError, gzip.BadGzipFile):
                        pass
                    if time.monotonic() >= deadline:
                        self.fail('compressed logs were not readable after flush')
                    time.sleep(0.1)
                for entries, name, marker in zip(records, ('team-a', 'team-b'), ('valid-a', 'valid-b')):
                    self.assertEqual(len(entries), 1, entries)
                    self.assertEqual(entries[0]['vm_id'], name)
                    self.assertIn(marker, entries[0]['message'])
                    self.assertEqual(entries[0]['hostname_claim'], 'forged-host')
            finally:
                process.terminate()
                process.wait(timeout=5)
                process.stdout.close()
                process.stderr.close()


if __name__ == '__main__':
    unittest.main()
