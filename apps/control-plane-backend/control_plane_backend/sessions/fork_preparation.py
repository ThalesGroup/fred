# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Reserve and prepare managed branches using a durable session-row lease."""

from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING
from uuid import NAMESPACE_URL, uuid4, uuid5

import httpx
from fastapi import HTTPException
from fred_core.common import TeamId
from fred_sdk.contracts.execution import MANAGED_FORK_SESSION_PREFIX
from pydantic import BaseModel, Field, JsonValue, TypeAdapter, ValidationError
from sqlalchemy import select

from control_plane_backend.models.base import utcnow
from control_plane_backend.models.session_metadata_models import SessionMetadataRow
from control_plane_backend.sessions.fork_state import SessionForkState
from control_plane_backend.sessions.store import (
    SessionMetadataAgentMissingError,
    SessionMetadataAlreadyExistsError,
    SessionMetadataRecord,
    _row_to_record,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from control_plane_backend.agent_instances.store import AgentInstanceRecord
    from control_plane_backend.config.models import RuntimeCatalogSourceConfig
    from control_plane_backend.product.dependencies import ProductServiceDependencies
    from control_plane_backend.product.schemas import CreateConversationForkRequest

logger = logging.getLogger(__name__)

_MAX_ATTEMPTS = 3
_LEASE = timedelta(seconds=40)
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
}


class ForkReceipt(BaseModel):
    final_rank: int = Field(ge=0, lt=2**31)
    composer_settings: dict[str, JsonValue] | None = None


@dataclass(frozen=True)
class ClaimedFork:
    session_id: str
    team_id: TeamId
    user_id: str
    runtime_id: str
    agent_instance_id: str
    fork: SessionForkState


async def reserve_conversation_fork(
    *,
    deps: ProductServiceDependencies,
    user_id: str,
    team_id: TeamId,
    source_session_id: str,
    request: CreateConversationForkRequest,
) -> SessionMetadataRecord:
    """Reserve one server-owned target identity for the same owner and request."""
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
                    source_session_id=source_session_id, exchange_id=request.exchange_id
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
    if (
        deps.get_sql_session_factory is None
        or deps.get_service_bearer is None
        or not deps.configuration.security.m2m.enabled
    ):
        raise HTTPException(503, "fork_service_unavailable")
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


async def _runtime_anchors(
    deps: ProductServiceDependencies,
    instance: AgentInstanceRecord,
    runtime: RuntimeCatalogSourceConfig,
    user_id: str,
    source_session_id: str,
    exchange_id: str | None = None,
) -> list[str]:
    bearer = deps.get_service_bearer
    if bearer is None:
        raise HTTPException(503, "fork_service_unavailable")
    try:
        async with asyncio.timeout(4):
            response = await deps.get_runtime_http_client().post(
                f"{str(runtime.base_url).rstrip('/')}/agents/internal/conversation-fork-anchors",
                headers={"Authorization": await bearer()},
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


async def retry_conversation_fork(
    *, deps: ProductServiceDependencies, team_id: TeamId, user_id: str, session_id: str
) -> SessionMetadataRecord:
    provider = deps.get_sql_session_factory
    if provider is None:
        raise HTTPException(503, "fork_service_unavailable")
    async with provider()() as session, session.begin():
        row = await session.scalar(
            select(SessionMetadataRow)
            .where(
                SessionMetadataRow.session_id == session_id,
                SessionMetadataRow.team_id == str(team_id),
                SessionMetadataRow.user_id == user_id,
                SessionMetadataRow.deleted_at.is_(None),
                SessionMetadataRow.trace_erasing.is_(False),
            )
            .with_for_update()
        )
        if row is None or row.conversation_fork is None:
            raise HTTPException(404, "fork_target_unavailable")
        state = SessionForkState.model_validate(row.conversation_fork)
        if state.status == "failed":
            if not state.retryable:
                raise HTTPException(409, "fork_not_retryable")
            row.conversation_fork = SessionForkState(
                source_session_id=state.source_session_id, exchange_id=state.exchange_id
            ).model_dump(mode="json")
            row.fork_due_at = utcnow()
        return _row_to_record(row)


async def _claim_fork(deps: ProductServiceDependencies) -> ClaimedFork | None:
    provider = deps.get_sql_session_factory
    if provider is None:
        return None
    now = utcnow()
    async with provider()() as session, session.begin():
        row = await session.scalar(
            select(SessionMetadataRow)
            .where(
                SessionMetadataRow.fork_due_at <= now,
                SessionMetadataRow.deleted_at.is_(None),
                SessionMetadataRow.trace_erasing.is_(False),
                SessionMetadataRow.trace_retained_after_delete.is_(False),
            )
            .order_by(SessionMetadataRow.fork_due_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if row is None:
            return None
        state = SessionForkState.model_validate(row.conversation_fork)
        if state.attempts >= _MAX_ATTEMPTS or not (
            row.user_id and row.agent_instance_id and row.source_runtime_id
        ):
            row.conversation_fork = state.model_copy(
                update={
                    "status": "failed",
                    "error": "fork_preparation_expired",
                    "retryable": True,
                    "claim_id": None,
                }
            ).model_dump(mode="json")
            row.fork_due_at = None
            return None
        claim = state.model_copy(
            update={"claim_id": str(uuid4()), "attempts": state.attempts + 1}
        )
        row.conversation_fork = claim.model_dump(mode="json")
        row.fork_due_at = now + _LEASE
        return ClaimedFork(
            row.session_id,
            TeamId(row.team_id),
            row.user_id,
            row.source_runtime_id,
            row.agent_instance_id,
            claim,
        )


async def _finish_fork(
    deps: ProductServiceDependencies,
    claim: ClaimedFork,
    *,
    receipt: ForkReceipt | None = None,
    error: str | None = None,
    retryable: bool = False,
) -> None:
    provider = deps.get_sql_session_factory
    if provider is None:
        return
    async with provider()() as session, session.begin():
        row = await session.scalar(
            select(SessionMetadataRow)
            .where(
                SessionMetadataRow.session_id == claim.session_id,
                SessionMetadataRow.deleted_at.is_(None),
                SessionMetadataRow.trace_erasing.is_(False),
                SessionMetadataRow.trace_retained_after_delete.is_(False),
            )
            .with_for_update()
        )
        if row is None:
            return
        state = SessionForkState.model_validate(row.conversation_fork)
        if state.claim_id != claim.fork.claim_id:
            return
        if receipt is not None:
            settings = receipt.composer_settings or {}
            state.status = "ready"
            state.final_rank = receipt.final_rank
            # Explicit document IDs can belong to omitted conversation files.
            state.composer_settings = {
                name: value
                for name, value in settings.items()
                if name in _COMPOSER_KEYS
            }
            row.fork_due_at = None
        elif retryable and state.attempts < _MAX_ATTEMPTS:
            row.fork_due_at = utcnow() + timedelta(seconds=2**state.attempts)
        else:
            state.status = "failed"
            state.error = error or "fork_preparation_failed"
            state.retryable = retryable
            row.fork_due_at = None
        state.claim_id = None
        row.conversation_fork = state.model_dump(mode="json")


async def prepare_next_fork(
    deps: ProductServiceDependencies, service_bearer: Callable[[], Awaitable[str]]
) -> bool:
    claim = await _claim_fork(deps)
    if claim is None:
        return False
    instance = await deps.get_agent_instance_store().get_for_team(
        claim.agent_instance_id, claim.team_id
    )
    runtime = _configured_runtime(deps, claim.runtime_id)
    if (
        instance is None
        or not instance.enabled
        or instance.suspension_reason is not None
        or (runtime is None or instance.source_runtime_id != claim.runtime_id)
    ):
        await _finish_fork(deps, claim, error="fork_agent_unavailable")
        return True
    source = await deps.get_session_metadata_store().get(claim.fork.source_session_id)
    source_live = (
        source is not None
        and source.user_id == claim.user_id
        and source.team_id == claim.team_id
        and source.agent_instance_id == claim.agent_instance_id
        and source.deleted_at is None
        and not source.trace_erasing
        and not source.trace_retained_after_delete
        and source.fork_status not in {"preparing", "failed"}
    )
    # A previous attempt can have committed before its response was lost.
    if not source_live and claim.fork.attempts == 1:
        await _finish_fork(deps, claim, error="source_erased")
        return True
    try:
        async with asyncio.timeout(_RUNTIME_TIMEOUT):
            response = await deps.get_runtime_http_client().post(
                f"{str(runtime.base_url).rstrip('/')}/agents/internal/conversation-forks",
                headers={"Authorization": await service_bearer()},
                json={
                    "source_session_id": claim.fork.source_session_id,
                    "target_session_id": claim.session_id,
                    "exchange_id": claim.fork.exchange_id,
                    "owner_user_id": claim.user_id,
                    "team_id": str(claim.team_id),
                    "agent_instance_id": claim.agent_instance_id,
                    "template_id": instance.source_agent_id,
                    "reconcile_only": not source_live,
                },
                follow_redirects=False,
                timeout=_RUNTIME_TIMEOUT,
            )
    except (httpx.HTTPError, TimeoutError, RuntimeError):
        await _finish_fork(
            deps, claim, error="fork_runtime_unavailable", retryable=True
        )
        return True
    if response.status_code == 200:
        try:
            receipt = ForkReceipt.model_validate_json(response.content)
        except ValidationError:
            await _finish_fork(
                deps, claim, error="fork_runtime_unavailable", retryable=True
            )
        else:
            await _finish_fork(deps, claim, receipt=receipt)
    elif response.status_code == 409:
        try:
            detail = response.json().get("detail")
        except (ValueError, AttributeError):
            detail = None
        error = (
            detail
            if isinstance(detail, str) and detail in _TERMINAL_ERRORS
            else "fork_preparation_failed"
        )
        if not source_live and detail == "fork_receipt_missing":
            error = "source_erased"
        await _finish_fork(deps, claim, error=error)
    else:
        await _finish_fork(
            deps, claim, error="fork_runtime_unavailable", retryable=True
        )
    return True


async def run_fork_worker(
    deps: ProductServiceDependencies, service_bearer: Callable[[], Awaitable[str]]
) -> None:
    while True:
        try:
            if await prepare_next_fork(deps, service_bearer):
                continue
        except Exception:
            logger.exception("Conversation fork preparation pass failed")
        await asyncio.sleep(1)
