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
from fastapi import HTTPException
from fred_core.common import TeamId
from fred_core.history.managed_session_erasure import SESSION_ERASURE_HEADER
from fred_core.sql import make_session_factory
from sqlalchemy import Table, delete, update
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.schema import CreateSchema, DropSchema

from control_plane_backend.agent_instances.store import AgentInstanceStore
from control_plane_backend.config.models import RuntimeCatalogSourceConfig
from control_plane_backend.models.agent_instance_models import AgentInstanceRow
from control_plane_backend.models.base import utcnow
from control_plane_backend.models.session_metadata_models import (
    SessionContextPromptRow,
    SessionMetadataRow,
)
from control_plane_backend.product.dependencies import ProductServiceDependencies
from control_plane_backend.product import service as product_service
from control_plane_backend.product.schemas import CreateConversationForkRequest
from control_plane_backend.product.service import (
    ExecutionPreparationError,
    get_runtime_binding_for_team,
    list_sessions,
)
from control_plane_backend.product.session_details import get_session
from control_plane_backend.sessions.fork_preparation import (
    ForkReceipt,
    _claim_fork,
    _finish_fork,
    list_conversation_fork_anchors,
    prepare_next_fork,
    reserve_conversation_fork,
    retry_conversation_fork,
)
from control_plane_backend.sessions.erasure_service import ConversationErasureService
from control_plane_backend.sessions.store import (
    SessionMetadataRecord,
    SessionMetadataStore,
)

TEAM = TeamId("team")
OWNER = "person"
SOURCE = "original-conversation"
RUNTIME = RuntimeCatalogSourceConfig(
    runtime_id="runtime", base_url="http://runtime/pod/v1", ingress_prefix="/fred/v1"
)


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
            get_session_metadata_store=lambda: store,
            get_agent_instance_store=lambda: agents,
            get_sql_session_factory=lambda: make_session_factory(engine),
            get_runtime_http_client=lambda: client,
            get_service_bearer=_bearer,
            configuration=SimpleNamespace(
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
        copy_started.set()
        await release_copy.wait()
        return httpx.Response(
            200,
            json={
                "final_rank": 9,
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
        processing = asyncio.create_task(prepare_next_fork(worker, _bearer))
        try:
            await asyncio.wait_for(copy_started.wait(), 3)
            assert not await prepare_next_fork(api, _bearer)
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
            assert await processing

        assert copied == [target.session_id]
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
        assert details.fork_composer_settings == {"reasoning": False}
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


@pytest.mark.asyncio
async def test_expired_fork_lease_and_retry_cannot_publish_stale_results(
    engines: tuple[AsyncEngine, AsyncEngine],
) -> None:
    first, second = engines
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(200, json=["selected"])
        )
    ) as client:
        api = _dependencies(first, client)
        worker = _dependencies(second, client)
        target = await _reserve(
            api,
            CreateConversationForkRequest(exchange_id="selected", creation_key=uuid4()),
        )
        stale = await _claim_fork(api)
        assert stale is not None
        async with first.begin() as conn:
            await conn.execute(
                update(SessionMetadataRow)
                .where(
                    SessionMetadataRow.session_id == target.session_id,
                )
                .values(fork_due_at=utcnow() - timedelta(seconds=1))
            )
        current = await _claim_fork(worker)
        assert current is not None
        assert current.fork.claim_id != stale.fork.claim_id
        await _finish_fork(api, stale, receipt=ForkReceipt(final_rank=123))
        stored = await api.get_session_metadata_store().get(target.session_id)
        assert stored is not None and stored.fork_status == "preparing"
        await _finish_fork(
            worker, current, error="fork_runtime_unavailable", retryable=True
        )
        async with first.begin() as conn:
            await conn.execute(
                update(SessionMetadataRow)
                .where(
                    SessionMetadataRow.session_id == target.session_id,
                )
                .values(fork_due_at=utcnow() - timedelta(seconds=1))
            )
        last = await _claim_fork(api)
        assert last is not None
        await _finish_fork(api, last, error="fork_runtime_unavailable", retryable=True)
        failed = await worker.get_session_metadata_store().get(target.session_id)
        assert failed is not None and failed.fork_status == "failed"
        assert failed.fork is not None and failed.fork.retryable
        retry = await retry_conversation_fork(
            deps=worker, team_id=TEAM, user_id=OWNER, session_id=target.session_id
        )
        assert retry.fork is not None and retry.fork.attempts == 0
        assert retry.fork_status == "preparing"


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
        return httpx.Response(200, json={"final_rank": 3})

    async with httpx.AsyncClient(transport=httpx.MockTransport(runtime)) as client:
        api, worker = _dependencies(first, client), _dependencies(second, client)
        target = await _reserve(
            api,
            CreateConversationForkRequest(exchange_id="selected", creation_key=uuid4()),
        )
        if copy_committed:
            assert await _claim_fork(api) is not None
            async with first.begin() as conn:
                await conn.execute(
                    update(SessionMetadataRow)
                    .where(SessionMetadataRow.session_id == target.session_id)
                    .values(fork_due_at=utcnow() - timedelta(seconds=1))
                )
        await api.get_session_metadata_store().fence_trace_erasure(SOURCE)
        assert await prepare_next_fork(worker, _bearer)
        stored = await api.get_session_metadata_store().get(target.session_id)
        assert stored is not None and stored.fork is not None
        if copy_committed:
            assert reconcile_requests == [True]
            assert stored.fork_status == "ready"
        else:
            assert reconcile_requests == []
            assert stored.fork_status == "failed"
            assert stored.fork.error == "source_erased"


@pytest.mark.asyncio
async def test_erasing_a_claimed_fork_fences_the_runtime_before_metadata_removal(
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
        monkeypatch.setattr(api, "get_kpi_store", lambda: None, raising=False)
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
        pending = asyncio.create_task(prepare_next_fork(worker, _bearer))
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
            assert await pending
        assert await worker.get_session_metadata_store().get(target.session_id) is None
