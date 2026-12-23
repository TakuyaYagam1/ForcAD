import hashlib
import importlib.util
import tarfile
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import helpers  # noqa: F401

SOURCE = helpers.ROOT / "audit_collector" / "archive-events.py"
spec = importlib.util.spec_from_file_location("audit_archive", SOURCE)
audit_archive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit_archive)


class AuditArchiveTests(unittest.TestCase):
    def _layout(self, directory):
        root = Path(directory)
        live = root / "live"
        export = root / "export"
        state = root / "state"
        (live / "10.183.101.2").mkdir(parents=True)
        return live, export, state

    def test_archives_event_files_and_deletes_only_after_verified_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            live, export, state = self._layout(directory)
            event = live / "10.183.101.2" / "events.jsonl.gz"
            event.write_bytes(b"audit event\n")
            legacy = live / "10.183.101.2" / "events.log.gz"
            legacy.write_bytes(b"legacy audit event\n")
            credential = live / "ca.key"
            credential.write_bytes(b"do not archive\n")

            with mock.patch.object(audit_archive.subprocess, "run") as run:
                archive = audit_archive.archive_if_due(
                    live,
                    export,
                    retention_days=30,
                    max_size_bytes=1,
                    state_file=state,
                    now=datetime.now(timezone.utc),
                )

            self.assertIsNotNone(archive)
            self.assertFalse(event.exists())
            self.assertFalse(legacy.exists())
            self.assertTrue(credential.exists())
            self.assertEqual(
                run.call_args_list,
                [
                    mock.call(["systemctl", "stop", "forcad-ssh-flows.service"], check=True),
                    mock.call(["systemctl", "stop", "rsyslog.service"], check=True),
                    mock.call(["systemctl", "start", "rsyslog.service"], check=True),
                    mock.call(["systemctl", "start", "forcad-ssh-flows.service"], check=True),
                ],
            )
            archive_path = Path(archive)
            sidecar = archive_path.with_name(archive_path.name + ".sha256")
            self.assertTrue(sidecar.exists())
            digest = hashlib.sha256(archive_path.read_bytes()).hexdigest()
            self.assertTrue(sidecar.read_text().startswith(f"{digest}  "))
            with tarfile.open(archive_path, "r:gz") as stream:
                self.assertEqual(
                    stream.getnames(),
                    ["10.183.101.2/events.jsonl.gz", "10.183.101.2/events.log.gz"],
                )
            self.assertEqual(state.stat().st_mode & 0o777, 0o600)

    def test_recent_small_logs_do_not_restart_rsyslog_or_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            live, export, state = self._layout(directory)
            (live / "10.183.101.2" / "events.jsonl.gz").write_bytes(b"event")
            state.write_text(datetime.now(timezone.utc).isoformat())

            with mock.patch.object(audit_archive.subprocess, "run") as run:
                result = audit_archive.archive_if_due(
                    live,
                    export,
                    retention_days=30,
                    max_size_bytes=100,
                    state_file=state,
                    now=datetime.now(timezone.utc),
                )

            self.assertIsNone(result)
            run.assert_not_called()

    def test_failure_keeps_live_sources_and_restarts_collectors(self):
        with tempfile.TemporaryDirectory() as directory:
            live, export, state = self._layout(directory)
            event = live / "10.183.101.2" / "events.jsonl.gz"
            event.write_bytes(b"event")

            with (
                mock.patch.object(audit_archive.subprocess, "run") as run,
                mock.patch.object(audit_archive, "write_sidecar", side_effect=OSError("disk full")),
            ):
                with self.assertRaises(OSError):
                    audit_archive.archive_if_due(
                        live,
                        export,
                        retention_days=30,
                        max_size_bytes=1,
                        state_file=state,
                        now=datetime.now(timezone.utc),
                    )

            self.assertTrue(event.exists())
            self.assertEqual(
                run.call_args_list,
                [
                    mock.call(["systemctl", "stop", "forcad-ssh-flows.service"], check=True),
                    mock.call(["systemctl", "stop", "rsyslog.service"], check=True),
                    mock.call(["systemctl", "start", "rsyslog.service"], check=True),
                    mock.call(["systemctl", "start", "forcad-ssh-flows.service"], check=True),
                ],
            )

    def test_retention_elapsed_triggers_archive_even_under_size_bound(self):
        with tempfile.TemporaryDirectory() as directory:
            live, export, state = self._layout(directory)
            (live / "10.183.101.2" / "events.jsonl.gz").write_bytes(b"event")
            now = datetime.now(timezone.utc)
            state.write_text((now - timedelta(days=31)).isoformat())

            with mock.patch.object(audit_archive.subprocess, "run"):
                archive = audit_archive.archive_if_due(
                    live,
                    export,
                    retention_days=30,
                    max_size_bytes=100,
                    state_file=state,
                    now=now,
                )

            self.assertIsNotNone(archive)

    def test_prunes_old_archive_pairs_after_successful_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            live, export, state = self._layout(directory)
            (live / "10.183.101.2" / "events.jsonl.gz").write_bytes(b"event")
            archive_dir = export / "audit-archive"
            archive_dir.mkdir(parents=True)
            for name in ("audit-20200101T000000Z.tar.gz", "audit-20200101T000000Z.tar.gz.sha256"):
                (archive_dir / name).write_bytes(b"old archive " * 100)
            for name in ("audit-20200201T000000Z.tar.gz", "audit-20200201T000000Z.tar.gz.sha256"):
                (archive_dir / name).write_bytes(b"newer archive " * 100)

            with mock.patch.object(audit_archive.subprocess, "run"):
                archive = audit_archive.archive_if_due(
                    live,
                    export,
                    retention_days=30,
                    max_size_bytes=1000,
                    state_file=state,
                    now=datetime.now(timezone.utc),
                )

            self.assertIsNotNone(archive)
            self.assertFalse((archive_dir / "audit-20200101T000000Z.tar.gz").exists())
            self.assertFalse((archive_dir / "audit-20200101T000000Z.tar.gz.sha256").exists())
            self.assertTrue(Path(archive).exists())
            self.assertTrue(Path(str(archive) + ".sha256").exists())


if __name__ == "__main__":
    unittest.main()
