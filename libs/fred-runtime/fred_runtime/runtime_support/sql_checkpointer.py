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
Durable LangGraph-compatible checkpointer backed by Fred's shared SQL engine.

Why this exists:
- v2 runtimes should not depend on in-memory checkpoint state once they are used
  through real conversations, HITL, or future Temporal adapters.
- Fred already has a shared SQL engine lifecycle through `storage.postgres`.
- The runtime needs one durable checkpoint contract that works in local dev
  (SQLite fallback) and in production (Postgres) without changing agent code.

This class is intentionally infrastructure-focused. Business agents should never
care where checkpoints live. They only rely on the fact that pause/resume and
conversation continuity survive executor rebuilds and process boundaries.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import secrets
import time
from collections.abc import (
    AsyncIterator,
    Awaitable,
    Callable,
    Collection,
    Iterator,
    Sequence,
)
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, cast

from fred_core.history.managed_session_erasure import (
    managed_session_key,
    managed_session_writes_allowed,
)
from fred_core.kpi.base_kpi_writer import BaseKPIWriter
from fred_core.kpi.kpi_persist_metric import record_persist_metrics
from fred_core.kpi.kpi_phase_metric import phase_timer
from fred_core.sql.base_sql import (
    AsyncBaseSqlStore,
    advisory_lock_key,
    json_for_engine,
    run_ddl_with_advisory_lock,
)
from fred_sdk.contracts.execution import SESSION_ID_RESERVED_CHAR
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import (
    WRITES_IDX_MAP,
    BaseCheckpointSaver,
    Checkpoint,
    CheckpointMetadata,
    CheckpointTuple,
    DeltaChannelHistory,
    get_checkpoint_id,
    get_checkpoint_metadata,
)
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from sqlalchemy import (
    Column,
    DateTime,
    Index,
    Integer,
    LargeBinary,
    MetaData,
    Row,
    String,
    Table,
    and_,
    case,
    delete,
    desc,
    literal,
    literal_column,
    or_,
    select,
    update,
)
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from sqlalchemy.sql import func
from sqlalchemy.sql.elements import ColumnElement

from fred_runtime.runtime_support.checkpoints import (
    DEEP_CONTEXT_SUMMARY_CHANNEL,
    GRAPH_CONTEXT_SUMMARY_CHANNEL,
    GRAPH_INPUT_PARENT_KEY,
    REACT_CONTEXT_SUMMARY_CHANNEL,
    TURN_BINDING_KEY,
    active_checkpoint_write,
    active_managed_checkpoint_session,
)
from fred_runtime.runtime_support.graph_resume_lock import GraphResumeLock


def _sync_checkpointer_error(method_name: str) -> RuntimeError:
    return RuntimeError(
        "FredSqlCheckpointer is async-only for Fred v2. "
        f"Synchronous method '{method_name}' was called unexpectedly."
    )


_HITL_OCCURRENCE_CLAIM_PREFIX = "occurrence:v1:"


def _hitl_claim_key(interrupt_id: str, occurrence_id: str | None) -> str:
    """Return the existing bare key or a bounded per-occurrence digest key."""
    if occurrence_id is None:
        return interrupt_id
    pair = json.dumps(
        [interrupt_id, occurrence_id], ensure_ascii=True, separators=(",", ":")
    ).encode()
    digest = hashlib.sha256(pair).hexdigest()
    return f"{_HITL_OCCURRENCE_CLAIM_PREFIX}{digest}"


def _configurable(config: RunnableConfig) -> dict[str, Any]:
    configurable = config.get("configurable")
    if not isinstance(configurable, dict):
        raise RuntimeError("RunnableConfig must contain a configurable mapping.")
    return cast(dict[str, Any], configurable)


def _make_config(
    *, thread_id: str, checkpoint_ns: str = "", checkpoint_id: str | None = None
) -> RunnableConfig:
    configurable: dict[str, Any] = {
        "thread_id": thread_id,
        "checkpoint_ns": checkpoint_ns,
    }
    if checkpoint_id is not None:
        configurable["checkpoint_id"] = checkpoint_id
    return cast(RunnableConfig, {"configurable": configurable})


async def _can_write_checkpoint(conn: AsyncConnection, thread_id: str) -> bool:
    session_id = active_managed_checkpoint_session.get()
    if (
        session_id is None
        or thread_id.partition(SESSION_ID_RESERVED_CHAR)[0] != session_id
    ):
        return True
    return await managed_session_writes_allowed(conn, managed_session_key(session_id))


class _BatchClaimUnavailable(Exception):
    pass


class CheckpointHeadChanged(ValueError):
    """A session operation lost its expected completed checkpoint."""


class GraphInputHeadChanged(CheckpointHeadChanged):
    """The Graph turn must rebuild its carried state from the new checkpoint."""


class FredSqlCheckpointer(BaseCheckpointSaver[str]):
    """
    Durable checkpoint backend for Fred v2 runtimes.

    Why this is the right level:
    - the runtime wants durable pause/resume and final state continuity
    - business agents should not open databases or serialize checkpoints
    - using Fred's shared SQL engine keeps local and production semantics close
    """

    _FRED_MSGPACK_ALLOWLIST: tuple[tuple[str, str], ...] = (
        ("agentic_backend.core.agents.v2.contracts.context", "ToolContentKind"),
        ("fred_sdk.contracts.context", "ToolContentKind"),
    )

    # Default lease duration for the 'claimed' (pre-invocation) state only
    # (#2216) — a 'started' row is never subject to this TTL, see
    # `aclaim_hitl_resume`'s docstring. `agent_app._claim_hitl_resume_before_invocation`
    # claims immediately before invoking the graph, with nothing but one
    # more DB round trip (`astart_hitl_resume`) in between, so this only
    # needs to cover that gap plus a generous margin for transient slowness
    # — not a full turn's duration. Overridable per instance — tests use a
    # much shorter value to exercise expiry deterministically without a
    # real wall-clock wait.
    _HITL_CLAIM_TTL_SECONDS: float = 60.0

    def __init__(
        self,
        engine: AsyncEngine,
        *,
        prefix: str = "v2_",
        kpi: BaseKPIWriter | None = None,
        extra_msgpack_allowlist: Sequence[tuple[str, str]] = (),
        hitl_claim_ttl_seconds: float | None = None,
    ) -> None:
        # Pass the allowlist directly to the constructor.
        # with_msgpack_allowlist() is a no-op when the default serde starts with
        # allowed_msgpack_modules=True, because it returns self unchanged.
        #
        # `extra_msgpack_allowlist` is the capability typed-state opt-in
        # (#1973, RFC AGENT-CAPABILITY-RFC.md §5.2 spike rule): compose
        # `CapabilityRegistry.msgpack_allowlist()` in here at boot. The legacy
        # entry always stays.
        serde = JsonPlusSerializer(
            allowed_msgpack_modules=[
                *self._FRED_MSGPACK_ALLOWLIST,
                *extra_msgpack_allowlist,
            ]
        )
        super().__init__(serde=serde)
        self.store = AsyncBaseSqlStore(engine, prefix=prefix)
        metadata = MetaData()
        json_type = json_for_engine(engine)

        self.checkpoints_table = Table(
            self.store.prefixed("langgraph_checkpoint"),
            metadata,
            Column("thread_id", String, primary_key=True),
            Column("checkpoint_ns", String, primary_key=True, default=""),
            Column("checkpoint_id", String, primary_key=True),
            Column("parent_checkpoint_id", String, nullable=True),
            Column("checkpoint_type", String, nullable=False),
            Column("checkpoint_blob", LargeBinary, nullable=False),
            Column("metadata_json", json_type, nullable=False),
            Column(
                "created_at",
                DateTime(timezone=True),
                server_default=func.now(),
                nullable=False,
            ),
            keep_existing=True,
        )
        self.blobs_table = Table(
            self.store.prefixed("langgraph_checkpoint_blob"),
            metadata,
            Column("thread_id", String, primary_key=True),
            Column("checkpoint_ns", String, primary_key=True, default=""),
            Column("channel", String, primary_key=True),
            Column("version", String, primary_key=True),
            Column("value_type", String, nullable=False),
            Column("value_blob", LargeBinary, nullable=False),
            keep_existing=True,
        )
        self.writes_table = Table(
            self.store.prefixed("langgraph_checkpoint_write"),
            metadata,
            Column("thread_id", String, primary_key=True),
            Column("checkpoint_ns", String, primary_key=True, default=""),
            Column("checkpoint_id", String, primary_key=True),
            Column("task_id", String, primary_key=True),
            Column("idx", Integer, primary_key=True),
            Column("channel", String, nullable=False),
            Column("value_type", String, nullable=False),
            Column("value_blob", LargeBinary, nullable=False),
            Column("task_path", String, nullable=False, default=""),
            keep_existing=True,
        )
        # Side table giving each checkpoint thread an owner + age key.
        # Why it exists (CTRLP-12 / RFC §3.A): the checkpoint tables above are
        # keyed by thread_id only — no user, no age — so they can be neither
        # erased per-user nor swept by retention. This one row per thread makes
        # both possible (A6 idle sweep via last_activity_at; per-user erase via
        # user_id). It is a checkpoint-side table, so it self-inits with its
        # siblings via create_all — deliberately NOT alembic-tracked, exactly
        # like langgraph_checkpoint/_blob/_write (alembic env is scoped to
        # session_history only). Keyed by thread_id, so MEMORY-02's per-agent
        # checkpoint_ns split is orthogonal: many (thread_id, ns) checkpoints
        # simply refresh one owner row.
        self.thread_owner_table = Table(
            self.store.prefixed("checkpoint_thread_owner"),
            metadata,
            Column("thread_id", String, primary_key=True),
            Column("user_id", String, nullable=True),
            Column("team_id", String, nullable=True),
            Column(
                "created_at",
                DateTime(timezone=True),
                server_default=func.now(),
                nullable=False,
            ),
            Column(
                "last_activity_at",
                DateTime(timezone=True),
                server_default=func.now(),
                nullable=False,
            ),
            keep_existing=True,
        )
        # Atomic single-use claim for a HITL resume occurrence (#2216 P1 fix).
        # Deliberately NOT the langgraph_checkpoint_write table above: that
        # table is LangGraph-owned semantic storage (its rows are returned as
        # `pending_writes` and drive the pregel scratchpad/resume-map
        # matching); an artificial claim row there would show up as a
        # phantom pending write, corrupting `pending_write_count`
        # administration and risking interference with LangGraph's own
        # resume-matching internals. This is a side table, same doctrine as
        # `thread_owner_table` just above: self-inits via create_all,
        # deliberately not alembic-tracked, keyed by thread_id so a full
        # thread erasure removes it too (see `adelete_thread`).
        #
        # Key is (thread_id, checkpoint_ns, occurrence_key), stored in the
        # existing `interrupt_id` column. Pauses without an occurrence retain
        # their bare native id; tool pauses use a versioned fixed-length digest
        # of the native id and stable tool-call id. This keeps sibling claims
        # isolated without changing this self-initializing table's schema.
        # See RUNTIME-EXECUTION-CONTRACT.md §8.39 for the full identity model.
        #
        # `claim_token` fences every operation on a row: acquiring, starting,
        # consuming, and releasing all require `WHERE claim_token = :token`,
        # so a caller that has lost ownership (its claim was superseded) can
        # never affect the current owner's row — see `aclaim_hitl_resume`'s
        # docstring for the full claimed -> started -> consumed lifecycle
        # and exactly which properties it does and does not guarantee.
        self.hitl_claim_table = Table(
            self.store.prefixed("checkpoint_hitl_claim"),
            metadata,
            Column("thread_id", String, primary_key=True),
            Column("checkpoint_ns", String, primary_key=True, default=""),
            Column("interrupt_id", String, primary_key=True),
            Column("claim_token", String, nullable=False),
            Column("status", String, nullable=False),
            Column(
                "claimed_at",
                DateTime(timezone=True),
                nullable=False,
            ),
            keep_existing=True,
        )
        Index(
            f"{self.checkpoints_table.name}_thread_created_idx",
            self.checkpoints_table.c.thread_id,
            self.checkpoints_table.c.checkpoint_ns,
            self.checkpoints_table.c.created_at.desc(),
        )
        Index(
            f"{self.thread_owner_table.name}_user_idx",
            self.thread_owner_table.c.user_id,
        )
        Index(
            f"{self.thread_owner_table.name}_activity_idx",
            self.thread_owner_table.c.last_activity_at,
        )
        self._session_indexes = [
            Index(
                f"{table.name}_session_idx",
                self._session_id_expression(table.c.thread_id),
            ).ddl_if(dialect="postgresql")
            for table in (self.checkpoints_table, self.writes_table)
        ]
        self._metadata = metadata
        self._ddl_lock_id = advisory_lock_key(self.checkpoints_table.name)
        self.graph_resume_lock = GraphResumeLock(engine, self.checkpoints_table.name)
        self._tables_ready = False
        self._logger = logging.getLogger(__name__)
        self._kpi = kpi
        self._hitl_claim_ttl_seconds = (
            hitl_claim_ttl_seconds
            if hitl_claim_ttl_seconds is not None
            else self._HITL_CLAIM_TTL_SECONDS
        )

    @asynccontextmanager
    async def phase(self, phase_name: str):
        if self._kpi is None:
            yield
            return
        async with phase_timer(self._kpi, phase_name):
            yield

    @staticmethod
    def _session_id_expression(column: Any) -> Any:
        # Fixed literals let PostgreSQL match the expression index in generic plans.
        return func.split_part(column, literal_column("':'"), literal_column("1"))

    def _create_tables(self, connection: Connection) -> None:
        self._metadata.create_all(connection)
        if connection.dialect.name == "postgresql":
            # create_all skips indexes on tables that already exist.
            for index in self._session_indexes:
                index.create(connection, checkfirst=True)

    async def _ensure_tables(self) -> None:
        if self._tables_ready:
            return
        async with self.phase("v2_checkpoint_ensure_tables"):
            await run_ddl_with_advisory_lock(
                engine=self.store.engine,
                lock_key=self._ddl_lock_id,
                ddl_sync_fn=self._create_tables,
                logger=self._logger,
            )
        self._tables_ready = True

    def get_tuple(self, config: RunnableConfig) -> CheckpointTuple | None:  # type: ignore[override]
        raise _sync_checkpointer_error("get_tuple")

    async def aget_tuple(  # type: ignore[override]
        self, config: RunnableConfig, *, channels: Collection[str] | None = None
    ) -> CheckpointTuple | None:
        """Read a checkpoint, with an optional projection for context inspection."""
        async with self.phase("v2_checkpoint_get_tuple"):
            await self._ensure_tables()
            configurable = _configurable(config)
            thread_id = str(configurable["thread_id"])
            checkpoint_ns = str(configurable.get("checkpoint_ns", ""))
            explicit_checkpoint_id = get_checkpoint_id(config)

            async with self.store.begin() as conn:
                row = None
                if explicit_checkpoint_id:
                    result = await conn.execute(
                        select(self.checkpoints_table).where(
                            and_(
                                self.checkpoints_table.c.thread_id == thread_id,
                                self.checkpoints_table.c.checkpoint_ns == checkpoint_ns,
                                self.checkpoints_table.c.checkpoint_id
                                == str(explicit_checkpoint_id),
                            )
                        )
                    )
                    row = result.fetchone()
                else:
                    result = await conn.execute(
                        select(self.checkpoints_table)
                        .where(
                            and_(
                                self.checkpoints_table.c.thread_id == thread_id,
                                self.checkpoints_table.c.checkpoint_ns == checkpoint_ns,
                            )
                        )
                        .order_by(
                            desc(self.checkpoints_table.c.created_at),
                            desc(self.checkpoints_table.c.checkpoint_id),
                        )
                        .limit(1)
                    )
                    row = result.fetchone()

                if row is None:
                    return None

                checkpoint_id = str(row.checkpoint_id)
                checkpoint = cast(
                    Checkpoint,
                    self.serde.loads_typed(
                        (row.checkpoint_type, bytes(row.checkpoint_blob))
                    ),
                )
                channel_versions = checkpoint.get("channel_versions", {})
                if channels is not None:
                    channel_versions = {
                        key: version
                        for key, version in channel_versions.items()
                        if key in channels
                    }
                channel_rows = await self._load_channel_rows(
                    conn,
                    thread_id=thread_id,
                    checkpoint_ns=checkpoint_ns,
                    channel_versions=channel_versions,
                )
                writes = self.writes_table.c
                writes_query = select(self.writes_table).where(
                    writes.thread_id == thread_id,
                    writes.checkpoint_ns == checkpoint_ns,
                    writes.checkpoint_id == checkpoint_id,
                )
                if channels is not None:
                    writes_query = writes_query.where(writes.channel == "__interrupt__")
                writes_result = await conn.execute(
                    writes_query.order_by(writes.task_path, writes.task_id, writes.idx)
                )
                writes_rows = writes_result.fetchall()

            channel_values = (
                self._decode_channel_values(channel_rows)
                if channels is None
                else await asyncio.to_thread(self._decode_channel_values, channel_rows)
            )
            resolved_config = (
                config
                if explicit_checkpoint_id
                else _make_config(
                    thread_id=thread_id,
                    checkpoint_ns=checkpoint_ns,
                    checkpoint_id=checkpoint_id,
                )
            )
            parent_config: RunnableConfig | None = None
            if row.parent_checkpoint_id:
                parent_config = _make_config(
                    thread_id=thread_id,
                    checkpoint_ns=checkpoint_ns,
                    checkpoint_id=str(row.parent_checkpoint_id),
                )
            pending_writes = [
                (
                    str(write_row.task_id),
                    str(write_row.channel),
                    self.serde.loads_typed(
                        (str(write_row.value_type), bytes(write_row.value_blob))
                    ),
                )
                for write_row in writes_rows
            ]
            return CheckpointTuple(
                config=resolved_config,
                checkpoint={**checkpoint, "channel_values": channel_values},
                metadata=cast(CheckpointMetadata, dict(row.metadata_json or {})),
                parent_config=parent_config,
                pending_writes=pending_writes,
            )

    def list(
        self,
        config: RunnableConfig | None = None,
        *,
        filter=None,
        before: RunnableConfig | None = None,
        limit=None,
    ) -> Iterator[CheckpointTuple]:  # type: ignore[override]
        raise _sync_checkpointer_error("list")

    async def aload_message_history(
        self, snapshot: CheckpointTuple
    ) -> DeltaChannelHistory:
        """Read only the message deltas on the selected checkpoint's lineage."""
        configurable = _configurable(snapshot.config)
        thread = str(configurable["thread_id"])
        namespace = str(configurable.get("checkpoint_ns", ""))
        parent = (
            get_checkpoint_id(snapshot.parent_config)
            if snapshot.parent_config
            else None
        )
        c, b, w = self.checkpoints_table.c, self.blobs_table.c, self.writes_table.c
        scope = (c.thread_id == thread, c.checkpoint_ns == namespace)
        write_batches: list[list[tuple[str, str, Any]]] = []
        history: DeltaChannelHistory = {"writes": []}
        channel = "messages"
        while parent is not None:
            lineage = (
                select(
                    c.checkpoint_id,
                    c.parent_checkpoint_id,
                    c.checkpoint_type,
                    c.checkpoint_blob,
                    literal(1).label("depth"),
                )
                .where(*scope, c.checkpoint_id == parent)
                .cte(recursive=True)
            )
            lineage = lineage.union_all(
                select(
                    c.checkpoint_id,
                    c.parent_checkpoint_id,
                    c.checkpoint_type,
                    c.checkpoint_blob,
                    lineage.c.depth + 1,
                ).where(
                    *scope,
                    c.checkpoint_id == lineage.c.parent_checkpoint_id,
                    lineage.c.depth < 64,
                )
            )

            async with self.store.begin() as conn:
                rows = (
                    await conn.execute(select(lineage).order_by(lineage.c.depth))
                ).all()
                if not rows:
                    break
                parent = rows[-1].parent_checkpoint_id
                versions = await asyncio.to_thread(
                    lambda: [
                        self.serde.loads_typed(
                            (row.checkpoint_type, bytes(row.checkpoint_blob))
                        )["channel_versions"].get(channel)
                        for row in rows
                    ]
                )
                version_depths: dict[str, int] = {}
                for row, version in zip(rows, versions, strict=True):
                    if version is not None:
                        version_depths.setdefault(str(version), row.depth)
                seed = None
                if version_depths:
                    depth = case(version_depths, value=b.version).label("depth")
                    seed = (
                        await conn.execute(
                            select(b.value_type, b.value_blob, depth)
                            .where(
                                b.thread_id == thread,
                                b.checkpoint_ns == namespace,
                                b.channel == channel,
                                b.value_type != "empty",
                                b.version.in_(version_depths),
                            )
                            .order_by(depth)
                            .limit(1)
                        )
                    ).first()
                included = rows if seed is None else rows[: seed.depth]
                depths = {row.checkpoint_id: row.depth for row in included}
                writes = (
                    await conn.execute(
                        select(
                            w.checkpoint_id,
                            w.task_id,
                            w.value_type,
                            w.value_blob,
                        )
                        .where(
                            w.thread_id == thread,
                            w.checkpoint_ns == namespace,
                            w.channel == channel,
                            w.checkpoint_id.in_(depths),
                        )
                        .order_by(w.task_path, w.task_id, w.idx)
                    )
                ).all()

            def decode() -> list[tuple[str, str, Any]]:
                return [
                    (
                        row.task_id,
                        channel,
                        self.serde.loads_typed((row.value_type, bytes(row.value_blob))),
                    )
                    for row in sorted(
                        writes, key=lambda row: -depths[row.checkpoint_id]
                    )
                ]

            write_batches.append(await asyncio.to_thread(decode))
            if seed is not None:
                history["seed"] = await asyncio.to_thread(
                    self.serde.loads_typed, (seed.value_type, bytes(seed.value_blob))
                )
                break
        history["writes"] = [
            write for batch in reversed(write_batches) for write in batch
        ]
        return history

    async def alist(
        self,
        config: RunnableConfig | None = None,
        *,
        filter=None,
        before: RunnableConfig | None = None,
        limit=None,
    ) -> AsyncIterator[CheckpointTuple]:  # type: ignore[override]
        items = await self._collect_list(
            config, filter=filter, before=before, limit=limit
        )
        for item in items:
            yield item

    async def _collect_list(
        self,
        config: RunnableConfig | None,
        *,
        filter: dict[str, Any] | None = None,
        before: RunnableConfig | None = None,
        limit: int | None = None,
    ) -> list[CheckpointTuple]:
        async with self.phase("v2_checkpoint_list"):
            await self._ensure_tables()
            conditions: list[Any] = []
            if config is not None:
                cfg = _configurable(config)
                conditions.append(
                    self.checkpoints_table.c.thread_id == str(cfg["thread_id"])
                )
                checkpoint_ns = cfg.get("checkpoint_ns")
                if checkpoint_ns is not None:
                    conditions.append(
                        self.checkpoints_table.c.checkpoint_ns == str(checkpoint_ns)
                    )
            before_checkpoint_id = (
                get_checkpoint_id(before) if before is not None else None
            )
            before_created_at = None
            if before is not None and before_checkpoint_id and config is not None:
                before_tuple = await self.aget_tuple(before)
                if before_tuple is not None:
                    # Re-read the exact row timestamp for ordering.
                    async with self.store.begin() as conn:
                        res = await conn.execute(
                            select(self.checkpoints_table.c.created_at).where(
                                and_(
                                    self.checkpoints_table.c.thread_id
                                    == str(_configurable(before)["thread_id"]),
                                    self.checkpoints_table.c.checkpoint_ns
                                    == str(
                                        _configurable(before).get("checkpoint_ns", "")
                                    ),
                                    self.checkpoints_table.c.checkpoint_id
                                    == str(before_checkpoint_id),
                                )
                            )
                        )
                        ts_row = res.fetchone()
                        before_created_at = ts_row[0] if ts_row else None

            async with self.store.begin() as conn:
                stmt = select(self.checkpoints_table)
                if conditions:
                    stmt = stmt.where(and_(*conditions))
                if before_created_at is not None:
                    stmt = stmt.where(
                        self.checkpoints_table.c.created_at < before_created_at
                    )
                stmt = stmt.order_by(
                    desc(self.checkpoints_table.c.created_at),
                    desc(self.checkpoints_table.c.checkpoint_id),
                )
                if limit is not None:
                    stmt = stmt.limit(limit)
                rows = (await conn.execute(stmt)).fetchall()

            tuples: list[CheckpointTuple] = []
            for row in rows:
                candidate_config = _make_config(
                    thread_id=str(row.thread_id),
                    checkpoint_ns=str(row.checkpoint_ns),
                    checkpoint_id=str(row.checkpoint_id),
                )
                checkpoint_tuple = await self.aget_tuple(candidate_config)
                if checkpoint_tuple is None:
                    continue
                if filter and not all(
                    checkpoint_tuple.metadata.get(key) == value
                    for key, value in filter.items()
                ):
                    continue
                tuples.append(checkpoint_tuple)
            return tuples

    def put(
        self,
        config: RunnableConfig,
        checkpoint: Checkpoint,
        metadata: CheckpointMetadata,
        new_versions: Any,
    ):  # type: ignore[override]
        raise _sync_checkpointer_error("put")

    async def aget_turn_binding(self, thread_id: str) -> dict[str, Any]:
        await self._ensure_tables()
        checkpoints = self.checkpoints_table.c
        async with self.store.begin() as conn:
            metadata = await conn.scalar(
                select(checkpoints.metadata_json)
                .where(
                    checkpoints.thread_id == thread_id, checkpoints.checkpoint_ns == ""
                )
                .order_by(desc(checkpoints.created_at), desc(checkpoints.checkpoint_id))
                .limit(1)
            )
        return (metadata or {}).get(TURN_BINDING_KEY) or {}

    async def _lock_maintenance_head(
        self,
        conn: AsyncConnection,
        thread_id: str,
        checkpoint_ns: str,
        expected_head: str,
        *,
        nowait: bool = True,
    ) -> ColumnElement[datetime]:
        """Serialize maintenance on the observed row, then check the current head."""
        table = self.checkpoints_table.c
        scope = (table.thread_id == thread_id, table.checkpoint_ns == checkpoint_ns)
        expected = (*scope, table.checkpoint_id == expected_head)
        try:
            locked = await conn.scalar(
                select(table.checkpoint_id)
                .where(*expected)
                .with_for_update(nowait=nowait)
            )
        except DBAPIError as exc:
            if getattr(exc.orig, "sqlstate", None) == "55P03":
                raise CheckpointHeadChanged() from exc
            raise
        latest = await conn.scalar(
            select(table.checkpoint_id)
            .where(*scope)
            .order_by(desc(table.created_at), desc(table.checkpoint_id))
            .limit(1)
        )
        if locked is None or latest != expected_head:
            raise CheckpointHeadChanged()
        # Preserve the database timestamp representation, including SQLite's precision.
        return select(table.created_at).where(*expected).scalar_subquery()

    async def aput(
        self,
        config: RunnableConfig,
        checkpoint: Checkpoint,
        metadata: CheckpointMetadata,
        new_versions: Any,
        *,
        expected_head: str | None = None,
        write_maintenance_receipt: Callable[[AsyncConnection], Awaitable[None]]
        | None = None,
    ):  # type: ignore[override]
        async with self.phase("v2_checkpoint_put"):
            await self._ensure_tables()
            c = checkpoint.copy()
            configurable = _configurable(config)
            thread_id = str(configurable["thread_id"])
            checkpoint_ns = str(configurable.get("checkpoint_ns", ""))
            checkpoint_id = str(checkpoint["id"])
            values = cast(dict[str, Any], c.pop("channel_values", {}))
            metadata_json = dict(get_checkpoint_metadata(config, metadata))
            observation = active_checkpoint_write.get()
            if (
                observation is not None
                and observation.thread_id == thread_id
                and not checkpoint_ns
                and observation.exchange_id is not None
            ):
                metadata_json[TURN_BINDING_KEY] = {
                    "exchange_id": observation.exchange_id,
                    "target_options": observation.target_options,
                }
            pool_wait_start = time.monotonic()
            async with self.store.begin() as conn:
                pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
                sql_start = time.monotonic()
                if not await _can_write_checkpoint(conn, thread_id):
                    if expected_head is not None:
                        raise CheckpointHeadChanged()
                    return _make_config(
                        thread_id=thread_id,
                        checkpoint_ns=checkpoint_ns,
                        checkpoint_id=checkpoint_id,
                    )
                parent_created_at = None
                if expected_head is not None:
                    if checkpoint_id <= expected_head:
                        raise CheckpointHeadChanged()
                    # A concurrent chat checkpoint must take precedence over maintenance.
                    parent_created_at = await self._lock_maintenance_head(
                        conn, thread_id, checkpoint_ns, expected_head
                    )
                parent_id = configurable.get("checkpoint_id")
                graph_parent = configurable.get(GRAPH_INPUT_PARENT_KEY)
                if (
                    expected_head is None
                    and not checkpoint_ns
                    and metadata.get("source") == "input"
                    and isinstance(graph_parent, str)
                ):
                    if parent_id != graph_parent:
                        raise GraphInputHeadChanged(
                            "The graph context changed while starting the turn."
                        )
                    try:
                        await self._lock_maintenance_head(
                            conn, thread_id, checkpoint_ns, graph_parent, nowait=False
                        )
                    except CheckpointHeadChanged as exc:
                        raise GraphInputHeadChanged(
                            "The graph context changed while starting the turn."
                        ) from exc
                elif (
                    parent_id is not None
                    and expected_head is None
                    and not checkpoint_ns
                    and conn.dialect.name == "postgresql"
                    and active_managed_checkpoint_session.get() is not None
                ):
                    # A normal child insert participates in the same lock as maintenance.
                    root = self.checkpoints_table.c
                    parent_id = func.coalesce(
                        select(root.checkpoint_id)
                        .where(
                            root.thread_id == thread_id,
                            root.checkpoint_ns == "",
                            root.checkpoint_id == parent_id,
                        )
                        .with_for_update(read=True, key_share=True)
                        .scalar_subquery(),
                        parent_id,
                    )
                for channel, version in new_versions.items():
                    stored_type, stored_blob = (
                        self.serde.dumps_typed(values[channel])
                        if channel in values
                        else ("empty", b"")
                    )
                    await self.store.upsert(
                        conn,
                        self.blobs_table,
                        values={
                            "thread_id": thread_id,
                            "checkpoint_ns": checkpoint_ns,
                            "channel": str(channel),
                            "version": str(version),
                            "value_type": str(stored_type),
                            "value_blob": stored_blob,
                        },
                        pk_cols=["thread_id", "checkpoint_ns", "channel", "version"],
                    )
                checkpoint_type, checkpoint_blob = self.serde.dumps_typed(c)
                await self.store.upsert(
                    conn,
                    self.checkpoints_table,
                    values={
                        "thread_id": thread_id,
                        "checkpoint_ns": checkpoint_ns,
                        "checkpoint_id": checkpoint_id,
                        "parent_checkpoint_id": parent_id,
                        "checkpoint_type": str(checkpoint_type),
                        "checkpoint_blob": checkpoint_blob,
                        "metadata_json": metadata_json,
                        **(
                            {"created_at": parent_created_at}
                            if parent_created_at is not None
                            else {}
                        ),
                    },
                    pk_cols=["thread_id", "checkpoint_ns", "checkpoint_id"],
                )
                if write_maintenance_receipt is not None:
                    await write_maintenance_receipt(conn)
                record_persist_metrics(
                    self._kpi,
                    store="checkpoint",
                    op="put",
                    pool_wait_ms=pool_wait_ms,
                    sql_ms=(time.monotonic() - sql_start) * 1000.0,
                )
            if (
                observation is not None
                and observation.thread_id == thread_id
                and not checkpoint_ns
            ):
                observation.checkpoint_id = checkpoint_id
                if any(
                    channel in new_versions and values.get(channel)
                    for channel in (
                        REACT_CONTEXT_SUMMARY_CHANNEL,
                        DEEP_CONTEXT_SUMMARY_CHANNEL,
                    )
                ):
                    observation.context_compacted = True
                if (
                    observation.track_graph_summary
                    and GRAPH_CONTEXT_SUMMARY_CHANNEL in new_versions
                ):
                    summary = values.get(GRAPH_CONTEXT_SUMMARY_CHANNEL)
                    if summary and summary != observation.graph_summary:
                        observation.context_compacted = True
                    observation.graph_summary = summary
            # Best-effort owner/age index write — see _record_thread_owner.
            # MUST run after the checkpoint transaction commits (its own tx) and
            # MUST NEVER raise: a failed owner write cannot fail a user's turn.
            await self._record_thread_owner(configurable)
            return _make_config(
                thread_id=thread_id,
                checkpoint_ns=checkpoint_ns,
                checkpoint_id=checkpoint_id,
            )

    def put_writes(
        self,
        config: RunnableConfig,
        writes: Any,
        task_id: str,
        task_path: str = "",
    ):  # type: ignore[override]
        raise _sync_checkpointer_error("put_writes")

    async def aput_writes(
        self,
        config: RunnableConfig,
        writes: Any,
        task_id: str,
        task_path: str = "",
    ):  # type: ignore[override]
        async with self.phase("v2_checkpoint_put_writes"):
            await self._ensure_tables()
            configurable = _configurable(config)
            thread_id = str(configurable["thread_id"])
            checkpoint_ns = str(configurable.get("checkpoint_ns", ""))
            checkpoint_id = str(configurable["checkpoint_id"])
            pool_wait_start = time.monotonic()
            async with self.store.begin() as conn:
                pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
                sql_start = time.monotonic()
                if not await _can_write_checkpoint(conn, thread_id):
                    return
                for idx, (channel, value) in enumerate(writes):
                    write_idx = WRITES_IDX_MAP.get(channel, idx)
                    value_type, value_blob = self.serde.dumps_typed(value)
                    await self.store.upsert(
                        conn,
                        self.writes_table,
                        values={
                            "thread_id": thread_id,
                            "checkpoint_ns": checkpoint_ns,
                            "checkpoint_id": checkpoint_id,
                            "task_id": task_id,
                            "idx": int(write_idx),
                            "channel": str(channel),
                            "value_type": str(value_type),
                            "value_blob": value_blob,
                            "task_path": task_path,
                        },
                        pk_cols=[
                            "thread_id",
                            "checkpoint_ns",
                            "checkpoint_id",
                            "task_id",
                            "idx",
                        ],
                    )
                record_persist_metrics(
                    self._kpi,
                    store="checkpoint",
                    op="put_writes",
                    pool_wait_ms=pool_wait_ms,
                    sql_ms=(time.monotonic() - sql_start) * 1000.0,
                )

    # Claim lifecycle states (#2216). See `aclaim_hitl_resume`'s docstring
    # for the full state machine and exactly which properties each
    # transition guarantees.
    _HITL_CLAIM_CLAIMED = "claimed"
    _HITL_CLAIM_STARTED = "started"
    _HITL_CLAIM_CONSUMED = "consumed"

    def _hitl_claim_insert(self, dialect: str):
        if dialect == "postgresql":
            return pg_insert(self.hitl_claim_table)
        if dialect == "sqlite":
            return sqlite_insert(self.hitl_claim_table)
        raise ValueError(f"Unsupported dialect for HITL claim: {dialect}")

    async def _db_now(self, conn: AsyncConnection) -> datetime:
        """
        Read the DATABASE's own current time, not this process's system
        clock (#2216 item 6). `aclaim_hitl_resume`'s staleness check
        compares `claimed_at` against a value derived from this — using the
        local clock instead would let skew between fred-agents replicas
        (each with its own idea of "now") incorrectly steal or fail to
        steal a lease. One extra round trip, in the SAME transaction as the
        claim write that follows, keeps both values sourced from one
        authoritative clock: the single database all replicas share.

        SQLite-specific branch: plain `func.now()` compiles to
        `CURRENT_TIMESTAMP`, which SQLite only resolves to whole-second
        precision — too coarse to exercise a sub-second TTL deterministically
        in tests, and needlessly imprecise for the default TTL too.
        `strftime('%Y-%m-%d %H:%M:%f', 'now')` gets millisecond resolution.
        Postgres's `now()` is already microsecond-precision.
        """
        if conn.dialect.name == "sqlite":
            raw = (
                await conn.execute(select(func.strftime("%Y-%m-%d %H:%M:%f", "now")))
            ).scalar_one()
            return datetime.strptime(raw, "%Y-%m-%d %H:%M:%S.%f").replace(
                tzinfo=timezone.utc
            )
        return (await conn.execute(select(func.now()))).scalar_one()

    async def aget_hitl_resume_state(
        self,
        *,
        thread_id: str,
        checkpoint_ns: str,
        occurrences: frozenset[tuple[str, str]],
    ) -> tuple[list[tuple[str, str, Any]], frozenset[tuple[str, str]]] | None:
        """Read only the latest interrupts and blocking claims, without channel blobs."""
        await self._ensure_tables()
        keys = {_hitl_claim_key(*identity): identity for identity in occurrences}
        async with self.store.begin() as conn:
            checkpoint_id = (
                await conn.execute(
                    select(self.checkpoints_table.c.checkpoint_id)
                    .where(
                        self.checkpoints_table.c.thread_id == thread_id,
                        self.checkpoints_table.c.checkpoint_ns == checkpoint_ns,
                    )
                    .order_by(
                        self.checkpoints_table.c.created_at.desc(),
                        self.checkpoints_table.c.checkpoint_id.desc(),
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()
            if checkpoint_id is None:
                return None
            rows = (
                await conn.execute(
                    select(self.writes_table).where(
                        self.writes_table.c.thread_id == thread_id,
                        self.writes_table.c.checkpoint_ns == checkpoint_ns,
                        self.writes_table.c.checkpoint_id == checkpoint_id,
                        self.writes_table.c.channel == "__interrupt__",
                    )
                )
            ).all()
            now = await self._db_now(conn)
            cutoff = now - timedelta(seconds=self._hitl_claim_ttl_seconds)
            blocked_keys = (
                (
                    await conn.execute(
                        select(self.hitl_claim_table.c.interrupt_id).where(
                            self.hitl_claim_table.c.thread_id == thread_id,
                            self.hitl_claim_table.c.checkpoint_ns == checkpoint_ns,
                            self.hitl_claim_table.c.interrupt_id.in_(keys),
                            or_(
                                self.hitl_claim_table.c.status
                                != self._HITL_CLAIM_CLAIMED,
                                self.hitl_claim_table.c.claimed_at >= cutoff,
                            ),
                        )
                    )
                )
                .scalars()
                .all()
            )
        writes = [
            (
                str(row.task_id),
                str(row.channel),
                self.serde.loads_typed((str(row.value_type), bytes(row.value_blob))),
            )
            for row in rows
        ]
        return writes, frozenset(keys[key] for key in blocked_keys)

    async def aclaim_hitl_resume(
        self,
        *,
        thread_id: str,
        checkpoint_ns: str,
        interrupt_id: str,
        occurrence_id: str | None = None,
    ) -> str | None:
        """
        Atomically claim one HITL resume occurrence, returning an opaque
        `claim_token` on success (#2216).

        Why this exists:
        - a stale-response gate (`agent_app._validate_session_checkpoint_access`)
          proves a resume request's `interrupt_id` matches the currently
          pending interrupt, but two concurrent requests carrying that SAME
          valid id (a network retry, a double click, or a deliberate
          replay) would both pass that check — `Command(resume=...)` gives
          no mutual exclusion, and an in-process lock would not hold across
          fred-agents replicas
        - this claim is the durable, cross-replica arbiter: an
          `INSERT ... ON CONFLICT DO UPDATE ... WHERE <stale>` against
          `hitl_claim_table` has exactly one winner per (thread_id,
          checkpoint_ns, occurrence key) — every other caller gets `None`
          and must reject the request

        State machine — 'claimed' -> 'started' -> 'consumed':
        - this method mints a fresh `claim_token` and moves the row to
          'claimed'. The caller must then call `astart_hitl_resume` with
          that token, immediately before invoking the graph, to confirm
          ownership and move to 'started'.
        - ONLY a 'claimed' row past `self._hitl_claim_ttl_seconds` is
          eligible to be superseded here. A 'started' row is NEVER
          superseded by this method, regardless of age — a genuinely
          long-running turn is not stolen merely because wall-clock time
          passed. Superseding always mints a brand-new `claim_token`, so
          the old owner's token stops matching this row immediately: its
          later `astart_hitl_resume`/`arelease_hitl_resume` calls become
          no-ops (fenced by `WHERE claim_token = :token`), and it can
          neither act on nor accidentally release the new owner's claim.

        Guaranteed:
        - no two healthy callers can both hold a live claim (`claimed` or
          `started`) for the same occurrence at once
        - an abandoned 'claimed' row (setup failed or the owning process
          died before calling `astart_hitl_resume`) is recoverable after
          the TTL — the HITL dialog is not stuck forever
        - a 'started' row is held for the life of that invocation attempt,
          with no time-based reclaim

        Explicitly NOT guaranteed:
        - exactly-once EXTERNAL tool side effects once a row reaches
          'started' (mid-invocation). A 'started' row has no automatic
          recovery in this patch, for ANY of these real causes — not only
          "the process crashed":
            - pod/process crash
            - task cancellation (e.g. the ASGI request task is cancelled)
            - SSE/browser disconnect (the client goes away mid-stream)
            - `AbortController` cancellation from the frontend
            - cancellation landing after the graph invocation has started
              but before the claim is marked 'consumed'
          Every one of these leaves the occurrence permanently claimed:
          resuming that specific stuck dialog requires operational
          intervention today — concretely, purging or deleting the thread
          (`adelete_thread`, which also removes its `checkpoint_hitl_claim`
          rows) or direct database intervention. There is no in-app
          "unstick this dialog" surface in this patch; reload/rehydration
          and automatic recovery are tracked follow-up work, not solved
          here. Tool-level idempotency remains the caller's own
          responsibility for true crash-safety of side effects, same as any
          distributed system without a two-phase-commit external resource
          manager.

        Returns:
        - a fresh, opaque `claim_token` the first time (or first time after
          TTL expiry) this occurrence is claimed — pass it to
          `astart_hitl_resume` next.
        - `None` when a live claim already exists — the caller must treat
          this as "already being resumed" and reject the request.
        """
        await self._ensure_tables()
        claim_key = _hitl_claim_key(interrupt_id, occurrence_id)
        token = secrets.token_urlsafe(16)
        pool_wait_start = time.monotonic()
        async with self.store.begin() as conn:
            pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
            sql_start = time.monotonic()
            if not await _can_write_checkpoint(conn, thread_id):
                return None
            now = await self._db_now(conn)
            stale_cutoff = now - timedelta(seconds=self._hitl_claim_ttl_seconds)
            stmt = self._hitl_claim_insert(conn.dialect.name).values(
                thread_id=thread_id,
                checkpoint_ns=checkpoint_ns,
                interrupt_id=claim_key,
                claim_token=token,
                status=self._HITL_CLAIM_CLAIMED,
                claimed_at=now,
            )
            stmt = stmt.on_conflict_do_update(
                index_elements=["thread_id", "checkpoint_ns", "interrupt_id"],
                set_={
                    "claim_token": token,
                    "status": self._HITL_CLAIM_CLAIMED,
                    "claimed_at": now,
                },
                where=(
                    (self.hitl_claim_table.c.status == self._HITL_CLAIM_CLAIMED)
                    & (self.hitl_claim_table.c.claimed_at < stale_cutoff)
                ),
            ).returning(self.hitl_claim_table.c.claim_token)
            result = await conn.execute(stmt)
            row = result.first()
            record_persist_metrics(
                self._kpi,
                store="checkpoint",
                op="hitl_claim",
                pool_wait_ms=pool_wait_ms,
                sql_ms=(time.monotonic() - sql_start) * 1000.0,
            )
            return token if row is not None else None

    async def aclaim_hitl_resumes(
        self,
        *,
        thread_id: str,
        checkpoint_ns: str,
        occurrences: tuple[tuple[str, str], ...],
    ) -> str | None:
        """Claim every sibling occurrence in one transaction or claim none."""
        if len(occurrences) < 2 or len(set(occurrences)) != len(occurrences):
            raise ValueError("a batch claim requires distinct sibling occurrences")
        await self._ensure_tables()
        token = secrets.token_urlsafe(16)
        pool_wait_start = time.monotonic()
        pool_wait_ms = 0.0
        sql_start: float | None = None
        try:
            async with self.store.begin() as conn:
                pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
                sql_start = time.monotonic()
                if not await _can_write_checkpoint(conn, thread_id):
                    return None
                now = await self._db_now(conn)
                stale_cutoff = now - timedelta(seconds=self._hitl_claim_ttl_seconds)
                for interrupt_id, occurrence_id in occurrences:
                    stmt = self._hitl_claim_insert(conn.dialect.name).values(
                        thread_id=thread_id,
                        checkpoint_ns=checkpoint_ns,
                        interrupt_id=_hitl_claim_key(interrupt_id, occurrence_id),
                        claim_token=token,
                        status=self._HITL_CLAIM_CLAIMED,
                        claimed_at=now,
                    )
                    stmt = stmt.on_conflict_do_update(
                        index_elements=["thread_id", "checkpoint_ns", "interrupt_id"],
                        set_={
                            "claim_token": token,
                            "status": self._HITL_CLAIM_CLAIMED,
                            "claimed_at": now,
                        },
                        where=(
                            (self.hitl_claim_table.c.status == self._HITL_CLAIM_CLAIMED)
                            & (self.hitl_claim_table.c.claimed_at < stale_cutoff)
                        ),
                    ).returning(self.hitl_claim_table.c.claim_token)
                    if (await conn.execute(stmt)).first() is None:
                        raise _BatchClaimUnavailable
        except _BatchClaimUnavailable:
            return None
        finally:
            if sql_start is not None:
                record_persist_metrics(
                    self._kpi,
                    store="checkpoint",
                    op="hitl_claim",
                    pool_wait_ms=pool_wait_ms,
                    sql_ms=(time.monotonic() - sql_start) * 1000.0,
                )
        return token

    async def astart_hitl_resumes(
        self,
        *,
        thread_id: str,
        checkpoint_ns: str,
        occurrences: tuple[tuple[str, str], ...],
        claim_token: str,
    ) -> bool:
        """Start every claimed sibling atomically before invoking the graph."""
        pool_wait_start = time.monotonic()
        pool_wait_ms = 0.0
        sql_start: float | None = None
        try:
            async with self.store.begin() as conn:
                pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
                sql_start = time.monotonic()
                for interrupt_id, occurrence_id in occurrences:
                    result = await conn.execute(
                        update(self.hitl_claim_table)
                        .where(
                            and_(
                                self.hitl_claim_table.c.thread_id == thread_id,
                                self.hitl_claim_table.c.checkpoint_ns == checkpoint_ns,
                                self.hitl_claim_table.c.interrupt_id
                                == _hitl_claim_key(interrupt_id, occurrence_id),
                                self.hitl_claim_table.c.claim_token == claim_token,
                                self.hitl_claim_table.c.status
                                == self._HITL_CLAIM_CLAIMED,
                            )
                        )
                        .values(status=self._HITL_CLAIM_STARTED)
                    )
                    if (result.rowcount or 0) != 1:
                        raise _BatchClaimUnavailable
        except _BatchClaimUnavailable:
            return False
        finally:
            if sql_start is not None:
                record_persist_metrics(
                    self._kpi,
                    store="checkpoint",
                    op="hitl_claim_start",
                    pool_wait_ms=pool_wait_ms,
                    sql_ms=(time.monotonic() - sql_start) * 1000.0,
                )
        return True

    async def astart_hitl_resume(
        self,
        *,
        thread_id: str,
        checkpoint_ns: str,
        interrupt_id: str,
        claim_token: str,
        occurrence_id: str | None = None,
    ) -> bool:
        """
        Confirm the caller still owns a 'claimed' occurrence and move it to
        'started', immediately before invoking the graph (#2216).

        Fenced by `claim_token`: an `UPDATE ... WHERE claim_token = :token
        AND status = 'claimed'`. Returns `False` (0 rows matched) if this
        token no longer owns the row — either it was never the owner, or
        `aclaim_hitl_resume` superseded it after the TTL expired. The
        caller MUST NOT invoke the graph when this returns `False`.

        Once 'started', `aclaim_hitl_resume` will never supersede this row
        again regardless of elapsed time (see its docstring) — this is the
        transition that makes a long-running turn immune to lease expiry.
        """
        await self._ensure_tables()
        claim_key = _hitl_claim_key(interrupt_id, occurrence_id)
        pool_wait_start = time.monotonic()
        async with self.store.begin() as conn:
            pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
            sql_start = time.monotonic()
            result = await conn.execute(
                update(self.hitl_claim_table)
                .where(
                    and_(
                        self.hitl_claim_table.c.thread_id == thread_id,
                        self.hitl_claim_table.c.checkpoint_ns == checkpoint_ns,
                        self.hitl_claim_table.c.interrupt_id == claim_key,
                        self.hitl_claim_table.c.claim_token == claim_token,
                        self.hitl_claim_table.c.status == self._HITL_CLAIM_CLAIMED,
                    )
                )
                .values(status=self._HITL_CLAIM_STARTED)
            )
            record_persist_metrics(
                self._kpi,
                store="checkpoint",
                op="hitl_claim_start",
                pool_wait_ms=pool_wait_ms,
                sql_ms=(time.monotonic() - sql_start) * 1000.0,
            )
            return (result.rowcount or 0) > 0

    async def aconsume_hitl_resume(
        self,
        *,
        thread_id: str,
        checkpoint_ns: str,
        interrupt_id: str,
        claim_token: str,
        occurrence_id: str | None = None,
    ) -> None:
        """
        Mark a 'started' occurrence terminally 'consumed' after a
        successful turn (#2216). Best-effort, purely for observability/audit
        — 'started' alone already permanently blocks any future duplicate
        resume of this occurrence (see `aclaim_hitl_resume`'s docstring),
        so a failed call here does not reopen the invariant. Fenced by
        `claim_token`, same as every other claim operation. Never raises.
        """
        claim_key = _hitl_claim_key(interrupt_id, occurrence_id)
        try:
            await self._ensure_tables()
            async with self.store.begin() as conn:
                await conn.execute(
                    update(self.hitl_claim_table)
                    .where(
                        and_(
                            self.hitl_claim_table.c.thread_id == thread_id,
                            self.hitl_claim_table.c.checkpoint_ns == checkpoint_ns,
                            self.hitl_claim_table.c.interrupt_id == claim_key,
                            self.hitl_claim_table.c.claim_token == claim_token,
                        )
                    )
                    .values(status=self._HITL_CLAIM_CONSUMED)
                )
        except Exception:
            self._logger.warning(
                "hitl_claim consume failed (best-effort, audit only)",
                exc_info=True,
            )

    async def arelease_hitl_resume(
        self,
        *,
        thread_id: str,
        checkpoint_ns: str,
        interrupt_id: str,
        claim_token: str,
        occurrence_id: str | None = None,
    ) -> None:
        """
        Best-effort release of a still-'claimed' (pre-start) occurrence,
        fenced by `claim_token` so a stale/superseded owner can never
        delete a newer owner's row. Never releases a 'started' row — once
        execution has actually begun, tool side effects may already have
        happened, and there is deliberately no automatic recovery for that
        case in this patch (see `aclaim_hitl_resume`'s docstring). Never
        raises — a failed release just means the claim expires via the
        normal TTL instead of being freed immediately.
        """
        claim_key = _hitl_claim_key(interrupt_id, occurrence_id)
        try:
            await self._ensure_tables()
            async with self.store.begin() as conn:
                await conn.execute(
                    delete(self.hitl_claim_table).where(
                        and_(
                            self.hitl_claim_table.c.thread_id == thread_id,
                            self.hitl_claim_table.c.checkpoint_ns == checkpoint_ns,
                            self.hitl_claim_table.c.interrupt_id == claim_key,
                            self.hitl_claim_table.c.claim_token == claim_token,
                            self.hitl_claim_table.c.status == self._HITL_CLAIM_CLAIMED,
                        )
                    )
                )
        except Exception:
            self._logger.warning(
                "hitl_claim release failed (best-effort); claim will expire "
                "via TTL instead",
                exc_info=True,
            )

    def delete_thread(self, thread_id: str) -> None:  # type: ignore[override]
        raise _sync_checkpointer_error("delete_thread")

    def session_threads(self, column: Any, session_id: str, derived_prefix: str) -> Any:
        """
        SQL filter on `column` for a session's thread and every thread derived
        from it (ids starting with `derived_prefix`, e.g. LangGraph-native
        graph threads — `graph_thread_prefix`).
        """
        if (
            self.store.engine.dialect.name == "postgresql"
            and ":" not in session_id
            and derived_prefix == f"{session_id}:"
        ):
            return self._session_id_expression(column) == session_id
        escaped = (
            derived_prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        )
        return (column == session_id) | column.like(f"{escaped}%", escape="\\")

    async def session_thread_owners(
        self, session_id: str, *, derived_prefix: str
    ) -> dict[str, str | None]:
        """Recorded owner of each existing thread of a session (`session_threads`)."""
        await self._ensure_tables()
        owner = self.thread_owner_table.c
        async with self.store.begin() as conn:
            threads = [
                str(row[0])
                for row in (
                    await conn.execute(
                        self._session_content_threads(session_id, derived_prefix)
                    )
                ).fetchall()
            ]
            if not threads:
                return {}
            rows = (
                await conn.execute(
                    select(owner.thread_id, owner.user_id).where(
                        owner.thread_id.in_(threads)
                    )
                )
            ).fetchall()
        recorded = {str(row[0]): row[1] for row in rows}
        return {
            thread: (
                str(recorded[thread]) if recorded.get(thread) is not None else None
            )
            for thread in threads
        }

    async def adelete_session_threads(
        self, session_id: str, *, derived_prefix: str
    ) -> int:
        """Delete a session's threads (`session_threads`); returns the checkpoint count."""
        await self._ensure_tables()
        async with self.store.begin() as conn:
            rows = (
                await conn.execute(
                    self._session_content_threads(session_id, derived_prefix)
                )
            ).fetchall()
        deleted = 0
        for thread_id in {session_id, *(str(row[0]) for row in rows)}:
            deleted += await self.adelete_thread(thread_id)
        return deleted

    def _session_content_threads(self, session_id: str, derived_prefix: str):
        checkpoint = self.checkpoints_table.c.thread_id
        write = self.writes_table.c.thread_id
        return (
            select(checkpoint)
            .where(self.session_threads(checkpoint, session_id, derived_prefix))
            .union(
                select(write).where(
                    self.session_threads(write, session_id, derived_prefix)
                )
            )
        )

    async def adelete_thread(self, thread_id: str) -> int:  # type: ignore[override]
        """
        Delete all checkpoint rows for one thread and return the checkpoint count.

        Why this exists:
        - Callers erasing a conversation (CTRLP-12) need an honest deleted-row
          count for their receipt, matching the sibling history-store delete
          which already returns one. Before this, callers had no way to know
          how much was actually purged.
        - The returned count is the number of rows removed from
          `checkpoints_table` (one row per turn) — the same unit the
          `/agents/checkpoints/{session_id}` listing endpoint reports elsewhere.
          `writes`/`blobs`/`thread_owner` rows are still purged but are
          implementation detail, not a separately meaningful count.
        """
        async with self.phase("v2_checkpoint_delete_thread"):
            await self._ensure_tables()
            async with self.store.begin() as conn:
                await conn.execute(
                    delete(self.writes_table).where(
                        self.writes_table.c.thread_id == thread_id
                    )
                )
                result = await conn.execute(
                    delete(self.checkpoints_table).where(
                        self.checkpoints_table.c.thread_id == thread_id
                    )
                )
                await conn.execute(
                    delete(self.blobs_table).where(
                        self.blobs_table.c.thread_id == thread_id
                    )
                )
                # Keep the owner index truthful: a thread that no longer has a
                # checkpoint must not linger as an owner row (would resurrect in
                # per-user purge / idle sweep).
                await conn.execute(
                    delete(self.thread_owner_table).where(
                        self.thread_owner_table.c.thread_id == thread_id
                    )
                )
                # A live or expired HITL claim must not outlive the thread it
                # was minted for (#2216).
                await conn.execute(
                    delete(self.hitl_claim_table).where(
                        self.hitl_claim_table.c.thread_id == thread_id
                    )
                )
                return result.rowcount or 0

    # ------------------------- owner / age index (CTRLP-12 A4) -------------------------

    async def _record_thread_owner(self, configurable: dict[str, Any]) -> None:
        """
        Best-effort upsert of this thread's owner/age row. Called from ``aput``.

        Identity note (A4 design decision): at ``aput`` time the RunnableConfig's
        ``configurable`` carries only ``thread_id``/``checkpoint_ns``/``checkpoint_id``
        — user/team identity is NOT threaded into the checkpointer today (verified
        by grep of the graph/react invocation sites). So this write always records
        the **age key** (``last_activity_at``), which is all ``aput`` can know and
        is what the A6 idle sweep needs, and picks up ``user_id``/``team_id`` only
        if a caller has injected them under the ``__fred_user_id``/``__fred_team_id``
        keys (``__``-prefixed → excluded from persisted checkpoint metadata by
        LangGraph's ``get_checkpoint_metadata``, so identity is not duplicated into
        checkpoint blobs). Nothing injects them yet; the authoritative owner comes
        from :meth:`backfill_thread_owners_from_history`. Injecting at the
        invocation sites is a documented, optional follow-up (out of A4 scope).

        This never raises: a failed owner write must not fail the user's turn.
        """
        try:
            thread_id = str(configurable["thread_id"])
            user_id = configurable.get("__fred_user_id")
            team_id = configurable.get("__fred_team_id")
            async with self.store.begin() as conn:
                if not await _can_write_checkpoint(conn, thread_id):
                    return
                await self._upsert_owner(
                    conn,
                    thread_id=thread_id,
                    user_id=str(user_id) if user_id is not None else None,
                    team_id=str(team_id) if team_id is not None else None,
                    last_activity_at=func.now(),
                )
        except Exception:
            self._logger.warning(
                "checkpoint_thread_owner write skipped (best-effort); owner "
                "index may lag until the next backfill",
                exc_info=True,
            )

    async def _upsert_owner(
        self,
        conn: AsyncConnection,
        *,
        thread_id: str,
        user_id: str | None,
        team_id: str | None,
        last_activity_at: Any,
        created_at: Any | None = None,
    ) -> None:
        """
        Upsert exactly one owner row per thread (PK = thread_id).

        Merge rules on conflict:
        - ``last_activity_at`` moves forward only (portable ``GREATEST`` via CASE);
        - ``user_id``/``team_id`` fill from the new value but never overwrite a
          known owner with NULL (``COALESCE(new, existing)``);
        - ``created_at`` is insert-only (first-seen), never updated.
        """
        dialect = conn.dialect.name
        if dialect == "postgresql":
            insert_stmt = pg_insert(self.thread_owner_table)
        elif dialect == "sqlite":
            insert_stmt = sqlite_insert(self.thread_owner_table)
        else:
            raise ValueError(f"Unsupported dialect for owner upsert: {dialect}")

        values: dict[str, Any] = {
            "thread_id": thread_id,
            "user_id": user_id,
            "team_id": team_id,
            "last_activity_at": last_activity_at,
        }
        if created_at is not None:
            values["created_at"] = created_at
        stmt = insert_stmt.values(**values)

        owner = self.thread_owner_table.c
        stmt = stmt.on_conflict_do_update(
            index_elements=[owner.thread_id],
            set_={
                "user_id": func.coalesce(stmt.excluded.user_id, owner.user_id),
                "team_id": func.coalesce(stmt.excluded.team_id, owner.team_id),
                "last_activity_at": case(
                    (
                        stmt.excluded.last_activity_at > owner.last_activity_at,
                        stmt.excluded.last_activity_at,
                    ),
                    else_=owner.last_activity_at,
                ),
            },
        )
        await conn.execute(stmt)

    async def backfill_thread_owners_from_history(
        self, *, history_table_name: str = "session_history"
    ) -> int:
        """
        One-shot reconciliation: seed the owner index from ``session_history``.

        ``session_history`` is where identity is definitively known (user_id is
        part of its PK; team_id/timestamp are recorded per turn). One owner row
        per distinct ``session_id`` (== checkpoint ``thread_id``) is written, with
        ``created_at``=min(timestamp), ``last_activity_at``=max(timestamp). Safe to
        re-run: it coalesces owner identity and only advances ``last_activity_at``.

        Returns the number of distinct threads processed.
        """
        await self._ensure_tables()
        # Lightweight, read-only projection of the runtime-owned history table.
        history = Table(
            history_table_name,
            MetaData(),
            Column("session_id", String),
            Column("user_id", String),
            Column("team_id", String),
            Column("timestamp", DateTime(timezone=True)),
            keep_existing=True,
        )
        async with self.store.begin() as conn:
            rows = (
                await conn.execute(
                    select(
                        history.c.session_id,
                        func.min(history.c.user_id),
                        func.min(history.c.team_id),
                        func.min(history.c.timestamp),
                        func.max(history.c.timestamp),
                    ).group_by(history.c.session_id)
                )
            ).fetchall()
            for row in rows:
                await self._upsert_owner(
                    conn,
                    thread_id=str(row[0]),
                    user_id=(str(row[1]) if row[1] is not None else None),
                    team_id=(str(row[2]) if row[2] is not None else None),
                    last_activity_at=row[4],
                    created_at=row[3],
                )
        return len(rows)

    async def purge_threads_for_user(self, user_id: str) -> list[str]:
        """
        Erase every checkpoint thread owned by ``user_id`` (per-user erase / A6).

        Enumerates thread_ids from the owner index and calls the existing
        :meth:`adelete_thread` for each (which also drops the owner row). Returns
        the thread_ids purged.
        """
        await self._ensure_tables()
        async with self.store.begin() as conn:
            rows = (
                await conn.execute(
                    select(self.thread_owner_table.c.thread_id).where(
                        self.thread_owner_table.c.user_id == user_id
                    )
                )
            ).fetchall()
        thread_ids = [str(row[0]) for row in rows]
        for thread_id in thread_ids:
            await self.adelete_thread(thread_id)
        return thread_ids

    def get_next_version(self, current: str | None, channel: None) -> str:  # type: ignore[override]
        """
        Return a monotonic string channel version compatible with LangGraph 1.x.

        Why this override is required:
        - LangGraph now calls `checkpointer.get_next_version(...)` during write
          application.
        - Base implementation raises `NotImplementedError` when `current` is a
          string.
        - Fred stores checkpoint channel versions durably and can receive
          string-typed versions on resumed streams.
        """

        if current is None:
            current_v = 0
        elif isinstance(current, int):
            current_v = current
        else:
            try:
                current_v = int(str(current).split(".", 1)[0])
            except ValueError:
                current_v = 0
        next_v = current_v + 1
        # Keep lexical ordering stable while avoiding accidental collisions.
        return f"{next_v:032}.{secrets.token_hex(8)}"

    async def _load_channel_rows(
        self,
        conn,
        *,
        thread_id: str,
        checkpoint_ns: str,
        channel_versions: dict[str, Any],
    ) -> Sequence[Row[Any]]:
        if not channel_versions:
            return ()
        conditions = [
            and_(
                self.blobs_table.c.channel == str(channel),
                self.blobs_table.c.version == str(version),
            )
            for channel, version in channel_versions.items()
        ]
        result = await conn.execute(
            select(self.blobs_table).where(
                and_(
                    self.blobs_table.c.thread_id == thread_id,
                    self.blobs_table.c.checkpoint_ns == checkpoint_ns,
                    or_(*conditions),
                )
            )
        )
        return result.fetchall()

    def _decode_channel_values(self, rows: Sequence[Row[Any]]) -> dict[str, Any]:
        return {
            str(row.channel): self.serde.loads_typed(
                (str(row.value_type), bytes(row.value_blob))
            )
            for row in rows
            if row.value_type != "empty"
        }
