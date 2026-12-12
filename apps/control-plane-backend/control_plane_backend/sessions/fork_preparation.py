# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Reserve managed branches and apply the Runtime copy result."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import TYPE_CHECKING
from uuid import NAMESPACE_URL, uuid5

import httpx
from fastapi import BackgroundTasks, HTTPException
from fred_core.common import TeamId
from fred_core.scheduler import SchedulerBackend
from fred_core.security.local_forks import local_fork_bearer, loopback_service
from fred_core.security.structure import LOCAL_DEV_CLIENT_ID
from fred_sdk.contracts.execution import MANAGED_FORK_SESSION_PREFIX
from pydantic import BaseModel, Field, JsonValue, TypeAdapter, ValidationError
from sqlalchemy import select, text, update
from temporalio import activity
from temporalio.exceptions import ApplicationError

from control_plane_backend.models.base import utcnow
from control_plane_backend.models.session_metadata_models import SessionMetadataRow
from control_plane_backend.sessions.attachment_store import copy_fork_attachments
from control_plane_backend.sessions.fork_state import (
    FORK_PREPARATION_WINDOW,
    SessionForkState,
)
from control_plane_backend.sessions.fork_workflow import (
    FAIL_FORK_ACTIVITY,
    PREPARE_FORK_ACTIVITY,
    ForkFailure,
    ForkWork,
)
from control_plane_backend.sessions.store import (
    SessionMetadataAgentMissingError,
    SessionMetadataAlreadyExistsError,
    SessionMetadataRecord,
    _row_to_record,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from control_plane_backend.agent_instances.store import AgentInstanceRecord
    from control_plane_backend.config.models import RuntimeCatalogSourceConfig
    from control_plane_backend.product.dependencies import ProductServiceDependencies
    from control_plane_backend.product.schemas import CreateConversationForkRequest
    from control_plane_backend.sessions.attachment_store import SessionAttachmentRecord

_RUNTIME_TIMEOUT = 20.0
_ANCHORS = TypeAdapter(list[str])
_COMPOSER_KEYS = frozenset(
    {
        "ask_user",
        "chat_profile_id",
        "reasoning",
        "search_policy",
        "search_rag_scope",
        "selected_document_libraries_ids",
        "selected_document_uids",
    }
)
_TERMINAL_ERRORS = {
    "reply_unavailable",
    "source_erased",
    "target_erased",
    "fork_agent_unavailable",
    "history_copy_limit",
    "checkpoint_copy_limit",
    "checkpoint_chain_missing_or_too_large",
    "editing_version_limit",
    "editing_version_unavailable",
    "office_copy_limit",
}


class ForkReceipt(BaseModel):
    final_rank: int = Field(ge=0, lt=2**31)
    composer_settings: dict[str, JsonValue] | None = None
    attachment_ids: list[str] = Field(max_length=10_000)


def _fork_enabled(deps: ProductServiceDependencies) -> bool:
    config = deps.configuration
    if deps.local_forks:
        return deps.get_sql_session_factory is not None
    return (
        config.scheduler.enabled
        and config.scheduler.backend == SchedulerBackend.TEMPORAL
        and config.security.m2m.enabled
        and deps.get_sql_session_factory is not None
        and deps.get_service_bearer is not None
    )


async def fork_bearer(deps: ProductServiceDependencies, url: str) -> str:
    if deps.local_forks:
        return await local_fork_bearer(url)
    if deps.get_service_bearer is None:
        raise RuntimeError("Missing workload credential")
    return await deps.get_service_bearer()


def schedule_local_fork(
    tasks: BackgroundTasks,
    deps: ProductServiceDependencies,
    record: SessionMetadataRecord,
) -> None:
    if deps.local_forks and record.fork and record.fork.status == "preparing":
        tasks.add_task(
            _prepare_local_fork,
            deps,
            ForkWork(record.session_id, record.fork.generation),
        )


async def _prepare_local_fork(deps: ProductServiceDependencies, work: ForkWork) -> None:
    # As with ingestion, FastAPI runs the copy after the HTTP response. Claim
    # once in SQL so a replay of the same creation key cannot race the copy.
    assert deps.get_sql_session_factory is not None
    async with deps.get_sql_session_factory().begin() as session:
        claimed = await session.scalar(
            update(SessionMetadataRow)
            .where(
                SessionMetadataRow.session_id == work.session_id,
                SessionMetadataRow.fork_due_at.is_not(None),
                SessionMetadataRow.conversation_fork["generation"].as_integer()
                == work.generation,
                SessionMetadataRow.deleted_at.is_(None),
                SessionMetadataRow.trace_erasing.is_(False),
                SessionMetadataRow.trace_retained_after_delete.is_(False),
            )
            .values(fork_due_at=None)
            .returning(SessionMetadataRow.session_id)
        )
    if claimed is None:
        return
    try:
        error = await prepare_fork(deps, work)
    except Exception:
        logging.getLogger(__name__).exception(
            "Local conversation fork preparation failed"
        )
        await finish_fork(deps, work, error="fork_runtime_unavailable", retryable=True)
    else:
        if error is not None:
            await finish_fork(deps, work, error=error)


async def reserve_conversation_fork(
    *,
    deps: ProductServiceDependencies,
    user_id: str,
    team_id: TeamId,
    source_session_id: str,
    request: CreateConversationForkRequest,
) -> SessionMetadataRecord:
    """Reserve one server-owned target identity for the same owner and request."""
    if not _fork_enabled(deps):
        raise HTTPException(503, "fork_service_unavailable")
    store = deps.get_session_metadata_store()
    key = json.dumps(
        [
            str(team_id),
            user_id,
            source_session_id,
            request.exchange_id,
            str(request.creation_key),
        ]
    )
    target = f"{MANAGED_FORK_SESSION_PREFIX}{uuid5(NAMESPACE_URL, key)}"
    previous = await store.get(target)
    if previous is not None:
        return _check_existing_reservation(
            previous, team_id, user_id, source_session_id, request.exchange_id
        )

    source, instance, runtime = await _fork_source(
        deps, team_id, user_id, source_session_id
    )
    if not await _runtime_anchors(
        deps, instance, runtime, user_id, source_session_id, request.exchange_id
    ):
        raise HTTPException(409, "reply_unavailable")

    try:
        return await store.create(
            SessionMetadataRecord(
                session_id=target,
                team_id=team_id,
                agent_instance_id=source.agent_instance_id,
                user_id=user_id,
                title=source.title,
                source_runtime_id=instance.source_runtime_id,
                agent_display_name=instance.display_name,
                fork=SessionForkState(
                    source_session_id=source_session_id,
                    exchange_id=request.exchange_id,
                    deadline_at=utcnow() + FORK_PREPARATION_WINDOW,
                ),
            ),
            capture_agent_snapshot=True,
        )
    except SessionMetadataAgentMissingError as exc:
        raise HTTPException(409, "fork_agent_unavailable") from exc
    except SessionMetadataAlreadyExistsError as exc:
        previous = await store.get(target)
        if previous is None:
            raise HTTPException(409, "fork_target_unavailable") from exc
        return _check_existing_reservation(
            previous, team_id, user_id, source_session_id, request.exchange_id
        )


async def list_conversation_fork_anchors(
    *,
    deps: ProductServiceDependencies,
    team_id: TeamId,
    user_id: str,
    source_session_id: str,
) -> list[str]:
    if not _fork_enabled(deps):
        return []
    _, instance, runtime = await _fork_source(deps, team_id, user_id, source_session_id)
    return await _runtime_anchors(deps, instance, runtime, user_id, source_session_id)


async def _fork_source(
    deps: ProductServiceDependencies,
    team_id: TeamId,
    user_id: str,
    source_session_id: str,
) -> tuple[SessionMetadataRecord, AgentInstanceRecord, RuntimeCatalogSourceConfig]:
    source = await deps.get_session_metadata_store().get(source_session_id)
    if (
        source is None
        or source.user_id != user_id
        or source.team_id != team_id
        or source.deleted_at is not None
        or source.trace_erasing
        or source.trace_retained_after_delete
    ):
        raise HTTPException(404, "fork_source_unavailable")
    if (
        source.fork_status in {"preparing", "failed"}
        or source.agent_instance_id is None
    ):
        raise HTTPException(409, "fork_source_unavailable")
    instance = await deps.get_agent_instance_store().get_for_team(
        source.agent_instance_id, team_id
    )
    if (
        instance is None
        or not instance.enabled
        or instance.suspension_reason is not None
        or (
            source.source_runtime_id is not None
            and source.source_runtime_id != instance.source_runtime_id
        )
    ):
        raise HTTPException(409, "fork_agent_unavailable")
    runtime = _configured_runtime(deps, instance.source_runtime_id)
    if runtime is None:
        raise HTTPException(409, "fork_agent_unavailable")
    return source, instance, runtime


def _configured_runtime(
    deps: ProductServiceDependencies,
    runtime_id: str,
) -> RuntimeCatalogSourceConfig | None:
    return next(
        (
            source
            for source in deps.configuration.platform.runtime_catalog_sources
            if source.enabled and source.runtime_id == runtime_id
        ),
        None,
    )


def _supports_local_forks(runtime: RuntimeCatalogSourceConfig) -> bool:
    return runtime.preparation_client_id == LOCAL_DEV_CLIENT_ID and loopback_service(
        str(runtime.base_url)
    )


async def _runtime_anchors(
    deps: ProductServiceDependencies,
    instance: AgentInstanceRecord,
    runtime: RuntimeCatalogSourceConfig,
    user_id: str,
    source_session_id: str,
    exchange_id: str | None = None,
) -> list[str]:
    if deps.local_forks and not _supports_local_forks(runtime):
        return []
    try:
        async with asyncio.timeout(4):
            response = await deps.get_runtime_http_client().post(
                f"{str(runtime.base_url).rstrip('/')}/agents/internal/conversation-fork-anchors",
                headers={
                    "Authorization": await fork_bearer(deps, str(runtime.base_url))
                },
                json={
                    "source_session_id": source_session_id,
                    "exchange_id": exchange_id,
                    "owner_user_id": user_id,
                    "team_id": str(instance.team_id),
                    "agent_instance_id": instance.agent_instance_id,
                    "template_id": instance.source_agent_id,
                },
                follow_redirects=False,
            )
            if response.status_code == 409:
                return []
            response.raise_for_status()
            return _ANCHORS.validate_json(response.content)
    except (httpx.HTTPError, TimeoutError, RuntimeError, ValidationError) as exc:
        raise HTTPException(503, "fork_anchors_unavailable") from exc


def _check_existing_reservation(
    record: SessionMetadataRecord,
    team_id: TeamId,
    user_id: str,
    source_id: str,
    exchange_id: str,
) -> SessionMetadataRecord:
    if (
        record.team_id != team_id
        or record.user_id != user_id
        or record.deleted_at is not None
        or record.trace_erasing
        or record.trace_retained_after_delete
        or record.fork is None
        or record.fork.source_session_id != source_id
        or record.fork.exchange_id != exchange_id
    ):
        raise HTTPException(409, "fork_target_unavailable")
    return record


async def _lock_sqlite_writer(session: AsyncSession) -> None:
    # SQLite ignores FOR UPDATE. Serialize the short read/modify/write
    # transactions before reading the generation, never across Runtime I/O.
    if session.get_bind().dialect.name == "sqlite":
        await session.execute(text("BEGIN IMMEDIATE"))


async def retry_conversation_fork(
    *, deps: ProductServiceDependencies, team_id: TeamId, user_id: str, session_id: str
) -> SessionMetadataRecord:
    provider = deps.get_sql_session_factory
    if provider is None or not _fork_enabled(deps):
        raise HTTPException(503, "fork_service_unavailable")
    async with provider()() as session, session.begin():
        await _lock_sqlite_writer(session)
        row = await session.scalar(
            select(SessionMetadataRow)
            .where(
                SessionMetadataRow.session_id == session_id,
                SessionMetadataRow.team_id == str(team_id),
                SessionMetadataRow.user_id == user_id,
                SessionMetadataRow.deleted_at.is_(None),
                SessionMetadataRow.trace_erasing.is_(False),
                SessionMetadataRow.trace_retained_after_delete.is_(False),
            )
            .with_for_update()
        )
        if row is None or row.conversation_fork is None:
            raise HTTPException(404, "fork_target_unavailable")
        state = SessionForkState.model_validate(row.conversation_fork)
        now = utcnow()
        state.expire(now)
        if state.status == "failed":
            if not state.retryable:
                raise HTTPException(409, "fork_not_retryable")
            row.conversation_fork = SessionForkState(
                source_session_id=state.source_session_id,
                exchange_id=state.exchange_id,
                generation=state.generation + 1,
                deadline_at=now + FORK_PREPARATION_WINDOW,
            ).model_dump(mode="json")
            row.fork_due_at = now
        return _row_to_record(row)


async def lock_pending_fork(
    session: AsyncSession, work: ForkWork
) -> tuple[SessionMetadataRow, SessionForkState] | None:
    row = await session.scalar(
        select(SessionMetadataRow)
        .where(
            SessionMetadataRow.session_id == work.session_id,
            SessionMetadataRow.deleted_at.is_(None),
            SessionMetadataRow.trace_erasing.is_(False),
            SessionMetadataRow.trace_retained_after_delete.is_(False),
        )
        .with_for_update()
    )
    if row is None or row.conversation_fork is None:
        return None
    state = SessionForkState.model_validate(row.conversation_fork)
    state.expire(utcnow())
    if state.status != "preparing" or state.generation != work.generation:
        return None
    return row, state


async def finish_fork(
    deps: ProductServiceDependencies,
    work: ForkWork,
    *,
    receipt: ForkReceipt | None = None,
    attachments: tuple[SessionAttachmentRecord, ...] = (),
    error: str | None = None,
    retryable: bool = False,
) -> None:
    provider = deps.get_sql_session_factory
    if provider is None:
        raise RuntimeError("Fork preparation has no session store")
    async with provider()() as session, session.begin():
        await _lock_sqlite_writer(session)
        pending = await lock_pending_fork(session, work)
        if pending is None:
            return
        row, state = pending
        if receipt is not None:
            selected = set(receipt.attachment_ids)
            await copy_fork_attachments(
                session,
                state.source_session_id,
                row.session_id,
                [item for item in attachments if item.attachment_id in selected],
            )
            state.status = "ready"
            state.final_rank = receipt.final_rank
            # The chat revalidates stored retrieval selections in the current team corpus.
            state.composer_settings = {
                name: value
                for name, value in (receipt.composer_settings or {}).items()
                if name in _COMPOSER_KEYS
            }
        else:
            state.status = "failed"
            state.error = error or "fork_preparation_failed"
            state.retryable = retryable
        row.fork_due_at = None
        row.conversation_fork = state.model_dump(mode="json")


async def prepare_fork(deps: ProductServiceDependencies, work: ForkWork) -> str | None:
    target = await deps.get_session_metadata_store().get(work.session_id)
    if (
        target is None
        or target.deleted_at is not None
        or target.trace_erasing
        or target.trace_retained_after_delete
        or target.fork is None
        or target.fork.status != "preparing"
        or target.fork.generation != work.generation
    ):
        return None
    if (
        not target.user_id
        or not target.agent_instance_id
        or not target.source_runtime_id
    ):
        return "fork_agent_unavailable"
    instance = await deps.get_agent_instance_store().get_for_team(
        target.agent_instance_id, target.team_id
    )
    runtime = _configured_runtime(deps, target.source_runtime_id)
    if (
        instance is None
        or not instance.enabled
        or instance.suspension_reason is not None
        or runtime is None
        or (deps.local_forks and not _supports_local_forks(runtime))
        or instance.source_runtime_id != target.source_runtime_id
    ):
        return "fork_agent_unavailable"
    source = await deps.get_session_metadata_store().get(target.fork.source_session_id)
    source_live = (
        source is not None
        and source.user_id == target.user_id
        and source.team_id == target.team_id
        and source.agent_instance_id == target.agent_instance_id
        and source.deleted_at is None
        and not source.trace_erasing
        and not source.trace_retained_after_delete
        and source.fork_status not in {"preparing", "failed"}
    )
    attachments = (
        await deps.get_session_attachment_store().list_for_session(
            target.fork.source_session_id
        )
        if source_live
        else []
    )
    try:
        async with asyncio.timeout(_RUNTIME_TIMEOUT):
            response = await deps.get_runtime_http_client().post(
                f"{str(runtime.base_url).rstrip('/')}/agents/internal/conversation-forks",
                headers={
                    "Authorization": await fork_bearer(deps, str(runtime.base_url))
                },
                json={
                    "source_session_id": target.fork.source_session_id,
                    "target_session_id": target.session_id,
                    "exchange_id": target.fork.exchange_id,
                    "owner_user_id": target.user_id,
                    "team_id": str(target.team_id),
                    "agent_instance_id": target.agent_instance_id,
                    "template_id": instance.source_agent_id,
                    # Even a manual retry may have a committed Runtime receipt.
                    "reconcile_only": not source_live,
                    "attachment_ids": [item.attachment_id for item in attachments],
                    "attachment_created_at": {
                        item.attachment_id: item.created_at.isoformat()
                        for item in attachments
                        if item.created_at is not None
                    },
                },
                follow_redirects=False,
                timeout=_RUNTIME_TIMEOUT,
            )
            if response.status_code == 200:
                receipt = ForkReceipt.model_validate_json(response.content)
            elif response.status_code == 409:
                detail = response.json().get("detail")
                if not source_live and detail == "fork_receipt_missing":
                    return "source_erased"
                if isinstance(detail, str) and detail in _TERMINAL_ERRORS:
                    return detail
                return "fork_preparation_failed"
            else:
                raise ApplicationError("fork_runtime_unavailable")
    except (
        httpx.HTTPError,
        TimeoutError,
        RuntimeError,
        ValueError,
        AttributeError,
    ) as exc:
        raise ApplicationError("fork_runtime_unavailable") from exc
    await finish_fork(deps, work, receipt=receipt, attachments=tuple(attachments))
    return None


class ForkActivities:
    def __init__(self, deps: ProductServiceDependencies) -> None:
        self._deps = deps

    @activity.defn(name=PREPARE_FORK_ACTIVITY)
    async def prepare(self, work: ForkWork) -> str | None:
        return await prepare_fork(self._deps, work)

    @activity.defn(name=FAIL_FORK_ACTIVITY)
    async def fail(self, failure: ForkFailure) -> None:
        await finish_fork(
            self._deps, failure.work, error=failure.error, retryable=failure.retryable
        )
