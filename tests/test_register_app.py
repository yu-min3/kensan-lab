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
        self.tag = module["image_tag"]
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

    def test_default_web_app(self):
        def sources(options):
            return yaml.safe_load(self.generate("demo", options))["spec"]["sources"]

        current = sources([])
        self.assertEqual(current[0]["path"], "charts/web-app")
        self.assertEqual(current, sources(["--web"]))
        self.assertEqual(current[0]["helm"]["valueFiles"], ["$values/apps/demo/deploy/values.yaml"])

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
        options = ["--companion", "reader"]
        with self.assertRaises(SystemExit):
            self.generate("demo", options)
        sibling.write_text("image: {tag: v1.0.0}")
        self.app.write_text(self.generate("demo", options))
        sources = yaml.safe_load(self.app.read_text())["spec"]["sources"]
        self.assertEqual(sources[-1]["path"], "charts/web-app")
        self.assertEqual(sources[-1]["helm"]["releaseName"], "app-reader")
        self.assertEqual(self.resolve("demo"), self.values)
        self.values.write_text("image: {digest: example}")
        with self.assertRaises(SystemExit):
            self.tag(self.resolve("demo"))

    def test_image_tag_formats(self):
        for source in [
            'image: {repository: demo, tag: v1.2.3}\n',
            'image:\n  tag: "v1.2.3" # コメント\n',
            "image:\r\n  tag: 'v1.2.3'\r\n",
        ]:
            with self.subTest(source=source):
                text = 'other: {tag: old}\n' + source + 'nested:\n  tag: untouched\n'
                self.values.write_bytes(text.encode())
                self.assertEqual(self.tag(self.values), "v1.2.3")
                self.tag(self.values, ("v1.2.3", "v1.2.4"))
                self.assertEqual(self.values.read_bytes(), text.replace("v1.2.3", "v1.2.4").encode())

    def test_reject_ambiguous_or_stale_tag(self):
        for source in [
            'image: {tag: v1.2.3, tag: v1.2.3}',
            'image: {tag: v1.2.4}',
            'image: {tag: v1.2.3, digest: sha256:abc}',
            'image: {tag: &version v1.2.3}\nother: *version',
            'image: &image {tag: v1.2.3}\nother: *image',
            'image: {}\nother: {tag: v1.2.3}',
        ]:
            with self.subTest(source=source):
                self.values.write_text(source)
                with self.assertRaises(SystemExit):
                    self.tag(self.values, ("v1.2.3", "v1.2.4"))
                self.assertEqual(self.values.read_text(), source)
