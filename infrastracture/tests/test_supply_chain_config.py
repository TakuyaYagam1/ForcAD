"""Supply-chain configuration and container resource regressions."""

import re
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT

import render


class SupplyChainConfigTests(unittest.TestCase):
    def test_example_uses_an_immutable_forcad_commit(self):
        config = render.load_config(ROOT / "settings.example.toml")
        revision = config["forcad"]["revision"]
        self.assertRegex(revision, r"\A[0-9a-f]{40}\Z")

    def test_branch_revision_is_rejected(self):
        source = (ROOT / "settings.example.toml").read_text()
        source = re.sub(r'revision = "[^"]+"', 'revision = "main"', source, count=1)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.toml"
            path.write_text(source)
            with self.assertRaisesRegex(ValueError, "commit SHA"):
                render.load_config(path)


if __name__ == "__main__":
    unittest.main()
