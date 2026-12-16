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
Agent assembly: selected capabilities → the platform-frame block
(#1973, RFC AGENT-CAPABILITY-RFC.md §3.5, §3.8, §5.3, §5.4).

Why this module exists:
- the platform frame reserves ONE capability slot
  (`build_react_platform_middleware_frame(capability_middleware=...)`) and the
  frame does NOT sort — this module is where the deterministic order is
  produced: capability blocks sorted by capability id (a UI reorder must not
  change behavior), authored order preserved within one capability's stack
- capability `HitlSpec`s never become middleware; they are collected here
  into `CapabilityHitlBinding`s for the single `FredHitlMiddleware` gate
- `capability.tools(ctx)` — the primary, execution-model-agnostic authoring
  surface (fred-sdk `AgentCapability.tools`) — is read once per selected
  capability into one deduped-by-name map: `block.tools` for Graph agents
  (bridge, Phase 4) and HITL-tool resolution below both read that one map

How to use:
- per selected capability, build its typed context with
  `build_capability_context(...)` (raw stored-config / turn-options slices
  are validated against the capability's own models — the RFC §3.5/§3.8
  slice-validation pattern)
- then `build_capability_agent_block(registry, contexts)` and pass
  `block.middleware` / `block.hitl` into the ReAct loop builder; `block.tools`
  is the plain tool objects, execution-model-agnostic
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import Any

from fred_pod.security.structure import KeycloakUser
from fred_sdk.contracts.capability import (
    AgentCapability,
    CapabilityContext,
    CapabilityIdentity,
    ChatControlItem,
    ChatControlsRequest,
    ChatControlsResponse,
    ChatControlsResult,
    StoredCapabilityConfig,
    ToolCarrierMiddleware,
)
from fred_sdk.contracts.capability.mcp import McpCapability, McpPromptGroup
from fred_sdk.contracts.models import DocumentScopeControlParams
from fred_sdk.contracts.runtime import RuntimeServices
from langchain.agents.middleware import AgentMiddleware
from langchain_core.tools import BaseTool
from pydantic import BaseModel, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from fred_runtime.runtime_support.tool_approval import CapabilityHitlBinding

from .errors import (
    CapabilityAssemblyError,
    CapabilityConfigInvalidError,
    TurnOptionsInvalidError,
)
from .registry import CapabilityRegistry


def _validated_slice(
    model: type[BaseModel], value: BaseModel | Mapping[str, Any] | None
) -> BaseModel:
    """Validate one raw config/options slice against a capability's typed model."""

    if isinstance(value, BaseModel):
        return model.model_validate(value.model_dump())
    return model.model_validate(dict(value) if value is not None else {})


def resolve_stored_config(
    capability: AgentCapability[Any, Any, Any],
    envelope: StoredCapabilityConfig | Mapping[str, Any],
) -> BaseModel:
    """
    Validate one persisted `capability_config` slice into the typed stored
    config (#1974, RFC §3.8, §3.9).

    Why this exists:
    - each slice is stored as `{"schema_version": manifest.version,
      "config": {...}}`; when the stored `schema_version` matches the
      installed capability, plain `StoredConfigModel` validation applies;
      on mismatch the capability's lazy `upgrade_config` hook runs — never a
      mass row migration
    - any failure raises the named `CapabilityConfigInvalidError` (the §3.9
      `capability_config_invalid` suspension reason) instead of degrading
      silently
    """

    cap_id = capability.manifest.id
    try:
        parsed = (
            envelope
            if isinstance(envelope, StoredCapabilityConfig)
            else StoredCapabilityConfig.model_validate(dict(envelope))
        )
    except ValidationError as exc:
        raise CapabilityConfigInvalidError(
            f"Capability '{cap_id}': persisted config slice is not the "
            f'{{"schema_version", "config"}} envelope (RFC §3.8): {exc}'
        ) from exc
    try:
        if parsed.schema_version == capability.manifest.version:
            return capability.StoredConfigModel.model_validate(parsed.config)
        return capability.upgrade_config(parsed.config, parsed.schema_version)
    except Exception as exc:
        raise CapabilityConfigInvalidError(
            f"Capability '{cap_id}': stored config (schema_version "
            f"{parsed.schema_version}, installed {capability.manifest.version}) "
            f"is no longer valid — reset its parameters and re-save the agent. "
            f"Cause: {exc}"
        ) from exc


def evaluate_capability_chat_controls(
    registry: CapabilityRegistry,
    *,
    capability_id: str,
    config_envelope: StoredCapabilityConfig | Mapping[str, Any] | None,
) -> ChatControlsResult:
    """
    Evaluate ONE capability's chat-time controls at session prep
    (#1976, RFC §3.3, §3.7).

    The stored slice is resolved (same version + `upgrade_config` path as
    execution) and `capability.chat_controls(config)` is called; the returned
    `ChatControlSpec`s are projected to JSON-safe `ChatControlItem`s in
    returned-list order (= display order within this capability). A capability
    the pod does not have installed, or a slice that cannot be resolved (RFC
    §3.9), yields a result whose `error` is set and whose `controls` is empty —
    control-plane skips it with a warning rather than failing the whole prep.
    """

    if capability_id not in registry:
        return ChatControlsResult(
            capability_id=capability_id,
            manifest_version="",
            controls=[],
            error=f"capability {capability_id!r} is not installed on this pod",
        )
    capability = registry.capability(capability_id)
    version = capability.manifest.version
    slice_ = config_envelope
    if slice_ is None:
        slice_ = StoredCapabilityConfig(schema_version=version, config={})
    try:
        config = resolve_stored_config(capability, slice_)
        controls = [
            ChatControlItem.from_spec(s) for s in capability.chat_controls(config)
        ]
    except CapabilityConfigInvalidError as exc:
        return ChatControlsResult(
            capability_id=capability_id,
            manifest_version=version,
            controls=[],
            error=str(exc),
        )
    return ChatControlsResult(
        capability_id=capability_id, manifest_version=version, controls=controls
    )


def evaluate_chat_controls_batch(
    registry: CapabilityRegistry, request: ChatControlsRequest
) -> ChatControlsResponse:
    """
    Evaluate a batch of capabilities' chat controls in one round-trip (#1976).

    One `ChatControlsResult` per requested item, order-preserving. This is the
    pod side of `POST /agents/capabilities/chat-controls`; control-plane sends
    only the cache-MISSED capabilities and merges the results with its cached
    entries (RFC §3.7 cache-aside).
    """

    return ChatControlsResponse(
        results=[
            evaluate_capability_chat_controls(
                registry,
                capability_id=item.capability_id,
                config_envelope=item.config_envelope,
            )
            for item in request.items
        ]
    )


def resolve_bound_library_ids(
    registry: CapabilityRegistry,
    *,
    capability_ids: Iterable[str],
    capability_config: Mapping[str, StoredCapabilityConfig | Mapping[str, Any]],
) -> list[str] | None:
    """
    The libraries one agent instance's active capabilities pin it to, or None.

    Read from each capability's own `document_scope` chat control, the
    descriptor the composer locks its library picker from, so the server-side
    ceiling and the chat UI share one definition of "bound".
    """

    bound: dict[str, None] | None = None
    for cap_id in capability_ids:
        # An id the pod lacks raises the user-facing UnknownCapabilityError.
        registry.capability(cap_id)
        result = evaluate_capability_chat_controls(
            registry,
            capability_id=cap_id,
            config_envelope=capability_config.get(cap_id),
        )
        if result.error:
            raise CapabilityConfigInvalidError(result.error)
        for control in result.controls:
            if control.widget != "document_scope":
                continue
            params = DocumentScopeControlParams.model_validate(control.params or {})
            if params.bound_library_ids is not None:
                if bound is None:
                    bound = {}
                for library_id in params.bound_library_ids:
                    bound.setdefault(library_id, None)
    return list(bound) if bound is not None else None


def validate_turn_options(
    registry: CapabilityRegistry,
    *,
    selected_capability_ids: list[str] | None,
    turn_options: Mapping[str, Mapping[str, Any]] | None,
) -> None:
    """
    Validate a request's `turn_options` envelope at turn start (#1976, RFC §3.5).

    Every key must be a capability the instance selected AND the pod has
    installed, and every slice must validate against that capability's
    `TurnOptionsModel`. A violation raises `TurnOptionsInvalidError`, mapped by
    the HTTP layer to a typed 422 before streaming — the same style as
    `validate_config`. An empty / absent envelope is valid (no chat controls
    engaged this turn).
    """

    if not turn_options:
        return
    selected = set(selected_capability_ids or [])
    for cap_id, slice_ in turn_options.items():
        if cap_id not in selected or cap_id not in registry:
            raise TurnOptionsInvalidError(
                f"turn_options references capability {cap_id!r}, which this "
                "agent instance did not select or this pod does not have "
                "installed."
            )
        capability = registry.capability(cap_id)
        try:
            _validated_slice(capability.TurnOptionsModel, slice_)
        except ValidationError as exc:
            raise TurnOptionsInvalidError(
                f"turn_options[{cap_id!r}] is not valid for capability "
                f"{cap_id!r} (RFC §3.5): {exc}"
            ) from exc


def build_capability_contexts(
    registry: CapabilityRegistry,
    *,
    selected_capability_ids: list[str] | None,
    capability_config: Mapping[str, StoredCapabilityConfig | Mapping[str, Any]],
    identity: CapabilityIdentity,
    services: RuntimeServices,
    author: KeycloakUser | None = None,
    exchange_id: str | None = None,
    turn_writing: Callable[[], AbstractAsyncContextManager[AsyncSession]] | None = None,
    turn_options: Mapping[str, Mapping[str, Any]] | None = None,
    team_settings: Mapping[str, Mapping[str, Any]] | None = None,
) -> dict[str, CapabilityContext[Any, Any]]:
    """
    Turn one agent's tuning-level capability selection into the typed
    per-capability contexts the agent block consumes (#1974, RFC §3.8).

    Selection semantics mirror the tuning contract: `None` means template
    default (no template declares default capabilities yet, so none), `[]`
    means none, a non-empty list means exactly that set. Unknown ids raise
    `UnknownCapabilityError`; a selected capability without a persisted slice
    gets its `StoredConfigModel` defaults.

    `team_settings` carries the per-team enablement settings control-plane
    resolved at session prep (CAPAB-01 / #1980, RFC §8.2), keyed by capability
    id. Each slice is validated against that capability's `TeamSettingsModel`
    and reaches the middleware as `CapabilityContext.team_settings` — never an
    LLM tool signature. A capability without a slice gets `EmptyModel`.
    """

    contexts: dict[str, CapabilityContext[Any, Any]] = {}
    options = turn_options or {}
    settings = team_settings or {}
    for cap_id in selected_capability_ids or []:
        capability = registry.capability(cap_id)
        slice_ = capability_config.get(cap_id)
        if slice_ is None:
            # No persisted slice: StoredConfigModel defaults at the installed
            # version (still through the named-error path).
            slice_ = StoredCapabilityConfig(
                schema_version=capability.manifest.version, config={}
            )
        config = resolve_stored_config(capability, slice_)
        contexts[cap_id] = build_capability_context(
            capability,
            identity=identity,
            services=services,
            author=author,
            exchange_id=exchange_id,
            turn_writing=turn_writing,
            config=config,
            turn_options=options.get(cap_id),
            team_settings=settings.get(cap_id),
        )
    return contexts


def build_capability_context(
    capability: AgentCapability[Any, Any, Any],
    *,
    identity: CapabilityIdentity,
    services: RuntimeServices,
    author: KeycloakUser | None = None,
    exchange_id: str | None = None,
    turn_writing: Callable[[], AbstractAsyncContextManager[AsyncSession]] | None = None,
    config: BaseModel | Mapping[str, Any] | None = None,
    turn_options: BaseModel | Mapping[str, Any] | None = None,
    team_settings: BaseModel | Mapping[str, Any] | None = None,
) -> CapabilityContext[Any, Any]:
    """
    Build one capability's typed context from raw slices (RFC §3.5, §3.8).

    Each slice is validated against THAT capability's models
    (`StoredConfigModel`, `TurnOptionsModel`, `TeamSettingsModel`) — inside a
    capability everything is statically typed; only this loop is generic.
    Invalid slices raise `pydantic.ValidationError` for the caller to map to
    its typed 422 / suspension handling (RFC §3.9).
    """

    return CapabilityContext(
        identity=identity,
        config=_validated_slice(capability.StoredConfigModel, config),
        turn_options=_validated_slice(capability.TurnOptionsModel, turn_options),
        team_settings=_validated_slice(capability.TeamSettingsModel, team_settings),
        services=services,
        author=author,
        exchange_id=exchange_id,
        turn_writing=turn_writing,
    )


@dataclass(frozen=True)
class CapabilityAgentBlock:
    """What one agent's selected capabilities contribute to the frame."""

    middleware: tuple[AgentMiddleware, ...]
    hitl: Mapping[str, CapabilityHitlBinding]
    tools: tuple[BaseTool, ...]
    # Active MCP servers' tool-prompt grouping metadata, id-sorted (same order
    # as everything else this loop produces) — consumed by
    # `build_runtime_tool_prompt_suffix` to group the ReAct prompt's tool
    # listing by server (#2455). Empty for Graph agents and any caller that
    # never built a capability block.
    mcp_prompt_groups: tuple[McpPromptGroup, ...] = ()
    subagent_block: CapabilityAgentBlock | None = None
    # Runtime-provided MCP tools must obey the same manifest scope as middleware.
    parent_only_capability_ids: frozenset[str] = frozenset()


def collect_available_tool_names(
    base_names: Iterable[str],
    capability_block: CapabilityAgentBlock | None,
) -> tuple[str, ...]:
    """Collect every runtime-visible tool name once in deterministic order."""

    names: dict[str, None] = {}
    for name in base_names:
        if name:
            names.setdefault(name, None)
    if capability_block is not None:
        for tool in capability_block.tools:
            if tool.name:
                names.setdefault(tool.name, None)
        for middleware in capability_block.middleware:
            for tool in getattr(middleware, "tools", ()):
                if tool.name:
                    names.setdefault(tool.name, None)
    return tuple(names)


def build_capability_agent_block(
    registry: CapabilityRegistry,
    contexts: Mapping[str, CapabilityContext[Any, Any]],
) -> CapabilityAgentBlock:
    """
    Assemble the selected capabilities into the frame's capability block.

    Determinism rule (RFC §5.3): iteration is `sorted(capability id)` — never
    selection order, never registration order — and each capability's
    authored middleware list order is preserved within its block.

    `tools()` (not `middleware()`) is the single source of truth for a
    capability's tool objects (RFC §3.2, §5): it is read directly, EXACTLY
    once per selected capability (CAPAB-02), into one deduped-by-name map
    shared by three consumers — the ReAct middleware binding (via
    `ToolCarrierMiddleware`, built directly from these same instances), the
    `HitlSpec.tool` resolution below, and the `tools` field Graph agents
    consume. One call means one set of tool objects: no risk of a
    stateful/non-deterministic `tools()` implementation producing a different
    instance for the ReAct binding than the one `HitlGateRequest.tool`
    exposes to a `when` predicate.

    `tools()` and `middleware()` compose, they are not either/or: a
    `ToolCarrierMiddleware` is added whenever `tools()` returns anything,
    AND, separately, an overridden `middleware()` is always also called (for
    the genuine ReAct-only hook `tools()` cannot express — RFC §3.2's
    "implement `tools()` too; do not fold the tools into the middleware
    override" case). Only the DEFAULT `middleware()` is skipped — calling it
    would just rebuild the same `ToolCarrierMiddleware` from a second,
    redundant `tools(ctx)` call, exactly what the single-call rule above
    prevents. Two DIFFERENT capabilities exposing the same tool name is a
    collision this module can see (both contexts are in hand right here) and
    never silently shadows, matching the HITL-ownership collision below.
    """

    middleware: list[AgentMiddleware] = []
    hitl: dict[str, CapabilityHitlBinding] = {}
    tools_by_name: dict[str, BaseTool] = {}
    tool_owner: dict[str, str] = {}
    mcp_prompt_groups: list[McpPromptGroup] = []
    child_middleware: list[AgentMiddleware] = []
    child_hitl: dict[str, CapabilityHitlBinding] = {}
    child_tools: list[BaseTool] = []
    child_mcp_prompt_groups: list[McpPromptGroup] = []
    parent_only: set[str] = set()
    for cap_id in sorted(contexts):
        capability = registry.capability(cap_id)
        ctx = contexts[cap_id]
        middleware_start = len(middleware)
        child_enabled = capability.manifest.available_to_subagents
        if not child_enabled:
            parent_only.add(cap_id)
        capability_tools = tuple(capability.tools(ctx))
        if isinstance(capability, McpCapability):
            prompt_group = capability.prompt_group()
            mcp_prompt_groups.append(prompt_group)
            if child_enabled:
                child_mcp_prompt_groups.append(prompt_group)
        # These two are NOT mutually exclusive: a capability can implement
        # `tools()` for its plain tools AND override `middleware()` for a
        # genuine ReAct-only hook (RFC §3.2 — "implement tools() too; do not
        # fold the tools into the middleware override"). An earlier version
        # of this loop treated them as either/or, which silently dropped a
        # combining capability's tools() output from the ReAct binding
        # (block.tools/HITL still saw it, but create_agent() never did).
        if capability_tools:
            middleware.append(
                ToolCarrierMiddleware(capability_tools, capability_id=cap_id)
            )
        if type(capability).middleware is not AgentCapability.middleware:
            # Overridden: call it too, for the hook tools() cannot express.
            # No double-computation risk — the default middleware() (which
            # would call tools(ctx) again internally) is never reached here.
            middleware.extend(capability.middleware(ctx))

        for candidate in capability_tools:
            owner = tool_owner.get(candidate.name)
            if owner is not None:
                # PR #2067 review: this used to only check `owner != cap_id`
                # (cross-capability), so a SINGLE capability's own tools()
                # returning two tools with the same .name silently kept
                # whichever came last in tools_by_name — and a `HitlSpec`
                # naming that tool would then bind to whichever object won,
                # not necessarily the one the author meant to gate. "Tools
                # must be uniquely named" now means that literally, same
                # capability or not.
                if owner == cap_id:
                    raise CapabilityAssemblyError(
                        f"Tool '{candidate.name}' is returned twice by its own "
                        f"capability's tools() ('{cap_id}'). Capability tools "
                        "must be uniquely named."
                    )
                raise CapabilityAssemblyError(
                    f"Tool '{candidate.name}' is exposed by two capabilities "
                    f"('{owner}' and '{cap_id}'). Capability tools must be "
                    "uniquely named."
                )
            tools_by_name[candidate.name] = candidate
            tool_owner[candidate.name] = cap_id
            if child_enabled:
                child_tools.append(candidate)

        for spec in capability.hitl_specs():
            owner_binding = hitl.get(spec.tool)
            if owner_binding is not None:
                raise CapabilityAssemblyError(
                    f"Tool '{spec.tool}' has HitlSpec declarations from two "
                    f"capabilities (capability '{cap_id}' collides with an "
                    "earlier one). Capability tools must be uniquely named."
                )
            hitl[spec.tool] = CapabilityHitlBinding(
                spec=spec,
                context=ctx,
                tool=tools_by_name.get(spec.tool),
            )
            if child_enabled:
                child_hitl[spec.tool] = hitl[spec.tool]
        if child_enabled:
            child_middleware.extend(middleware[middleware_start:])
        else:
            # Read-only context the agent keeps as a child: no tools, no HITL.
            child_middleware.extend(capability.subagent_middleware(ctx))
    return CapabilityAgentBlock(
        middleware=tuple(middleware),
        hitl=hitl,
        tools=tuple(tools_by_name.values()),
        mcp_prompt_groups=tuple(mcp_prompt_groups),
        parent_only_capability_ids=frozenset(parent_only),
        subagent_block=CapabilityAgentBlock(
            middleware=tuple(child_middleware),
            hitl=child_hitl,
            tools=tuple(child_tools),
            mcp_prompt_groups=tuple(child_mcp_prompt_groups),
        ),
    )
