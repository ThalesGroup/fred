# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import cast

from fred_core.history.history_models import SessionEditingVersionRow
from fred_sdk.contracts.capability import AgentCapability
from sqlalchemy import (
    Table,
    Text,
    any_,
    column,
    delete,
    func,
    insert,
    literal,
    select,
    true,
    union_all,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, aggregate_order_by
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession
from sqlalchemy.sql import ColumnElement, Select

from fred_runtime.capabilities.registry import CapabilityRegistry

EDITING_VERSIONS_KEY = "_editing_versions"
_MAX_VERSION_BYTES = 192 * 1024 * 1024
_MAX_BRANCH_VERSION_BYTES = 384 * 1024 * 1024
_MAX_TABLE_ROWS = 10000


@dataclass(frozen=True)
class EditingState:
    capability: AgentCapability
    tables: tuple[Table, ...]


EditingTables = Mapping[str, EditingState]


def conversation_publishers(active: EditingTables | None) -> dict[str, AgentCapability]:
    return {
        kind: state.capability
        for state in (active or {}).values()
        if (kind := state.capability.conversation_publication_kind) is not None
    }


def editing_tables(
    registry: CapabilityRegistry | None, capabilities: Sequence[str]
) -> dict[str, EditingState]:
    if registry is None:
        return {}
    result: dict[str, EditingState] = {}
    for cap_id in capabilities:
        if cap_id not in registry:
            continue
        capability = registry.capability(cap_id)
        tables = {
            table.__table__.name: table.__table__
            for table in capability.manifest.tables
        }
        registered = tuple(
            tables[name]
            for name in capability.conversation_state_tables
            if name in tables and "session_id" in tables[name].c
        )
        if registered:
            result[cap_id] = EditingState(capability, registered)
    return result


async def erase_editing_state(
    session: AsyncSession, session_id: str, registry: CapabilityRegistry
) -> None:
    conn = await session.connection()
    tables: dict[str, Table] = {}
    for cap_id in registry.ids():
        capability = registry.capability(cap_id)
        tables.update(
            (model.__table__.name, model.__table__)
            for model in capability.manifest.tables
            if model.__table__.name
            in (
                *capability.conversation_state_tables,
                *capability.conversation_cleanup_tables,
            )
        )
    for _, table in sorted(tables.items()):
        await conn.execute(delete(table).where(table.c.session_id == session_id))


async def capture_editing_versions(
    session: AsyncSession,
    session_id: str,
    user_id: str,
    instance_id: str,
    tables: EditingTables,
) -> list[str]:
    conn = await session.connection()
    if conn.dialect.name != "postgresql":
        return []
    version_table = cast(Table, SessionEditingVersionRow.__table__)
    versions: list[str] = []
    for cap_id, state in tables.items():
        can_capture = True
        for table in state.tables:
            if "user_id" not in table.c:
                continue
            criteria = [table.c.session_id == session_id, table.c.user_id == user_id]
            if "agent_instance_id" in table.c:
                criteria.append(table.c.agent_instance_id == instance_id)
            if not await conn.scalar(select(select(1).where(*criteria).exists())):
                can_capture = False
                break
        if not can_capture:
            continue
        allowed_keys = await state.capability.conversation_state_keys(conn, session_id)
        if allowed_keys is None:
            continue
        projections: list[Select] = []
        estimated_bytes = 0
        for table in state.tables:
            criteria = [table.c.session_id == session_id]
            if "agent_instance_id" in table.c:
                criteria.append(table.c.agent_instance_id == instance_id)
            if "user_id" in table.c:
                criteria.append(table.c.user_id == user_id)
            for (table_name, key), keys in allowed_keys.items():
                if table_name == table.name and key in table.c:
                    criteria.append(
                        table.c[key] == any_(literal(list(keys), ARRAY(Text)))
                    )
            rows = select(table).where(*criteria).limit(_MAX_TABLE_ROWS + 1).subquery()
            row_count, row_bytes = (
                await conn.execute(
                    select(
                        func.count(),
                        func.coalesce(
                            func.sum(func.pg_column_size(rows.table_valued())), 0
                        ),
                    ).select_from(rows)
                )
            ).one()
            estimated_bytes += row_bytes
            if row_count > _MAX_TABLE_ROWS or estimated_bytes > _MAX_VERSION_BYTES:
                raise ValueError("editing_version_limit")
            json_row = func.to_jsonb(rows.table_valued(), type_=JSONB)
            projections.append(
                select(
                    literal(table.name, Text()).label("name"),
                    func.jsonb_agg(
                        aggregate_order_by(
                            json_row.op("-")(literal("session_id", Text())), json_row
                        ),
                        type_=JSONB,
                    ).label("data"),
                ).select_from(rows)
            )
        parts = union_all(*projections).subquery()
        snapshot = select(
            func.jsonb_object_agg(parts.c.name, parts.c.data, type_=JSONB)
            .filter(parts.c.data.is_not(None))
            .label("value")
        ).cte("snapshot")
        digest = func.encode(
            func.sha256(func.convert_to(snapshot.c.value.cast(Text), "UTF8")), "hex"
        )
        candidate = (
            select(snapshot.c.value, digest.label("id"))
            .where(snapshot.c.value.is_not(None))
            .cte("candidate")
        )
        size = func.octet_length(candidate.c.value.cast(Text))
        saved = (
            pg_insert(version_table)
            .from_select(
                ["session_id", "version_id", "user_id", "capability_id", "state"],
                select(
                    literal(session_id),
                    candidate.c.id,
                    literal(user_id),
                    literal(cap_id),
                    candidate.c.value,
                ).where(size <= _MAX_VERSION_BYTES),
            )
            .on_conflict_do_nothing()
            .cte("saved")
        )
        version = (
            await conn.execute(
                select(candidate.c.id, size.label("size")).add_cte(saved)
            )
        ).one_or_none()
        if version:
            if version.size > _MAX_VERSION_BYTES:
                raise ValueError("editing_version_limit")
            versions.append(version.id)
    return versions


async def copy_editing_versions(
    conn: AsyncConnection,
    source: str,
    target: str,
    user_id: str,
    included: Select,
    selected: list[str],
    registry: CapabilityRegistry | None,
) -> None:
    table = cast(Table, SessionEditingVersionRow.__table__)
    candidate: ColumnElement[bool] = (
        (table.c.session_id == source)
        & (table.c.user_id == user_id)
        & table.c.version_id.in_(included)
    )
    total = await conn.scalar(
        select(func.sum(func.octet_length(table.c.state.cast(Text)))).where(candidate)
    )
    if not total:
        if selected:
            raise ValueError("editing_version_unavailable")
        return
    if total > _MAX_BRANCH_VERSION_BYTES:
        raise ValueError("editing_version_limit")
    if registry is not None:
        capabilities = await conn.scalars(
            select(table.c.capability_id).where(candidate).distinct()
        )
        remaining_bytes = _MAX_BRANCH_VERSION_BYTES - total
        for capability_id in capabilities:
            if capability_id in registry:
                remaining_bytes -= await registry.capability(
                    capability_id
                ).copy_conversation_version_assets(
                    conn,
                    source,
                    target,
                    select(table.c.state).where(
                        candidate, table.c.capability_id == capability_id
                    ),
                    remaining_bytes,
                )
    await conn.execute(
        insert(table).from_select(
            [column.name for column in table.c],
            select(
                *(
                    literal(target) if column.name == "session_id" else column
                    for column in table.c
                )
            ).where(candidate),
        )
    )
    if not selected:
        return
    active = (
        await conn.execute(
            select(table.c.version_id, table.c.capability_id).where(
                table.c.session_id == target,
                table.c.user_id == user_id,
                table.c.version_id.in_(selected),
            )
        )
    ).all()
    if len(active) != len(selected):
        raise ValueError("editing_version_unavailable")
    tables = editing_tables(registry, [row.capability_id for row in active])
    for version_id, capability in active:
        if capability not in tables:
            raise ValueError("editing_version_unavailable")
        for destination in tables[capability].tables:
            records = (
                func.jsonb_to_recordset(table.c.state[destination.name])
                .table_valued(
                    *(
                        column(c.name, c.type)
                        for c in destination.c
                        if c.name != "session_id"
                    )
                )
                .render_derived(with_types=True)
                .lateral()
            )
            await conn.execute(
                insert(destination).from_select(
                    list(destination.c.keys()),
                    select(
                        *(
                            literal(target)
                            if c.name == "session_id"
                            else records.c[c.name]
                            for c in destination.c
                        )
                    )
                    .select_from(table.join(records, true()))
                    .where(
                        table.c.session_id == target,
                        table.c.version_id == version_id,
                        table.c.user_id == user_id,
                    ),
                )
            )
