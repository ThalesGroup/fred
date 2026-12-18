# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Agent-to-agent delegation (#3799).

The caller agent sends a structured brief to another agent of its space or an
ancestor space (a project's team) and gets back a structured result. Identity,
admission, the callee conversation and the limits (at most 3 calls per user
message, enforced by Control Plane with a local guard) stay in the platform
adapter; the tool only names a callee and a brief.
The result follows A2A task states, so a remote callee only changes the transport.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Sequence
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

DelegationStatus = Literal["done", "needs_input", "failed", "timed_out", "busy"]


class DelegationBrief(BaseModel):
    """The callee's only input: no caller history crosses over."""

    model_config = ConfigDict(extra="forbid")

    objective: str = Field(min_length=1, max_length=4000)
    # Facts from the conversation the callee needs, written by the caller.
    context: str | None = Field(default=None, max_length=4000)
    # Exact names and identifiers of the documents the callee should use, when known.
    documents: str | None = Field(default=None, max_length=2000)
    expected_output: str = Field(min_length=1, max_length=2000)
    constraints: str | None = Field(default=None, max_length=2000)


class CallableAgentProfile(BaseModel):
    """Current name and description of one callable agent, read at turn start."""

    model_config = ConfigDict(frozen=True)

    agent_instance_id: str
    name: str
    description: str | None = None


class DelegationSource(BaseModel):
    """A document the callee read or retrieved while answering."""

    model_config = ConfigDict(frozen=True)

    uid: str
    # Unknown when the callee only read the document by its uid.
    title: str | None = None
    page: int | None = None


class DelegationResult(BaseModel):
    """What enters the caller's context; the full exchange stays in the child session."""

    model_config = ConfigDict(frozen=True)

    status: DelegationStatus
    agent_instance_id: str
    agent_name: str | None = None
    answer: str = ""
    truncated: bool = False
    sources: tuple[DelegationSource, ...] = ()
    child_session_id: str | None = None
    # Why a call did not finish; a stable code, never upstream content.
    reason: str | None = None
    # Reserved and always empty in V1: callee outputs as artifacts come later.
    artifacts: tuple[str, ...] = ()


class AgentDelegationPort(ABC):
    """Run another agent instance of its space or an ancestor space (a
    project's team) for the current person.

    The runtime offers this port only to a top-level run: a callee never gets it,
    so a callee cannot delegate again.
    """

    @property
    def mentioned_agent_ids(self) -> tuple[str, ...]:
        """Agents (mentions of kind `agent`) in this turn's message, unfiltered.

        The capability intersects them with its allowlist: a mention can only
        bring an `on_request` agent into the turn, never an unlisted one.
        """
        return ()

    @abstractmethod
    async def profiles(
        self, agent_instance_ids: Sequence[str]
    ) -> list[CallableAgentProfile]:
        """Describe the callable agents the person can currently use."""

    async def available(self) -> list[CallableAgentProfile]:
        """Every agent callable in the conversation's space, the caller excluded:
        the agents at its disposal where it is called."""
        return []

    @abstractmethod
    async def delegate(
        self,
        *,
        agent_instance_id: str,
        brief: DelegationBrief,
        call_id: str,
    ) -> DelegationResult:
        """Run one call; every callee stop becomes a result, never a caller error."""
