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

import hashlib
import json
import logging
import secrets
import time
from collections.abc import AsyncIterator, Iterator, Sequence
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, cast

from fred_core.history.postgres_history_store import HistoryForkAnchor
from fred_core.kpi.base_kpi_writer import BaseKPIWriter
from fred_core.kpi.kpi_persist_metric import record_persist_metrics
from fred_core.kpi.kpi_phase_metric import phase_timer
from fred_core.sql.base_sql import (
    AsyncBaseSqlStore,
    advisory_lock_key,
    json_for_engine,
    run_ddl_with_advisory_lock,
)
from fred_core.technical_tracing import technical_span
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import (
    WRITES_IDX_MAP,
    BaseCheckpointSaver,
    Checkpoint,
    CheckpointMetadata,
    CheckpointTuple,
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
    String,
    Table,
    and_,
    case,
    delete,
    desc,
    inspect,
    literal_column,
    or_,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession
from sqlalchemy.sql import func

from fred_runtime.runtime_support.checkpoints import active_checkpoint_write
from fred_runtime.runtime_support.run_scope import RunScope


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


class _BatchClaimUnavailable(Exception):
    pass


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
        metadata = (
            MetaData()
        )  # PostgreSQL engine search_path is the configured runtime schema.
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
        # user_id). PostgreSQL DDL belongs to runtime Alembic; standalone SQLite
        # initializes these tables locally. Keyed by thread_id, so the per-agent
        # checkpoint_ns split is orthogonal: many (thread_id, ns) checkpoints
        # simply refresh one owner row.
        self.thread_owner_table = Table(
            self.store.prefixed("checkpoint_thread_owner"),
            metadata,
            Column("thread_id", String, primary_key=True),
            Column("user_id", String, nullable=True),
            Column("space_id", String, nullable=True),
            Column("binding_json", json_type, nullable=True),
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
        # `thread_owner_table` just above: migrated with runtime and keyed by
        # thread_id so a full thread erasure removes it too (see `adelete_thread`).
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
        with technical_span("checkpoint.operation"):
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
        # This index already owns its DDL (like the LangGraph tables). Existing
        # unbound rows remain unbound; never infer provenance from a checkpoint.
        table = self.thread_owner_table
        if "space_id" not in {
            c["name"] for c in inspect(connection).get_columns(table.name)
        }:
            raise RuntimeError(
                "Checkpoint owner schema requires space_id; see runtime migrations/README."
            )
        if "binding_json" not in {
            c["name"] for c in inspect(connection).get_columns(table.name)
        }:
            quoted = connection.dialect.identifier_preparer.quote(table.name)
            column_type = table.c.binding_json.type.compile(dialect=connection.dialect)
            connection.execute(
                text(f"ALTER TABLE {quoted} ADD COLUMN binding_json {column_type}")
            )

    async def _ensure_tables(self) -> None:
        if self._tables_ready:
            return
        async with self.phase("v2_checkpoint_ensure_tables"):
            if self.store.engine.dialect.name == "postgresql":
                async with self.store.engine.connect() as connection:
                    for table in self._metadata.tables.values():
                        await connection.execute(select(table).limit(0))
            else:
                # Standalone SQLite has no cross-service lifecycle root.
                await run_ddl_with_advisory_lock(
                    engine=self.store.engine,
                    lock_key=self._ddl_lock_id,
                    ddl_sync_fn=self._create_tables,
                    logger=self._logger,
                )
        self._tables_ready = True

    def get_tuple(self, config: RunnableConfig) -> CheckpointTuple | None:  # type: ignore[override]
        raise _sync_checkpointer_error("get_tuple")

    async def aget_tuple(self, config: RunnableConfig) -> CheckpointTuple | None:  # type: ignore[override]
        async with self.phase("v2_checkpoint_get_tuple"):
            await self._ensure_tables()
            configurable = _configurable(config)
            thread_id = str(configurable["thread_id"])
            checkpoint_ns = str(configurable.get("checkpoint_ns", ""))
            explicit_checkpoint_id = get_checkpoint_id(config)

            pool_wait_start = time.monotonic()
            async with self.store.begin() as conn:
                pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
                sql_start = time.monotonic()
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
                    record_persist_metrics(
                        self._kpi,
                        store="checkpoint",
                        op="get_tuple",
                        pool_wait_ms=pool_wait_ms,
                        sql_ms=(time.monotonic() - sql_start) * 1000.0,
                    )
                    return None

                checkpoint_id = str(row.checkpoint_id)
                checkpoint = cast(
                    Checkpoint,
                    self.serde.loads_typed(
                        (row.checkpoint_type, bytes(row.checkpoint_blob))
                    ),
                )
                channel_values = await self._load_channel_values(
                    conn,
                    thread_id=thread_id,
                    checkpoint_ns=checkpoint_ns,
                    channel_versions=checkpoint.get("channel_versions", {}),
                )
                writes_result = await conn.execute(
                    select(self.writes_table)
                    .where(
                        and_(
                            self.writes_table.c.thread_id == thread_id,
                            self.writes_table.c.checkpoint_ns == checkpoint_ns,
                            self.writes_table.c.checkpoint_id == checkpoint_id,
                        )
                    )
                    .order_by(self.writes_table.c.task_id, self.writes_table.c.idx)
                )
                writes_rows = writes_result.fetchall()
                record_persist_metrics(
                    self._kpi,
                    store="checkpoint",
                    op="get_tuple",
                    pool_wait_ms=pool_wait_ms,
                    sql_ms=(time.monotonic() - sql_start) * 1000.0,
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

    async def _fence_turn_write(self, conn: AsyncConnection, thread_id: str) -> None:
        scope = RunScope.current()
        lease = scope.active_turn if scope is not None else None
        if lease is not None:
            if thread_id != lease.session_id and not thread_id.startswith(
                f"{lease.session_id}:"
            ):
                raise RuntimeError(
                    "Checkpoint thread is outside its admitted conversation"
                )
            await lease.fence(conn)

    async def aput(
        self,
        config: RunnableConfig,
        checkpoint: Checkpoint,
        metadata: CheckpointMetadata,
        new_versions: Any,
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
            scope = RunScope.current()
            if scope is not None and scope.turn_authority is not None:
                # Store the effective admitted text, never a fresh organization/default
                # lookup. Every checkpoint of this turn and its retries keeps it.
                text = scope.turn_authority.binding.platform_prompt
                if not isinstance(text, str):
                    raise RuntimeError("The admitted common prompt is unavailable")
                metadata_json["platform_prompt"] = text
                metadata_json["user_context"] = (
                    scope.turn_authority.binding.user_context
                )
                metadata_json["space_contexts"] = [
                    level.model_dump(mode="json")
                    for level in scope.turn_authority.binding.space_contexts
                ]
            pool_wait_start = time.monotonic()
            async with self.store.begin() as conn:
                await self._fence_turn_write(conn, thread_id)
                pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
                sql_start = time.monotonic()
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
                        "parent_checkpoint_id": configurable.get("checkpoint_id"),
                        "checkpoint_type": str(checkpoint_type),
                        "checkpoint_blob": checkpoint_blob,
                        "metadata_json": metadata_json,
                    },
                    pk_cols=["thread_id", "checkpoint_ns", "checkpoint_id"],
                )
                record_persist_metrics(
                    self._kpi,
                    store="checkpoint",
                    op="put",
                    pool_wait_ms=pool_wait_ms,
                    sql_ms=(time.monotonic() - sql_start) * 1000.0,
                )
            observation = active_checkpoint_write.get()
            if (
                observation is not None
                and observation.thread_id == thread_id
                and not checkpoint_ns
            ):
                step = metadata.get("step")
                observation.committed(
                    checkpoint_id, step if isinstance(step, int) else None
                )
            # Best-effort owner/age index write — see _record_thread_owner.
            # MUST run after the checkpoint transaction commits (its own tx) and
            # MUST NEVER raise: a failed owner write cannot fail a user's turn.
            # Once per graph run, not per superstep: a thread's first checkpoint
            # is never a "loop" one, so every thread still gets its row.
            if metadata.get("source") != "loop":
                await self._record_thread_owner(configurable)
            return _make_config(
                thread_id=thread_id,
                checkpoint_ns=checkpoint_ns,
                checkpoint_id=checkpoint_id,
            )

    async def lock_reply_checkpoint(
        self, anchor: HistoryForkAnchor, session: AsyncSession
    ) -> bool:
        """Keep the exact state alive until the reply transaction commits.

        A checkpoint purge before this lock merely disables the anchor. A purge
        after it waits for history, then the FK clears the anchor, not the text.
        """
        table = self.checkpoints_table
        return (
            await session.scalar(
                select(table.c.checkpoint_id)
                .where(
                    table.c.thread_id == anchor.thread_id,
                    table.c.checkpoint_ns == anchor.checkpoint_ns,
                    table.c.checkpoint_id == anchor.checkpoint_id,
                )
                .with_for_update(read=True, key_share=True)
            )
            is not None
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
                await self._fence_turn_write(conn, thread_id)
                pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
                sql_start = time.monotonic()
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
        occurrences: frozenset[tuple[str, str | None]],
    ) -> tuple[list[tuple[str, str, Any]], frozenset[tuple[str, str | None]]] | None:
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

    async def aget_conversation_binding(self, session_id: str) -> dict[str, str] | None:
        """Read M4 provenance only; never initialize, repair or adopt old history."""
        owner = self.thread_owner_table
        async with self.store.begin() as conn:
            row = (
                await conn.execute(
                    select(owner.c.user_id, owner.c.binding_json).where(
                        owner.c.thread_id == session_id
                    )
                )
            ).first()
        if row is None or not isinstance(row.binding_json, dict):
            return None
        binding = row.binding_json
        if row.user_id != binding.get("subject_id"):
            return None
        return binding

    async def abind_conversation(
        self,
        session_id: str,
        association: dict[str, str],
        *,
        allow_create: bool,
    ) -> bool:
        """Atomically pin provenance, never authority, before loading a conversation.

        Old histories/checkpoints without a binding are refused. This row is not a
        model permission cache and is never consulted to authorize inference.
        """
        await self._ensure_tables()
        owner = self.thread_owner_table
        async with self.store.begin() as conn:
            existing = (
                await conn.execute(
                    select(owner.c.binding_json).where(owner.c.thread_id == session_id)
                )
            ).first()
            if existing is not None:
                return existing.binding_json == association
            if not allow_create:
                return False
            orphan = (
                await conn.execute(
                    select(self.checkpoints_table.c.thread_id)
                    .where(
                        self.session_threads(
                            self.checkpoints_table.c.thread_id,
                            session_id,
                            f"{session_id}:",
                        )
                    )
                    .limit(1)
                )
            ).first()
            if orphan is not None:
                return False
            insert = pg_insert if conn.dialect.name == "postgresql" else sqlite_insert
            await conn.execute(
                insert(owner)
                .values(
                    thread_id=session_id,
                    user_id=association["subject_id"],
                    binding_json=association,
                )
                .on_conflict_do_nothing(index_elements=[owner.c.thread_id])
            )
            bound = (
                await conn.execute(
                    select(owner.c.binding_json).where(owner.c.thread_id == session_id)
                )
            ).scalar_one()
            return bound == association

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
        Best-effort upsert of this thread's owner/age row. Called from ``aput``
        for the checkpoint that starts a graph run (``input``/``update``/``fork``),
        so ``last_activity_at`` advances per turn; a resumed run keeps the previous.

        Runtime invocation sites supply user and admitted space under
        ``__fred_user_id``/``__fred_space_id``. LangGraph excludes these from
        checkpoint blobs. This owner/age index is retention metadata only;
        conversation access still requires the Weaver binding_json provenance.

        This never raises: a failed owner write must not fail the user's turn.
        """
        try:
            thread_id = str(configurable["thread_id"])
            user_id = configurable.get("__fred_user_id")
            space_id = configurable.get("__fred_space_id")
            pool_wait_start = time.monotonic()
            async with self.store.begin() as conn:
                await self._fence_turn_write(conn, thread_id)
                pool_wait_ms = (time.monotonic() - pool_wait_start) * 1000.0
                sql_start = time.monotonic()
                await self._upsert_owner(
                    conn,
                    thread_id=thread_id,
                    user_id=str(user_id) if user_id is not None else None,
                    space_id=str(space_id) if space_id is not None else None,
                    last_activity_at=func.now(),
                )
                record_persist_metrics(
                    self._kpi,
                    store="checkpoint",
                    op="owner",
                    pool_wait_ms=pool_wait_ms,
                    sql_ms=(time.monotonic() - sql_start) * 1000.0,
                )
        except Exception:
            self._logger.warning(
                "checkpoint_thread_owner write skipped (best-effort); owner "
                "index may lag until the next turn",
                exc_info=True,
            )

    async def _upsert_owner(
        self,
        conn: AsyncConnection,
        *,
        thread_id: str,
        user_id: str | None,
        space_id: str | None,
        last_activity_at: Any,
    ) -> None:
        """
        Upsert exactly one owner row per thread (PK = thread_id).

        Merge rules on conflict:
        - ``last_activity_at`` moves forward only (portable ``GREATEST`` via CASE);
        - ``user_id``/``space_id`` fill from the new value but never overwrite a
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
            "space_id": space_id,
            "last_activity_at": last_activity_at,
        }
        stmt = insert_stmt.values(**values)

        owner = self.thread_owner_table.c
        stmt = stmt.on_conflict_do_update(
            index_elements=[owner.thread_id],
            set_={
                "user_id": func.coalesce(stmt.excluded.user_id, owner.user_id),
                "space_id": func.coalesce(stmt.excluded.space_id, owner.space_id),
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

    async def _load_channel_values(
        self,
        conn,
        *,
        thread_id: str,
        checkpoint_ns: str,
        channel_versions: dict[str, Any],
    ) -> dict[str, Any]:
        if not channel_versions:
            return {}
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
        rows = result.fetchall()
        loaded: dict[tuple[str, str], tuple[bool, Any]] = {}
        for row in rows:
            if str(row.value_type) == "empty":
                continue
            loaded[(str(row.channel), str(row.version))] = (
                True,
                self.serde.loads_typed((str(row.value_type), bytes(row.value_blob))),
            )
        return {
            str(channel): loaded[(str(channel), str(version))][1]
            for channel, version in channel_versions.items()
            if (str(channel), str(version)) in loaded
        }
