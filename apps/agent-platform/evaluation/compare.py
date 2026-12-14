"""Compare pinned App Agent releases or reapply code checks to stored answers."""

import argparse
import hashlib
import json
import os
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener
from uuid import uuid4

import httpx
from langfuse import Langfuse
from langfuse.api import DatasetItem
from langfuse.api.core.api_error import ApiError
from langfuse.api.scores import CreateScoreRequest
from turn.asgi import delegated_headers, redact

from .dataset import NoRedirect, Reader, snapshot, timestamp

AGENT_PATH = "/demo/app"
GATEWAY_PATH = "/agents/app/runs"
CODE_VERSIONS = {"regression": "contract-v1", "year": "year-v1"}
HEX_ID = {length: re.compile(rf"[a-f0-9]{{{length}}}") for length in (16, 32, 64)}
YEAR = re.compile(r"[0-9]{4}")
EXPERIMENT_FIELDS = "core,dataset,io,metadata,experimentMetadata"


class AttemptFailed(ValueError):
    pass


@dataclass(frozen=True)
class Target:
    url: str
    release: str
    gateway_token_file: Path | None = None

    def __post_init__(self):
        url = urlsplit(self.url)
        loopback = url.hostname in ("127.0.0.1", "localhost", "::1")
        if (
            not url.hostname
            or url.username is not None
            or url.query
            or url.fragment
            or url.path != (GATEWAY_PATH if self.gateway_token_file else AGENT_PATH)
            or (url.scheme != "https" and not (loopback and url.scheme == "http"))
        ):
            raise ValueError("expected HTTPS or loopback /demo/app, or /agents/app/runs with a gateway token file")
        if not HEX_ID[64].fullmatch(self.release):
            raise ValueError("expected a lowercase SHA-256 Agent release")


def ask(target, question, trace_id, observation_id, key):
    turn_id = uuid4().hex
    headers = delegated_headers(
        key,
        path=urlsplit(target.url).path,
        traceparent=f"00-{trace_id}-{observation_id}-01",
        turn_id=turn_id,
        role="final",
        purpose="experiment",
        evaluation_allowed=True,
    )
    headers.update({"Content-Type": "application/json", "X-Chat-Id": str(uuid4())})
    if target.gateway_token_file:
        # Re-read the projected ServiceAccount token on every request after rotation.
        token = target.gateway_token_file.read_text().strip()
        if not re.fullmatch(r"[a-zA-Z0-9._-]+", token):
            raise ValueError("invalid gateway token")
        headers["Authorization"] = "Bearer " + token
    request = Request(
        target.url, data=json.dumps({"input": question}).encode(), headers=headers
    )
    try:
        with build_opener(NoRedirect()).open(request, timeout=105) as response:
            if response.headers.get("X-Agent-Release") != target.release:
                raise AttemptFailed("release_mismatch")
            turn_span = response.headers.get("X-Turn-Span-Id", "")
            if (
                response.headers.get("X-Trace-Id") != trace_id
                or response.headers.get("X-Turn-Id") != turn_id
                or not HEX_ID[16].fullmatch(turn_span)
            ):
                raise AttemptFailed("turn_mismatch")
            raw = response.read(512_001)
    except HTTPError as error:
        error.close()
        release = error.headers.get("X-Agent-Release")
        if release is not None and release != target.release:
            raise AttemptFailed("release_mismatch") from None
        raise AttemptFailed(f"agent_http_{error.code}") from None
    except (URLError, OSError, HTTPException):
        raise AttemptFailed("agent_unavailable") from None

    try:
        result = json.loads(raw) if len(raw) <= 512_000 else None
    except (ValueError, UnicodeError):
        raise AttemptFailed("invalid_answer") from None
    if not isinstance(result, dict) or result.get("status") != 200:
        raise AttemptFailed("invalid_answer")
    answer = result.get("output")
    if not isinstance(answer, str) or not answer.strip() or redact(answer) != answer:
        raise AttemptFailed("invalid_answer")
    return answer, turn_id, turn_span


def validate_check(suite, check, reference):
    if (
        suite == "year"
        and check == "year"
        and (
            (isinstance(reference, str) and YEAR.fullmatch(reference))
            or (type(reference) is int and 1000 <= reference <= 9999)
        )
    ):
        return
    if suite == "regression" and (
        (
            check == "exact"
            and (
                type(reference) is int
                or (isinstance(reference, str) and reference.strip())
            )
        )
        or (
            check == "contains"
            and isinstance(reference, list)
            and reference
            and all(isinstance(token, str) and token.strip() for token in reference)
        )
    ):
        return
    raise ValueError("invalid check or reference for the specified suite")


def experiment_items(fixed, suite):
    items = []
    for row in fixed.items:
        metadata = row["metadata"]
        check = metadata.get("check") if isinstance(metadata, dict) else None
        reference = row["expectedOutput"]
        validate_check(suite, check, reference)
        if any(
            redact(text) != text
            for text in (
                row["input"],
                json.dumps(reference, ensure_ascii=False),
            )
        ):
            raise ValueError("unsafe fixed dataset content")
        # Dataset metadata is copied to the parent span by SDK 5.3.0. Only
        # pass the case information. Eligibility is set on the task after inference.
        clean = {"check": check}
        case = metadata.get("case")
        if case is not None:
            if not isinstance(case, (str, int)) or redact(str(case)) != str(case):
                raise ValueError("invalid dataset case label")
            clean["case"] = case
        items.append(
            DatasetItem(
                id=row["id"],
                dataset_id=row["datasetId"],
                dataset_name=row["datasetName"],
                status=row["status"],
                input=row["input"],
                expected_output=reference,
                metadata=clean,
                media_references=[],
                created_at=timestamp(row["createdAt"]),
                updated_at=timestamp(row["updatedAt"]),
            )
        )
    return items


def year_result(answer, reference):
    answer = answer.strip()
    if answer == str(reference):
        return "correct"
    if answer.upper() == "UNKNOWN":
        return "abstain"
    return "incorrect" if YEAR.fullmatch(answer) else "format_error"


def code_scores(suite, check, answer, reference):
    validate_check(suite, check, reference)
    if suite == "year":
        label = year_result(answer, reference)
        return (
            ("year_result", label, "CATEGORICAL"),
            ("year_exact", int(label == "correct"), "NUMERIC"),
        )
    if check == "exact":
        passed = answer.strip() == str(reference)
    else:
        passed = all(token.casefold() in answer.casefold() for token in reference)
    return (("contract_pass", int(passed), "NUMERIC"),)


def write_scores(
    lf, *, trace_id, observation_id, suite, check, answer, reference, score_time
):
    version = CODE_VERSIONS[suite]
    scores = []
    for name, value, data_type in code_scores(suite, check, answer, reference):
        identifier = hashlib.sha256(
            f"{trace_id}/{observation_id}/{name}/{version}".encode()
        ).hexdigest()
        scores.append(
            CreateScoreRequest(
                id=identifier,
                trace_id=trace_id,
                observation_id=observation_id,
                name=name,
                value=value,
                data_type=data_type,
                timestamp=score_time,
                environment="sdk-experiment",
                metadata={"evaluator_version_id": version},
            )
        )
    response = lf.api.scores.create(request=scores, request_options={"max_retries": 0})
    if getattr(response, "message", None) != "Accepted":
        raise ValueError("Langfuse rejected a code score batch")


def compare(lf, fixed, suite, baseline, candidate, key):
    if baseline.release == candidate.release:
        raise ValueError("expected two different Agent releases")
    if len(key) < 32:
        raise ValueError("turn delegation key must contain at least 32 bytes")
    items = experiment_items(fixed, suite)
    comparison_id = uuid4().hex
    report = {
        "comparison_id": comparison_id,
        "suite": suite,
        "snapshot": fixed.summary(),
        "from_start_time": datetime.now(UTC).isoformat(),
        "runs": [],
    }
    attempted = 0
    for variant, target in (("baseline", baseline), ("candidate", candidate)):
        observed = {}
        release_mismatch = False
        run_metadata = {
            "comparison_id": comparison_id,
            "variant": variant,
            "dataset_name": fixed.name,
            "dataset_version": fixed.version,
            "dataset_sha256": fixed.digest,
            "agent_id": "app",
            "agent_release": target.release,
            "suite": suite,
            "code_evaluator_version": CODE_VERSIONS[suite],
        }

        def task(*, item, target=target, observed=observed):
            nonlocal attempted, release_mismatch
            trace_id = lf.get_current_trace_id()
            observation_id = lf.get_current_observation_id()
            if not trace_id or not observation_id:
                raise AttemptFailed("missing_observation")
            row = {
                "item_id": item.id,
                "trace_id": trace_id,
                "observation_id": observation_id,
                "status": "sdk_failed",
            }
            observed[item.id] = row
            try:
                if release_mismatch:
                    raise AttemptFailed("not_attempted")
                attempted += 1
                answer, turn_id, turn_span = ask(
                    target, item.input, trace_id, observation_id, key
                )
            except AttemptFailed as error:
                reason = str(error)
                release_mismatch |= reason == "release_mismatch"
                row["status"] = reason
                lf.update_current_span(metadata={"failure_reason": reason})
                raise
            row["status"] = "success"
            row["score_time"] = datetime.now(UTC).isoformat(timespec="milliseconds")
            final = {
                "role": "final",
                "purpose": "experiment",
                "outcome": "success",
                "evaluation_allowed": "true",
                "turn_id": turn_id,
                "agent_turn_span_id": turn_span,
                "score_time": row["score_time"],
            }
            lf.update_current_span(metadata=final)
            return answer

        # Passing DatasetItem objects preserves server-side item IDs. With the
        # pinned 5.3.0 SDK this argument supplies the snapshot's version without
        # a second Dataset read (DatasetClient.run_experiment passes it too).
        result = lf.run_experiment(
            name=f"{suite}-{variant}",
            run_name=f"{suite}-{comparison_id}-{variant}",
            data=items,
            task=task,
            max_concurrency=1,
            metadata=run_metadata,
            _dataset_version=timestamp(fixed.version),
        )
        attempts = [
            observed.get(item.id, {"item_id": item.id, "status": "sdk_failed"})
            for item in items
        ]
        successes = {row.item.id: row for row in result.item_results}
        for attempt in attempts:
            item = successes.get(attempt["item_id"])
            if attempt["status"] != "success":
                continue
            score_time = timestamp(attempt.pop("score_time"))
            if item is None or item.trace_id != attempt["trace_id"]:
                attempt["status"] = "sdk_failed"
            else:
                try:
                    write_scores(
                        lf,
                        trace_id=item.trace_id,
                        observation_id=attempt["observation_id"],
                        suite=suite,
                        check=item.item.metadata["check"],
                        answer=item.output,
                        reference=item.item.expected_output,
                        score_time=score_time,
                    )
                except (ApiError, httpx.HTTPError, ValueError):
                    attempt["scoring"] = "submit_failed"
                else:
                    attempt["scoring"] = "code_submitted"
                if suite == "regression":
                    attempt["judge"] = "worker_async"
        report["runs"].append(
            {
                "variant": variant,
                "agent_release": target.release,
                "experiment_id": result.experiment_id,
                "experiment_url": result.experiment_url,
                "attempts": attempts,
            }
        )
        if release_mismatch:
            break
    attempts = [attempt for run in report["runs"] for attempt in run["attempts"]]
    status = "complete"
    if release_mismatch:
        status = "release_mismatch"
    elif any(
        row["status"] != "success" or row.get("scoring") == "submit_failed"
        for row in attempts
    ):
        status = "incomplete"
    report.update(
        attempted=attempted,
        succeeded=sum(row["status"] == "success" for row in attempts),
        status=status,
    )
    return report


def rescore(lf, experiment_id, start):
    cursor = None
    seen_cursors = set()
    items = {}
    while True:
        page = lf.api.experiments.list_items(
            experiment_id=experiment_id,
            from_start_time=start,
            fields=EXPERIMENT_FIELDS,
            limit=100,
            cursor=cursor,
        )
        for item in page.data:
            run = item.experiment_metadata or {}
            if (
                item.experiment_id != experiment_id
                or run.get("suite") not in CODE_VERSIONS
            ):
                raise ValueError("expected a fixed evaluation experiment")
            if not item.experiment_dataset_id or not item.experiment_item_version:
                raise ValueError("expected a pinned dataset experiment")
            if item.id in items:
                raise ValueError("duplicate experiment observation")
            items[item.id] = item
        cursor = page.meta.cursor
        if not cursor:
            break
        if cursor in seen_cursors:
            raise ValueError("repeated experiment cursor")
        seen_cursors.add(cursor)
    if not items:
        raise ValueError("no experiment items in the requested time window")

    scores = []
    for item in items.values():
        if item.level == "ERROR":
            continue
        metadata = item.metadata or {}
        suite = item.experiment_metadata["suite"]
        check = metadata.get("check")
        reference = item.expected_output
        if check == "contains" and isinstance(reference, str):
            # The v4 experiment item API can return this SDK array as JSON text.
            reference = json.loads(reference)
        if (
            metadata.get("role") != "final"
            or metadata.get("purpose") != "experiment"
            or metadata.get("outcome") != "success"
            or metadata.get("evaluation_allowed") != "true"
            or not isinstance(item.output, str)
            or not item.output.strip()
            or not HEX_ID[32].fullmatch(item.trace_id)
            or not HEX_ID[16].fullmatch(item.id)
            or not isinstance(metadata.get("score_time"), str)
        ):
            raise ValueError("invalid code scoring observation")
        validate_check(suite, check, reference)
        scores.append(
            {
                "trace_id": item.trace_id,
                "observation_id": item.id,
                "answer": item.output,
                "suite": suite,
                "check": check,
                "reference": reference,
                "score_time": timestamp(metadata["score_time"]),
            }
        )
    for score in scores:
        write_scores(lf, **score)
    return {
        "experiment_id": experiment_id,
        "rescored": len(scores),
        "failed_items": len(items) - len(scores),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    run = sub.add_parser("run")
    run.add_argument("suite", choices=["regression", "year"])
    run.add_argument("dataset")
    run.add_argument("version")
    run.add_argument("--sha256", required=True)
    run.add_argument("--gateway-token-file", type=Path)
    for variant in ("baseline", "candidate"):
        run.add_argument(f"--{variant}-url", required=True)
        run.add_argument(f"--{variant}-release", required=True)
    retry = sub.add_parser("rescore")
    retry.add_argument("experiment_id")
    retry.add_argument("from_start_time")
    args = parser.parse_args()
    try:
        base, public, secret = (
            os.environ[key]
            for key in (
                "LANGFUSE_BASE_URL",
                "LANGFUSE_PUBLIC_KEY",
                "LANGFUSE_SECRET_KEY",
            )
        )
        reader = Reader(base, public, secret)
        if args.action == "run":
            baseline = Target(args.baseline_url, args.baseline_release, args.gateway_token_file)
            candidate = Target(args.candidate_url, args.candidate_release, args.gateway_token_file)
            key = Path(os.environ["TURN_DELEGATION_KEY_FILE"]).read_bytes()
            fixed = snapshot(reader, args.dataset, args.version, args.sha256)
        lf = Langfuse(base_url=base, public_key=public, secret_key=secret)
        try:
            if args.action == "run":
                report = compare(lf, fixed, args.suite, baseline, candidate, key)
            else:
                report = rescore(
                    lf, args.experiment_id, timestamp(args.from_start_time)
                )
        finally:
            lf.shutdown()
        print(json.dumps(report))
        return int(report.get("status", "complete") != "complete")
    except (ApiError, httpx.HTTPError):
        parser.exit(1, "Comparison failed: Langfuse API request failed\n")
    except (KeyError, OSError, ValueError) as error:
        parser.exit(1, f"Comparison failed: {error}\n")


if __name__ == "__main__":
    raise SystemExit(main())
