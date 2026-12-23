#!/usr/bin/env python3
"""Export only public CA and selected client identities."""

import os
import re
import stat
import sys
from pathlib import Path

BASE = Path('/etc/forcad/audit-collector')
NAME = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*$')


def checked_path(path):
    for part in (path, *path.parents):
        if part.is_symlink():
            raise ValueError(f'Refusing symlink: {part}')


def private_directory(path):
    checked_path(path)
    for parent in path.parents:
        if parent.exists():
            info = parent.stat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
                raise ValueError(f'Unsafe parent directory: {parent}')
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    checked_path(path)
    if not path.is_dir() or path.stat().st_uid != 0:
        raise ValueError(f'Directory must be owned by root: {path}')
    path.chmod(0o700)


def export(base, destination, names):
    raw = str(destination)
    if (not raw.startswith('/') or '\\' in raw
            or any(p in ('', '.', '..') for p in raw[1:].split('/'))
            or len(raw[1:].split('/')) < 2 or any(ord(c) < 32 for c in raw)):
        raise ValueError('Export directory must be a safe absolute path')
    destination = Path(raw)
    if destination == base or destination in base.parents or base in destination.parents:
        raise ValueError('Export directory must be separate from collector credentials')
    if not names or any(not NAME.fullmatch(n) or len(n) > 63 for n in names):
        raise ValueError('Invalid client names')
    private_directory(destination)
    private_directory(destination / 'clients')
    files = [(base / 'ca.pem', destination / 'ca.pem')]
    for name in names:
        private_directory(destination / 'clients' / name)
        files.extend((base / 'clients' / name / leaf, destination / 'clients' / name / leaf)
                     for leaf in ('client.crt', 'client.key'))
    for source, target in files:
        checked_path(source)
        checked_path(target)
        if not source.is_file() or source.stat().st_uid != 0:
            raise ValueError(f'Invalid credential source: {source}')
        data = source.read_bytes()
        if not data:
            raise ValueError(f'Empty credential: {source}')
        if target.exists():
            info = target.stat()
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1
                    or target.read_bytes() != data):
                raise ValueError(f'Export differs or is unsafe; inspect manually: {target}')
            target.chmod(0o600)
        else:
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, 'wb') as stream:
                stream.write(data)


if __name__ == '__main__':
    try:
        if os.geteuid() != 0 or len(sys.argv) < 3:
            raise ValueError('Usage (as root): export-credentials.py ABSOLUTE_DIR CLIENT ...')
        export(BASE, sys.argv[1], sys.argv[2:])
    except (OSError, ValueError) as error:
        sys.exit(f'Export failed: {error}')
