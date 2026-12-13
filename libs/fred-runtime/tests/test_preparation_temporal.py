# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Run the shipping worker against a disposable Temporal server."""

import asyncio
import hashlib
import json
import os
from collections import Counter
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fred_core.filesystem.local_filesystem import LocalFilesystem
from fred_runtime.app.config import AgentPodConfig
from fred_runtime.capabilities import preparation_worker
from fred_runtime.capabilities.preparation_workflow import CapabilityPreparationWorkflow
from fred_sdk.contracts.capability.preparation import (
    PreparationAsset,
    PreparationResult,
    PreparationSpec,
    PreparationWork,
)
from temporalio.client import Client
from temporalio.contrib.pydantic import pydantic_data_converter


@pytest.mark.asyncio
@pytest.mark.parametrize("parallel", [False, True])
@pytest.mark.parametrize("exhausted", [False, True])
async def test_worker_retries_and_publishes_once(
    tmp_path, monkeypatch, parallel, exhausted
):
    address = os.getenv("FRED_TEST_TEMPORAL_ADDRESS")
    if not address:
        pytest.skip("Set FRED_TEST_TEMPORAL_ADDRESS to a disposable Temporal server")
    client = await Client.connect(address, data_converter=pydantic_data_converter)
    runtime = f"test-{uuid4()}"
    sources = {uuid4(): b"first"}
    if parallel:
        sources[uuid4()] = b"second"
    work = PreparationWork(
        preparation_id=uuid4(),
        owner_kind="agent",
        owner_id="example",
        runtime_id=runtime,
        capability_id="example",
        input_revision="r1",
        rules_version="v1",
        max_attempts=2,
        assets=tuple(
            PreparationAsset(
                asset_id=uid,
                slot_key="source",
                filename="test.bin",
                size=len(data),
                sha256=hashlib.sha256(data).hexdigest(),
            )
            for uid, data in sources.items()
        ),
    )
    job = str(work.preparation_id)
    starts: list[int] = []
    results: list[dict[str, Any]] = []
    calls: Counter[bytes] = Counter()

    def control(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/cleanup/claim"):
            return httpx.Response(200, json={"items": []})
        assert request.headers["X-Preparation-Token"] == "job-token"
        assert f"/{job}/" in path
        if "/attempts/" in path:
            starts.append(int(path.split("/")[-1]))
            return httpx.Response(
                200,
                json={"work": work.model_dump(mode="json") | {"attempt": starts[-1]}},
            )
        if path.endswith("/work"):
            return httpx.Response(
                200,
                json=work.model_dump(mode="json")
                | {"attempt": starts[-1] if starts else 0},
            )
        if path.endswith("/result"):
            results.append(json.loads(request.content))
            return httpx.Response(200, json={"accepted": True})
        for uid, data in sources.items():
            if path.endswith(f"/assets/{uid}"):
                return httpx.Response(200, content=data)
        return httpx.Response(404)

    class Example:
        manifest = SimpleNamespace(
            preparation=PreparationSpec(
                asset_slots=("source",),
                min_assets=1,
                asset_sha256_field="hashes",
                parallel_assets=parallel,
                rules_version="v1",
            )
        )

        async def prepare(self, context):
            data = await context.assets.read(context.work.assets[0].asset_id)
            calls[data] += 1
            path = context.artifacts.prefix + data.decode()
            await context.artifacts.write(path, data)
            if data == b"first" and (exhausted or calls[data] == 1):
                raise ValueError("transient")
            return PreparationResult(reference=path)

        async def combine_preparations(self, context, parts):
            data = [await context.artifacts.read(part.reference) for part in parts]
            path = context.artifacts.prefix + "all"
            await context.artifacts.write(path, b",".join(data))
            return PreparationResult(reference=path)

    class Registry:
        def ids(self):
            return ("example",)

        def __contains__(self, key):
            return key == "example"

        def capability(self, key):
            return Example()

    def http_client(**kwargs):
        return httpx.AsyncClient(transport=httpx.MockTransport(control), **kwargs)

    monkeypatch.setattr(
        preparation_worker,
        "httpx",
        SimpleNamespace(AsyncClient=http_client, Timeout=httpx.Timeout),
    )
    monkeypatch.setattr(preparation_worker, "boot_capability_registry", Registry)
    monkeypatch.setattr(
        preparation_worker,
        "build_runtime_filesystem",
        AsyncMock(return_value=LocalFilesystem(root=str(tmp_path))),
    )
    config = cast(
        AgentPodConfig,
        SimpleNamespace(
            app=SimpleNamespace(runtime_id=runtime),
            platform=SimpleNamespace(control_plane_url="http://control"),
            ai=SimpleNamespace(knowledge_flow_url="http://knowledge"),
            scheduler=SimpleNamespace(
                temporal=SimpleNamespace(host=address, namespace="default")
            ),
            security=SimpleNamespace(m2m=SimpleNamespace(enabled=False)),
            storage=SimpleNamespace(object_store=None),
            preparation=SimpleNamespace(
                max_concurrent_jobs=4, per_capability_concurrency={"example": 2}
            ),
        ),
    )
    async with asyncio.timeout(30), asyncio.TaskGroup() as group:
        worker = group.create_task(preparation_worker.run_preparation_worker(config))
        try:
            await client.execute_workflow(
                CapabilityPreparationWorkflow.run,
                args=[job, "job-token"],
                id=f"test-preparation-{job}",
                task_queue=f"capability-preparation-{runtime}",
            )
        finally:
            worker.cancel()

    assert starts == ([1] if parallel else [1, 2])
    assert calls[b"first"] == 2
    if parallel:
        assert calls[b"second"] == 1
    assert len(results) == 1
    result = results[0]
    assert result["attempt"] == starts[-1]
    assert result["input_revision"] == work.input_revision
    if exhausted:
        assert result["state"] == "failed"
        assert result["error_code"] == "preparation_failed"
        assert not any(path.is_file() for path in tmp_path.rglob("*"))
    else:
        assert result["state"] == "succeeded"
        output = tmp_path / result["result"]["reference"]
        assert output.read_bytes() == (b"first,second" if parallel else b"first")
