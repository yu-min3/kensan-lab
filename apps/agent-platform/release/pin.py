"""Pin one Agent's Langfuse prompts. Only the release digest is public."""

import argparse
import base64
import hashlib
import json
import os
import tempfile
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(name, **query):
    base = os.environ["LANGFUSE_BASE_URL"].rstrip("/")
    url = urlsplit(base)
    if not url.hostname or url.username or url.query or url.fragment:
        raise ValueError("invalid project URL")
    if url.scheme != "https" and not (
        url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1", "::1")
    ):
        raise ValueError("use HTTPS or a loopback port forward")
    credentials = os.environ["LANGFUSE_PUBLIC_KEY"] + ":" + os.environ["LANGFUSE_SECRET_KEY"]
    request = Request(
        base + "/api/public/v2/prompts/" + quote(name, safe="") + "?" + urlencode(query),
        headers={"Authorization": "Basic " + base64.b64encode(credentials.encode()).decode()},
    )
    with build_opener(NoRedirect()).open(request, timeout=15) as response:
        prompt = json.load(response)
    if prompt["name"] != name or type(prompt["version"]) is not int or prompt["version"] < 1:
        raise ValueError("unexpected prompt identity")
    return prompt


def check_config(config, deps):
    if not isinstance(config, dict):
        raise ValueError("expected an object for prompt config")
    if "model" in config and config["model"] not in deps["models"]:
        raise ValueError("model outside the registered dependencies")
    # Schema definitions describe a tool, but cannot grant access to it.
    names = {t.rsplit("@", 1)[0] for t in deps["tools"]}
    for tool in config.get("tools", []):
        name = tool if isinstance(tool, str) else tool.get("function", tool).get("name")
        if name not in names:
            raise ValueError("tool outside the registered dependencies")


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def build(values, agent, get=fetch):
    deps = values["agentPlatform"]["releaseInputs"][agent]
    cache = {}

    def resolve(ref):
        name, version = ref["name"], ref["version"]
        key = name, version
        if key not in cache:
            obj = get(name, version=version)
            if obj["name"] != name or type(obj["version"]) is not int or obj["version"] != version:
                raise ValueError("prompt version mismatch")
            data = {field: obj[field] for field in ("name", "version", "type", "prompt", "config")}
            check_config(data["config"], deps)
            cache[key] = data
        return cache[key]

    prompts = {stage: resolve(ref) for stage, ref in deps["prompts"].items()}
    bundle = {"schema": 1, "agent": agent, **deps, "prompts": prompts}
    if "config" in deps:
        bundle["config"] = resolve(deps["config"])
    return encode(bundle)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def install(data, output, expected=None):
    actual = digest(data)
    if expected is not None and expected != actual:
        raise ValueError("release mismatch")
    with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
            f.close()
            tmp.replace(output)
        finally:
            tmp.unlink(missing_ok=True)
    return actual


def load(path, agent, expected):
    data = path.read_bytes()
    if digest(data) != expected:
        raise ValueError("release mismatch")
    bundle = json.loads(data)
    if bundle["agent"] != agent or bundle["schema"] != 1:
        raise ValueError("wrong runtime bundle")
    return bundle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(required=True, dest="action")
    label = actions.add_parser("resolve")
    label.add_argument("name")
    label.add_argument("label")
    pin = actions.add_parser("pin")
    pin.add_argument("values", type=Path)
    pin.add_argument("agent")
    pin.add_argument("output", type=Path)
    pin.add_argument("--expected")
    args = parser.parse_args()
    if args.action == "resolve":
        obj = fetch(args.name, label=args.label)
        print(f'{args.name}@{obj["version"]}')
    else:
        data = build(json.loads(args.values.read_bytes()), args.agent)
        print(install(data, args.output, args.expected))


if __name__ == "__main__":
    main()
