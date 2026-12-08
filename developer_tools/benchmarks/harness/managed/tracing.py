"""Publish managed verdicts as Langfuse experiments without replaying chat."""

import hashlib
import json
import os
import sys
from contextlib import contextmanager
from uuid import uuid4

import httpx

from .compare import case_signature

DATASET = "fred-managed"


def scores(*, output, **kwargs):
    from langfuse.experiment import Evaluation

    verdict = output["verdict"]
    results = [Evaluation(name="verdict", value=verdict, data_type="CATEGORICAL")]
    if verdict in ("pass", "fail"):
        results.append(
            Evaluation(name="passed", value=verdict == "pass", data_type="BOOLEAN")
        )
    for name, value in output["checks"].items():
        if isinstance(value, bool):
            results.append(Evaluation(name=name, value=value, data_type="BOOLEAN"))
    return results


def dataset_run(client, api, name, inputs, metadata, output, failure):
    # Self-hosted Langfuse 3 uses individual scores and explicit dataset links.
    item = api.post(
        "dataset-items",
        json=dict(datasetName=DATASET, id=inputs["digest"], input=inputs),
    )
    item.raise_for_status()
    with client.start_as_current_observation(
        name=DATASET, input=inputs, metadata=metadata
    ) as span:
        span.update(output=output, **failure)
        trace_id = span.trace_id
    client.flush()
    for score in scores(output=output):
        value = int(score.value) if score.data_type == "BOOLEAN" else score.value
        api.post(
            "scores",
            json=dict(
                traceId=trace_id,
                observationId=span.id,
                name=score.name,
                value=value,
                dataType=score.data_type,
            ),
        ).raise_for_status()
    api.post(
        "dataset-run-items",
        json=dict(
            runName=name,
            datasetItemId=item.json()["id"],
            traceId=trace_id,
            observationId=span.id,
            metadata=metadata,
        ),
    ).raise_for_status()
    return dict(trace_id=trace_id, dataset=DATASET, run_name=name)


def publish(client, campaign, manifest, directory, row, legacy=None):
    from langfuse import propagate_attributes

    session = row.get("session_id")
    record = directory / row["path"] / "session.json"
    if not session and record.exists():
        session = json.loads(record.read_text())["session_id"]

    # Never forward the full row, raw exception detail, request or artifact data.
    output = {
        key: row[key]
        for key in (
            "verdict",
            "checks",
            "elapsed_s",
            "status",
            "error",
            "http_status",
            "error_kind",
            "turn_status",
            "finish_reason",
            "failure_category",
            "tool_errors",
            "suspected_tool_errors",
            "configuration_limit",
            "model_name",
        )
        if key in row
    }
    if row.get("collection_errors"):
        output["collection_errors"] = [
            {k: failure[k] for k in ("error", "http_status") if k in failure}
            for failure in row["collection_errors"]
        ]
    profile = manifest["profile"]
    name = f"{DATASET}/{profile}/{row['agent']}/r{row['repeat']}/{campaign}"
    metadata = dict(
        profile=profile,
        revision=manifest["revision"],
        agent=row["agent"],
        pack=row["pack"],
        repeat=str(row["repeat"]),
    )

    case = next(c for c in manifest["cases"] if c["id"] == row["case"])
    signature = json.dumps([DATASET, row["case"], case_signature(case)], sort_keys=True)
    inputs = dict(
        case=row["case"], digest=hashlib.sha256(signature.encode()).hexdigest()
    )
    verdict = output["verdict"]
    failure = (
        {}
        if verdict in ("pass", "review")
        else dict(level="ERROR", status_message=verdict)
    )

    def task(*, item, **kwargs):
        if failure:
            client.update_current_span(**failure)
        return output

    with propagate_attributes(
        session_id=session, tags=["fred-eval"], trace_name=DATASET
    ):
        if legacy is not None:
            link = dataset_run(client, legacy, name, inputs, metadata, output, failure)
        else:
            result = client.run_experiment(
                name=DATASET,
                run_name=name,
                experiment_id=client.create_trace_id(seed=name),
                data=[dict(input=inputs, metadata=metadata)],
                task=task,
                evaluators=[scores],
                max_concurrency=1,
            )
            (attempt,) = result.item_results
            if not attempt.trace_id or len(attempt.evaluations) != len(
                scores(output=output)
            ):
                raise RuntimeError("Incomplete Langfuse experiment")
            link = dict(trace_id=attempt.trace_id, experiment_url=result.experiment_url)
    return dict(
        path=row["path"],
        session_id=session,
        trace_url=client.get_trace_url(trace_id=link["trace_id"]),
        **link,
    )


@contextmanager
def exporter(directory):
    from langfuse import Langfuse

    base = os.getenv("LANGFUSE_BASE_URL") or os.getenv("LANGFUSE_HOST")
    if not base or not all(
        os.getenv("LANGFUSE_" + k) for k in ("PUBLIC_KEY", "SECRET_KEY")
    ):
        raise ValueError(
            "Set LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY"
        )
    if os.getenv("LANGFUSE_TRACING_ENABLED", "true").lower() == "false":
        raise ValueError("Langfuse tracing is disabled")
    auth = (os.environ["LANGFUSE_PUBLIC_KEY"], os.environ["LANGFUSE_SECRET_KEY"])
    campaign = uuid4().hex[:12]
    with httpx.Client(
        base_url=base.rstrip("/") + "/api/public/", auth=auth, timeout=10
    ) as api:
        api.get("projects").raise_for_status()
        probe = api.get("experiments", params={"limit": 1})
        legacy = None
        if probe.status_code == 404:
            legacy = api
            # Creating an existing dataset clears its description and metadata.
            dataset = api.get(f"v2/datasets/{DATASET}")
            if dataset.status_code == 404:
                api.post("v2/datasets", json=dict(name=DATASET)).raise_for_status()
            else:
                dataset.raise_for_status()
        else:
            probe.raise_for_status()
        client = Langfuse(base_url=base, sample_rate=1.0, timeout=5)
        manifest = None

        def send(row):
            nonlocal manifest
            if manifest is None:
                manifest = json.loads((directory / "manifest.json").read_text())
            try:
                entry = publish(client, campaign, manifest, directory, row, legacy)
            except Exception as exc:
                entry = dict(path=row["path"], export_error=type(exc).__name__)
                if isinstance(exc, httpx.HTTPStatusError):
                    entry["http_status"] = exc.response.status_code
                    entry["endpoint"] = exc.request.url.path
            with (directory / "langfuse.jsonl").open("a") as links:
                print(json.dumps(entry), file=links)
            print("Langfuse", json.dumps(entry), file=sys.stderr, flush=True)
            return "export_error" not in entry

        try:
            yield send
        finally:
            client.flush()
