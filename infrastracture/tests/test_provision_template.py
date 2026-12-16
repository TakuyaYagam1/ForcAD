"""Tests for the isolated Debian template builder."""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT  # noqa: F401

from provisioning.template import TEMPLATE_INPUTS, create_template, validate_image


class FakeRunner:
    def __init__(self, image_info=None, download=b"debian image"):
        self.calls = []
        self.image_info = image_info or {
            "format": "qcow2",
            "virtual-size": 3 * 1024**3,
        }
        self.download = download

    def __call__(self, *args, timeout=None):
        self.calls.append((args, timeout))
        if args[:2] == ("qemu-img", "info"):
            return json.dumps(self.image_info)
        if args[0] == "curl":
            target = Path(args[args.index("--output") + 1])
            target.write_bytes(self.download)
        return ""


class TemplateTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.image = Path(self.scratch.name) / "debian-13-generic-amd64.qcow2"
        self.image_bytes = b"verified Debian image bytes"
        self.image.write_bytes(self.image_bytes)
        self.digest = hashlib.sha512(self.image_bytes).hexdigest()

    def settings(self, image=None, digest=None):
        return {
            "template_id": 9000,
            "storage": "local-lvm",
            "image": str(image or self.image),
            "image_sha512": digest or self.digest,
        }

    def test_validate_image_accepts_local_path_and_https_url(self):
        self.assertFalse(validate_image(str(self.image)))
        self.assertTrue(
            validate_image(
                "https://cloud.debian.org/images/cloud/trixie/latest/"
                "debian-13-generic-amd64.qcow2"
            )
        )
        for image in (
            "relative.qcow2",
            "http://cloud.debian.org/debian.qcow2",
            "https://user@cloud.debian.org/debian.qcow2",
            "https://cloud.debian.org/debian.qcow2?download=1",
        ):
            with self.subTest(image=image):
                with self.assertRaises(ValueError):
                    validate_image(image)

    def test_builds_template_with_owned_description_and_cleans_temp_image(self):
        runner = FakeRunner()
        description = "ForcAD-managed Debian 13 template"

        create_template(self.settings(), description, runner)

        self.assertEqual(
            [args[0] for args, _ in runner.calls],
            ["qemu-img", "virt-customize", "qm", "qm", "qm", "qm"],
        )
        create = runner.calls[2][0]
        self.assertEqual(create[create.index("--description") + 1], description)
        self.assertEqual(create[create.index("--name") + 1], "forcad-debian13")
        self.assertEqual(create[create.index("--agent") + 1], "enabled=1")
        self.assertEqual(create[create.index("--serial0") + 1], "socket")
        self.assertEqual(create[create.index("--vga") + 1], "serial0")
        self.assertEqual(create[create.index("--citype") + 1], "nocloud")

        disk = runner.calls[3][0]
        disk_spec = disk[disk.index("--scsi0") + 1]
        self.assertTrue(disk_spec.startswith("local-lvm:0,import-from="))
        cloudinit = runner.calls[4][0]
        self.assertIn("local-lvm:cloudinit", cloudinit)
        self.assertIn("order=scsi0", cloudinit)
        self.assertEqual(runner.calls[-1][0], ("qm", "template", "9000"))

        customizer = runner.calls[1][0]
        uploads = [
            customizer[index + 1].split(":", 1)
            for index, option in enumerate(customizer[:-1])
            if option == "--upload"
        ]
        self.assertEqual(len(uploads), len(TEMPLATE_INPUTS))
        self.assertEqual(
            {Path(source) for source, _ in uploads},
            set(TEMPLATE_INPUTS),
        )
        self.assertTrue(
            all(
                Path(source).is_file() and Path(target).is_absolute()
                for source, target in uploads
            )
        )
        source_image = Path(runner.calls[0][0][-1])
        self.assertFalse(source_image.exists())
        self.assertEqual(self.image.read_bytes(), self.image_bytes)

    def test_downloads_https_image_to_temporary_storage(self):
        runner = FakeRunner(download=self.image_bytes)
        url = (
            "https://cloud.debian.org/images/cloud/trixie/latest/"
            "debian-13-generic-amd64.qcow2"
        )

        create_template(self.settings(image=url), "owned", runner)

        download = runner.calls[0][0]
        self.assertEqual(download[0], "curl")
        self.assertEqual(download[-1], url)
        downloaded_image = Path(download[download.index("--output") + 1])
        self.assertFalse(downloaded_image.exists())

    def test_digest_mismatch_stops_before_processing(self):
        runner = FakeRunner()
        wrong_digest = "0" * 128
        self.assertNotEqual(wrong_digest, self.digest)

        with self.assertRaisesRegex(ValueError, "SHA-512"):
            create_template(self.settings(digest=wrong_digest), "owned", runner)

        self.assertEqual(runner.calls, [])

    def test_rejects_unsupported_backed_or_oversized_images(self):
        invalid_images = (
            {"format": "raw", "virtual-size": 3 * 1024**3},
            {
                "format": "qcow2",
                "virtual-size": 3 * 1024**3,
                "backing-filename": "base.qcow2",
            },
            {"format": "qcow2", "virtual-size": 8 * 1024**3 + 1},
        )

        for image_info in invalid_images:
            with self.subTest(image_info=image_info):
                runner = FakeRunner(image_info=image_info)
                with self.assertRaises(ValueError):
                    create_template(self.settings(), "owned", runner)
                self.assertEqual(len(runner.calls), 1)
                self.assertEqual(runner.calls[0][0][:2], ("qemu-img", "info"))


if __name__ == "__main__":
    unittest.main()
