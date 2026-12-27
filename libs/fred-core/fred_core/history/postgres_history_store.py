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

import logging
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import partial
from typing import TYPE_CHECKING, Any, List

from pydantic import JsonValue, TypeAdapter, ValidationError
from sqlalchemy import (
    LargeBinary,
    MetaData,
    Text,
    and_,
    case,
    cast,
    delete,
    exists,
    func,
    insert,
    literal,
    or_,
    select,
    text,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from fred_core.history.base_history_store import BaseHistoryStore
from fred_core.history.conversation_search import (
    ConversationSearchMatch,
    RuntimeConversationSearch,
    select_message_matches,
)
from fred_core.history.history_models import (
    SessionHistoryRow,
    SessionTraceIncidentRow,
)
from fred_core.history.history_schema import (
    Channel,
    ChatForkSettings,
    ChatMessage,
    ChatMetadata,
    MessagePart,
    Role,
    TraceFailureCategory,
)
from fred_core.kpi.base_kpi_writer import BaseKPIWriter
from fred_core.kpi.kpi_persist_metric import record_persist_metrics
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


def dialect_insert(engine: AsyncEngine):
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
            logger.warning("Failed to parse timestamp %r — using now", ts)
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


def _normalize_history_text(value: JsonValue) -> JsonValue:
    """PostgreSQL JSONB refuses NUL: mark it in stored values, live messages stay unchanged."""
    if isinstance(value, str):
        return value.replace("\x00", "[U+0000]")
    if isinstance(value, list):
        return [_normalize_history_text(item) for item in value]
    if isinstance(value, dict):
        return {key: _normalize_history_text(item) for key, item in value.items()}
    return value


def _serialize_history_payload(
    parts: Sequence[Any], metadata: Any
) -> tuple[list[JsonValue], dict[str, JsonValue]]:
    """Prepare parts and metadata identically for every history write."""
    serialized_parts = _normalize_history_text(
        [_serialize_part(part) for part in parts]
    )
    serialized_metadata = _normalize_history_text(_serialize_metadata(metadata))
    assert isinstance(serialized_parts, list)
    assert isinstance(serialized_metadata, dict)
    return serialized_parts, serialized_metadata


def history_metadata() -> MetaData:
    """Limit the test metadata to the tables owned by the runtime history store."""
    metadata = MetaData()
    SessionHistoryRow.__table__.to_metadata(metadata)  # type: ignore[attr-defined]
    SessionTraceIncidentRow.__table__.to_metadata(metadata)  # type: ignore[attr-defined]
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


@dataclass(frozen=True)
class HistoryForkAnchor:
    """Private committed runtime position and inert composer choices of a reply."""

    thread_id: str
    checkpoint_id: str
    settings: dict[str, JsonValue]
    checkpoint_ns: str = ""
    files: list[dict[str, str]] | None = None
    capabilities: dict[str, JsonValue] | None = None


@dataclass(frozen=True)
class HistoryForkReply:
    rank: int
    anchor: HistoryForkAnchor | None
    copied_from: str | None
    resources_hash: str | None = None
    warnings: tuple[str, ...] | None = None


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
    ) -> None:
        self._engine = engine
        self._kpi = kpi
        self._sessions = make_session_factory(engine)
        self._trace_sql = BoundedSqlWork(trace_sql_slots)
        self._search_sql = BoundedSqlWork(2, queued=8)

    async def search_conversations(
        self,
        session_ids: list[str],
        user_id: str,
        space_id: str,
        query: str,
        *,
        limit: int = 5,
    ) -> list[ConversationSearchMatch]:
        """Search authorized IDs without loading transcripts or truncating history."""
        if not session_ids:
            return []
        search = RuntimeConversationSearch(
            session_ids=session_ids, query=query, limit=limit
        )

        async def lookup() -> list[ConversationSearchMatch]:
            async with self._sessions() as session:
                return await select_message_matches(
                    session,
                    session_ids=list(dict.fromkeys(search.session_ids)),
                    user_id=user_id,
                    space_id=space_id,
                    query=search.query,
                    limit=search.limit,
                )

        return await self._search_sql.run(lookup, timeout=4, queue_timeout=0.25)

    async def fork_reply(
        self,
        session: AsyncSession,
        session_id: str,
        exchange_id: str,
        association: dict[str, str],
        max_settings_bytes: int,
    ) -> HistoryForkReply | None:
        """Check storage coherence only; the caller owns product authorization."""
        h = SessionHistoryRow
        size = (
            func.octet_length(cast(h.fork_settings_json, Text))
            if self._engine.dialect.name == "postgresql"
            else func.length(cast(h.fork_settings_json, LargeBinary))
        )
        size = size + func.coalesce(
            func.octet_length(cast(h.fork_files_json, Text))
            if self._engine.dialect.name == "postgresql"
            else func.length(cast(h.fork_files_json, LargeBinary)),
            0,
        )
        size = size + func.coalesce(
            func.octet_length(cast(h.fork_capabilities_json, Text))
            if self._engine.dialect.name == "postgresql"
            else func.length(cast(h.fork_capabilities_json, LargeBinary)),
            0,
        )
        rows = (
            await session.execute(
                select(
                    h.rank,
                    h.user_id,
                    h.space_id,
                    h.agent_instance_id,
                    h.fork_checkpoint_thread_id,
                    h.fork_checkpoint_ns,
                    h.fork_checkpoint_id,
                    h.fork_copy_source_session_id,
                    h.fork_copy_resources_hash,
                    h.fork_copy_warnings_json,
                    case((size <= max_settings_bytes, h.fork_capabilities_json)).label(
                        "fork_capabilities_json"
                    ),
                    case((size <= max_settings_bytes, h.fork_files_json)).label(
                        "fork_files_json"
                    ),
                    (size > max_settings_bytes).label("oversized"),
                    case((size <= max_settings_bytes, h.fork_settings_json)).label(
                        "fork_settings_json"
                    ),
                )
                .where(
                    h.session_id == session_id,
                    h.exchange_id == exchange_id,
                    h.role == "assistant",
                    h.channel == "final",
                )
                .limit(2)
                .with_for_update(read=True, nowait=True)
            )
        ).all()
        if not rows:
            return None
        if len(rows) != 1:
            raise ValueError("fork_reply_ambiguous")
        row = rows[0]
        if row.oversized:
            raise ValueError("fork_settings_copy_limit")
        if (row.user_id, row.space_id, row.agent_instance_id) != (
            association["subject_id"],
            association["space_id"],
            association["instance_id"],
        ):
            raise ValueError("fork_history_scope_mismatch")
        anchor = None
        if (
            row.fork_checkpoint_thread_id is not None
            and row.fork_checkpoint_ns == ""
            and row.fork_checkpoint_id is not None
            and row.fork_settings_json is not None
        ):
            anchor = HistoryForkAnchor(
                row.fork_checkpoint_thread_id,
                row.fork_checkpoint_id,
                row.fork_settings_json,
                files=row.fork_files_json,
                capabilities=row.fork_capabilities_json,
            )
        return HistoryForkReply(
            row.rank,
            anchor,
            row.fork_copy_source_session_id,
            row.fork_copy_resources_hash,
            tuple(row.fork_copy_warnings_json)
            if row.fork_copy_warnings_json is not None
            else None,
        )

    async def copy_fork_prefix(
        self,
        session: AsyncSession,
        *,
        source: str,
        target: str,
        association: dict[str, str],
        final_rank: int,
        target_thread: str,
        checkpoints: list[str],
        max_rows: int,
        max_bytes: int,
        read_only: bool = False,
        read_rows: bool = False,
        max_value_bytes: int | None = None,
    ) -> Sequence[Any]:
        """Copy one bounded prefix in the caller's checkpoint transaction."""
        table = SessionHistoryRow.__table__
        h = table.c
        prefix = (
            (h.session_id == source)
            & h.rank.between(0, final_rank)
            & (h.delivery_state.is_distinct_from("pending"))
        )

        def size(col):
            return (
                func.octet_length(cast(col, Text))
                if self._engine.dialect.name == "postgresql"
                else func.length(cast(col, LargeBinary))
            )

        candidates = (
            select(
                (
                    func.coalesce(size(h.parts_json), 0)
                    + func.coalesce(size(h.metadata_json), 0)
                    + func.coalesce(size(h.fork_settings_json), 0)
                    + func.coalesce(size(h.fork_files_json), 0)
                    + func.coalesce(size(h.fork_capabilities_json), 0)
                ).label("size"),
                case(
                    (
                        (h.user_id.is_distinct_from(association["subject_id"]))
                        | h.space_id.is_distinct_from(association["space_id"])
                        | h.agent_instance_id.is_distinct_from(
                            association["instance_id"]
                        ),
                        1,
                    ),
                    else_=0,
                ).label("conflict"),
            )
            .where(prefix)
            .limit(max_rows + 1)
            .subquery()
        )
        count, total, conflict = (
            await session.execute(
                select(
                    func.count(),
                    func.coalesce(func.sum(candidates.c.size), 0),
                    func.max(candidates.c.conflict),
                )
            )
        ).one()
        if count > max_rows or total > max_bytes:
            raise ValueError("fork_history_copy_limit")
        if conflict:
            raise ValueError("fork_history_scope_mismatch")
        if (
            max_value_bytes is not None
            and await session.scalar(
                select(h.rank)
                .where(
                    prefix,
                    (
                        func.coalesce(size(h.parts_json), 0)
                        + func.coalesce(size(h.metadata_json), 0)
                        + func.coalesce(size(h.fork_files_json), 0)
                        + func.coalesce(size(h.fork_capabilities_json), 0)
                    )
                    > max_value_bytes,
                )
                .limit(1)
            )
            is not None
        ):
            raise ValueError("fork_resource_decode_limit")
        rows = (
            (
                await session.execute(
                    select(
                        h.rank,
                        h.exchange_id,
                        h.timestamp,
                        h.parts_json,
                        h.metadata_json,
                        h.fork_files_json,
                        h.fork_settings_json,
                        h.fork_capabilities_json,
                        h.fork_checkpoint_id,
                    )
                    .where(prefix)
                    .order_by(h.rank)
                )
            ).all()
            if read_only or read_rows
            else []
        )
        if read_only:
            return rows
        metadata = (
            h.metadata_json.op("-")("support_error_ref").op("-")(
                "trace_failure_category"
            )
            if self._engine.dialect.name == "postgresql"
            else func.json_remove(
                h.metadata_json, "$.support_error_ref", "$.trace_failure_category"
            )
        )
        retained = h.fork_checkpoint_id.in_(checkpoints) & (
            h.fork_checkpoint_thread_id == target_thread.replace(target, source, 1)
        )
        replacements = {
            "session_id": literal(target),
            "metadata_json": metadata,
            "fork_copy_resources_hash": literal(None),
            "fork_copy_warnings_json": literal(None),
            "fork_copy_source_session_id": case(
                (h.rank == final_rank, literal(source))
            ),
            "fork_checkpoint_thread_id": case((retained, literal(target_thread))),
            "fork_checkpoint_ns": case((retained, literal(""))),
            "fork_checkpoint_id": case((retained, h.fork_checkpoint_id)),
        }
        await session.execute(
            insert(SessionHistoryRow).from_select(
                [column.name for column in table.columns],
                select(
                    *(replacements.get(column.name, column) for column in table.columns)
                ).where(prefix),
            )
        )

        return rows

    # ------------------------------------------------------------------
    # Write
    # ------------------------------------------------------------------

    async def save(
        self,
        session_id: str,
        messages: List[ChatMessage],
        user_id: str,
        space_id: str | None = None,
        agent_instance_id: str | None = None,
        session: AsyncSession | None = None,
        *,
        fork_anchor: HistoryForkAnchor | None = None,
    ) -> None:
        """
        Persist a batch of messages for one turn.

        How to use it:
        - call after the agent executor generator is fully exhausted
        - ``messages`` must have ``rank`` set in ascending order (use
          ``_assign_ranks`` in the calling code to compute ranks from MAX(rank)+1)
        - ``space_id`` and ``agent_instance_id`` should always be passed for
          managed execution so admin and retention queries can filter by them

        Example:
            await store.save(
                session_id="s1", messages=[user_msg, assistant_msg],
                user_id="u1", space_id="admitted-space-uuid", agent_instance_id="inst-abc"
            )
        """
        if not messages:
            return
        if fork_anchor is not None and (
            messages[-1].role != Role.assistant
            or messages[-1].channel != Channel.final
            or messages[-1].metadata.finish_reason not in (None, "stop")
        ):
            raise ValueError("A runtime anchor requires a successful final reply")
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
                    "space_id": space_id,
                    "agent_instance_id": agent_instance_id,
                    "parts_json": parts,
                    "metadata_json": metadata,
                    "fork_checkpoint_thread_id": None,
                    "fork_checkpoint_ns": None,
                    "fork_checkpoint_id": None,
                    "fork_settings_json": None,
                    "fork_files_json": None,
                    "fork_capabilities_json": None,
                }
            )
        if fork_anchor is not None:
            rows[-1].update(
                fork_checkpoint_thread_id=fork_anchor.thread_id,
                fork_checkpoint_ns=fork_anchor.checkpoint_ns,
                fork_checkpoint_id=fork_anchor.checkpoint_id,
                fork_settings_json=fork_anchor.settings,
                fork_files_json=fork_anchor.files,
                fork_capabilities_json=fork_anchor.capabilities,
            )
        stmt = dialect_insert(self._engine)(SessionHistoryRow).values(rows)
        upsert_stmt = stmt.on_conflict_do_update(
            index_elements=["session_id", "user_id", "rank"],
            set_={
                k: stmt.excluded[k]
                for k in [
                    "parts_json",
                    "metadata_json",
                    "timestamp",
                    "space_id",
                    "agent_instance_id",
                    "fork_checkpoint_thread_id",
                    "fork_checkpoint_ns",
                    "fork_checkpoint_id",
                    "fork_settings_json",
                    "fork_files_json",
                    "fork_capabilities_json",
                ]
            },
            # Anchored replies are immutable, including after checkpoint deletion.
            # A retried or generic save cannot change their text or runtime position.
            where=SessionHistoryRow.fork_settings_json.is_(None),
        )
        pool_wait_start = time.monotonic()
        async with use_session(self._sessions, session) as s:
            pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
            sql_start = time.monotonic()
            await s.execute(upsert_stmt)
            record_persist_metrics(
                self._kpi,
                store="history",
                op="save",
                pool_wait_ms=pool_wait_ms,
                sql_ms=(time.monotonic() - sql_start) * 1000.0,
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
                SessionHistoryRow.session_id == session_id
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
                metadata.forkable = False
                metadata.fork_settings = None
                if row.role == "assistant" and row.channel == "final":
                    if row.fork_settings_json is not None:
                        try:
                            metadata.fork_settings = ChatForkSettings.model_validate(
                                row.fork_settings_json
                            )
                        except ValidationError:
                            pass  # Keep the reply readable, without offering a fork.
                    metadata.forkable = (
                        metadata.fork_settings is not None
                        and row.fork_checkpoint_thread_id is not None
                        and row.fork_checkpoint_ns == ""
                        and row.fork_checkpoint_id is not None
                        and metadata.finish_reason in (None, "stop")
                    )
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
                logger.error("Skipping malformed row rank=%s: %s", row.rank, exc)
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
        exchange_ids: list[str] | None = None,
    ) -> list[TraceHistoryBoundary]:
        from fred_core.conversation_trace import TraceHistoryBoundary

        turns = self._trace_boundaries(session_id, user_id)
        query = (
            select(turns)
            .where(turns.c.has_history == 1)
            .order_by(turns.c.turn_number)
            .limit(limit)
        )
        if exchange_ids is not None:
            query = query.where(turns.c.exchange_id.in_(exchange_ids))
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
            insert = dialect_insert(self._engine)(receipt).values(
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
                row.role.in_([Role.system.value, Role.assistant.value]),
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

    async def session_ownership(
        self,
        session_id: str,
        user_id: str,
        session: AsyncSession | None = None,
    ) -> bool | None:
        """``None`` without history rows, else whether one belongs to ``user_id``."""
        in_session = SessionHistoryRow.session_id == session_id
        mine = SessionHistoryRow.user_id == user_id
        async with use_session(self._sessions, session) as s:
            result = await s.execute(
                select(exists().where(in_session), exists().where(in_session, mine))
            )
            present, owned = result.one()
            return bool(owned) if present else None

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
        space_id: str | None,
        agent_instance_id: str,
        message: ChatMessage,
    ) -> bool:
        """Persist the first ordinary user message before the stream can accept steering."""
        parts, metadata = _serialize_history_payload(
            message.parts or [], message.metadata
        )
        async with self._sessions.begin() as session:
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
                    space_id=space_id,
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
        space_id: str,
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
                        if existing.space_id != space_id:
                            raise ValueError("session_space_mismatch")
                        if existing.agent_instance_id != agent_instance_id:
                            raise ValueError("message_id_reused_for_another_agent")
                        if existing.parts_json != parts_json:
                            raise ValueError("message_id_reused_with_different_content")
                        return self._steered_row(existing)
                    owner = (
                        await session.execute(
                            select(
                                SessionHistoryRow.agent_instance_id,
                                SessionHistoryRow.space_id,
                            )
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
                    ).first()
                    if owner is not None:
                        if owner.agent_instance_id != agent_instance_id:
                            raise ValueError("session_agent_mismatch")
                        if owner.space_id != space_id:
                            raise ValueError("session_space_mismatch")
                    count = (
                        await session.execute(
                            select(func.count()).where(
                                SessionHistoryRow.session_id == session_id,
                                SessionHistoryRow.user_id == user_id,
                                SessionHistoryRow.delivery_state == "pending",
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
                        space_id=space_id,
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

    async def deliver_steered_message(
        self,
        *,
        session_id: str,
        user_id: str,
        message_id: str,
        rank: int,
        exchange_id: str,
        expected_content: str | None = None,
        conversation_target_options: dict[str, dict[str, Any]] | None = None,
        require_pending: bool = False,
        session: AsyncSession | None = None,
    ) -> ChatMessage | None:
        # The runtime owns the lease fence and commit when supplying a session.
        async with use_session(self._sessions, session) as session:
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
            metadata = dict(row.metadata_json or {})
            extras = dict(metadata.get("extras") or {})
            extras["steering_state"] = "delivered"
            if conversation_target_options is not None:
                extras["conversation_target_options"] = conversation_target_options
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
                    metadata_json=metadata,
                )
            )
            row.rank = rank
            row.exchange_id = exchange_id
            row.delivery_state = "delivered"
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
