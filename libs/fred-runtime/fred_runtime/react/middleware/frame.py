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
The fixed platform middleware frame for the ReAct `create_agent` loop (#1972).

The numbered frame order and the `create_agent` hook-order cheat sheet live in
the package docstring (`fred_runtime.react.middleware.__init__`). This module
just assembles that order.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from typing import cast

from fred_core.kpi import BaseKPIWriter
from fred_sdk.contracts.context import BoundRuntimeContext
from fred_sdk.contracts.models import ToolApprovalPolicy
from fred_sdk.contracts.runtime import TracerPort
from langchain.agents.middleware import AgentMiddleware, ToolCallLimitMiddleware

from fred_runtime.common.session_vision import SessionImageSource, SessionVision
from fred_runtime.runtime_support.tool_approval import CapabilityHitlBinding
from fred_runtime.runtime_support.turn_steering import TurnSteeringMiddleware

from .checkpoint_hygiene import CheckpointHygieneMiddleware
from .context_compaction import ContextCompactionMiddleware
from .current_date import CurrentDateMiddleware
from .dynamic_prompt import DynamicPromptMiddleware
from .hitl import FredHitlMiddleware
from .rate_limit_retry import RateLimitRetryMiddleware
from .tool_call_recovery import ToolCallTextRecoveryMiddleware
from .tool_observability import ToolObservabilityMiddleware
from .tracing_kpi import TracingKpiMiddleware
from .user_identity import UserIdentityMiddleware
from .vision_attachments import VisionAttachmentsMiddleware


def build_react_platform_middleware_frame(
    *,
    binding: BoundRuntimeContext,
    approval_policy: ToolApprovalPolicy,
    available_tool_names: Collection[str],
    tracer: TracerPort | None,
    kpi: BaseKPIWriter | None,
    max_history_messages: int | None = None,
    max_history_chars: int | None = None,
    max_tool_calls_per_turn: int | None = None,
    tool_call_text_recovery_enabled: bool = True,
    capability_middleware: Sequence[AgentMiddleware] = (),
    skills_middleware: Sequence[AgentMiddleware] = (),
    capability_hitl: Mapping[str, CapabilityHitlBinding] | None = None,
    session_images: SessionImageSource | SessionVision | None = None,
) -> list[AgentMiddleware]:
    """
    Assemble the fixed platform middleware frame for one ReAct agent.

    Why this exists:
    - middleware list order is semantic in `create_agent`; the platform owns
      one fixed frame so capability authors can never get the ordering wrong
      (RFC §5.3) — see the package docstring for the full order rationale

    How to use:
    - `capability_middleware` is the RESERVED capability-block slot (#1973):
      pass the concatenated capability stacks already sorted by capability id
      (`fred_runtime.capabilities.assembly` produces that order); they are
      inserted between DynamicPromptMiddleware and TracingKpiMiddleware
    - `capability_hitl` carries the capability `HitlSpec` bindings merged into
      the single FredHitlMiddleware gate (RFC §5.4) — never a second gate

    Example:
    - `build_react_platform_middleware_frame(..., capability_middleware=block.middleware, capability_hitl=block.hitl)`
    """

    if session_images is not None and not isinstance(session_images, SessionVision):
        session_images = SessionVision.for_binding(session_images, binding)
    vision = (
        VisionAttachmentsMiddleware(vision=session_images, retry_context_overflow=True)
        if session_images
        else None
    )
    frame: list[AgentMiddleware] = [
        CheckpointHygieneMiddleware(
            max_history_messages=max_history_messages,
            max_history_chars=max_history_chars,
            binding=binding,
            kpi=kpi,
            # Hygiene trims before the images are added: it reserves their cost.
            image_reservation=vision,
        ),
        *([vision] if vision is not None else []),
        DynamicPromptMiddleware(available_tool_names=available_tool_names),
        *(
            (
                TurnSteeringMiddleware(
                    binding.portable_context.session_id,
                    binding.portable_context.baggage.get("pending_message_id"),
                    binding.portable_context.baggage.get("exchange_id"),
                    binding.runtime_context.user_id,
                    binding.portable_context.baggage.get("agent_instance_id"),
                ),
            )
            if binding.portable_context.baggage.get("steering_enabled") == "true"
            else ()
        ),
        *skills_middleware,
        # --- CAPABILITY BLOCK INSERTION SLOT (#1973, RFC §5.3) ---
        *capability_middleware,
        ContextCompactionMiddleware(binding=binding, kpi=kpi),
        # Just outside tracing on purpose: every retried attempt is then a real
        # span and a real latency sample, while hygiene, prompt and capability
        # middleware are computed once for the whole retried call.
        RateLimitRetryMiddleware(kpi=kpi, binding=binding),
        # Outside tracing so the model span and llm.call_latency_ms remain bare
        # provider time. The normalized response still reaches reverse-order
        # limit/HITL hooks through LangChain's normal model path.
        ToolCallTextRecoveryMiddleware(
            enabled=tool_call_text_recovery_enabled, kpi=kpi
        ),
        CurrentDateMiddleware(),
        UserIdentityMiddleware(binding),
        TracingKpiMiddleware(
            tracer=tracer,
            kpi=kpi,
            binding=binding,
        ),
        # ToolObservabilityMiddleware sits right next to TracingKpiMiddleware
        # on purpose: same cross-cutting job (KPI timer + audit trail), just
        # on the other axis — TracingKpiMiddleware wraps MODEL calls
        # (`wrap_model_call`), this one wraps TOOL calls (`wrap_tool_call`).
        # It does not need to be INSIDE the capability block or relative to
        # FredHitl: `wrap_tool_call` only fires for calls the tool node
        # actually executes, i.e. strictly after FredHitl's `after_model`
        # gate has already let the call through (a HITL-refused proposal
        # never reaches here, so it never produces a "started" event).
        ToolObservabilityMiddleware(kpi=kpi, binding=binding, tracer=tracer),
        FredHitlMiddleware(
            binding=binding,
            approval_policy=approval_policy,
            available_tool_names=available_tool_names,
            capability_hitl=capability_hitl,
        ),
    ]
    if max_tool_calls_per_turn is not None:
        # Listed after FredHitl on purpose: after_model hooks run in reverse
        # list order, so the limit blocks over-limit calls before the human
        # gate ever asks about them. `run_limit` == one Fred turn.
        frame.append(
            cast(
                AgentMiddleware,
                ToolCallLimitMiddleware(
                    run_limit=max_tool_calls_per_turn,
                    exit_behavior="continue",
                ),
            )
        )
    return frame
