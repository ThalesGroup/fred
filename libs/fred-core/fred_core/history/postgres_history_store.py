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

"""
Postgres-backed conversation history store.

Why this module exists:
- agent pods (``fred-runtime``) need to persist conversation history without
  importing from ``agentic-backend``
- this implementation uses the same ``session_history`` table and upsert
  strategy as ``agentic-backend``'s ``PostgresHistoryStore``, ensuring both
  backends write to a compatible schema

How to use it:
- instantiate with an ``AsyncEngine`` from ``fred_core.sql.base_sql``
- call ``save`` after each agent turn; call ``get`` to retrieve messages
- the ``session_history`` schema must already exist: Alembic owns it in every
  real deployment (``python -m fred_runtime migrate``), and tests call
  ``create_history_schema`` explicitly

Example:
    from fred_core.sql.base_sql import create_async_engine_from_config
    from fred_core.history.postgres_history_store import PostgresHistoryStore

    engine = create_async_engine_from_config(config.storage.postgres)
    store = PostgresHistoryStore(engine)

    await store.save(session_id="s1", messages=[...], user_id="u1")
    messages = await store.get("s1")
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable, Sequence
from datetime import datetime, timedelta, timezone
from functools import partial
from typing import TYPE_CHECKING, Any, List

from pydantic import JsonValue, TypeAdapter, ValidationError
from sqlalchemy import (
    MetaData,
    and_,
    case,
    delete,
    func,
    literal,
    or_,
    select,
    text,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlalchemy.sql import Executable

from fred_core.history.base_history_store import BaseHistoryStore
from fred_core.history.history_models import (
    ManagedSessionWriteFenceRow,
    SessionHistoryRow,
    SessionTraceIncidentRow,
)
from fred_core.history.history_schema import (
    Channel,
    ChatMessage,
    ChatMetadata,
    ContentPolicyExplanation,
    MessagePart,
    Role,
    TraceFailureCategory,
)
from fred_core.history.managed_session_erasure import (
    close_managed_session_write_fence,
    managed_session_key,
    managed_session_writes_allowed,
    open_managed_session_write_fence,
)
from fred_core.kpi.base_kpi_writer import BaseKPIWriter
from fred_core.kpi.kpi_persist_metric import record_persist_metrics
from fred_core.kpi.kpi_runtime_stage_metric import runtime_stage_timer
from fred_core.sql.async_session import make_session_factory, use_session
from fred_core.sql.bounded_work import BoundedSqlWork

if TYPE_CHECKING:
    from fred_core.conversation_trace import (
        TraceHistoryBoundary,
        TraceHistoryIncident,
        TraceHistoryTranscript,
    )

logger = logging.getLogger(__name__)

_MESSAGE_PARTS_ADAPTER: TypeAdapter[List[MessagePart]] = TypeAdapter(List[MessagePart])
_STEERED_CLAIM_TTL = timedelta(minutes=2)


def _dialect_insert(engine: AsyncEngine):
    """
    Return the dialect-appropriate ``insert`` constructor.

    Why this exists:
    - ``sqlalchemy.dialects.postgresql.insert`` is required for
      ``on_conflict_do_update`` on PostgreSQL
    - ``sqlalchemy.dialects.sqlite.insert`` provides the same API for SQLite
      (SQLite 3.24+ supports ``ON CONFLICT DO UPDATE``)
    - the standard ``sqlalchemy.insert`` does not expose ``on_conflict_do_update``
    """
    if engine.dialect.name == "sqlite":
        from sqlalchemy.dialects.sqlite import insert as sqlite_insert

        return sqlite_insert
    from sqlalchemy.dialects.postgresql import insert as pg_insert

    return pg_insert


def _normalize_ts(ts: datetime | str) -> datetime:
    """Return a timezone-aware UTC datetime from a datetime or ISO string."""
    if isinstance(ts, str):
        try:
            dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        except Exception:
            logger.warning("[history][pg] Failed to parse timestamp %r — using now", ts)
            dt = datetime.now(timezone.utc)
    else:
        dt = ts
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _serialize_part(part: Any) -> dict:
    """
    Serialize one message part to a JSON-safe dict.

    Why this helper exists:
    - parts may be Pydantic models (call ``.model_dump()``) or already plain dicts
      (pass through unchanged) — a single helper handles both cases safely
    """
    if hasattr(part, "model_dump"):
        return part.model_dump(mode="json", exclude_none=True)
    if isinstance(part, dict):
        return part
    return {"_raw": str(part)}


def _serialize_metadata(metadata: Any) -> dict:
    """
    Serialize message metadata to a JSON-safe dict.

    How to use it:
    - ``metadata`` may be a ``ChatMetadata`` Pydantic model or a plain dict;
      both are handled without raising
    """
    if metadata is None:
        return {}
    if hasattr(metadata, "model_dump"):
        return metadata.model_dump(mode="json", exclude_none=True)
    if isinstance(metadata, dict):
        return metadata
    return {}


def _normalize_history_text(value: JsonValue) -> tuple[JsonValue, int]:
    """Represent NUL in serialized values without mutating live message data."""
    if isinstance(value, str):
        count = value.count("\x00")
        return (value.replace("\x00", "[U+0000]") if count else value), count
    if isinstance(value, list):
        normalized_items: list[JsonValue] = []
        count = 0
        for item in value:
            normalized, replaced = _normalize_history_text(item)
            normalized_items.append(normalized)
            count += replaced
        return normalized_items, count
    if isinstance(value, dict):
        normalized_fields: dict[str, JsonValue] = {}
        count = 0
        for key, item in value.items():
            normalized, replaced = _normalize_history_text(item)
            normalized_fields[key] = normalized
            count += replaced
        return normalized_fields, count
    return value, 0


def _serialize_history_payload(
    parts: Sequence[Any], metadata: Any
) -> tuple[list[JsonValue], dict[str, JsonValue]]:
    """Prepare parts and metadata identically for every history write."""
    serialized_parts, part_count = _normalize_history_text(
        [_serialize_part(part) for part in parts]
    )
    serialized_metadata, metadata_count = _normalize_history_text(
        _serialize_metadata(metadata)
    )
    assert isinstance(serialized_parts, list)
    assert isinstance(serialized_metadata, dict)
    if count := part_count + metadata_count:
        serialized_metadata["history_text_normalization"] = {
            "character": "U+0000",
            "replacement": "[U+0000]",
            "count": count,
        }
    return serialized_parts, serialized_metadata


def history_metadata() -> MetaData:
    """Limit the test metadata to the tables owned by the runtime history store."""
    metadata = MetaData()
    SessionHistoryRow.__table__.to_metadata(metadata)  # type: ignore[attr-defined]
    SessionTraceIncidentRow.__table__.to_metadata(metadata)  # type: ignore[attr-defined]
    ManagedSessionWriteFenceRow.__table__.to_metadata(metadata)  # type: ignore[attr-defined]
    return metadata


async def create_history_schema(engine: AsyncEngine) -> None:
    """
    Create the ``session_history`` table on *engine* — tests and throwaway
    databases only.

    Scope — read before reaching for this:
    - it exists for **fred-core's own unit tests**, which sit one layer below
      the package that owns the migrations: fred-runtime holds the Alembic tree
      for ``session_history``, and fred-core cannot import upwards to run it
    - anything that can import fred-runtime must use
      ``fred_runtime.migrations.upgrade_sqlite_database`` instead, which applies
      the real tree — a second definition of the schema is precisely the
      duplication issue #2290 removed from production, and it must not creep
      back in through test helpers
    - production DDL is owned by Alembic alone; the store creates nothing, on
      any code path, and a real deployment gets its schema from
      ``python -m fred_runtime migrate``

    Example:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        await create_history_schema(engine)
    """
    async with engine.begin() as conn:
        await conn.run_sync(history_metadata().create_all)


class PostgresHistoryStore(BaseHistoryStore):
    """
    Postgres-backed implementation of ``BaseHistoryStore``.

    Storage:
    - one row per message in ``session_history``
    - upsert on ``(session_id, user_id, rank)`` — retried writes are idempotent

    DDL:
    - the schema is owned exclusively by fred-runtime's Alembic tree; the store
      creates nothing, ever (issue #2290 — lazy ``create_all`` produced
      databases with the right tables and an unstamped ``alembic_version``,
      which no later ``alembic upgrade head`` could ever be applied to)
    - a deployment that skipped its migrations is caught at pod startup by
      ``fred_core.sql.require_tables``, not mid-request
    - tests create the schema explicitly with ``create_history_schema``

    Why upsert rather than insert:
    - a turn can be retried (HITL resume, network retry) and the same messages
      must not be duplicated; upsert collapses retries cleanly
    """

    def __init__(
        self,
        engine: AsyncEngine,
        *,
        kpi: BaseKPIWriter | None = None,
        trace_sql_slots: int = 1,
        file_write_engine: AsyncEngine | None = None,
        file_write_slots: int = 1,
    ) -> None:
        self._engine = engine
        self._kpi = kpi
        self._sessions = make_session_factory(engine)
        self._trace_sql = BoundedSqlWork(trace_sql_slots)
        self._file_sessions = (
            make_session_factory(file_write_engine)
            if file_write_engine is not None
            else self._sessions
        )
        self._file_sql = BoundedSqlWork(file_write_slots, queued=2 * file_write_slots)

    # ------------------------------------------------------------------
    # Write
    # ------------------------------------------------------------------

    async def save(
        self,
        session_id: str,
        messages: List[ChatMessage],
        user_id: str,
        team_id: str | None = None,
        agent_instance_id: str | None = None,
        session: AsyncSession | None = None,
    ) -> None:
        """
        Persist a batch of messages for one turn.

        How to use it:
        - call after the agent executor generator is fully exhausted
        - ``messages`` must have ``rank`` set in ascending order (use
          ``_assign_ranks`` in the calling code to compute ranks from MAX(rank)+1)
        - ``team_id`` and ``agent_instance_id`` should always be passed for
          managed execution so admin and retention queries can filter by them

        Example:
            await store.save(
                session_id="s1", messages=[user_msg, assistant_msg],
                user_id="u1", team_id="personal", agent_instance_id="inst-abc"
            )
        """
        if not messages:
            return
        upsert = self._prepare_history_upsert(
            session_id, messages, user_id, team_id, agent_instance_id
        )
        pool_wait_start = time.monotonic()
        async with use_session(self._sessions, session) as s:
            await self._execute_history_upsert(s, upsert, pool_wait_start)

    async def _execute_history_upsert(
        self,
        session: AsyncSession,
        upsert: Executable,
        pool_wait_start: float,
        *,
        fence_key: str | None = None,
    ) -> bool:
        await session.connection()
        pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
        sql_start = time.monotonic()
        if fence_key is not None and not await managed_session_writes_allowed(
            session, fence_key
        ):
            return False
        await session.execute(upsert)
        record_persist_metrics(
            self._kpi,
            store="history",
            op="save",
            pool_wait_ms=pool_wait_ms,
            sql_ms=(time.monotonic() - sql_start) * 1000.0,
        )
        return True

    def _prepare_history_upsert(
        self,
        session_id: str,
        messages: List[ChatMessage],
        user_id: str,
        team_id: str | None,
        agent_instance_id: str | None,
    ) -> Executable:
        rows = []
        for msg in messages:
            parts, metadata = _serialize_history_payload(msg.parts or [], msg.metadata)
            rows.append(
                {
                    "session_id": session_id,
                    "user_id": user_id,
                    "rank": msg.rank,
                    "timestamp": _normalize_ts(msg.timestamp),
                    "role": msg.role.value if isinstance(msg.role, Role) else msg.role,
                    "channel": msg.channel.value
                    if isinstance(msg.channel, Channel)
                    else msg.channel,
                    "exchange_id": msg.exchange_id,
                    "team_id": team_id,
                    "agent_instance_id": agent_instance_id,
                    "parts_json": parts,
                    "metadata_json": metadata,
                }
            )
        stmt = _dialect_insert(self._engine)(SessionHistoryRow).values(rows)
        return stmt.on_conflict_do_update(
            index_elements=["session_id", "user_id", "rank"],
            set_={
                k: stmt.excluded[k]
                for k in [
                    "parts_json",
                    "metadata_json",
                    "timestamp",
                    "team_id",
                    "agent_instance_id",
                ]
            },
        )

    async def save_managed_turn(
        self,
        *,
        session_id: str,
        messages: List[ChatMessage],
        user_id: str,
        team_id: str | None,
        agent_instance_id: str,
    ) -> bool:
        """Store a managed result under the same fence as checkpoint writes."""
        if not messages:
            return True
        async with runtime_stage_timer(self._kpi, "history_terminal"):
            upsert = self._prepare_history_upsert(
                session_id, messages, user_id, team_id, agent_instance_id
            )
            pool_wait_start = time.monotonic()
            async with self._sessions.begin() as session:
                return await self._execute_history_upsert(
                    session,
                    upsert,
                    pool_wait_start,
                    fence_key=managed_session_key(session_id),
                )

    async def attach_content_policy_explanation(
        self,
        *,
        session_id: str,
        user_id: str,
        exchange_id: str,
        rank: int,
        error_ref: str,
        explanation: ContentPolicyExplanation,
    ) -> bool:
        """Enrich the already persisted error while honoring session erasure."""
        async with self._sessions.begin() as session:
            if not await managed_session_writes_allowed(
                session, managed_session_key(session_id)
            ):
                return False
            row = await session.scalar(
                select(SessionHistoryRow)
                .where(
                    SessionHistoryRow.session_id == session_id,
                    SessionHistoryRow.user_id == user_id,
                    SessionHistoryRow.exchange_id == exchange_id,
                    SessionHistoryRow.rank == rank,
                    SessionHistoryRow.channel == Channel.error.value,
                )
                .with_for_update()
            )
            if row is None:
                return False
            metadata = row.metadata_json or {}
            if (
                metadata.get("support_error_ref") != error_ref
                or metadata.get("content_policy_reason") != "thales_data_protection"
            ):
                return False
            previous = metadata.get("content_policy_explanation")
            if previous is not None:
                return previous == explanation
            row.metadata_json = {**metadata, "content_policy_explanation": explanation}
        return True

    async def fence_managed_session_erasure(self, session_id: str) -> None:
        async with self._sessions.begin() as session:
            await close_managed_session_write_fence(session, session_id)

    async def write_managed_file(
        self, session_id: str, operation: Callable[[], Awaitable[None]]
    ) -> None:
        """Order a bounded physical object write with managed session erasure."""

        async def write() -> None:
            async with self._file_sessions.begin() as session:
                async with asyncio.timeout(2):
                    await session.connection()
                if not await open_managed_session_write_fence(session, session_id):
                    raise ValueError("session_erasing")
                await operation()

        await self._file_sql.run(
            write, timeout=None, finish_on_cancel=True, queue_timeout=2
        )

    # ------------------------------------------------------------------
    # Read
    # ------------------------------------------------------------------

    async def get(
        self,
        session_id: str,
        user_id: str | None = None,
        session: AsyncSession | None = None,
        *,
        hidden_sessions: Callable[[list[str]], Awaitable[set[str]]] | None = None,
    ) -> List[ChatMessage]:
        """
        Retrieve messages for a session, ordered by rank ascending.

        When user_id is provided, only rows belonging to that user are returned.
        Returns [] when no rows match — callers cannot distinguish "wrong owner"
        from "empty session" by design (avoids session-ID enumeration).
        """
        async with use_session(self._sessions, session) as s:
            q = select(SessionHistoryRow).where(
                SessionHistoryRow.session_id == session_id,
                SessionHistoryRow.delivery_state.is_distinct_from("cancelled"),
            )
            if user_id is not None:
                q = q.where(SessionHistoryRow.user_id == user_id)
            rows = (
                (await s.execute(q.order_by(SessionHistoryRow.rank.asc())))
                .scalars()
                .all()
            )

        if (
            hidden_sessions is not None
            and any(row.agent_instance_id is not None for row in rows)
            and session_id in await hidden_sessions([session_id])
        ):
            return []
        return self._deserialize_messages(session_id, rows)

    @staticmethod
    def _deserialize_messages(
        session_id: str, rows: Sequence[SessionHistoryRow]
    ) -> list[ChatMessage]:
        out: list[ChatMessage] = []
        for row in rows:
            try:
                parts = _MESSAGE_PARTS_ADAPTER.validate_python(row.parts_json or [])
                md_raw = row.metadata_json or {}
                # Reconstruct ChatMetadata, stripping keys that may belong to
                # richer subclasses (e.g. agentic-backend's runtime_context).
                try:
                    metadata = ChatMetadata.model_validate(md_raw)
                except ValidationError:
                    metadata = ChatMetadata()
                # The persisted target identifies the graph thread on history reads.
                if row.channel == Channel.hitl_request.value and row.agent_instance_id:
                    metadata.agent_id = row.agent_instance_id
                out.append(
                    ChatMessage(
                        session_id=session_id,
                        rank=row.rank,
                        timestamp=row.timestamp,
                        role=Role(row.role),
                        channel=Channel(row.channel),
                        exchange_id=row.exchange_id or "",
                        parts=parts,
                        metadata=metadata,
                    )
                )
            except (ValidationError, ValueError) as exc:
                logger.error(
                    "[history][pg] Skipping malformed row rank=%s: %s", row.rank, exc
                )
        return out

    @staticmethod
    def _trace_boundaries(session_id: str, user_id: str):
        row = SessionHistoryRow
        incident = SessionTraceIncidentRow
        retained = select(
            row.exchange_id,
            row.rank.label("first_rank"),
            row.rank.label("last_rank"),
            row.timestamp.label("started_at"),
            literal(1).label("has_history"),
        ).where(
            row.session_id == session_id,
            row.user_id == user_id,
            row.rank >= 0,
            row.exchange_id.is_not(None),
            row.exchange_id != "",
            row.delivery_state.is_distinct_from("pending"),
        )
        proofs = select(
            incident.exchange_id,
            incident.first_rank,
            incident.last_rank,
            incident.started_at,
            literal(0).label("has_history"),
        ).where(incident.session_id == session_id, incident.user_id == user_id)
        exchanges = retained.union_all(proofs).subquery().c
        first_rank = func.min(exchanges.first_rank)
        return (
            select(
                exchanges.exchange_id,
                first_rank.label("first_rank"),
                func.max(case((exchanges.has_history == 1, exchanges.last_rank))).label(
                    "last_rank"
                ),
                func.min(exchanges.started_at).label("started_at"),
                func.max(exchanges.has_history).label("has_history"),
                func.row_number()
                .over(order_by=(first_rank, exchanges.exchange_id))
                .label("turn_number"),
            )
            .group_by(exchanges.exchange_id)
            .subquery()
        )

    async def trace_boundary(
        self, session_id: str, user_id: str, exchange_id: str | None
    ) -> TraceHistoryBoundary | None:
        from fred_core.conversation_trace import TraceHistoryBoundary

        turns = self._trace_boundaries(session_id, user_id)
        query = (
            select(turns)
            .where(turns.c.has_history == 1)
            .order_by(turns.c.turn_number.desc())
            .limit(1)
        )
        if exchange_id is not None:
            query = query.where(turns.c.exchange_id == exchange_id)
        async with use_session(self._sessions) as session:
            row = (await session.execute(query)).mappings().first()
        return TraceHistoryBoundary.model_validate(row) if row is not None else None

    async def trace_history_page(
        self,
        session_id: str,
        user_id: str,
        *,
        limit: int,
        after: tuple[int, str] | None,
    ) -> list[TraceHistoryBoundary]:
        from fred_core.conversation_trace import TraceHistoryBoundary

        turns = self._trace_boundaries(session_id, user_id)
        query = (
            select(turns)
            .where(turns.c.has_history == 1)
            .order_by(turns.c.turn_number)
            .limit(limit)
        )
        if after is not None:
            rank, exchange_id = after
            query = query.where(
                or_(
                    turns.c.first_rank > rank,
                    and_(turns.c.first_rank == rank, turns.c.exchange_id > exchange_id),
                )
            )
        async with use_session(self._sessions) as session:
            rows = (await session.execute(query)).mappings().all()
        return [TraceHistoryBoundary.model_validate(row) for row in rows]

    async def trace_exchange_start(
        self, session_id: str, user_id: str, exchange_id: str
    ) -> int | None:
        """Find the original saved rank within the optional SQL budget."""
        return await self._trace_sql.run(
            partial(self._read_trace_exchange_start, session_id, user_id, exchange_id),
            timeout=0.1,
        )

    async def _read_trace_exchange_start(
        self, session_id: str, user_id: str, exchange_id: str
    ) -> int | None:
        row = SessionHistoryRow
        async with use_session(self._sessions) as session:
            await self._set_trace_sql_deadline(session)
            return await session.scalar(
                select(func.min(row.rank)).where(
                    row.session_id == session_id,
                    row.user_id == user_id,
                    row.exchange_id == exchange_id,
                    row.rank >= 0,
                    row.delivery_state.is_distinct_from("pending"),
                )
            )

    async def _set_trace_sql_deadline(self, session: AsyncSession) -> None:
        if self._engine.dialect.name == "postgresql":
            await session.execute(
                text(
                    "SELECT set_config('statement_timeout', '100ms', true), "
                    "set_config('idle_in_transaction_session_timeout', '200ms', true)"
                )
            )

    async def record_trace_incident(
        self,
        *,
        session_id: str,
        user_id: str,
        agent_instance_id: str,
        first_rank: int,
        started_at: datetime,
        failure: ChatMessage,
    ) -> int | None:
        """Persist a trusted terminal boundary before attempting the transcript write."""
        return await self._trace_sql.run(
            partial(
                self._write_trace_incident,
                session_id=session_id,
                user_id=user_id,
                agent_instance_id=agent_instance_id,
                first_rank=first_rank,
                started_at=started_at,
                failure=failure,
            ),
            timeout=0.2,
        )

    async def _write_trace_incident(
        self,
        *,
        session_id: str,
        user_id: str,
        agent_instance_id: str,
        first_rank: int,
        started_at: datetime,
        failure: ChatMessage,
    ) -> int | None:
        from fred_core.conversation_trace import (
            TraceHistoryBoundary,
            TraceHistoryIncident,
        )

        error_ref = failure.metadata.support_error_ref
        if error_ref is None:
            return None
        row = SessionHistoryRow
        receipt = SessionTraceIncidentRow
        exchange_id = failure.exchange_id
        async with self._sessions.begin() as session:
            await self._set_trace_sql_deadline(session)
            if not await managed_session_writes_allowed(
                session, managed_session_key(session_id)
            ):
                return None
            await self._lock_conversation(session, session_id)
            # A managed opening is saved before execution. Its history is the
            # ownership anchor and prevents a late terminal write after erasure.
            owned_history = select(row.session_id).where(
                row.session_id == session_id,
                row.user_id == user_id,
                row.agent_instance_id == agent_instance_id,
            )
            if not await session.scalar(select(owned_history.exists())):
                return None
            boundaries = self._trace_boundaries(session_id, user_id)
            turns = boundaries.c
            previous = (
                await session.execute(
                    select(boundaries).where(turns.exchange_id == exchange_id)
                )
            ).one_or_none()
            if previous is not None:
                first_rank = min(first_rank, previous.first_rank)
                turn_number = previous.turn_number
                started_at = min(started_at, _normalize_ts(previous.started_at))
            else:
                earlier = (
                    select(func.count())
                    .select_from(boundaries)
                    .where(
                        or_(
                            turns.first_rank < first_rank,
                            and_(
                                turns.first_rank == first_rank,
                                turns.exchange_id < exchange_id,
                            ),
                        )
                    )
                )
                turn_number = (await session.scalar(earlier) or 0) + 1
            incident = TraceHistoryIncident(
                cutoff=TraceHistoryBoundary(
                    exchange_id=exchange_id,
                    first_rank=first_rank,
                    last_rank=failure.rank,
                    turn_number=turn_number,
                    started_at=started_at,
                ),
                support_error_ref=error_ref,
                failure_category=failure.metadata.trace_failure_category,
                content_policy_blocked=failure.metadata.content_notice is not None,
            )
            insert = _dialect_insert(self._engine)(receipt).values(
                session_id=session_id,
                user_id=user_id,
                support_error_ref=incident.support_error_ref,
                failure_category=incident.failure_category,
                content_policy_blocked=incident.content_policy_blocked,
                **incident.cutoff.model_dump(),
            )
            committed_rank = await session.scalar(
                insert.on_conflict_do_nothing().returning(receipt.last_rank)
            )
        return committed_rank

    async def trace_history_incident(
        self, session_id: str, user_id: str, support_error_ref: str
    ) -> TraceHistoryIncident | None:
        from fred_core.conversation_trace import (
            TraceHistoryBoundary,
            TraceHistoryIncident,
        )

        row = SessionHistoryRow
        receipt = SessionTraceIncidentRow
        turns = self._trace_boundaries(session_id, user_id)
        query = (
            select(
                turns.c.exchange_id,
                turns.c.first_rank,
                row.rank.label("last_rank"),
                turns.c.turn_number,
                turns.c.started_at,
                row.metadata_json["trace_failure_category"]
                .as_string()
                .label("failure_category"),
                (
                    row.metadata_json["content_notice"]["code"].as_string()
                    == TraceFailureCategory.CONTENT_POLICY_BLOCKED.value
                ).label("content_policy_blocked"),
            )
            .join(row, row.exchange_id == turns.c.exchange_id)
            .where(
                row.session_id == session_id,
                row.user_id == user_id,
                row.role == Role.system.value,
                row.channel == Channel.error.value,
                row.rank >= 0,
                row.delivery_state.is_distinct_from("pending"),
                row.metadata_json["support_error_ref"].as_string() == support_error_ref,
            )
            .order_by(row.rank)
            .limit(1)
        )
        async with use_session(self._sessions) as session:
            stored = await session.get(
                receipt, (session_id, user_id, support_error_ref)
            )
            if stored is not None:
                return TraceHistoryIncident(
                    cutoff=TraceHistoryBoundary.model_validate(
                        stored, from_attributes=True
                    ),
                    support_error_ref=stored.support_error_ref,
                    failure_category=TraceFailureCategory(stored.failure_category)
                    if stored.failure_category is not None
                    else None,
                    content_policy_blocked=stored.content_policy_blocked,
                )
            boundary = (await session.execute(query)).mappings().first()
        if boundary is None:
            return None
        return TraceHistoryIncident(
            cutoff=TraceHistoryBoundary.model_validate(boundary),
            support_error_ref=support_error_ref,
            failure_category=boundary["failure_category"],
            content_policy_blocked=bool(boundary["content_policy_blocked"]),
        )

    async def trace_transcript(
        self,
        session_id: str,
        user_id: str,
        exchange_id: str,
        *,
        highest_rank: int | None,
        after_rank: int,
        limit: int,
        channel: Channel | None = None,
    ) -> TraceHistoryTranscript:
        from fred_core.conversation_trace import TraceHistoryTranscript

        row = SessionHistoryRow
        query = (
            select(row)
            .where(
                row.session_id == session_id,
                row.user_id == user_id,
                row.exchange_id == exchange_id,
                row.rank > after_rank,
                row.delivery_state.is_distinct_from("pending"),
            )
            .order_by(row.rank)
            .limit(limit + 1)
        )
        if highest_rank is not None:
            query = query.where(row.rank <= highest_rank)
        if channel is not None:
            query = query.where(row.channel == channel.value)
        async with use_session(self._sessions) as session:
            rows = (await session.execute(query)).scalars().all()
        messages = self._deserialize_messages(session_id, rows[:limit])
        next_rank = rows[limit - 1].rank if len(rows) > limit else None
        return TraceHistoryTranscript(
            available=bool(messages) or next_rank is not None,
            messages=messages,
            next_rank=next_rank,
        )

    async def list_sessions(
        self,
        user_id: str,
        session: AsyncSession | None = None,
        *,
        hidden_sessions: Callable[[list[str]], Awaitable[set[str]]] | None = None,
    ) -> List[str]:
        """
        Return distinct session IDs for a user, ordered by most recent activity first.

        Why this exists:
        - the UI must list past conversations; the checkpointer has no ``user_id``
          index so the history store is the only correct source

        How to use it:
        - call from ``GET /sessions?user_id=<user_id>``

        Example:
            sessions = await store.list_sessions(user_id="alice")
            # returns ["session-3", "session-1", ...]  most recent first
        """
        row = SessionHistoryRow
        query = (
            select(row.session_id)
            .where(row.user_id == user_id)
            .group_by(row.session_id)
            .order_by(func.max(row.timestamp).desc())
        )
        async with use_session(self._sessions, session) as s:
            if hidden_sessions is None:
                return list((await s.scalars(query)).all())
            managed_query = query.add_columns(
                (func.count(row.agent_instance_id) > 0).label("managed")
            )
            sessions = (await s.execute(managed_query)).all()
        managed = [session_id for session_id, is_managed in sessions if is_managed]
        hidden = await hidden_sessions(managed) if managed else set()
        return [session_id for session_id, _ in sessions if session_id not in hidden]

    async def delete_session(
        self,
        session_id: str,
        user_id: str | None = None,
        session: AsyncSession | None = None,
    ) -> int:
        """
        Permanently remove history rows for a session.

        When user_id is provided, only rows belonging to that user are deleted.
        Returns the number of rows removed (0 when session not found or not owned).
        """
        async with use_session(self._sessions, session) as s:
            await self._lock_conversation(s, session_id)
            where = [SessionHistoryRow.session_id == session_id]
            incident = SessionTraceIncidentRow
            incident_scope = [incident.session_id == session_id]
            if user_id is not None:
                where.append(SessionHistoryRow.user_id == user_id)
                incident_scope.append(incident.user_id == user_id)
            count_row = await s.execute(select(func.count()).where(*where))
            count: int = count_row.scalar() or 0
            await s.execute(delete(SessionHistoryRow).where(*where))
            await s.execute(delete(incident).where(*incident_scope))
            await s.commit()
            return count

    async def session_belongs_to_user(
        self,
        session_id: str,
        user_id: str,
        session: AsyncSession | None = None,
    ) -> bool:
        """Return True iff at least one history row exists for (session_id, user_id)."""
        async with use_session(self._sessions, session) as s:
            result = await s.execute(
                select(func.count()).where(
                    SessionHistoryRow.session_id == session_id,
                    SessionHistoryRow.user_id == user_id,
                )
            )
            return (result.scalar() or 0) > 0

    async def session_exists(
        self,
        session_id: str,
        session: AsyncSession | None = None,
    ) -> bool:
        """Return True iff any history row exists for ``session_id`` (any owner)."""
        async with use_session(self._sessions, session) as s:
            result = await s.execute(
                select(func.count()).where(
                    SessionHistoryRow.session_id == session_id,
                )
            )
            return (result.scalar() or 0) > 0

    async def session_has_other_owner(self, session_id: str, user_id: str) -> bool:
        async with self._sessions() as session:
            foreign = select(SessionHistoryRow.session_id).where(
                SessionHistoryRow.session_id == session_id,
                SessionHistoryRow.user_id != user_id,
            )
            return bool(await session.scalar(select(foreign.exists())))

    # ------------------------------------------------------------------
    # Rank helper
    # ------------------------------------------------------------------

    async def next_rank(
        self,
        session_id: str,
        session: AsyncSession | None = None,
    ) -> int:
        """
        Return the next available rank for a session (``MAX(rank) + 1``).

        Why this exists:
        - callers must assign consecutive ranks before calling ``save``; querying
          ``MAX(rank)`` here is the authoritative way to avoid gaps or conflicts

        How to use it:
        - call once per turn, before constructing the messages to save
        - if the session has no rows yet, returns 0

        Example:
            base = await store.next_rank(session_id="s1")
            # base = 0 for a new session, or MAX+1 for an existing one
        """
        async with use_session(self._sessions, session) as s:
            row = SessionHistoryRow
            incident = SessionTraceIncidentRow
            history_rank, incident_rank = (
                await s.execute(
                    select(
                        select(func.max(row.rank))
                        .where(row.session_id == session_id)
                        .scalar_subquery(),
                        select(func.max(incident.last_rank))
                        .where(incident.session_id == session_id)
                        .scalar_subquery(),
                    )
                )
            ).one()
        return (
            max(
                (rank for rank in (history_rank, incident_rank) if rank is not None),
                default=-1,
            )
            + 1
        )

    async def _lock_conversation(self, session: AsyncSession, session_id: str) -> None:
        if self._engine.dialect.name == "postgresql":
            await session.execute(
                text("SELECT pg_advisory_xact_lock(hashtext(:session_id))"),
                {"session_id": session_id},
            )

    async def session_agent_instance_id(self, session_id: str) -> str | None:
        async with self._sessions() as session:
            return (
                await session.execute(
                    select(SessionHistoryRow.agent_instance_id)
                    .where(
                        SessionHistoryRow.session_id == session_id,
                        SessionHistoryRow.agent_instance_id.is_not(None),
                    )
                    .order_by(SessionHistoryRow.rank < 0, SessionHistoryRow.rank)
                    .limit(1)
                )
            ).scalar_one_or_none()

    async def managed_sessions(
        self, user_id: str | None, session_ids: list[str]
    ) -> list[str]:
        row = SessionHistoryRow
        query = (
            select(row.session_id)
            .where(row.session_id.in_(session_ids), row.agent_instance_id.is_not(None))
            .distinct()
        )
        if user_id is not None:
            query = query.where(row.user_id == user_id)
        async with use_session(self._sessions) as session:
            return list(await session.scalars(query))

    async def claim_initial_user_message(
        self,
        *,
        session_id: str,
        user_id: str,
        team_id: str | None,
        agent_instance_id: str,
        message: ChatMessage | None,
    ) -> bool:
        """Open the managed write fence and persist the first ordinary user message."""
        if message is not None:
            parts, metadata = _serialize_history_payload(
                message.parts or [], message.metadata
            )
        else:
            parts, metadata = [], {}
        async with (
            runtime_stage_timer(self._kpi, "history_opening"),
            self._sessions.begin() as session,
        ):
            if not await open_managed_session_write_fence(session, session_id):
                raise ValueError("session_erasing")
            if message is None:
                return False
            await self._lock_conversation(session, session_id)
            owner_instance_id = (
                await session.execute(
                    select(SessionHistoryRow.agent_instance_id)
                    .where(
                        SessionHistoryRow.session_id == session_id,
                        SessionHistoryRow.agent_instance_id.is_not(None),
                    )
                    .order_by(SessionHistoryRow.rank < 0, SessionHistoryRow.rank)
                    .limit(1)
                )
            ).scalar_one_or_none()
            if owner_instance_id is not None and owner_instance_id != agent_instance_id:
                raise ValueError("session_agent_mismatch")
            existing = (
                await session.execute(
                    select(SessionHistoryRow)
                    .where(SessionHistoryRow.session_id == session_id)
                    .order_by(SessionHistoryRow.rank < 0, SessionHistoryRow.rank)
                    .limit(1)
                )
            ).scalar_one_or_none()
            if existing is not None:
                if owner_instance_id is None:
                    raise ValueError("session_agent_mismatch")
                return False
            session.add(
                SessionHistoryRow(
                    session_id=session_id,
                    user_id=user_id,
                    rank=message.rank,
                    timestamp=_normalize_ts(message.timestamp),
                    role=Role.user.value,
                    channel=Channel.final.value,
                    exchange_id=message.exchange_id,
                    team_id=team_id,
                    agent_instance_id=agent_instance_id,
                    parts_json=parts,
                    metadata_json=metadata,
                )
            )
            return True

    async def release_initial_user_message(
        self, session_id: str, user_id: str, exchange_id: str
    ) -> None:
        async with self._sessions.begin() as session:
            await self._lock_conversation(session, session_id)
            await session.execute(
                delete(SessionHistoryRow).where(
                    SessionHistoryRow.session_id == session_id,
                    SessionHistoryRow.user_id == user_id,
                    SessionHistoryRow.exchange_id == exchange_id,
                    SessionHistoryRow.rank == 0,
                    SessionHistoryRow.message_id.is_(None),
                    SessionHistoryRow.role == Role.user.value,
                )
            )

    async def submit_steered_message(
        self,
        *,
        session_id: str,
        user_id: str,
        team_id: str,
        agent_instance_id: str,
        message_id: str,
        content: str,
    ) -> ChatMessage:
        """Persist one user update before the active turn reaches a model boundary."""
        if message_id.startswith("steered-reply:"):
            raise ValueError("reserved_message_id")
        metadata: dict[str, Any] = {
            "extras": {
                "steered_message_id": message_id,
                "steering_state": "pending",
            }
        }
        parts_json, metadata_json = _serialize_history_payload(
            [{"type": "text", "text": content}], metadata
        )
        for attempt in range(3):
            try:
                async with self._sessions.begin() as session:
                    if not await open_managed_session_write_fence(session, session_id):
                        raise ValueError("session_erasing")
                    await self._lock_conversation(session, session_id)
                    existing = (
                        await session.execute(
                            select(SessionHistoryRow).where(
                                SessionHistoryRow.session_id == session_id,
                                SessionHistoryRow.user_id == user_id,
                                SessionHistoryRow.message_id == message_id,
                            )
                        )
                    ).scalar_one_or_none()
                    if existing is not None:
                        if existing.agent_instance_id != agent_instance_id:
                            raise ValueError("message_id_reused_for_another_agent")
                        if existing.delivery_state == "cancelled":
                            raise ValueError("pending_message_cancelled")
                        if existing.parts_json != parts_json:
                            raise ValueError("message_id_reused_with_different_content")
                        return self._steered_row(existing)
                    owner_instance_id = (
                        await session.execute(
                            select(SessionHistoryRow.agent_instance_id)
                            .where(
                                SessionHistoryRow.session_id == session_id,
                                SessionHistoryRow.user_id == user_id,
                                SessionHistoryRow.agent_instance_id.is_not(None),
                            )
                            .order_by(
                                SessionHistoryRow.rank < 0, SessionHistoryRow.rank
                            )
                            .limit(1)
                        )
                    ).scalar_one_or_none()
                    if (
                        owner_instance_id is not None
                        and owner_instance_id != agent_instance_id
                    ):
                        raise ValueError("session_agent_mismatch")
                    count = (
                        await session.execute(
                            select(func.count()).where(
                                SessionHistoryRow.session_id == session_id,
                                SessionHistoryRow.user_id == user_id,
                                SessionHistoryRow.delivery_state.in_(
                                    ("pending", "editing")
                                ),
                            )
                        )
                    ).scalar_one()
                    if count >= 32:
                        raise ValueError("too_many_pending_messages")
                    minimum = (
                        await session.execute(
                            select(func.min(SessionHistoryRow.rank)).where(
                                SessionHistoryRow.session_id == session_id,
                                SessionHistoryRow.user_id == user_id,
                            )
                        )
                    ).scalar_one()
                    rank = min(0, minimum or 0) - 1
                    row = SessionHistoryRow(
                        session_id=session_id,
                        user_id=user_id,
                        rank=rank,
                        timestamp=datetime.now(timezone.utc),
                        role=Role.user.value,
                        channel=Channel.final.value,
                        exchange_id=f"pending:{message_id}",
                        team_id=team_id,
                        agent_instance_id=agent_instance_id,
                        parts_json=parts_json,
                        metadata_json=metadata_json,
                        message_id=message_id,
                        delivery_state="pending",
                    )
                    session.add(row)
                    await session.flush()
                    return self._steered_row(row)
            except IntegrityError:
                if attempt == 2:
                    raise
        raise AssertionError("unreachable")

    @staticmethod
    def _steered_row(row: SessionHistoryRow) -> ChatMessage:
        return ChatMessage(
            session_id=row.session_id,
            exchange_id=row.exchange_id or "",
            rank=row.rank,
            timestamp=row.timestamp,
            role=Role(row.role),
            channel=Channel(row.channel),
            parts=_MESSAGE_PARTS_ADAPTER.validate_python(row.parts_json or []),
            metadata=ChatMetadata.model_validate(row.metadata_json or {}),
        )

    async def pending_steered_messages(
        self,
        session_id: str,
        user_id: str | None = None,
        agent_instance_id: str | None = None,
    ) -> list[ChatMessage]:
        async with self._sessions() as session:
            criteria = [
                SessionHistoryRow.session_id == session_id,
                SessionHistoryRow.delivery_state == "pending",
            ]
            if user_id is not None:
                criteria.append(SessionHistoryRow.user_id == user_id)
            if agent_instance_id is not None:
                criteria.append(
                    SessionHistoryRow.agent_instance_id == agent_instance_id
                )
            rows = (
                (
                    await session.execute(
                        select(SessionHistoryRow)
                        .where(*criteria)
                        .order_by(SessionHistoryRow.rank.desc())
                        .limit(32)
                    )
                )
                .scalars()
                .all()
            )
            return [self._steered_row(row) for row in rows]

    async def pending_steered_message(
        self, session_id: str, user_id: str, message_id: str
    ) -> ChatMessage | None:
        async with self._sessions() as session:
            row = (
                await session.execute(
                    select(SessionHistoryRow).where(
                        SessionHistoryRow.session_id == session_id,
                        SessionHistoryRow.user_id == user_id,
                        SessionHistoryRow.message_id == message_id,
                        SessionHistoryRow.delivery_state == "pending",
                    )
                )
            ).scalar_one_or_none()
            return self._steered_row(row) if row is not None else None

    @staticmethod
    def _live_steered_claim(row: SessionHistoryRow, now: datetime) -> bool:
        return bool(
            row.claim_token
            and row.claim_expires_at
            and _normalize_ts(row.claim_expires_at) > now
        )

    async def _steered_now(self, session: AsyncSession) -> datetime:
        if self._engine.dialect.name == "postgresql":
            value = await session.scalar(select(func.clock_timestamp()))
            assert isinstance(value, datetime)
            return _normalize_ts(value)
        return datetime.now(timezone.utc)

    async def claim_pending_steered_messages(
        self,
        *,
        session_id: str,
        user_id: str,
        agent_instance_id: str,
        claim_token: str,
        message_id: str | None = None,
        expected_content: str | None = None,
    ) -> list[ChatMessage]:
        """Fence withdrawal before pending text enters a runtime turn."""
        async with runtime_stage_timer(self._kpi, "history_steering_claim"):
            async with self._sessions.begin() as session:
                await self._lock_conversation(session, session_id)
                query = (
                    select(SessionHistoryRow)
                    .where(
                        SessionHistoryRow.session_id == session_id,
                        SessionHistoryRow.user_id == user_id,
                        SessionHistoryRow.agent_instance_id == agent_instance_id,
                        SessionHistoryRow.delivery_state == "pending",
                    )
                    .order_by(SessionHistoryRow.rank.desc())
                    .limit(32)
                    .with_for_update()
                )
                if message_id is not None:
                    query = query.where(SessionHistoryRow.message_id == message_id)
                rows = (await session.execute(query)).scalars().all()
                if message_id is not None and rows:
                    oldest_id = await session.scalar(
                        select(SessionHistoryRow.message_id)
                        .where(
                            SessionHistoryRow.session_id == session_id,
                            SessionHistoryRow.user_id == user_id,
                            SessionHistoryRow.delivery_state == "pending",
                        )
                        .order_by(SessionHistoryRow.rank.desc())
                        .limit(1)
                    )
                    if oldest_id != message_id:
                        raise ValueError("pending_message_no_longer_available")
                if expected_content is not None:
                    parts = rows[0].parts_json if len(rows) == 1 else None
                    first = parts[0] if parts else None
                    if (
                        not isinstance(first, dict)
                        or first.get("type") != "text"
                        or first.get("text") != expected_content
                    ):
                        raise ValueError("pending_message_no_longer_available")
                now = await self._steered_now(session)
                if any(
                    self._live_steered_claim(row, now)
                    and row.claim_token != claim_token
                    for row in rows
                ):
                    raise ValueError("pending_message_already_claimed")
                for row in rows:
                    row.claim_token = claim_token
                    row.claim_expires_at = now + _STEERED_CLAIM_TTL
                    metadata = dict(row.metadata_json or {})
                    extras = dict(metadata.get("extras") or {})
                    extras["steering_taken"] = True
                    metadata["extras"] = extras
                    row.metadata_json = metadata
                await session.flush()
                return [self._steered_row(row) for row in rows]

    async def renew_steered_claims(
        self, *, session_id: str, user_id: str, claim_token: str
    ) -> None:
        async with runtime_stage_timer(self._kpi, "history_steering_renew"):
            async with self._sessions.begin() as session:
                now = await self._steered_now(session)
                await session.execute(
                    update(SessionHistoryRow)
                    .where(
                        SessionHistoryRow.session_id == session_id,
                        SessionHistoryRow.user_id == user_id,
                        SessionHistoryRow.delivery_state == "pending",
                        SessionHistoryRow.claim_token == claim_token,
                        SessionHistoryRow.claim_expires_at > now,
                    )
                    .values(claim_expires_at=now + _STEERED_CLAIM_TTL)
                )

    async def release_steered_claims(
        self, *, session_id: str, user_id: str, claim_token: str
    ) -> None:
        async with self._sessions.begin() as session:
            await session.execute(
                update(SessionHistoryRow)
                .where(
                    SessionHistoryRow.session_id == session_id,
                    SessionHistoryRow.user_id == user_id,
                    SessionHistoryRow.delivery_state == "pending",
                    SessionHistoryRow.claim_token == claim_token,
                )
                .values(claim_token=None, claim_expires_at=None)
            )

    async def retract_steered_message(
        self, *, session_id: str, user_id: str, message_id: str
    ) -> ChatMessage:
        async with self._sessions.begin() as session:
            await self._lock_conversation(session, session_id)
            row = (
                await session.execute(
                    select(SessionHistoryRow)
                    .where(
                        SessionHistoryRow.session_id == session_id,
                        SessionHistoryRow.user_id == user_id,
                        SessionHistoryRow.message_id == message_id,
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if row is None:
                raise ValueError("pending_message_not_found")
            if row.delivery_state == "cancelled":
                return self._steered_row(row)
            extras = (row.metadata_json or {}).get("extras") or {}
            if row.delivery_state not in (
                "pending",
                "editing",
            ) or extras.get("steering_taken"):
                raise ValueError("pending_message_already_claimed")
            metadata = dict(row.metadata_json or {})
            extras = dict(metadata.get("extras") or {})
            extras["steering_state"] = "cancelled"
            metadata["extras"] = extras
            row.delivery_state = "cancelled"
            row.claim_token = None
            row.claim_expires_at = None
            row.metadata_json = metadata
            await session.flush()
            return self._steered_row(row)

    async def edit_steered_message(
        self,
        *,
        session_id: str,
        user_id: str,
        message_id: str,
        action: str,
        content: str | None = None,
    ) -> ChatMessage:
        if action not in ("begin", "save", "cancel"):
            raise ValueError("invalid_edit_action")
        normalized_content = (content or "").strip()
        if action == "save" and not normalized_content:
            raise ValueError("empty_message")
        async with self._sessions.begin() as session:
            await self._lock_conversation(session, session_id)
            row = (
                await session.execute(
                    select(SessionHistoryRow)
                    .where(
                        SessionHistoryRow.session_id == session_id,
                        SessionHistoryRow.user_id == user_id,
                        SessionHistoryRow.message_id == message_id,
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if row is None:
                raise ValueError("pending_message_not_found")
            if action == "begin":
                if row.delivery_state == "editing":
                    return self._steered_row(row)
                extras = (row.metadata_json or {}).get("extras") or {}
                if row.delivery_state != "pending" or extras.get("steering_taken"):
                    raise ValueError("pending_message_already_claimed")
                state = "editing"
            elif action == "cancel":
                if row.delivery_state != "editing":
                    raise ValueError("pending_message_not_editing")
                state = "pending"
            else:
                if row.delivery_state != "editing":
                    raise ValueError("pending_message_not_editing")
                parts, _ = _serialize_history_payload(
                    [{"type": "text", "text": normalized_content}],
                    row.metadata_json or {},
                )
                row.parts_json = parts
                state = "pending"
            metadata = dict(row.metadata_json or {})
            extras = dict(metadata.get("extras") or {})
            extras["steering_state"] = state
            metadata["extras"] = extras
            row.delivery_state = state
            row.claim_token = None
            row.claim_expires_at = None
            row.metadata_json = metadata
            await session.flush()
            return self._steered_row(row)

    async def deliver_steered_message(
        self,
        *,
        session_id: str,
        user_id: str,
        message_id: str,
        rank: int,
        exchange_id: str,
        expected_content: str | None = None,
        require_pending: bool = False,
        claim_token: str | None = None,
    ) -> ChatMessage | None:
        async with self._sessions.begin() as session:
            await self._lock_conversation(session, session_id)
            row = (
                await session.execute(
                    select(SessionHistoryRow)
                    .where(
                        SessionHistoryRow.session_id == session_id,
                        SessionHistoryRow.user_id == user_id,
                        SessionHistoryRow.message_id == message_id,
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if row is None:
                return None
            if (
                expected_content is not None
                and (row.parts_json or [{}])[0].get("text") != expected_content
            ):
                raise ValueError("pending_message_content_mismatch")
            if require_pending and row.delivery_state != "pending":
                raise ValueError("pending_message_already_delivered")
            if row.delivery_state == "delivered":
                if row.exchange_id != exchange_id:
                    raise ValueError("pending_message_delivered_in_another_exchange")
                return self._steered_row(row)
            if row.delivery_state != "pending":
                raise ValueError("pending_message_cancelled")
            if claim_token is not None and (
                row.claim_token != claim_token
                or not self._live_steered_claim(row, await self._steered_now(session))
            ):
                raise ValueError("pending_message_claim_lost")
            metadata = dict(row.metadata_json or {})
            extras = dict(metadata.get("extras") or {})
            extras["steering_state"] = "delivered"
            metadata["extras"] = extras
            await session.execute(
                update(SessionHistoryRow)
                .where(
                    SessionHistoryRow.session_id == session_id,
                    SessionHistoryRow.user_id == user_id,
                    SessionHistoryRow.message_id == message_id,
                )
                .values(
                    rank=rank,
                    exchange_id=exchange_id,
                    delivery_state="delivered",
                    claim_token=None,
                    claim_expires_at=None,
                    metadata_json=metadata,
                )
            )
            row.rank = rank
            row.exchange_id = exchange_id
            row.delivery_state = "delivered"
            row.claim_token = None
            row.claim_expires_at = None
            row.metadata_json = metadata
            return self._steered_row(row)

    async def exchange_number(
        self, session_id: str, user_id: str, exchange_id: str, start_rank: int
    ) -> int:
        """Number an exchange using retained history, including uncaptured turns."""
        boundaries = self._trace_boundaries(session_id, user_id)
        async with use_session(self._sessions) as session:
            prior_exchanges = await session.scalar(
                select(func.count())
                .select_from(boundaries)
                .where(
                    boundaries.c.first_rank < start_rank,
                    boundaries.c.exchange_id != exchange_id,
                )
            )
        return (prior_exchanges or 0) + 1

    async def latest_exchange_id(
        self,
        session_id: str,
        session: AsyncSession | None = None,
    ) -> str | None:
        """
        Return the ``exchange_id`` of the most recently persisted row for a
        session (highest ``rank``), or ``None`` if the session has no rows.

        Why this exists:
        - a HITL resume is a continuation of the interrupted turn's exchange,
          not a new one; the runtime needs a way to recover that exchange_id
          from durable storage since the resume arrives as a brand new HTTP
          request with no memory of it

        How to use it:
        - call on a resume request, keyed by the caller's session_id, instead
          of minting a fresh exchange_id

        Example:
            previous = await store.latest_exchange_id(session_id="s1")
            exchange_id = previous or str(uuid4())
        """
        async with use_session(self._sessions, session) as s:
            result = await s.execute(
                select(SessionHistoryRow.exchange_id)
                .where(SessionHistoryRow.session_id == session_id)
                .order_by(SessionHistoryRow.rank.desc())
                .limit(1)
            )
            return result.scalar()
