"""Worker admission, complete readiness and terminal failures on durable storage."""

import asyncio
import os
from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

import httpx
import pytest
from fred_runtime.app import conversation_fork_worker as worker_module
from fred_runtime.app.conversation_fork_worker import ConversationForkWorker, ForkWork
from fred_runtime.capabilities import CapabilityRegistry
from fred_runtime.runtime_support.active_turn import ActiveTurnStore
from fred_runtime.runtime_support.conversation_fork_resources import (
    ForkFileReference,
    ForkResourcePlan,
    ForkResources,
)
from temporalio.exceptions import ApplicationError
from temporalio.testing import ActivityEnvironment
from test_conversation_fork import ASSOCIATION, OTHER, SESSION, seed, target_count

pytest_plugins = ["test_conversation_fork"]
pytestmark = pytest.mark.asyncio


def work():
    return ForkWork(
        session_id=UUID(OTHER),
        attempt_id=uuid4(),
        source_session_id=UUID(SESSION),
        source_exchange_id="exchange-1",
        subject_id=ASSOCIATION["subject_id"],
        space_id=UUID(ASSOCIATION["space_id"]),
        agent_instance_id=UUID(ASSOCIATION["instance_id"]),
        template_id=UUID(ASSOCIATION["template_id"]),
        runtime_id=ASSOCIATION["runtime_id"],
        agent_configuration_revision=1,
        state="pending",
        installation_id=uuid4(),
        files_ready=True,
        files_error=None,
        file_warnings=[],
    )


async def worker(engine, request, context):
    cp, history, lease, _, _ = await seed(engine)
    await lease.release()
    return ConversationForkWorker(
        request,
        context.runtime_id,
        context.installation_id,
        CapabilityRegistry(),
        Mock(),
        None,
        cp,
        history,
        None,
    )


def submission(context):
    return {
        "session_id": str(context.session_id),
        "attempt_id": str(context.attempt_id),
    }


async def test_ready_waits_for_indexing_and_keeps_runtime_warnings(sqlite, monkeypatch):
    context = work()
    confirmations = []
    reads = 0

    async def request(method, path, **kwargs):
        nonlocal reads
        if path.endswith("/work"):
            reads += 1
            return httpx.Response(
                200,
                json=context.model_copy(update={"files_ready": reads >= 3}).model_dump(
                    mode="json"
                ),
            )
        assert path.endswith("/confirm")
        assert reads == 3 and await target_count(sqlite) == 2
        confirmations.append(kwargs["json"])
        return httpx.Response(204)

    runner = await worker(sqlite, request, context)
    monkeypatch.setattr(worker_module, "_FILE_POLL_SECONDS", 0)
    await ActivityEnvironment().run(runner.prepare, submission(context))
    assert confirmations == [
        {
            "attempt_id": str(context.attempt_id),
            "error": None,
            "warnings": ["Some earlier attachments could not be verified."],
        }
    ]
    lease = await ActiveTurnStore(sqlite).take(OTHER)
    assert lease is not None
    await lease.release()


@pytest.mark.parametrize("status", [403, 404, 409, 503])
async def test_work_refusals_never_publish_and_transient_errors_are_sanitized(
    sqlite, status
):
    context = work()

    async def request(method, path, **kwargs):
        response = httpx.Response(
            status,
            content=b"private-response-body",
            request=httpx.Request(method, "http://cp.invalid" + path),
        )
        response.raise_for_status()

    runner = await worker(sqlite, request, context)
    if status == 503:
        with pytest.raises(ApplicationError, match="fork_interrupted") as error:
            await ActivityEnvironment().run(runner.prepare, submission(context))
        assert "private" not in str(error.value)
    else:
        await ActivityEnvironment().run(runner.prepare, submission(context))
    assert await target_count(sqlite) == 0


async def test_permanent_snapshot_failure_is_confirmed(sqlite):
    context = work().model_copy(update={"source_exchange_id": "missing"})
    request = AsyncMock(
        side_effect=[
            httpx.Response(200, json=context.model_dump(mode="json")),
            httpx.Response(200, json=context.model_dump(mode="json")),
            httpx.Response(204),
        ]
    )
    runner = await worker(sqlite, request, context)
    await ActivityEnvironment().run(runner.prepare, submission(context))
    assert request.call_args.kwargs["json"]["error"] == "fork_snapshot_unavailable"
    assert await target_count(sqlite) == 0


async def test_cancellation_releases_lease_without_confirming(sqlite, monkeypatch):
    context = work()
    started = asyncio.Event()

    async def stalled(*args, **kwargs):
        started.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(worker_module, "plan_runtime_fork", stalled)
    request = AsyncMock(
        return_value=httpx.Response(200, json=context.model_dump(mode="json"))
    )
    runner = await worker(sqlite, request, context)
    task = asyncio.create_task(
        ActivityEnvironment().run(runner.prepare, submission(context))
    )
    await asyncio.wait_for(started.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert request.await_count == 2
    assert all(call.args[0] == "GET" for call in request.await_args_list)
    assert await target_count(sqlite) == 0
    lease = await ActiveTurnStore(sqlite).take(OTHER)
    assert lease is not None
    await lease.release()


async def test_missing_preview_still_proves_the_exact_primary(sqlite):
    context = work()
    document, preview, source_content, target_document, target_content = [
        str(uuid4()) for _ in range(5)
    ]
    request = AsyncMock(
        return_value=httpx.Response(
            200,
            json={
                "source_document_id": document,
                "source_content_id": preview,
                "status": "unavailable",
                "target_document_id": None,
                "target_content_id": None,
                "source_primary_content_id": source_content,
                "target_primary_content_id": target_content,
                "target_primary_document_id": target_document,
            },
        )
    )
    runner = await worker(sqlite, request, context)
    primary_ref = ForkFileReference(document, None)
    preview_ref = ForkFileReference(document, preview, "preview")
    plan = ForkResourcePlan(files={primary_ref, preview_ref})
    mappings = await runner.files(context, plan)
    primary = next(item for item in mappings if item.reference == primary_ref)
    assert primary.status == "copied" and primary.target_document_id == target_document
    assert primary.target_content_id == target_content
    ForkResources(SESSION, OTHER, ASSOCIATION["space_id"], mappings)
    assert request.await_count == 1


async def test_unversioned_file_is_never_replaced_by_current_content(sqlite):
    context = work()
    request = AsyncMock()
    runner = await worker(sqlite, request, context)
    mappings = await runner.files(
        context, ForkResourcePlan(files={ForkFileReference(str(uuid4()), None)})
    )
    assert mappings[0].status == "unavailable"
    request.assert_not_called()


@pytest.mark.integration
@pytest.mark.skipif(
    os.environ.get("FRED_PREPARATION_TEMPORAL_TEST") != "1",
    reason="explicit disposable Docker Temporal test",
)
async def test_temporal_fork_restarts_after_commit_without_source(sqlite):
    import subprocess

    from fred_runtime.app.preparation_worker import WORKFLOW_RUNNER
    from fred_runtime.capabilities.preparation_workflow import PrepareConversationFork
    from temporalio.client import Client
    from temporalio.worker import Worker

    context = work()
    confirmations = []
    interrupted = asyncio.Event()

    async def request(method, path, **kwargs):
        if path.endswith("/work"):
            return httpx.Response(200, json=context.model_dump(mode="json"))
        assert path.endswith("/confirm")
        confirmations.append(kwargs["json"])
        if len(confirmations) == 1:
            await first.history.delete_session(SESSION)
            await first.checkpointer.adelete_session_threads(
                SESSION, derived_prefix=f"{SESSION}:"
            )
            interrupted.set()
            raise httpx.ReadError("DO-NOT-RETAIN-private-token-or-snapshot")
        return httpx.Response(204)

    first = await worker(sqlite, request, context)
    name = f"fred-fork-test-{uuid4().hex}"
    subprocess.run(
        [
            "docker",
            "run",
            "-d",
            "--name",
            name,
            "-p",
            "127.0.0.1::7233",
            "--entrypoint",
            "temporal",
            "mirror.gcr.io/temporalio/admin-tools:1.28",
            "server",
            "start-dev",
            "--ip",
            "0.0.0.0",
            "--headless",
        ],
        check=True,
        capture_output=True,
    )
    try:
        host = subprocess.check_output(
            ["docker", "port", name, "7233/tcp"], text=True
        ).strip()
        client = None
        for _ in range(40):
            try:
                client = await Client.connect(host)
                break
            except RuntimeError:
                await asyncio.sleep(0.5)
        assert client is not None
        queue = f"fork-test-{uuid4()}"
        async with Worker(
            client,
            task_queue=queue,
            workflows=[PrepareConversationFork],
            workflow_runner=WORKFLOW_RUNNER,
            activities=[first.prepare],
        ):
            handle = await client.start_workflow(
                PrepareConversationFork.run,
                submission(context),
                id=f"fork-{context.session_id}",
                task_queue=queue,
            )
            await asyncio.wait_for(interrupted.wait(), 30)
        second = ConversationForkWorker(
            request,
            context.runtime_id,
            context.installation_id,
            first.registry,
            first.filesystem,
            None,
            first.checkpointer,
            first.history,
            None,
        )
        async with Worker(
            client,
            task_queue=queue,
            workflows=[PrepareConversationFork],
            workflow_runner=WORKFLOW_RUNNER,
            activities=[second.prepare],
        ):
            await asyncio.wait_for(handle.result(), 150)
        assert len(confirmations) == 2 and confirmations[0] == confirmations[1]
        assert await target_count(sqlite) == 2
        serialized = (await handle.fetch_history()).to_json()
        assert "DO-NOT-RETAIN" not in serialized and "answer-0" not in serialized
    finally:
        subprocess.run(["docker", "rm", "-f", name], check=True, capture_output=True)


async def test_lease_takeover_fences_sql_copy(sqlite, monkeypatch):
    from fred_runtime.runtime_support.active_turn import ACTIVE_TURN
    from fred_runtime.runtime_support.conversation_fork_capabilities import (
        PreparedCapabilityFork,
    )
    from sqlalchemy import update

    context = work()
    request = AsyncMock(
        return_value=httpx.Response(200, json=context.model_dump(mode="json"))
    )
    runner = await worker(sqlite, request, context)

    async def takeover(*args, **kwargs):
        async with sqlite.begin() as conn:
            await conn.execute(
                update(ACTIVE_TURN)
                .where(ACTIVE_TURN.c.session_id == OTHER)
                .values(owner_token="another-owner")
            )
        return PreparedCapabilityFork(SESSION, OTHER, {}, {})

    monkeypatch.setattr(worker_module, "prepare_capability_fork", takeover)
    with pytest.raises(ApplicationError, match="fork_interrupted"):
        await ActivityEnvironment().run(runner.prepare, submission(context))
    assert request.await_count == 2
    assert all(call.args[0] == "GET" for call in request.await_args_list)
    assert await target_count(sqlite) == 0


@pytest.mark.parametrize("status", [422, 503])
async def test_file_quota_fails_globally_and_storage_failure_retries(sqlite, status):
    from fred_core.history.history_models import SessionHistoryRow
    from sqlalchemy import update

    context = work()
    confirmations = []

    async def request(method, path, **kwargs):
        if path.endswith("/work"):
            return httpx.Response(200, json=context.model_dump(mode="json"))
        if path.endswith("/files"):
            httpx.Response(
                status, request=httpx.Request(method, "http://cp.invalid" + path)
            ).raise_for_status()
        confirmations.append(kwargs["json"])
        return httpx.Response(204)

    runner = await worker(sqlite, request, context)
    async with sqlite.begin() as conn:
        await conn.execute(
            update(SessionHistoryRow)
            .where(SessionHistoryRow.session_id == SESSION)
            .values(
                fork_files_json=[
                    {"document_id": str(uuid4()), "content_id": str(uuid4())}
                ]
            )
        )
    if status == 422:
        await ActivityEnvironment().run(runner.prepare, submission(context))
        assert confirmations[0]["error"] == "fork_files_rejected"
    else:
        with pytest.raises(ApplicationError, match="fork_interrupted"):
            await ActivityEnvironment().run(runner.prepare, submission(context))
        assert confirmations == []
    assert await target_count(sqlite) == 0


async def test_retry_log_keeps_attempt_correlation_without_private_error(
    sqlite, monkeypatch
):
    from fred_core.logs.context import current_context

    context = work()
    runner = await worker(
        sqlite,
        AsyncMock(side_effect=httpx.ReadError("private-object-details")),
        context,
    )
    observations = []

    def warning(message, *, extra):
        observations.append((current_context(), message, extra))

    monkeypatch.setattr(worker_module.logger, "warning", warning)
    with pytest.raises(ApplicationError, match="fork_interrupted"):
        await ActivityEnvironment().run(runner.prepare, submission(context))
    assert len(observations) == 1
    fields, message, extra = observations[0]
    assert fields.get("session_id") == str(context.session_id)
    assert fields.get("attempt_id") == str(context.attempt_id)
    assert "private-object-details" not in str(observations)
    assert extra == {"error_code": "fork_interrupted", "reason": "ReadError"}
    assert current_context().get("attempt_id") is None
