# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Typed activity receipts and anonymous daily counts, under the turn's SQL fence."""

from __future__ import annotations

import logging
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID, uuid4

from fred_sdk.contracts.skills import SkillLoadAttribution
from fred_sdk.contracts.weaver import WeaverRuntimeBinding
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from fred_runtime.runtime_support.active_turn import ActiveTurn
from fred_runtime.runtime_support.run_scope import RunScope, complete_cleanup

Outcome = Literal["succeeded", "failed", "cancelled", "awaiting_human"]
logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ActivityFact:
    organization_id: UUID
    space_id: UUID
    space_kind: str
    conversation_id: UUID
    execution_id: UUID
    kind: Literal["turn", "tool", "skill"]
    occurrence_id: str
    occurred_at: datetime
    user_id: str
    agent_instance_id: UUID
    agent_space_id: UUID
    collective_agent: bool
    delegated: bool
    outcome: Outcome
    earliest_failed_tool_at: datetime | None = None
    earliest_failed_skill_at: datetime | None = None
    agent_name: str | None = None
    tool_name: str | None = None
    capability_id: str | None = None
    skill_id: str | None = None
    skill_space_id: UUID | None = None
    skill_name: str | None = None
    skill_builtin: bool | None = None
    skill_origin: Literal["user", "agent"] | None = None
    collective_skill: bool | None = None

    async def save(self, sql: AsyncSession) -> None:
        """The receipt and increment commit together; replay never increments again."""
        values = asdict(self)
        result = await sql.execute(
            text("""
                INSERT INTO runtime_activity (
                    organization_id, space_id, space_kind, conversation_id, execution_id,
                    kind, occurrence_id, occurred_at, user_id, agent_instance_id,
                    agent_space_id, agent_name, collective_agent, delegated, outcome,
                    tool_name, capability_id, skill_id, skill_space_id, skill_name,
                    skill_builtin, skill_origin, collective_skill, earliest_failed_tool_at, earliest_failed_skill_at
                ) VALUES (
                    :organization_id, :space_id, :space_kind, :conversation_id, :execution_id,
                    :kind, :occurrence_id, :occurred_at, :user_id, :agent_instance_id,
                    :agent_space_id, :agent_name, :collective_agent, :delegated, :outcome,
                    :tool_name, :capability_id, :skill_id, :skill_space_id, :skill_name,
                    :skill_builtin, :skill_origin, :collective_skill, :earliest_failed_tool_at, :earliest_failed_skill_at
                ) ON CONFLICT (execution_id, kind, occurrence_id) DO NOTHING
                RETURNING execution_id
            """),
            values,
        )
        if result.scalar_one_or_none() is None:
            existing = (
                (
                    await sql.execute(
                        text("""
                            SELECT * FROM runtime_activity
                            WHERE execution_id = :execution_id AND kind = :kind
                            AND occurrence_id = :occurrence_id
                        """),
                        values,
                    )
                )
                .mappings()
                .one()
            )
            # A replay can observe another wall-clock instant, never another fact.
            if any(
                existing[key] != value
                for key, value in values.items()
                if key != "occurred_at"
            ):
                raise ValueError("Contradictory activity receipt")
            return
        if self.space_kind not in {"team", "project"}:
            return
        # Null is absence of an admissible dimension, never a private pseudonym.
        public_agent = self.kind == "turn" and self.collective_agent
        public_skill = self.kind == "skill" and self.collective_skill
        aggregate = {
            "day": self.occurred_at.astimezone(timezone.utc).date(),
            "organization_id": self.organization_id,
            "space_id": self.space_id,
            "kind": self.kind,
            "agent_instance_id": self.agent_instance_id if public_agent else None,
            "agent_space_id": self.agent_space_id if public_agent else None,
            "agent_name": self.agent_name if public_agent else None,
            "delegated": self.delegated if self.kind == "turn" else False,
            "tool_name": self.tool_name,
            "capability_id": self.capability_id,
            "skill_id": self.skill_id if public_skill else None,
            "skill_space_id": self.skill_space_id
            if public_skill and not self.skill_builtin
            else None,
            "skill_name": self.skill_name if public_skill else None,
            "skill_builtin": bool(self.skill_builtin) if public_skill else False,
            "skill_origin": self.skill_origin,
            "successes": int(self.outcome == "succeeded"),
            "failures": int(self.outcome == "failed"),
            "cancelled": int(self.outcome == "cancelled"),
            "awaiting_human": int(self.outcome == "awaiting_human"),
            "earliest_failed_tool_at": self.earliest_failed_tool_at,
            "earliest_failed_skill_at": self.earliest_failed_skill_at,
        }
        await sql.execute(
            text("""
                INSERT INTO runtime_activity_daily (
                    day, organization_id, space_id, kind, agent_instance_id, agent_space_id,
                    agent_name, delegated, tool_name, capability_id, skill_id, skill_space_id,
                    skill_name, skill_builtin, skill_origin, successes, failures, cancelled,
                    awaiting_human, earliest_failed_tool_at, earliest_failed_skill_at
                ) VALUES (
                    :day, :organization_id, :space_id, :kind, :agent_instance_id, :agent_space_id,
                    :agent_name, :delegated, :tool_name, :capability_id, :skill_id, :skill_space_id,
                    :skill_name, :skill_builtin, :skill_origin, :successes, :failures, :cancelled,
                    :awaiting_human, :earliest_failed_tool_at, :earliest_failed_skill_at
                ) ON CONFLICT ON CONSTRAINT runtime_activity_daily_dimensions DO UPDATE SET
                    agent_name = EXCLUDED.agent_name, skill_name = EXCLUDED.skill_name,
                    successes = runtime_activity_daily.successes + EXCLUDED.successes,
                    failures = runtime_activity_daily.failures + EXCLUDED.failures,
                    cancelled = runtime_activity_daily.cancelled + EXCLUDED.cancelled,
                    awaiting_human = runtime_activity_daily.awaiting_human + EXCLUDED.awaiting_human,
                    earliest_failed_tool_at = LEAST(runtime_activity_daily.earliest_failed_tool_at, EXCLUDED.earliest_failed_tool_at),
                    earliest_failed_skill_at = LEAST(runtime_activity_daily.earliest_failed_skill_at, EXCLUDED.earliest_failed_skill_at)
            """),
            aggregate,
        )


class TurnActivity:
    """Admission-bound provenance; no model content, queue or authority refresh."""

    def __init__(
        self,
        binding: WeaverRuntimeBinding,
        execution_id: str,
        lease: ActiveTurn,
        *,
        delegated: bool,
    ) -> None:
        self.binding = binding
        self.execution_id = UUID(execution_id)
        self.lease = lease
        self.delegated = delegated
        self.terminal: ActivityFact | None = None
        self.earliest_failed_tool_at: datetime | None = None
        self.earliest_failed_skill_at: datetime | None = None

    def fact(
        self,
        kind: Literal["turn", "tool", "skill"],
        occurrence_id: str,
        outcome: Outcome,
        **details,
    ) -> ActivityFact:
        binding = self.binding
        agent_space = binding.agent_space_id or binding.space.id
        return ActivityFact(
            organization_id=binding.space.organization_id,
            space_id=binding.space.id,
            space_kind=binding.space.kind,
            conversation_id=UUID(self.lease.session_id),
            execution_id=self.execution_id,
            kind=kind,
            occurrence_id=occurrence_id,
            occurred_at=datetime.now(timezone.utc),
            user_id=binding.subject_id,
            agent_instance_id=binding.agent.instance_id,
            agent_name=binding.agent.display_name,
            agent_space_id=agent_space,
            collective_agent=self.collective_space(agent_space),
            delegated=self.delegated,
            outcome=outcome,
            **details,
        )

    def collective_space(self, space_id: UUID) -> bool:
        if space_id == self.binding.space.id:
            return self.binding.space.kind in {"organization", "team", "project"}
        return any(
            item.space_id == space_id
            and item.kind in {"organization", "team", "project"}
            for item in self.binding.space_contexts
        )

    async def save(self, fact: ActivityFact) -> None:
        # One receipt and one aggregate key per transaction: concurrent tools have
        # the same lock order (lease, receipt, aggregate), with no network in it.
        async with self.lease.writing() as sql:
            await fact.save(sql)

    async def skill(self, load: SkillLoadAttribution) -> None:
        space = None if load.builtin else UUID(load.space_id)
        await self.record(
            self.fact(
                "skill",
                load.load_id,
                "succeeded",
                skill_id=load.skill_id,
                skill_space_id=space,
                skill_name=load.name,
                skill_builtin=load.builtin,
                skill_origin=load.origin,
                collective_skill=load.builtin
                or (space is not None and self.collective_space(space)),
            )
        )

    def finish(self, outcome: Outcome) -> None:
        self.terminal = self.fact(
            "turn",
            "turn",
            outcome,
            earliest_failed_tool_at=self.earliest_failed_tool_at,
            earliest_failed_skill_at=self.earliest_failed_skill_at,
        )

    async def record(
        self, fact: ActivityFact, *, session: AsyncSession | None = None
    ) -> None:
        """An analytics failure must not make an executed tool appear retryable."""
        try:
            if session is None:
                await complete_cleanup(self.save(fact))
            else:
                # Roll back both analytics writes before handling the error;
                # the caller's fenced history/publication transaction stays usable.
                async with session.begin_nested():
                    await fact.save(session)
        except Exception as exc:
            if fact.kind == "tool":
                self.earliest_failed_tool_at = min(
                    self.earliest_failed_tool_at or fact.occurred_at, fact.occurred_at
                )
            elif fact.kind == "skill":
                self.earliest_failed_skill_at = min(
                    self.earliest_failed_skill_at or fact.occurred_at, fact.occurred_at
                )
            logger.warning(
                "event=activity_write outcome=failed kind=%s error_type=%s",
                fact.kind,
                type(exc).__name__,
            )


async def record_tool_activity(
    *, tool_name: str, capability_id: str | None, call_id: str | None, outcome: Outcome
) -> None:
    scope = RunScope.current()
    authority = scope.turn_authority if scope else None
    activity = authority.activity if authority else None
    if activity is not None and not activity.lease.lost:
        await activity.record(
            activity.fact(
                "tool",
                call_id or uuid4().hex,
                outcome,
                tool_name=tool_name,
                capability_id=capability_id,
            )
        )
