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

"""Shared capability approval decisions and localized human requests."""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from fred_sdk.contracts.capability import CapabilityContext, HitlGateRequest, HitlSpec
from fred_sdk.contracts.context import BoundRuntimeContext, JsonScalar
from fred_sdk.contracts.models import ToolApprovalPolicy
from fred_sdk.contracts.runtime import (
    AGENT_ACTION_STAGE,
    HumanChoiceOption,
    HumanInputRequest,
    PendingToolCall,
)
from langchain_core.tools import BaseTool

from fred_runtime.execution_errors import localize

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class CapabilityHitlBinding:
    spec: HitlSpec
    context: CapabilityContext[Any, Any]
    tool: Any | None = None


def _truncate_for_human_review(value: object, *, max_chars: int = 1200) -> str:

    try:
        rendered = json.dumps(value, ensure_ascii=False)
    except Exception:
        rendered = str(value)
    if len(rendered) <= max_chars:
        return rendered
    return rendered[: max_chars - 3] + "..."


_APPROVAL = {
    "en": {
        "question_one": "The agent wants to execute {names}. "
        "This may modify state, trigger an external action, or consume a "
        "large number of tokens. Do you want to continue?",
        "question_many": "The agent wants to execute {count} actions: {names}. "
        "These may modify state, trigger external actions, or consume a "
        "large number of tokens. Do you want to continue?",
        "title_one": "Confirm tool execution",
        "title_many": "Confirm {count} tool executions",
        "proceed": "Accept",
        "proceed_one": "Run this tool now.",
        "proceed_many": "Run these tools now.",
        "cancel": "Reject",
        "cancel_one": "Do not run this tool and end the turn.",
        "cancel_many": "Do not run these tools and end the turn.",
    },
    "fr": {
        "question_one": "L'agent souhaite exécuter « {names} ». "
        "Cette action peut modifier un état, déclencher une action externe "
        "ou consommer beaucoup de tokens. Voulez-vous continuer ?",
        "question_many": "L'agent souhaite exécuter {count} actions : {names}. "
        "Ces actions peuvent modifier un état, déclencher des actions externes "
        "ou consommer beaucoup de tokens. Voulez-vous continuer ?",
        "title_one": "Confirmer l'exécution de l'outil",
        "title_many": "Confirmer l'exécution de {count} outils",
        "proceed": "Accepter",
        "proceed_one": "Exécuter cet outil maintenant.",
        "proceed_many": "Exécuter ces outils maintenant.",
        "cancel": "Refuser",
        "cancel_one": "Ne pas exécuter cet outil et terminer le tour.",
        "cancel_many": "Ne pas exécuter ces outils et terminer le tour.",
    },
}


# Bound-tool metadata of a native tool that proposes an agent action: it asks the
# person from inside its call, on a card Control Plane owns, so the pre-call gate
# never asks again and a run nobody can approve never sees it.
PROPOSES_ACTION_METADATA_KEY = "fred.proposes_action"

# What a run that cannot reach a person reads when it calls a tool needing their
# approval anyway (the tool is hidden from it, but a prompt or a result may still name it).
DELEGATED_APPROVAL_REFUSAL = (
    "This tool needs a person's approval, which an agent called by another "
    "agent cannot get: it was not run, and nothing it would do was done. "
    "In your answer, say what you prepared and that this step still needs "
    "the user."
)

_AGENT_ACTION = {
    "en": {
        "title": "Confirm the agent's action",
        "question": "The agent asks to make this change in your space.",
    },
    "fr": {
        "title": "Confirmer l'action de l'agent",
        "question": "L'agent demande à faire cette modification dans votre espace.",
    },
}


def proposes_action(tool: object) -> bool:
    metadata = getattr(tool, "metadata", None)
    return isinstance(metadata, Mapping) and bool(
        metadata.get(PROPOSES_ACTION_METADATA_KEY)
    )


def build_agent_action_request(
    *,
    language: str | None,
    action_id: str,
    tool_call_id: str | None,
    tool_name: str,
    tool_args: Mapping[str, object],
) -> HumanInputRequest:
    """The pause for one proposed agent action: one card per proposal, whose
    occurrence is the proposal's id, so it stays distinct even when a provider
    reuses tool call ids."""

    texts = localize(_AGENT_ACTION, language)
    approval = localize(_APPROVAL, language)
    return HumanInputRequest(
        stage=AGENT_ACTION_STAGE,
        title=texts["title"],
        question=texts["question"],
        choices=(
            HumanChoiceOption(id="proceed", label=approval["proceed"], default=True),
            HumanChoiceOption(id="cancel", label=approval["cancel"]),
        ),
        occurrence_id=action_id,
        pending_calls=(
            PendingToolCall(
                tool_call_id=tool_call_id or "",
                tool_name=tool_name,
                args_preview=_truncate_for_human_review(dict(tool_args)),
            ),
        ),
    )


def exempt_agent_actions(
    policy: ToolApprovalPolicy, tools: Sequence[BaseTool]
) -> ToolApprovalPolicy:
    """The operator policy without the tools that already ask the person."""

    proposing = {tool.name for tool in tools if proposes_action(tool)}
    if not proposing or not proposing.intersection(policy.always_require_tools):
        return policy
    return policy.model_copy(
        update={
            "always_require_tools": tuple(
                name for name in policy.always_require_tools if name not in proposing
            )
        }
    )


def tool_approval_refusal_message(language: str | None) -> str:
    return localize(
        {
            "en": "Request rejected. Pending actions were not executed.",
            "fr": "Demande refusée. Les actions en attente n'ont pas été exécutées.",
        },
        language,
    )


@dataclass(frozen=True)
class GatedToolCall:
    tool_call_id: str | None
    tool_name: str
    tool_args: dict[str, object]
    question: str | None
    # What the capability's card shows for this call (`HitlSpec.metadata`).
    metadata: Mapping[str, JsonScalar] | None = None


def _humanize_tool_name(name: str) -> str:

    return name.replace("_", " ").strip().title()


def _describe_batch(calls: Sequence[GatedToolCall]) -> str:

    order: list[str] = []
    counts: dict[str, int] = {}
    for c in calls:
        if c.tool_name not in counts:
            order.append(c.tool_name)
        counts[c.tool_name] = counts.get(c.tool_name, 0) + 1
    return ", ".join(
        _humanize_tool_name(name) + (f" (×{counts[name]})" if counts[name] > 1 else "")
        for name in order
    )


def build_tool_approval_request(
    *,
    binding: BoundRuntimeContext,
    calls: Sequence[GatedToolCall],
) -> HumanInputRequest:

    if not calls:
        raise ValueError(
            "build_tool_approval_request() requires at least one GatedToolCall; "
            "the caller must only invoke this when the gate has decided at "
            "least one call needs approval."
        )

    texts = localize(_APPROVAL, binding.runtime_context.language)
    count = "one" if len(calls) == 1 else "many"
    pending_calls = tuple(
        PendingToolCall(
            tool_call_id=call.tool_call_id or "",
            tool_name=call.tool_name,
            args_preview=_truncate_for_human_review(call.tool_args),
        )
        for call in calls
    )
    own_question = calls[0].question if len(calls) == 1 else None
    # One call's facts only: a batch has no single subject they could describe.
    metadata = dict(calls[0].metadata or {}) if len(calls) == 1 else {}
    question = own_question or texts[f"question_{count}"].format(
        count=len(calls), names=_describe_batch(calls)
    )
    title = texts[f"title_{count}"].format(count=len(calls))
    choices = (
        HumanChoiceOption(
            id="proceed",
            label=texts["proceed"],
            description=texts[f"proceed_{count}"],
            default=True,
        ),
        HumanChoiceOption(
            id="cancel",
            label=texts["cancel"],
            description=texts[f"cancel_{count}"],
        ),
    )

    return HumanInputRequest(
        stage="tool_approval",
        title=title,
        question=question,
        choices=choices,
        free_text=False,
        metadata=metadata,
        pending_calls=pending_calls,
    )


def is_tool_approval_granted(decision: object) -> bool:
    """Only an explicit proceed answer authorizes the pending operation."""
    if isinstance(decision, dict):
        decision = decision.get("choice_id") or decision.get("answer")
    return isinstance(decision, str) and decision.strip().lower() == "proceed"


class ToolApproval:
    """Capability declarations apply even when operator approval is disabled."""

    def __init__(
        self,
        *,
        approval_policy: ToolApprovalPolicy,
        capability_hitl: Mapping[str, CapabilityHitlBinding] | None = None,
        waive_required: bool = True,
    ) -> None:
        self._approval_policy = approval_policy
        self.capability_hitl = dict(capability_hitl or {})
        # False where nobody can approve (a delegated or native child): a
        # required tool is then always stopped, whatever its predicate says.
        self._waive_required = waive_required

    def requires_human_approval(self, tool_name: str) -> bool:
        return self._approval_policy.enabled and tool_name in set(
            self._approval_policy.always_require_tools
        )

    def decision(
        self,
        tool_name: str,
        tool_call: Mapping[str, Any],
        *,
        messages: Sequence[Any] = (),
    ) -> tuple[bool, str | None]:
        bound = self.capability_hitl.get(tool_name)
        if bound is None:
            return self.requires_human_approval(tool_name), None

        needs = bound.spec.require
        # A declared predicate decides each call, even for a required tool:
        # it can waive the gate for a call the tool refuses by itself.
        if bound.spec.when is not None and (
            self._waive_required or not bound.spec.require
        ):
            request = HitlGateRequest(
                tool_call=tool_call,
                tool=bound.tool,
                context=bound.context,
                messages=messages,
            )
            try:
                needs = bool(bound.spec.when(request))
            except Exception:
                logger.exception(
                    "capability 'when' predicate for tool '%s' raised; "
                    "failing closed (interrupt).",
                    tool_name,
                )
                needs = True
        if (
            not needs
            and self._approval_policy.enabled
            and tool_name in set(self._approval_policy.always_require_tools)
        ):
            needs = True
        return needs, bound.spec.question

    def metadata(
        self,
        tool_name: str,
        tool_call: Mapping[str, Any],
        *,
        messages: Sequence[Any] = (),
    ) -> dict[str, JsonScalar]:
        """What the capability declares its approval card shows for this call.

        Never decides anything: a raising hook leaves the card without these
        facts, and the gate itself is unchanged.
        """
        bound = self.capability_hitl.get(tool_name)
        if bound is None or bound.spec.metadata is None:
            return {}
        request = HitlGateRequest(
            tool_call=tool_call,
            tool=bound.tool,
            context=bound.context,
            messages=messages,
        )
        try:
            return dict(bound.spec.metadata(request))
        except Exception:
            logger.exception(
                "capability approval metadata for tool '%s' raised; omitted.",
                tool_name,
            )
            return {}
