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

"""
Capability HITL declarations (#1973, RFC §5.4).

Why this module exists:
- exactly ONE HITL gate exists per agent (`FredHitlMiddleware`); capabilities
  never ship interrupt middleware of their own — they DECLARE which of their
  tools pause for human approval, and the runtime merges those declarations
  into the platform gate alongside operator policy

How to use:
- return `HitlSpec`s from `AgentCapability.hitl_specs()`; the `when` predicate
  (if any) is evaluated at gate time with a `HitlGateRequest` carrying the
  tool call, the real tool object, and the capability's typed context
- fail-closed: a raising `when` predicate counts as "interrupt"; predicates
  must be pure and fast — anything needing I/O is its own middleware
"""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .context import CapabilityContext


@dataclass(frozen=True)
class HitlGateRequest:
    """
    What a `HitlSpec.when` predicate sees for one pending tool call (RFC §5.4).

    Fields:
    - `tool_call`: the model-emitted tool call (`name`, `args`, `id`), with
      filesystem argument rewrites already applied — predicates read the REAL
      arguments the tool would execute with
    - `tool`: the bound tool object, when the runtime can resolve it
    - `context`: the owning capability's typed `CapabilityContext`, so a gate
      condition can read instance config (e.g. "pause writes outside this
      agent's configured workspace root")
    - `messages`: the conversation state the pending call was emitted from,
      when the runtime has it (the ReAct gate does; a Graph node passes none),
      so a gate condition can depend on what this turn has already read.
      A predicate relying on it must treat an empty sequence as unknown and
      fail closed.
    """

    tool_call: Mapping[str, Any]
    tool: Any | None
    context: CapabilityContext[Any, Any]
    messages: Sequence[Any] = ()

    def tool_results(self, name: str) -> list[dict[str, Any]]:
        """The JSON object results of this turn's earlier `name` calls, oldest
        first. Text parts that are not a JSON object are skipped."""

        results: list[dict[str, Any]] = []
        for message in self.messages:
            if (
                getattr(message, "type", None) != "tool"
                or getattr(message, "name", None) != name
            ):
                continue
            content = getattr(message, "content", None)
            parts = [content] if isinstance(content, str) else list(content or ())
            for part in parts:
                text = part.get("text") if isinstance(part, dict) else part
                if not isinstance(text, str):
                    continue
                try:
                    value = json.loads(text)
                except ValueError:
                    continue
                if isinstance(value, dict):
                    results.append(value)
        return results


class HitlSpec(BaseModel):
    """
    One capability tool's approval declaration (RFC §5.4).

    Semantics at the merged gate:
    - `require=True` marks a tool that needs a person: it pauses for approval
      and is hidden where nobody can answer (a delegated callee)
    - `when(request)`, when given, decides per call, also for a required tool,
      whose predicate may waive the gate only for a call the tool refuses by
      itself without acting (never where nobody can approve: there a required
      tool is always stopped); a RAISING predicate counts as "interrupt"
      (fail-closed)
    - `question` overrides the default approval question verbatim (the
      capability owns its i18n); title/choices/wire shape stay frozen
    - `metadata(request)` returns facts the approval card shows for this call
      (e.g. which wiki receives a proposal), carried in
      `HumanInputRequest.metadata` when it is the only gated call. Pure and
      fast like `when`; a raising hook only leaves the metadata empty
    - `allowed_decisions` is forward-compat: the gate renders proceed/cancel
      today; richer decisions are a later, deliberate contract amendment
    """

    model_config = ConfigDict(frozen=True)

    tool: str = Field(min_length=1, description="Name of the gated tool.")
    require: bool = False
    when: Callable[[HitlGateRequest], bool] | None = None
    question: str | None = None
    metadata: (
        Callable[[HitlGateRequest], Mapping[str, str | int | float | bool | None]]
        | None
    ) = None
    allowed_decisions: tuple[str, ...] = ("proceed", "cancel")

    @field_validator("allowed_decisions")
    @classmethod
    def _non_empty_decisions(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        if not value:
            raise ValueError("allowed_decisions must not be empty.")
        return value
