"""Exercise the Argo CD source contract independently of Helm output."""
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
renderer = runpy.run_path(str(ROOT / "scripts/render-apps.py"))


class RenderTest(unittest.TestCase):
    def setUp(self):
        self.app = {"metadata": {"name": "widget"}, "spec": {"destination": {"namespace": "app-widget"}}}
        self.chart = {"path": "charts/web-app", "targetRevision": "main",
                      "helm": {"valueFiles": ["$values/widget.yaml"]}}
        self.values = {"repoURL": renderer["REPO"], "targetRevision": "main"}
        self.releases = {}

    def render(self):
        renderer["render_release"](ROOT, self.app, self.chart, {"values": self.values}, self.releases)

    @patch("subprocess.check_output")
    def test_empty_documents_do_not_hide_routes(self, helm):
        helm.return_value = b"---\n# empty\n---\nkind: HTTPRoute\nmetadata: {name: widget}\n"
        self.render()
        self.assertIn("HTTPRoute/app-widget/widget", self.releases["app-widget/widget"])

    @patch("subprocess.check_output")
    def test_pinned_chart_with_local_main_values(self, helm):
        self.chart["targetRevision"] = "a" * 40
        with self.assertRaisesRegex(ValueError, "same revision"):
            self.render()
        helm.assert_not_called()

    @patch("subprocess.check_output")
    def test_external_values_remain_outside_local_render(self, helm):
        self.chart["targetRevision"] = "a" * 40
        self.values["repoURL"] = "https://example.org/widget"
        self.render()
        helm.assert_not_called()


if __name__ == "__main__":
    unittest.main()
