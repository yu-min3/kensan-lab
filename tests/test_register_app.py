from pathlib import Path
import runpy
import tempfile
import unittest

import yaml


class Registration(unittest.TestCase):
    def setUp(self):
        module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/register-app.py"))
        self.generate = module["registration"]
        self.resolve = module["release_values"]
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.generate.__globals__["ROOT"] = root
        self.deploy = root / "apps/demo/deploy"
        self.deploy.mkdir(parents=True)
        self.values = self.deploy / "values.yaml"
        self.values.write_text("image: {tag: v1.2.3}")
        self.app = root / module["APPS"] / "app-demo/app.yaml"
        self.app.parent.mkdir(parents=True)

    def test_migration(self):
        self.app.write_text(self.generate("demo", ["--web", "--short-release", "--manual-prune"]))
        spec = yaml.safe_load(self.app.read_text())["spec"]
        self.assertFalse(spec["syncPolicy"]["automated"]["prune"])
        self.assertEqual(spec["sources"][0]["helm"]["releaseName"], "demo")
        self.assertEqual(spec["sources"][0]["path"], "charts/web-app")

    def test_explicit_companion(self):
        sibling = self.deploy / "values-reader.yaml"
        sibling.write_text("team: duplicate")
        self.assertEqual(len(yaml.safe_load(self.generate("demo"))["spec"]["sources"]), 2)
        options = ["--web", "--companion", "reader"]
        with self.assertRaises(SystemExit):
            self.generate("demo", options)
        sibling.write_text("image: {tag: v1.0.0}")
        self.app.write_text(self.generate("demo", options))
        sources = yaml.safe_load(self.app.read_text())["spec"]["sources"]
        self.assertEqual(sources[-1]["helm"]["releaseName"], "app-reader")
        self.assertEqual(self.resolve("demo"), self.values)
        self.values.write_text("image: {digest: example}")
        with self.assertRaises(SystemExit):
            self.resolve("demo")
