"""Publish managed verdicts as Langfuse experiments without replaying chat."""

import hashlib
import json
import os
import sys
from contextlib import contextmanager
from pathlib import Path
from time import sleep
from urllib.parse import urlsplit
from uuid import uuid4

import httpx

from .compare import case_signature
from .trace_evidence import documents, expected_output, stream_evidence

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


def dataset_run(api, name, inputs, expected, metadata, output, span):
    # Self-hosted Langfuse 3 uses individual scores and explicit dataset links.
    item = api.post(
        "dataset-items",
        json=dict(
            datasetName=DATASET,
            id=inputs["digest"],
            input=inputs,
            expectedOutput=expected,
        ),
    )
    item.raise_for_status()
    trace_id = span.trace_id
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
    return dict(
        trace_id=trace_id, observation_id=span.id, dataset=DATASET, run_name=name
    )


def verify_delivery(api, link, output, *, live):
    """Allow asynchronous ingestion to settle. Keep the link on failure."""
    wanted = {score.name for score in scores(output=output)}
    for delay in (0, 1, 2, 4):
        if delay:
            sleep(delay)
        try:
            # The v3 scores list ignores traceId. Read this attempt directly.
            trace = api.get("traces/" + link["trace_id"]).raise_for_status().json()
            observations = trace["observations"]
            seen = any(
                o["id"] == link["observation_id"] and o.get("output")
                for o in observations
            )
            found = {
                r["name"]
                for r in trace["scores"]
                if r.get("observationId") == link["observation_id"]
            }
            if not seen or not wanted <= found:
                warning = "Evaluation observation or scores missing in Langfuse"
                continue
            if live and output.get("turn_status", output.get("status")) == "completed":
                models = [o for o in observations if o.get("type") == "GENERATION"]
                if not any(o.get("input") and o.get("output") for o in models):
                    warning = "Missing model content. Check the eval pod keys, capture setting and sampling"
                    continue
            if (
                live
                and output.get("tool_calls")
                and not any(o.get("type") == "TOOL" for o in observations)
            ):
                warning = "Missing runtime tool spans in Langfuse"
                continue
            link["verified"] = True
            return
        except (httpx.HTTPError, KeyError, ValueError) as exc:
            warning = f"Could not verify Langfuse delivery ({type(exc).__name__})"
    link.update(verified=False, warning=warning)


def publish(client, campaign, manifest, directory, row, legacy=None, project_url=None):
    from langfuse import propagate_attributes

    session = row.get("session_id")
    record = directory / row["path"] / "session.json"
    if not session and record.exists():
        session = json.loads(record.read_text())["session_id"]

    folder = directory / row["path"]
    request = folder / "request.json"
    payload = json.loads(request.read_text()) if request.exists() else {}
    seed = payload.get("runtime_context", {}).get("trace_id")
    context = {"trace_id": client.create_trace_id(seed=seed)} if seed else None
    if not seed and session and legacy is not None:
        # Older ledgers predate the shared seed. Only join an unambiguous pod turn.
        try:
            traces = (
                legacy.get("traces", params={"sessionId": session, "limit": 10})
                .raise_for_status()
                .json()
            )
            turns = [
                t
                for t in traces["data"]
                if t.get("sessionId") == session
                and (
                    t.get("name") not in (None, DATASET)
                    or (t.get("metadata") or {}).get("fred_session_id") == session
                )
            ]
            if traces["meta"]["totalPages"] == 1 and len(turns) == 1:
                context = {"trace_id": turns[0]["id"]}
        except (httpx.HTTPError, KeyError, ValueError):
            pass
    output = dict(row)
    error = folder / "error.txt"
    if error.exists():
        output["traceback"] = error.read_text()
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
        case=row["case"],
        prompt=payload.get("input", case["prompt"]),
        files=case["files"],
        digest=hashlib.sha256(signature.encode()).hexdigest(),
    )
    expected = expected_output(case)
    if expected and "reference_error" in expected:
        # Keep a partial backfill separate from a previously verified dataset item.
        output.update(expected)
        inputs["digest"] += "-missing-reference"
        expected = None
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

    with (
        propagate_attributes(session_id=session, tags=["fred-eval"]),
        client.start_as_current_observation(
            name=DATASET, trace_context=context, input=inputs, metadata=metadata
        ) as span,
    ):
        stream_evidence(client, folder, output)
        documents(client, case, folder, row)
        span.update(output=output, **failure)
        if legacy is not None:
            link = dataset_run(legacy, name, inputs, expected, metadata, output, span)
        else:
            result = client.run_experiment(
                name=DATASET,
                run_name=name,
                experiment_id=client.create_trace_id(seed=name),
                data=[dict(input=inputs, expected_output=expected, metadata=metadata)],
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
    client.flush()
    if legacy is not None:
        verify_delivery(
            legacy,
            link,
            output,
            live=bool(seed),
        )
    return dict(
        path=row["path"],
        session_id=session,
        trace_url=(
            f"{project_url}/traces/{link['trace_id']}"
            if project_url
            else client.get_trace_url(trace_id=link["trace_id"])
        ),
        **link,
    )


def settings_for_run(enabled):
    """The dedicated local profile opts this machine into full capture."""
    if enabled is False:
        return None
    profile = Path.home() / ".config/fred/langfuse-eval.env"
    if profile.is_file():
        from dotenv import dotenv_values

        settings = dotenv_values(profile, interpolate=False)
        host = settings.get("LANGFUSE_BASE_URL") or settings.get("LANGFUSE_HOST")
        if not host or urlsplit(host).hostname not in ("localhost", "127.0.0.1", "::1"):
            raise ValueError(f"{profile} requires a loopback Langfuse URL")
        return settings
    return os.environ if enabled else None


@contextmanager
def exporter(directory, settings=None):
    from langfuse import Langfuse

    settings = os.environ if settings is None else settings
    base = settings.get("LANGFUSE_BASE_URL") or settings.get("LANGFUSE_HOST")
    if not base or not all(
        settings.get("LANGFUSE_" + k) for k in ("PUBLIC_KEY", "SECRET_KEY")
    ):
        raise ValueError(
            "Set LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY"
        )
    if urlsplit(base).hostname not in (
        "localhost",
        "127.0.0.1",
        "::1",
    ) and settings.get("LANGFUSE_CAPTURE_CONTENT", "").lower() not in (
        "1",
        "true",
        "yes",
        "on",
    ):
        raise ValueError(
            "This export includes full eval content. For a non-loopback destination set LANGFUSE_CAPTURE_CONTENT=true."
        )
    if any(
        source.get("LANGFUSE_TRACING_ENABLED", "true").lower() == "false"
        for source in (settings, os.environ)
    ):
        raise ValueError("Langfuse tracing is disabled")
    auth = (settings["LANGFUSE_PUBLIC_KEY"], settings["LANGFUSE_SECRET_KEY"])
    campaign = uuid4().hex[:12]
    with httpx.Client(
        base_url=base.rstrip("/") + "/api/public/", auth=auth, timeout=10
    ) as api:
        # SDK 5 requires an organization field absent from self-hosted v3.
        project = api.get("projects").raise_for_status().json()["data"][0]
        project_url = base.rstrip("/") + "/project/" + project["id"]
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
        client = Langfuse(
            base_url=base,
            public_key=auth[0],
            secret_key=auth[1],
            sample_rate=1.0,
            timeout=5,
        )
        manifest = None

        def send(row):
            nonlocal manifest
            if manifest is None:
                manifest = json.loads((directory / "manifest.json").read_text())
            try:
                entry = publish(
                    client, campaign, manifest, directory, row, legacy, project_url
                )
            except Exception as exc:
                entry = dict(path=row["path"], export_error=type(exc).__name__)
                if isinstance(exc, httpx.HTTPStatusError):
                    entry["http_status"] = exc.response.status_code
                    entry["endpoint"] = exc.request.url.path
            with (directory / "langfuse.jsonl").open("a") as links:
                print(json.dumps(entry), file=links)
            print("Langfuse", json.dumps(entry), file=sys.stderr, flush=True)
            return "export_error" not in entry and entry.get("verified", True)

        try:
            yield send
        finally:
            client.flush()
