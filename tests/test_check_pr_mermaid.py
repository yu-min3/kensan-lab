import importlib.util
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).parents[1] / "scripts" / "check-pr-mermaid.py"
SPEC = importlib.util.spec_from_file_location("check_pr_mermaid", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class MermaidTest(unittest.TestCase):
    def test_preserves_links_and_ignores_fenced_examples(self):
        body = """````markdown
```mermaid
example
```
````
```mermaid
flowchart LR
  B ~~~ A
```
~~~mermaid
flowchart TD
  A --> B
~~~
"""
        self.assertEqual(list(MODULE.diagrams(body)), [
            (6, "flowchart LR\n  B ~~~ A\n"),
            (10, "flowchart TD\n  A --> B\n"),
        ])

    @patch("subprocess.run")
    def test_no_chart_needs_no_renderer(self, run):
        MODULE.check("## Why\nタグ更新")
        run.assert_not_called()

    def test_empty_chart_fails(self):
        with self.assertRaises(ValueError):
            MODULE.check("```mermaid\n```")

    @patch("subprocess.run")
    def test_checks_both_themes_and_propagates_failure(self, run):
        def render(cmd, check):
            self.assertTrue(check)
            source = cmd[cmd.index("-i") + 1].read_text()
            if "B ``` A" in source:
                raise subprocess.CalledProcessError(1, cmd)
            cmd[cmd.index("-o") + 1].write_text("<svg/>")

        run.side_effect = render
        with self.assertRaises(subprocess.CalledProcessError):
            MODULE.check("```mermaid\nflowchart LR\nB ~~~ A\n```\n"
                         "```mermaid\nflowchart LR\nB ``` A\n```")
        self.assertEqual([c.args[0][-1] for c in run.call_args_list],
                         ["default", "dark", "default"])
