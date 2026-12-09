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
Platform middleware frame for the ReAct `create_agent` execution loop (#1972).

Why this package exists:
- the hand-rolled 4-node ReAct StateGraph (`reasoner`/`tools`/`gate_tools`/
  `tool_exec`) is replaced by stock LangChain `create_agent`; the custom node
  logic is re-homed here as platform middleware (RFC
  docs/swift/rfc/AGENT-CAPABILITY-RFC.md §5.2–§5.4)
- the platform owns a FIXED composition frame; capability middleware (#1973)
  is inserted as a block at one reserved slot inside that frame, so capability
  authors never position themselves relative to core middleware

The frame, in `create_agent` middleware list order:

    1. CheckpointHygieneMiddleware   — request-scoped message hygiene (outermost
       `wrap_model_call`): dangling-tool-call sanitize + history trim +
       reasoning-strip, applied to the MODEL INPUT ONLY — never persisted to the
       checkpoint — plus legacy tool-output metadata attach on the response.
       VisionAttachmentsMiddleware follows it only when the model supports
       vision: the turn's attached images, added to the model input only.
    2. DynamicPromptMiddleware       — per-turn system-prompt suffix
       (filesystem browsing continuation context).
    3. >>> CAPABILITY BLOCK INSERTION SLOT (#1973) <<<
       Capability middleware stacks are inserted here, sorted by capability id
       (RFC §5.3). Their `wrap_model_call` nests inside the platform prompt and
       outside tracing, so observability always records the final request.
    4. RateLimitRetryMiddleware      — retries a model call the provider
       rate-limited (HTTP 429), with backoff + jitter, bounded by both an
       attempt count and a wall-clock budget. Sits just OUTSIDE tracing so
       each attempt is its own span / `llm.call_latency_ms` sample, and
       INSIDE the capability block so hygiene, prompt and capability
       middleware are computed once for the whole retried call.
    5. ToolCallTextRecoveryMiddleware — bounded outer `wrap_model_call`: narrowly
       converts provider-qualified, structurally marked completed Mistral text
       after the inner provider/tracing call finishes. Native calls are never
       changed. Keeping this outside tracing excludes local parsing/schema work
       from `llm.call_latency_ms`, while the normalized response still follows
       the normal reverse-order limit and HITL path.
    6. CurrentDateMiddleware        - adds the current UTC date to the final
       model request for each attempt, including retries after midnight UTC;
       UserIdentityMiddleware follows it and names the signed-in user (from
       the verified token) when the turn has one.
    7. TracingKpiMiddleware          — model-call observability wrapper: the
       `v2.react.model` span, `llm.call_latency_ms` KPI timer, and the
       `[LLM][CALL]`/`[LLM][RESPONSE]` logs measure/describe the bare model
       call, exactly as the legacy `reasoner` node did. The model itself is
       resolved once per turn at runtime activation (`ChatModelFactoryPort.build`)
       — no per-call routing middleware sits in this frame.
    8. ToolObservabilityMiddleware   — `wrap_tool_call`: `agent.tool_latency_ms`
       / `agent.tool_failed_total` KPI and `agent.tool.invocation.
       {started,completed}` audit events for EVERY tool call the tool node
       executes — MCP-catalog tools and capability-native tools alike (#2011).
       Placed next to TracingKpiMiddleware (same job, the other axis: model
       calls vs tool calls).
    9. FredHitlMiddleware            — `after_model`: filesystem tool-argument
       rewrite + the human tool-approval gate (RFC §5.4). ONE combined
       `interrupt()` per turn covering every gated call at once (#2177
       batching) with the `HumanInputRequest` payload; cancel jumps back to
       the model without executing any tool of the batch.
    10. ToolCallLimitMiddleware      — LangChain prebuilt, appended only when
       `max_tool_calls_per_turn` is set. Listed AFTER FredHitl on purpose:
       `after_model` hooks run in REVERSE list order, so the limit blocks
       over-limit calls BEFORE a human is asked to approve them.
Hook-order cheat sheet (`create_agent` semantics):
- `wrap_model_call`: first in list = outermost.
- `wrap_tool_call`: first in list = outermost (same convention); only
  `ToolObservabilityMiddleware` implements it today, so ordering relative to
  other frame entries is moot — it always measures the real tool execution
  because it wraps `handler(request)` directly.
- `before_model`: list order. `after_model`: reverse list order.

How to use:
- call `build_react_platform_middleware_frame(...)` from the ReAct executor
  builder; pass future capability middleware through `capability_middleware`.
- import the middleware and the frame builder from this package
  (`fred_runtime.react.middleware`) — it is the canonical import point.
"""

from __future__ import annotations

from fred_runtime.runtime_support.tool_approval import (
    CapabilityHitlBinding,
    build_tool_approval_request,
)

from .checkpoint_hygiene import CheckpointHygieneMiddleware
from .current_date import CurrentDateMiddleware
from .dynamic_prompt import DynamicPromptMiddleware
from .frame import build_react_platform_middleware_frame
from .hitl import FredHitlMiddleware
from .rate_limit_retry import ProviderRateLimitError, RateLimitRetryMiddleware
from .tool_call_recovery import ToolCallTextRecoveryMiddleware
from .tool_observability import ToolObservabilityMiddleware
from .tracing_kpi import TracingKpiMiddleware
from .user_identity import UserIdentityMiddleware
from .vision_attachments import VisionAttachmentsMiddleware

__all__ = [
    "CapabilityHitlBinding",
    "CheckpointHygieneMiddleware",
    "CurrentDateMiddleware",
    "DynamicPromptMiddleware",
    "FredHitlMiddleware",
    "ProviderRateLimitError",
    "RateLimitRetryMiddleware",
    "ToolObservabilityMiddleware",
    "ToolCallTextRecoveryMiddleware",
    "TracingKpiMiddleware",
    "UserIdentityMiddleware",
    "VisionAttachmentsMiddleware",
    "build_react_platform_middleware_frame",
    "build_tool_approval_request",
]
