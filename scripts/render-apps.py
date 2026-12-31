#!/usr/bin/env python3
"""Render local app-base releases. Compare two checkouts without publishing values."""
import argparse
from pathlib import Path
import io
import re
import subprocess
import tarfile
import tempfile

import yaml

ROOT = Path(__file__).resolve().parents[1]
REPO = "https://github.com/yu-min3/kensan-lab"


def chart_path(root, revision, cache):
    # main is only valid on the pre-migration side of a comparison.
    if revision == "main" and root != ROOT:
        return root / "charts/app-base"
    if not re.fullmatch(r"[0-9a-f]{40}", str(revision)):
        raise ValueError(f"Expected a pinned app-base commit, got {revision}")
    dest = cache / revision
    if not dest.exists():
        archive = subprocess.check_output(
            ["git", "archive", "--format=tar", revision, "charts/app-base"], cwd=ROOT
        )
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            tar.extractall(dest, filter="data")
    return dest / "charts/app-base"


def render(root, cache):
    releases = {}
    for manifest in sorted((root / "kubernetes/argocd/applications/apps").rglob("*.yaml")):
        for app in yaml.safe_load_all(manifest.read_text()):
            if not app or app.get("kind") != "Application":
                continue
            sources = app["spec"].get("sources", [])
            refs = {s["ref"]: s["repoURL"] for s in sources if "ref" in s}
            for source in sources:
                if source.get("path") != "charts/app-base" or source["repoURL"] != REPO:
                    continue
                render_release(root, app, source, refs, releases, cache)
    if not releases:
        raise ValueError("No in-repo app-base releases found")
    return releases


def render_release(root, app, source, refs, releases, cache):
    helm = source["helm"]
    release = helm.get("releaseName", app["metadata"]["name"])
    namespace = app["spec"]["destination"]["namespace"]
    files = [value.split("/", 1) for value in helm["valueFiles"]]
    if any(refs[ref.removeprefix("$")] != REPO for ref, _ in files):
        print(f"{release}: skipping external values")
        return
    chart = chart_path(root, source["targetRevision"], cache)
    args = ["helm", "template", release, chart, "-n", namespace]
    for _, path in files:
        args.extend(["-f", (root / path).resolve().relative_to(root)])
    key = f"{namespace}/{release}"
    if key in releases:
        raise ValueError(f"Duplicate release: {key}")
    resources = releases[key] = {}
    output = subprocess.check_output(args, cwd=root)
    for obj in yaml.safe_load_all(output):
        if not obj:
            continue
        meta = obj["metadata"]
        identity = "/".join([obj["kind"], meta.get("namespace", namespace), meta["name"]])
        if identity in resources:
            raise ValueError(f"Duplicate resource: {key} {identity}")
        resources[identity] = {k: yaml.safe_dump(v, sort_keys=True) for k, v in obj.items()}
    print(f"{key}: {len(resources)} resources")


def report(before, after):
    rows = ["### app-base · Helm only (local values)",
            "| Namespace / release | Added | Changed | Removed | Unchanged |",
            "|---|---:|---:|---:|---:|"]
    details = []
    for release in sorted(before.keys() | after.keys()):
        old, new = before.get(release, {}), after.get(release, {})
        common = old.keys() & new.keys()
        added, removed = new.keys() - old.keys(), old.keys() - new.keys()
        changed = {key for key in common if old[key] != new[key]}
        rows.append(f"| {release} | {len(added)} | {len(changed)} | {len(removed)} | {len(common - changed)} |")
        for action, keys in [("add", added), ("change", changed), ("remove", removed)]:
            for key in sorted(keys):
                item = f"- {release} · {action} · {key}"
                if action == "change":
                    fields = old[key].keys() | new[key].keys()
                    changed_fields = sorted(f for f in fields if old[key].get(f) != new[key].get(f))
                    item += " (" + ", ".join(changed_fields) + ")"
                details.append(item)
    return "\n".join([*rows, "", *details]) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, help="PR base checkout")
    parser.add_argument("--summary", type=Path, help="GitHub Actions step summary")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        cache = Path(directory)
        current = render(ROOT, cache)
        if args.base:
            diff = report(render(args.base.resolve(), cache), current)
            print(diff)
            if args.summary:
                with args.summary.open("a") as summary:
                    summary.write(diff)
