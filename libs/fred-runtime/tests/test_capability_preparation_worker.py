"""Generic preparation activity survives a fresh worker instance."""

from __future__ import annotations

import asyncio
import hashlib
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from fred_core.history.history_schema import ContentNotice
from fred_core.model.policy_decision import BlockedAsset
from fred_runtime.app.config import AgentPodConfig
from fred_runtime.capabilities import preparation_worker
from fred_runtime.capabilities.preparation_service import (
    AssetPolicyBlocked,
    PreparationService,
    RetryablePreparationError,
    WorkerAssetReader,
)
from fred_runtime.capabilities.preparation_worker import (
    CapabilityPreparationActivities,
    build_workflow_runner,
)
from fred_runtime.capabilities.preparation_workflow import CapabilityPreparationWorkflow
from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_sdk.contracts.capability.preparation import (
    PreparationAsset,
    PreparationResult,
    PreparationSpec,
    PreparationWork,
)
from temporalio import workflow
from temporalio.exceptions import ApplicationError
from temporalio.workflow import _Definition


@pytest.mark.asyncio
async def test_workflow_imports_under_temporal_sandbox() -> None:
    build_workflow_runner().prepare_workflow(
        _Definition.must_from_class(CapabilityPreparationWorkflow)
    )


@pytest.fixture(autouse=True)
def current_workflow(monkeypatch):
    monkeypatch.setattr(workflow, "patched", lambda _: True)


@pytest.mark.asyncio
async def test_parallel_workflow_runs_one_activity_per_asset(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = asyncio.Event()
    release = asyncio.Event()
    active = 0
    calls: list[tuple[str, list[Any]]] = []

    async def execute(name: str, *, args: list[Any], **_options: Any) -> Any:
        nonlocal active
        calls.append((name, args))
        if name == "plan_capability_preparation":
            return True, 2, 1
        if name == "begin_parallel_preparation":
            return True
        if name == "prepare_capability_asset":
            active += 1
            if active == 2:
                started.set()
            await release.wait()
            active -= 1
            return f"result-{args[2]}"
        return None

    monkeypatch.setattr(workflow, "execute_activity", execute)
    run = asyncio.create_task(CapabilityPreparationWorkflow().run("prep", "token"))
    await asyncio.wait_for(started.wait(), timeout=1)
    assert active == 2
    release.set()
    await asyncio.wait_for(run, timeout=1)
    assert [args[2] for name, args in calls if name == "prepare_capability_asset"] == [
        0,
        1,
    ]
    assert next(
        args[2] for name, args in calls if name == "complete_parallel_preparation"
    ) == ["result-0", "result-1"]


@pytest.mark.asyncio
@pytest.mark.parametrize("exhausted", [False, True])
async def test_parallel_workflow_retries_only_failed_asset(
    monkeypatch: pytest.MonkeyPatch, exhausted: bool
) -> None:
    calls: list[str] = []
    asset_calls = {0: 0, 1: 0}
    published: list[str] | None = None

    async def execute(name: str, *, args: list[Any], **options: Any) -> Any:
        nonlocal published
        calls.append(name)
        if name == "plan_capability_preparation":
            return True, 2, 3
        if name == "begin_parallel_preparation":
            return True
        if name == "prepare_capability_asset":
            index = args[2]
            assert (
                options["cancellation_type"]
                == workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED
            )
            retry_limit = options["retry_policy"].maximum_attempts
            for _ in range(retry_limit):
                asset_calls[index] += 1
                if index == 1 and (exhausted or asset_calls[index] == 1):
                    await asyncio.sleep(0)
                    continue
                return f"result-{index}"
            raise RuntimeError("analysis failed")
        if name == "complete_parallel_preparation":
            published = args[2]
        return None

    monkeypatch.setattr(workflow, "execute_activity", execute)
    await CapabilityPreparationWorkflow().run("prep", "token")

    assert asset_calls == {0: 1, 1: 3 if exhausted else 2}
    assert calls.count("begin_parallel_preparation") == 1
    assert calls.count("prepare_capability_asset") == 2
    if exhausted:
        assert published is None
        assert calls.count("cleanup_parallel_preparation") == 1
        assert calls.count("fail_parallel_preparation") == 1
    else:
        assert published == ["result-0", "result-1"]
        assert "cleanup_parallel_preparation" not in calls
        assert "fail_parallel_preparation" not in calls


@pytest.mark.asyncio
async def test_parallel_cleanup_waits_for_sibling_cancellation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(workflow, "patched", lambda _: False)
    sibling_started = asyncio.Event()
    sibling_stopped = asyncio.Event()
    cleaned = False

    async def execute(name: str, *, args: list[Any], **options: Any) -> Any:
        nonlocal cleaned
        if name == "plan_capability_preparation":
            return True, 2, 1
        if name == "begin_parallel_preparation":
            return True
        if name == "prepare_capability_asset":
            assert (
                options["cancellation_type"]
                == workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED
            )
            if args[2] == 0:
                sibling_started.set()
                try:
                    await asyncio.Event().wait()
                except asyncio.CancelledError:
                    await asyncio.sleep(0)
                    sibling_stopped.set()
                    raise
            await sibling_started.wait()
            raise RuntimeError("analysis failed")
        if name == "cleanup_parallel_preparation":
            assert sibling_stopped.is_set()
            cleaned = True
        return None

    monkeypatch.setattr(workflow, "execute_activity", execute)
    await CapabilityPreparationWorkflow().run("prep", "token")
    assert cleaned


class MemoryFilesystem:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.directories: set[str] = set()

    async def mkdir(self, path: str) -> None:
        self.directories.add(path)

    async def write(self, path: str, content: bytes) -> None:
        self.objects[path] = content

    async def exists(self, path: str) -> bool:
        return path in self.objects

    async def delete(self, path: str) -> None:
        self.objects.pop(path, None)


class Capability:
    def __init__(self, *, fail: bool = False, fail_after_write: bool = False) -> None:
        self.manifest = SimpleNamespace(
            preparation=PreparationSpec(asset_slots=("source",), rules_version="v1")
        )
        self.fail = fail
        self.fail_after_write = fail_after_write

    async def prepare(self, context: Any) -> PreparationResult:
        content = await context.assets.read(context.work.assets[0].asset_id)
        if self.fail:
            raise RuntimeError("transient")
        path = (
            f"capability-results/{context.work.preparation_id}/"
            f"{context.work.attempt}/result.bin"
        )
        await context.artifacts.write(path, content.upper())
        if self.fail_after_write:
            raise RuntimeError("after-write")
        return PreparationResult(reference=path, summary="ready")


class Registry:
    def __init__(self, capability: Capability, **others: Capability) -> None:
        self._capabilities = {"example": capability, **others}

    def ids(self) -> tuple[str, ...]:
        return tuple(self._capabilities)

    def __contains__(self, capability_id: str) -> bool:
        return capability_id in self._capabilities

    def capability(self, capability_id: str) -> Capability:
        return self._capabilities[capability_id]


class ReverseCapability(Capability):
    def __init__(self) -> None:
        super().__init__()
        self.manifest = SimpleNamespace(
            preparation=PreparationSpec(asset_slots=("source",), rules_version="v2")
        )

    async def prepare(self, context: Any) -> PreparationResult:
        content = await context.assets.read(context.work.assets[0].asset_id)
        path = f"capability-results/{context.work.preparation_id}/{context.work.attempt}/result.bin"
        await context.artifacts.write(path, content[::-1])
        return PreparationResult(reference=path, summary="reversed")


@pytest.mark.asyncio
async def test_stalled_activity_heartbeats_until_cancelled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = asyncio.Event()
    heartbeats: list[None] = []

    async def stalled(_preparation_id: str, _attempt: int, _worker_token: str) -> None:
        started.set()
        await asyncio.Event().wait()

    worker = CapabilityPreparationActivities(
        cast(PreparationService, SimpleNamespace(prepare_once=stalled))
    )
    monkeypatch.setattr(
        preparation_worker.activity, "heartbeat", lambda: heartbeats.append(None)
    )
    monkeypatch.setattr(
        preparation_worker.activity, "info", lambda: SimpleNamespace(attempt=1)
    )
    task = asyncio.create_task(worker.prepare_capability("preparation", "token"))
    await asyncio.wait_for(started.wait(), timeout=1)
    await asyncio.sleep(0)
    assert heartbeats
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


@pytest.mark.asyncio
async def test_new_worker_instance_resumes_without_serving_pod_state() -> None:
    asset_id = uuid4()
    preparation_id = uuid4()
    source = b"deck"
    attempts: list[int] = []
    results: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["X-Preparation-Token"] == "job-token"
        if request.url.path.endswith("/attempts/1") or request.url.path.endswith(
            "/attempts/2"
        ):
            attempt = int(request.url.path.rsplit("/", 1)[1])
            attempts.append(attempt)
            work = PreparationWork(
                preparation_id=preparation_id,
                owner_kind="agent",
                owner_id="a1",
                runtime_id="fred-agents",
                capability_id="example",
                input_revision="revision-1",
                rules_version="v1",
                attempt=attempt,
                max_attempts=2,
                assets=(
                    PreparationAsset(
                        asset_id=asset_id,
                        slot_key="source",
                        filename="deck.pptx",
                        sha256=hashlib.sha256(source).hexdigest(),
                        size=len(source),
                    ),
                ),
            )
            return httpx.Response(200, json={"work": work.model_dump(mode="json")})
        if request.url.path.endswith(f"/assets/{asset_id}"):
            return httpx.Response(200, content=source)
        if request.url.path.endswith("/result"):
            import json

            results.append(json.loads(request.content))
            return httpx.Response(200, json={"accepted": True})
        return httpx.Response(404)

    config = cast(
        AgentPodConfig,
        SimpleNamespace(
            app=SimpleNamespace(runtime_id="fred-agents"),
            preparation=SimpleNamespace(per_capability_concurrency={}),
        ),
    )
    filesystem = MemoryFilesystem()
    async with httpx.AsyncClient(
        base_url="http://control-plane/control-plane/v1",
        transport=httpx.MockTransport(handler),
    ) as client:
        first = PreparationService(
            cast(CapabilityRegistry, Registry(Capability(fail=True))),
            client,
            cast(Any, filesystem),
            config,
        )
        with pytest.raises(RetryablePreparationError):
            await first.prepare_once(str(preparation_id), 1, "job-token")
        second = PreparationService(
            cast(CapabilityRegistry, Registry(Capability())),
            client,
            cast(Any, filesystem),
            config,
        )
        await second.prepare_once(str(preparation_id), 2, "job-token")
    assert attempts == [1, 2]
    assert len(results) == 1
    assert results[0]["state"] == "succeeded"
    assert (
        filesystem.objects[f"capability-results/{preparation_id}/2/result.bin"]
        == b"DECK"
    )
    assert f"capability-results/{preparation_id}/2" in filesystem.directories


@pytest.mark.asyncio
async def test_asset_reader_rejects_corrupt_bytes() -> None:
    asset_id = uuid4()
    work = PreparationWork(
        preparation_id=uuid4(),
        owner_kind="agent",
        owner_id="a1",
        runtime_id="fred-agents",
        capability_id="example",
        input_revision="r1",
        rules_version="v1",
        assets=(
            PreparationAsset(
                asset_id=asset_id,
                slot_key="source",
                filename="deck.pptx",
                sha256=hashlib.sha256(b"good").hexdigest(),
                size=4,
            ),
        ),
    )
    async with httpx.AsyncClient(
        base_url="http://control-plane",
        transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b"evil")),
    ) as client:
        with pytest.raises(ValueError, match="integrity"):
            await WorkerAssetReader(client, work, "job-token").read(asset_id)


@pytest.mark.asyncio
async def test_failed_attempt_removes_unpublished_artifacts() -> None:
    asset_id = uuid4()
    preparation_id = uuid4()
    source = b"deck"
    results: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/attempts/1"):
            work = PreparationWork(
                preparation_id=preparation_id,
                owner_kind="agent",
                owner_id="a1",
                runtime_id="fred-agents",
                capability_id="example",
                input_revision="r1",
                rules_version="v1",
                attempt=1,
                max_attempts=1,
                assets=(
                    PreparationAsset(
                        asset_id=asset_id,
                        slot_key="source",
                        filename="deck.pptx",
                        sha256=hashlib.sha256(source).hexdigest(),
                        size=len(source),
                    ),
                ),
            )
            return httpx.Response(200, json={"work": work.model_dump(mode="json")})
        if request.url.path.endswith(f"/assets/{asset_id}"):
            return httpx.Response(200, content=source)
        if request.url.path.endswith("/result"):
            import json

            results.append(json.loads(request.content))
            return httpx.Response(200, json={"accepted": True})
        return httpx.Response(404)

    config = cast(
        AgentPodConfig,
        SimpleNamespace(
            app=SimpleNamespace(runtime_id="fred-agents"),
            preparation=SimpleNamespace(per_capability_concurrency={}),
        ),
    )
    filesystem = MemoryFilesystem()
    async with httpx.AsyncClient(
        base_url="http://control-plane/control-plane/v1",
        transport=httpx.MockTransport(handler),
    ) as client:
        worker = PreparationService(
            cast(CapabilityRegistry, Registry(Capability(fail_after_write=True))),
            client,
            cast(Any, filesystem),
            config,
        )
        await worker.prepare_once(str(preparation_id), 1, "job-token")
    assert filesystem.objects == {}
    assert results[0]["state"] == "failed"


@pytest.mark.asyncio
async def test_two_installed_capabilities_use_the_same_worker_path() -> None:
    preparation_ids = {"example": uuid4(), "reverse": uuid4()}
    assets = {"example": uuid4(), "reverse": uuid4()}
    source = b"mixed"
    reported: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/attempts/1"):
            preparation_id = request.url.path.split("/")[-3]
            capability_id = next(
                key
                for key, value in preparation_ids.items()
                if str(value) == preparation_id
            )
            work = PreparationWork(
                preparation_id=preparation_ids[capability_id],
                owner_kind="agent",
                owner_id="a1",
                runtime_id="fred-agents",
                capability_id=capability_id,
                input_revision=f"revision-{capability_id}",
                rules_version="v2" if capability_id == "reverse" else "v1",
                attempt=1,
                assets=(
                    PreparationAsset(
                        asset_id=assets[capability_id],
                        slot_key="source",
                        filename="source.txt",
                        sha256=hashlib.sha256(source).hexdigest(),
                        size=len(source),
                    ),
                ),
            )
            return httpx.Response(200, json={"work": work.model_dump(mode="json")})
        if "/assets/" in request.url.path:
            return httpx.Response(200, content=source)
        if request.url.path.endswith("/result"):
            import json

            reported.append(json.loads(request.content))
            return httpx.Response(200, json={"accepted": True})
        return httpx.Response(404)

    config = cast(
        AgentPodConfig,
        SimpleNamespace(
            app=SimpleNamespace(runtime_id="fred-agents"),
            preparation=SimpleNamespace(per_capability_concurrency={}),
        ),
    )
    filesystem = MemoryFilesystem()
    async with httpx.AsyncClient(
        base_url="http://control-plane/control-plane/v1",
        transport=httpx.MockTransport(handler),
    ) as client:
        worker = PreparationService(
            cast(
                CapabilityRegistry, Registry(Capability(), reverse=ReverseCapability())
            ),
            client,
            cast(Any, filesystem),
            config,
        )
        for preparation_id in preparation_ids.values():
            await worker.prepare_once(str(preparation_id), 1, "job-token")
    assert {result["state"] for result in reported} == {"succeeded"}
    assert (
        filesystem.objects[
            f"capability-results/{preparation_ids['example']}/1/result.bin"
        ]
        == b"MIXED"
    )
    assert (
        filesystem.objects[
            f"capability-results/{preparation_ids['reverse']}/1/result.bin"
        ]
        == b"dexim"
    )


@pytest.mark.asyncio
async def test_cleanup_deletes_only_the_leased_preparation_prefix() -> None:
    preparation_id = uuid4()
    claim_id = uuid4()
    completed: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/cleanup/claim"):
            assert request.url.params["runtime_id"] == "fred-agents"
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "preparation_id": str(preparation_id),
                            "claim_id": str(claim_id),
                        }
                    ]
                },
            )
        if request.url.path.endswith("/cleanup/complete"):
            import json

            completed.append(json.loads(request.content))
            return httpx.Response(200, json={"accepted": True})
        return httpx.Response(404)

    class Filesystem(MemoryFilesystem):
        async def delete(self, path: str) -> None:
            assert path == f"capability-results/{preparation_id}"
            self.objects = {
                key: value
                for key, value in self.objects.items()
                if not key.startswith(path + "/")
            }

    filesystem = Filesystem()
    filesystem.objects = {
        f"capability-results/{preparation_id}/1/result.bin": b"old",
        "capability-results/other/1/result.bin": b"keep",
    }
    config = cast(
        AgentPodConfig,
        SimpleNamespace(
            app=SimpleNamespace(runtime_id="fred-agents"),
            preparation=SimpleNamespace(per_capability_concurrency={}),
        ),
    )
    async with httpx.AsyncClient(
        base_url="http://control-plane/control-plane/v1",
        transport=httpx.MockTransport(handler),
    ) as client:
        worker = PreparationService(
            cast(CapabilityRegistry, Registry(Capability())),
            client,
            cast(Any, filesystem),
            config,
        )
        assert await worker.cleanup_once() == 1
    assert filesystem.objects == {"capability-results/other/1/result.bin": b"keep"}
    assert completed == [{"claim_id": str(claim_id)}]


@pytest.mark.asyncio
async def test_temporal_policy_failure_is_terminal_and_identifies_asset(monkeypatch):
    blocked = BlockedAsset(
        asset_id=uuid4(), notice=ContentNotice(kind="output_filtered")
    )
    second = BlockedAsset(asset_id=uuid4(), notice=ContentNotice(kind="prompt_blocked"))
    calls = []
    failures = []

    async def prepare(job, attempt, index, token):
        calls.append(index)
        if index == 1:
            await asyncio.sleep(0)
            raise AssetPolicyBlocked(blocked)
        if index == 4:
            raise AssetPolicyBlocked(second)
        return "ok"

    async def fail(job, attempt, token, detail):
        failures.append(detail)

    worker = CapabilityPreparationActivities(
        cast(
            PreparationService,
            SimpleNamespace(
                prepare_capability_asset=prepare, fail_parallel_preparation=fail
            ),
        )
    )
    monkeypatch.setattr(preparation_worker.activity, "heartbeat", lambda: None)

    async def execute(name, *, args, **options):
        if name == "plan_capability_preparation":
            return True, 5, 3
        if name == "begin_parallel_preparation":
            return True
        if name == "prepare_capability_asset":
            for _ in range(options["retry_policy"].maximum_attempts):
                try:
                    return await worker.prepare_capability_asset(*args)
                except ApplicationError as error:
                    if error.non_retryable:
                        raise RuntimeError("Activity failed") from error
        elif name == "fail_parallel_preparation":
            await worker.fail_parallel_preparation(*args)
        else:
            assert name == "cleanup_parallel_preparation"
        return None

    monkeypatch.setattr(workflow, "execute_activity", execute)
    await CapabilityPreparationWorkflow().run("prep", "token")
    assert calls == list(range(5))
    assert failures == [[blocked, second]]
