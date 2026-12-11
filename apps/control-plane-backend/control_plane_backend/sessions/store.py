# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import uuid4

from fred_core.common import TeamId
from fred_core.sql import make_session_factory, use_session
from sqlalchemy import case, delete, func, or_, select, tuple_, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from control_plane_backend.conversation_traces.capacity import (
    enqueue_retained_erasure,
    queue_artifact_cleanup,
)
from control_plane_backend.models.agent_instance_models import AgentInstanceRow
from control_plane_backend.models.conversation_trace_models import (
    ConversationTraceConsentRow,
    ConversationTraceIncidentRow,
    ConversationTraceTurnRow,
)
from control_plane_backend.models.session_metadata_models import (
    SessionContextPromptRow,
    SessionMetadataRow,
)
from control_plane_backend.scheduler.queue_store import PurgeQueueStore
from control_plane_backend.sessions.fork_state import ForkStatus, SessionForkState


def _utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


class SessionMetadataAlreadyExistsError(Exception):
    """Raised when one session metadata row already exists for the session id."""


class SessionMetadataAgentMissingError(Exception):
    """Raised when creating a managed conversation after its agent disappeared."""


@dataclass(frozen=True)
class ConversationSearchCandidate:
    session_id: str
    title: str | None
    agent_instance_id: str
    agent_display_name: str | None
    runtime_id: str | None
    created_at: datetime


class SessionMetadataRecord:
    """In-memory projection of one DB session_metadata row.

    ``context_prompt_ids`` is the ordered list of prompts attached to the session
    as chat context (PROMPT-05 / PROMPTS.md §5), sourced from the
    ``session_context_prompts`` association and ordered by ``position``.
    """

    def __init__(
        self,
        *,
        session_id: str,
        team_id: TeamId,
        agent_instance_id: str | None,
        user_id: str | None,
        title: str | None,
        source_runtime_id: str | None = None,
        agent_display_name: str | None = None,
        context_prompt_ids: list[str] | None = None,
        created_at: datetime | None = None,
        updated_at: datetime | None = None,
        trace_retained_after_delete: bool = False,
        trace_erasing: bool = False,
        deleted_at: datetime | None = None,
        fork: SessionForkState | None = None,
    ) -> None:
        self.session_id = session_id
        self.team_id = team_id
        self.agent_instance_id = agent_instance_id
        self.source_runtime_id = source_runtime_id
        self.agent_display_name = agent_display_name
        self.user_id = user_id
        self.title = title
        self.context_prompt_ids = context_prompt_ids or []
        self.created_at = created_at
        self.updated_at = updated_at
        self.trace_retained_after_delete = trace_retained_after_delete
        self.trace_erasing = trace_erasing
        self.deleted_at = deleted_at
        self.fork = fork

    @property
    def fork_status(self) -> ForkStatus | None:
        return self.fork.status if self.fork else None


def _row_to_record(
    row: SessionMetadataRow, context_prompt_ids: list[str] | None = None
) -> SessionMetadataRecord:
    fork = None
    if row.conversation_fork is not None:
        fork = SessionForkState.model_validate(row.conversation_fork)
        fork.expire(datetime.now(timezone.utc))
    return SessionMetadataRecord(
        session_id=row.session_id,
        team_id=TeamId(row.team_id),
        agent_instance_id=row.agent_instance_id,
        source_runtime_id=row.source_runtime_id,
        agent_display_name=row.agent_display_name,
        user_id=row.user_id,
        title=row.title,
        context_prompt_ids=context_prompt_ids or [],
        created_at=row.created_at,
        updated_at=row.updated_at,
        trace_retained_after_delete=row.trace_retained_after_delete,
        trace_erasing=row.trace_erasing,
        deleted_at=row.deleted_at,
        fork=fork,
    )


async def _load_context_prompt_ids(s: AsyncSession, session_id: str) -> list[str]:
    """Return the ordered prompt ids attached to one session as chat context."""

    rows = (
        await s.execute(
            select(SessionContextPromptRow.prompt_id)
            .where(SessionContextPromptRow.session_id == session_id)
            .order_by(SessionContextPromptRow.position.asc())
        )
    ).all()
    return [row[0] for row in rows]


async def _load_context_prompt_ids_bulk(
    s: AsyncSession, session_ids: list[str]
) -> dict[str, list[str]]:
    """Return {session_id: ordered prompt ids} for a batch of sessions."""

    if not session_ids:
        return {}
    rows = (
        await s.execute(
            select(
                SessionContextPromptRow.session_id,
                SessionContextPromptRow.prompt_id,
            )
            .where(SessionContextPromptRow.session_id.in_(session_ids))
            .order_by(SessionContextPromptRow.position.asc())
        )
    ).all()
    out: dict[str, list[str]] = {}
    for session_id, prompt_id in rows:
        out.setdefault(session_id, []).append(prompt_id)
    return out


class SessionMetadataStore:
    def __init__(self, engine: AsyncEngine) -> None:
        self._sessions = make_session_factory(engine)

    async def create(
        self,
        record: SessionMetadataRecord,
        session: AsyncSession | None = None,
        *,
        capture_agent_snapshot: bool = False,
    ) -> SessionMetadataRecord:
        """
        Persist one new control-plane session metadata record.

        Why this function exists:
        - control-plane owns the lightweight sidebar/session metadata surface
          independently from runtime message history
        - duplicate `session_id` creation should fail explicitly instead of
          leaking raw SQL errors to higher layers

        How to use it:
        - pass a fully prepared `SessionMetadataRecord`
        - catch `SessionMetadataAlreadyExistsError` when callers want to map a
          duplicate create to a domain conflict

        Example:
        - `created = await store.create(record)`
        """

        now = _utcnow()
        row = SessionMetadataRow(
            session_id=record.session_id,
            team_id=str(record.team_id),
            agent_instance_id=record.agent_instance_id,
            source_runtime_id=record.source_runtime_id,
            agent_display_name=record.agent_display_name,
            user_id=record.user_id,
            title=record.title,
            title_revision=str(uuid4()) if record.title is not None else None,
            created_at=record.created_at or now,
            updated_at=record.updated_at or now,
            conversation_fork=record.fork.model_dump(mode="json")
            if record.fork
            else None,
            fork_due_at=now if record.fork else None,
        )
        try:
            async with use_session(self._sessions, session) as s:
                if capture_agent_snapshot and record.agent_instance_id is not None:
                    # The same lock as deletion keeps capture and insertion ordered.
                    instance = await s.scalar(
                        select(AgentInstanceRow)
                        .where(
                            AgentInstanceRow.agent_instance_id
                            == record.agent_instance_id,
                            AgentInstanceRow.team_id == str(record.team_id),
                        )
                        .with_for_update()
                    )
                    if instance is None:
                        raise SessionMetadataAgentMissingError(record.agent_instance_id)
                    row.source_runtime_id = instance.source_runtime_id
                    row.agent_display_name = instance.display_name
                s.add(row)
                await s.flush()
        except IntegrityError as exc:
            raise SessionMetadataAlreadyExistsError(record.session_id) from exc
        return _row_to_record(row)

    async def get(
        self,
        session_id: str,
        session: AsyncSession | None = None,
    ) -> SessionMetadataRecord | None:
        # Intentionally does NOT filter deleted_at (unlike list_by_team): a
        # soft-deleted conversation stays directly fetchable by id during its
        # deferred-delete window for post-incident / evaluation read (CTRLP-12
        # A5). list_by_team hides it from the sidebar; the row is fully erased
        # only at window expiry.
        async with use_session(self._sessions, session) as s:
            row = await s.get(SessionMetadataRow, session_id)
            if row is None:
                return None
            context_prompt_ids = await _load_context_prompt_ids(s, session_id)
        return _row_to_record(row, context_prompt_ids)

    async def fence_trace_erasure(self, session_id: str) -> None:
        async with use_session(self._sessions) as session:
            await session.execute(
                update(SessionMetadataRow)
                .where(SessionMetadataRow.session_id == session_id)
                .values(
                    trace_erasing=True,
                    fork_due_at=None,
                    updated_at=SessionMetadataRow.updated_at,
                )
            )

    async def schedule_owner_trace_erasure(
        self,
        session_id: str,
        team_id: TeamId,
        user_id: str,
        *,
        expected_grant_id: str | None,
        deleted_at: datetime,
        due_at: datetime,
        queue: PurgeQueueStore,
    ) -> bool | None:
        """Hide and fence the reviewed chat in the same commit as the purge."""
        owner = SessionMetadataRow
        async with use_session(self._sessions) as session:
            row = await self._lock_trace_owner(session, session_id, team_id, user_id)
            if row is None or row.trace_retained_after_delete:
                return None
            if (
                await self._active_trace_grant_id(session, session_id)
                != expected_grant_id
            ):
                return None
            await session.execute(
                update(owner)
                .where(owner.session_id == session_id)
                .values(
                    deleted_at=row.deleted_at or deleted_at,
                    trace_erasing=True,
                    updated_at=owner.updated_at,
                )
            )
            return await queue.enqueue(
                session_id=session_id,
                team_id=str(team_id),
                user_id=user_id,
                due_at=due_at,
                session=session,
            )

    async def retain_for_support(
        self,
        session_id: str,
        team_id: TeamId,
        user_id: str,
        due_at: datetime | None,
        *,
        expected_grant_id: str | None,
    ) -> str | None:
        """Hide an owned chat while retaining the owner's confirmed grant."""
        if expected_grant_id is None:
            return None
        owner = SessionMetadataRow
        async with use_session(self._sessions) as session:
            row = await self._lock_trace_owner(session, session_id, team_id, user_id)
            if (
                row is None
                or row.trace_erasing
                or (row.deleted_at is not None and not row.trace_retained_after_delete)
            ):
                return None
            grant_id = await self._active_trace_grant_id(session, session_id)
            if grant_id != expected_grant_id:
                return None
            if not row.trace_retained_after_delete:
                await session.execute(
                    update(owner)
                    .where(owner.session_id == session_id)
                    .values(
                        deleted_at=_utcnow(),
                        trace_retained_after_delete=True,
                        updated_at=owner.updated_at,
                    )
                )
            if due_at is not None:
                await enqueue_retained_erasure(session, (session_id,), due_at)
            return grant_id

    @staticmethod
    async def _lock_trace_owner(
        session: AsyncSession, session_id: str, team_id: TeamId, user_id: str
    ) -> SessionMetadataRow | None:
        owner = SessionMetadataRow
        scope = (
            owner.session_id == session_id,
            owner.team_id == team_id,
            owner.user_id == user_id,
        )
        if session.get_bind().dialect.name == "sqlite":
            # SQLite otherwise does not acquire a write lock for FOR UPDATE.
            await session.execute(
                update(owner).where(*scope).values(updated_at=owner.updated_at)
            )
        return await session.scalar(select(owner).where(*scope).with_for_update())

    @staticmethod
    async def _active_trace_grant_id(
        session: AsyncSession, session_id: str
    ) -> str | None:
        grant = ConversationTraceConsentRow
        return await session.scalar(
            select(grant.grant_id).where(
                grant.session_id == session_id, grant.revoked_at.is_(None)
            )
        )

    async def owner_hidden_sessions(
        self,
        runtime_id: str | None,
        user_id: str,
        session_ids: list[str],
        *,
        session: AsyncSession | None = None,
        erasing_only: bool = False,
    ) -> list[str]:
        """Find retained conversations that ordinary owner history must hide."""
        owner = SessionMetadataRow
        hidden = select(owner.session_id).where(
            owner.user_id == user_id,
            owner.session_id.in_(session_ids),
        )
        if erasing_only:
            if runtime_id is None:
                return []
            legacy_runtime = (
                select(AgentInstanceRow.source_runtime_id)
                .where(
                    AgentInstanceRow.agent_instance_id == owner.agent_instance_id,
                    AgentInstanceRow.team_id == owner.team_id,
                )
                .scalar_subquery()
            )
            hidden = hidden.where(
                owner.deleted_at.is_not(None),
                owner.trace_erasing.is_(True),
                func.coalesce(owner.source_runtime_id, legacy_runtime) == runtime_id,
            )
        else:
            fork_status = owner.conversation_fork["status"].as_string()
            hidden = hidden.where(
                or_(
                    owner.trace_retained_after_delete.is_(True),
                    fork_status.in_(("preparing", "failed")),
                )
            )
        if runtime_id is not None and not erasing_only:
            hidden = hidden.where(
                or_(
                    owner.source_runtime_id == runtime_id,
                    owner.source_runtime_id.is_(None),
                )
            )
        async with use_session(self._sessions, session) as s:
            return list(await s.scalars(hidden))

    @staticmethod
    def _searchable_conversations(team_id: TeamId, user_id: str):
        row = SessionMetadataRow
        return (
            row.team_id == str(team_id),
            row.user_id == user_id,
            row.deleted_at.is_(None),
            row.trace_retained_after_delete.is_(False),
            row.trace_erasing.is_(False),
            row.agent_instance_id.is_not(None),
            or_(
                row.conversation_fork.is_(None),
                row.conversation_fork["status"].as_string() == "ready",
            ),
        )

    async def conversation_search_page(
        self,
        team_id: TeamId,
        user_id: str,
        *,
        limit: int,
        before: tuple[datetime, str] | None,
    ) -> list[ConversationSearchCandidate]:
        row = SessionMetadataRow
        agent = AgentInstanceRow
        query = (
            select(
                row.session_id,
                row.title,
                row.agent_instance_id,
                func.coalesce(agent.display_name, row.agent_display_name),
                func.coalesce(row.source_runtime_id, agent.source_runtime_id),
                row.created_at,
            )
            .outerjoin(
                agent,
                (agent.agent_instance_id == row.agent_instance_id)
                & (agent.team_id == row.team_id),
            )
            .where(*self._searchable_conversations(team_id, user_id))
            .order_by(row.created_at.desc(), row.session_id.desc())
            .limit(limit)
        )
        if before is not None:
            query = query.where(
                tuple_(row.created_at, row.session_id) < tuple_(*before)
            )
        async with use_session(self._sessions) as session:
            return [
                ConversationSearchCandidate(
                    session_id, title, agent_id, agent_name, runtime_id, created_at
                )
                for session_id, title, agent_id, agent_name, runtime_id, created_at in await session.execute(
                    query
                )
                if agent_id is not None
            ]

    async def searchable_conversation_ids(
        self, team_id: TeamId, user_id: str, session_ids: list[str]
    ) -> list[str]:
        row = SessionMetadataRow
        async with use_session(self._sessions) as session:
            return list(
                await session.scalars(
                    select(row.session_id).where(
                        *self._searchable_conversations(team_id, user_id),
                        row.session_id.in_(session_ids),
                    )
                )
            )

    async def list_by_team(
        self,
        team_id: TeamId,
        user_id: str | None = None,
        limit: int = 50,
        session: AsyncSession | None = None,
    ) -> list[SessionMetadataRecord]:
        async with use_session(self._sessions, session) as s:
            q = select(SessionMetadataRow).where(
                SessionMetadataRow.team_id == str(team_id),
                # Hide soft-deleted conversations awaiting their deferred erase
                # (CTRLP-12 A5). The row still exists until the window expires.
                SessionMetadataRow.deleted_at.is_(None),
            )
            if user_id is not None:
                q = q.where(SessionMetadataRow.user_id == user_id)
            rows = (
                (
                    await s.execute(
                        q.order_by(SessionMetadataRow.updated_at.desc()).limit(limit)
                    )
                )
                .scalars()
                .all()
            )
            context_by_session = await _load_context_prompt_ids_bulk(
                s, [row.session_id for row in rows]
            )
        return [
            _row_to_record(row, context_by_session.get(row.session_id, []))
            for row in rows
        ]

    async def update_last_activity(
        self,
        session_id: str,
        team_id: TeamId,
        updated_at: datetime,
        session: AsyncSession | None = None,
    ) -> SessionMetadataRecord | None:
        """
        Refresh the sidebar ordering timestamp for one team-scoped session.

        Why this exists:
        - Runtime owns message history, while control-plane owns lightweight
          session metadata used by the sidebar.

        How to use it:
        - call after a managed turn completes with the frontend-observed
          activity timestamp.

        Example:
        - `await store.update_last_activity(session_id, team_id, updated_at)`
        """
        async with use_session(self._sessions, session) as s:
            result: CursorResult = await s.execute(  # type: ignore[assignment]
                update(SessionMetadataRow)
                .where(
                    SessionMetadataRow.session_id == session_id,
                    SessionMetadataRow.team_id == str(team_id),
                )
                .values(updated_at=updated_at)
            )
            if result.rowcount == 0:
                return None
            row = (
                (
                    await s.execute(
                        select(SessionMetadataRow).where(
                            SessionMetadataRow.session_id == session_id,
                            SessionMetadataRow.team_id == str(team_id),
                        )
                    )
                )
                .scalars()
                .one()
            )
            context_prompt_ids = await _load_context_prompt_ids(s, session_id)
            return _row_to_record(row, context_prompt_ids)

    async def update_metadata(
        self,
        session_id: str,
        team_id: TeamId,
        user_id: str,
        *,
        title: str | None = None,
        updated_at: datetime | None = None,
        session: AsyncSession | None = None,
    ) -> SessionMetadataRecord | None:
        """
        Update one or more control-plane metadata fields for a team-scoped session.

        Why this function exists:
        - ``update_last_activity`` only handles the ``updated_at`` freshness field;
          title edits need a single-roundtrip path that sets whichever fields are
          provided without touching the others.
        - chat-context prompts are an ordered association, not a scalar column, so
          they are managed by ``replace_context_prompts`` rather than here.

        How to use it:
        - pass only the fields that should change; ``None`` means "leave as-is".
                - returns ``None`` when the session does not belong to ``team_id`` or
                    is not owned by ``user_id``.

        Example:
        - ``await store.update_metadata(session_id, team_id, "alice", title="My chat")``
        """
        values: dict[str, object] = {}
        if title is not None:
            values["title"] = title
            values["title_revision"] = case(
                (SessionMetadataRow.title == title, SessionMetadataRow.title_revision),
                else_=str(uuid4()),
            )
        if updated_at is not None:
            values["updated_at"] = updated_at
            now = _utcnow()
            values["last_activity_at"] = case(
                (
                    SessionMetadataRow.last_activity_at > now,
                    SessionMetadataRow.last_activity_at,
                ),
                else_=now,
            )
        if not values:
            return await self.get(session_id, session)
        async with use_session(self._sessions, session) as s:
            result: CursorResult = await s.execute(  # type: ignore[assignment]
                update(SessionMetadataRow)
                .where(
                    SessionMetadataRow.session_id == session_id,
                    SessionMetadataRow.team_id == str(team_id),
                    SessionMetadataRow.user_id == user_id,
                    SessionMetadataRow.trace_retained_after_delete.is_(False),
                )
                .values(**values)
            )
            if result.rowcount == 0:
                return None
            row = (
                (
                    await s.execute(
                        select(SessionMetadataRow).where(
                            SessionMetadataRow.session_id == session_id,
                            SessionMetadataRow.team_id == str(team_id),
                            SessionMetadataRow.user_id == user_id,
                        )
                    )
                )
                .scalars()
                .one()
            )
            context_prompt_ids = await _load_context_prompt_ids(s, session_id)
            return _row_to_record(row, context_prompt_ids)

    async def replace_context_prompts(
        self,
        session_id: str,
        team_id: TeamId,
        user_id: str,
        prompt_ids: list[str],
        session: AsyncSession | None = None,
    ) -> tuple[SessionMetadataRecord, list[str]] | None:
        """
        Replace the full ordered set of chat-context prompts for one session.

        Why this function exists:
        - PROMPTS.md §5 (PROMPT-05) makes chat context a ``0..N`` ordered association
          managed by full-set replacement, so a single call covers add / remove /
          reorder / clear and stays idempotent.

        How to use it:
        - pass the complete active set in selection order; an empty list clears it.
        - returns ``None`` when the session does not belong to ``team_id`` / is not
          owned by ``user_id``.
        - returns ``(record, newly_attached)`` where ``newly_attached`` are the ids
          present in ``prompt_ids`` but absent from the previous set — used by the
          caller to increment ``session_count`` on first attach only.

        Example:
        - ``record, added = await store.replace_context_prompts(sid, team, uid, ["p1", "p2"])``
        """
        # Deduplicate while preserving order; position is 0-based over the result.
        ordered_ids: list[str] = []
        for prompt_id in prompt_ids:
            if prompt_id not in ordered_ids:
                ordered_ids.append(prompt_id)

        async with use_session(self._sessions, session) as s:
            row = (
                await s.execute(
                    select(SessionMetadataRow)
                    .where(
                        SessionMetadataRow.session_id == session_id,
                        SessionMetadataRow.team_id == str(team_id),
                        SessionMetadataRow.user_id == user_id,
                        SessionMetadataRow.trace_retained_after_delete.is_(False),
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if row is None:
                return None

            previous_ids = set(await _load_context_prompt_ids(s, session_id))
            newly_attached = [pid for pid in ordered_ids if pid not in previous_ids]

            await s.execute(
                delete(SessionContextPromptRow).where(
                    SessionContextPromptRow.session_id == session_id
                )
            )
            for position, prompt_id in enumerate(ordered_ids):
                s.add(
                    SessionContextPromptRow(
                        session_id=session_id,
                        prompt_id=prompt_id,
                        position=position,
                    )
                )
            return _row_to_record(row, ordered_ids), newly_attached

    async def mark_deleted(
        self,
        session_id: str,
        team_id: TeamId,
        user_id: str,
        deleted_at: datetime,
        session: AsyncSession | None = None,
    ) -> bool:
        """Soft-hide one owned session for the deferred delete window (CTRLP-12 A5).

        Sets ``deleted_at`` so ``list_by_team`` filters the conversation out of
        the sidebar immediately, while the row (and its runtime history) survive
        until the lifecycle erases it at window expiry. Scoped to ``team_id`` +
        owner ``user_id`` exactly like :meth:`delete`; returns True when a row
        was hidden, False when none matched.
        """
        async with use_session(self._sessions, session) as s:
            result: CursorResult = await s.execute(  # type: ignore[assignment]
                update(SessionMetadataRow)
                .where(
                    SessionMetadataRow.session_id == session_id,
                    SessionMetadataRow.team_id == str(team_id),
                    SessionMetadataRow.user_id == user_id,
                )
                .values(deleted_at=deleted_at, fork_due_at=None)
            )
        return result.rowcount > 0

    async def delete(
        self,
        session_id: str,
        team_id: TeamId,
        user_id: str,
        session: AsyncSession | None = None,
    ) -> bool:
        """Delete one session scoped to team_id and owner user_id.

        The ``session_context_prompts`` association is removed explicitly rather
        than relying on the FK cascade, which SQLite does not enforce by default.
        """
        async with use_session(self._sessions, session) as s:
            result: CursorResult = await s.execute(  # type: ignore[assignment]
                delete(SessionMetadataRow).where(
                    SessionMetadataRow.session_id == session_id,
                    SessionMetadataRow.team_id == str(team_id),
                    SessionMetadataRow.user_id == user_id,
                )
            )
            if result.rowcount > 0:
                await queue_artifact_cleanup(s, (session_id,), _utcnow())
                # Keep dev SQLite erasure consistent with the PostgreSQL cascade.
                await s.execute(
                    delete(ConversationTraceTurnRow).where(
                        ConversationTraceTurnRow.session_id == session_id
                    )
                )
                await s.execute(
                    delete(ConversationTraceConsentRow).where(
                        ConversationTraceConsentRow.session_id == session_id
                    )
                )
                await s.execute(
                    delete(ConversationTraceIncidentRow).where(
                        ConversationTraceIncidentRow.session_id == session_id
                    )
                )
                await s.execute(
                    delete(SessionContextPromptRow).where(
                        SessionContextPromptRow.session_id == session_id
                    )
                )
        return result.rowcount > 0
