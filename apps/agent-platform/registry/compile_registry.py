"""Validate Agent Platform registrations and emit deterministic Helm values."""

import argparse
from collections import defaultdict
import json
from pathlib import Path
import re
import sys

import yaml


DNS_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
SERVICE = r"[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?"
SECRET_NAME = rf"{DNS_LABEL}(?:\.{DNS_LABEL})*"
SECRET_KEY = r"[a-zA-Z0-9._-]{1,253}"
SUBJECT_ID = rf"{DNS_LABEL}/{DNS_LABEL}"
IMAGE = r"[a-z0-9][a-z0-9._:/-]*@sha256:[a-f0-9]{64}"
AGENT_ROUTE = r"POST (/agents(?:/[a-z0-9]+(?:[-_][a-z0-9]+)*)+)"
MODEL_PATHS = {"/v1/chat/completions", "/v1/responses"}
MODEL_ID = r"[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*"
VERSIONED_NAME = rf"({MODEL_ID})@([1-9][0-9]{{0,9}})"


class RegistryError(ValueError):
    """An invalid registration must stop generation."""


class RegistryLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        seen = set()
        for key_node, _ in node.value:
            key = self.construct_object(key_node)
            line = key_node.start_mark.line + 1
            if not isinstance(key, str):
                raise RegistryError(f"line {line}: mapping keys must be strings")
            if key in seen:
                raise RegistryError(f"line {line}: duplicate mapping key {key!r}")
            seen.add(key)
        return super().construct_mapping(node, deep=deep)


def mapping(value, where, required, optional=()):
    if not isinstance(value, dict):
        raise RegistryError(f"{where}: expected a mapping")
    if missing := set(required) - value.keys():
        raise RegistryError(f"{where}: missing fields {', '.join(sorted(missing))}")
    if unknown := value.keys() - set(required) - set(optional):
        raise RegistryError(f"{where}: unknown fields {', '.join(sorted(unknown))}")
    return value


def match(value, pattern, where):
    result = re.fullmatch(pattern, value) if isinstance(value, str) else None
    if result is None:
        raise RegistryError(f"{where}: invalid value")
    return result


def strings(values, pattern, where):
    if not isinstance(values, list):
        raise RegistryError(f"{where}: expected a list")
    for index, value in enumerate(values):
        match(value, pattern, f"{where}[{index}]")
    if len(values) != len(set(values)):
        raise RegistryError(f"{where}: duplicate value")
    return sorted(values)


def entries(values, where, identifier, pattern, required, optional=()):
    if not isinstance(values, list):
        raise RegistryError(f"{where}: expected a list")
    seen = set()
    for index, value in enumerate(values):
        entry = mapping(value, f"{where}[{index}]", (identifier, *required), optional)
        name = match(entry[identifier], pattern, f"{where}[{index}].{identifier}")[0]
        if name in seen:
            raise RegistryError(f"{where}: duplicate registration {name}")
        seen.add(name)
        yield name, entry, f"{where}[{name}]"


def check_references(values, known, where):
    if unknown := set(values) - known.keys():
        raise RegistryError(f"{where}: unknown references {', '.join(sorted(unknown))}")


def subject(caller_id):
    namespace, account = caller_id.split("/")
    return f"system:serviceaccount:{namespace}:{account}"


def versioned_reference(value, where):
    name, version = match(value, VERSIONED_NAME, where).groups()
    return {"name": name, "version": int(version)}


def read_models(values):
    fields = ("provider", "upstreamModel", "apiPaths", "credentialRef")
    models = {}
    for name, model, where in entries(values, "models", "model", DNS_LABEL, fields):
        provider = match(model["provider"], DNS_LABEL, f"{where}.provider")[0]
        upstream_model = match(model["upstreamModel"], MODEL_ID, f"{where}.upstreamModel")[0]
        paths = strings(model["apiPaths"], r"/[a-z0-9/]+", f"{where}.apiPaths")
        if not paths or set(paths) - MODEL_PATHS:
            raise RegistryError(f"{where}.apiPaths: expected supported inference paths")
        ref = mapping(model["credentialRef"], f"{where}.credentialRef", ("name", "key"))
        secret_name = match(ref["name"], SECRET_NAME, f"{where}.credentialRef.name")[0]
        if len(secret_name) > 253:
            raise RegistryError(f"{where}.credentialRef.name: exceeds 253 characters")
        secret_key = match(ref["key"], SECRET_KEY, f"{where}.credentialRef.key")[0]
        models[name] = {
            "provider": provider,
            "upstreamModel": upstream_model,
            "apiPaths": paths,
            "credentialRef": {"name": secret_name, "key": secret_key},
        }
    return models


def read_callers(values, models):
    callers = {}
    for name, entry, where in entries(values, "callers", "caller", SUBJECT_ID, (), ("allowModels",)):
        allowed = strings(entry.get("allowModels", []), DNS_LABEL, f"{where}.allowModels")
        check_references(allowed, models, f"{where}.allowModels")
        callers[name] = allowed
    return callers


def read_tools(values, agents):
    tools = {}
    for name, entry, where in entries(values, "toolPolicy", "tool", VERSIONED_NAME, ("allowAgents",)):
        allowed = strings(entry["allowAgents"], DNS_LABEL, f"{where}.allowAgents")
        check_references(allowed, agents, f"{where}.allowAgents")
        tools[name] = allowed
    return tools


def compile_agents(agents, callers, models, tools):
    workloads = {}
    routes = {}
    releases = {}
    model_subjects = defaultdict(set)
    runtime_subjects = set()
    service_names = set()
    for name, (agent, where) in agents.items():
        namespace = match(agent["namespace"], DNS_LABEL, f"{where}.namespace")[0]
        account = match(agent["serviceAccount"], DNS_LABEL, f"{where}.serviceAccount")[0]
        image = match(agent["image"], IMAGE, f"{where}.image (image digest required)")[0]
        service, port = match(
            agent["service"], rf"({SERVICE}):([1-9][0-9]{{0,4}})", f"{where}.service"
        ).groups()
        if int(port) > 65535:
            raise RegistryError(f"{where}.service: port must be between 1 and 65535")
        service_id = (namespace, service)
        if service_id in service_names:
            raise RegistryError(f"{where}.service: duplicate backend service {namespace}/{service}")
        service_names.add(service_id)

        runtime_id = f"{namespace}/{account}"
        if runtime_id in runtime_subjects:
            raise RegistryError(f"{where}.serviceAccount: duplicate runtime identity {runtime_id}")
        runtime_subjects.add(runtime_id)
        if callers.get(runtime_id):
            raise RegistryError(f"{where}.allowModels: grant runtime model access here only")

        allowed_callers = strings(agent["allowCallers"], SUBJECT_ID, f"{where}.allowCallers")
        check_references(allowed_callers, callers, f"{where}.allowCallers")
        allowed_models = strings(agent["allowModels"], DNS_LABEL, f"{where}.allowModels")
        check_references(allowed_models, models, f"{where}.allowModels")
        for model in allowed_models:
            model_subjects[model].add(subject(runtime_id))

        tool_names = strings(agent.get("tools", []), VERSIONED_NAME, f"{where}.tools")
        check_references(tool_names, tools, f"{where}.tools")
        for tool_name in tool_names:
            if name not in tools[tool_name]:
                raise RegistryError(f"{where}.tools: tool {tool_name} is not permitted")

        prompt_refs = agent.get("prompts", {})
        if not isinstance(prompt_refs, dict):
            raise RegistryError(f"{where}.prompts: expected a mapping")
        prompts = {}
        for stage, ref in prompt_refs.items():
            match(stage, r"[a-z][a-z0-9_\-]*", f"{where}.prompts stage")
            prompts[stage] = versioned_reference(ref, f"{where}.prompts.{stage}")

        release = {
            "image": image,
            "prompts": prompts,
            "tools": tool_names,
            "models": {
                model: {key: models[model][key] for key in ("provider", "upstreamModel", "apiPaths")}
                for model in allowed_models
            },
        }
        if "config" in agent:
            release["config"] = versioned_reference(agent["config"], f"{where}.config")
        releases[name] = release

        backend = {"namespace": namespace, "service": service, "port": int(port)}
        workloads[name] = {**backend, "image": image, "serviceAccount": account}
        route_values = agent["route"]
        if isinstance(route_values, str):
            route_values = [route_values]
        normalized_routes = strings(route_values, AGENT_ROUTE, f"{where}.route")
        if not normalized_routes:
            raise RegistryError(f"{where}.route: expected at least one path")
        for route in normalized_routes:
            method, path = route.split(" ")
            if path in routes:
                raise RegistryError(f"{where}.route: duplicate public path {path}")
            routes[path] = {
                "agent": name,
                "method": method,
                "backend": backend,
                "allowedSubjects": sorted(subject(caller) for caller in allowed_callers),
            }
    return workloads, routes, releases, model_subjects


def compile_model_routes(models, callers, model_subjects):
    for caller_id, allowed_models in callers.items():
        for name in allowed_models:
            model_subjects[name].add(subject(caller_id))

    routes = {}
    for name, model in models.items():
        for path in model["apiPaths"]:
            route = routes.setdefault(path, {"method": "POST", "models": {}})
            route["models"][name] = {
                "provider": model["provider"],
                "upstreamModel": model["upstreamModel"],
                "credentialRef": model["credentialRef"],
                "allowedSubjects": sorted(model_subjects[name]),
            }
    return routes


def compile_registry(document):
    """Return chart inputs after validating the whole registration document."""
    registry = mapping(
        document, "registry", ("schemaVersion", "agents", "models", "callers"), ("toolPolicy",)
    )
    if type(registry["schemaVersion"]) is not int or registry["schemaVersion"] != 1:
        raise RegistryError("registry.schemaVersion: expected 1")

    agent_fields = (
        "image", "namespace", "route", "service", "serviceAccount", "allowCallers", "allowModels"
    )
    agents = {
        name: (agent, where)
        for name, agent, where in entries(
            registry["agents"], "agents", "agent", DNS_LABEL, agent_fields, ("prompts", "config", "tools")
        )
    }
    models = read_models(registry["models"])
    callers = read_callers(registry["callers"], models)
    tools = read_tools(registry.get("toolPolicy", []), agents)
    workloads, agent_routes, releases, model_subjects = compile_agents(agents, callers, models, tools)
    return {
        "agentPlatform": {
            "schemaVersion": 1,
            "workloads": workloads,
            "routes": {
                "agents": agent_routes,
                "models": compile_model_routes(models, callers, model_subjects),
            },
            "releaseInputs": releases,
        }
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", type=Path, help="registration YAML")
    args = parser.parse_args(argv)
    try:
        document = yaml.load(args.registry.read_text(encoding="utf-8"), Loader=RegistryLoader)
        values = compile_registry(document)
    except yaml.YAMLError as error:
        mark = getattr(error, "problem_mark", None)
        location = f" at line {mark.line + 1}, column {mark.column + 1}" if mark else ""
        print(f"registry: invalid YAML{location}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as error:
        print(f"registry: {error}", file=sys.stderr)
        return 1
    print(json.dumps(values, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
