# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Server-bound request shared by managed turns and local SDK composition."""

from __future__ import annotations

import asyncio
from typing import Any

from fred_core.documents.selection import DocumentScope
from fred_core.security.structure import KeycloakUser
from fred_sdk.contracts.context import ConversationTurn
from fred_sdk.contracts.execution import PromptUse
from fred_sdk.contracts.models import TuningValue
from fred_sdk.contracts.runtime import InterruptedAction
from pydantic import BaseModel, Field, PrivateAttr, model_validator

from fred_runtime.model_routing.turn import TurnAuthority
from fred_runtime.runtime_support.active_turn import ActiveTurn
from fred_runtime.runtime_support.checkpoints import CheckpointWriteObservation


class _AgentExecuteRequest(BaseModel):
    _document_scope: DocumentScope = PrivateAttr(default_factory=DocumentScope)

    _turn_authority: TurnAuthority | None = PrivateAttr(default=None)
    _active_turn: ActiveTurn | None = PrivateAttr(default=None)
    _checkpoint_write: CheckpointWriteObservation | None = PrivateAttr(default=None)
    _title_task: asyncio.Task[str | None] | None = PrivateAttr(default=None)
    # Stamp only after the resume claim starts; HTTP admission alone is not an answer.
    _hitl_resume_started: bool = PrivateAttr(default=False)
    """
    Input payload for the agent execution endpoints.

    Normal turn:
    ```json
    {"agent_id": "sentinel.react.v2", "message": "hello", "context": {"session_id": "..."}}
    ```

    HITL resume (message may be empty — graph resumes from the checkpointed interrupt):
    ```json
    {"agent_id": "sentinel.react.v2", "message": "", "context": {"session_id": "..."},
     "resume_payload": {"approved": true, "exchange_id": "..."}}
    ```
    """

    _verified_user: KeycloakUser | None = PrivateAttr(default=None)
    _conversation_target_options: dict[str, dict[str, Any]] = PrivateAttr(
        default_factory=dict
    )

    agent_id: str | None = Field(default=None, min_length=1)
    agent_instance_id: str | None = Field(default=None, min_length=1)
    message: str = Field(default="")
    attachment_ids: list[str] = Field(default_factory=list)
    prompt_uses: list[PromptUse] = Field(default_factory=list, max_length=20)
    context: dict[str, Any] | None = None
    pending_message_id: str | None = None
    interrupt_id: str | None = Field(default=None, min_length=1)
    occurrence_id: str | None = Field(default=None, min_length=1)
    resume_payload: Any | None = Field(
        default=None,
        description=(
            "HITL resume data returned by the caller after an AwaitingHumanRuntimeEvent. "
            "When set, the graph is resumed from its checkpointed interrupt state using "
            "LangGraph Command(resume=...) — the message field is ignored."
        ),
    )
    invocation_turns: tuple[ConversationTurn, ...] = Field(
        default=(),
        description="Prior conversation turns forwarded by the calling agent.",
    )
    interrupted_action: InterruptedAction | None = None
    interruption_id: str | None = Field(default=None, min_length=1)
    inline_tuning: dict[str, TuningValue] | None = Field(
        default=None,
        description="Optional inline tuning overrides. Honored only in agent_id (direct template) mode.",
    )
    turn_options: dict[str, dict[str, Any]] = Field(
        default_factory=dict,
        description=(
            "Per-capability typed chat-time values keyed by capability id "
            "(#1976). Validated pre-stream against each capability's "
            "TurnOptionsModel; the middleware receives only its own typed slice."
        ),
    )
    # Server-derived, never caller-supplied: the occurrences already pending
    # when this resume arrived, stamped by `_authorize_and_resolve` from the
    # admission gate's own checkpoint read. See `_write_turn_history`.
    previously_pending_occurrence_ids: tuple[str, ...] = ()

    @model_validator(mode="after")
    def _require_message_or_resume(self) -> "_AgentExecuteRequest":
        """
        Validate the execution target and turn shape for one request.

        Why this exists:
        - the pod now supports both direct template execution (`agent_id`) and
          managed instance execution (`agent_instance_id`), but exactly one
          target must be provided

        How to use it:
        - validation runs automatically when FastAPI parses the request body

        Example:
        - `{"agent_instance_id": "uuid", "message": "hello"}`
        """

        if bool(self.agent_id) == bool(self.agent_instance_id):
            raise ValueError("Provide exactly one of agent_id or agent_instance_id")
        if (
            self.resume_payload is None
            and self.interrupted_action != "continue"
            and not self.message.strip()
        ):
            raise ValueError("message is required when resume_payload is not set")
        if self.pending_message_id and (
            not self.agent_instance_id
            or self.resume_payload is not None
            or self.interrupted_action is not None
            or not self.message.strip()
        ):
            raise ValueError("pending_message_id requires an ordinary text turn")
        return self
