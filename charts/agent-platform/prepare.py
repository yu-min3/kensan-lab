"""Prepare Helm values and a private Gateway config from the canonical sources."""

import argparse
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile

import yaml


PLATFORM = Path(__file__).resolve().parents[2] / "apps" / "agent-platform"
sys.path[:0] = [str(PLATFORM / "registry"), str(PLATFORM / "gateway")]

from compile_gateway import GatewaySettings, compile_gateway
from compile_registry import RegistryLoader, compile_registry


PREFIX = r"[a-z](?:[a-z0-9-]{0,47}[a-z0-9])?"


def prepare(registry, settings, release, namespace, evaluation):
    if not re.fullmatch(PREFIX, release) or not re.fullmatch(PREFIX, namespace):
        raise ValueError("release and namespace must be DNS labels of at most 49 characters")
    platform = registry["agentPlatform"]
    workloads = platform["workloads"]
    if any(workload["namespace"] != namespace for workload in workloads.values()):
        raise ValueError("registered runtimes must belong to the target namespace")

    credentials = defaultdict(set)
    for route in platform["routes"]["models"].values():
        for model in route["models"].values():
            ref = model["credentialRef"]
            credentials[ref["name"]].add(ref["key"])

    config = compile_gateway(registry, settings)
    # agentgateway exposes the admin server separately from the serving listeners.
    config.setdefault("config", {}).update({"adminAddr": "off", "statsAddr": "off", "readinessAddr": "off"})
    gateway_bytes = (json.dumps(config, sort_keys=True, indent=2) + "\n").encode()
    digest = hashlib.sha256(gateway_bytes).hexdigest()
    overlay = {
        "platform": "evaluation.yaml",
        "compat": "evaluation-compat.yaml",
    }[evaluation]
    collector = {
        name: (PLATFORM / "telemetry" / source).read_text(encoding="utf-8")
        for name, source in (("collector.yaml", "collector.yaml"), ("evaluation.yaml", overlay))
    }

    return {
        "generated": {
            "release": release,
            "namespace": namespace,
            "audience": settings.audience,
            "gatewayConfigSha256": digest,
            "providerCredentials": {
                secret: sorted(keys) for secret, keys in sorted(credentials.items())
            },
            "collectorFiles": collector,
            "workloads": {
                agent: {
                    **workload,
                    "requiresRelease": bool(
                        platform["releaseInputs"][agent]["prompts"]
                        or "config" in platform["releaseInputs"][agent]
                    ),
                }
                for agent, workload in sorted(workloads.items())
            },
        }
    }, gateway_bytes


def write_private(path, content):
    # Link the completed private file without replacing an existing revision.
    with NamedTemporaryFile(dir=path.parent) as output:
        output.write(content)
        output.flush()
        os.link(output.name, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", type=Path)
    parser.add_argument("--release", required=True)
    parser.add_argument("--namespace", required=True)
    parser.add_argument("--issuer", required=True)
    parser.add_argument("--audience", required=True)
    parser.add_argument("--judge-model", required=True)
    parser.add_argument("--judge-key-hash-file", type=Path, required=True)
    parser.add_argument("--gateway-output", type=Path, required=True)
    parser.add_argument("--evaluation", choices=("platform", "compat"), default="platform")
    args = parser.parse_args()
    try:
        registry = compile_registry(
            yaml.load(args.registry.read_text(encoding="utf-8"), Loader=RegistryLoader)
        )
        settings = GatewaySettings(
            issuer=args.issuer,
            audience=args.audience,
            jwks_file=Path("/etc/agentgateway/jwks/jwks.json"),
            credential_root=Path("/etc/agentgateway/provider"),
            judge_model=args.judge_model,
            judge_key_hash=args.judge_key_hash_file.read_text(encoding="utf-8").strip(),
            otlp_endpoint=(
                f"http://{args.release}-otel-internal.{args.namespace}.svc.cluster.local:4317"
            ),
        )
        values, gateway = prepare(registry, settings, args.release, args.namespace, args.evaluation)
        write_private(args.gateway_output, gateway)
    except (OSError, ValueError, yaml.YAMLError) as error:
        print(f"agent-platform: {error}", file=sys.stderr)
        return 1
    print(json.dumps(values, sort_keys=True, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
