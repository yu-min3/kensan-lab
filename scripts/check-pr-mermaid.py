#!/usr/bin/env python3
"""Render PR diagrams locally. Optionally verify the submitted body against the draft."""

import argparse
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def diagrams(body):
    if "mermaid" not in body.lower():
        return
    from markdown_it import MarkdownIt

    for token in MarkdownIt("commonmark").parse(body):
        if token.type == "fence" and token.info.strip().lower() == "mermaid":
            yield token.map[0] + 1, token.content


def check(body):
    count = 0
    for line, source in diagrams(body):
        if not source.strip():
            raise ValueError(f"{line} 行目の Mermaid が空です")
        cli = ["mmdc"] if shutil.which("mmdc") else ["npx", "--yes", "@mermaid-js/mermaid-cli@12.0.0"]
        with tempfile.TemporaryDirectory() as tmp:
            chart = Path(tmp) / "diagram.mmd"
            chart.write_text(source, encoding="utf-8")
            for theme in ("default", "dark"):
                output = chart.with_suffix(f".{theme}.svg")
                print(f"Mermaid {line} 行目 ({theme})", flush=True)
                subprocess.run([*cli, "-i", chart, "-o", output, "-t", theme], check=True)
                if not output.exists() or "<svg" not in output.read_text(encoding="utf-8"):
                    raise ValueError(f"{line} 行目の SVG を生成できませんでした")
        count += 1
    print(f"Mermaid 描画済み {count} 件")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("draft", type=argparse.FileType("r", encoding="utf-8"))
    parser.add_argument("--pr", help="GitHub の PR 番号または URL")
    args = parser.parse_args()
    body = args.draft.read()
    if args.pr:
        submitted = subprocess.check_output(
            ["gh", "pr", "view", args.pr, "--json", "body", "--jq", ".body"],
            encoding="utf-8",
        )
        if submitted.rstrip("\n") != body.rstrip("\n"):
            raise ValueError("GitHub の PR 本文と下書きが異なります。差分を確認してください")
        body = submitted
    check(body)


if __name__ == "__main__":
    try:
        main()
    except (ImportError, OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
