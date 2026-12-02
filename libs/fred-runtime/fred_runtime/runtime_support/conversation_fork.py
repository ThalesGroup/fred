# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Copy the runtime-owned parts of an authorized managed conversation fork."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator, Sequence
from itertools import batched
from typing import TypeVar, cast

from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.managed_session_erasure import (
    managed_session_key,
    managed_session_writes_allowed,
    open_managed_session_write_fence,
)
from fred_core.sql.async_session import make_session_factory
from pydantic import BaseModel, JsonValue
from sqlalchemy import (
    LargeBinary,
    Text,
    case,
    column,
    func,
    insert,
    literal,
    select,
    text,
    tuple_,
)
from sqlalchemy.dialects.postgresql import JSONB, aggregate_order_by, array
from sqlalchemy.ext.asyncio import AsyncConnection
from sqlalchemy.sql import ColumnElement
from sqlalchemy.sql.dml import Insert
from sqlalchemy.sql.schema import Table

from fred_runtime.runtime_support.checkpoints import (
    graph_thread_id,
    graph_thread_prefix,
)
from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer

_MAX_CHECKPOINTS = 2_000
_MAX_HISTORY_ROWS = 10_000
_MAX_COPY_BYTES = 128 * 1024 * 1024
_MAX_DECODE_BYTES = 8 * 1024 * 1024
_MAX_VALUE_ROWS = 100_000
_COPY_TIMEOUT_SECONDS = 15
_BATCH = 100

_FILE_CARD_TYPES = (
    "html_artifact",
    "ppt_preview",
    "spreadsheet_preview",
    "writable_document",
)

T = TypeVar("T")


class ConversationForkUnavailable(ValueError):
    pass


class RuntimeForkReceipt(BaseModel):
    final_rank: int
    composer_settings: dict[str, JsonValue] | None = None


async def list_runtime_fork_anchors(
    checkpointer: FredSqlCheckpointer,
    *,
    source: str,
    user_id: str,
    team_id: str,
    agent_instance_id: str,
    graph: bool,
    exchange_id: str | None = None,
) -> list[str]:
    thread_id = graph_thread_id(source, agent_instance_id) if graph else source
    async with asyncio.timeout(3):
        await checkpointer._ensure_tables()
        sessions = make_session_factory(checkpointer.store.engine)
        h = SessionHistoryRow.__table__.c
        c = checkpointer.checkpoints_table.c
        stmt = (
            select(h.exchange_id)
            .outerjoin(
                checkpointer.checkpoints_table,
                (c.thread_id == thread_id)
                & (c.checkpoint_ns == "")
                & (c.checkpoint_id == h.fork_checkpoint_id),
            )
            .where(
                h.session_id == source,
                h.user_id == user_id,
                h.team_id == team_id,
                h.agent_instance_id == agent_instance_id,
                h.exchange_id.is_not(None),
                h.role == "assistant",
                h.channel == "final",
                h.rank >= 0,
            )
            .group_by(h.exchange_id)
            .having(func.count() == 1, func.count(c.checkpoint_id) == 1)
            .order_by(func.max(h.rank).desc())
            .limit(_MAX_HISTORY_ROWS)
        )
        if exchange_id is not None:
            stmt = stmt.where(h.exchange_id == exchange_id)
        async with sessions.begin() as session:
            if not await managed_session_writes_allowed(
                session, managed_session_key(source)
            ):
                return []
            return list(await session.scalars(stmt))


def _batches(items: Sequence[T]) -> Iterator[tuple[T, ...]]:
    return batched(items, _BATCH)


def _copy_rows(
    table: Table,
    key: str,
    target: str,
    predicate: ColumnElement[bool],
    **overrides: ColumnElement,
) -> Insert:
    values = overrides | {key: literal(target)}
    return insert(table).from_select(
        [column.name for column in table.c],
        select(*(values.get(column.name, column) for column in table.c)).where(
            predicate
        ),
    )


def _json_bytes(value: ColumnElement, *, sqlite: bool) -> ColumnElement[int]:
    serialized = value.cast(Text)
    length = (
        func.length(serialized.cast(LargeBinary))
        if sqlite
        else func.octet_length(serialized)
    )
    return func.coalesce(length, 0)


def _keep_ui_part(part_type: ColumnElement, kind: ColumnElement) -> ColumnElement[bool]:
    # The built-in renderer treats every non-citation link part as a file action.
    file_link = (part_type == "link") & kind.is_distinct_from("citation")
    return ~func.coalesce(part_type.in_(_FILE_CARD_TYPES) | file_link, False)


def _fork_history_metadata(history: Table, *, sqlite: bool) -> ColumnElement:
    """Keep transcript prose and omit controls for files absent from the branch."""
    metadata = history.c.metadata_json
    if sqlite:
        stripped = func.json_remove(metadata, "$.extras.attachments")
        original_parts = func.json_extract(metadata, "$.ui_parts")
        part_type = func.json_type(metadata, "$.ui_parts")
        items = func.json_each(
            case((part_type == "array", original_parts), else_="[]")
        ).table_valued("key", "value", "type")
        obj = case((items.c.type == "object", items.c.value), else_="{}")
        kept_parts = (
            select(items.c.value)
            .where(
                items.c.type == "object",
                _keep_ui_part(
                    func.json_extract(obj, "$.type"),
                    func.json_extract(obj, "$.kind"),
                ),
            )
            .order_by(items.c.key)
            .correlate(history)
            .subquery()
        )
        projection = select(
            func.json_group_array(func.json(kept_parts.c.value))
        ).scalar_subquery()
        return case(
            (
                part_type == "array",
                func.json_set(stripped, "$.ui_parts", func.json(projection)),
            ),
            else_=stripped,
        )

    stripped = case(
        (
            func.jsonb_typeof(metadata["extras"]) == "object",
            metadata.op("#-")(array(["extras", "attachments"])),
        ),
        else_=metadata,
    )
    original_parts = metadata["ui_parts"]
    part_type = func.jsonb_typeof(original_parts)
    items = func.jsonb_array_elements(
        case((part_type == "array", original_parts), else_=func.jsonb_build_array())
    ).table_valued(column("value", JSONB), with_ordinality="ordinality")
    obj = items.c.value
    projection = (
        select(func.jsonb_agg(aggregate_order_by(obj, items.c.ordinality)))
        .where(
            func.jsonb_typeof(obj) == "object",
            _keep_ui_part(obj["type"].astext, obj["kind"].astext),
        )
        .correlate(history)
        .scalar_subquery()
    )
    return case(
        (func.jsonb_typeof(metadata) != "object", metadata),
        (
            part_type == "array",
            func.jsonb_set(
                stripped,
                array(["ui_parts"]),
                func.coalesce(projection, func.jsonb_build_array()),
            ),
        ),
        else_=stripped,
    )


def _channel_versions(
    cp: FredSqlCheckpointer, rows: Sequence[tuple[str, str, bytes]]
) -> set[tuple[str, str, str]]:
    versions: set[tuple[str, str, str]] = set()
    for namespace, encoding, data in rows:
        checkpoint = cp.serde.loads_typed((encoding, data))
        versions.update(
            (namespace, str(ch), str(v))
            for ch, v in checkpoint["channel_versions"].items()
        )
    return versions


async def copy_managed_runtime_fork(
    checkpointer: FredSqlCheckpointer,
    *,
    source: str,
    target: str,
    exchange_id: str,
    user_id: str,
    team_id: str,
    agent_instance_id: str,
    graph: bool,
    reconcile_only: bool = False,
) -> RuntimeForkReceipt:
    """Prepare a reserved target after product authorization."""
    if source == target:
        raise ConversationForkUnavailable("source_equals_target")
    graph_thread_prefix(source)
    target_prefix = graph_thread_prefix(target)
    source_thread = graph_thread_id(source, agent_instance_id) if graph else source
    target_thread = graph_thread_id(target, agent_instance_id) if graph else target

    sessions = make_session_factory(checkpointer.store.engine)
    history = cast(Table, SessionHistoryRow.__table__)
    h = history.c
    c = checkpointer.checkpoints_table.c
    async with asyncio.timeout(_COPY_TIMEOUT_SECONDS), sessions.begin() as session:
        await checkpointer._ensure_tables()
        postgres = checkpointer.store.engine.dialect.name == "postgresql"
        conn = await session.connection(
            execution_options={"isolation_level": "REPEATABLE READ"}
            if postgres
            else None
        )
        if postgres:
            locked = await conn.scalar(
                text("SELECT pg_try_advisory_xact_lock(hashtext(:session_id))"),
                {"session_id": target},
            )
            if not locked:
                raise ConversationForkUnavailable("target_busy")
        if not await open_managed_session_write_fence(session, target):
            raise ConversationForkUnavailable("target_erased")

        scoped = (
            (h.user_id == user_id)
            & (h.team_id == team_id)
            & (h.agent_instance_id == agent_instance_id)
        )
        final = (
            (h.exchange_id == exchange_id)
            & (h.role == "assistant")
            & (h.channel == "final")
            & (h.rank >= 0)
        )
        receipt = (
            await conn.execute(
                select(h.rank, h.fork_settings_json)
                .join(
                    checkpointer.checkpoints_table,
                    (c.thread_id == target_thread)
                    & (c.checkpoint_ns == "")
                    & (c.checkpoint_id == h.fork_checkpoint_id),
                )
                .where(
                    h.session_id == target,
                    h.fork_copy_source_session_id == source,
                    scoped,
                    final,
                )
                .limit(2)
            )
        ).all()
        if len(receipt) == 1:
            return RuntimeForkReceipt(
                final_rank=receipt[0].rank,
                composer_settings=receipt[0].fork_settings_json,
            )
        if reconcile_only:
            raise ConversationForkUnavailable("fork_receipt_missing")

        if not await open_managed_session_write_fence(session, source):
            raise ConversationForkUnavailable("source_erased")
        anchors = (
            await conn.execute(
                select(h.rank, h.fork_checkpoint_id, h.fork_settings_json)
                .where(h.session_id == source, scoped, final)
                .limit(2)
                .with_for_update(read=True, nowait=True)
            )
        ).all()
        if len(anchors) != 1 or anchors[0].fork_checkpoint_id is None:
            raise ConversationForkUnavailable("reply_unavailable")
        rank, checkpoint_id, composer_settings = anchors[0]
        result = RuntimeForkReceipt(
            final_rank=rank, composer_settings=composer_settings
        )
        if (
            await conn.scalar(select(h.rank).where(h.session_id == target).limit(1))
            is not None
        ):
            raise ConversationForkUnavailable("target_already_exists")
        if (
            await conn.scalar(
                select(c.thread_id)
                .where(checkpointer.session_threads(c.thread_id, target, target_prefix))
                .limit(1)
            )
            is not None
        ):
            raise ConversationForkUnavailable("target_already_exists")

        prefix = (
            (h.session_id == source)
            & (h.user_id == user_id)
            & h.rank.between(0, rank)
            & h.delivery_state.is_distinct_from("pending")
        )
        conflicting_scope = (h.team_id.is_not(None) & (h.team_id != team_id)) | (
            h.agent_instance_id.is_not(None)
            & (h.agent_instance_id != agent_instance_id)
        )
        sqlite = conn.dialect.name == "sqlite"
        candidate_sizes = (
            select(
                (
                    _json_bytes(h.parts_json, sqlite=sqlite)
                    + _json_bytes(h.metadata_json, sqlite=sqlite)
                    + _json_bytes(h.fork_settings_json, sqlite=sqlite)
                ).label("size"),
                case((conflicting_scope, 1), else_=0).label("conflicting_scope"),
            )
            .where(prefix)
            .limit(_MAX_HISTORY_ROWS + 1)
            .subquery()
        )
        count, history_bytes, scope_error = (
            await conn.execute(
                select(
                    func.count(),
                    func.coalesce(func.sum(candidate_sizes.c.size), 0),
                    func.max(candidate_sizes.c.conflicting_scope),
                )
            )
        ).one()
        if count > _MAX_HISTORY_ROWS or history_bytes > _MAX_COPY_BYTES:
            raise ConversationForkUnavailable("history_copy_limit")
        if scope_error:
            raise ConversationForkUnavailable("history_scope_mismatch")
        roots = await _copy_checkpoints(
            conn, checkpointer, source_thread, target_thread, checkpoint_id
        )
        retained = h.fork_checkpoint_id.in_(roots)
        await conn.execute(
            _copy_rows(
                history,
                "session_id",
                target,
                prefix,
                metadata_json=_fork_history_metadata(history, sqlite=sqlite),
                fork_copy_source_session_id=case((h.rank == rank, literal(source))),
                fork_checkpoint_id=case((retained, h.fork_checkpoint_id)),
                fork_settings_json=case((retained, h.fork_settings_json)),
            )
        )
        await checkpointer._upsert_owner(
            conn,
            thread_id=target_thread,
            user_id=user_id,
            team_id=team_id,
            last_activity_at=func.now(),
        )
        return result


async def _copy_checkpoints(
    conn: AsyncConnection,
    cp: FredSqlCheckpointer,
    source: str,
    target: str,
    head: str,
) -> list[str]:
    ct, bt, wt = cp.checkpoints_table, cp.blobs_table, cp.writes_table
    c, b, w = ct.c, bt.c, wt.c
    roots = (
        select(c.checkpoint_id, c.parent_checkpoint_id, literal(1).label("depth"))
        .where(
            c.thread_id == source,
            c.checkpoint_ns == "",
            c.checkpoint_id == head,
        )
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
        raise ConversationForkUnavailable("checkpoint_chain_missing_or_too_large")
    root_ids = [str(row.checkpoint_id) for row in root_rows]
    keys = [("", checkpoint_id) for checkpoint_id in root_ids]
    children = (
        await conn.execute(
            select(c.checkpoint_ns, c.checkpoint_id, c.parent_checkpoint_id)
            .where(
                c.thread_id == source,
                c.checkpoint_ns != "",
                c.metadata_json["parents"][""]
                .as_string()
                .in_(select(roots.c.checkpoint_id).where(roots.c.depth > 1)),
            )
            .limit(_MAX_CHECKPOINTS - len(keys) + 1)
        )
    ).all()
    keys.extend((row.checkpoint_ns, row.checkpoint_id) for row in children)
    if len(keys) > _MAX_CHECKPOINTS:
        raise ConversationForkUnavailable("checkpoint_copy_limit")
    child_keys = {(row.checkpoint_ns, row.checkpoint_id) for row in children}
    if any(
        row.parent_checkpoint_id is not None
        and (row.checkpoint_ns, row.parent_checkpoint_id) not in child_keys
        for row in children
    ):
        raise ConversationForkUnavailable("child_checkpoint_chain_missing")

    versions: set[tuple[str, str, str]] = set()
    remaining = _MAX_COPY_BYTES
    remaining_writes = _MAX_VALUE_ROWS
    for batch in _batches(keys):
        where = (c.thread_id == source) & tuple_(c.checkpoint_ns, c.checkpoint_id).in_(
            batch
        )
        sqlite = conn.dialect.name == "sqlite"
        raw_size, json_size = (
            await conn.execute(
                select(
                    func.coalesce(func.sum(func.length(c.checkpoint_blob)), 0),
                    func.coalesce(
                        func.sum(_json_bytes(c.metadata_json, sqlite=sqlite)), 0
                    ),
                ).where(where)
            )
        ).one()
        remaining -= raw_size + json_size
        if remaining < 0 or raw_size > _MAX_DECODE_BYTES:
            raise ConversationForkUnavailable("checkpoint_copy_limit")
        rows = (
            await conn.execute(
                select(c.checkpoint_ns, c.checkpoint_type, c.checkpoint_blob)
                .where(where)
                .with_for_update(read=True, nowait=True)
            )
        ).all()
        if len(rows) != len(batch):
            raise ConversationForkUnavailable("checkpoint_disappeared")
        versions.update(
            await asyncio.to_thread(
                _channel_versions,
                cp,
                [
                    (row.checkpoint_ns, row.checkpoint_type, bytes(row.checkpoint_blob))
                    for row in rows
                ],
            )
        )
        if len(versions) > _MAX_VALUE_ROWS:
            raise ConversationForkUnavailable("checkpoint_copy_limit")
        await conn.execute(_copy_rows(ct, "thread_id", target, where))
        # A later turn can append writes to the selected root after its final reply.
        where_writes = (
            (w.thread_id == source)
            & tuple_(w.checkpoint_ns, w.checkpoint_id).in_(batch)
            & ~((w.checkpoint_ns == "") & (w.checkpoint_id == head))
        )
        candidate_writes = (
            select(func.length(w.value_blob).label("size"))
            .where(where_writes)
            .limit(remaining_writes + 1)
            .subquery()
        )
        count, write_bytes = (
            await conn.execute(
                select(
                    func.count(), func.coalesce(func.sum(candidate_writes.c.size), 0)
                )
            )
        ).one()
        remaining_writes -= count
        remaining -= write_bytes
        if remaining < 0 or remaining_writes < 0:
            raise ConversationForkUnavailable("checkpoint_copy_limit")
        await conn.execute(_copy_rows(wt, "thread_id", target, where_writes))
    for batch in _batches(sorted(versions)):
        where_blobs = (b.thread_id == source) & tuple_(
            b.checkpoint_ns, b.channel, b.version
        ).in_(batch)
        count, size = (
            await conn.execute(
                select(
                    func.count(), func.coalesce(func.sum(func.length(b.value_blob)), 0)
                ).where(where_blobs)
            )
        ).one()
        if count != len(batch):
            raise ConversationForkUnavailable("checkpoint_blob_missing")
        remaining -= size
        if remaining < 0:
            raise ConversationForkUnavailable("checkpoint_copy_limit")
        await conn.execute(_copy_rows(bt, "thread_id", target, where_blobs))
    return root_ids
