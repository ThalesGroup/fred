# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Internal SQL snapshot copy; product readiness remains owned by Control Plane.

The future Control Plane caller must reserve a non-executable target and authorize
both identities before calling. Resource references require copying/remapping before
that caller may admit turns. This module owns neither authority nor preparation state.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from uuid import UUID

from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.postgres_history_store import (
    HistoryForkReply,
    PostgresHistoryStore,
    dialect_insert,
)
from fred_core.sql import make_session_factory
from sqlalchemy import (
    LargeBinary,
    Text,
    cast,
    func,
    insert,
    literal,
    select,
    text,
    tuple_,
    update,
)
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession
from sqlalchemy.sql.schema import Table

from fred_runtime.capabilities.registry import CapabilityRegistry
from fred_runtime.runtime_support.active_turn import ActiveTurn
from fred_runtime.runtime_support.conversation_fork_capabilities import (
    PreparedCapabilityFork,
    restore_capability_fork,
)
from fred_runtime.runtime_support.conversation_fork_delegations import (
    delegation_results,
    plan_delegations,
    snapshot_key,
)
from fred_runtime.runtime_support.conversation_fork_resources import (
    ForkFileMapping,
    ForkResourcePlan,
    ForkResources,
)
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer

# Bounded snapshot work, inherited from Swift; not configurable product limits.
_MAX_CHECKPOINTS = 2_000
_MAX_HISTORY_ROWS = 10_000
_MAX_VALUE_ROWS = 100_000
_MAX_COPY_BYTES = 128 * 1024 * 1024
_MAX_DECODE_BYTES = 8 * 1024 * 1024
_COPY_TIMEOUT_SECONDS = 15
_BATCH = 100


def _copy_rows(table: Table, target: str, where, **replacements):
    replacements["thread_id"] = literal(target)
    return insert(table).from_select(
        [column.name for column in table.columns],
        select(
            *(replacements.get(column.name, column) for column in table.columns)
        ).where(where),
    )


def _json_bytes(column, conn: AsyncConnection):
    return (
        func.octet_length(cast(column, Text))
        if conn.dialect.name == "postgresql"
        else func.length(cast(column, LargeBinary))
    )


def _versions(cp: FredSqlCheckpointer, rows) -> set[tuple[str, str, str]]:
    versions = set()
    for row in rows:
        checkpoint = cp.serde.loads_typed(
            (row.checkpoint_type, bytes(row.checkpoint_blob))
        )
        versions.update(
            (row.checkpoint_ns, str(channel), str(version))
            for channel, version in checkpoint["channel_versions"].items()
        )
        if len(versions) > _MAX_VALUE_ROWS:
            raise ValueError("fork_checkpoint_copy_limit")
    return versions


async def _checkpoints(
    conn: AsyncConnection,
    cp: FredSqlCheckpointer,
    source: str,
    target: str | None,
    head: str,
    resources: ForkResources | None = None,
) -> tuple[list[str], int]:
    """Copy a closed ancestry; target=None verifies a previously committed copy."""
    ct, bt, wt = cp.checkpoints_table, cp.blobs_table, cp.writes_table
    c, b, w = ct.c, bt.c, wt.c
    roots = (
        select(c.checkpoint_id, c.parent_checkpoint_id, literal(1).label("depth"))
        .where(c.thread_id == source, c.checkpoint_ns == "", c.checkpoint_id == head)
        .cte(recursive=True)
    )
    roots = roots.union_all(
        select(c.checkpoint_id, c.parent_checkpoint_id, roots.c.depth + 1).where(
            c.thread_id == source,
            c.checkpoint_ns == "",
            c.checkpoint_id == roots.c.parent_checkpoint_id,
            roots.c.depth < _MAX_CHECKPOINTS,
        )
    )
    root_rows = (await conn.execute(select(roots).order_by(roots.c.depth))).all()
    if not root_rows or root_rows[-1].parent_checkpoint_id is not None:
        raise ValueError("fork_checkpoint_chain_missing_or_too_large")
    root_ids = [str(row.checkpoint_id) for row in root_rows]
    children = (
        await conn.execute(
            select(c.checkpoint_ns, c.checkpoint_id, c.parent_checkpoint_id)
            .where(
                c.thread_id == source,
                c.checkpoint_ns != "",
                c.metadata_json["parents"][""].as_string().in_(root_ids[1:]),
            )
            .limit(_MAX_CHECKPOINTS - len(root_ids) + 1)
        )
    ).all()
    keys = [("", identifier) for identifier in root_ids]
    keys.extend((row.checkpoint_ns, row.checkpoint_id) for row in children)
    child_keys = {(row.checkpoint_ns, row.checkpoint_id) for row in children}
    if len(keys) > _MAX_CHECKPOINTS:
        raise ValueError("fork_checkpoint_copy_limit")
    if any(
        row.parent_checkpoint_id is not None
        and (row.checkpoint_ns, row.parent_checkpoint_id) not in child_keys
        for row in children
    ):
        raise ValueError("fork_child_checkpoint_chain_missing")
    versions: set[tuple[str, str, str]] = set()
    remaining = _MAX_COPY_BYTES
    remaining_values = _MAX_VALUE_ROWS
    for offset in range(0, len(keys), _BATCH):
        batch = keys[offset : offset + _BATCH]
        where = (c.thread_id == source) & tuple_(c.checkpoint_ns, c.checkpoint_id).in_(
            batch
        )
        raw_size, json_size = (
            await conn.execute(
                select(
                    func.coalesce(func.sum(func.length(c.checkpoint_blob)), 0),
                    func.coalesce(func.sum(_json_bytes(c.metadata_json, conn)), 0),
                ).where(where)
            )
        ).one()
        remaining -= raw_size + json_size
        if remaining < 0 or raw_size > _MAX_DECODE_BYTES:
            raise ValueError("fork_checkpoint_copy_limit")
        rows = (
            await conn.execute(
                select(c.checkpoint_ns, c.checkpoint_type, c.checkpoint_blob)
                .where(where)
                .with_for_update(read=True, nowait=True)
            )
        ).all()
        if len(rows) != len(batch):
            raise ValueError("fork_checkpoint_disappeared")
        versions.update(await asyncio.to_thread(_versions, cp, rows))
        if len(versions) > _MAX_VALUE_ROWS:
            raise ValueError("fork_checkpoint_copy_limit")
        if target is not None:
            metadata = (
                func.jsonb_set(
                    c.metadata_json,
                    array(["thread_id"]),
                    func.to_jsonb(cast(literal(target), Text)),
                    False,
                )
                if conn.dialect.name == "postgresql"
                else func.json_replace(c.metadata_json, "$.thread_id", target)
            )
            await conn.execute(_copy_rows(ct, target, where, metadata_json=metadata))
        # A subsequent turn may already have appended pending writes to this head.
        writes = (
            (w.thread_id == source)
            & tuple_(w.checkpoint_ns, w.checkpoint_id).in_(batch)
            & ~((w.checkpoint_ns == "") & (w.checkpoint_id == head))
        )
        candidates = select(func.length(w.value_blob).label("size")).where(writes)
        candidates = candidates.limit(remaining_values + 1).subquery()
        count, size = (
            await conn.execute(
                select(func.count(), func.coalesce(func.sum(candidates.c.size), 0))
            )
        ).one()
        remaining_values -= count
        remaining -= size
        if remaining < 0 or remaining_values < 0:
            raise ValueError("fork_checkpoint_copy_limit")
        if target is not None:
            await conn.execute(_copy_rows(wt, target, writes))
        if resources is not None:
            await _resource_values(conn, cp, wt, writes, resources, target)
    ordered_versions = sorted(versions)
    for offset in range(0, len(ordered_versions), _BATCH):
        batch = ordered_versions[offset : offset + _BATCH]
        where = (b.thread_id == source) & tuple_(
            b.checkpoint_ns, b.channel, b.version
        ).in_(batch)
        count, size = (
            await conn.execute(
                select(
                    func.count(), func.coalesce(func.sum(func.length(b.value_blob)), 0)
                ).where(where)
            )
        ).one()
        remaining -= size
        if count != len(batch):
            raise ValueError("fork_checkpoint_blob_missing")
        if remaining < 0:
            raise ValueError("fork_checkpoint_copy_limit")
        if target is not None:
            await conn.execute(_copy_rows(bt, target, where))
        if resources is not None:
            await _resource_values(conn, cp, bt, where, resources, target)
    return root_ids, remaining


async def _resource_values(conn, cp, table, where, resources, target):
    # The caller bounded total bytes/count; additionally bound each deserialization.
    oversized = await conn.scalar(
        select(table.c.thread_id)
        .where(where, func.length(table.c.value_blob) > _MAX_DECODE_BYTES)
        .limit(1)
    )
    if oversized is not None:
        raise ValueError("fork_resource_decode_limit")
    stream = await conn.stream(
        select(table).where(where).execution_options(yield_per=_BATCH)
    )
    async for row in stream.mappings():
        if row["value_type"] == "empty":
            continue

        def transform():
            value = cp.serde.loads_typed((row["value_type"], bytes(row["value_blob"])))
            rewritten = resources.channel(row["channel"], value)
            return cp.serde.dumps_typed(rewritten) if rewritten != value else None

        encoded = await asyncio.to_thread(transform)
        if target is not None and encoded is not None:
            identity = [
                column == (target if column.name == "thread_id" else row[column.name])
                for column in table.primary_key
            ]
            await conn.execute(
                update(table)
                .where(*identity)
                .values(value_type=encoded[0], value_blob=encoded[1])
            )


def validate_fork_warnings(warnings: tuple[str, ...]) -> None:
    if len(warnings) > 20 or any(
        not isinstance(item, str) or not 1 <= len(item) <= 256 for item in warnings
    ):
        raise ValueError("fork_invalid_warnings")


async def read_runtime_fork(
    cp: FredSqlCheckpointer,
    history: PostgresHistoryStore,
    *,
    source: str,
    target: str,
    exchange_id: str,
    association: dict[str, str],
    active_turn: ActiveTurn,
) -> HistoryForkReply | None:
    """Verify a complete runtime receipt without reading its source or copying again.

    This is storage evidence only: the worker must still wait for Control Plane's
    file readiness before confirming the complete conversation preparation.
    """
    if (
        source == target
        or any(str(UUID(value)) != value for value in (source, target))
        or active_turn.session_id != target
        or history._engine is not cp.store.engine
        or active_turn.store.engine is not cp.store.engine
    ):
        raise ValueError("fork_invalid_receipt_context")
    await cp._ensure_tables()
    async with (
        asyncio.timeout(_COPY_TIMEOUT_SECONDS),
        make_session_factory(cp.store.engine).begin() as session,
    ):
        conn = await session.connection()
        if conn.dialect.name == "postgresql":
            await conn.execute(text("SET LOCAL statement_timeout = '15s'"))
            await conn.execute(text("SET LOCAL lock_timeout = '100ms'"))
        await active_turn.fence(conn)
        receipt = await history.fork_reply(
            session, target, exchange_id, association, _MAX_DECODE_BYTES
        )
        if receipt is None:
            return None
        owner = cp.thread_owner_table
        binding = (
            await conn.execute(
                select(owner.c.user_id, owner.c.binding_json)
                .where(owner.c.thread_id == target)
                .with_for_update(read=True, nowait=True)
            )
        ).first()
        if (
            receipt.copied_from != source
            or receipt.anchor is None
            or receipt.anchor.thread_id
            not in (target, f"{target}:{association['instance_id']}")
            or receipt.resources_hash is None
            or len(receipt.resources_hash) != 64
            or receipt.warnings is None
            or binding is None
            or binding.user_id != association["subject_id"]
            or binding.binding_json != association
        ):
            raise ValueError("fork_receipt_mismatch")
        validate_fork_warnings(receipt.warnings)
        await _checkpoints(
            conn, cp, receipt.anchor.thread_id, None, receipt.anchor.checkpoint_id
        )
        return receipt


async def plan_runtime_fork(cp, history, **kwargs) -> ForkResourcePlan:
    """Plan the exact retained prefix under the existing target lease, without writes."""
    resources = ForkResources(
        kwargs["source"], kwargs["target"], kwargs["association"]["space_id"]
    )
    await copy_runtime_fork(cp, history, **kwargs, _planning=resources)
    resources.plan.finalize()
    return resources.plan


async def copy_runtime_fork(
    cp: FredSqlCheckpointer,
    history: PostgresHistoryStore,
    *,
    source: str,
    target: str,
    exchange_id: str,
    association: dict[str, str],
    active_turn: ActiveTurn,
    resource_plan: ForkResourcePlan | None = None,
    file_mappings: tuple[ForkFileMapping, ...] | None = None,
    restore_writable: Callable[[AsyncSession, str, str, list[dict]], Awaitable[None]]
    | None = None,
    capability_registry: CapabilityRegistry | None = None,
    prepared_capabilities: PreparedCapabilityFork | None = None,
    warnings: tuple[str, ...] = (),
    delegation_grants: tuple[dict, ...] = (),
    _planning: ForkResources | None = None,
) -> HistoryForkReply:
    """Materialize trusted CP inputs atomically; the receipt never means ready.

    The caller supplies current, authorized identities for both sessions, whose
    association must match. Binding/history checks here protect storage consistency,
    not access. The caller owns target lease acquisition/release. No source lease is
    needed: a later source turn cannot change the selected committed ancestry.
    """
    validate_fork_warnings(warnings)
    if source == target or any(str(UUID(value)) != value for value in (source, target)):
        raise ValueError("fork_invalid_sessions")
    if (
        set(association)
        != {"subject_id", "space_id", "instance_id", "runtime_id", "template_id"}
        or not all(isinstance(value, str) and value for value in association.values())
        or active_turn.session_id != target
        or not exchange_id
    ):
        raise ValueError("fork_invalid_association")
    if (
        history._engine is not cp.store.engine
        or active_turn.store.engine is not cp.store.engine
    ):
        raise ValueError("fork_storage_mismatch")
    if (resource_plan is None) != (file_mappings is None):
        raise ValueError("fork_resource_inputs_incomplete")
    if (
        resource_plan is not None
        and {item.reference for item in file_mappings or ()} != resource_plan.files
    ):
        raise ValueError("fork_resource_mapping_mismatch")
    resources = _planning or (
        ForkResources(source, target, association["space_id"], file_mappings)
        if resource_plan is not None
        else None
    )
    digest = (
        resource_plan.digest(file_mappings or ()) if resource_plan is not None else None
    )
    await cp._ensure_tables()
    sessions = make_session_factory(cp.store.engine)
    async with asyncio.timeout(_COPY_TIMEOUT_SECONDS), sessions.begin() as session:
        conn = await session.connection(
            execution_options={"isolation_level": "REPEATABLE READ"}
            if cp.store.engine.dialect.name == "postgresql"
            else None
        )
        if conn.dialect.name == "postgresql":
            await conn.execute(text("SET LOCAL statement_timeout = '15s'"))
            await conn.execute(text("SET LOCAL lock_timeout = '100ms'"))
            if not await conn.scalar(
                text("SELECT pg_try_advisory_xact_lock(hashtext(:id))"), {"id": target}
            ):
                raise ValueError("fork_target_busy")
        await active_turn.fence(conn)
        owner = cp.thread_owner_table
        target_owner = (
            await conn.execute(
                select(owner.c.user_id, owner.c.binding_json)
                .where(owner.c.thread_id == target)
                .with_for_update(read=True, nowait=True)
            )
        ).first()
        if target_owner is not None and (
            target_owner.user_id != association["subject_id"]
            or target_owner.binding_json != association
        ):
            raise ValueError("fork_binding_mismatch")
        receipt = await history.fork_reply(
            session, target, exchange_id, association, _MAX_DECODE_BYTES
        )
        if (
            receipt is not None
            and receipt.copied_from == source
            and receipt.anchor is not None
        ):
            if _planning is not None:
                raise ValueError("fork_target_already_exists")
            if receipt.resources_hash != digest or receipt.warnings != warnings:
                raise ValueError("fork_resource_receipt_mismatch")
            if target_owner is None:
                raise ValueError("fork_binding_missing")
            await _checkpoints(
                conn, cp, receipt.anchor.thread_id, None, receipt.anchor.checkpoint_id
            )
            return receipt
        if (
            await history.session_ownership(target, association["subject_id"], session)
            is not None
        ):
            raise ValueError("fork_target_already_exists")
        for table in (cp.checkpoints_table, cp.writes_table, cp.blobs_table, owner):
            where = cp.session_threads(table.c.thread_id, target, f"{target}:")
            if table is owner:
                where &= table.c.thread_id != target
            if (
                await conn.scalar(select(table.c.thread_id).where(where).limit(1))
                is not None
            ):
                raise ValueError("fork_target_already_exists")
        source_owner = (
            await conn.execute(
                select(owner.c.user_id, owner.c.binding_json).where(
                    owner.c.thread_id == source
                )
            )
        ).first()
        if (
            source_owner is None
            or source_owner.user_id != association["subject_id"]
            or source_owner.binding_json != association
        ):
            raise ValueError("fork_binding_mismatch")
        reply = await history.fork_reply(
            session, source, exchange_id, association, _MAX_DECODE_BYTES
        )
        if reply is None or reply.anchor is None:
            raise ValueError("fork_reply_unavailable")
        anchor = reply.anchor
        if (
            resources is None
            and await session.scalar(
                select(SessionHistoryRow.rank)
                .where(
                    SessionHistoryRow.session_id == source,
                    SessionHistoryRow.rank <= reply.rank,
                    SessionHistoryRow.fork_capabilities_json.is_not(None),
                    SessionHistoryRow.fork_capabilities_json != {},
                )
                .limit(1)
            )
            is not None
        ):
            # Even an empty selected state can retain earlier editable replies.
            raise ValueError("fork_capability_plan_required")
        if anchor.thread_id not in (source, f"{source}:{association['instance_id']}"):
            raise ValueError("fork_checkpoint_scope_mismatch")
        target_thread = target + anchor.thread_id[len(source) :]
        roots, remaining = await _checkpoints(
            conn,
            cp,
            anchor.thread_id,
            None if _planning else target_thread,
            anchor.checkpoint_id,
            resources,
        )
        rows = await history.copy_fork_prefix(
            session,
            source=source,
            target=target,
            association=association,
            final_rank=reply.rank,
            target_thread=target_thread,
            checkpoints=roots,
            max_rows=_MAX_HISTORY_ROWS,
            max_bytes=remaining,
            read_only=_planning is not None,
            read_rows=resources is not None,
            max_value_bytes=_MAX_DECODE_BYTES if resources is not None else None,
        )
        if resources is not None:
            resources.plan.delegations = (
                await plan_delegations(
                    session, cp, rows, association, delegation_grants
                )
                if _planning is not None
                else resource_plan.delegations
                if resource_plan is not None
                else {}
            )
            snapshots = {
                (row.rank, part["call_id"]): resources.delegation(
                    resources.plan.delegations[snapshot_key(row, part)], row.exchange_id
                )
                for row, part, _ in delegation_results(rows)
            }
            h = SessionHistoryRow.__table__
            history_remaining = remaining
            for row in rows:
                if row.fork_capabilities_json is not None:
                    resources.plan.capabilities[str(row.rank)] = (
                        row.fork_capabilities_json
                    )
                parts = [resources.part(part) for part in row.parts_json or []]
                parts = [
                    {
                        **part,
                        "delegation_snapshot": snapshots[(row.rank, part["call_id"])],
                    }
                    if part.get("type") == "tool_result"
                    and (row.rank, part.get("call_id")) in snapshots
                    else part
                    for part in parts
                ]
                metadata = resources.metadata(row.metadata_json)
                files = (
                    resources.attachments(row.fork_files_json)
                    if row.fork_checkpoint_id
                    else row.fork_files_json
                )
                size = len(
                    json.dumps(
                        [
                            parts,
                            metadata,
                            files,
                            row.fork_capabilities_json,
                            row.fork_settings_json,
                        ],
                        ensure_ascii=False,
                    ).encode()
                )
                history_remaining -= size
                if size > _MAX_DECODE_BYTES or history_remaining < 0:
                    raise ValueError("fork_history_copy_limit")
                if _planning is None:
                    metadata = dict(metadata or {})
                    metadata.pop("support_error_ref", None)
                    metadata.pop("trace_failure_category", None)
                    await conn.execute(
                        update(SessionHistoryRow)
                        .where(h.c.session_id == target, h.c.rank == row.rank)
                        .values(
                            parts_json=parts,
                            metadata_json=metadata,
                            fork_files_json=files,
                        )
                    )
            if _planning is not None:
                return reply
            resources.plan.finalize()
            if resources.plan != resource_plan:
                raise ValueError("fork_resource_plan_changed")
            if any(resources.plan.capabilities.values()):
                if prepared_capabilities is None or capability_registry is None:
                    raise ValueError("fork_capability_restore_required")
                await restore_capability_fork(
                    capability_registry,
                    prepared_capabilities,
                    session,
                    source=source,
                    target=target,
                    user_id=association["subject_id"],
                    agent_instance_id=association["instance_id"],
                    plan=resources.plan,
                    snapshots=anchor.capabilities or {},
                )
            if resources.plan.writable_documents:
                if restore_writable is None:
                    raise ValueError("fork_writable_restore_required")
                await restore_writable(
                    session,
                    target,
                    association["subject_id"],
                    list(resources.plan.writable_documents.values()),
                )
            await conn.execute(
                update(SessionHistoryRow)
                .where(h.c.session_id == target, h.c.rank == reply.rank)
                .values(
                    fork_copy_resources_hash=digest,
                    fork_copy_warnings_json=list(warnings),
                )
            )
        if resources is None:
            await conn.execute(
                update(SessionHistoryRow)
                .where(
                    SessionHistoryRow.session_id == target,
                    SessionHistoryRow.rank == reply.rank,
                )
                .values(fork_copy_warnings_json=list(warnings))
            )
        for thread in {target, target_thread}:
            await conn.execute(
                dialect_insert(cp.store.engine)(owner)
                .values(
                    thread_id=thread,
                    user_id=association["subject_id"],
                    space_id=association["space_id"],
                    binding_json=association,
                )
                .on_conflict_do_nothing(index_elements=[owner.c.thread_id])
            )
        receipt = await history.fork_reply(
            session, target, exchange_id, association, _MAX_DECODE_BYTES
        )
        if receipt is None:
            raise ValueError("fork_receipt_missing")
        return receipt
