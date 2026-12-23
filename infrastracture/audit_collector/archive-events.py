#!/usr/bin/env python3
"""Archive router audit event logs after a verified local copy."""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import os
import stat
import subprocess
import sys
import tarfile
from pathlib import Path
from typing import Iterable

EVENT_NAMES = frozenset(
    {
        "events.jsonl",
        "events.jsonl.gz",
        "events.log",
        "events.log.gz",
        "ssh-flows.jsonl",
        "ssh-flows.jsonl.gz",
    }
)


class ArchiveError(RuntimeError):
    """The archive could not be completed safely."""


def event_files(live_root: Path) -> list[Path]:
    """Return regular event files below the live log root, never credentials."""

    if not live_root.exists():
        return []
    if live_root.is_symlink() or not live_root.is_dir():
        raise ArchiveError(f"Live log root is not a directory: {live_root}")
    found: list[Path] = []
    for directory, _, names in os.walk(live_root, followlinks=False):
        base = Path(directory)
        for name in names:
            if name not in EVENT_NAMES:
                continue
            path = base / name
            try:
                info = path.stat(follow_symlinks=False)
            except FileNotFoundError as error:
                raise ArchiveError(f"Event file disappeared: {path}") from error
            if stat.S_ISREG(info.st_mode):
                found.append(path)
            elif path.is_symlink():
                raise ArchiveError(f"Refusing symlink event file: {path}")
    return sorted(found, key=lambda path: path.relative_to(live_root).as_posix())


def _timestamp(value: str) -> dt.datetime:
    try:
        parsed = dt.datetime.fromisoformat(value)
    except ValueError as error:
        raise ArchiveError("Invalid archive state timestamp") from error
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed.astimezone(dt.timezone.utc)


def _read_state(state_file: Path) -> dt.datetime | None:
    if not state_file.exists():
        return None
    if state_file.is_symlink() or not state_file.is_file():
        raise ArchiveError(f"Archive state is not a regular file: {state_file}")
    state_file.chmod(0o600)
    text = state_file.read_text(encoding="utf-8").strip()
    if not text:
        raise ArchiveError(f"Archive state is empty: {state_file}")
    return _timestamp(text)


def _fsync_directory(directory: Path) -> None:
    descriptor = os.open(directory, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _temporary_path(destination: Path, suffix: str) -> Path:
    for index in range(1000):
        candidate = destination.with_name(f".{destination.name}.{os.getpid()}.{index}{suffix}")
        try:
            descriptor = os.open(
                candidate,
                os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                0o600,
            )
        except FileExistsError:
            continue
        os.close(descriptor)
        return candidate
    raise ArchiveError(f"Cannot allocate temporary archive path in {destination.parent}")


def _archive_name(archive_dir: Path, now: dt.datetime) -> Path:
    stem = f"audit-{now.astimezone(dt.timezone.utc):%Y%m%dT%H%M%SZ}"
    candidate = archive_dir / f"{stem}.tar.gz"
    for index in range(1000):
        if not candidate.exists() and not candidate.is_symlink():
            return candidate
        candidate = archive_dir / f"{stem}-{index + 1}.tar.gz"
    raise ArchiveError(f"Cannot allocate archive name in {archive_dir}")


def _write_archive(archive: Path, live_root: Path, sources: Iterable[Path]) -> None:
    temporary = _temporary_path(archive, ".tmp")
    try:
        with temporary.open("wb") as output:
            with tarfile.open(fileobj=output, mode="w:gz") as stream:
                for source in sources:
                    descriptor = os.open(source, os.O_RDONLY | os.O_NOFOLLOW)
                    try:
                        info = os.fstat(descriptor)
                        if not stat.S_ISREG(info.st_mode):
                            raise ArchiveError(f"Refusing non-regular event file: {source}")
                        entry = tarfile.TarInfo(source.relative_to(live_root).as_posix())
                        entry.size = info.st_size
                        entry.mode = stat.S_IMODE(info.st_mode)
                        entry.mtime = info.st_mtime
                        with os.fdopen(descriptor, "rb") as source_stream:
                            descriptor = -1
                            stream.addfile(entry, source_stream)
                    finally:
                        if descriptor >= 0:
                            os.close(descriptor)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, archive)
        _fsync_directory(archive.parent)
    except BaseException:
        try:
            temporary.unlink()
        except FileNotFoundError:
            pass
        raise


def write_sidecar(archive: Path) -> Path:
    """Write and fsync a sha256 sidecar before any source is removed."""

    digest = hashlib.sha256()
    with archive.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    sidecar = archive.with_name(archive.name + ".sha256")
    temporary = _temporary_path(sidecar, ".tmp")
    try:
        with temporary.open("w", encoding="ascii", newline="") as output:
            output.write(f"{digest.hexdigest()}  {archive.name}\n")
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, sidecar)
        _fsync_directory(sidecar.parent)
    except BaseException:
        try:
            temporary.unlink()
        except FileNotFoundError:
            pass
        raise
    return sidecar


def _write_state(state_file: Path, now: dt.datetime) -> None:
    state_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if state_file.is_symlink():
        raise ArchiveError(f"Refusing symlink archive state: {state_file}")
    temporary = _temporary_path(state_file, ".tmp")
    try:
        with temporary.open("w", encoding="ascii", newline="") as output:
            output.write(now.astimezone(dt.timezone.utc).isoformat())
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, state_file)
        _fsync_directory(state_file.parent)
    except BaseException:
        try:
            temporary.unlink()
        except FileNotFoundError:
            pass
        raise


def _prune_archives(archive_dir: Path, max_size_bytes: int, current: Path) -> None:
    pairs: list[tuple[float, str, Path, Path, int]] = []
    for archive in archive_dir.glob("audit-*.tar.gz"):
        sidecar = archive.with_name(archive.name + ".sha256")
        if (
            archive == current
            or archive.is_symlink()
            or not archive.is_file()
            or sidecar.is_symlink()
            or not sidecar.is_file()
        ):
            continue
        archive_size = archive.stat().st_size
        sidecar_size = sidecar.stat().st_size
        pairs.append(
            (
                archive.stat().st_mtime,
                archive.name,
                archive,
                sidecar,
                archive_size + sidecar_size,
            )
        )

    current_sidecar = current.with_name(current.name + ".sha256")
    if current.is_file() and not current.is_symlink() and current_sidecar.is_file() and not current_sidecar.is_symlink():
        total = current.stat().st_size + current_sidecar.stat().st_size
    else:
        total = 0
    total += sum(pair[4] for pair in pairs)
    for _, _, archive, sidecar, size in sorted(pairs):
        if total <= max_size_bytes:
            break
        sidecar.unlink()
        archive.unlink()
        total -= size
    _fsync_directory(archive_dir)


def archive_if_due(
    live_root: str | Path,
    export_dir: str | Path,
    retention_days: int,
    max_size_bytes: int,
    state_file: str | Path,
    *,
    now: dt.datetime | None = None,
) -> Path | None:
    """Archive and remove event logs only when a configured bound is reached."""

    if type(retention_days) is not int or retention_days < 1:
        raise ValueError("retention days must be positive")
    if type(max_size_bytes) is not int or max_size_bytes < 1:
        raise ValueError("max size must be positive")
    live = Path(live_root)
    export = Path(export_dir)
    state = Path(state_file)
    current = (now or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc)
    sources = event_files(live)
    if not sources:
        return None
    total = sum(path.stat().st_size for path in sources)
    previous = _read_state(state)
    if total < max_size_bytes and previous is not None and current - previous < dt.timedelta(days=retention_days):
        return None

    archive_dir = export / "audit-archive"
    if archive_dir.exists() and (archive_dir.is_symlink() or not archive_dir.is_dir()):
        raise ArchiveError(f"Archive destination is not a directory: {archive_dir}")
    archive_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    archive_dir.chmod(0o700)
    archive = _archive_name(archive_dir, current)
    failure: BaseException | None = None
    try:
        subprocess.run(["systemctl", "stop", "forcad-ssh-flows.service"], check=True)
        subprocess.run(["systemctl", "stop", "rsyslog.service"], check=True)
        _write_archive(archive, live, sources)
        write_sidecar(archive)
        _prune_archives(archive_dir, max_size_bytes, archive)
        for source in sources:
            if source.is_symlink() or not source.is_file():
                raise ArchiveError(f"Source changed before deletion: {source}")
            source.unlink()
        _write_state(state, current)
        return archive
    except BaseException as error:
        failure = error
        raise
    finally:
        restart_error: BaseException | None = None
        for service in ("rsyslog.service", "forcad-ssh-flows.service"):
            try:
                subprocess.run(["systemctl", "start", service], check=True)
            except BaseException as error:
                if restart_error is None:
                    restart_error = error
                else:
                    restart_error.add_note(f"Could not restart {service}: {error}")
        if restart_error is not None:
            if failure is None:
                raise restart_error
            failure.add_note(f"Could not restart collectors: {restart_error}")


def read_policy(path: str | Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if separator and key in {"export_dir", "live_root", "state_file", "retention_days", "max_size_bytes"}:
            values[key] = value
    required = {"export_dir", "live_root", "state_file", "retention_days", "max_size_bytes"}
    missing = required - values.keys()
    if missing:
        raise ArchiveError(f"Archive policy missing: {', '.join(sorted(missing))}")
    return values


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--policy")
    parser.add_argument("--live-root")
    parser.add_argument("--export-dir")
    parser.add_argument("--retention-days", type=int)
    parser.add_argument("--max-size-bytes", type=int)
    parser.add_argument("--state-file")
    args = parser.parse_args(argv)
    try:
        values = read_policy(args.policy) if args.policy else {}
        live_root = args.live_root or values.get("live_root")
        export_dir = args.export_dir or values.get("export_dir")
        state_file = args.state_file or values.get("state_file")
        retention_days = args.retention_days or (int(values["retention_days"]) if "retention_days" in values else None)
        max_size_bytes = args.max_size_bytes or (int(values["max_size_bytes"]) if "max_size_bytes" in values else None)
        if not all((live_root, export_dir, state_file, retention_days, max_size_bytes)):
            parser.error("--policy or all archive paths and bounds are required")
        archive_if_due(live_root, export_dir, retention_days, max_size_bytes, state_file)
        return 0
    except (ArchiveError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Archive failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
