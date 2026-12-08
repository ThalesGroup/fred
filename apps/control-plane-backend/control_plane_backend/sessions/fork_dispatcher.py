# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Deliver pending fork reservations to Temporal after their transaction commits."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from sqlalchemy import select
from temporalio.common import WorkflowIDReusePolicy
from temporalio.exceptions import WorkflowAlreadyStartedError

from control_plane_backend.models.base import utcnow
from control_plane_backend.models.session_metadata_models import SessionMetadataRow
from control_plane_backend.sessions.fork_preparation import lock_pending_fork
from control_plane_backend.sessions.fork_state import (
    FORK_PREPARATION_WINDOW,
    SessionForkState,
)
from control_plane_backend.sessions.fork_workflow import (
    ConversationForkWorkflow,
    ForkWork,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
    from temporalio.client import Client

logger = logging.getLogger(__name__)
_DISPATCH_BATCH = 8
_DISPATCH_RETRY = timedelta(seconds=15)


async def _due_forks(
    sessions: async_sessionmaker[AsyncSession],
) -> list[tuple[ForkWork, datetime]]:
    now = utcnow()
    deliveries = []
    async with sessions() as session, session.begin():
        rows = await session.scalars(
            select(SessionMetadataRow)
            .where(
                SessionMetadataRow.fork_due_at <= now,
                SessionMetadataRow.conversation_fork.is_not(None),
                SessionMetadataRow.deleted_at.is_(None),
                SessionMetadataRow.trace_erasing.is_(False),
                SessionMetadataRow.trace_retained_after_delete.is_(False),
            )
            .order_by(SessionMetadataRow.fork_due_at)
            .limit(_DISPATCH_BATCH)
            .with_for_update(skip_locked=True)
        )
        for row in rows:
            state = SessionForkState.model_validate(row.conversation_fork)
            state.expire(now)
            deadline = state.deadline_at or now + FORK_PREPARATION_WINDOW
            if state.status != "preparing":
                row.conversation_fork = state.model_dump(mode="json")
                row.fork_due_at = None
            else:
                if state.deadline_at is None:
                    state.deadline_at = deadline
                    row.conversation_fork = state.model_dump(mode="json")
                row.fork_due_at = min(now + _DISPATCH_RETRY, deadline)
                deliveries.append(
                    (ForkWork(row.session_id, state.generation), deadline)
                )
    return deliveries


async def _start_fork(
    client: Client,
    sessions: async_sessionmaker[AsyncSession],
    queue: str,
    work: ForkWork,
    deadline: datetime,
) -> None:
    remaining = deadline - utcnow()
    if remaining <= timedelta(0):
        return
    try:
        await client.start_workflow(
            ConversationForkWorkflow.run,
            work,
            id=f"{queue}/{work.session_id}/{work.generation}",
            task_queue=queue,
            id_reuse_policy=WorkflowIDReusePolicy.REJECT_DUPLICATE,
            execution_timeout=remaining,
            rpc_timeout=timedelta(seconds=5),
        )
    except WorkflowAlreadyStartedError:
        pass  # The previous start can have committed before its response was lost.
    except Exception as exc:
        logger.warning("Conversation fork dispatch failed: %s", type(exc).__name__)
        return
    async with sessions() as session, session.begin():
        pending = await lock_pending_fork(session, work)
        if pending is not None:
            # Revisit at expiry if Temporal never published a terminal result.
            pending[0].fork_due_at = deadline


async def dispatch_forks(
    client: Client, sessions: async_sessionmaker[AsyncSession], queue: str
) -> None:
    deliveries = await _due_forks(sessions)
    await asyncio.gather(
        *(
            _start_fork(client, sessions, queue, work, deadline)
            for work, deadline in deliveries
        )
    )


async def run_fork_dispatcher(
    client: Client, sessions: async_sessionmaker[AsyncSession], queue: str
) -> None:
    while True:
        try:
            await dispatch_forks(client, sessions, queue)
        except Exception:
            logger.exception("Conversation fork dispatch pass failed")
        await asyncio.sleep(1)
