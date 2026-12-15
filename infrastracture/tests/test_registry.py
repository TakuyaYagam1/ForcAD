"""Exercise the mirror filesystem in temporary files, without mounting it."""

import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT, small_config, source_bundle

import render
from router.routerlib import registry


class RegistryStorageTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.image = Path(scratch.name) / "cache.raw"

    def prepare(self, size):
        registry.prepare_image(self.image, size, os.getuid(), os.getgid())

    @unittest.skipUnless(shutil.which("mkfs.ext4") and shutil.which("dumpe2fs"), "requires e2fsprogs")
    def test_limit_is_enforced_by_filesystem_geometry_and_reinstall_reuses_it(self):
        self.prepare(10)
        before = self.image.stat()
        self.assertEqual(before.st_size, 10_000_000_000)
        self.assertEqual(stat.S_IMODE(before.st_mode), 0o600)
        info = subprocess.run(
            ["dumpe2fs", "-h", self.image], capture_output=True, check=True,
            text=True, env={**os.environ, "LC_ALL": "C"},
        ).stdout
        fields = dict(line.split(":", 1) for line in info.splitlines() if ":" in line)
        capacity = int(fields["Block count"]) * int(fields["Block size"])
        self.assertLessEqual(capacity, before.st_size)
        self.assertLess(before.st_size - capacity, int(fields["Block size"]))
        self.prepare(10)
        for size in (2, 20):
            with self.assertRaisesRegex(ValueError, "max_size_gb"):
                self.prepare(size)
        after = self.image.stat()
        self.assertEqual((after.st_ino, after.st_mtime_ns), (before.st_ino, before.st_mtime_ns))

    def test_router_installs_private_mount_only_when_enabled(self):
        config = small_config(render.load_config(ROOT / "settings.example.toml"))
        for size in (10, 8, None):
            with self.subTest(size=size):
                config["router"]["registry"].update(enabled=size is not None, max_size_gb=size or 10)
                output = self.image.parent / f"bundle-{size}"
                render.write_bundle(output, render.render(config))
                bundle = source_bundle("router", output / "router", self.image.parent)
                bundle.plan()
                drop_in = bundle.path(registry.DROP_IN)
                if size is None:
                    self.assertNotIn(drop_in, bundle.changes)
                    continue
                self.assertEqual(bundle.options["registry_max_size_gb"], size)
                unit = bundle.changes[drop_in][0].decode()
                self.assertIn(f"MountImages={registry.IMAGE}:{registry.MOUNT}:", unit)
                self.assertIn(f"ExecStartPre=/usr/bin/mountpoint -q {registry.MOUNT}", unit)

    def test_never_formats_an_existing_file_or_link(self):
        original = self.image.with_name("other")
        original.write_bytes(b"not a cache")
        self.image.symlink_to(original)
        with self.assertRaises(ValueError):
            self.prepare(1)
        self.assertEqual(original.read_bytes(), b"not a cache")
        self.image.unlink()
        self.image.write_bytes(b"keep")
        with self.assertRaises(ValueError):
            self.prepare(1)
        self.assertEqual(self.image.read_bytes(), b"keep")
