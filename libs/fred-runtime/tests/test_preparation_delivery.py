# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""In-process delivery via the generic preparation service."""

import asyncio
import hashlib
import json
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import APIRouter, FastAPI
from fred_core.filesystem.local_filesystem import LocalFilesystem
from fred_runtime.app.config import AgentPodConfig
from fred_runtime.capabilities.preparation_delivery import (
    mount_preparation_delivery,
    run_in_process,
)
from fred_runtime.capabilities.preparation_service import PreparationService
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.capabilities.text_client import KnowledgeFlowTextClient
from fred_sdk.contracts.capability.preparation import (
    PreparationAsset,
    PreparationResult,
    PreparationSpec,
    PreparationWork,
)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [None, "asset", "combine", "ack", "policy"])
async def test_memory_library_preserves_order_and_cleans_only_failed_attempts(
    tmp_path, failure
) -> None:
    sources = {uuid4(): b"first", uuid4(): b"second"}
    work = PreparationWork(
        preparation_id=uuid4(),
        owner_kind="platform",
        owner_id="templates",
        runtime_id="fred-agents",
        capability_id="example",
        input_revision="rev",
        rules_version="v1",
        assets=tuple(
            PreparationAsset(
                asset_id=uid,
                slot_key="source",
                filename="template.docx",
                sha256=hashlib.sha256(data).hexdigest(),
                size=len(data),
            )
            for uid, data in sources.items()
        ),
    )
    job = str(work.preparation_id)
    published = []
    attempt = 0
    rejected_failure = False

    model_calls = []

    def respond(request: httpx.Request) -> httpx.Response:
        nonlocal attempt, rejected_failure
        if request.url.path.endswith("/internal/text/complete"):
            model_calls.append(json.loads(request.content)["user"])
            return httpx.Response(
                422,
                json={
                    "detail": {
                        "notice": {
                            "kind": "content_blocked",
                            "code": "content_policy_blocked",
                        },
                        "reason": "thales_data_protection",
                    }
                },
            )
        if request.headers.get("X-Preparation-Token") != "secret":
            return httpx.Response(404)
        path = request.url.path
        if path.endswith("/work"):
            if published and (failure != "ack" or rejected_failure):
                return httpx.Response(404)
            return httpx.Response(
                200, json=work.model_dump(mode="json") | {"attempt": attempt}
            )
        if path.endswith("/attempts/1"):
            attempt = 1
            return httpx.Response(
                200, json={"work": work.model_dump(mode="json") | {"attempt": 1}}
            )
        if path.endswith("/result"):
            if failure == "ack" and published:
                assert json.loads(request.content)["state"] == "failed"
                rejected_failure = True
                return httpx.Response(200, json={"accepted": False})
            published.append(json.loads(request.content))
            if failure == "ack":
                raise httpx.ReadError("ack lost")
            return httpx.Response(200, json={"accepted": True})
        for uid, data in sources.items():
            if path.endswith(f"/assets/{uid}"):
                return httpx.Response(200, content=data)
        return httpx.Response(404)

    second_ready = asyncio.Event()

    class Library:
        def __init__(self) -> None:
            self.manifest = SimpleNamespace(
                preparation=PreparationSpec(
                    asset_slots=("source",),
                    min_assets=1,
                    asset_sha256_field="hashes",
                    parallel_assets=True,
                    rules_version="v1",
                )
            )

        async def prepare(self, context: Any) -> PreparationResult:
            (asset,) = context.work.assets
            assert context.work.config["hashes"] == [asset.sha256]
            data = await context.assets.read(asset.asset_id)
            if data == b"first":
                await asyncio.wait_for(second_ready.wait(), timeout=2)
                if failure == "policy":
                    await context.text.complete("role", data.decode())
                if failure == "asset":
                    raise ValueError("unreadable")
            path = context.artifacts.prefix + asset.sha256
            await context.artifacts.write(path, data)
            second_ready.set()
            if failure == "policy":
                await context.text.complete("role", data.decode())
            return PreparationResult(reference=path)

        async def combine_preparations(self, context, results):
            if failure == "combine":
                raise ValueError("invalid labels")
            data = [await context.artifacts.read(item.reference) for item in results]
            path = context.artifacts.prefix + "library"
            await context.artifacts.write(path, b",".join(data))
            return PreparationResult(reference=path)

    class Registry:
        def ids(self):
            return ("example",)

        def __contains__(self, key):
            return key == "example"

        def capability(self, key):
            return Library()

    config = cast(
        AgentPodConfig,
        SimpleNamespace(
            app=SimpleNamespace(runtime_id="fred-agents"),
            preparation=SimpleNamespace(per_capability_concurrency={"example": 2}),
        ),
    )
    async with httpx.AsyncClient(
        base_url="http://localhost", transport=httpx.MockTransport(respond)
    ) as client:
        service = PreparationService(
            cast(CapabilityRegistry, Registry()),
            client,
            LocalFilesystem(root=str(tmp_path)),
            config,
            text_client=KnowledgeFlowTextClient(client),
        )
        invalid_token = await run_in_process(service, job, "wrong", ("example",))
        assert not invalid_token
        no_capabilities = await run_in_process(service, job, "secret", ())
        assert not no_capabilities
        assert not attempt
        accepted = await run_in_process(service, job, "secret", ("example",))
        assert accepted
        duplicate = await run_in_process(service, job, "secret", ("example",))
        assert not duplicate
    folder = tmp_path / "capability-results" / job / "1"
    assert len(published) == 1
    assert rejected_failure == (failure == "ack")
    if failure == "policy":
        assert sorted(model_calls) == ["first", "second"]
        assert published[0]["error_code"] == "content_policy_blocked"
        detail = json.loads(published[0]["error_detail"])
        assert [item["asset_id"] for item in detail] == [
            str(a.asset_id) for a in work.assets
        ]
        assert all(item["reason"] == "thales_data_protection" for item in detail)
    if failure in ("asset", "combine", "policy"):
        assert published[0]["state"] == "failed"
        assert not folder.exists()
    else:
        assert published[0]["state"] == "succeeded"
        assert (folder / "library").read_bytes() == b"first,second"


@pytest.mark.asyncio
async def test_preparation_run_route_is_private_and_memory_only() -> None:
    job, token = str(uuid4()), str(uuid4())
    path = f"/internal/capability-preparations/{job}/run"
    headers = {"X-Preparation-Token": token}
    for backend in ("memory", "temporal"):
        config = cast(
            AgentPodConfig,
            SimpleNamespace(
                security=SimpleNamespace(
                    profile=None,
                    user=SimpleNamespace(enabled=False),
                    m2m=SimpleNamespace(enabled=False),
                    rebac=None,
                ),
                preparation=SimpleNamespace(
                    enabled_capabilities=("example",), max_concurrent_jobs=1
                ),
                scheduler=SimpleNamespace(enabled=True, backend=backend),
                platform=SimpleNamespace(control_plane_url="http://localhost:8222"),
                ai=SimpleNamespace(knowledge_flow_url="http://localhost:8111"),
            ),
        )
        app = FastAPI()
        router = APIRouter()
        mount_preparation_delivery(
            router, config, cast(CapabilityRegistry, SimpleNamespace())
        )
        app.include_router(router)
        service = AsyncMock(spec=PreparationService)
        service.get_work.return_value = SimpleNamespace(
            attempt=0, capability_id="example"
        )
        service.resolve_capability.return_value = (
            None,
            PreparationSpec(rules_version="v1"),
        )
        app.state.preparation_service = service
        assert app.openapi()["paths"] == {}
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://localhost"
        ) as client:
            if backend == "temporal":
                response = await client.post(path, headers=headers)
                assert response.status_code == 404
                continue
            response = await client.post(path)
            assert response.status_code == 422
            response = await client.post("http://remote" + path, headers=headers)
            assert response.status_code == 403
            service.get_work.assert_not_awaited()
            response = await client.post(path, headers=headers)
            assert response.status_code == 204
            service.get_work.assert_awaited_once_with(job, token)
            service.prepare_once.assert_awaited_once_with(
                job, 1, token, retry_on_failure=False
            )
            service.cleanup_once.assert_awaited_once()
