#!/usr/bin/env python3
"""Render local application releases. Compare two checkouts without publishing values."""
import argparse
from pathlib import Path
import subprocess

import yaml

ROOT = Path(__file__).resolve().parents[1]
REPO = "https://github.com/yu-min3/kensan-lab"


def render(root):
    releases = {}
    for manifest in sorted((root / "kubernetes/argocd/applications/apps").rglob("*.yaml")):
        for app in yaml.safe_load_all(manifest.read_text()):
            if not app or app.get("kind") != "Application":
                continue
            sources = app["spec"].get("sources", [])
            refs = {s["ref"]: s for s in sources if "ref" in s}
            for source in sources:
                if source.get("path") not in ("charts/app-base", "charts/web-app") or source["repoURL"] != REPO:
                    continue
                render_release(root, app, source, refs, releases)
    if not releases:
        raise ValueError("No in-repo application releases found")
    return releases


def render_release(root, app, source, refs, releases):
    helm = source["helm"]
    release = helm.get("releaseName", app["metadata"]["name"])
    namespace = app["spec"]["destination"]["namespace"]
    files = [value.split("/", 1) for value in helm["valueFiles"]]
    values = [refs[ref.removeprefix("$")] for ref, _ in files]
    # repo-server shares a checkout for the chart and same-repository values.
    # Require identical refs so they cannot diverge after the next main commit.
    for ref in values:
        if ref["repoURL"] == REPO and ref["targetRevision"] != source["targetRevision"]:
            raise ValueError(f"{release}: chart and local values must use the same revision")
    if any(ref["repoURL"] != REPO for ref in values):
        print(f"{release}: skipping external values")
        return
    if source["targetRevision"] != "main":
        raise ValueError(f"{release}: refusing to substitute HEAD for a pinned chart")
    args = ["helm", "template", release, source["path"], "-n", namespace]
    for _, path in files:
        args.extend(["-f", (root / path).resolve().relative_to(root)])
    key = f"{namespace}/{release}"
    if key in releases:
        raise ValueError(f"Duplicate release: {key}")
    resources = releases[key] = {}
    output = subprocess.check_output(args, cwd=root)
    for obj in yaml.safe_load_all(output):
        if obj is None:
            continue
        meta = obj["metadata"]
        identity = "/".join([obj["kind"], meta.get("namespace", namespace), meta["name"]])
        if identity in resources:
            raise ValueError(f"Duplicate resource: {key} {identity}")
        resources[identity] = {k: yaml.safe_dump(v, sort_keys=True) for k, v in obj.items()}
    print(f"{key}: {len(resources)} resources")


def report(before, after):
    rows = ["### Application charts · Helm only (local values)",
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
    current = render(ROOT)
    if args.base:
        diff = report(render(args.base.resolve()), current)
        print(diff)
        if args.summary:
            with args.summary.open("a") as summary:
                summary.write(diff)
