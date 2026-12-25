# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Bounded read-only delegation evidence in the owning fork's history transaction."""

from __future__ import annotations

import json
from typing import Any

from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.history_schema import (
    ChatMessage,
    ChatMetadata,
    DelegationSnapshot,
)
from sqlalchemy import LargeBinary, Text, cast, func, select

_MAX_MESSAGES = 1000
_MAX_BYTES = 8 * 1024 * 1024
_MAX_CALLS = 100


def delegation_results(rows):
    calls = {
        (row.exchange_id, part.get("call_id"))
        for row in rows
        for part in row.parts_json or []
        if part.get("type") == "tool_call" and part.get("name") == "delegate"
    }
    for row in rows:
        for part in row.parts_json or []:
            if (
                part.get("type") != "tool_result"
                or (row.exchange_id, part.get("call_id")) not in calls
            ):
                continue
            try:
                result = json.loads(part["content"])
            except (ValueError, TypeError, KeyError):
                continue
            if isinstance(result, dict) and result.get("child_session_id"):
                yield row, part, result


def snapshot_key(row, part) -> str:
    return f"{row.rank}:{part['call_id']}"


async def plan_delegations(
    session, cp, rows, association, grants
) -> dict[str, dict[str, Any]]:
    """CP supplies current child associations; SQL checks provenance, never grants access."""
    remaining_rows, remaining_bytes = _MAX_MESSAGES, _MAX_BYTES
    snapshots = {}
    grants_by_id = {str(item["session_id"]): item for item in grants}
    for row, part, result in delegation_results(rows):
        if len(snapshots) >= _MAX_CALLS:
            raise ValueError("fork_delegation_copy_limit")
        retained = part.get("delegation_snapshot")
        if retained is not None:
            snapshot = DelegationSnapshot.model_validate(retained).model_dump(
                mode="json"
            )
        else:
            child = result["child_session_id"]
            grant = grants_by_id.get(child)
            snapshot = {"status": "unavailable", "messages": []}
            if grant is not None:
                if grant["parent_exchange_id"] != row.exchange_id or str(
                    grant["agent_instance_id"]
                ) != result.get("agent_instance_id"):
                    raise ValueError("fork_delegation_scope_mismatch")
                binding = {
                    **association,
                    "instance_id": str(grant["agent_instance_id"]),
                    "template_id": str(grant["template_id"]),
                }
                owner = cp.thread_owner_table
                actual = (
                    await session.execute(
                        select(owner.c.user_id, owner.c.binding_json).where(
                            owner.c.thread_id == child
                        )
                    )
                ).first()
                if actual is not None:
                    if (
                        actual.user_id != association["subject_id"]
                        or actual.binding_json != binding
                    ):
                        raise ValueError("fork_delegation_scope_mismatch")
                    h = SessionHistoryRow.__table__.c
                    prefix = (
                        (h.session_id == child)
                        & (h.timestamp <= row.timestamp)
                        & h.delivery_state.is_distinct_from("pending")
                    )

                    def size(column):
                        return (
                            func.octet_length(cast(column, Text))
                            if cp.store.engine.dialect.name == "postgresql"
                            else func.length(cast(column, LargeBinary))
                        )

                    candidates = (
                        select(
                            (
                                func.coalesce(size(h.parts_json), 0)
                                + func.coalesce(size(h.metadata_json), 0)
                            ).label("size")
                        )
                        .where(prefix)
                        .limit(remaining_rows + 1)
                        .subquery()
                    )
                    count, byte_count = (
                        await session.execute(
                            select(
                                func.count(),
                                func.coalesce(func.sum(candidates.c.size), 0),
                            )
                        )
                    ).one()
                    if count > remaining_rows or byte_count > remaining_bytes:
                        raise ValueError("fork_delegation_copy_limit")
                    messages = []
                    data = await session.execute(
                        select(
                            h.session_id,
                            h.user_id,
                            h.space_id,
                            h.agent_instance_id,
                            h.exchange_id,
                            h.rank,
                            h.timestamp,
                            h.role,
                            h.channel,
                            h.parts_json,
                            h.metadata_json,
                        )
                        .where(prefix)
                        .order_by(h.rank)
                    )
                    for item in data:
                        if (
                            item.user_id != association["subject_id"]
                            or item.space_id != association["space_id"]
                            or item.agent_instance_id != binding["instance_id"]
                        ):
                            raise ValueError("fork_delegation_scope_mismatch")
                        message = ChatMessage(
                            session_id=child,
                            exchange_id=item.exchange_id or "",
                            rank=item.rank,
                            timestamp=item.timestamp,
                            role=item.role,
                            channel=item.channel,
                            parts=item.parts_json or [],
                            metadata=ChatMetadata.model_validate(
                                item.metadata_json or {}
                            ),
                        )
                        messages.append(message.model_dump(mode="json"))
                    if messages:
                        snapshot = {
                            "status": "copied"
                            if any(
                                m["role"] == "assistant" and m["channel"] == "final"
                                for m in messages
                            )
                            else "partial",
                            "messages": messages,
                        }
        # A child cannot delegate. Reject recursive archives rather than decoding
        # or presenting an unbounded graph as another conversation's evidence.
        if any(
            p.get("delegation_snapshot")
            for m in snapshot["messages"]
            for p in m["parts"]
        ):
            raise ValueError("fork_delegation_depth")
        remaining_rows -= len(snapshot["messages"])
        remaining_bytes -= len(json.dumps(snapshot, ensure_ascii=False).encode())
        if remaining_rows < 0 or remaining_bytes < 0:
            raise ValueError("fork_delegation_copy_limit")
        snapshots[snapshot_key(row, part)] = snapshot
    return snapshots
