# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Read the current durable gates for agent availability."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence, Set
from typing import NamedTuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from control_plane_backend.agent_instances.suspension import ReadinessVerdict
from control_plane_backend.models.capability_preparation_models import (
    CapabilityPreparationRow,
)


class PreparationStatus(NamedTuple):
    capability_id: str
    state: str
    error_detail: str | None
    result_reference: str | None
    gates_readiness: bool
    error_code: str | None = None


def _policy_blocked(row: CapabilityPreparationRow | PreparationStatus) -> bool:
    return row.state == "failed" and row.error_code == "content_policy_blocked"


def _verdict(
    rows: Sequence[CapabilityPreparationRow | PreparationStatus],
) -> ReadinessVerdict:
    blocked = sorted(
        (row for row in rows if row.state != "succeeded"),
        key=lambda row: row.capability_id,
    )
    if not blocked:
        return ReadinessVerdict(ready=True)
    failed = next((row for row in blocked if row.state == "failed"), None)
    detail = None
    if any(
        _policy_blocked(row) and row.capability_id == "word_template" for row in blocked
    ):
        detail = "word_template_policy_blocked"
    elif failed is not None and _policy_blocked(failed):
        detail = "content_policy_blocked"
    elif failed is not None:
        detail = failed.error_detail or (
            f"Preparation failed for capability '{failed.capability_id}'."
        )
    return ReadinessVerdict(
        ready=False,
        capability_ids=tuple(row.capability_id for row in blocked),
        detail=detail,
    )


async def current_agent_preparations(
    session: AsyncSession, *, team_id: str, agent_instance_id: str
) -> list[PreparationStatus]:
    """Read plain values that survive the transaction used for optional trace reads."""
    rows = await session.execute(
        select(
            CapabilityPreparationRow.capability_id,
            CapabilityPreparationRow.state,
            CapabilityPreparationRow.error_detail,
            CapabilityPreparationRow.result_reference,
            CapabilityPreparationRow.gates_readiness,
            CapabilityPreparationRow.error_code,
        ).where(
            CapabilityPreparationRow.owner_kind == "agent",
            CapabilityPreparationRow.team_id == team_id,
            CapabilityPreparationRow.owner_id == agent_instance_id,
            CapabilityPreparationRow.is_current.is_(True),
        )
    )
    return [PreparationStatus(*row) for row in rows]


def preparation_snapshot(
    rows: Sequence[PreparationStatus], active_ids: Set[str] | None = None
) -> tuple[dict[str, str], ReadinessVerdict | None]:
    """Keep inactive tools' assets without using their results or readiness gates."""
    if active_ids is not None:
        rows = [
            row
            for row in rows
            if row.capability_id in active_ids or _policy_blocked(row)
        ]
    results = {
        row.capability_id: row.result_reference
        for row in rows
        if row.state == "succeeded" and row.result_reference is not None
    }
    gates = [row for row in rows if row.gates_readiness]
    return results, _verdict(gates) if gates else None


async def current_agent_snapshot(
    session: AsyncSession, *, team_id: str, agent_instance_id: str
) -> tuple[dict[str, str], ReadinessVerdict | None]:
    """Read result references and readiness from the same current-row snapshot."""
    return preparation_snapshot(
        await current_agent_preparations(
            session, team_id=team_id, agent_instance_id=agent_instance_id
        )
    )


async def agent_preparation_readiness(
    session: AsyncSession,
    *,
    team_id: str,
    agent_instance_ids: Sequence[str],
    active_ids_by_agent: Mapping[str, Set[str]] | None = None,
) -> dict[str, ReadinessVerdict]:
    """Batch current gating rows so one listing never performs an N+1 read."""
    result: dict[str, ReadinessVerdict] = {}
    for start in range(0, len(agent_instance_ids), 500):
        ids = agent_instance_ids[start : start + 500]
        rows = (
            (
                await session.execute(
                    select(CapabilityPreparationRow).where(
                        CapabilityPreparationRow.owner_kind == "agent",
                        CapabilityPreparationRow.team_id == team_id,
                        CapabilityPreparationRow.owner_id.in_(ids),
                        CapabilityPreparationRow.is_current.is_(True),
                        CapabilityPreparationRow.gates_readiness.is_(True),
                    )
                )
            )
            .scalars()
            .all()
        )
        by_agent: dict[str, list[CapabilityPreparationRow]] = defaultdict(list)
        for row in rows:
            if (
                active_ids_by_agent is None
                or row.capability_id in active_ids_by_agent.get(row.owner_id, ())
                or _policy_blocked(row)
            ):
                by_agent[row.owner_id].append(row)
        result.update(
            {owner_id: _verdict(items) for owner_id, items in by_agent.items()}
        )
    return result
