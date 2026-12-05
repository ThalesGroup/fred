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
Tests proving DeepAgentRuntime gets the same observability guarantees as
ReActRuntime.

Deep overrides `build_executor` and never goes through
`build_react_platform_middleware_frame()`, so it used to silently skip
`TracingKpiMiddleware`/`ToolObservabilityMiddleware` — no `[LLM][CALL]` logs,
no `llm.call_latency_ms`/`agent.tool_latency_ms` KPI, no
`agent.tool.invocation.*` audit events for any Deep turn. These tests cover
both the middleware-list builder in isolation (mirrors
`test_react_middleware_frame.py::test_frame_order_is_fixed`) and the real
`build_executor` wiring (mirrors
`test_runtime_context_prompt_injection.py`'s stubbed-compile pattern).
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Collection
from types import SimpleNamespace
from typing import Any, cast

import fred_runtime.deep.deep_runtime as deep_mod
import pytest
from conftest import ToolFriendlyFakeChatModel
from deepagents.backends import CompositeBackend, StateBackend
from deepagents.middleware.filesystem import FilesystemMiddleware, FilesystemPermission
from fred_runtime.capabilities.assembly import CapabilityAgentBlock
from fred_runtime.react.middleware.checkpoint_hygiene import CheckpointHygieneMiddleware
from fred_runtime.react.middleware.current_date import CurrentDateMiddleware
from fred_runtime.react.middleware.hitl import (
    DeepChildHitlMiddleware,
    FredHitlMiddleware,
    GatedToolCall,
)
from fred_runtime.react.middleware.rate_limit_retry import RateLimitRetryMiddleware
from fred_runtime.react.middleware.tool_call_recovery import (
    ToolCallTextRecoveryMiddleware,
)
from fred_runtime.react.middleware.tool_observability import (
    ToolObservabilityMiddleware,
)
from fred_runtime.react.middleware.tracing_kpi import TracingKpiMiddleware
from fred_runtime.react.middleware.user_identity import UserIdentityMiddleware
from fred_runtime.runtime_support.tool_approval import CapabilityHitlBinding
from fred_runtime.runtime_support.turn_steering import TurnSteeringMiddleware
from fred_sdk.contracts.capability import HitlSpec, ToolCarrierMiddleware
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.models import ReActAgentDefinition, ToolApprovalPolicy
from fred_sdk.contracts.runtime import RuntimeServices
from langchain.agents.middleware import (
    AgentMiddleware,
    TodoListMiddleware,
    ToolCallLimitMiddleware,
)
from langchain.agents.middleware.types import ModelRequest, ModelResponse
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, AnyMessage, HumanMessage, ToolMessage
from langchain_core.tools import tool
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.memory import InMemorySaver
from pydantic import SecretStr
from weaver_fixtures import in_turn, local_binding


def _binding(
    *, steering_enabled: bool = True, language: str | None = None
) -> BoundRuntimeContext:
    return local_binding(
        "deep-middleware",
        runtime_context=RuntimeContext(language=language, user_id="user-1"),
        portable_context=PortableContext(
            request_id="request-1",
            correlation_id="correlation-1",
            actor="user-1",
            tenant="team-1",
            environment=PortableEnvironment.DEV,
            baggage={"steering_enabled": "true"} if steering_enabled else {},
        ),
    )


def _fake_conversation_filesystem() -> Any:
    return SimpleNamespace(
        scratchpad=SimpleNamespace,
        namespace=lambda _name, **_kwargs: SimpleNamespace(),
        quotas=SimpleNamespace(
            scratchpad_max_bytes=100,
            scratchpad_max_files=10,
            deep_max_bytes=100,
            deep_max_files=10,
        ),
    )


# ---------------------------------------------------------------------------
# _build_deepagent_runtime_middleware — list composition
# ---------------------------------------------------------------------------


def test_middleware_keeps_recovery_outside_model_observability() -> None:
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(deep_mod._FILESYSTEM_TOOL_NAMES),
    )
    assert [type(m) for m in middleware] == [
        CheckpointHygieneMiddleware,
        TurnSteeringMiddleware,
        TodoListMiddleware,
        RateLimitRetryMiddleware,
        ToolCallTextRecoveryMiddleware,
        CurrentDateMiddleware,
        UserIdentityMiddleware,
        TracingKpiMiddleware,
        ToolObservabilityMiddleware,
        FredHitlMiddleware,
    ]


def test_steering_receives_user_identity() -> None:
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(language="fr"),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(),
    )
    assert isinstance(middleware[1], TurnSteeringMiddleware)
    assert middleware[1]._user_id == "user-1"


def test_middleware_keeps_hitl_before_filesystem_guards() -> None:
    """Mirrors `build_react_platform_middleware_frame`'s order exactly: the
    filesystem guards are listed AFTER `FredHitlMiddleware` on purpose, since
    `after_model` hooks run in reverse list order — a disabled filesystem call
    must still be blocked before the human gate ever sees it."""
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(),
    )
    assert type(middleware[0]) is CheckpointHygieneMiddleware
    assert type(middleware[1]) is TurnSteeringMiddleware
    assert type(middleware[2]) is TodoListMiddleware
    assert type(middleware[3]) is RateLimitRetryMiddleware
    assert type(middleware[4]) is ToolCallTextRecoveryMiddleware
    assert type(middleware[5]) is CurrentDateMiddleware
    assert type(middleware[6]) is UserIdentityMiddleware
    assert type(middleware[7]) is TracingKpiMiddleware
    assert type(middleware[8]) is ToolObservabilityMiddleware
    assert type(middleware[9]) is FredHitlMiddleware
    assert all(type(m) is ToolCallLimitMiddleware for m in middleware[10:])
    # One guard per disabled filesystem tool name (ls/read_file/write_file/
    # edit_file/glob/grep/execute).
    assert len(middleware) == 9 + 7 + 1


@pytest.mark.parametrize("child", [False, True])
def test_deep_parent_and_child_get_write_todos(child: bool) -> None:
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(),
        child=child,
    )

    todo = [item for item in middleware if isinstance(item, TodoListMiddleware)]
    assert len(todo) == 1
    assert [tool.name for tool in todo[0].tools] == ["write_todos"]
    assert sum(isinstance(item, TurnSteeringMiddleware) for item in middleware) == (
        0 if child else 1
    )


def test_deep_without_ranked_event_consumer_skips_steering() -> None:
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(steering_enabled=False),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(),
    )
    assert not any(isinstance(item, TurnSteeringMiddleware) for item in middleware)


def test_middleware_keeps_guard_for_each_unbound_filesystem_tool() -> None:
    available_tool_names = set(deep_mod._FILESYSTEM_TOOL_NAMES) - {"execute"}

    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=available_tool_names,
    )

    guards = [m for m in middleware if type(m) is ToolCallLimitMiddleware]
    assert [guard.tool_name for guard in guards] == ["execute"]
    assert deep_mod._filesystem_prompt_suffix(
        available_tool_names=available_tool_names
    ) == (
        "# Conversation filesystem\n\n"
        "- `/` is the shared workspace for collaboration between "
        "the parent agent and its sub-agents in this conversation.\n"
        "- In managed Fred conversations, users can preview and download "
        "current root workspace files from the Conversation files panel. "
        "Explicit publication creates a separate catalogue copy; it is not "
        "required to read a working file in that panel.\n"
        "- Use absolute paths when creating or editing shared files, for "
        "example `/notes.md`.\n"
        "- `/.deep/` is reserved for runtime artifacts. Do not write or edit "
        "files there. Other mounted filesystems may also be read-only.\n\n"
        "The following filesystem tools are disabled in this runtime: "
        "execute. Do not call them."
    )


class _MarkerMiddleware(AgentMiddleware):
    pass


@pytest.mark.asyncio
async def test_deep_build_executor_rejects_capability_filesystem_middleware(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    compiled = False

    def _fake_compile(**kwargs: object) -> object:
        del kwargs
        nonlocal compiled
        compiled = True
        return object()

    capability_block = CapabilityAgentBlock(
        middleware=(
            cast(
                AgentMiddleware,
                FilesystemMiddleware(backend=StateBackend()),
            ),
        ),
        hitl={},
        tools=(),
        mcp_prompt_groups=(),
    )
    monkeypatch.setattr(deep_mod, "ReActRuntimeToolResolver", _FakeResolver)
    monkeypatch.setattr(deep_mod, "ReActToolBinder", _FakeBinder)
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)
    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(),
        capability_block=capability_block,
        conversation_filesystem=_fake_conversation_filesystem(),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    with pytest.raises(
        RuntimeError,
        match=(
            "capability middleware.*FilesystemMiddleware.*"
            "conversation filesystem backend"
        ),
    ):
        await runtime.build_executor(_binding())

    assert not compiled


def test_middleware_places_capability_middleware_before_observability() -> None:
    marker = _MarkerMiddleware()
    capability_block = CapabilityAgentBlock(
        middleware=(marker,), hitl={}, tools=(), mcp_prompt_groups=()
    )
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(deep_mod._FILESYSTEM_TOOL_NAMES),
        capability_block=capability_block,
    )
    assert type(middleware[0]) is CheckpointHygieneMiddleware
    assert type(middleware[1]) is TurnSteeringMiddleware
    assert type(middleware[2]) is TodoListMiddleware
    assert middleware[3] is marker
    assert type(middleware[4]) is RateLimitRetryMiddleware
    assert type(middleware[5]) is ToolCallTextRecoveryMiddleware
    assert type(middleware[6]) is CurrentDateMiddleware
    assert type(middleware[7]) is UserIdentityMiddleware
    assert type(middleware[8]) is TracingKpiMiddleware
    assert type(middleware[9]) is ToolObservabilityMiddleware
    assert type(middleware[10]) is FredHitlMiddleware


def test_middleware_threads_capability_hitl_into_fred_hitl_middleware() -> None:
    """The merged gate must actually receive a selected capability's `HitlSpec`
    bindings — this is the piece that used to be rejected outright (see
    `test_deep_build_executor_no_longer_rejects_capability_hitl` for the
    build_executor-level proof)."""
    binding = CapabilityHitlBinding(
        spec=HitlSpec(tool="send_email", require=True),
        context=cast(Any, None),
    )
    capability_block = CapabilityAgentBlock(
        middleware=(), hitl={"send_email": binding}, tools=(), mcp_prompt_groups=()
    )
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names={"send_email"},
        capability_block=capability_block,
    )
    hitl_middleware = next(m for m in middleware if type(m) is FredHitlMiddleware)
    assert hitl_middleware._approval.decision("send_email", {}) == (True, None)


# ---------------------------------------------------------------------------
# build_executor — the real wiring, stubbed compile step
# ---------------------------------------------------------------------------


class _FakePolicy:
    def __init__(self, *, tool_approval_enabled: bool = False) -> None:
        self.system_prompt_template = "BASE-TEMPLATE"
        self.tool_approval = SimpleNamespace(
            enabled=tool_approval_enabled, always_require_tools=("send_email",)
        )
        self.tool_selection = SimpleNamespace(
            max_tool_calls_per_turn=None, allow_parallel_calls=False
        )


class _FakeDefinition:
    agent_id = "agent-1"
    declared_tool_refs: tuple[object, ...] = ()
    tuning_values: dict[str, str] = {}
    tool_approval_enabled = False

    def policy(self) -> _FakePolicy:
        return _FakePolicy(tool_approval_enabled=self.tool_approval_enabled)


class _FakeResolver:
    def __init__(self, **_: object) -> None:
        pass

    def resolve_tools(self) -> list[object]:
        return []


class _FakeBinder:
    def __init__(self, **_: object) -> None:
        pass

    def build_tools(self) -> list[object]:
        return []


class _PartialFilesystemBinder:
    def __init__(self, **_: object) -> None:
        pass

    def build_tools(self) -> list[object]:
        return [
            SimpleNamespace(
                runtime_name=name,
                description=f"Filesystem operation {name}",
                tool=SimpleNamespace(name=name),
                mcp_server_id=None,
                mcp_trusted_service=None,
            )
            for name in deep_mod._FILESYSTEM_TOOL_NAMES
            if name != "execute"
        ]


class _FakeExecutor:
    def __init__(self, **kwargs: object) -> None:
        self.kwargs = kwargs


@pytest.mark.asyncio
async def test_deep_passes_resolved_display_names_to_the_trace_executor(
    monkeypatch,
) -> None:
    from langchain_core.tools import StructuredTool

    name = "mcp_b1322accb3dd44acbaf1dbdc2114db4f_cb162d4eff0f3b93"
    label = "Parc Eolien · production_par_eolienne"
    runtime_tool = StructuredTool(
        name=name,
        description="MCP tool: production_par_eolienne.",
        args_schema={},
        metadata={"mcp_display_name": label},
    )
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(
        deep_mod, "_create_compiled_deep_agent", lambda **kwargs: object()
    )
    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(
            tool_provider=cast(Any, SimpleNamespace(get_tools=lambda: [runtime_tool]))
        ),
        conversation_filesystem=_fake_conversation_filesystem(),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    executor = cast(_FakeExecutor, await runtime.build_executor(_binding()))

    assert executor.kwargs["tool_display_names"] == {name: label}
    assert name in cast(Collection[str], executor.kwargs["available_tool_names"])


def _fake_definition() -> ReActAgentDefinition:
    return cast(ReActAgentDefinition, _FakeDefinition())


@pytest.mark.asyncio
async def test_deep_binds_local_tool_and_returns_validation_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def _fake_compile(**kwargs: object) -> object:
        captured.update(kwargs)
        return object()

    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)
    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(),
        conversation_filesystem=_fake_conversation_filesystem(),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    await runtime.build_executor(_binding())

    tools = cast(list, captured["tools"])
    geo_tools = [tool for tool in tools if tool.name == "geo_render_points"]
    assert len(geo_tools) == 1
    response = await geo_tools[0].ainvoke(
        {
            "type": "tool_call",
            "id": "invalid-geo",
            "name": geo_tools[0].name,
            "args": {"points": [{"latitude": 91, "longitude": 2}]},
        }
    )
    assert isinstance(response, ToolMessage)
    assert response.status == "error"
    assert "points.0.latitude" in str(response.content)
    assert response.artifact is None


@pytest.mark.asyncio
async def test_deep_build_executor_wires_observability_middleware(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def _fake_compile(**kwargs: object) -> object:
        captured["middleware"] = list(cast(list, kwargs["middleware"]))
        return object()

    monkeypatch.setattr(deep_mod, "ReActRuntimeToolResolver", _FakeResolver)
    monkeypatch.setattr(deep_mod, "ReActToolBinder", _FakeBinder)
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)

    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(),
        conversation_filesystem=_fake_conversation_filesystem(),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    await runtime.build_executor(_binding())

    # The fake tool pipeline resolves no tools, so the filesystem guard
    # clause also fires — this test only cares about the model wrapper order.
    wired = captured["middleware"]
    assert type(wired[0]) is CheckpointHygieneMiddleware
    assert type(wired[1]) is TurnSteeringMiddleware
    assert type(wired[2]) is TodoListMiddleware
    assert type(wired[3]) is RateLimitRetryMiddleware
    assert type(wired[4]) is ToolCallTextRecoveryMiddleware
    assert type(wired[5]) is CurrentDateMiddleware
    assert type(wired[6]) is UserIdentityMiddleware
    assert type(wired[7]) is TracingKpiMiddleware
    assert type(wired[8]) is ToolObservabilityMiddleware


@pytest.mark.asyncio
async def test_deep_build_executor_guards_unbound_execute_tool(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def _fake_compile(**kwargs: object) -> object:
        captured.update(kwargs)
        return object()

    monkeypatch.setattr(deep_mod, "ReActRuntimeToolResolver", _FakeResolver)
    monkeypatch.setattr(deep_mod, "ReActToolBinder", _PartialFilesystemBinder)
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)

    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(),
        conversation_filesystem=_fake_conversation_filesystem(),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    await runtime.build_executor(_binding())

    middleware = cast(list[AgentMiddleware], captured["middleware"])
    guards = [m for m in middleware if type(m) is ToolCallLimitMiddleware]
    assert [guard.tool_name for guard in guards] == ["execute"]
    assert "filesystem tools are disabled in this runtime: execute" in cast(
        str, captured["system_prompt"]
    )


@pytest.mark.asyncio
async def test_deep_build_executor_uses_scratchpad_as_default_without_capability(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def _fake_compile(**kwargs: object) -> object:
        captured.update(kwargs)
        return object()

    scratchpad = cast(Any, SimpleNamespace())
    deep_namespace = cast(Any, SimpleNamespace())
    conversation_filesystem = SimpleNamespace(
        scratchpad=lambda: scratchpad,
        namespace=lambda name, **kwargs: (
            deep_namespace if name == ".deep" else scratchpad
        ),
        quotas=SimpleNamespace(
            scratchpad_max_bytes=100,
            scratchpad_max_files=10,
            deep_max_bytes=100,
            deep_max_files=10,
        ),
    )
    monkeypatch.setattr(deep_mod, "ReActRuntimeToolResolver", _FakeResolver)
    monkeypatch.setattr(deep_mod, "ReActToolBinder", _FakeBinder)
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)

    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(),
        conversation_filesystem=cast(Any, conversation_filesystem),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    await runtime.build_executor(_binding())

    system_prompt = cast(str, captured["system_prompt"])
    assert "BASE-TEMPLATE" in system_prompt
    assert (
        "`/` is the shared workspace for collaboration between the "
        "parent agent and its sub-agents"
    ) in system_prompt
    assert "for example `/notes.md`" in system_prompt
    assert "`/.deep/` is reserved for runtime artifacts." in system_prompt

    backend = cast(CompositeBackend, captured["backend"])
    assert isinstance(backend, CompositeBackend)
    assert set(backend.routes) == {"/.deep/"}
    assert backend.artifacts_root == "/.deep"
    assert (
        cast(
            deep_mod.ConversationNamespaceBackend,
            backend.default,
        )._namespace
        is scratchpad
    )
    assert (
        cast(
            deep_mod.ConversationNamespaceBackend,
            backend.routes["/.deep/"],
        )._namespace
        is deep_namespace
    )
    guards = [
        middleware.tool_name
        for middleware in cast(list[AgentMiddleware], captured["middleware"])
        if type(middleware) is ToolCallLimitMiddleware
    ]
    assert guards == ["execute"]


@pytest.mark.asyncio
async def test_deep_build_executor_wires_capability_middleware(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A selected capability's middleware (e.g. ToolCarrierMiddleware, the
    only channel that delivers its tools) must reach the compiled deep
    agent, not be silently dropped — this was the regression the dispatch
    fix would otherwise have introduced (previously Deep only ran, by
    accident, via ReActRuntime, which does wire capability_block)."""
    captured: dict[str, Any] = {}

    def _fake_compile(**kwargs: object) -> object:
        captured.update(kwargs)
        return object()

    monkeypatch.setattr(deep_mod, "ReActRuntimeToolResolver", _FakeResolver)
    monkeypatch.setattr(deep_mod, "ReActToolBinder", _FakeBinder)
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)

    marker = _MarkerMiddleware()
    capability_block = CapabilityAgentBlock(
        middleware=(marker,), hitl={}, tools=(), mcp_prompt_groups=()
    )
    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(),
        capability_block=capability_block,
        conversation_filesystem=_fake_conversation_filesystem(),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    await runtime.build_executor(_binding())

    assert marker in captured["middleware"]
    assert marker in captured["subagent_middleware"]
    parent_hygiene = next(
        m for m in captured["middleware"] if isinstance(m, CheckpointHygieneMiddleware)
    )
    child_hygiene = next(
        m
        for m in captured["subagent_middleware"]
        if isinstance(m, CheckpointHygieneMiddleware)
    )
    assert parent_hygiene is not child_hygiene
    assert any(
        isinstance(m, DeepChildHitlMiddleware) for m in captured["subagent_middleware"]
    )
    parent_recovery = next(
        m
        for m in captured["middleware"]
        if isinstance(m, ToolCallTextRecoveryMiddleware)
    )
    child_recovery = next(
        m
        for m in captured["subagent_middleware"]
        if isinstance(m, ToolCallTextRecoveryMiddleware)
    )
    assert parent_recovery is not child_recovery


@pytest.mark.asyncio
async def test_deep_child_prompt_and_graph_exclude_parent_only_tool(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def _fake_compile(**kwargs: object) -> object:
        captured.update(kwargs)
        return object()

    @tool
    def publish_file(content: str) -> str:
        """Publish a file for download."""
        return content

    child_block = CapabilityAgentBlock(middleware=(), hitl={}, tools=())
    parent_block = CapabilityAgentBlock(
        middleware=(ToolCarrierMiddleware((publish_file,), capability_id="output"),),
        hitl={},
        tools=(publish_file,),
        subagent_block=child_block,
    )
    monkeypatch.setattr(deep_mod, "ReActRuntimeToolResolver", _FakeResolver)
    monkeypatch.setattr(deep_mod, "ReActToolBinder", _FakeBinder)
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)
    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(),
        capability_block=parent_block,
        conversation_filesystem=_fake_conversation_filesystem(),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    executor = await runtime.build_executor(_binding())

    assert "publish_file" in cast(str, captured["system_prompt"])
    assert "publish_file" not in cast(str, captured["subagent_system_prompt"])
    assert publish_file not in cast(list[Any], captured["subagent_tools"])
    assert any(
        publish_file in getattr(mw, "tools", ())
        for mw in cast(list[AgentMiddleware], captured["middleware"])
    )
    assert all(
        publish_file not in getattr(mw, "tools", ())
        for mw in cast(list[AgentMiddleware], captured["subagent_middleware"])
    )
    assert cast(_FakeExecutor, executor).kwargs["collect_subgraph_artifacts"] is True


@pytest.mark.asyncio
async def test_deep_build_executor_binds_child_filesystem_override(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def _fake_compile(**kwargs: object) -> object:
        captured.update(kwargs)
        return object()

    monkeypatch.setattr(deep_mod, "ReActRuntimeToolResolver", _FakeResolver)
    monkeypatch.setattr(deep_mod, "ReActToolBinder", _FakeBinder)
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)

    child_rules = [
        FilesystemPermission(operations=["read"], paths=["/**"], mode="deny")
    ]
    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(),
        conversation_filesystem=_fake_conversation_filesystem(),
        subagent_permissions=child_rules,
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    await runtime.build_executor(_binding())

    assert captured["subagent_permissions"] == child_rules
    assert captured["permissions"] != child_rules
    child_concat = next(
        middleware
        for middleware in cast(list[AgentMiddleware], captured["subagent_middleware"])
        if isinstance(middleware, deep_mod.ConcatFilesMiddleware)
    )
    result = await child_concat.tools[0].ainvoke(
        {
            "type": "tool_call",
            "name": "concat_files",
            "args": {"paths": ["/input.txt"], "output_path": "/output.txt"},
            "id": "child-denied",
        }
    )
    assert isinstance(result, ToolMessage)
    assert getattr(result.artifact, "is_error", False)
    assert "Permission denied for read on /output.txt" in str(result.content)


@pytest.mark.asyncio
async def test_deep_build_executor_no_longer_rejects_capability_hitl(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A capability with a non-empty `hitl_specs()` must not be rejected at
    build time — `build_executor` threads the binding into the wired
    FredHitlMiddleware instead (RUNTIME-EXECUTION-CONTRACT.md §8.76)."""
    binding = CapabilityHitlBinding(
        spec=HitlSpec(tool="send_email", require=True),
        context=cast(Any, None),
    )
    capability_block = CapabilityAgentBlock(
        middleware=(), hitl={"send_email": binding}, tools=(), mcp_prompt_groups=()
    )
    captured: dict[str, Any] = {}

    def _fake_compile(**kwargs: object) -> object:
        captured["middleware"] = list(cast(list, kwargs["middleware"]))
        return object()

    monkeypatch.setattr(deep_mod, "ReActRuntimeToolResolver", _FakeResolver)
    monkeypatch.setattr(deep_mod, "ReActToolBinder", _FakeBinder)
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)

    runtime = deep_mod.DeepAgentRuntime(
        definition=_fake_definition(),
        services=RuntimeServices(),
        capability_block=capability_block,
        conversation_filesystem=_fake_conversation_filesystem(),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    await runtime.build_executor(_binding())

    hitl_middleware = next(
        m for m in captured["middleware"] if type(m) is FredHitlMiddleware
    )
    assert hitl_middleware._approval.decision("send_email", {}) == (True, None)


@pytest.mark.asyncio
async def test_deep_build_executor_no_longer_rejects_operator_tool_approval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An enabled operator `ToolApprovalPolicy` must not be rejected at build
    time — `build_executor` threads it into the same wired FredHitlMiddleware
    capability HITL already uses (RUNTIME-EXECUTION-CONTRACT.md §8.76)."""
    captured: dict[str, Any] = {}

    def _fake_compile(**kwargs: object) -> object:
        captured["middleware"] = list(cast(list, kwargs["middleware"]))
        return object()

    monkeypatch.setattr(deep_mod, "ReActRuntimeToolResolver", _FakeResolver)
    monkeypatch.setattr(deep_mod, "ReActToolBinder", _FakeBinder)
    monkeypatch.setattr(deep_mod, "_TransportBackedReActExecutor", _FakeExecutor)
    monkeypatch.setattr(deep_mod, "_create_compiled_deep_agent", _fake_compile)

    definition = _FakeDefinition()
    definition.tool_approval_enabled = True
    runtime = deep_mod.DeepAgentRuntime(
        definition=cast(ReActAgentDefinition, definition),
        services=RuntimeServices(),
        conversation_filesystem=_fake_conversation_filesystem(),
    )
    runtime._model = cast(BaseChatModel, SimpleNamespace())

    await runtime.build_executor(_binding())

    hitl_middleware = next(
        m for m in captured["middleware"] if type(m) is FredHitlMiddleware
    )
    assert hitl_middleware._approval.decision("send_email", {}) == (True, None)
    assert hitl_middleware._approval.decision("other_tool", {}) == (False, None)


@pytest.mark.asyncio
async def test_compiled_deep_parent_executes_write_todos() -> None:
    todos = [{"content": "Inspect the documents", "status": "in_progress"}]
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(),
    )
    graph = cast(
        Any,
        deep_mod._create_compiled_deep_agent(
            model=ToolFriendlyFakeChatModel(
                responses=[
                    AIMessage(
                        content="",
                        tool_calls=[
                            {
                                "name": "write_todos",
                                "args": {"todos": todos},
                                "id": "todo-1",
                            }
                        ],
                    ),
                    AIMessage(content="Working on it"),
                ]
            ),
            tools=[],
            system_prompt="Plan the work.",
            checkpointer=InMemorySaver(),
            subagent_middleware=[],
            middleware=middleware,
            backend=StateBackend(),
            permissions=[],
        ),
    )

    state = await in_turn(
        _binding(),
        graph.ainvoke(
            {"messages": [HumanMessage(content="Inspect these documents")]},
            {"configurable": {"thread_id": "todo-deep"}},
        ),
    )

    assert state["todos"] == todos
    assert any(
        isinstance(message, ToolMessage) and message.tool_call_id == "todo-1"
        for message in state["messages"]
    )


@pytest.mark.asyncio
async def test_compiled_deep_parent_executes_mixed_mistral_calls() -> None:
    executed: list[str] = []

    @tool
    def query_tabular_documents(sql: str, dataset_uids: list[str]) -> str:
        """Read fake rows."""

        executed.append(sql)
        return "one fake row"

    content: list[str | dict[str, object]] = [
        {"type": "text", "text": "query"},
        "_tabular_documents",
        {"type": "reference", "reference_ids": []},
        {"type": "text", "text": '{"sql":"'},
        'SELECT COUNT(*) FROM fake_fleet","dataset_uids":["fake"]} '
        + 'query_tabular_documents{"sql":"SELECT COUNT(*) FROM fake_vehicles","dataset_uids":["fake"]}',
    ]
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names={"query_tabular_documents"},
    )
    graph = cast(
        Any,
        deep_mod._create_compiled_deep_agent(
            model=ToolFriendlyFakeChatModel(
                responses=[
                    AIMessage(
                        content=content,
                        response_metadata={"model_name": "mistral-medium-latest"},
                    ),
                    AIMessage(content="two queries completed"),
                ]
            ),
            tools=[query_tabular_documents],
            system_prompt="Answer briefly.",
            checkpointer=InMemorySaver(),
            subagent_middleware=[],
            middleware=middleware,
            backend=StateBackend(),
            permissions=[],
        ),
    )

    state = await in_turn(
        _binding(),
        graph.ainvoke(
            {"messages": [HumanMessage(content="count the fleet")]},
            {"configurable": {"thread_id": "mixed-mistral-deep"}},
        ),
    )

    assert sorted(executed) == [
        "SELECT COUNT(*) FROM fake_fleet",
        "SELECT COUNT(*) FROM fake_vehicles",
    ]
    messages = state["messages"]
    recovered = [
        message
        for message in messages
        if isinstance(message, AIMessage) and message.tool_calls
    ]
    assert len(recovered) == 1
    call_ids = {call["id"] for call in recovered[0].tool_calls}
    result_ids = {
        message.tool_call_id for message in messages if isinstance(message, ToolMessage)
    }
    assert result_ids == call_ids
    assert messages[-1].content == "two queries completed"


@pytest.mark.asyncio
async def test_compiled_deep_parent_sanitizes_payload_without_rewriting_checkpoint() -> (
    None
):
    payloads: list[dict[str, Any]] = []
    serializer = ChatOpenAI(model="mistral-small", api_key=SecretStr("offline-test"))

    class CapturePayload(AgentMiddleware):
        async def awrap_model_call(
            self,
            request: ModelRequest,
            handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
        ) -> ModelResponse:
            payloads.append(serializer._get_request_payload(request.messages))
            return await handler(request)

    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(),
        capability_block=CapabilityAgentBlock(
            middleware=(CapturePayload(),),
            tools=(),
            hitl={},
            mcp_prompt_groups=(),
        ),
    )
    messages = [
        HumanMessage(content="old question", id="human-old"),
        AIMessage(
            content="",
            id="dangling",
            tool_calls=[
                {"name": "lookup", "args": {}, "id": "unanswered"},
            ],
        ),
        HumanMessage(content="current question", id="human-current"),
        AIMessage(
            content=[
                {"type": "thinking", "thinking": [{"type": "text", "text": "list it"}]}
            ],
            name="general-purpose",
            id="named",
            tool_calls=[
                {"name": "lookup", "args": {}, "id": "answered"},
            ],
        ),
        ToolMessage(
            content="found", tool_call_id="answered", name="lookup", id="result"
        ),
    ]
    before = [message.model_dump() for message in messages]
    graph = cast(
        Any,
        deep_mod._create_compiled_deep_agent(
            model=ToolFriendlyFakeChatModel(responses=[AIMessage(content="done")]),
            tools=[],
            system_prompt="Answer briefly.",
            checkpointer=InMemorySaver(),
            subagent_middleware=[],
            middleware=middleware,
            backend=StateBackend(),
            permissions=[],
        ),
    )
    config = {"configurable": {"thread_id": "hygiene-parent"}}
    await in_turn(_binding(), graph.ainvoke({"messages": messages}, config))
    wire = payloads[0]["messages"]
    assistants = [message for message in wire if message["role"] == "assistant"]
    assert all("name" not in message for message in assistants)
    replayed = next(
        message
        for message in assistants
        if message["tool_calls"][0]["id"] == "answered"
    )
    assert isinstance(replayed["content"], str)
    assert "list it" in replayed["content"]
    # Deep repairs older dangling calls before model wrappers run.
    call_ids = {call["id"] for message in assistants for call in message["tool_calls"]}
    result_ids = {
        message["tool_call_id"] for message in wire if message["role"] == "tool"
    }
    assert call_ids == result_ids
    assert [message.model_dump() for message in messages] == before
    checkpoint = await graph.aget_state(config)
    persisted = {message.id: message for message in checkpoint.values["messages"]}
    for original in messages:
        assert persisted[original.id].model_dump() == original.model_dump()


@pytest.mark.asyncio
async def test_deep_hygiene_leaves_history_size_to_deep_compaction() -> None:
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(),
    )
    # Deep's summarization middleware owns compaction: no count or size trim.
    messages: list[AnyMessage] = [
        HumanMessage(content=str(index)) for index in range(501)
    ]
    messages.append(HumanMessage(content="x" * 250_000))
    seen: list[ModelRequest] = []

    async def handler(request: ModelRequest) -> ModelResponse:
        seen.append(request)
        return ModelResponse(result=[AIMessage(content="done")])

    await middleware[0].awrap_model_call(
        ModelRequest(model=ToolFriendlyFakeChatModel(responses=[]), messages=messages),
        handler,
    )
    assert seen[0].messages == messages


@pytest.mark.asyncio
async def test_deep_hygiene_removes_dangling_calls_without_changing_input() -> None:
    middleware = deep_mod._build_deepagent_runtime_middleware(
        tracer=None,
        kpi=None,
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(),
    )
    messages = [
        HumanMessage(content="old"),
        AIMessage(
            content="", tool_calls=[{"name": "lookup", "args": {}, "id": "missing"}]
        ),
        HumanMessage(content="new"),
    ]
    before = [message.model_dump() for message in messages]

    async def handler(request: ModelRequest) -> ModelResponse:
        assert request.messages == [messages[0], messages[2]]
        return ModelResponse(result=[AIMessage(content="done")])

    await middleware[0].awrap_model_call(
        ModelRequest(model=ToolFriendlyFakeChatModel(responses=[]), messages=messages),
        handler,
    )
    assert [message.model_dump() for message in messages] == before


@pytest.mark.asyncio
async def test_native_child_hides_flat_and_function_tool_schemas() -> None:
    gate = DeepChildHitlMiddleware(
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(
            enabled=True, always_require_tools=("gated",)
        ),
        available_tool_names={"gated", "safe"},
    )
    request = ModelRequest(
        model=ToolFriendlyFakeChatModel(responses=[]),
        messages=[],
        tools=[
            {"name": "gated"},
            {"type": "function", "function": {"name": "gated"}},
            {"name": "safe"},
        ],
    )
    captured = []

    async def handler(value: ModelRequest) -> ModelResponse:
        captured.append(value)
        return ModelResponse(result=[AIMessage(content="done")])

    await gate.awrap_model_call(request, handler)
    assert captured[0].tools == [{"name": "safe"}]
    assert len(request.tools) == 3
    await gate.awrap_model_call(captured[0], handler)
    assert captured[1] is captured[0]


def test_native_child_missing_call_id_refuses_entire_batch() -> None:
    gate = DeepChildHitlMiddleware(
        binding=_binding(),
        approval_policy=ToolApprovalPolicy(),
        available_tool_names=set(),
    )
    assert gate._resolve_approval(
        [
            GatedToolCall(
                tool_call_id=None, tool_name="gated", tool_args={}, question=None
            )
        ]
    ) == {"jump_to": "model"}
