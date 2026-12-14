"""Read and reconcile the Langfuse public records used by Evaluation Studio."""

import base64
import json
import re
from collections import defaultdict
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener

from evaluation.dataset import NoRedirect, timestamp

JUDGE_METRICS = ("required_capability", "outcome", "evidence_handling")
SUITES = {"regression": ("contract_pass", *JUDGE_METRICS), "year": ("year_exact", "year_result")}
VARIANTS = ("baseline", "candidate")
EARLY_STOP_REASONS = ("release_mismatch", "not_attempted")


def identifier(value, length):
    return isinstance(value, str) and re.fullmatch(f"[0-9a-f]{{{length}}}", value) is not None


def base_url(value):
    parsed = urlsplit(value)
    loopback = parsed.hostname in ("127.0.0.1", "localhost", "::1")
    if (not parsed.hostname or parsed.username is not None or parsed.query or parsed.fragment
            or (parsed.scheme != "https" and not (loopback and parsed.scheme == "http"))):
        raise ValueError("expected an HTTPS or loopback Langfuse base URL")
    return value.rstrip("/")


class LangfuseReader:
    def __init__(self, base, public_key, secret_key, project, *, ui_base=None):
        if not public_key or not secret_key or not re.fullmatch(r"[a-zA-Z0-9_-]+", project):
            raise ValueError("expected Langfuse project credentials and project ID")
        self.base = base_url(base)
        self.ui_base = base_url(ui_base) if ui_base else self.base
        self.project = project
        token = base64.b64encode(f"{public_key}:{secret_key}".encode()).decode()
        self.headers = {"Authorization": f"Basic {token}", "Accept": "application/json"}
        self.opener = build_opener(NoRedirect())

    def pages(self, path, **query):
        seen = set()
        while True:
            request = Request(f"{self.base}/api/public/{path}?{urlencode(query)}",
                              method="GET", headers=self.headers)
            with self.opener.open(request, timeout=20) as response:
                page = json.load(response)
            yield from page["data"]
            cursor = page["meta"].get("cursor")
            if cursor is None:
                return
            if not isinstance(cursor, str) or not cursor or cursor in seen:
                raise ValueError("invalid pagination cursor")
            seen.add(cursor)
            query["cursor"] = cursor

    def observation_url(self, trace, observation):
        return f"{self.ui_base}/project/{self.project}/traces/{trace}?observation={observation}"


def read_comparisons(reader, since):
    comparisons = {}
    subjects = {}
    items = reader.pages("experiment-items", fromStartTime=since, limit=100,
                         fields="core,dataset,io,metadata,itemMetadata,experimentMetadata")
    for item in items:
        run = item.get("experimentMetadata") or {}
        suite = run.get("suite")
        comparison_id, variant = run.get("comparison_id"), run.get("variant")
        if suite not in SUITES or variant not in VARIANTS or not identifier(comparison_id, 32):
            continue
        dataset = {
            "id": item["experimentDatasetId"], "name": run["dataset_name"],
            "version": run["dataset_version"], "digest": run["dataset_sha256"],
        }
        release = run["agent_release"]
        trace, observation = item["traceId"], item["id"]
        if (not identifier(release, 64) or not identifier(dataset["digest"], 64)
                or not identifier(trace, 32) or not identifier(observation, 16)
                or not dataset["id"] or not item["experimentItemVersion"]):
            raise ValueError("invalid fixed evaluation item")
        comparison = comparisons.setdefault(comparison_id, {
            "id": comparison_id, "suite": suite, "dataset": dataset, "time": item["startTime"],
            "runs": {}, "cases": {}, "stopped": False,
        })
        if comparison["dataset"] != dataset or comparison["suite"] != suite:
            raise ValueError("mixed comparison snapshots")
        comparison["time"] = min(comparison["time"], item["startTime"])
        info = {"id": item["experimentId"], "release": release}
        if comparison["runs"].setdefault(variant, info) != info:
            raise ValueError("mixed experiment runs")

        key = item["experimentItemId"]
        check = (item.get("experimentItemMetadata") or {}).get("case")
        details = {"id": key, "label": check, "version": item["experimentItemVersion"],
                   "question": item.get("input"), "expected": item.get("expectedOutput")}
        case = comparison["cases"].setdefault(key, {**details, "sides": {}})
        for field, value in details.items():
            if value is None:
                continue
            if case[field] is not None and case[field] != value:
                raise ValueError("inconsistent pinned item")
            case[field] = value
        if variant in case["sides"] or (trace, observation) in subjects:
            raise ValueError("duplicate evaluated item")

        metadata = item.get("metadata") or {}
        reason = metadata.get("failure_reason")
        if reason in EARLY_STOP_REASONS:
            status = reason
            comparison["stopped"] = True
        elif (item["level"] != "ERROR" and metadata.get("outcome") == "success"
              and isinstance(item.get("output"), str) and item["output"].strip()):
            status = "success"
        else:
            status = "failed"
        side = {
            "trace": trace, "observation": observation, "url": reader.observation_url(trace, observation),
            "status": status, "answer": item.get("output") if status == "success" else None,
            "scores": {}, "models": [], "requested_only_models": [], "prompts": [],
        }
        case["sides"][variant] = side
        if status == "success":
            subjects[trace, observation] = (suite, side, metadata.get("agent_turn_span_id"))

    traces = sorted({trace for trace, _ in subjects})
    for offset in range(0, len(traces), 50):
        batch = traces[offset:offset + 50]
        attach_scores(reader, batch, subjects, since)
        attach_generations(reader, batch, subjects, since)

    for comparison in comparisons.values():
        for case in comparison["cases"].values():
            if case["label"] is None:
                case["label"] = case["id"]
        comparison["cases"] = sorted(comparison["cases"].values(), key=lambda case: (str(case["label"]), case["id"]))
    return sorted(comparisons.values(), key=lambda comparison: comparison["time"], reverse=True)


def attach_scores(reader, traces, subjects, since):
    metrics = sorted({metric for suite in SUITES.values() for metric in suite})
    rows = reader.pages("v3/scores", fields="subject,details", traceId=",".join(traces),
                        name=",".join(metrics), fromTimestamp=since, limit=100)
    for row in rows:
        subject = row.get("subject") or {}
        if subject.get("kind") != "observation":
            continue
        target = subjects.get((subject.get("traceId"), subject.get("id")))
        if not target:
            continue
        suite, side, _ = target
        name = row["name"]
        if name not in SUITES[suite] or row["source"] != ("EVAL" if name in JUDGE_METRICS else "API"):
            continue
        value = row["value"]
        if name in ("contract_pass", "year_exact"):
            if row["dataType"] != "NUMERIC" or type(value) not in (int, float) or value not in (0, 1):
                continue
        elif row["dataType"] != "CATEGORICAL" or not isinstance(value, str):
            continue
        version = (row.get("metadata") or {}).get("evaluator_version_id")
        version = version if isinstance(version, str) and version else None
        scores = side["scores"].setdefault(name, [])
        scores.append(({"value": value, "version": version}, timestamp(row["updatedAt"]), row["id"]))

    for (trace, _), (_, side, _) in subjects.items():
        if trace not in traces:
            continue
        for name, scores in side["scores"].items():
            latest = {}
            for score, _, _ in sorted(scores, key=lambda entry: entry[1:], reverse=True):
                latest.setdefault(score["version"], score)
            side["scores"][name] = list(latest.values())


def attach_generations(reader, traces, subjects, since):
    # Keep the ancestry, as the same trace can contain unrelated generations.
    filter_ = json.dumps([{"type": "stringOptions", "column": "traceId", "operator": "any of", "value": traces}])
    rows = reader.pages("v2/observations", fields="core,basic,metadata,model,prompt",
                        fromStartTime=since, limit=100, filter=filter_)
    children = defaultdict(list)
    for row in rows:
        children[row["traceId"], row["parentObservationId"]].append(row)
    for (trace, _), (_, side, turn) in subjects.items():
        if trace not in traces or not identifier(turn, 16):
            continue
        pending = [turn]
        seen = {turn}
        generations = []
        while pending:
            for row in children[trace, pending.pop()]:
                if row["id"] in seen:
                    continue
                seen.add(row["id"])
                pending.append(row["id"])
                if row["type"] == "GENERATION":
                    generations.append(row)

        models, requested_only = set(), set()
        missing_model = False
        for row in sorted(generations, key=lambda call: (timestamp(call["startTime"]), call["id"])):
            prompt, version = row.get("promptName"), row.get("promptVersion")
            if isinstance(prompt, str) and prompt.strip() and type(version) is int and version > 0:
                side["prompts"].append({
                    "name": prompt, "version": version,
                    "url": reader.observation_url(trace, row["id"]),
                })
            if row.get("level") == "ERROR":
                continue
            model = row.get("model")
            if isinstance(model, str) and model.strip():
                models.add(model)
            else:
                missing_model = True
                requested = (row.get("metadata") or {}).get("model_requested")
                if isinstance(requested, str) and requested.strip():
                    requested_only.add(requested)
        side["models"] = sorted(models) + ([None] if models and missing_model else [])
        side["requested_only_models"] = sorted(requested_only)
