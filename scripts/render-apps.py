#!/usr/bin/env python3
"""Render each app-base release whose chart and values are in this repository."""
from pathlib import Path
import subprocess

import yaml

ROOT = Path(__file__).resolve().parents[1]
REPO = "https://github.com/yu-min3/kensan-lab"


def render(app):
    spec = app["spec"]
    sources = spec.get("sources", [])
    refs = {s["ref"]: s["repoURL"] for s in sources if "ref" in s}
    for source in sources:
        if source.get("path") != "charts/app-base" or source["repoURL"] != REPO:
            continue
        helm = source["helm"]
        release = helm.get("releaseName", app["metadata"]["name"])
        namespace = spec["destination"]["namespace"]
        files = []
        for value in helm["valueFiles"]:
            ref, path = value.split("/", 1)
            if refs[ref.removeprefix("$")] != REPO:
                print(f"{release}: skipping external values")
                break
            files.extend(["-f", str((ROOT / path).resolve().relative_to(ROOT))])
        else:
            print(f"{namespace}/{release}:", *files, flush=True)
            subprocess.run(["helm", "template", release, source["path"], "-n", namespace, *files],
                           cwd=ROOT, check=True, stdout=subprocess.DEVNULL)


for manifest in sorted((ROOT / "kubernetes/argocd/applications/apps").rglob("*.yaml")):
    for app in yaml.safe_load_all(manifest.read_text()):
        if app and app.get("kind") == "Application":
            render(app)
