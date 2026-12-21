"""Render agentgateway v1.8.1 configuration from compiled registry values."""

import argparse
from collections import defaultdict
from dataclasses import dataclass
import ipaddress
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


JWT_PORT = 8080
JUDGE_PORT = 8082
JUDGE_PATH = "/v1/chat/completions"
MODEL_PATHS = {JUDGE_PATH, "/v1/responses"}
DNS_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
SUBJECT = rf"system:serviceaccount:{DNS_LABEL}:{DNS_LABEL}"
SECRET_NAME = rf"{DNS_LABEL}(?:\.{DNS_LABEL})*"
SECRET_KEY = r"(?!\.{1,2}$)(?!\.\.)[a-zA-Z0-9._-]{1,253}"
AGENT_PATH = r"/agents(?:/[a-z0-9]+(?:[-_][a-z0-9]+)*)+"
CLIENT_CREDENTIAL_HEADERS = ["proxy-authorization", "x-api-key", "cookie"]
CREDENTIAL_HEADERS = ["authorization", *CLIENT_CREDENTIAL_HEADERS]


@dataclass(frozen=True)
class GatewaySettings:
    issuer: str
    audience: str
    jwks_file: Path
    credential_root: Path
    judge_model: str
    judge_key_hash: str
    bind_address: str = "0.0.0.0"
    jwt_port: int = JWT_PORT
    judge_port: int = JUDGE_PORT
    openai_base_url: str | None = None
    otlp_endpoint: str | None = None
    otlp_protocol: str = "grpc"


def checked_string(value, pattern, label):
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ValueError(f"{label} is invalid")
    return value


def check_settings(settings):
    issuer = urlsplit(settings.issuer)
    if issuer.scheme != "https" or not issuer.hostname or issuer.username or issuer.password:
        raise ValueError("issuer must be an HTTPS URL")
    if not settings.audience.strip() or settings.audience != settings.audience.strip():
        raise ValueError("audience must be nonempty with no surrounding whitespace")
    if not settings.jwks_file.is_absolute() or not settings.credential_root.is_absolute():
        raise ValueError("JWKS and credential root paths must be absolute")
    checked_string(settings.judge_model, DNS_LABEL, "scoring model name")
    checked_string(settings.judge_key_hash, r"sha256:[a-f0-9]{64}", "scoring key digest")
    ipaddress.ip_address(settings.bind_address)
    ports = {settings.jwt_port, settings.judge_port}
    if len(ports) != 2 or not all(1 <= port <= 65535 for port in ports):
        raise ValueError("listeners require two distinct TCP ports")
    if settings.openai_base_url:
        url = urlsplit(settings.openai_base_url)
        local_http = url.scheme == "http" and url.hostname in {"127.0.0.1", "::1", "localhost"}
        if (
            not url.hostname or (url.scheme != "https" and not local_http)
            or url.username or url.password or url.query or url.fragment
        ):
            raise ValueError("OpenAI base URL must be HTTPS or a loopback HTTP URL")
    if settings.otlp_endpoint is not None:
        endpoint = urlsplit(settings.otlp_endpoint)
        if (
            endpoint.scheme not in {"http", "https"} or not endpoint.hostname
            or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment
        ):
            raise ValueError("OTLP endpoint must be an HTTP(S) URL without credentials, query or fragment")
        if settings.otlp_protocol not in {"grpc", "http"}:
            raise ValueError("OTLP protocol must be grpc or http")


def post_to(path):
    return f'request.method == "POST" && request.path == {json.dumps(path)}'


def jwt_access(path, subjects):
    if not isinstance(subjects, list):
        raise ValueError(f"allowedSubjects must be a list for {path}")
    for value in subjects:
        checked_string(value, SUBJECT, f"JWT subject for {path}")
    if not subjects:
        return "false"
    return f"{post_to(path)} && jwt.sub in {json.dumps(sorted(set(subjects)))}"


def authorization(expressions):
    rules = sorted(set(expressions) - {"false"}) or ["false"]
    return {"rules": [{"allow": rule} for rule in rules]}


def service_address(backend):
    service = checked_string(backend["service"], DNS_LABEL, "backend service")
    namespace = checked_string(backend["namespace"], DNS_LABEL, "backend namespace")
    port = backend["port"]
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("backend port is invalid")
    return f"{service}.{namespace}.svc.cluster.local:{port}"


def compile_agent_routes(agent_routes, resolve_backend):
    routes = []
    gateway_rules = []
    for index, (path, route) in enumerate(sorted(agent_routes.items())):
        checked_string(path, AGENT_PATH, "agent path")
        checked_string(route["method"], "POST", "agent method")
        rule = jwt_access(path, route["allowedSubjects"])
        gateway_rules.append(rule)
        routes.append({
            "name": f'{checked_string(route["agent"], DNS_LABEL, "agent name")}-{index}',
            "gateways": ["workload-jwt"],
            "matches": [{"path": {"exact": path}, "method": "POST"}],
            "policies": {"requestHeaderModifier": {"remove": CREDENTIAL_HEADERS}},
            "backends": [{"host": resolve_backend(route["backend"])}],
        })
    return routes, gateway_rules


def compile_model_routes(model_routes, settings):
    models = {}
    model_rules = defaultdict(list)
    gateway_rules = []
    if settings.judge_model not in model_routes.get(JUDGE_PATH, {}).get("models", {}):
        raise ValueError("scoring model must be registered on /v1/chat/completions")

    for path, route in sorted(model_routes.items()):
        if path not in MODEL_PATHS or route["method"] != "POST":
            raise ValueError("unsupported model method or path")
        for alias, model in sorted(route["models"].items()):
            checked_string(alias, DNS_LABEL, "model alias")
            jwt_rule = jwt_access(path, model["allowedSubjects"])
            model_rules[alias].append(jwt_rule)
            gateway_rules.append(jwt_rule)

            checked_string(model["provider"], "openai", "model provider")
            ref = model["credentialRef"]
            secret = checked_string(ref["name"], SECRET_NAME, "provider Secret name")
            key = checked_string(ref["key"], SECRET_KEY, "provider Secret key")
            params = {
                "model": checked_string(
                    model["upstreamModel"],
                    r"[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*",
                    "upstream model",
                ),
                "apiKey": {"file": str(settings.credential_root / secret / key)},
            }
            if settings.openai_base_url:
                params["baseUrl"] = settings.openai_base_url
            spec = {
                "name": alias,
                "provider": "openai",
                "params": params,
                "requestHeaders": {"remove": [*CLIENT_CREDENTIAL_HEADERS, "x-turn-delegation"]},
            }
            if models.setdefault(alias, spec) != spec:
                raise ValueError(f"model {alias} has inconsistent upstream settings across paths")

    model_rules[settings.judge_model].append(
        f'{post_to(JUDGE_PATH)} && has(apiKey.platformAccess) '
        '&& apiKey.platformAccess == "judge"'
    )
    for alias, model in models.items():
        model["authorization"] = authorization(model_rules[alias])
    return list(models.values()), gateway_rules


def compile_gateway(values, settings, resolve_backend=service_address):
    """Produce the complete standalone routing policy for the two new listeners."""
    check_settings(settings)
    platform = values["agentPlatform"]
    if type(platform["schemaVersion"]) is not int or platform["schemaVersion"] != 1:
        raise ValueError("unsupported registry schemaVersion")
    routes = platform["routes"]
    agent_routes, agent_rules = compile_agent_routes(routes["agents"], resolve_backend)
    llm_models, llm_rules = compile_model_routes(routes["models"], settings)
    config = {
        "gateways": {
            "workload-jwt": {
                "bindAddress": settings.bind_address,
                "port": settings.jwt_port,
                "jwtAuth": {
                    "mode": "strict",
                    "issuer": settings.issuer,
                    "audiences": [settings.audience],
                    "jwks": {"file": str(settings.jwks_file)},
                    "preserveToken": False,
                    "jwtValidationOptions": {"requiredClaims": ["aud", "exp", "iss", "sub"]},
                },
                "authorization": authorization(agent_rules + llm_rules),
            },
            "scoring-key": {
                "bindAddress": settings.bind_address,
                "port": settings.judge_port,
                "apiKey": {
                    "mode": "strict",
                    "keys": [{
                        "keyHash": settings.judge_key_hash,
                        "allowedModels": [settings.judge_model],
                        "metadata": {"platformAccess": "judge"},
                    }],
                },
                "authorization": authorization([post_to(JUDGE_PATH)]),
            },
        },
        "llm": {"gateways": ["workload-jwt", "scoring-key"], "models": llm_models},
        "routes": agent_routes,
    }
    if settings.otlp_endpoint is not None:
        config["config"] = {
            "tracing": {
                "otlpEndpoint": settings.otlp_endpoint,
                "otlpProtocol": settings.otlp_protocol,
                "randomSampling": True,
            }
        }
    return config


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("values", type=Path, help="JSON produced by compile_registry.py")
    parser.add_argument("--issuer", required=True)
    parser.add_argument("--audience", required=True)
    parser.add_argument("--jwks-file", type=Path, required=True)
    parser.add_argument("--credential-root", type=Path, required=True)
    parser.add_argument("--judge-model", required=True)
    parser.add_argument("--judge-key-hash-file", type=Path, required=True)
    parser.add_argument("--bind-address", default="0.0.0.0")
    parser.add_argument("--otlp-endpoint", help="OTLP Collector URL for Gateway traces")
    parser.add_argument("--otlp-protocol", choices=("grpc", "http"), default="grpc")
    args = parser.parse_args(argv)
    try:
        settings = GatewaySettings(
            args.issuer, args.audience, args.jwks_file, args.credential_root, args.judge_model,
            args.judge_key_hash_file.read_text(encoding="utf-8").strip(), args.bind_address,
            otlp_endpoint=args.otlp_endpoint, otlp_protocol=args.otlp_protocol,
        )
        values = json.loads(args.values.read_text(encoding="utf-8"))
        config = compile_gateway(values, settings)
    except (KeyError, TypeError, AttributeError, OSError, ValueError) as error:
        print(f"gateway: {error}", file=sys.stderr)
        return 1
    print(json.dumps(config, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
