# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
import json
import os
from collections.abc import AsyncIterator
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from control_plane_backend.agent_instances.store import AgentInstanceStore
from control_plane_backend.config.models import RuntimeCatalogSourceConfig
from control_plane_backend.models.agent_instance_models import AgentInstanceRow
from control_plane_backend.models.base import utcnow
from control_plane_backend.models.session_attachment_models import SessionAttachmentRow
from control_plane_backend.models.session_metadata_models import (
    SessionContextPromptRow,
    SessionMetadataRow,
)
from control_plane_backend.product import service as product_service
from control_plane_backend.product.api import authorize_fork_erasure
from control_plane_backend.product.dependencies import ProductServiceDependencies
from control_plane_backend.product.schemas import CreateConversationForkRequest
from control_plane_backend.product.service import (
    ExecutionPreparationError,
    get_runtime_binding_for_team,
    list_sessions,
)
from control_plane_backend.product.session_details import get_session
from control_plane_backend.sessions.attachment_store import (
    SessionAttachmentRecord,
    SessionAttachmentStore,
)
from control_plane_backend.sessions.erasure_service import ConversationErasureService
from control_plane_backend.sessions.fork_dispatcher import dispatch_forks
from control_plane_backend.sessions.fork_preparation import (
    ForkActivities,
    ForkReceipt,
    finish_fork,
    list_conversation_fork_anchors,
    prepare_fork,
    reserve_conversation_fork,
    retry_conversation_fork,
    schedule_fork,
)
from control_plane_backend.sessions.fork_workflow import (
    ConversationForkWorkflow,
    ForkWork,
)
from control_plane_backend.sessions.store import (
    SessionMetadataRecord,
    SessionMetadataStore,
)
from fastapi import BackgroundTasks, HTTPException, Request
from fred_core.security.fork_workload import ForkWorkload
from fred_core import KeycloakUser
from fred_core.common import TeamId
from fred_core.history.managed_session_erasure import SESSION_ERASURE_HEADER
from fred_core.scheduler import SchedulerBackend
from fred_core.sql import make_session_factory
from sqlalchemy import Table, delete, update
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.schema import CreateSchema, DropSchema
from temporalio.client import Client
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.worker import Worker

TEAM = TeamId("team")
OWNER = "person"
SOURCE = "original-conversation"
RUNTIME = RuntimeCatalogSourceConfig(
    runtime_id="runtime", base_url="http://runtime/pod/v1", ingress_prefix="/fred/v1"
)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("peer", "host"), [("192.0.2.1", "localhost"), ("127.0.0.1", "example.org")]
)
async def test_local_fork_routes_require_a_loopback_peer_and_host(peer, host):
    from fastapi import FastAPI

    from control_plane_backend.product import api

    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[api.get_product_service_dependencies] = lambda: (
        SimpleNamespace(fork_workload=ForkWorkload(loopback_only=True))
    )
    app.dependency_overrides[api.require_own_credential] = lambda: KeycloakUser(
        uid="admin", username="admin", roles=[]
    )
    path = "/teams/team/sessions/example/fork"
    transport = httpx.ASGITransport(app=app, client=(peer, 1234))
    async with httpx.AsyncClient(
        transport=transport, base_url=f"http://{host}"
    ) as client:
        for response in (
            await client.get(path + "-anchors"),
            await client.post(
                path, json={"exchange_id": "reply", "creation_key": str(uuid4())}
            ),
            await client.post(path + "/retry"),
        ):
            assert response.status_code == 403
            assert response.json()["detail"] == "local_fork_requires_loopback"


@pytest.mark.asyncio
@pytest.mark.parametrize("local", [False, True])
async def test_fork_erasure_confirms_only_a_pending_fork_on_the_bound_runtime(
    local, tmp_path, monkeypatch
):
    monkeypatch.setenv("HOME", str(tmp_path))
    request = Request(
        {
            "type": "http",
            "path": "/",
            "client": ("127.0.0.1", 1234),
            "headers": [(b"host", b"localhost")],
        }
    )
    caller = KeycloakUser(
        uid="cp", username="cp", client_id="local-cp", roles=["service_agent"]
    )
    session = SimpleNamespace(
        fork=None, trace_erasing=False, source_runtime_id="runtime"
    )
    store = SimpleNamespace(get=AsyncMock(return_value=session))
    deps = cast(
        ProductServiceDependencies,
        SimpleNamespace(
            fork_workload=ForkWorkload("local-cp", loopback_only=local),
            configuration=SimpleNamespace(
                security=SimpleNamespace(m2m=SimpleNamespace(client_id="local-cp"))
            ),
            get_session_metadata_store=lambda: store,
        ),
    )
    target = "fork-132b07c7-62c2-56bd-85ca-4897a560c003"
    with pytest.raises(HTTPException) as unrelated_caller:
        await authorize_fork_erasure(
            target,
            "runtime",
            deps,
            request,
            caller.model_copy(update={"client_id": "unrelated"}),
        )
    assert unrelated_caller.value.status_code == 403
    store.get.assert_not_awaited()
    if local:
        token = await deps.fork_workload.bearer("http://localhost", None)
        request = Request(
            {
                **request.scope,
                "headers": [
                    (b"host", b"localhost"),
                    (b"authorization", token.encode()),
                ],
            }
        )
        caller = KeycloakUser(uid="admin", username="admin", roles=[])
    for fork, erasing, runtime_id in (
        (None, True, "runtime"),
        (object(), False, "runtime"),
        (object(), True, "other-runtime"),
    ):
        session.fork, session.trace_erasing = fork, erasing
        with pytest.raises(HTTPException) as unavailable:
            await authorize_fork_erasure(target, runtime_id, deps, request, caller)
        assert unavailable.value.status_code == 404
    assert (
        await authorize_fork_erasure(target, "runtime", deps, request, caller)
    ).status_code == 204


@pytest_asyncio.fixture(
    params=[
        "sqlite",
        pytest.param(
            "postgres",
            marks=[pytest.mark.integration, pytest.mark.integration_postgres],
        ),
    ]
)
async def engines(
    tmp_path: Path, request: pytest.FixtureRequest
) -> AsyncIterator[tuple[AsyncEngine, AsyncEngine]]:
    url = (
        os.environ.get("FRED_TEST_POSTGRES_URL")
        if request.param == "postgres"
        else f"sqlite+aiosqlite:///{tmp_path / 'fork.sqlite'}"
    )
    if not url:
        pytest.skip("Set FRED_TEST_POSTGRES_URL to a disposable database")
    postgres = request.param == "postgres"
    schema = f"cp_fork_{uuid4().hex[:12]}"
    admin = create_async_engine(url) if postgres else None
    if admin is not None:
        async with admin.begin() as conn:
            await conn.execute(CreateSchema(schema))
    options = {"server_settings": {"search_path": schema}} if postgres else {}
    first = create_async_engine(url, connect_args=options)
    second = create_async_engine(url, connect_args=options)
    try:
        async with first.begin() as conn:
            for table in (
                AgentInstanceRow,
                SessionMetadataRow,
                SessionContextPromptRow,
                SessionAttachmentRow,
            ):
                await conn.run_sync(cast(Table, table.__table__).create)
        async with make_session_factory(first)() as session, session.begin():
            session.add(
                AgentInstanceRow(
                    agent_instance_id="instance",
                    team_id=str(TEAM),
                    template_id="catalog-template",
                    source_runtime_id=RUNTIME.runtime_id,
                    source_agent_id="runtime-template",
                    display_name="Test agent",
                )
            )
        await SessionMetadataStore(first).create(
            SessionMetadataRecord(
                session_id=SOURCE,
                team_id=TEAM,
                agent_instance_id="instance",
                user_id=OWNER,
                title="Original title",
            ),
            capture_agent_snapshot=True,
        )
        yield first, second
    finally:
        await first.dispose()
        await second.dispose()
        if admin is not None:
            async with admin.begin() as conn:
                await conn.execute(DropSchema(schema, cascade=True))
            await admin.dispose()


async def _bearer() -> str:
    return "Bearer test-workload"


def _dependencies(
    engine: AsyncEngine, client: httpx.AsyncClient
) -> ProductServiceDependencies:
    store = SessionMetadataStore(engine)
    agents = AgentInstanceStore(engine)
    return cast(
        ProductServiceDependencies,
        SimpleNamespace(
            fork_workload=ForkWorkload("local-cp"),
            get_session_metadata_store=lambda: store,
            get_session_attachment_store=lambda: SessionAttachmentStore(engine),
            get_agent_instance_store=lambda: agents,
            get_sql_session_factory=lambda: make_session_factory(engine),
            get_runtime_http_client=lambda: client,
            get_service_bearer=_bearer,
            configuration=SimpleNamespace(
                scheduler=SimpleNamespace(
                    enabled=True, backend=SchedulerBackend.TEMPORAL
                ),
                security=SimpleNamespace(m2m=SimpleNamespace(enabled=True)),
                platform=SimpleNamespace(runtime_catalog_sources=[RUNTIME]),
            ),
        ),
    )


async def _reserve(
    deps: ProductServiceDependencies, key: CreateConversationForkRequest
) -> SessionMetadataRecord:
    return await reserve_conversation_fork(
        deps=deps,
        user_id=OWNER,
        team_id=TEAM,
        source_session_id=SOURCE,
        request=key,
    )


@pytest.mark.asyncio
async def test_fork_visibility_and_preparation_across_database_pools(
    engines: tuple[AsyncEngine, AsyncEngine],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, second = engines
    copy_started = asyncio.Event()
    release_copy = asyncio.Event()
    copied: list[str] = []
    attachment_store = SessionAttachmentStore(first)
    for name in ("sent", "later"):
        await attachment_store.save(
            SessionAttachmentRecord(SOURCE, name, name, "", document_uid=name)
        )
    read_scope = product_service._in_read_session

    async def scoped_reads(deps, reads):
        if reads.__name__ == "_platform_reads":
            return None
        return await read_scope(deps, reads)

    monkeypatch.setattr(product_service, "_in_read_session", scoped_reads)

    async def runtime(req: httpx.Request) -> httpx.Response:
        data = json.loads(req.content)
        assert req.headers["authorization"] == "Bearer test-workload"
        assert data["owner_user_id"] == OWNER
        assert data["source_session_id"] == SOURCE
        assert data["agent_instance_id"] == "instance"
        assert data["template_id"] == "runtime-template"
        if req.url.path.endswith("/conversation-fork-anchors"):
            offered = (
                ["selected"] if data.get("exchange_id") in {None, "selected"} else []
            )
            return httpx.Response(200, json=offered)
        copied.append(data["target_session_id"])
        assert set(data["attachment_ids"]) == {"sent", "later"}
        copy_started.set()
        await release_copy.wait()
        return httpx.Response(
            200,
            json={
                "final_rank": 9,
                "attachment_ids": ["sent"],
                "composer_settings": {
                    "reasoning": False,
                    "selected_document_uids": ["source-file"],
                },
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as client:
        api = _dependencies(first, client)
        worker = _dependencies(second, client)
        assert await list_conversation_fork_anchors(
            deps=api,
            team_id=TEAM,
            user_id=OWNER,
            source_session_id=SOURCE,
        ) == ["selected"]
        with pytest.raises(HTTPException) as legacy:
            await _reserve(
                api,
                CreateConversationForkRequest(
                    exchange_id="legacy", creation_key=uuid4()
                ),
            )
        assert legacy.value.status_code == 409
        with pytest.raises(HTTPException) as foreign:
            await reserve_conversation_fork(
                deps=api,
                user_id="other",
                team_id=TEAM,
                source_session_id=SOURCE,
                request=CreateConversationForkRequest(
                    exchange_id="selected", creation_key=uuid4()
                ),
            )
        assert foreign.value.status_code == 404

        key = CreateConversationForkRequest(
            exchange_id="selected", creation_key=uuid4()
        )
        target = await _reserve(api, key)
        assert target.fork_status == "preparing"
        assert (await _reserve(worker, key)).session_id == target.session_id
        processing = asyncio.create_task(
            prepare_fork(worker, ForkWork(target.session_id, 0))
        )
        try:
            await asyncio.wait_for(copy_started.wait(), 3)
            listed = {
                item.session_id: item for item in await list_sessions(TEAM, api, OWNER)
            }
            assert listed[target.session_id].fork_status == "preparing"
            details = await get_session(
                team_id=TEAM, session_id=target.session_id, user_id=OWNER, deps=api
            )
            assert details is not None
            assert details.messages_url is None
            assert details.fork_source_session_id == SOURCE
            assert details.title == "Original title"
            with pytest.raises(ExecutionPreparationError, match="fork_not_ready"):
                await get_runtime_binding_for_team(
                    "instance",
                    TEAM,
                    api,
                    owner_session=(OWNER, target.session_id),
                )
        finally:
            release_copy.set()
            assert await processing is None

        assert copied == [target.session_id]
        branch_files = SessionAttachmentStore(second)
        assert [
            row.document_uid
            for row in await branch_files.list_for_session(target.session_id)
        ] == ["sent"]
        assert await attachment_store.release(SOURCE, "sent") == (True, None)
        _, cleanup = await branch_files.release(target.session_id, "sent")
        assert cleanup is not None and cleanup.document_uid == "sent"
        assert await branch_files.list_for_session(target.session_id) == []
        details = await get_session(
            team_id=TEAM, session_id=target.session_id, user_id=OWNER, deps=api
        )
        assert details is not None
        assert details.fork_status == "ready"
        assert (
            details.messages_url
            == f"/fred/v1/agents/sessions/{target.session_id}/messages"
        )
        assert details.fork_final_rank == 9
        assert details.fork_composer_settings == {
            "reasoning": False,
            "selected_document_uids": ["source-file"],
        }
        with pytest.raises(ExecutionPreparationError, match="fork_not_ready"):
            await get_runtime_binding_for_team(
                "instance",
                TEAM,
                api,
                owner_session=("other", target.session_id),
            )

        async with first.begin() as conn:
            await conn.execute(
                delete(SessionMetadataRow).where(
                    SessionMetadataRow.session_id == SOURCE
                )
            )
        details = await get_session(
            team_id=TEAM, session_id=target.session_id, user_id=OWNER, deps=worker
        )
        assert details is not None
        assert details.fork_status == "ready"
        assert details.fork_source_status == "deleted"
        assert details.fork_source_session_id is None


async def _make_due(engine: AsyncEngine, session_id: str) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            update(SessionMetadataRow)
            .where(SessionMetadataRow.session_id == session_id)
            .values(fork_due_at=utcnow() - timedelta(seconds=1))
        )


@pytest.mark.asyncio
async def test_dispatch_reconciles_a_lost_start_response_across_pools(
    engines: tuple[AsyncEngine, AsyncEngine],
) -> None:
    first, second = engines
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(200, json=["selected"])
        )
    ) as client:
        api = _dependencies(first, client)
        target = await _reserve(
            api,
            CreateConversationForkRequest(exchange_id="selected", creation_key=uuid4()),
        )
        work = ForkWork(target.session_id, 0)
        workflow_id = f"test-forks/{target.session_id}/0"
        start = AsyncMock(
            side_effect=[
                TimeoutError(),
                WorkflowAlreadyStartedError(workflow_id, "ConversationForkWorkflow"),
            ]
        )
        temporal = cast(Client, SimpleNamespace(start_workflow=start))
        await dispatch_forks(temporal, make_session_factory(first), "test-forks")
        await dispatch_forks(temporal, make_session_factory(second), "test-forks")
        assert start.await_count == 1
        await _make_due(first, target.session_id)
        await dispatch_forks(temporal, make_session_factory(second), "test-forks")
        await dispatch_forks(temporal, make_session_factory(first), "test-forks")
        assert start.await_count == 2
        for call in start.await_args_list:
            assert call.args[1] == work and call.kwargs["id"] == workflow_id
            assert call.kwargs["task_queue"] == "test-forks"
        stored = await api.get_session_metadata_store().get(target.session_id)
        assert stored is not None and stored.fork_status == "preparing"


@pytest.mark.asyncio
async def test_expiry_and_manual_retry_fence_the_previous_workflow(
    engines: tuple[AsyncEngine, AsyncEngine],
) -> None:
    first, second = engines
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(200, json=["selected"])
        )
    ) as client:
        api, worker = _dependencies(first, client), _dependencies(second, client)
        target = await _reserve(
            api,
            CreateConversationForkRequest(exchange_id="selected", creation_key=uuid4()),
        )
        assert target.fork is not None
        now = utcnow() - timedelta(seconds=1)
        target.fork.deadline_at = now
        async with first.begin() as conn:
            await conn.execute(
                update(SessionMetadataRow)
                .where(SessionMetadataRow.session_id == target.session_id)
                .values(
                    conversation_fork=target.fork.model_dump(mode="json"),
                    fork_due_at=now,
                )
            )
        # Reads expire the reservation even with all Temporal workers stopped.
        expired = await api.get_session_metadata_store().get(target.session_id)
        assert expired is not None and expired.fork_status == "failed"
        start = AsyncMock()
        await dispatch_forks(
            cast(Client, SimpleNamespace(start_workflow=start)),
            make_session_factory(second),
            "test-forks",
        )
        start.assert_not_awaited()
        failed = await worker.get_session_metadata_store().get(target.session_id)
        assert failed is not None and failed.fork is not None
        assert failed.fork_status == "failed" and failed.fork.retryable
        assert failed.fork.error == "fork_preparation_expired"
        retry = await retry_conversation_fork(
            deps=worker, team_id=TEAM, user_id=OWNER, session_id=target.session_id
        )
        assert retry.fork is not None and retry.fork.generation == 1
        assert retry.fork_status == "preparing"
        await finish_fork(
            api,
            ForkWork(target.session_id, 0),
            receipt=ForkReceipt(final_rank=123, attachment_ids=[]),
        )
        current = await api.get_session_metadata_store().get(target.session_id)
        assert current is not None and current.fork_status == "preparing"
        await finish_fork(
            worker,
            ForkWork(target.session_id, 1),
            receipt=ForkReceipt(final_rank=456, attachment_ids=[]),
        )
        ready = await api.get_session_metadata_store().get(target.session_id)
        assert (
            ready is not None
            and ready.fork is not None
            and ready.fork.final_rank == 456
        )


@pytest.mark.asyncio
async def test_only_memory_dispatches_after_the_response(engines):
    copies = []

    async def runtime(req: httpx.Request) -> httpx.Response:
        assert req.headers["authorization"] == "Bearer test-workload"
        if req.url.path.endswith("anchors"):
            return httpx.Response(200, json=["selected"])
        copies.append(json.loads(req.content)["target_session_id"])
        return httpx.Response(200, json={"final_rank": 1, "attachment_ids": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as client:
        api = _dependencies(engines[0], client)
        for backend in (SchedulerBackend.TEMPORAL, SchedulerBackend.MEMORY):
            api.configuration.scheduler.backend = backend
            target = await _reserve(
                api,
                CreateConversationForkRequest(
                    exchange_id="selected", creation_key=uuid4()
                ),
            )
            tasks = BackgroundTasks()
            schedule_fork(tasks, api, target)
            assert not copies
            await tasks()
            stored = await api.get_session_metadata_store().get(target.session_id)
            assert stored is not None
            if backend == SchedulerBackend.TEMPORAL:
                assert stored.fork_status == "preparing" and not copies
            else:
                assert stored.fork_status == "ready" and copies == [target.session_id]


@pytest.mark.asyncio
async def test_disabled_scheduler_refuses_forks(
    tmp_path: Path,
) -> None:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'unused.sqlite'}")
    runtime = AsyncMock(side_effect=AssertionError("Forks must be disabled"))
    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as http:
        api = _dependencies(engine, http)
        api.configuration.scheduler.enabled = False
        assert (
            await list_conversation_fork_anchors(
                deps=api, team_id=TEAM, user_id=OWNER, source_session_id=SOURCE
            )
            == []
        )
        with pytest.raises(HTTPException) as unavailable:
            await _reserve(
                api,
                CreateConversationForkRequest(
                    exchange_id="selected", creation_key=uuid4()
                ),
            )
        assert unavailable.value.status_code == 503
        runtime.assert_not_awaited()
    await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("copy_committed", [False, True])
async def test_erased_source_allows_only_a_prior_committed_receipt(
    engines: tuple[AsyncEngine, AsyncEngine],
    copy_committed: bool,
) -> None:
    first, second = engines
    reconcile_requests: list[bool] = []

    async def runtime(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/conversation-fork-anchors"):
            return httpx.Response(200, json=["selected"])
        reconcile_requests.append(json.loads(req.content)["reconcile_only"])
        if copy_committed:
            return httpx.Response(200, json={"final_rank": 3, "attachment_ids": []})
        return httpx.Response(409, json={"detail": "fork_receipt_missing"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as client:
        api, worker = _dependencies(first, client), _dependencies(second, client)
        target = await _reserve(
            api,
            CreateConversationForkRequest(exchange_id="selected", creation_key=uuid4()),
        )
        await api.get_session_metadata_store().fence_trace_erasure(SOURCE)
        work = ForkWork(target.session_id, 0)
        error = await prepare_fork(worker, work)
        if error is not None:
            await finish_fork(worker, work, error=error)
        stored = await api.get_session_metadata_store().get(target.session_id)
        assert stored is not None and stored.fork is not None
        if copy_committed:
            assert reconcile_requests == [True]
            assert stored.fork_status == "ready"
        else:
            assert reconcile_requests == [True]
            assert stored.fork_status == "failed"
            assert stored.fork.error == "source_erased"


@pytest.mark.asyncio
async def test_erasing_a_preparing_fork_fences_the_runtime_before_metadata_removal(
    engines: tuple[AsyncEngine, AsyncEngine],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    api_engine, worker_engine = engines
    copy_started, deletion_fenced = asyncio.Event(), asyncio.Event()
    seen_deletes: list[str] = []

    async def runtime(req: httpx.Request) -> httpx.Response:
        path = req.url.path
        if path.endswith("/conversation-fork-anchors"):
            return httpx.Response(200, json=["selected"])
        if req.method == "POST":
            copy_started.set()
            await deletion_fenced.wait()
            return httpx.Response(409, json={"detail": "target_erased"})
        seen_deletes.append(path)
        assert req.headers["authorization"] == "Bearer test-workload"
        if "/checkpoints/" in path:
            assert req.headers[SESSION_ERASURE_HEADER] == "true"
            deletion_fenced.set()
        return httpx.Response(200, json={"deleted": 0, "purged": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as client:
        api, worker = (
            _dependencies(api_engine, client),
            _dependencies(worker_engine, client),
        )
        monkeypatch.setattr(api, "get_kpi_stores_for_erasure", tuple, raising=False)
        monkeypatch.setattr(
            api,
            "get_session_attachment_store",
            lambda: SimpleNamespace(
                list_for_session=AsyncMock(return_value=[]),
                delete_for_session=AsyncMock(),
            ),
            raising=False,
        )
        monkeypatch.setattr(
            api,
            "get_team_wiki_store",
            lambda: SimpleNamespace(
                reject_proposals_for_session=AsyncMock(return_value=0),
            ),
            raising=False,
        )
        target = await _reserve(
            api,
            CreateConversationForkRequest(exchange_id="selected", creation_key=uuid4()),
        )

        async def delete_metadata(*, session_id, team_id, user_id):
            assert (session_id, team_id, user_id) == (target.session_id, TEAM, OWNER)
            async with api_engine.begin() as conn:
                await conn.execute(
                    delete(SessionMetadataRow).where(
                        SessionMetadataRow.session_id == session_id
                    )
                )
            return True

        monkeypatch.setattr(api.get_session_metadata_store(), "delete", delete_metadata)
        pending = asyncio.create_task(
            prepare_fork(worker, ForkWork(target.session_id, 0))
        )
        try:
            await asyncio.wait_for(copy_started.wait(), 3)
            receipt = await ConversationErasureService(api).erase_session(
                team_id=TEAM,
                session_id=target.session_id,
                user_id=OWNER,
                authorization="Bearer owner",
            )
            assert receipt.ok
            assert seen_deletes[0].endswith(f"/checkpoints/{target.session_id}")
        finally:
            deletion_fenced.set()
            assert await pending == "target_erased"
        await finish_fork(
            worker,
            ForkWork(target.session_id, 0),
            receipt=ForkReceipt(final_rank=9, attachment_ids=[]),
        )
        assert await worker.get_session_metadata_store().get(target.session_id) is None


@pytest.mark.integration
@pytest.mark.asyncio
async def test_temporal_retries_a_lost_runtime_receipt_on_another_worker(
    engines: tuple[AsyncEngine, AsyncEngine],
) -> None:
    address = os.environ.get("FRED_TEST_TEMPORAL_ADDRESS")
    if not address:
        pytest.skip("Set FRED_TEST_TEMPORAL_ADDRESS to a disposable Temporal server")
    first, second = engines
    first_attempt = asyncio.Event()
    attempts: list[str] = []

    def runtime(worker: str) -> httpx.MockTransport:
        async def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/conversation-fork-anchors"):
                return httpx.Response(200, json=["selected"])
            attempts.append(worker)
            if worker == "first":
                assert json.loads(request.content)["reconcile_only"] is False
                await SessionMetadataStore(first).fence_trace_erasure(SOURCE)
                first_attempt.set()
                raise httpx.ReadTimeout("response lost after copy")
            assert json.loads(request.content)["reconcile_only"] is True
            return httpx.Response(200, json={"final_rank": 9, "attachment_ids": []})

        return httpx.MockTransport(respond)

    temporal = await Client.connect(address, data_converter=pydantic_data_converter)
    queue = f"test-forks-{uuid4()}"
    async with (
        httpx.AsyncClient(transport=runtime("first")) as first_http,
        httpx.AsyncClient(transport=runtime("second")) as second_http,
    ):
        api = _dependencies(first, first_http)
        target = await _reserve(
            api,
            CreateConversationForkRequest(exchange_id="selected", creation_key=uuid4()),
        )
        first_activities = ForkActivities(api)
        second_activities = ForkActivities(_dependencies(second, second_http))
        async with Worker(
            temporal,
            task_queue=queue,
            workflows=[ConversationForkWorkflow],
            activities=[first_activities.prepare, first_activities.fail],
            graceful_shutdown_timeout=timedelta(seconds=5),
        ):
            await dispatch_forks(temporal, make_session_factory(first), queue)
            await asyncio.wait_for(first_attempt.wait(), 10)
        async with Worker(
            temporal,
            task_queue=queue,
            workflows=[ConversationForkWorkflow],
            activities=[second_activities.prepare, second_activities.fail],
        ):
            handle = temporal.get_workflow_handle(f"{queue}/{target.session_id}/0")
            await asyncio.wait_for(handle.result(), 15)
        stored = await api.get_session_metadata_store().get(target.session_id)
        assert stored is not None and stored.fork is not None
        assert stored.fork_status == "ready" and stored.fork.final_rank == 9
        assert attempts == ["first", "second"]


@pytest.mark.integration
@pytest.mark.asyncio
async def test_temporal_exhaustion_and_manual_retry_keep_the_same_target(
    engines: tuple[AsyncEngine, AsyncEngine],
) -> None:
    address = os.environ.get("FRED_TEST_TEMPORAL_ADDRESS")
    if not address:
        pytest.skip("Set FRED_TEST_TEMPORAL_ADDRESS to a disposable Temporal server")
    allow_copy = False
    copies = 0

    async def runtime(req: httpx.Request) -> httpx.Response:
        nonlocal copies
        if req.url.path.endswith("/conversation-fork-anchors"):
            return httpx.Response(200, json=["selected"])
        copies += 1
        if allow_copy:
            return httpx.Response(200, json={"final_rank": 9, "attachment_ids": []})
        return httpx.Response(503)

    temporal = await Client.connect(address, data_converter=pydantic_data_converter)
    queue = f"test-forks-{uuid4()}"
    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as http:
        engine, _ = engines
        api = _dependencies(engine, http)
        target = await _reserve(
            api,
            CreateConversationForkRequest(exchange_id="selected", creation_key=uuid4()),
        )
        activities = ForkActivities(api)
        async with Worker(
            temporal,
            task_queue=queue,
            workflows=[ConversationForkWorkflow],
            activities=[activities.prepare, activities.fail],
        ):
            await dispatch_forks(temporal, make_session_factory(engine), queue)
            handle = temporal.get_workflow_handle(f"{queue}/{target.session_id}/0")
            await asyncio.wait_for(handle.result(), 15)
            failed = await api.get_session_metadata_store().get(target.session_id)
            assert failed is not None and failed.fork is not None
            assert (
                failed.fork_status == "failed" and failed.fork.retryable and copies == 3
            )
            allow_copy = True
            retry = await retry_conversation_fork(
                deps=api, team_id=TEAM, user_id=OWNER, session_id=target.session_id
            )
            assert retry.fork is not None and retry.fork.generation == 1
            await dispatch_forks(temporal, make_session_factory(engine), queue)
            handle = temporal.get_workflow_handle(f"{queue}/{target.session_id}/1")
            await asyncio.wait_for(handle.result(), 10)
            ready = await api.get_session_metadata_store().get(target.session_id)
            assert ready is not None and ready.fork_status == "ready" and copies == 4


@pytest.mark.asyncio
async def test_local_background_task_claims_once_and_retries_the_same_branch(
    engines: tuple[AsyncEngine, AsyncEngine],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    monkeypatch.setenv("HOME", str(tmp_path))
    copies = []

    async def runtime(req: httpx.Request) -> httpx.Response:
        assert req.url.host == "127.0.0.1"
        assert req.headers["authorization"].startswith("Bearer ")
        assert req.headers["authorization"] != "Bearer test-workload"
        if req.url.path.endswith("anchors"):
            return httpx.Response(200, json=["selected"])
        copies.append(json.loads(req.content)["target_session_id"])
        if len(copies) == 1:
            return httpx.Response(503)
        return httpx.Response(200, json={"final_rank": 4, "attachment_ids": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as client:
        api, other = (_dependencies(engine, client) for engine in engines)
        for deps in (api, other):
            deps.fork_workload = ForkWorkload(loopback_only=True)
            deps.configuration.scheduler.backend = SchedulerBackend.MEMORY
            deps.configuration.security.m2m.enabled = False
            # A catalog entry without local opt-in must not receive the credential.
            assert (
                await list_conversation_fork_anchors(
                    deps=deps, team_id=TEAM, user_id=OWNER, source_session_id=SOURCE
                )
                == []
            )
            deps.configuration.platform.runtime_catalog_sources = [
                RUNTIME.model_copy(
                    update={
                        "preparation_client_id": "local-dev",
                        "base_url": "http://127.0.0.1:8310",
                    }
                )
            ]
        key = CreateConversationForkRequest(
            exchange_id="selected", creation_key=uuid4()
        )
        target = await _reserve(api, key)
        tasks, duplicate = BackgroundTasks(), BackgroundTasks()
        schedule_fork(tasks, api, target)
        schedule_fork(duplicate, other, await _reserve(other, key))
        assert not copies
        await asyncio.gather(tasks(), duplicate())
        assert copies == [target.session_id]
        failed = await other.get_session_metadata_store().get(target.session_id)
        assert (
            failed
            and failed.fork
            and failed.fork.retryable
            and failed.fork_status == "failed"
        )

        async def retry(deps):
            record = await retry_conversation_fork(
                deps=deps, team_id=TEAM, user_id=OWNER, session_id=target.session_id
            )
            tasks = BackgroundTasks()
            schedule_fork(tasks, deps, record)
            return tasks

        tasks, concurrent = await asyncio.gather(retry(api), retry(other))
        await duplicate()  # a late delivery of generation zero
        assert copies == [target.session_id]
        await asyncio.gather(tasks(), concurrent())
        ready = await api.get_session_metadata_store().get(target.session_id)
        assert ready and ready.fork and ready.fork_status == "ready"
        assert ready.fork.final_rank == 4 and ready.fork.generation == 1
        assert copies == [target.session_id, target.session_id]
        with pytest.raises(HTTPException) as foreign:
            await list_conversation_fork_anchors(
                deps=api, team_id=TEAM, user_id="other", source_session_id=SOURCE
            )
        assert foreign.value.status_code == 404
