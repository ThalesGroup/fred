# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, cast

from fred_core.history.history_models import SessionEditingVersionRow
from fred_sdk.contracts.capability import AgentCapability
from sqlalchemy import Table, Text, func, insert, literal, select, text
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
    quote = conn.dialect.identifier_preparer.quote
    tables = set()
    for cap_id in registry.ids():
        capability = registry.capability(cap_id)
        tables.update(
            table.__table__.name
            for table in capability.manifest.tables
            if table.__table__.name
            in (
                *capability.conversation_state_tables,
                *capability.conversation_cleanup_tables,
            )
        )
    for name in sorted(tables):
        await conn.execute(
            text(f"DELETE FROM {quote(name)} WHERE session_id = :session"),
            {"session": session_id},
        )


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
    quote = conn.dialect.identifier_preparer.quote
    versions: list[str] = []
    for cap_id, state in tables.items():
        can_capture = True
        for table in state.tables:
            if "user_id" not in table.c:
                continue
            criteria = [table.c.session_id == session_id, table.c.user_id == user_id]
            if "agent_instance_id" in table.c:
                criteria.append(table.c.agent_instance_id == instance_id)
            if "base_content" in table.c:
                criteria.append(table.c.base_content.is_not(None))
            if not await conn.scalar(select(select(1).where(*criteria).exists())):
                can_capture = False
                break
        if not can_capture:
            continue
        allowed_keys = await state.capability.conversation_state_keys(conn, session_id)
        projections = []
        params: dict[str, Any] = {
            "session": session_id,
            "agent": instance_id,
            "owner": user_id,
            "capability": cap_id,
            "max_size": _MAX_VERSION_BYTES,
        }
        estimated_bytes = 0
        for index, table in enumerate(state.tables):
            agent = (
                " AND agent_instance_id = :agent"
                if "agent_instance_id" in table.c
                else ""
            )
            owner = " AND user_id = :owner" if "user_id" in table.c else ""
            allowed = ""
            for (table_name, key), keys in allowed_keys.items():
                if table_name == table.name and key in table.c:
                    param = f"key_{index}_{len(params)}"
                    params[param] = list(keys)
                    allowed += f" AND {quote(key)} = ANY(CAST(:{param} AS text[]))"
            rows = f"SELECT * FROM {quote(table.name)} WHERE session_id = :session{agent}{owner}{allowed} LIMIT {_MAX_TABLE_ROWS + 1}"
            size = (
                await conn.execute(
                    text(
                        f"SELECT count(*), coalesce(sum(pg_column_size(rows)), 0) FROM ({rows}) AS rows"
                    ),
                    params,
                )
            ).one()
            estimated_bytes += size[1]
            if size[0] > _MAX_TABLE_ROWS or estimated_bytes > _MAX_VERSION_BYTES:
                raise ValueError("editing_version_limit")
            projections.append(f"""
                SELECT CAST(:table_{index} AS text) AS name, jsonb_agg(to_jsonb(rows) - 'session_id' ORDER BY to_jsonb(rows)) AS data
                FROM ({rows}) AS rows
            """)
            params[f"table_{index}"] = table.name
        union = " UNION ALL ".join(projections)
        version = (
            await conn.execute(
                text(f"""
            WITH state AS (
                SELECT jsonb_object_agg(name, data) FILTER (WHERE data IS NOT NULL) AS value FROM ({union}) parts
            ), candidate AS (
                SELECT value, encode(sha256(convert_to(CAST(value AS text), 'UTF8')), 'hex') AS id
                FROM state WHERE value IS NOT NULL
            ), saved AS (
                INSERT INTO session_editing_versions (session_id, version_id, user_id, capability_id, state)
                SELECT :session, id, :owner, :capability, value FROM candidate
                WHERE octet_length(CAST(value AS text)) <= :max_size ON CONFLICT DO NOTHING
            ) SELECT id, octet_length(CAST(value AS text)) AS size FROM candidate
        """),
                params,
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
    quote = conn.dialect.identifier_preparer.quote
    for version_id, capability in active:
        if capability not in tables:
            raise ValueError("editing_version_unavailable")
        for destination in tables[capability].tables:
            name = quote(destination.name)
            await conn.execute(
                text(f"""
                INSERT INTO {name}
                SELECT (jsonb_populate_record(CAST(NULL AS {name}), item || jsonb_build_object('session_id', CAST(:target AS text)))).*
                FROM session_editing_versions
                CROSS JOIN LATERAL jsonb_array_elements(state -> CAST(:table AS text)) item
                WHERE session_id = :target AND version_id = :version AND user_id = :owner
            """),
                {
                    "target": target,
                    "table": destination.name,
                    "version": version_id,
                    "owner": user_id,
                },
            )
