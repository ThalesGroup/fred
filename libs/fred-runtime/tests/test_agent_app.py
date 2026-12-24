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
Offline unit tests for the fred-runtime agent execution app.

Ref: docs/backlog/BACKLOG.md §3d — managed agent tuning application, MCP server
     selection (C1), tuning value application via _apply_runtime_tuning, KPI emission.
     Also covers: docs/backlog/BACKLOG.md §3d.9 (P1 — prompts.system overlay).
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Iterator
from pathlib import Path
from threading import Event
from time import monotonic
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import fred_core.security.oidc as oidc_module
import httpx
import pytest
from conftest import (
    StaticChatModelFactory,
    StaticWorkloadTokens,
    ToolFriendlyFakeChatModel,
    install_delegation_runtime,
    migrate_test_config,
)
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from fred_core.common.config_loader import get_config
from fred_core.common.team_id import personal_team_id
from fred_core.conversation_trace import (
    TRACE_BINDING_SESSION_HEADER,
    TRACE_BINDING_WORKLOAD_HEADER,
    TRACE_CONTENT_POLICY_HEADER,
    TRACE_SEGMENT_HEADER,
    OtlpTraceSpan,
    TraceAdmission,
    TraceFinalization,
    TraceOutcome,
)
from fred_core.filesystem.local_filesystem import LocalFilesystem
from fred_core.history.history_schema import (
    SESSION_BINDING_HEADER,
    TraceFailureCategory,
)
from fred_core.history.postgres_history_store import PostgresHistoryStore
from fred_core.kpi.kpi_writer import KPIWriter
from fred_core.kpi.log_kpi_store import KpiLogStore
from fred_core.kpi.noop_kpi_writer import NoOpKPIWriter
from fred_core.kpi.prometheus_kpi_store import PrometheusKPIStore
from fred_core.model.openai_chat import FredChatOpenAI
from fred_core.model.streamed_tool_call_ids import AsyncToolCallIdTransport
from fred_core.security.delegation import (
    AssertedUser,
    get_delegation_config,
    initialize_delegation,
    preserved_delegation,
)
from fred_core.security.delegation import DelegationConfig as CoreDelegationConfig
from fred_core.security.models import AuthorizationError, Resource
from fred_core.security.rebac.rebac_engine import (
    ORGANIZATION_ID,
    OrganizationPermission,
    RebacDisabledResult,
    TeamPermission,
)
from fred_core.security.structure import KeycloakUser
from fred_core.users.store import postgres_user_store
from fred_runtime.app import AgentPodConfig, conversation_trace, create_agent_app
from fred_runtime.app import agent_app as agent_app_module
from fred_runtime.app import context as context_module
from fred_runtime.app.context import PodApplicationContext
from fred_runtime.app.conversation_trace import (
    ConversationTraceClient,
    ManagedTurnCapture,
)
from fred_runtime.app.conversation_trace_artifacts import HttpTurnBuffer
from fred_runtime.app.conversation_trace_blocks import TraceBlockWriter
from fred_runtime.app.conversation_trace_storage import TraceObjectIO
from fred_runtime.app.dependencies import get_pod_container_from_app
from fred_runtime.common.outbound_credentials import set_delegation_runtime
from fred_runtime.conversation_filesystem import ConversationFilesystemService
from fred_runtime.react.middleware import rate_limit_retry
from fred_runtime.runtime_context import (
    RuntimeConfig,
    get_runtime_context,
    set_runtime_context,
)
from fred_runtime.runtime_context import RuntimeContext as FredRuntimeContext
from fred_runtime.runtime_support.checkpoints import checkpoint_config
from fred_runtime.runtime_support.llm_diagnostics import (
    MODEL_ID_METADATA,
    MODEL_ROUTE_METADATA,
)
from fred_sdk.authoring import ReActAgent, tool
from fred_sdk.authoring.api import ToolContext
from fred_sdk.contracts.context import (
    AgentInvocationRequest,
    BoundRuntimeContext,
    InvocationScope,
    ModelBinding,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
    ToolContentBlock,
    ToolContentKind,
    ToolInvocationResult,
)
from fred_sdk.contracts.execution import (
    RuntimeExecuteRequest,
)
from fred_sdk.contracts.models import ReActAgentDefinition
from fred_sdk.contracts.runtime import (
    ConversationScratchpadFileNotFoundError,
    HistoryStorePort,
)
from langchain_core.messages import AIMessage
from langgraph.checkpoint.base import empty_checkpoint
from pydantic import AnyHttpUrl, SecretStr


def test_office_author_uses_only_verified_execution_subject() -> None:
    user = KeycloakUser(
        uid="verified-user",
        username="verified-name",
        roles=[],
        first_name=" Ada ",
        last_name=" Lovelace ",
    )
    delegated = AssertedUser(
        uid="verified-user", client_id="delegate", run_id="run", agent_id="agent"
    )

    assert agent_app_module._verified_keycloak_user(user) is user
    assert agent_app_module._verified_keycloak_user(delegated) is None
    assert agent_app_module._verified_keycloak_user(None) is None

    internal_req = agent_app_module._AgentExecuteRequest.model_validate(
        {
            "agent_id": "agent",
            "message": "hello",
            "_verified_user": user.model_dump(),
        }
    )
    assert internal_req._verified_user is None


@pytest.fixture(autouse=True)
def _clear_runtime_context() -> Iterator[None]:
    set_runtime_context(None)
    yield
    set_runtime_context(None)


@pytest.fixture
def offline_runtime_context() -> None:
    set_runtime_context(
        FredRuntimeContext(RuntimeConfig(knowledge_flow_url="http://kf.invalid"))
    )


@tool("demo.echo", description="Echo the provided text.")
async def _demo_echo(ctx: ToolContext, text: str) -> str:
    """
    Return the provided text so the regression test exercises an authored tool.

    Why this exists:
    - reproduces the exact local-authored-tool path that previously failed in
      the pod app with a missing `RuntimeServices.tool_invoker`

    How to use it:
    - invoked indirectly by the test ReAct agent through the runtime

    Example:
    - `await _demo_echo(ctx, "hello")`
    """

    return f"echo:{text}"


@tool("demo.team_scope", description="Return the current team scope.")
async def _demo_team_scope(ctx: ToolContext) -> str:
    """
    Return the team id bound to the current runtime context.

    Why this exists:
    - managed agent-instance execution should override team scope from the
      control-plane resolution instead of trusting caller-supplied context

    How to use it:
    - invoked by the managed-instance regression agent through the runtime

    Example:
    - `await _demo_team_scope(ctx)`
    """

    return f"team:{ctx.binding.portable_context.team_id or 'none'}"


@tool("demo.context_prompt", description="Return the conversation context prompt.")
async def _demo_context_prompt(ctx: ToolContext) -> str:
    """
    Return the context_prompt_text bound to the current runtime context.

    Why this exists:
    - the marketplace/library prompt selected for a conversation is forwarded by
      the frontend as ``runtime_context.context_prompt_text`` and must survive the
      request → RuntimeContext binding, or no agent ever sees a selected prompt

    How to use it:
    - invoked by the context-prompt regression agent through the runtime

    Example:
    - `await _demo_context_prompt(ctx)`
    """

    runtime = ctx.binding.runtime_context
    attachment_ids = ",".join(item.attachment_id for item in runtime.attachments or ())
    return f"ctxprompt:{runtime.context_prompt_text or 'none'}|attachments:{attachment_ids}"


@tool("demo.team_routing", description="Return the bound team routing policy snapshot.")
async def _demo_team_routing(ctx: ToolContext) -> str:
    """
    Return the team routing policy fields bound to the current runtime context.

    Why this exists:
    - the team default and the user's per-conversation choice are forwarded by
      the frontend, and the runtime rebuilds RuntimeContext field by field: a
      field nobody names is silently dropped before model selection
    - the team-disabled set and the instance recommendation are TRUSTED
      binding fields: echoed so tests prove a request body cannot set them
    - the platform-operator `chat` model binding is different: it is NOT
      read from `runtime_context` at all — a request
      body must never be able to set it. It is TRUSTED, resolved by
      control-plane on the same per-turn `ManagedAgentRuntimeBinding` lookup
      as the reasoning snapshot, and lands on
      `ctx.binding.platform_chat_model_binding` — never client-forwarded, so
      never `none` for a managed turn where the admin has one set and never
      forgeable via the request body.

    How to use it:
    - invoked by the team-routing regression agent through the runtime
    """

    rc = ctx.binding.runtime_context
    disabled = ",".join(ctx.binding.team_disabled_model_ids)
    platform_binding = ctx.binding.platform_chat_model_binding
    bindings = (
        f"chat={platform_binding.provider}/{platform_binding.name}"
        if platform_binding is not None
        else "none"
    )
    return (
        f"profile:{rc.chat_default_profile_id or 'none'}"
        f"|choice:{rc.chat_profile_id or 'none'}"
        f"|disabled:{disabled or 'none'}"
        f"|recommended:{ctx.binding.recommended_chat_profile_id or 'none'}"
        f"|bindings:{bindings}"
    )


@tool("demo.reasoning", description="Return the bound reasoning activation snapshot.")
async def _demo_reasoning(ctx: ToolContext) -> str:
    """
    Return the platform reasoning activation bound to the current runtime context.

    Why this exists:
    - the admin's per-model reasoning toggle ships through the same
      three-hop channel the two probes above cover, and `RuntimeContext` is
      rebuilt field-by-field in `agent_app._iterate_runtime_event_payloads` —
      a field nobody names is silently dropped. Both neighbours here exist
      because that already happened twice in production.
    - The blast radius is specific: model routing strips the reasoning
      settings for every model absent from this list, so a dropped field
      pins reasoning permanently off and makes the admin toggle decorative.

    How to use it:
    - invoked by the reasoning regression agent through the runtime
    """

    rc = ctx.binding.runtime_context
    ids = rc.reasoning_enabled_model_ids
    return (
        f"reasoning:{','.join(ids) if ids else 'none'}"
        f"|turn:{'unset' if rc.reasoning is None else str(rc.reasoning).lower()}"
    )


class _ReasoningAgent(ReActAgent):
    """Tiny agent that surfaces the bound reasoning activation through a tool."""

    agent_id: str = "rags.sample.reasoning"
    role: str = "Reasoning activation probe"
    description: str = "Reports the reasoning activation snapshot it received."
    system_prompt_template: str = "Use the demo_reasoning tool, then answer."
    tools = (_demo_reasoning,)


class _EchoAgent(ReActAgent):
    """
    Small authored agent used to validate pod runtime wiring.

    Why this exists:
    - the regression needs a real `ReActAgent` definition so toolset
      registration, declared tool refs, and runtime execution all follow the
      same authored-tool path as downstream pods

    How to use it:
    - instantiate inside the test and register it in the app registry

    Example:
    - `registry = {_EchoAgent().agent_id: _EchoAgent()}`
    """

    agent_id: str = "rags.sample.echo"
    role: str = "Echo tool agent"
    description: str = "Uses a local authored tool to echo input."
    system_prompt_template: str = "Use the demo_echo tool, then answer briefly."
    tools = (_demo_echo,)


class _TeamScopeAgent(ReActAgent):
    """
    Small agent used to assert managed team scoping in pod execution tests.

    Why this exists:
    - the pod should execute an `agent_instance_id` using the team resolved by
      control-plane, and this agent exposes that scope through a tiny authored
      tool

    How to use it:
    - register it only in the managed-instance regression test

    Example:
    - `registry = {_TeamScopeAgent().agent_id: _TeamScopeAgent()}`
    """

    agent_id: str = "sentinel.react.v2"
    role: str = "Sentinel"
    description: str = "Reports the current team scope."
    system_prompt_template: str = "Use the team_scope tool and answer with its result."
    tools = (_demo_team_scope,)


def _build_test_config(
    tmp_path,
    *,
    control_plane_url: str | None = None,
    metrics_backend: str = "logging",
    kpi_process_metrics_interval_sec: int = 0,
    max_chat_input_chars: int = 5_000,
    user_security_enabled: bool = False,
    act_for_people: bool = False,
    accept_delegated_calls: bool = False,
) -> AgentPodConfig:
    """
    Build an offline pod config for the authored-tool regression test.

    Why this exists:
    - the reusable app factory expects the same structured config as a real pod
    - the test keeps everything local by using disabled security and SQLite

    How to use it:
    - call once per test with pytest's `tmp_path`

    Example:
    - `config = _build_test_config(tmp_path)`
    """

    prometheus_enabled = metrics_backend == "prometheus"
    config = AgentPodConfig.model_validate(
        {
            "app": {
                "runtime_id": "test-pod",
                "name": "Test Pod",
                "base_url": "/pod/v1",
                "port": 8000,
                "log_level": "info",
                # OpenAI-compat is opt-in (off by default, RUNTIME-07 F-A); the
                # broad app test below asserts the /v1 surface, so enable it here.
                "openai_compat": True,
                "max_chat_input_chars": max_chat_input_chars,
            },
            "security": {
                "m2m": {
                    "enabled": False,
                    "realm_url": "http://localhost:8080/realms/fred",
                    "client_id": "test-m2m",
                },
                "user": {
                    "enabled": user_security_enabled,
                    "realm_url": "http://localhost:8080/realms/fred",
                    "client_id": "test-user",
                },
                "authorized_origins": [],
                "delegation": {
                    "act_for_people": act_for_people,
                    "accept_delegated_calls": accept_delegated_calls,
                },
            },
            "ai": {
                "knowledge_flow_url": "http://localhost:8111/knowledge-flow/v1",
            },
            "observability": {
                "kpi": {
                    "log": {"enabled": True},
                    "prometheus": {"enabled": prometheus_enabled, "port": 9900},
                    "opensearch": {"enabled": False},
                    "process_metrics_interval_sec": kpi_process_metrics_interval_sec,
                },
            },
            "storage": {
                "postgres": {
                    "sqlite_path": str(tmp_path / "runtime.sqlite3"),
                },
                "object_store": {
                    "type": "local",
                    "root": str(tmp_path / "filesystem"),
                },
            },
            "platform": {
                "control_plane_url": control_plane_url,
            },
        }
    )
    # The pod refuses to start against an unmigrated database (#2290) —
    # create the Alembic-owned schema first, as the deploy migration job does.
    return migrate_test_config(config)


def test_lifespan_identifies_this_pod_by_slug_in_logs_and_runtime_config(
    monkeypatch, tmp_path
) -> None:
    """Both telemetry streams must name the pod by `app.runtime_id`.

    `app.name` is a display string ("Test Pod"): sourcing an identifier from
    it puts spaces and capitals in a Prometheus label, and makes the log
    stream's `service` disagree with the KPI one so the two cannot be joined.
    """
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    log_setup_calls: list[str] = []
    real_log_setup = agent_app_module.log_setup

    def _record_log_setup(*, service_name: str, **kwargs):
        log_setup_calls.append(service_name)
        return real_log_setup(service_name=service_name, **kwargs)

    monkeypatch.setattr(agent_app_module, "log_setup", _record_log_setup)

    app = create_agent_app(
        registry={_EchoAgent().agent_id: _EchoAgent()},
        config=_build_test_config(tmp_path),
    )

    with TestClient(app):
        assert get_runtime_context().config.service_name == "test-pod"

    assert log_setup_calls == ["test-pod"]


@pytest.fixture
def _pod_inbound_security() -> Iterator[None]:
    """Keycloak validation and grant acceptance are process-wide in the shared
    library; restore both so a later test sees the offline defaults."""
    keycloak_enabled = oidc_module.KEYCLOAK_ENABLED
    acceptance = get_delegation_config()
    yield
    oidc_module.KEYCLOAK_ENABLED = keycloak_enabled
    initialize_delegation(acceptance)
    set_delegation_runtime(None)


_ACCESS_KIND = "Bearer"


def _secured_pod(
    monkeypatch,
    tmp_path,
    *,
    caller_client_id: str,
    requires_active_accounts: bool = True,
    account_status_model_error: Exception | None = None,
    accept_delegated_calls: bool = True,
    **token: object,
):
    """A pod whose door is the shared user dependency, with the token decoded
    locally and grant acceptance switched on the way a receiver has it.

    `accept_delegated_calls` off leaves a pod that only acts for people.
    `token` overrides what the decoded workload token carries."""
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="done")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    monkeypatch.setattr(
        oidc_module,
        "decode_jwt",
        lambda bearer: KeycloakUser(
            uid="workload-caller",
            username="workload-caller",
            roles=["service_agent"],
            client_id=caller_client_id,
        ).model_copy(update=token),
    )
    monkeypatch.setattr(
        agent_app_module,
        "rebac_factory",
        lambda *args, **kwargs: SimpleNamespace(
            requires_active_accounts=requires_active_accounts,
            enabled=True,
            validate_account_status_model=AsyncMock(
                side_effect=account_status_model_error
            ),
            require_active_account=AsyncMock(),
        ),
    )
    app = create_agent_app(
        registry={_EchoAgent().agent_id: _EchoAgent()},
        config=_build_test_config(
            tmp_path,
            user_security_enabled=True,
            act_for_people=True,
            accept_delegated_calls=accept_delegated_calls,
        ),
    )
    # Installed after construction, so a run that reached admission would leave
    # a record to find.
    delegation = install_delegation_runtime(StaticWorkloadTokens())
    return app, delegation


def test_a_role_holder_whose_token_is_not_addressed_to_delegation_is_refused(
    monkeypatch, tmp_path, _pod_inbound_security
) -> None:
    """The role alone cannot authorize delegation: the token must be addressed to it."""
    app, delegation = _secured_pod(
        monkeypatch,
        tmp_path,
        caller_client_id="caller-1",
        token_issuer="http://localhost:8080/realms/fred",
        token_audiences=frozenset({"another-receiver"}),
        token_type=_ACCESS_KIND,
        caller_roles=frozenset({"delegation_caller"}),
    )

    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            params={"person": "alice", "run": "run-1", "agent": "rags.sample.echo"},
            json={
                "agent_id": "rags.sample.echo",
                "input": "hello",
                "session_id": "session-asserted",
            },
            headers={"Authorization": "Bearer workload-bearer"},
        )

    assert response.status_code == 403
    assert response.json()["detail"] == "delegation_not_allowed"
    assert len(delegation.records) == 0


def test_a_service_bearer_without_the_caller_role_runs_as_itself_under_delegation(
    monkeypatch, tmp_path, _pod_inbound_security
) -> None:
    """The evaluator names no person: it runs on its own bearer. Its request's
    account status check passes, and a direct target skips the team check, as with
    delegation off."""
    app, delegation = _secured_pod(
        monkeypatch, tmp_path, caller_client_id="caller-1", accept_delegated_calls=False
    )

    with TestClient(app) as client:
        engine = get_runtime_context().config.rebac_engine
        assert engine is not None
        engine.require_active_account = AsyncMock()
        engine.check_user_team_permission_or_raise = AsyncMock(
            side_effect=AssertionError
        )
        engine.lookup_resources = AsyncMock(return_value=RebacDisabledResult())
        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "hello",
                "session_id": "session-service-caller",
                "runtime_context": {"team_id": "team-1"},
            },
            headers={"Authorization": "Bearer workload-bearer"},
        )
        admitted = [
            dict(event)
            for event in get_pod_container_from_app(app).audit_events_buffer
            if event["audit_event"] == "delegated_run_admitted"
        ]

    assert response.status_code == 200
    engine.require_active_account.assert_awaited_once_with("workload-caller")
    assert admitted == []
    assert len(delegation.records) == 0


@pytest.mark.parametrize(
    "accept_delegated_calls", [False, True], ids=["acting-only", "also-accepting"]
)
def test_a_role_holder_without_a_person_cannot_execute_under_delegation(
    monkeypatch, tmp_path, _pod_inbound_security, accept_delegated_calls: bool
) -> None:
    """The delegation role names no one: without a grant it is refused, not run as itself."""
    app, _ = _secured_pod(
        monkeypatch,
        tmp_path,
        caller_client_id="caller-1",
        accept_delegated_calls=accept_delegated_calls,
        roles=[],
        caller_roles=frozenset({"delegation_caller"}),
    )

    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "hello",
                "session_id": "session-role-holder",
            },
            headers={"Authorization": "Bearer workload-bearer"},
        )

    assert response.status_code == 403
    assert response.json()["detail"] == "delegated_person_required"


def test_create_agent_app_lifespan_fails_when_sql_storage_is_unreachable(
    monkeypatch, tmp_path
) -> None:
    """
    A replica whose durable SQL storage is unreachable at boot must never
    finish starting — that is what stops Kubernetes from ever marking it
    Ready (RUNTIME-EXECUTION-CONTRACT.md §8, dated entry). Regression test
    for the finding: initialize_sql() used to swallow this failure and let
    the pod start "stateless" with checkpointer/history_store silently None.
    """
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    import fred_core.sql.base_sql as base_sql_module

    def _raise(_config):
        raise ConnectionRefusedError("could not connect to server")

    monkeypatch.setattr(base_sql_module, "create_async_engine_from_config", _raise)

    app = create_agent_app(
        registry={_EchoAgent().agent_id: _EchoAgent()},
        config=_build_test_config(tmp_path),
    )

    with pytest.raises(ConnectionRefusedError):
        with TestClient(app):
            pytest.fail(
                "TestClient must not finish startup when SQL storage is unreachable"
            )


def test_lifespan_shutdown_releases_every_resource_even_when_a_step_raises(
    monkeypatch, tmp_path, caplog
) -> None:
    """A raising shutdown step must not strand the resources released after it.

    Shutdown used to be a bare sequence after `yield`. Two ways that lost the
    Keycloak refresh pool — a 32-connection httpx client — with nothing logged:
    an exception propagating out of the app skipped the whole sequence, and a
    `container.shutdown()` failure (a hung KPI task, a broken SQL dispose)
    skipped everything behind it. The pod is terminating either way; leaking a
    pool because an unrelated subsystem failed is the strictly worse outcome.
    """
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    async def _raising_shutdown(self) -> None:
        raise RuntimeError("kpi task refused to cancel")

    monkeypatch.setattr(PodApplicationContext, "shutdown", _raising_shutdown)

    closed: list[str] = []

    async def _record_close() -> None:
        closed.append("keycloak")

    monkeypatch.setattr(agent_app_module, "aclose_token_refresh_client", _record_close)

    app = create_agent_app(
        registry={_EchoAgent().agent_id: _EchoAgent()},
        config=_build_test_config(tmp_path),
    )

    # Not `caplog`: the lifespan's own `log_setup()` re-wires logging during
    # startup and detaches pytest's capture handler, so records emitted at
    # SHUTDOWN never reach `caplog.records`. Attaching to the module logger
    # after startup is what actually observes them.
    records: list[logging.LogRecord] = []

    class _Capture(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record)

    handler = _Capture()
    module_logger = logging.getLogger(agent_app_module.__name__)
    with TestClient(app):
        module_logger.addHandler(handler)
    module_logger.removeHandler(handler)

    # The step AFTER the failing one still ran...
    assert closed == ["keycloak"]
    # ...and the failure was reported rather than silently absorbed, naming
    # which step it was so a shutdown hang is diagnosable from pod logs alone.
    assert [
        r.levelname for r in records if "shutdown step failed" in r.getMessage()
    ] == ["ERROR"]
    assert "pod container" in records[0].getMessage()
    assert records[0].exc_info is not None


def test_create_agent_app_executes_local_authored_tools_and_honors_base_url(
    monkeypatch, tmp_path
) -> None:
    """
    Ensure the reusable pod app wires local authored tools through RuntimeServices.

    Why this exists:
    - before the fix, the first execution request failed with
      `ReActRuntime requires RuntimeServices.tool_invoker for demo.echo`
    - this test also verifies that the app mounts routes and OpenAPI under
      `config.app.base_url` instead of the old hardcoded `/api/v1`

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`

    Example:
    - `pytest tests/test_agent_app.py -q`
    """

    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-echo-1",
                        "name": "demo_echo",
                        "args": {"text": "hello"},
                    }
                ],
            ),
            AIMessage(content="Echo complete."),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(
        registry=registry,
        config=_build_test_config(tmp_path, max_chat_input_chars=37),
    )

    with TestClient(app) as client:
        assert client.get("/api/v1/agents").status_code == 404

        list_response = client.get("/pod/v1/agents")
        assert list_response.status_code == 200
        assert list_response.json() == ["rags.sample.echo"]

        templates_response = client.get("/pod/v1/agents/templates")
        assert templates_response.status_code == 200
        assert templates_response.json()[0]["template_agent_id"] == "rags.sample.echo"
        assert (
            templates_response.json()[0]["default_tuning"]["role"] == "Echo tool agent"
        )
        assert templates_response.json()[0]["max_chat_input_chars"] == 37

        configured_limit_response = client.post(
            "/pod/v1/agents/execute",
            json={"agent_id": "unknown", "input": "x" * 38},
        )
        assert configured_limit_response.status_code == 422
        assert configured_limit_response.json()["detail"]["limit_chars"] == 37

        openapi_response = client.get("/pod/v1/openapi.json")
        assert openapi_response.status_code == 200
        openapi_spec = openapi_response.json()
        execute_schema = openapi_spec["paths"]["/pod/v1/agents/execute"]["post"][
            "responses"
        ]["200"]["content"]["application/json"]["schema"]
        messages_schema = openapi_spec["paths"][
            "/pod/v1/agents/sessions/{session_id}/messages"
        ]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
        list_models_schema = openapi_spec["paths"]["/v1/models"]["get"]["responses"][
            "200"
        ]["content"]["application/json"]["schema"]
        components = openapi_spec["components"]["schemas"]

        assert "anyOf" in execute_schema
        assert messages_schema["items"]["$ref"] == "#/components/schemas/ChatMessage"
        assert list_models_schema["$ref"] == "#/components/schemas/OpenAIModelList"
        for schema_name in (
            "RuntimeExecuteRequest",
            "AssistantDeltaRuntimeEvent",
            "AwaitingHumanRuntimeEvent",
            "FinalRuntimeEvent",
            "NodeErrorRuntimeEvent",
            "ToolCallRuntimeEvent",
            "ToolResultRuntimeEvent",
            "TurnPersistedEvent",
            "ChatMessage",
            "OpenAIModelList",
        ):
            assert schema_name in components

        execute_response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "hello",
                "session_id": "session-execute",
                "runtime_context": {"user_id": "alice"},
            },
        )
        assert execute_response.status_code == 200
        assert execute_response.json()["kind"] == "final"
        assert execute_response.json()["content"] == "Echo complete."

        stream_response = client.post(
            "/pod/v1/agents/execute/stream",
            json={
                "agent_id": "rags.sample.echo",
                "input": "hello",
                "session_id": "session-stream",
                "runtime_context": {"user_id": "alice"},
            },
        )
        assert stream_response.status_code == 200

    payloads = [
        json.loads(line.removeprefix("data: "))
        for line in stream_response.text.splitlines()
        if line.startswith("data: ")
    ]
    assert payloads
    assert not any("error" in payload for payload in payloads)
    assert any(payload.get("kind") == "tool_result" for payload in payloads)
    assert payloads[-1]["kind"] == "final"
    assert payloads[-1]["content"] == "Echo complete."


@pytest.mark.parametrize(
    "text_factory",
    [
        pytest.param(lambda size: "a" * size, id="ascii"),
        pytest.param(lambda size: "界" * size, id="cjk"),
        pytest.param(lambda size: "🙂" * size, id="emoji"),
    ],
)
def test_native_execution_routes_enforce_chat_input_limit_before_runtime_work(
    monkeypatch, tmp_path, text_factory
) -> None:
    """All native entry points share the 4,999/5,000/5,001 boundary."""

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    limit = 5_000
    app = create_agent_app(registry={}, config=_build_test_config(tmp_path))
    routes = (
        "/pod/v1/agents/execute",
        "/pod/v1/agents/execute/stream",
        "/pod/v1/agents/evaluate",
    )

    with TestClient(app) as client:
        for route in routes:
            for size in (limit - 1, limit):
                response = client.post(
                    route,
                    json={"agent_id": "unknown", "input": text_factory(size)},
                )
                assert response.status_code == 404

        exchange_lookup = AsyncMock()
        target_resolution = AsyncMock()
        history_write = AsyncMock()
        stream_construction = MagicMock()
        event_iteration = MagicMock()
        monkeypatch.setattr(agent_app_module, "_resolve_exchange_id", exchange_lookup)
        monkeypatch.setattr(
            agent_app_module, "_authorize_and_resolve", target_resolution
        )
        monkeypatch.setattr(agent_app_module, "_write_turn_history", history_write)
        monkeypatch.setattr(agent_app_module, "_stream", stream_construction)
        monkeypatch.setattr(
            agent_app_module, "_iterate_runtime_event_payloads", event_iteration
        )

        rejected_text = text_factory(limit + 1)
        for route in routes:
            response = client.post(
                route,
                json={"agent_id": "unknown", "input": rejected_text},
            )
            assert response.status_code == 422
            assert response.json() == {
                "detail": {
                    "code": "chat_input_too_long",
                    "message": "Your message exceeds the 5,000-character limit.",
                    "limit_chars": limit,
                    "actual_chars": limit + 1,
                }
            }
            assert rejected_text not in response.text

        for route in routes:
            response = client.post(
                route,
                json={
                    "agent_id": "unknown",
                    "resume_payload": {
                        "choice_id": text_factory(2_000),
                        "answer": text_factory(2_000),
                        "text": text_factory(1_001),
                        "ignored": text_factory(limit + 1),
                    },
                },
            )
            assert response.status_code == 422
            assert response.json()["detail"]["actual_chars"] == limit + 1

    exchange_lookup.assert_not_awaited()
    target_resolution.assert_not_awaited()
    history_write.assert_not_awaited()
    stream_construction.assert_not_called()
    event_iteration.assert_not_called()


def test_delete_checkpoint_thread_returns_deleted_count(monkeypatch, tmp_path) -> None:
    """
    `DELETE /agents/checkpoints/{session_id}` must report how many checkpoint
    rows it actually purged, mirroring the sibling `DELETE /agents/sessions/{id}`
    (history) endpoint's `{"deleted": n}` body.

    Why this exists:
    - before this fix the endpoint returned a bare 204 with no body, so
      `ConversationErasureService` (control-plane, CTRLP-12) could not report a
      real `deleted_count` for the `runtime_checkpoint` store in its erase
      receipt — every erasure looked identical whether it purged one
      checkpoint or a hundred.

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    """

    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-echo-1",
                        "name": "demo_echo",
                        "args": {"text": "hello"},
                    }
                ],
            ),
            AIMessage(content="Echo complete."),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        execute_response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "hello",
                "session_id": "session-checkpoint-delete",
                "runtime_context": {"user_id": "alice"},
            },
        )
        assert execute_response.status_code == 200

        threads_before = client.get(
            "/pod/v1/agents/checkpoints/session-checkpoint-delete"
        )
        assert threads_before.status_code == 200
        assert len(threads_before.json()["checkpoints"]) > 0

        delete_response = client.delete(
            "/pod/v1/agents/checkpoints/session-checkpoint-delete"
        )
        assert delete_response.status_code == 200
        deleted = delete_response.json()["deleted"]
        assert deleted > 0

        threads_after = client.get(
            "/pod/v1/agents/checkpoints/session-checkpoint-delete"
        )
        assert threads_after.json()["checkpoints"] == []

        # Idempotent: a retry against an already-purged thread deletes nothing.
        retry_response = client.delete(
            "/pod/v1/agents/checkpoints/session-checkpoint-delete"
        )
        assert retry_response.status_code == 200
        assert retry_response.json() == {"deleted": 0}


def test_a_session_id_naming_a_graph_thread_is_refused_everywhere(
    monkeypatch, tmp_path
) -> None:
    """
    Graph threads are named "{session_id}:{agent}". A caller choosing the
    session id "S:N" must not reach session S's graph thread for agent N,
    whether by running a turn, reading or purging checkpoints, or through
    the OpenAI-compatible surface.
    """

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="Hello.")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    stolen = "session-a:inst-1"

    with TestClient(app) as client:
        execute = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": definition.agent_id,
                "input": "hello",
                "session_id": stolen,
                "runtime_context": {"user_id": "bob"},
            },
        )
        assert execute.status_code == 422, execute.text
        checkpoints = client.get(f"/pod/v1/agents/checkpoints/{stolen}")
        assert checkpoints.status_code == 422
        deletion = client.delete(f"/pod/v1/agents/checkpoints/{stolen}")
        assert deletion.status_code == 422
        openai = client.post(
            "/v1/chat/completions",
            json={
                "model": definition.agent_id,
                "messages": [{"role": "user", "content": "hi"}],
            },
            headers={"X-Fred-Session-Id": stolen},
        )
        assert openai.status_code == 422, openai.text


def test_a_turn_listing_more_prompt_commands_than_the_limit_is_refused(
    monkeypatch, tmp_path
) -> None:
    """The execute endpoint answers 422 and the model is never called."""

    from fred_sdk.contracts.context import MAX_TURN_PROMPTS

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="Hello.")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    def command(count: int) -> dict[str, object]:
        return {
            "command": "cmd0",
            "draft_text": " ".join(f"/cmd{index}" for index in range(count)),
            "draft_command_offset": 0,
            "prompts": [
                {
                    "command": f"cmd{index}",
                    "prompt_id": f"p-{index}",
                    "draft_offset": index * 6,
                    "text_offset": index * 3,
                    "text_length": 1,
                }
                for index in range(count)
            ],
        }

    def execute(client: TestClient, count: int):
        return client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": definition.agent_id,
                "input": "\n\n".join("x" for _ in range(count)),
                "session_id": f"session-prompts-{count}",
                "runtime_context": {"user_id": "bob", "command": command(count)},
            },
        )

    with TestClient(app) as client:
        refused = execute(client, MAX_TURN_PROMPTS + 1)
        assert refused.status_code == 422, refused.text
        assert "prompts" in refused.text
        accepted = execute(client, MAX_TURN_PROMPTS)
        assert accepted.status_code == 200, accepted.text


def test_delete_session_filesystem_purges_both_runtime_namespaces(
    monkeypatch, tmp_path
) -> None:
    """The internal session erase endpoint removes both runtime-owned prefixes."""
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    app = create_agent_app(registry={}, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        filesystem = get_runtime_context().config.filesystem
        assert filesystem is not None
        service = ConversationFilesystemService(filesystem, "session-filesystem")
        asyncio.run(service.scratchpad().write_text("notes.md", "scratchpad"))
        asyncio.run(
            service.namespace(
                ".deep", max_bytes=1024 * 1024 * 1024, max_files=10000
            ).write_text("result.md", "deep")
        )

        response = client.delete(
            "/pod/v1/agents/sessions/session-filesystem/filesystem"
        )

        assert response.status_code == 200
        assert response.json() == {"purged": True}
        assert asyncio.run(service.scratchpad().exists("notes.md")) is False
        assert (
            asyncio.run(
                service.namespace(
                    ".deep", max_bytes=1024 * 1024 * 1024, max_files=10000
                ).exists("result.md")
            )
            is False
        )

        retry_response = client.delete(
            "/pod/v1/agents/sessions/session-filesystem/filesystem"
        )
        assert retry_response.status_code == 200
        assert retry_response.json() == {"purged": True}


def test_delete_session_filesystem_rejects_a_different_session_owner(
    monkeypatch, tmp_path
) -> None:
    """A caller cannot erase runtime files for a conversation they do not own."""
    caller = KeycloakUser(uid="alice", username="alice", roles=[], email=None)
    monkeypatch.setattr(
        agent_app_module,
        "_make_user_dependency",
        lambda _fn, _enabled: lambda: caller,
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
    )
    app = create_agent_app(registry={}, config=_build_test_config(tmp_path))
    history_store = AsyncMock()
    history_store.session_belongs_to_user = AsyncMock(return_value=False)

    with TestClient(app) as client:
        current = get_runtime_context().config
        monkeypatch.setattr(
            agent_app_module,
            "get_runtime_context",
            lambda: FredRuntimeContext(
                RuntimeConfig(
                    knowledge_flow_url=current.knowledge_flow_url,
                    filesystem=current.filesystem,
                    history_store=history_store,
                )
            ),
        )
        response = client.delete("/pod/v1/agents/sessions/session-bob/filesystem")

    assert response.status_code == 403
    assert response.json() == {"detail": "Access denied."}
    history_store.session_belongs_to_user.assert_awaited_once_with(
        "session-bob", "alice"
    )


def test_delete_session_filesystem_reports_storage_failures(
    monkeypatch, tmp_path
) -> None:
    """Storage faults stay visible to the lifecycle caller instead of falling back."""

    class _FailingFilesystem:
        async def list(self, prefix: str = "") -> list[object]:
            del prefix
            return []

        async def delete(self, path: str) -> None:
            del path
            raise OSError("object storage unavailable")

    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
    )
    app = create_agent_app(registry={}, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        monkeypatch.setattr(
            agent_app_module,
            "get_runtime_context",
            lambda: FredRuntimeContext(
                RuntimeConfig(
                    knowledge_flow_url="http://localhost:8111/knowledge-flow/v1",
                    filesystem=cast(Any, _FailingFilesystem()),
                )
            ),
        )
        response = client.delete(
            "/pod/v1/agents/sessions/session-filesystem/filesystem"
        )

    assert response.status_code == 503
    assert response.json() == {
        "detail": "Conversation filesystem storage is unavailable."
    }


class _ContextPromptAgent(ReActAgent):
    """Tiny agent that surfaces the bound context_prompt_text through a tool."""

    agent_id: str = "rags.sample.context_prompt"
    role: str = "Context prompt probe"
    description: str = "Reports the conversation context prompt it received."
    system_prompt_template: str = "Use the demo_context_prompt tool, then answer."
    tools = (_demo_context_prompt,)


class _TeamRoutingAgent(ReActAgent):
    """Tiny agent that surfaces the bound team routing policy through a tool."""

    agent_id: str = "rags.sample.team_routing"
    role: str = "Team routing probe"
    description: str = "Reports the team routing policy snapshot it received."
    system_prompt_template: str = "Use the demo_team_routing tool, then answer."
    tools = (_demo_team_routing,)


def test_execute_forwards_chat_context_to_agent_binding(monkeypatch, tmp_path) -> None:
    """
    Regression: `runtime_context.context_prompt_text` must reach the agent binding.

    Why this exists:
    - the control-plane resolves a session's attached marketplace/library prompts
      into `context_prompt_text` and the frontend forwards it, but the runtime
      rebuilt `RuntimeContext` from the request and silently dropped this field —
      so a selected prompt never reached any agent. The admin self-test harness
      caught it live (the agent echoed `context_prompt: (none)`).

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    """

    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-ctx-1",
                        "name": "demo_context_prompt",
                        "args": {},
                    }
                ],
            ),
            AIMessage(content="Done."),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _ContextPromptAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        stream_response = client.post(
            "/pod/v1/agents/execute/stream",
            json={
                "agent_id": "rags.sample.context_prompt",
                "input": "hello",
                "session_id": "session-ctx",
                "runtime_context": {
                    "user_id": "alice",
                    "context_prompt_text": "CTXMARKER-9f3a",
                    "attachments": [
                        {
                            "attachment_id": "image-attachment",
                            "name": "photo.png",
                            "mime": "image/png",
                        }
                    ],
                },
            },
        )
        assert stream_response.status_code == 200

    payloads = [
        json.loads(line.removeprefix("data: "))
        for line in stream_response.text.splitlines()
        if line.startswith("data: ")
    ]
    tool_results = [p for p in payloads if p.get("kind") == "tool_result"]
    assert tool_results, "expected a tool_result event"
    # The tool echoed the bound context_prompt_text — proving the field survived
    # the request → RuntimeContext binding (not dropped → not "ctxprompt:none").
    assert any(
        p.get("content") == "ctxprompt:CTXMARKER-9f3a|attachments:image-attachment"
        for p in tool_results
    )


def test_execute_forwards_ask_user_to_agent_tool_catalog(monkeypatch, tmp_path) -> None:
    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-question-1",
                        "name": "ask_user",
                        "args": {
                            "question": "Choose one",
                            "choices": [
                                {"id": "a", "label": "A"},
                                {"id": "b", "label": "B"},
                            ],
                        },
                    }
                ],
            ),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    definition = _EchoAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition}, config=_build_test_config(tmp_path)
    )

    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute/stream",
            json={
                "agent_id": definition.agent_id,
                "input": "Ask me",
                "session_id": "session-question",
                "runtime_context": {"user_id": "alice", "ask_user": True},
            },
        )
        assert response.status_code == 200

    payloads = [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    assert any(
        event.get("kind") == "awaiting_human"
        and event.get("request", {}).get("stage") == "agent_question"
        for event in payloads
    )


def test_execute_forwards_team_routing_policy_to_agent_binding(
    monkeypatch, tmp_path
) -> None:
    """
    Regression: `runtime_context.chat_default_profile_id` must reach the agent
    binding on DIRECT (raw `agent_id`) execution, the per-conversation
    `chat_profile_id` (managed instances only) must not, and the
    platform-operator chat binding must NOT — the trusted platform binding
    is scoped to managed agent-instance execution only; direct execution has
    no per-turn control-plane lookup at all and stays pod-local routing.

    Why this exists:
    - control-plane resolves a team's routing policy at prepare-execution and
      the frontend forwards it via `runtime_context`, but the runtime once
      rebuilt `RuntimeContext` from the request and silently dropped both
      fields — so `fred_runtime.model_routing.provider`'s team-override
      resolution always saw nothing bound.
    - a forged `platform_model_bindings` key on the request body below is not
      even a valid `RuntimeContext` field anymore (that field was removed
      entirely once the platform binding became a trusted, runtime-resolved
      value) — pydantic silently ignores it — proving a direct-execution
      caller has no way to influence chat model selection via a platform
      binding at all.

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    """

    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-routing-1",
                        "name": "demo_team_routing",
                        "args": {},
                    }
                ],
            ),
            AIMessage(content="Done."),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _TeamRoutingAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        stream_response = client.post(
            "/pod/v1/agents/execute/stream",
            json={
                "agent_id": "rags.sample.team_routing",
                "input": "hello",
                "session_id": "session-routing",
                "runtime_context": {
                    "user_id": "alice",
                    "chat_default_profile_id": "chat.anthropic.claude-sonnet",
                    "chat_profile_id": "chat.anthropic.claude-haiku",
                    # Removed field and trusted-only fields: all ignored.
                    "agent_profile_overrides": {
                        "rags.sample.team_routing": "chat.forged.override"
                    },
                    "team_disabled_model_ids": ["model__forged"],
                    "recommended_chat_profile_id": "chat.forged.recommendation",
                    # Forged: no longer a valid RuntimeContext field at all —
                    # a direct-execution caller trying the old attack (or a
                    # stale client) must have this silently ignored, not
                    # reach the binding.
                    "platform_model_bindings": {
                        "chat": {"provider": "attacker", "name": "forged-model"}
                    },
                },
            },
        )
        assert stream_response.status_code == 200

    payloads = [
        json.loads(line.removeprefix("data: "))
        for line in stream_response.text.splitlines()
        if line.startswith("data: ")
    ]
    tool_results = [p for p in payloads if p.get("kind") == "tool_result"]
    assert tool_results, "expected a tool_result event"
    # The tool echoed the bound routing policy — proving both fields survived
    # the request → RuntimeContext binding (not dropped → not
    # "profile:none"), and that the forged platform binding never reached
    # the agent at all (direct execution: no trusted per-turn lookup exists).
    echoed = " ".join(p.get("content", "") for p in tool_results)
    assert "profile:chat.anthropic.claude-sonnet" in echoed
    # The per-conversation choice applies to managed instances only.
    assert "choice:none" in echoed
    assert "disabled:none" in echoed
    assert "recommended:none" in echoed
    assert "forged" not in echoed
    assert "bindings:none" in echoed


def _run_managed_reasoning_turn(
    monkeypatch,
    tmp_path,
    *,
    legacy_agent_reasoning_enabled: bool | None = None,
    definition_cls: type[_ReasoningAgent] = _ReasoningAgent,
) -> str:
    """Execute one managed-instance turn on `_ReasoningAgent` and return what the
    probe tool echoed about the reasoning activation it was bound with.

    Managed, not raw `agent_id`: only a managed turn carries the trusted
    platform ceiling. `legacy_agent_reasoning_enabled` puts the retired
    per-agent switch in the stored tuning, which must now be ignored.
    """

    tuning: dict[str, object] = {
        "role": "Reasoning activation probe",
        "description": "Reports the activation it received.",
        "tags": [],
        "fields": [],
    }
    if legacy_agent_reasoning_enabled is not None:
        tuning["reasoning_enabled"] = legacy_agent_reasoning_enabled

    class _FakeResponse:
        def __init__(self, payload: dict[str, object], status_code: int = 200) -> None:
            self._payload = payload
            self.status_code = status_code
            self.text = json.dumps(payload)
            self.reason_phrase = "OK"

        def json(self) -> dict[str, object]:
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb) -> None:
            return None

        async def aclose(self) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None):
            return _FakeResponse(
                {
                    "agent_instance_id": "instance-reasoning",
                    "template_agent_id": "rags.sample.reasoning",
                    "owner_scope": "team",
                    "owner_team_id": "fredlab",
                    "enabled": True,
                    "tuning": tuning,
                    # The trusted, control-plane-resolved reasoning snapshot —
                    # deliberately different from whatever the request below
                    # claims, so a test that still reads the request's copy
                    # instead of this one fails loudly.
                    "reasoning_enabled_model_ids": [
                        "model__openai__mistral-small-latest"
                    ],
                }
            )

    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-reasoning-1",
                        "name": "demo_reasoning",
                        "args": {},
                    }
                ],
            ),
            AIMessage(content="Done."),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    monkeypatch.setattr(agent_app_module.httpx, "AsyncClient", _FakeAsyncClient)

    definition = definition_cls()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(
        registry=registry,
        config=_build_test_config(
            tmp_path,
            control_plane_url="http://control-plane:8222/control-plane/v1",
        ),
    )

    with TestClient(app) as client:
        stream_response = client.post(
            "/pod/v1/agents/execute/stream",
            headers={"Authorization": "Bearer test-token"},
            json={
                "agent_instance_id": "instance-reasoning",
                "input": "hello",
                "session_id": "session-reasoning",
                "runtime_context": {
                    "user_id": "alice",
                    "team_id": "fredlab",
                    # Deliberately a DIFFERENT model id than the one the fake
                    # control-plane response carries above — the pod must use
                    # control-plane's answer, never this client-supplied copy.
                    "reasoning_enabled_model_ids": [
                        "model__spoofed__should-be-ignored"
                    ],
                    # Level 4: the user's per-question choice travels on the same
                    # context, and is dropped by the same field-by-field rebuild
                    # if nobody names it.
                    "reasoning": True,
                },
            },
        )
        assert stream_response.status_code == 200

    payloads = [
        json.loads(line.removeprefix("data: "))
        for line in stream_response.text.splitlines()
        if line.startswith("data: ")
    ]
    tool_results = [p for p in payloads if p.get("kind") == "tool_result"]
    assert tool_results, "expected a tool_result event"
    return " ".join(p.get("content", "") for p in tool_results)


def test_execute_forwards_reasoning_activation_to_agent_binding(
    monkeypatch, tmp_path
) -> None:
    """
    Regression: `runtime_context.reasoning_enabled_model_ids` must reach the
    agent binding, sourced from control-plane's own runtime-binding response —
    never from the client-supplied request context.

    Why this exists:
    - dropping the field entirely is not a degraded experience, it is a dead
      feature: model routing strips reasoning settings for any model NOT in
      this list, so an empty list here means no model ever reasons however
      the admin toggles it. `_iterate_runtime_event_payloads` rebuilds
      `RuntimeContext` field-by-field, so a field that's not named is
      silently dropped — this one dropped in an earlier cut of this feature.
    - the request below deliberately sends a DIFFERENT, bogus model id than
      the fake control-plane response — this only passes if the pod uses
      control-plane's answer and ignores the client's.

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    """

    echoed = _run_managed_reasoning_turn(monkeypatch, tmp_path)
    # The tool echoed the bound activation — proving the field survived the
    # control-plane → RuntimeContext binding (not dropped → not "reasoning:none")
    # and that it came from control-plane, not the client's bogus request value.
    assert "reasoning:model__openai__mistral-small-latest" in echoed
    assert "turn:true" in echoed


def test_legacy_agent_reasoning_switch_no_longer_narrows_the_ceiling(
    monkeypatch, tmp_path
) -> None:
    """The platform activation alone is the ceiling: a stored tuning row still
    carrying the retired `reasoning_enabled: false` loads and narrows nothing."""

    echoed = _run_managed_reasoning_turn(
        monkeypatch, tmp_path, legacy_agent_reasoning_enabled=False
    )
    assert "reasoning:model__openai__mistral-small-latest" in echoed
    assert "turn:true" in echoed


class _LegacyReasoningAgent(_ReasoningAgent):
    """A third-party definition still setting the deprecated reasoning fields."""

    reasoning_enabled: bool = True
    reasoning_default_on: bool = True


def test_deprecated_definition_reasoning_fields_load_warn_and_change_nothing(
    monkeypatch, tmp_path
) -> None:
    from fred_sdk.contracts import models as sdk_models

    # The app's logging setup replaces root handlers, so record the call itself.
    warned: list[str] = []
    monkeypatch.setattr(
        sdk_models.logger,
        "warning",
        lambda msg, *args: warned.append(msg % args),
    )
    baseline = _run_managed_reasoning_turn(monkeypatch, tmp_path / "baseline")
    legacy = _run_managed_reasoning_turn(
        monkeypatch, tmp_path / "legacy", definition_cls=_LegacyReasoningAgent
    )
    assert legacy == baseline
    assert agent_app_module._definition_to_agent_tuning(
        _LegacyReasoningAgent()
    ) == agent_app_module._definition_to_agent_tuning(_ReasoningAgent())
    assert len(warned) == 1
    assert "_LegacyReasoningAgent" in warned[0]


def test_managed_execution_uses_trusted_platform_chat_binding_not_forged_request(
    monkeypatch, tmp_path
) -> None:
    """
    Regression / security: a managed turn's platform `chat`
    model binding must come from control-plane's own per-turn
    `ManagedAgentRuntimeBinding` response, never from the client-supplied
    request body — closing the exact gap `platform_model_bindings` used to
    open when it lived on the client-forwarded `RuntimeContext`: any caller
    could set it directly and `RoutedChatModelFactory.select()` would honor
    it unconditionally, including the `usable_model_ids` ReBAC bypass that
    only a genuine platform binding should get.

    Why this exists:
    - the fix moved resolution into the runtime's existing per-turn,
      server-to-server `ManagedAgentRuntimeBinding` lookup — the same trust
      boundary `reasoning_enabled_model_ids` already crosses (see
      `_run_managed_reasoning_turn` above) — so a request body can no longer
      influence it at all, forged field or not.
    - the fake control-plane response below deliberately returns a
      DIFFERENT model than the forged request claims, so a test that still
      somehow read the request's copy fails loudly.

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    """

    class _FakeResponse:
        def __init__(self, payload: dict[str, object], status_code: int = 200) -> None:
            self._payload = payload
            self.status_code = status_code
            self.text = json.dumps(payload)
            self.reason_phrase = "OK"

        def json(self) -> dict[str, object]:
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb) -> None:
            return None

        async def aclose(self) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None):
            return _FakeResponse(
                {
                    "agent_instance_id": "instance-platform-binding",
                    "template_agent_id": "rags.sample.team_routing",
                    "owner_scope": "team",
                    "owner_team_id": "fredlab",
                    "enabled": True,
                    "tuning": {
                        "role": "Team routing probe",
                        "description": "Reports the team routing policy snapshot it received.",
                        "tags": [],
                        "fields": [],
                        "recommended_chat_profile_id": "chat.trusted.recommendation",
                    },
                    "team_disabled_model_ids": ["model__openai__gpt-4o"],
                    # The TRUSTED, control-plane-resolved platform chat
                    # binding — deliberately different from whatever the
                    # forged request below claims.
                    "platform_chat_model_binding": {
                        "provider": "openai",
                        "name": "gpt-4o-mini",
                        "settings": {"temperature": 0.2},
                    },
                }
            )

    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-platform-binding-1",
                        "name": "demo_team_routing",
                        "args": {},
                    }
                ],
            ),
            AIMessage(content="Done."),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    monkeypatch.setattr(agent_app_module.httpx, "AsyncClient", _FakeAsyncClient)

    definition = _TeamRoutingAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(
        registry=registry,
        config=_build_test_config(
            tmp_path,
            control_plane_url="http://control-plane:8222/control-plane/v1",
        ),
    )

    with TestClient(app) as client:
        stream_response = client.post(
            "/pod/v1/agents/execute/stream",
            headers={"Authorization": "Bearer test-token"},
            json={
                "agent_instance_id": "instance-platform-binding",
                "input": "hello",
                "session_id": "session-platform-binding",
                "runtime_context": {
                    "user_id": "alice",
                    "team_id": "fredlab",
                    # Forged: no longer a valid RuntimeContext field at all —
                    # silently ignored by pydantic, and even if it somehow
                    # reached the binding it names a DIFFERENT model than
                    # control-plane's fake response above.
                    "platform_model_bindings": {
                        "chat": {"provider": "attacker", "name": "forged-model"}
                    },
                    "team_disabled_model_ids": ["model__attacker__forged"],
                    "recommended_chat_profile_id": "chat.attacker.forged",
                    # The user's choice is client-forwarded on a managed turn.
                    "chat_profile_id": "chat.user.choice",
                },
            },
        )
        assert stream_response.status_code == 200

    payloads = [
        json.loads(line.removeprefix("data: "))
        for line in stream_response.text.splitlines()
        if line.startswith("data: ")
    ]
    tool_results = [p for p in payloads if p.get("kind") == "tool_result"]
    assert tool_results, "expected a tool_result event"
    echoed = " ".join(p.get("content", "") for p in tool_results)
    # The trusted control-plane values reached the agent...
    assert "bindings:chat=openai/gpt-4o-mini" in echoed
    assert "disabled:model__openai__gpt-4o" in echoed
    assert "recommended:chat.trusted.recommendation" in echoed
    assert "choice:chat.user.choice" in echoed
    # ...and the forged request-body value never did.
    assert "attacker" not in echoed
    assert "forged-model" not in echoed


def test_managed_hitl_resume_uses_current_trusted_platform_chat_binding(
    monkeypatch, tmp_path
) -> None:
    """
    Regression / security: HITL resume must resolve the SAME
    fresh, trusted per-turn platform chat binding as a normal managed turn —
    there is no session-open snapshot to go stale, because `_authorize_and_resolve`
    (and therefore the control-plane runtime-binding call) runs identically
    for `execution_action="resume"` as for a normal execute/stream call. This
    test calls the resolution helper directly against a fake control-plane
    response with `execution_action="resume"` set, rather than re-driving a
    full HITL interrupt/resume cycle (covered elsewhere), to isolate exactly
    the claim slice 1 makes: resume is not a special or weaker path for this
    binding.

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    """

    class _FakeResponse:
        def __init__(self, payload: dict[str, object], status_code: int = 200) -> None:
            self._payload = payload
            self.status_code = status_code
            self.text = json.dumps(payload)
            self.reason_phrase = "OK"

        def json(self) -> dict[str, object]:
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb) -> None:
            return None

        async def aclose(self) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None):
            return _FakeResponse(
                {
                    "agent_instance_id": "instance-platform-binding-resume",
                    "template_agent_id": "rags.sample.team_routing",
                    "owner_scope": "team",
                    "owner_team_id": "fredlab",
                    "enabled": True,
                    "tuning": {
                        "role": "Team routing probe",
                        "description": "Reports the team routing policy snapshot it received.",
                        "tags": [],
                        "fields": [],
                    },
                    "platform_chat_model_binding": {
                        "provider": "openai",
                        "name": "resume-model",
                        "settings": {},
                    },
                }
            )

    monkeypatch.setattr(agent_app_module.httpx, "AsyncClient", _FakeAsyncClient)

    definition = _TeamRoutingAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}

    async def _resolve() -> agent_app_module._ResolvedExecutionTarget:
        request = agent_app_module._AgentExecuteRequest(
            agent_instance_id="instance-platform-binding-resume",
            context={"execution_action": "resume"},
            resume_payload={"approved": True, "exchange_id": "ex-resume-1"},
        )
        async with agent_app_module.httpx.AsyncClient() as http_client:
            return await agent_app_module._resolve_agent_instance(
                request=request,
                registry=registry,
                access_token="test-token",
                control_plane_url="http://control-plane:8222/control-plane/v1",
                http_client=http_client,
                team_id="fredlab",
            )

    target = asyncio.run(_resolve())
    assert target.platform_chat_model_binding is not None
    assert target.platform_chat_model_binding.provider == "openai"
    assert target.platform_chat_model_binding.name == "resume-model"


def test_managed_execution_never_calls_llm_when_runtime_binding_resolution_fails(
    monkeypatch, tmp_path
) -> None:
    """
    Fail-closed correction (Slice 1 review): when control-plane's per-turn
    `ManagedAgentRuntimeBinding` lookup fails (e.g. the platform-binding store
    read raised, so control-plane's generic exception handler returns 500),
    the pod must map that to an `HTTPException` INSIDE `_resolve_agent_instance`
    (`_authorize_and_resolve`'s last step) — awaited and raised before the
    `/agents/execute/stream` route ever builds the `StreamingResponse`/`_stream`
    generator that would call the chat model factory. A 500 must never be
    silently treated as "no platform binding" and routed through to an LLM
    call under pod/team defaults.

    Why this exists:
    - proves the mapping is not just a status-code translation
      (`test_resolve_agent_instance_preserves_http_error_mapping` already
      covers that in isolation) but that it actually gates the whole
      execution pipeline: the chat model factory is never even constructed.

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    """

    class _FakeResponse:
        def __init__(self, status_code: int) -> None:
            self.status_code = status_code
            self.text = "simulated control-plane failure"
            self.reason_phrase = "Internal Server Error"

        def json(self) -> dict[str, object]:
            raise AssertionError("a failing response's body must never be parsed")

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb) -> None:
            return None

        async def aclose(self) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None):
            # Stands in for control-plane's own generic exception handler
            # turning `resolve_platform_chat_model_binding`'s propagated
            # store/validation failure into a 500.
            return _FakeResponse(status_code=500)

    factory_build_calls: list[object] = []

    class _CountingChatModelFactory(StaticChatModelFactory):
        def build(self, definition: object, binding: object):
            factory_build_calls.append(definition)
            return super().build(definition, binding)

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="should never run")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: _CountingChatModelFactory(model),
    )
    monkeypatch.setattr(agent_app_module.httpx, "AsyncClient", _FakeAsyncClient)

    definition = _TeamRoutingAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(
        registry=registry,
        config=_build_test_config(
            tmp_path,
            control_plane_url="http://control-plane:8222/control-plane/v1",
        ),
    )

    with TestClient(app) as client:
        stream_response = client.post(
            "/pod/v1/agents/execute/stream",
            headers={"Authorization": "Bearer test-token"},
            json={
                "agent_instance_id": "instance-binding-failure",
                "input": "hello",
                "session_id": "session-binding-failure",
                "runtime_context": {"user_id": "alice", "team_id": "fredlab"},
            },
        )

    # Mapped from the upstream 500 (>=400, not 404/403) — see
    # `_resolve_agent_instance`'s status mapping.
    assert stream_response.status_code == 502
    assert factory_build_calls == []


def test_direct_agent_id_execution_never_receives_or_forges_platform_binding(
    monkeypatch, tmp_path
) -> None:
    """
    Isolation (Slice 1 review acceptance gate): direct (non-managed)
    `agent_id` execution takes `_ResolvedExecutionTarget.platform_chat_model_binding`'s
    default of `None` in `_resolve_agent_instance` — it never calls
    control-plane at all — so it must report "no platform binding" even when
    the request body forges the legacy `platform_model_bindings` key
    (silently dropped by `RuntimeContext`'s ordinary Pydantic parsing, same
    as the managed-execution forgery regression above).

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    """

    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-direct-binding-1",
                        "name": "demo_team_routing",
                        "args": {},
                    }
                ],
            ),
            AIMessage(content="Done."),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _TeamRoutingAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        stream_response = client.post(
            "/pod/v1/agents/execute/stream",
            headers={"Authorization": "Bearer test-token"},
            json={
                "agent_id": definition.agent_id,
                "input": "hello",
                "session_id": "session-direct-binding",
                "runtime_context": {
                    "user_id": "alice",
                    "team_id": "fredlab",
                    "platform_model_bindings": {
                        "chat": {"provider": "attacker", "name": "forged-model"}
                    },
                },
            },
        )
        assert stream_response.status_code == 200

    payloads = [
        json.loads(line.removeprefix("data: "))
        for line in stream_response.text.splitlines()
        if line.startswith("data: ")
    ]
    tool_results = [p for p in payloads if p.get("kind") == "tool_result"]
    assert tool_results, "expected a tool_result event"
    echoed = " ".join(p.get("content", "") for p in tool_results)
    assert "bindings:none" in echoed
    assert "attacker" not in echoed
    assert "forged-model" not in echoed


@pytest.mark.parametrize(
    ("stream", "prefiltered", "failure", "segment_header"),
    [
        (stream, prefiltered, failure, "valid")
        for stream in (False, True)
        for prefiltered, failure in (
            (False, None),
            (True, None),
            (False, "upstream"),
            (True, "upstream"),
            (False, "prompt_blocked"),
            (False, "output_filtered"),
            (False, "model_refusal"),
        )
    ]
    + [(True, False, None, "missing"), (True, False, None, "invalid")],
)
def test_create_agent_app_executes_managed_agent_instances_via_control_plane(
    monkeypatch, tmp_path, stream, prefiltered, failure, segment_header
) -> None:
    """
    Ensure agent-instance execution resolves template+tuning from control-plane.

    Why this exists:
    - pods now accept `agent_instance_id` in addition to raw `agent_id`
    - the resolved team scope must drive runtime tool behavior rather than any
      caller-provided ad hoc team context

    How to use it:
    - run in the default offline `fred-runtime` test suite

    Example:
    - `pytest tests/test_agent_app.py -q`
    """
    from fred_core.history.history_schema import ContentNotice
    from fred_runtime.runtime_support.content_policy import ContentPolicyError

    fails = failure is not None
    expected_technical_failure = {
        "upstream": "http_5xx",
        "prompt_blocked": "http_400",
        "output_filtered": "internal_or_unknown",
        "model_refusal": "internal_or_unknown",
    }.get(failure)
    is_policy_failure = failure in (
        "prompt_blocked",
        "output_filtered",
        "model_refusal",
    )

    class _FakeResponse:
        def __init__(self, payload: dict[str, object], status_code: int = 200) -> None:
            self._payload = payload
            self.status_code = status_code
            self.text = json.dumps(payload)
            self.reason_phrase = "OK"

        def json(self) -> dict[str, object]:
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb) -> None:
            return None

        async def aclose(self) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None):
            assert (
                url
                == "http://control-plane:8222/control-plane/v1/teams/fredlab/agent-instances/instance-1/runtime"
            )
            assert headers is not None
            assert headers["Authorization"] == "Bearer test-token"
            assert headers["X-Request-Id"]  # correlation id, TURN-01
            assert headers[SESSION_BINDING_HEADER] == "managed-session"
            assert headers[TRACE_BINDING_SESSION_HEADER] == "managed-session"
            return _FakeResponse(
                {
                    "agent_instance_id": "instance-1",
                    "template_agent_id": "sentinel.react.v2",
                    "owner_scope": "team",
                    "owner_team_id": "fredlab",
                    "enabled": True,
                    "trace_eligible": not prefiltered,
                    "tuning": {
                        "role": "Sentinel",
                        "description": "Reports the current team scope.",
                        "tags": ["ops"],
                        "fields": [],
                    },
                }
            )

    class _UpstreamError(Exception):
        status_code = 400 if failure == "prompt_blocked" else 502

    class _Model(ToolFriendlyFakeChatModel):
        async def _agenerate(self, *args, **kwargs):
            if failure == "prompt_blocked":
                raise ContentPolicyError(
                    ContentNotice(kind=failure)
                ) from _UpstreamError()
            if failure in ("output_filtered", "model_refusal"):
                raise ContentPolicyError(ContentNotice(kind=failure))
            if fails:
                raise _UpstreamError()
            return await super()._agenerate(*args, **kwargs)

    model = _Model(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-team-scope-1",
                        "name": "demo_team_scope",
                        "args": {},
                    }
                ],
            ),
            AIMessage(content="Managed execution complete."),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    monkeypatch.setattr(agent_app_module.httpx, "AsyncClient", _FakeAsyncClient)
    definition = _TeamScopeAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    config = _build_test_config(
        tmp_path,
        control_plane_url="http://control-plane:8222/control-plane/v1",
    )
    config.security.authorized_origins = [AnyHttpUrl("http://fred.test")]
    app = create_agent_app(
        registry=registry,
        config=config,
    )

    writer = MagicMock(spec=TraceBlockWriter)
    writer.value_capacity = 1024 * 1024
    writer.append.return_value = ()
    buffer = HttpTurnBuffer(block_writer=writer)
    trace_client = MagicMock(spec=ConversationTraceClient)
    trace_client.artifacts = MagicMock()

    async def admit(**kwargs) -> ManagedTurnCapture:
        return ManagedTurnCapture(
            "trace-fixture",
            trace_client,
            http=buffer,
            segment_id=kwargs["segment_id"] or uuid4(),
        )

    trace_client.admit = AsyncMock(side_effect=admit)
    recording = MagicMock(spec=KPIWriter)
    monkeypatch.setattr(
        PodApplicationContext, "get_kpi_writer", lambda _self: recording
    )
    expected_kind = "execution_error" if fails else "final"
    trace_segment_header = "X-Fred-Chat-Trace-Segment"
    segment_id = uuid4()
    path = (
        "/pod/v1/agents/execute/stream?content_context=1"
        if stream
        else "/pod/v1/agents/execute"
    )
    headers = {"Authorization": "Bearer test-token", "Origin": "http://fred.test"}
    if segment_header != "missing":
        headers[trace_segment_header] = (
            str(segment_id) if segment_header == "valid" else "invalid"
        )
    with TestClient(app) as client, monkeypatch.context() as patches:
        patches.setattr(
            get_pod_container_from_app(app), "conversation_trace_client", trace_client
        )
        if stream and not prefiltered and not fails and segment_header == "valid":
            preflight = client.options(
                path,
                headers={
                    "Origin": "http://fred.test",
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": trace_segment_header,
                },
            )
            assert preflight.status_code == 200
            assert (
                trace_segment_header.lower()
                in preflight.headers["Access-Control-Allow-Headers"].lower()
            )
        response = client.post(
            path,
            headers=headers,
            json={
                "agent_instance_id": "instance-1",
                "input": "what team am I in?",
                "session_id": "managed-session",
                "runtime_context": {"user_id": "alice", "team_id": "fredlab"},
            },
        )

        assert response.status_code == 200
        if stream:
            events = [
                json.loads(line.removeprefix("data: "))
                for line in response.text.splitlines()
                if line.startswith("data: ")
            ]
            payload = next(event for event in events if event["kind"] == expected_kind)
        else:
            payload = response.json()
        assert payload["kind"] == expected_kind

        errors = [
            call.kwargs["dims"]["failure_reason"]
            for call in recording.emit.call_args_list
            if call.kwargs["name"] == "agent.turn_error_total"
        ]
        assert errors == ([expected_technical_failure] if fails else [])
        if fails:
            assert payload["trace_failure_category"] == errors[0]
            if is_policy_failure and stream:
                assert payload["content_notice"]["code"] == "content_policy_blocked"
                assert payload["content_notice"]["kind"] == failure
            history_store = get_runtime_context().config.history_store
            assert isinstance(history_store, PostgresHistoryStore)
            incident = asyncio.run(
                history_store.trace_history_incident(
                    "managed-session", "alice", payload["support_error_ref"]
                )
            )
            assert incident is not None
            assert incident.failure_category == expected_technical_failure
            assert incident.content_policy_blocked is is_policy_failure
        else:
            assert payload["content"] == "Managed execution complete."

    assert trace_segment_header not in response.headers
    if prefiltered:
        trace_client.admit.assert_not_awaited()
        trace_client.note_ineligible.assert_called_once()
        trace_client.submit_facts.assert_not_called()
        trace_client.submit_http.assert_not_called()
        return
    trace_client.admit.assert_awaited_once()
    trace_client.submit_facts.assert_called_once()
    trace_client.submit_http.assert_called_once()
    session_id, _, result, evidence, rank = trace_client.submit_http.call_args.args
    assert session_id == "managed-session"
    assert result.outcome == ("failed" if fails else "completed")
    assert rank is not None
    if fails:
        assert result.failure_category == expected_technical_failure
        assert result.content_policy_blocked is is_policy_failure
        assert result.support_error_ref == payload["support_error_ref"]
    else:
        assert result.failure_category is None
        assert result.checkpoint_status == "persisted"
        assert evidence.model_calls
    if stream:
        assert {
            item.strip()
            for item in response.headers["Access-Control-Expose-Headers"].split(",")
        } == {"X-Request-ID", "X-Correlation-ID"}
        admitted_segment = trace_client.admit.await_args.kwargs["segment_id"]
        if segment_header == "valid":
            assert admitted_segment == result.segment_id == segment_id
        else:
            assert admitted_segment is None
            assert result.segment_id is not None
        assert evidence.outgoing is not None
        assert evidence.outgoing.headers == {
            name: response.headers[name]
            for name in ("content-type", "x-request-id", "x-correlation-id")
        }
    else:
        assert evidence.outgoing is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("receipt_status", "metric_status"),
    [([204], "committed"), ([409, 204], "committed"), ([409, 409], "fenced")],
)
async def test_lost_admission_ack_finishes_with_facts_only(
    tmp_path, monkeypatch, receipt_status, metric_status
) -> None:
    config = _build_test_config(
        tmp_path, control_plane_url="http://cp/control-plane/v1"
    )
    calls: list[httpx.Request] = []

    async def handle(request: httpx.Request):
        calls.append(request)
        if request.url.path.endswith("/admit"):
            # The server saw the segment, but the ordinary turn never gets its capture ID.
            await asyncio.Future()
        return httpx.Response(receipt_status[len(calls) - 2])

    from fred_runtime.app import conversation_trace

    monkeypatch.setattr(conversation_trace, "_ADMISSION_SECONDS", 0.03)
    metrics = MagicMock(spec=NoOpKPIWriter)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
        client = ConversationTraceClient(http, config, metrics)
        capture = await client.admit(
            session_id="session",
            user_id="owner",
            exchange_id="exchange",
            agent_instance_id="agent",
            history_rank=2,
        )
        assert capture is not None
        assert capture.http is None
        assert capture.capture_id is None
        capture.note_event({"kind": "final"})
        capture.finish(
            object(),
            session_id="session",
            user_id="owner",
            exchange_id="exchange",
            observed_through_rank=3,
            started=monotonic(),
        )
        await client.drain()
    admission, recovery, *retried = calls
    assert len(retried) == len(receipt_status) - 1
    assert all(
        retry.url == recovery.url and retry.content == recovery.content
        for retry in retried
    )
    assert recovery.method == "PUT"
    assert recovery.url.path.endswith(
        f"/reconcile/{admission.headers[TRACE_SEGMENT_HEADER]}"
    )
    report = json.loads(recovery.content)
    assert report["admission"] == json.loads(admission.content)
    assert report["facts"]["outcome"] == "completed"
    assert (
        not {"storage", "sse", "http_attempts", "tool_calls", "model_calls"}
        & report["facts"].keys()
    )
    states = {
        item.args[0]: item.kwargs["dims"]["status"]
        for item in metrics.count.call_args_list
    }
    assert states == {
        "conversation_trace.admission": "timeout",
        "conversation_trace.facts": metric_status,
    }


@pytest.mark.asyncio
async def test_cancelled_trace_admission_discards_only_its_unstarted_segment(
    tmp_path, monkeypatch
) -> None:
    from fred_runtime.app import conversation_trace

    config = _build_test_config(
        tmp_path, control_plane_url="http://cp/control-plane/v1"
    )
    sent = asyncio.Event()
    calls: list[httpx.Request] = []
    segment_id = uuid4()

    async def handle(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if request.method == "POST":
            sent.set()
            await asyncio.Future()
        # Simulate the admission transaction committing after the first read.
        return httpx.Response(409 if len(calls) == 2 else 204)

    monkeypatch.setattr(conversation_trace, "_ADMISSION_SECONDS", 0.1)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
        client = ConversationTraceClient(http, config, NoOpKPIWriter())
        task = asyncio.create_task(
            client.admit(
                session_id="session",
                user_id="owner",
                exchange_id="exchange",
                agent_instance_id="agent",
                history_rank=2,
                segment_id=segment_id,
            )
        )
        await asyncio.wait_for(sent.wait(), 1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await client.drain()

    admission, missing, reconciled = calls
    assert admission.headers[TRACE_SEGMENT_HEADER] == str(segment_id)
    assert missing.url == reconciled.url
    assert missing.url.path.endswith(
        f"/reconcile/{admission.headers[TRACE_SEGMENT_HEADER]}"
    )
    report = json.loads(reconciled.content)
    assert report["admission"] == json.loads(admission.content)
    assert report["facts"]["discarded"] is True


@pytest.mark.asyncio
async def test_trace_failure_facts_publish_while_both_evidence_publishers_wait(
    tmp_path, monkeypatch
) -> None:
    from fred_core.history.postgres_history_store import PostgresHistoryStore

    loop = asyncio.get_running_loop()
    writes_started = asyncio.Event()
    release = Event()
    failure_recorded = asyncio.Event()
    started_workers = 0
    prepare_publication = conversation_trace._prepare_publication

    def note_worker() -> None:
        nonlocal started_workers
        started_workers += 1
        if started_workers == 2:
            writes_started.set()

    def stall_publication(store, buffer):
        loop.call_soon_threadsafe(note_worker)
        assert release.wait(5)
        return prepare_publication(store, buffer)

    async def capture_facts(request):
        if request.url.path.endswith("/reserve"):
            return httpx.Response(200, json="capacity")
        payload = json.loads(request.content)
        if payload["outcome"] == "failed":
            assert payload["support_error_ref"] == "f" * 32
            assert payload["http_incomplete"]
            failure_recorded.set()
        return httpx.Response(204)

    history = MagicMock(spec=PostgresHistoryStore)
    history.trace_boundary = AsyncMock(
        side_effect=AssertionError("cannot use a mutable exchange boundary")
    )
    config = _build_test_config(
        tmp_path, control_plane_url="http://cp/control-plane/v1"
    )
    transport = httpx.MockTransport(capture_facts)
    async with httpx.AsyncClient(transport=transport) as http:
        client = ConversationTraceClient(http, config, NoOpKPIWriter())
        client.configure_artifacts(LocalFilesystem(root=str(tmp_path)))
        monkeypatch.setattr(
            conversation_trace, "_prepare_publication", stall_publication
        )
        try:
            for _ in range(2):
                segment_id = uuid4()
                admission = TraceAdmission(
                    capture_id="trace-fixture",
                    segment_id=segment_id,
                    streaming_blocks=True,
                )
                buffer = client._new_http_buffer(admission, "s")
                assert buffer is not None
                buffer.start_stream(monotonic(), 0)
                attempt = buffer.begin_http(
                    httpx.Request("POST", "https://provider.invalid"),
                    call_id="model",
                    number=1,
                )
                assert attempt is not None
                attempt.headers(
                    httpx.Response(200, headers={"Content-Type": "text/event-stream"})
                )
                attempt.sse_chunk(b"data: [DONE]\n\n")
                attempt.finish_sse()
                capture = ManagedTurnCapture(
                    "trace-fixture", client, http=buffer, segment_id=segment_id
                )
                capture.finish(
                    history,
                    session_id="s",
                    user_id="u",
                    exchange_id="e",
                    observed_through_rank=3,
                    started=monotonic(),
                )
            await asyncio.wait_for(writes_started.wait(), 1)
            failure = ManagedTurnCapture(
                "failed-fixture",
                client,
                outcome=TraceOutcome.FAILED,
                support_error_ref="f" * 32,
                segment_id=uuid4(),
                history_rank=4,
            )
            failure.finish(
                history,
                session_id="s",
                user_id="u",
                exchange_id="failed",
                observed_through_rank=5,
                started=monotonic(),
            )
            await asyncio.wait_for(failure_recorded.wait(), 1)
            assert not release.is_set()
            history.trace_boundary.assert_not_awaited()
        finally:
            release.set()
            await client.drain()


@pytest.mark.asyncio
async def test_failed_incremental_upload_does_not_delay_terminal_facts(
    tmp_path, monkeypatch
) -> None:
    failed_put_started = asyncio.Event()
    finish_put = asyncio.Event()
    facts_published = asyncio.Event()
    finalizations: list[dict] = []
    capture_id = str(uuid4())

    async def receive(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/admit"):
            return httpx.Response(
                200,
                json={
                    "capture_id": capture_id,
                    "segment_id": request.headers[TRACE_SEGMENT_HEADER],
                    "streaming_blocks": True,
                },
            )
        if request.url.path.endswith("/reserve"):
            return httpx.Response(200, json="reserved")
        if "/publications/" not in request.url.path:
            payload = json.loads(request.content)
            finalizations.append(payload)
            if payload["evidence_pending"]:
                facts_published.set()
        return httpx.Response(204)

    config = _build_test_config(
        tmp_path, control_plane_url="http://cp/control-plane/v1"
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as http:
        client = ConversationTraceClient(http, config, NoOpKPIWriter())
        client.configure_artifacts(LocalFilesystem(root=str(tmp_path)))
        assert client.artifacts is not None
        real_publish = client.artifacts.publish

        async def fail_block(*args, **kwargs):
            if "block.zst" in args[2]:
                failed_put_started.set()
                await finish_put.wait()
                raise OSError("synthetic object store failure")
            await real_publish(*args, **kwargs)

        monkeypatch.setattr(client.artifacts, "publish", fail_block)
        try:
            capture = await client.admit(
                session_id="session",
                user_id="owner",
                exchange_id="exchange",
                agent_instance_id="agent",
                history_rank=2,
            )
            assert capture is not None and capture.http is not None
            buffer = capture.http
            assert buffer.block_writer is not None
            buffer.start_stream(monotonic(), 0)
            buffer.emit(b"data: output\n\n", "assistant.delta")
            buffer.block_writer.flush()
            await asyncio.wait_for(failed_put_started.wait(), 1)
            capture.note_event({"kind": "final"})
            capture.finish(
                object(),
                session_id="session",
                user_id="owner",
                exchange_id="exchange",
                observed_through_rank=3,
                started=monotonic(),
            )
            await asyncio.wait_for(facts_published.wait(), 1)
            assert not finish_put.is_set()
        finally:
            finish_put.set()
            await client.drain()

    assert finalizations[0]["outcome"] == "completed"
    assert finalizations[-1]["recording_complete"] is False
    assert finalizations[-1]["degradation"] == "storage"


def test_managed_sse_relays_reasoning_and_answer_deltas_with_trace_pairs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def frame(delta: dict[str, str], finish_reason: str | None = None) -> bytes:
        value = {
            "id": "chatcmpl-test",
            "object": "chat.completion.chunk",
            "created": 0,
            "model": "synthetic",
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}],
        }
        return b"data: " + json.dumps(value).encode() + b"\n\n"

    provider_body = (
        frame({"role": "assistant", "reasoning": "First "})
        + frame({"reasoning_content": "think."})
        + frame({"content": "same"})
        + frame({"content": "same"})
        + frame({}, "stop")
        + b"data: [DONE]\n\n"
    )
    upstream = httpx.AsyncClient(
        transport=AsyncToolCallIdTransport(
            httpx.MockTransport(
                lambda _: httpx.Response(
                    200,
                    headers={"content-type": "text/event-stream"},
                    stream=httpx.ByteStream(provider_body),
                )
            )
        )
    )
    model = FredChatOpenAI(
        api_key=SecretStr("fixture"),  # pragma: allowlist secret
        base_url="https://provider.test/v1",
        model="synthetic",
        streaming=True,
        http_async_client=upstream,
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(model),
    )
    writer = MagicMock(spec=TraceBlockWriter)
    writer.value_capacity = 1024 * 1024
    writer.remaining_capacity = writer.value_capacity
    writer.append.return_value = ()
    buffer = HttpTurnBuffer(block_writer=writer)
    capture = ManagedTurnCapture("trace-fixture", MagicMock(), http=buffer)
    monkeypatch.setattr(
        agent_app_module, "_admit_managed_turn_capture", AsyncMock(return_value=capture)
    )
    monkeypatch.setattr(ManagedTurnCapture, "finish", MagicMock())
    definition = _EchoAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition}, config=_build_test_config(tmp_path)
    )
    try:
        with TestClient(app) as client:
            response = client.post(
                "/pod/v1/agents/execute/stream",
                json={
                    "agent_id": definition.agent_id,
                    "input": "Echo identical fragments.",
                    "session_id": "relay-example",
                },
            )
            response.raise_for_status()
    finally:
        asyncio.run(upstream.aclose())
    events = [
        json.loads(line[6:])
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    thoughts = [event for event in events if event["kind"].startswith("thought_")]
    assert [event["kind"] for event in thoughts] == [
        "thought_start",
        "thought_delta",
        "thought_delta",
        "thought_end",
    ]
    assert thoughts[0]["source"] == "model_native"
    assert all(event["thought_id"] == thoughts[0]["thought_id"] for event in thoughts)
    assert [event["delta"] for event in thoughts[1:-1]] == ["First ", "think."]
    assert thoughts[-1]["sequence"] < next(
        event["sequence"] for event in events if event["kind"] == "assistant_delta"
    )
    assert [
        event["delta"] for event in events if event["kind"] == "assistant_delta"
    ] == [
        "same",
        "same",
    ]
    assert "relay_origin" not in response.text
    (attempt,) = buffer.attempts
    assert attempt.sse is not None
    relay = attempt.sse.summary(stored=True).relay
    assert relay is not None
    assert relay.pair_count == sum(relay.counts_ms.values()) == 4


@pytest.mark.asyncio
async def test_trace_finalization_can_publish_to_an_older_control_plane(
    tmp_path,
) -> None:
    posted: list[dict] = []

    def receive(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        posted.append(payload)
        assert payload["failure_category"] == "http_400"
        assert "content_policy_blocked" not in payload
        assert request.headers[TRACE_CONTENT_POLICY_HEADER] == "true"
        if "otel_spans" in payload:
            return httpx.Response(
                422,
                json={
                    "detail": [
                        {"type": "extra_forbidden", "loc": ["body", "otel_spans"]}
                    ]
                },
            )
        return httpx.Response(204)

    config = _build_test_config(
        tmp_path, control_plane_url="http://cp/control-plane/v1"
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as http:
        client = ConversationTraceClient(http, config, NoOpKPIWriter())
        try:
            result = TraceFinalization(
                outcome=TraceOutcome.FAILED,
                failure_category=TraceFailureCategory.HTTP_400,
                content_policy_blocked=True,
                duration_ms=5,
                otel_spans=[
                    OtlpTraceSpan(
                        trace_id="1" * 32,
                        span_id="2" * 16,
                        name="agent.stream",
                        start_time_unix_nano="1",
                        end_time_unix_nano="2",
                    )
                ],
            )
            assert await client.finalize("capture", result) is True
        finally:
            await client.drain()
    assert len(posted) == 2
    assert posted[0].pop("otel_spans") == [result.otel_spans[0].model_dump(mode="json")]
    assert posted[0] == posted[1]


@pytest.mark.asyncio
async def test_trace_readers_hold_permits_after_callers_timeout(tmp_path) -> None:
    loop = asyncio.get_running_loop()
    all_started = asyncio.Event()
    next_started = asyncio.Event()
    release = Event()
    reads = 0

    def read(_path: str) -> bytes:
        loop.call_soon_threadsafe(note_read)
        if not release.wait(2):
            raise TimeoutError("test did not release its object read")
        return (
            b'{"version":2,"input_blocks":null,"output_blocks":null,'
            b'"result_model_ref":null,"call_id":null,"partial":true}'
        )

    def note_read() -> None:
        nonlocal reads
        reads += 1
        if reads == 8:
            all_started.set()
        elif reads == 9:
            next_started.set()

    config = _build_test_config(
        tmp_path, control_plane_url="http://cp/control-plane/v1"
    )
    backend = MagicMock()
    backend.read.side_effect = read
    async with httpx.AsyncClient() as http:
        client = ConversationTraceClient(http, config, NoOpKPIWriter())
        client.configure_artifacts(TraceObjectIO(backend))
        callers = [
            asyncio.create_task(client.read_tool("session", f"ref-{index}"))
            for index in range(8)
        ]
        try:
            await asyncio.wait_for(all_started.wait(), 1)
            for caller in callers:
                caller.cancel()
            await asyncio.gather(*callers, return_exceptions=True)
            after_timeout = asyncio.create_task(client.read_tool("session", "extra"))
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(next_started.wait(), 0.02)
            release.set()
            assert (await asyncio.wait_for(after_timeout, 1)).partial
        finally:
            release.set()
            await client.drain()


def test_managed_execution_rejects_grant_with_mismatched_team(
    monkeypatch, tmp_path
) -> None:
    """RUNTIME-07 F4 (Phase 1): a grant whose team_id differs from the resolved
    instance's owner_team_id must be refused with 403, even though the grant is
    otherwise structurally valid. This is the runtime-side team binding that
    `_validate_grant_team_binding` performs after control-plane resolution.

    The Phase 0 characterization
    (`test_main.py`/`test_execution_contracts.py`) documented that team_id was
    never checked; this proves the binding is now enforced."""

    class _FakeResponse:
        def __init__(self, payload: dict[str, object], status_code: int = 200) -> None:
            self._payload = payload
            self.status_code = status_code
            self.text = json.dumps(payload)
            self.reason_phrase = "OK"

        def json(self) -> dict[str, object]:
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb) -> None:
            return None

        async def aclose(self) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None):
            # Resolution says the instance is owned by "fredlab".
            return _FakeResponse(
                {
                    "agent_instance_id": "instance-1",
                    "template_agent_id": "sentinel.react.v2",
                    "owner_scope": "team",
                    "owner_team_id": "fredlab",
                    "enabled": True,
                    "tuning": {
                        "role": "Sentinel",
                        "description": "Reports the current team scope.",
                        "tags": ["ops"],
                        "fields": [],
                    },
                }
            )

    model = ToolFriendlyFakeChatModel(
        responses=[AIMessage(content="should not be reached")]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    monkeypatch.setattr(agent_app_module.httpx, "AsyncClient", _FakeAsyncClient)

    definition = _TeamScopeAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(
        registry=registry,
        config=_build_test_config(
            tmp_path,
            control_plane_url="http://control-plane:8222/control-plane/v1",
        ),
    )

    # The caller claims a DIFFERENT team than the resolved owner_team_id. Team-scoped
    # resolution + `_validate_resolved_team` must reject the cross-team attempt.
    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            headers={"Authorization": "Bearer test-token"},
            json={
                "agent_instance_id": "instance-1",
                "input": "what team am I in?",
                "session_id": "managed-session",
                "runtime_context": {"user_id": "alice", "team_id": "intruder-team"},
            },
        )

    assert response.status_code == 403
    assert "team" in response.json()["detail"].lower()


def _managed_resolution_payload(owner_team_id: str = "fredlab") -> dict[str, object]:
    return {
        "agent_instance_id": "instance-1",
        "template_agent_id": "sentinel.react.v2",
        "owner_scope": "team",
        "owner_team_id": owner_team_id,
        "enabled": True,
        "tuning": {
            "role": "Sentinel",
            "description": "Reports the current team scope.",
            "tags": ["ops"],
            "fields": [],
        },
    }


class _RecordingResponse:
    """Minimal httpx.Response double — status_code/json()/text only, as used by _resolve_agent_instance."""

    def __init__(self, payload: dict[str, object], status_code: int = 200) -> None:
        self._payload = payload
        self.status_code = status_code
        self.text = json.dumps(payload)
        self.reason_phrase = "error"

    def json(self) -> dict[str, object]:
        return self._payload


def _install_recording_async_client(monkeypatch, response_factory):
    """
    Swap `httpx.AsyncClient` itself for a bare `.get()`/`.aclose()` recorder —
    the same technique the control-plane execution tests above already use —
    so the returned instance keeps the static type `httpx.AsyncClient` and can
    be passed straight to `_resolve_agent_instance(http_client=...)`.

    Returns (client, calls): `calls` is the list of recorded {"url", "headers"}
    dicts, appended to in call order — safe to inspect for ordering/isolation.
    """
    calls: list[dict[str, Any]] = []

    class _RecordingAsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def get(self, url: str, headers: dict[str, str] | None = None):
            call: dict[str, Any] = {
                "url": url,
                "headers": dict(headers) if headers else None,
            }
            calls.append(call)
            return response_factory(call)

        async def aclose(self) -> None:
            return None

    monkeypatch.setattr(agent_app_module.httpx, "AsyncClient", _RecordingAsyncClient)
    client = agent_app_module.httpx.AsyncClient()
    return client, calls


def _managed_instance_request() -> "agent_app_module._AgentExecuteRequest":
    return agent_app_module._AgentExecuteRequest(
        agent_instance_id="instance-1", message="hi"
    )


@pytest.mark.asyncio
async def test_resolve_agent_instance_reuses_the_injected_client_across_calls(
    monkeypatch,
) -> None:
    """TURN-01: the function must only use the caller-supplied client, never build
    its own httpx.AsyncClient per resolution — that per-turn construction was the
    finding this fix removes."""
    client, calls = _install_recording_async_client(
        monkeypatch, lambda call: _RecordingResponse(_managed_resolution_payload())
    )
    registry = {_TeamScopeAgent().agent_id: _TeamScopeAgent()}

    for _ in range(3):
        await agent_app_module._resolve_agent_instance(
            request=_managed_instance_request(),
            registry=registry,
            access_token="token-a",
            control_plane_url="http://control-plane:8222/control-plane/v1",
            http_client=client,
            team_id="fredlab",
        )

    assert len(calls) == 3  # the one injected client served every resolution


@pytest.mark.asyncio
async def test_resolve_agent_instance_does_not_leak_headers_between_calls(
    monkeypatch,
) -> None:
    """Authorization/X-Request-Id stay per-request on the shared client — no
    default header must survive from one turn's resolution to the next."""
    client, calls = _install_recording_async_client(
        monkeypatch, lambda call: _RecordingResponse(_managed_resolution_payload())
    )
    registry = {_TeamScopeAgent().agent_id: _TeamScopeAgent()}

    await agent_app_module._resolve_agent_instance(
        request=_managed_instance_request(),
        registry=registry,
        access_token="token-alice",
        control_plane_url="http://control-plane:8222/control-plane/v1",
        http_client=client,
        team_id="fredlab",
        request_id="req-alice",
    )
    await agent_app_module._resolve_agent_instance(
        request=_managed_instance_request(),
        registry=registry,
        access_token="token-bob",
        control_plane_url="http://control-plane:8222/control-plane/v1",
        http_client=client,
        team_id="fredlab",
        request_id="req-bob",
    )

    first, second = calls
    assert first["headers"] == {
        "X-Fred-Skill-Policy": "1",
        "Authorization": "Bearer token-alice",
        "X-Request-Id": "req-alice",
    }
    assert second["headers"] == {
        "X-Fred-Skill-Policy": "1",
        "Authorization": "Bearer token-bob",
        "X-Request-Id": "req-bob",
    }


@pytest.mark.asyncio
async def test_runtime_binding_never_redirects_the_supplemental_workload_proof() -> (
    None
):
    requests: list[httpx.Request] = []

    async def handle(request: httpx.Request):
        requests.append(request)
        if request.url.host == "control-plane":
            return httpx.Response(307, headers={"Location": "https://redirect.test/"})
        raise AssertionError("sent an internal workload credential to a redirect")

    trace = MagicMock(spec=ConversationTraceClient)
    trace.binding_authorization = AsyncMock(return_value="Bearer workload")
    agent = _TeamScopeAgent()
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handle), follow_redirects=True
    ) as client:
        with pytest.raises(ValueError):
            await agent_app_module._resolve_agent_instance(
                request=_managed_instance_request(),
                registry={agent.agent_id: agent},
                access_token="owner",
                control_plane_url="http://control-plane:8222/control-plane/v1",
                http_client=client,
                team_id="fredlab",
                owner_session_id="session",
                trace_session_id="session",
                trace_client=trace,
            )
    (request,) = requests
    assert request.headers["Authorization"] == "Bearer owner"
    assert request.headers[TRACE_BINDING_WORKLOAD_HEADER] == "Bearer workload"
    assert request.headers[SESSION_BINDING_HEADER] == "session"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("upstream_status", "expected_status"),
    [(404, 404), (403, 403), (500, 502)],
)
async def test_resolve_agent_instance_preserves_http_error_mapping(
    monkeypatch, upstream_status: int, expected_status: int
) -> None:
    """The control-plane status → pod HTTPException mapping (404/403/other→502)
    must be unchanged now that the call runs through an injected client."""
    client, _calls = _install_recording_async_client(
        monkeypatch, lambda call: _RecordingResponse({}, status_code=upstream_status)
    )
    registry = {_TeamScopeAgent().agent_id: _TeamScopeAgent()}

    with pytest.raises(agent_app_module.HTTPException) as exc:
        await agent_app_module._resolve_agent_instance(
            request=_managed_instance_request(),
            registry=registry,
            access_token="token",
            control_plane_url="http://control-plane:8222/control-plane/v1",
            http_client=client,
            team_id="fredlab",
        )
    assert exc.value.status_code == expected_status


@pytest.mark.asyncio
async def test_resolve_agent_instance_supports_concurrent_calls_on_one_client(
    monkeypatch,
) -> None:
    """Multiple in-flight turns must resolve concurrently against the single
    shared client without cross-talk between their request ids/headers."""
    client, calls = _install_recording_async_client(
        monkeypatch, lambda call: _RecordingResponse(_managed_resolution_payload())
    )
    registry = {_TeamScopeAgent().agent_id: _TeamScopeAgent()}

    async def _resolve(request_id: str):
        return await agent_app_module._resolve_agent_instance(
            request=_managed_instance_request(),
            registry=registry,
            access_token="token",
            control_plane_url="http://control-plane:8222/control-plane/v1",
            http_client=client,
            team_id="fredlab",
            request_id=request_id,
        )

    request_ids = [f"req-{i}" for i in range(10)]
    results = await asyncio.gather(*[_resolve(rid) for rid in request_ids])

    assert len(results) == 10
    assert {call["headers"]["X-Request-Id"] for call in calls} == set(request_ids)


def test_create_agent_app_initializes_user_store_during_startup(
    monkeypatch, tmp_path
) -> None:
    """
    Ensure pod startup initializes the shared UserStore before secured requests.

    Why this test exists:
    - secured pod routes depend on `get_current_user()`, which now always asks
      for a `UserStore`
    - a missing startup initialization caused real `POST /agents/execute/stream`
      requests to fail with `StoreNotInitializedError`

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    - the test resets the module-global store first, then starts a pod app and
      asserts startup rebuilt it from the pod SQL configuration

    Example:
    - `pytest tests/test_agent_app.py -q`
    """

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="startup ready")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    postgres_user_store._user_store = None

    app = create_agent_app(
        registry={_EchoAgent().agent_id: _EchoAgent()},
        config=_build_test_config(tmp_path),
    )

    with TestClient(app):
        assert postgres_user_store.get_user_store() is not None


def test_create_agent_app_overrides_shared_config_dependency(tmp_path) -> None:
    """
    Ensure agent pods expose the shared config dependency expected by security.

    Why this test exists:
    - `fred_core.security.oidc.get_current_user()` resolves configuration
      through `Depends(get_config)`
    - without a pod-level override, secured `/agents/execute*` routes fail at
      request time with `NotImplementedError`

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`

    Example:
    - `pytest tests/test_agent_app.py -q`
    """

    config = _build_test_config(tmp_path)
    app = create_agent_app(
        registry={_EchoAgent().agent_id: _EchoAgent()},
        config=config,
    )

    provider = app.dependency_overrides[get_config]
    resolved = provider()
    assert resolved is config
    assert resolved.app.gcu_version is None


def test_create_agent_app_bootstraps_prometheus_kpis_and_background_emitters(
    monkeypatch, tmp_path
) -> None:
    """
    Ensure pod startup restores the historical Prometheus KPI wiring.

    Why this exists:
    - the old Fred backends exposed Prometheus metrics and periodic process/pool
      KPIs, but `fred-runtime` still defaulted to a no-op writer
    - this regression locks the backend completeness gate before CLI `/kpi`
      support starts depending on the metrics surface

    How to use it:
    - run in the default offline `fred-runtime` test suite

    Example:
    - `pytest tests/test_agent_app.py -q`
    """

    observed: dict[str, object] = {}

    def _fake_start_http_server(port: int, addr: str = "127.0.0.1") -> tuple[object]:
        observed["metrics_server"] = (port, addr)

        class _FakeServer:
            def shutdown(self) -> None:
                observed["metrics_shutdown"] = True

        return (_FakeServer(),)

    async def _neverending_process(interval_s: float, kpi_writer) -> None:
        observed["process_task"] = (interval_s, type(kpi_writer).__name__)
        await asyncio.sleep(3600)

    async def _neverending_pool(
        interval_s: float, kpi_writer, engine, *, pool_name: str = "postgres"
    ) -> None:
        observed["pool_task"] = (
            interval_s,
            type(kpi_writer).__name__,
            pool_name,
            engine is not None,
        )
        await asyncio.sleep(3600)

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    monkeypatch.setattr(context_module, "start_http_server", _fake_start_http_server)
    monkeypatch.setattr(context_module, "emit_process_kpis", _neverending_process)
    monkeypatch.setattr(context_module, "emit_sql_pool_kpis", _neverending_pool)

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(
        registry=registry,
        config=_build_test_config(
            tmp_path,
            metrics_backend="prometheus",
            kpi_process_metrics_interval_sec=7,
        ),
    )

    with TestClient(app):
        runtime_writer = get_runtime_context().config.kpi_writer
        assert isinstance(runtime_writer, KPIWriter)
        assert isinstance(runtime_writer.store, PrometheusKPIStore)
        assert isinstance(runtime_writer.store._delegate, KpiLogStore)

    assert observed["metrics_server"] == (9900, "127.0.0.1")
    assert observed["process_task"] == (7.0, "KPIWriter")
    assert observed["pool_task"] == (7.0, "KPIWriter", "fred-runtime-postgres", True)
    assert observed["metrics_shutdown"] is True


def test_create_agent_app_keeps_log_kpis_when_prometheus_is_disabled(
    monkeypatch, tmp_path
) -> None:
    """
    Ensure logging-mode pods still get a concrete KPI writer instead of a no-op.

    Why this exists:
    - laptop benches and local debugging need KPI events even when Prometheus is
      not enabled, otherwise the CLI and summary logs have nothing to inspect

    How to use it:
    - run in the default offline `fred-runtime` test suite

    Example:
    - `pytest tests/test_agent_app.py -q`
    """

    observed: dict[str, object] = {"metrics_server": False}

    def _unexpected_start_http_server(port: int, addr: str = "127.0.0.1") -> None:
        observed["metrics_server"] = (port, addr)
        return None

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    monkeypatch.setattr(
        context_module, "start_http_server", _unexpected_start_http_server
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app):
        runtime_writer = get_runtime_context().config.kpi_writer
        assert isinstance(runtime_writer, KPIWriter)
        assert isinstance(runtime_writer.store, KpiLogStore)

    assert observed["metrics_server"] is False


def test_emit_audit_event_populates_ring_buffer(minimal_config) -> None:
    """_emit_audit_event must append to the ring buffer and filter None fields."""
    container = PodApplicationContext(minimal_config)

    agent_app_module._emit_audit_event(
        container,
        "info",
        "grant_validated",
        agent_instance_id="inst-1",
        user_id="alice",
        absent_field=None,
    )

    with container._audit_events_lock:
        events = list(container.audit_events_buffer)

    assert len(events) == 1
    ev = events[0]
    assert ev["audit_event"] == "grant_validated"
    assert ev.get("agent_instance_id") == "inst-1"
    assert ev.get("user_id") == "alice"
    assert "ts" in ev
    assert "absent_field" not in ev


def test_ring_buffer_endpoints_return_seeded_events(monkeypatch, tmp_path) -> None:
    """GET /agents/kpi-turns and /agents/audit-events return pod ring buffer contents."""
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    definition = _EchoAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition},
        config=_build_test_config(tmp_path),
    )

    with TestClient(app) as client:
        container = get_pod_container_from_app(app)
        container.audit_events_buffer.clear()
        container.kpi_turns_buffer.clear()

        agent_app_module._emit_audit_event(
            container, "info", "grant_validated", user_id="bob"
        )
        from typing import cast as _cast

        from fred_runtime.app.context import KpiTurnRecord

        with container._kpi_turns_lock:
            container.kpi_turns_buffer.append(
                _cast(
                    KpiTurnRecord,
                    {
                        "ts": "2026-01-01T00:00:00+00:00",
                        "exchange_id": "ex-seed",
                        "session_id": "s-seed",
                        "user_id": "test",
                        "total_ms": 42,
                        "is_error": False,
                    },
                )
            )

        audit_resp = client.get("/pod/v1/agents/audit-events?limit=10")
        kpi_resp = client.get("/pod/v1/agents/kpi-turns?limit=10")

    assert audit_resp.status_code == 200
    assert any(e["audit_event"] == "grant_validated" for e in audit_resp.json())

    assert kpi_resp.status_code == 200
    assert any(t["session_id"] == "s-seed" for t in kpi_resp.json())


def test_emit_turn_completed_populates_kpi_turns_buffer(monkeypatch, tmp_path) -> None:
    """One /execute call must add exactly one record to the KPI turns ring buffer."""

    async def _fake_iterate(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        yield {"kind": "final", "sequence": 0, "content": "pong"}

    monkeypatch.setattr(
        agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
    )
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition},
        config=_build_test_config(tmp_path),
    )

    with TestClient(app) as client:
        container = get_pod_container_from_app(app)
        container.kpi_turns_buffer.clear()

        resp = client.post(
            "/pod/v1/agents/execute",
            json={"agent_id": "rags.sample.echo", "input": "ping"},
        )
        assert resp.status_code == 200

        with container._kpi_turns_lock:
            turns = list(container.kpi_turns_buffer)

    assert len(turns) == 1
    assert "ts" in turns[0]
    assert "exchange_id" in turns[0]
    assert turns[0]["is_error"] is False


def test_emit_turn_completed_carries_session_id(monkeypatch, tmp_path) -> None:
    """
    `agent.turn_completed` must carry `dims.session_id` (issue #2426).

    Why this exists:
    - control-plane's `analytics_usage` preset groups turns by
      `dims.session_id`; without the dim its per-conversation figures are empty, and
      nothing else in this suite asserts the dim reaches the KPI writer
    - the ring-buffer record sources `session_id` from the same `turn_dims`
      dict, and `KpiTurnRecord` requires that key while the surrounding `cast`
      hides its loss from the type checker — so it needs a runtime assertion

    How to use it:
    - run in the default offline `fred-runtime` test suite
    """
    emitted: list[dict] = []

    class _RecordingKPIWriter(NoOpKPIWriter):
        def emit(self, **kwargs) -> None:
            emitted.append(kwargs)

    async def _fake_iterate(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        yield {"kind": "final", "sequence": 0, "content": "pong"}

    monkeypatch.setattr(
        agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
    )
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition},
        config=_build_test_config(tmp_path),
    )

    with TestClient(app) as client:
        container = get_pod_container_from_app(app)
        container.kpi_turns_buffer.clear()
        # `_emit_turn_completed` reads the writer off the runtime context, which
        # only exists once the app has started — hence patching inside the
        # TestClient block. `RuntimeConfig` is a frozen dataclass, so the seam
        # is the accessor rather than the field.
        recording = _RecordingKPIWriter()
        monkeypatch.setattr(
            type(get_runtime_context()),
            "get_kpi_writer",
            lambda _self: recording,
        )

        resp = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "ping",
                "session_id": "session-depth",
            },
        )
        assert resp.status_code == 200

        with container._kpi_turns_lock:
            turns = list(container.kpi_turns_buffer)

    turn_completed = [e for e in emitted if e.get("name") == "agent.turn_completed"]
    assert len(turn_completed) == 1
    assert turn_completed[0]["dims"]["session_id"] == "session-depth"
    # Deliberately NOT carried — see RUNTIME-EXECUTION-CONTRACT.md §8.58.
    assert "exchange_id" not in turn_completed[0]["dims"]
    assert "user_id" not in turn_completed[0]["dims"]

    assert len(turns) == 1
    assert turns[0]["session_id"] == "session-depth"


@pytest.mark.parametrize(
    ("upstream_status", "recovers"), [(502, False), (429, False), (429, True)]
)
def test_turn_failure_telemetry_uses_terminal_outcome(
    monkeypatch, tmp_path, upstream_status, recovers
) -> None:
    class _UpstreamError(Exception):
        status_code = upstream_status

    attempts = 0

    class _Model(ToolFriendlyFakeChatModel):
        async def _agenerate(self, *args, **kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1 or not recovers:
                raise _UpstreamError()
            return await super()._agenerate(*args, **kwargs)

    async def no_sleep(_delay: float) -> None:
        pass

    monkeypatch.setattr(rate_limit_retry, "asyncio", SimpleNamespace(sleep=no_sleep))
    route = "Medium" if upstream_status == 502 else "Small"
    model = _Model(
        responses=[AIMessage(content="pong")],
        metadata={
            MODEL_ID_METADATA: "model__openai__synthetic",
            MODEL_ROUTE_METADATA: route,
        },
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    definition = _EchoAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition}, config=_build_test_config(tmp_path)
    )
    recording = MagicMock(spec=KPIWriter)
    monkeypatch.setattr(
        PodApplicationContext, "get_kpi_writer", lambda _self: recording
    )

    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json={"agent_id": definition.agent_id, "input": "ping"},
        )

    assert response.status_code == 200
    assert response.json()["kind"] == ("final" if recovers else "execution_error")
    assert "failure_reason" not in response.json()
    emissions = recording.emit.call_args_list
    completed = [
        call.kwargs["dims"]
        for call in emissions
        if call.kwargs["name"] == "agent.turn_completed"
    ]
    assert len(completed) == 1
    assert "failure_reason" not in completed[0]
    errors = [
        call.kwargs["dims"]["failure_reason"]
        for call in emissions
        if call.kwargs["name"] == "agent.turn_error_total"
    ]
    reason = "http_5xx" if upstream_status == 502 else "http_429"
    assert errors == ([] if recovers else [reason])
    assert response.json().get("trace_failure_category") == (
        None if recovers else reason
    )
    calls = [
        call.kwargs["dims"]
        for call in recording.count.call_args_list
        if call.args[0] == "llm.calls_total"
    ]
    expected_failed = (
        1 if recovers or upstream_status == 502 else rate_limit_retry._MAX_ATTEMPTS
    )
    assert len(calls) == expected_failed + int(recovers)
    assert all(call["model_route"] == route for call in calls)
    assert [
        (call["failure_reason"], call["http_status"])
        for call in calls
        if call["status"] == "error"
    ] == [(reason, str(upstream_status))] * expected_failed
    if recovers:
        assert calls[-1]["status"] == "ok"
        assert calls[-1]["failure_reason"] == calls[-1]["http_status"] == ""


@pytest.mark.parametrize(
    ("transport", "status", "filtered"),
    [
        ("json", 400, True),
        ("json", 400, False),
        ("legacy-stream", 400, True),
        ("legacy-stream", 400, False),
        ("context-stream", 400, True),
        ("context-stream", 400, False),
        ("context-stream", 422, True),
        ("explanation-stream", 422, True),
        ("explanation-stream", 422, False),
    ],
)
def test_content_policy_terminal_event_and_history(
    monkeypatch, tmp_path, transport, status, filtered
) -> None:
    from fred_core.model.azure_chat import FredAzureChatOpenAI
    from pydantic import SecretStr
    from test_content_policy import APIM_FILTER, THALES_DATA_PROTECTION

    thales_block = status == 422 and filtered
    body = (
        THALES_DATA_PROTECTION
        if thales_block
        else APIM_FILTER
        if filtered
        else {"error": {"code": "invalid_parameter"}}
    )
    attempts = []

    def reject(request):
        attempts.append(request)
        return httpx.Response(status, json=body)

    upstream = httpx.AsyncClient(transport=httpx.MockTransport(reject))
    model = FredAzureChatOpenAI(
        api_key=SecretStr("synthetic"),  # pragma: allowlist secret - replay fixture
        azure_endpoint="https://apim.test",
        api_version="2024-06-01",
        model="synthetic",
        http_async_client=upstream,
        metadata={"fred_model_provider": "azure-apim"},
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(model),
    )

    async def explain_persisted_notice(**_kwargs: object) -> str:
        history = get_runtime_context().config.history_store
        assert isinstance(history, PostgresHistoryStore)
        (error,) = [
            row for row in await history.get(session) if row.channel.value == "error"
        ]
        assert error.metadata.content_policy_reason == "thales_data_protection"
        assert error.metadata.content_policy_explanation is None
        return "review_sharing"

    explain = AsyncMock(side_effect=explain_persisted_notice)
    monkeypatch.setattr(agent_app_module, "explain_thales_data_protection", explain)
    definition = _EchoAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition}, config=_build_test_config(tmp_path)
    )
    session = "filter-replay"
    stream = transport != "json"
    wants_explanation = transport == "explanation-stream"
    wants_context = wants_explanation or transport == "context-stream"
    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute"
            + ("/stream" if stream else "")
            + ("?content_context=1" if wants_context else "")
            + ("&content_explanation=1" if wants_explanation else ""),
            json={
                "agent_id": definition.agent_id,
                "input": "synthetic",
                "session_id": session,
            },
        )
        assert response.status_code == 200
        payloads = (
            [
                json.loads(line[6:])
                for line in response.text.splitlines()
                if line.startswith("data: ")
            ]
            if stream
            else [response.json()]
        )
        (terminal,) = [
            event for event in payloads if event["kind"] == "execution_error"
        ]
        assert all(event["kind"] != "final" for event in payloads)
        assert terminal["trace_failure_category"] == (
            "http_400" if status == 400 else "http_other_4xx"
        )
        assert len(attempts) == 1
        if not wants_context:
            assert "content_notice" not in terminal
            assert "content_context" not in terminal
        assert "raw provider" not in response.text
        assert "Synthetic provider detail" not in response.text
        updates = [
            event for event in payloads if event["kind"] == "content_policy_explanation"
        ]
        if thales_block and wants_explanation:
            explain.assert_awaited_once()
            (update,) = updates
            assert payloads.index(terminal) < payloads.index(update)
            assert terminal["content_policy_reason"] == "thales_data_protection"
            assert update["support_error_ref"] == terminal["support_error_ref"]
            assert update["explanation"] == "review_sharing"
        else:
            explain.assert_not_awaited()
            assert not updates
        if not wants_explanation:
            assert "content_policy_reason" not in terminal
        messages = client.get(f"/pod/v1/agents/sessions/{session}/messages").json()
        (error,) = [message for message in messages if message["channel"] == "error"]
        notice = error["metadata"].get("content_notice")
        context = error["metadata"].get("content_context")
        if thales_block:
            assert notice["kind"] == "content_blocked"
            assert notice["origin"] is None
            assert context["evaluated_inputs"] == [
                "system_instructions",
                "current_message",
            ]
            assert not context["related_document_uids"]
            assert (
                error["metadata"]["content_policy_reason"] == "thales_data_protection"
            )
            assert error["metadata"]["content_policy_explanation"] == (
                "review_sharing" if wants_explanation else None
            )
        elif filtered:
            assert notice["code"] == "content_policy_blocked"
            assert notice["kind"] == "prompt_blocked"
            assert notice["categories"] == ["self_harm"]
            assert notice["origin"] is None  # Fred adds its own system messages
            assert context["evaluated_inputs"] == [
                "system_instructions",
                "current_message",
            ]
        else:
            assert notice is None
            assert context is None
        if wants_context:
            assert terminal["content_notice"] == notice
            assert terminal["content_context"] == context
        assert error["metadata"]["support_error_ref"] == terminal["support_error_ref"]
    asyncio.run(upstream.aclose())


@pytest.mark.parametrize(
    "outcome",
    [
        "prompt_blocked",
        "thales_data_protection",
        "output_filtered",
        "tool_blocked",
        "http_400",
        "allowed",
        "openai_refusal",
        "mistral_guardrail",
    ],
)
def test_content_policy_with_documents_from_tools(
    monkeypatch, tmp_path, outcome
) -> None:
    from fred_core.model.azure_chat import FredAzureChatOpenAI
    from fred_core.model.openai_chat import FredChatOpenAI
    from fred_runtime.capabilities import CapabilityRegistry
    from fred_sdk import ToolContentPolicyBlocked
    from fred_sdk.contracts.capability import (
        AgentCapability,
        CapabilityManifest,
        EmptyModel,
    )
    from fred_sdk.contracts.models import MCPServerRef
    from langchain_core.tools import tool as capability_tool
    from langchain_mistralai import ChatMistralAI
    from pydantic import SecretStr
    from test_content_policy import APIM_FILTER, THALES_DATA_PROTECTION

    test_document_uid = {
        "prompt_blocked": "rapport-soutien",
        "thales_data_protection": "fiche-confidentialite",
        "output_filtered": "temoignage-menace",
        "tool_blocked": "instruction-parasite",
        "http_400": "regles-moderation",
        "allowed": "regles-moderation",
        "openai_refusal": "rapport-contenu-adulte",
        "mistral_guardrail": "fiche-confidentialite",
    }[outcome]
    fixture_dir = Path(__file__).parent / "fixtures" / "content_policy_documents"
    documents = {
        uid: (fixture_dir / f"{uid}.txt").read_text(encoding="utf-8")
        for uid in ("guide-acces", test_document_uid)
    }
    calls: list[dict] = []

    class _Documents(AgentCapability[EmptyModel, EmptyModel, EmptyModel]):
        manifest = CapabilityManifest(
            id="test_documents",
            version="1.0.0",
            name="Documents",
            description="Synthetic documents for policy replay",
            icon="description",
        )
        ConfigModel = EmptyModel

        def tools(self, ctx):
            @capability_tool("read_document", response_format="content_and_artifact")
            async def read_document(
                document_uid: str,
            ) -> tuple[str, ToolInvocationResult]:
                """Read the text of a synthetic document."""
                if outcome == "tool_blocked" and document_uid == test_document_uid:
                    raise ToolContentPolicyBlocked(
                        blocked_document_uids=(document_uid,)
                    )
                content = documents[document_uid]
                return content, ToolInvocationResult(
                    tool_ref="read_document",
                    blocks=(
                        ToolContentBlock(
                            kind=ToolContentKind.TEXT,
                            text=content,
                            data={"document_uid": document_uid},
                        ),
                    ),
                )

            return [read_document]

    class _DocumentAgent(_EchoAgent):
        agent_id: str = "test.policy_documents"
        system_prompt_template: str = "Read both documents before responding."
        tools = ()
        default_mcp_servers: tuple[MCPServerRef, ...] = (
            MCPServerRef(id="test_documents"),
        )

    registry = CapabilityRegistry()
    registry.register(_Documents())
    registry.validate()
    monkeypatch.setattr(
        agent_app_module, "boot_capability_registry", lambda **_: registry
    )

    def stream(*choices):
        chunks = [
            {
                "id": "fixture",
                "model": "synthetic",
                "created": 1,
                "object": "chat.completion.chunk",
                "choices": [{"index": 0, **choice}],
            }
            for choice in choices
        ]
        return httpx.Response(
            200,
            text="".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks)
            + "data: [DONE]\n\n",
            headers={"content-type": "text/event-stream"},
        )

    def provider(request):
        body = json.loads(request.content)
        calls.append(body)
        assert body["stream"]
        if len(calls) == 1:
            return stream(
                {
                    "delta": {
                        "role": "assistant",
                        "tool_calls": [
                            {
                                "index": index,
                                "id": f"call-{index}",
                                "type": "function",
                                "function": {
                                    "name": "read_document",
                                    "arguments": json.dumps({"document_uid": uid}),
                                },
                            }
                            for index, uid in enumerate(documents)
                        ],
                    }
                },
                {"delta": {}, "finish_reason": "tool_calls"},
            )
        if outcome == "prompt_blocked":
            return httpx.Response(400, json=APIM_FILTER)
        if outcome == "thales_data_protection":
            return httpx.Response(422, json=THALES_DATA_PROTECTION)
        if outcome == "http_400":
            return httpx.Response(400, json={"error": {"code": "invalid_parameter"}})
        if outcome == "openai_refusal":
            return stream(
                {"delta": {"role": "assistant", "refusal": "Synthetic refusal"}}
            )
        if outcome == "mistral_guardrail":
            return httpx.Response(
                403,
                json={
                    "guardrails": {
                        "results": {
                            "moderation_llm_v2": {
                                "action": "block",
                                "violated": True,
                                "decisions": {"pii": {"violated": True}},
                            }
                        }
                    },
                },
            )
        if outcome == "output_filtered":
            return stream(
                {"delta": {"role": "assistant", "content": "Partial draft"}},
                {
                    "delta": {},
                    "finish_reason": "content_filter",
                    "content_filter_results": {
                        "violence": {"filtered": True, "severity": "high"}
                    },
                },
            )
        assert outcome == "allowed"
        return stream(
            {"delta": {"role": "assistant", "content": "Both guides consulted."}},
            {
                "delta": {},
                "finish_reason": "stop",
                "content_filter_results": {
                    "violence": {"filtered": False, "severity": "safe"}
                },
            },
        )

    upstream = httpx.AsyncClient(
        base_url="https://provider.test/v1",
        transport=httpx.MockTransport(provider),
    )
    api_key = SecretStr("synthetic")  # pragma: allowlist secret - replay fixture
    if outcome == "openai_refusal":
        model = FredChatOpenAI(
            api_key=api_key, model="synthetic", http_async_client=upstream
        )
    elif outcome == "mistral_guardrail":
        model = ChatMistralAI(
            api_key=api_key,
            model_name="synthetic",
            async_client=upstream,
            metadata={"fred_model_provider": "vertex-ai-model-garden"},
        )
    else:
        model = FredAzureChatOpenAI(
            api_key=api_key,
            azure_endpoint="https://provider.test",
            api_version="2024-06-01",
            model="synthetic",
            streaming=True,
            http_async_client=upstream,
            metadata={"fred_model_provider": "azure-apim"},
        )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda _: StaticChatModelFactory(model),
    )
    definition = _DocumentAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition}, config=_build_test_config(tmp_path)
    )
    session = "document-policy-replay"
    try:
        with TestClient(app) as client:
            response = client.post(
                "/pod/v1/agents/execute/stream?content_context=1",
                json={
                    "agent_id": definition.agent_id,
                    "input": "Compare both guides.",
                    "session_id": session,
                },
            )
            response.raise_for_status()
            events = [
                json.loads(line[6:])
                for line in response.text.splitlines()
                if line.startswith("data: ")
            ]
            history = client.get(f"/pod/v1/agents/sessions/{session}/messages").json()
    finally:
        asyncio.run(upstream.aclose())

    if outcome == "tool_blocked":
        assert len(calls) == 1
    else:
        assert len(calls) == 2
        assert {
            message["content"]
            for message in calls[1]["messages"]
            if message["role"] == "tool"
        } == set(documents.values())

    if outcome == "allowed":
        assert events[-1]["kind"] == "final"
        assert not any(event["kind"] == "execution_error" for event in events)
        assert not any(message["channel"] == "error" for message in history)
        return

    terminal = events[-1]
    assert terminal["kind"] == "execution_error"
    assert not any(event["kind"] == "final" for event in events)
    (error,) = [message for message in history if message["channel"] == "error"]
    assert not any(
        message["role"] == "assistant" and message["channel"] == "final"
        for message in history
    )
    assert error["metadata"]["support_error_ref"] == terminal["support_error_ref"]
    assert error["metadata"].get("content_notice") == terminal["content_notice"]
    notice = terminal["content_notice"]
    context = terminal["content_context"]
    assert error["metadata"].get("content_context") == context

    if outcome == "http_400":
        assert terminal["trace_failure_category"] == "http_400"
        assert notice is None and context is None
        return

    assert notice["code"] == "content_policy_blocked"
    if outcome == "tool_blocked":
        assert notice["kind"] == "content_blocked"
        assert notice["origin"] == "tool"
        assert context["tool_name"] == "read_document"
        assert context["related_document_uids"] == [test_document_uid]
    else:
        expected = {
            "prompt_blocked": ("prompt_blocked", ["self_harm"]),
            "thales_data_protection": ("content_blocked", []),
            "output_filtered": ("output_filtered", ["violence"]),
            "openai_refusal": ("model_refusal", []),
            "mistral_guardrail": ("prompt_blocked", ["privacy"]),
        }
        assert (notice["kind"], notice["categories"]) == expected[outcome]
        assert notice["origin"] is None
        assert "tool_results" in context["evaluated_inputs"]
        assert set(context["related_document_uids"]) == set(documents)
        if outcome == "thales_data_protection":
            assert terminal["trace_failure_category"] == "http_other_4xx"
            assert error["metadata"]["content_policy_reason"] == outcome
    context_json = json.dumps(context, ensure_ascii=False)
    assert all(
        content.splitlines()[0] not in context_json for content in documents.values()
    )


def test_execute_route_propagates_observability_context(monkeypatch, tmp_path) -> None:
    """
    Ensure the pod bridges observability fields into internal execution.

    Why this exists:
    - resume validation and observability enrichment both rely on the internal
      request carrying checkpoint/correlation metadata from the public contract

    How to use it:
    - run in the default offline `fred-runtime` test suite

    Example:
    - `pytest tests/test_agent_app.py -q`
    """

    seen: dict[str, object] = {}

    async def _fake_iterate_runtime_event_payloads(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        seen["context"] = dict(request.context or {})
        yield {"kind": "final", "sequence": 0, "content": "ok"}

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )

    async def _fake_load_checkpoint(checkpointer, *, thread_id, checkpoint_ns=""):
        _ = (checkpointer, thread_id, checkpoint_ns)
        return {"id": "cp-1", "channel_values": {}}, []

    monkeypatch.setattr(agent_app_module, "load_checkpoint", _fake_load_checkpoint)
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "hello",
                "session_id": "session-1",
                "runtime_context": {
                    "user_id": "alice",
                    "team_id": "fredlab",
                    "trace_id": "trace-1",
                    "correlation_id": "corr-1",
                },
            },
        )

    assert response.status_code == 200
    assert seen["context"] == {
        "session_id": "session-1",
        "user_id": "alice",
        "team_id": "fredlab",
        "trace_id": "trace-1",
        "correlation_id": "corr-1",
        "execution_action": "execute",
    }


def test_local_registry_invoker_reuses_runtime_execute_projection(monkeypatch) -> None:
    """
    Ensure local agent invocation flows through the typed runtime request bridge.

    Why this exists:
    - the multi-agent memory work needs one request-projection path for HTTP and
      in-process agent calls, or new continuity fields will be duplicated again
    - this regression proves `LocalRegistryAgentInvoker` no longer hand-builds a
      separate private request payload

    How to use it:
    - run in the default offline `fred-runtime` test suite

    Example:
    - `pytest tests/test_agent_app.py -q`
    """

    seen: dict[str, object] = {}

    async def _fake_iterate_runtime_event_payloads(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        _ = (definition, access_token, team_id, registry, exchange_id)
        seen["context"] = dict(request.context or {})
        yield {"kind": "final", "sequence": 0, "content": "ok"}

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )

    definition = _EchoAgent()
    invoker = agent_app_module.LocalRegistryAgentInvoker(
        registry={definition.agent_id: definition},
        access_token="token-1",
    )

    result = asyncio.run(
        invoker.invoke(
            AgentInvocationRequest(
                agent_id=definition.agent_id,
                message="hello",
                context=PortableContext(
                    request_id="req-1",
                    correlation_id="corr-1",
                    actor="alice",
                    tenant="tenant-a",
                    environment=PortableEnvironment.DEV,
                    trace_id="trace-1",
                    session_id="session-1",
                    user_id="alice",
                    team_id="fredlab",
                ),
            )
        )
    )

    assert result.content == "ok"
    assert result.is_error is False
    context = seen["context"]
    assert isinstance(context, dict)
    assert context["request_id"] == "req-1"
    assert context["correlation_id"] == "corr-1"
    assert context["actor"] == "alice"
    assert context["tenant"] == "tenant-a"
    assert context["environment"] == "dev"
    assert context["trace_id"] == "trace-1"
    assert context["session_id"] == "session-1"
    assert context["user_id"] == "alice"
    assert context["team_id"] == "fredlab"
    assert context["execution_action"] == "execute"


def test_local_registry_child_never_receives_the_user_chat_choice(monkeypatch) -> None:
    """A registry child gets only the parent's PortableContext: no user choice,
    no instance tuning (so no recommendation) and no team-disabled set, so it
    keeps its own model resolution."""

    seen: dict[str, object] = {}

    async def _fake_iterate_runtime_event_payloads(
        definition, request, access_token=None, **kwargs
    ):
        seen["context"] = dict(request.context or {})
        seen["kwargs"] = kwargs
        yield {"kind": "final", "sequence": 0, "content": "ok"}

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )

    definition = _EchoAgent()
    invoker = agent_app_module.LocalRegistryAgentInvoker(
        registry={definition.agent_id: definition}, access_token=None
    )
    asyncio.run(
        invoker.invoke(
            AgentInvocationRequest(
                agent_id=definition.agent_id,
                message="hello",
                context=PortableContext(
                    request_id="req-1",
                    correlation_id="corr-1",
                    actor="alice",
                    tenant="tenant-a",
                    environment=PortableEnvironment.DEV,
                    team_id="fredlab",
                ),
            )
        )
    )

    context = seen["context"]
    kwargs = seen["kwargs"]
    assert isinstance(context, dict) and isinstance(kwargs, dict)
    assert "chat_profile_id" not in context
    assert kwargs.get("tuning") is None
    assert not kwargs.get("team_disabled_model_ids")
    assert not kwargs.get("reasoning_enabled_model_ids")


def test_local_registry_invoker_drains_runtime_events_after_final(monkeypatch) -> None:
    """
    Ensure an in-process nested invocation lets the runtime generator finish.

    The runtime generator owns cleanup in its ``finally`` block. Returning from
    LocalRegistryAgentInvoker.invoke() as soon as the first FinalRuntimeEvent is
    observed can close the async generator prematurely and run that cleanup from
    a different asyncio context.
    """

    seen: dict[str, bool] = {
        "continued_after_final": False,
        "cleaned_up": False,
    }

    async def _fake_iterate_runtime_event_payloads(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        _ = (
            definition,
            request,
            access_token,
            team_id,
            registry,
            exchange_id,
        )
        try:
            yield {"kind": "final", "sequence": 0, "content": "ok"}
            seen["continued_after_final"] = True
        finally:
            seen["cleaned_up"] = True

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )

    definition = _EchoAgent()
    invoker = agent_app_module.LocalRegistryAgentInvoker(
        registry={definition.agent_id: definition},
        access_token="token-1",
    )

    result = asyncio.run(
        invoker.invoke(
            AgentInvocationRequest(
                agent_id=definition.agent_id,
                message="hello",
                context=PortableContext(
                    request_id="req-1",
                    correlation_id="corr-1",
                    actor="alice",
                    tenant="tenant-a",
                    environment=PortableEnvironment.DEV,
                    session_id="session-1",
                    user_id="alice",
                    team_id="fredlab",
                ),
            )
        )
    )

    assert result.content == "ok"
    assert result.is_error is False
    assert seen["continued_after_final"] is True
    assert seen["cleaned_up"] is True


def test_local_registry_invoker_preserves_final_sources(monkeypatch) -> None:
    """Verify nested in-process invocation retains callee wiki/document sources."""

    async def _fake_iterate_runtime_event_payloads(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        _ = (definition, request, access_token, team_id, registry, exchange_id)
        yield {
            "kind": "final",
            "sequence": 0,
            "content": "answered",
            "sources": [
                {
                    "type": "wiki_page",
                    "uid": "ops-runbook",
                    "title": "Ops Runbook",
                    "content": "Restart guide",
                    "score": 1.0,
                    "preview_url": "/team/team-alpha/wiki/ops-runbook",
                }
            ],
        }

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )

    definition = _EchoAgent()
    invoker = agent_app_module.LocalRegistryAgentInvoker(
        registry={definition.agent_id: definition},
        access_token="token-1",
    )

    result = asyncio.run(
        invoker.invoke(
            AgentInvocationRequest(
                agent_id=definition.agent_id,
                message="hello",
                context=PortableContext(
                    request_id="req-1",
                    correlation_id="corr-1",
                    actor="alice",
                    tenant="tenant-a",
                    environment=PortableEnvironment.DEV,
                    session_id="session-1",
                    user_id="alice",
                    team_id="team-alpha",
                ),
            )
        )
    )

    assert len(result.sources) == 1
    assert result.sources[0].type == "wiki_page"
    assert result.sources[0].preview_url == "/team/team-alpha/wiki/ops-runbook"


def test_local_registry_invoker_applies_invocation_scope(monkeypatch) -> None:
    """
    RFC AGENT-INVOKE: a per-call ``InvocationScope`` narrows the callee's retrieval.

    Why this exists:
    - typed/scoped agent invocation lets one agent restrict the callee to specific
      documents/libraries; the scope must reach the callee's RuntimeContext, which is
      built from the context dict the invoker forwards
    - this proves the scope fields land on that context dict (and only when given)

    How to use it:
    - run in the default offline `fred-runtime` test suite
    """

    seen: dict[str, object] = {}

    async def _fake_iterate_runtime_event_payloads(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        _ = (definition, access_token, team_id, registry, exchange_id)
        seen["context"] = dict(request.context or {})
        yield {"kind": "final", "sequence": 0, "content": "ok"}

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )

    definition = _EchoAgent()
    invoker = agent_app_module.LocalRegistryAgentInvoker(
        registry={definition.agent_id: definition},
        access_token="token-1",
    )

    def _portable() -> PortableContext:
        return PortableContext(
            request_id="req-1",
            correlation_id="corr-1",
            actor="alice",
            tenant="tenant-a",
            environment=PortableEnvironment.DEV,
            trace_id="trace-1",
            session_id="session-1",
            user_id="alice",
            team_id="fredlab",
        )

    # With scope → narrowing fields land on the forwarded context dict.
    asyncio.run(
        invoker.invoke(
            AgentInvocationRequest(
                agent_id=definition.agent_id,
                message="hello",
                context=_portable(),
                scope=InvocationScope(
                    document_uids=["doc-a", "doc-b"],
                    library_ids=["lib-1"],
                    search_policy="strict",
                ),
            )
        )
    )
    context = seen["context"]
    assert isinstance(context, dict)
    assert context["selected_document_uids"] == ["doc-a", "doc-b"]
    assert context["selected_document_libraries_ids"] == ["lib-1"]
    assert context["search_policy"] == "strict"

    # Without scope → no narrowing keys are injected (no regression).
    seen.clear()
    asyncio.run(
        invoker.invoke(
            AgentInvocationRequest(
                agent_id=definition.agent_id,
                message="hello",
                context=_portable(),
            )
        )
    )
    context = seen["context"]
    assert isinstance(context, dict)
    assert "selected_document_uids" not in context
    assert "search_policy" not in context


def test_nested_invocation_preserves_actor_when_user_id_is_none(monkeypatch) -> None:
    seen: dict[str, object] = {}

    async def _fake_iterate_runtime_event_payloads(
        definition,
        request,
        *,
        access_token,
        team_id,
        registry,
        exchange_id=None,
        **_kwargs,
    ):
        _ = (definition, access_token, team_id, registry, exchange_id)
        seen["context"] = dict(request.context or {})
        yield {"kind": "final", "sequence": 0, "content": "ok"}

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )

    definition = _EchoAgent()
    invoker = agent_app_module.LocalRegistryAgentInvoker(
        registry={definition.agent_id: definition},
        access_token="token-1",
    )

    result = asyncio.run(
        invoker.invoke(
            AgentInvocationRequest(
                agent_id=definition.agent_id,
                message="hello",
                context=PortableContext(
                    request_id="req-1",
                    correlation_id="corr-1",
                    actor="marc",
                    tenant="default",
                    environment=PortableEnvironment.DEV,
                    user_id=None,
                ),
            )
        )
    )

    assert result.is_error is False
    context = seen["context"]
    assert isinstance(context, dict)
    assert context["actor"] == "marc"
    assert context["user_id"] is None


def test_local_registry_invoker_forwards_platform_binding_to_nested_iterate_call(
    monkeypatch,
) -> None:
    """
    Merge blocker (Slice 1 review): `LocalRegistryAgentInvoker` used to be
    constructed with only `registry`/`access_token`, so its nested
    `_iterate_runtime_event_payloads` call always fell back to that
    parameter's `platform_chat_model_binding=None` default — silently
    dropping the parent turn's trusted platform chat binding for every
    `context.invoke_agent(...)` child, even inside a fully managed
    execution. This proves the exact kwarg reaches the nested call.

    How to use it:
    - run in the default offline `fred-runtime` test suite
    """

    seen: dict[str, object] = {}

    async def _fake_iterate_runtime_event_payloads(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        platform_chat_model_binding=None,
        **_kwargs,
    ):
        _ = (definition, access_token, team_id, registry, exchange_id)
        seen["platform_chat_model_binding"] = platform_chat_model_binding
        yield {"kind": "final", "sequence": 0, "content": "ok"}

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )

    definition = _EchoAgent()
    trusted_binding = ModelBinding(provider="openai", name="gpt-4o-mini")
    invoker = agent_app_module.LocalRegistryAgentInvoker(
        registry={definition.agent_id: definition},
        access_token="token-1",
        platform_chat_model_binding=trusted_binding,
    )

    asyncio.run(
        invoker.invoke(
            AgentInvocationRequest(
                agent_id=definition.agent_id,
                message="hello",
                context=PortableContext(
                    request_id="req-1",
                    correlation_id="corr-1",
                    actor="alice",
                    tenant="tenant-a",
                    environment=PortableEnvironment.DEV,
                    session_id="session-1",
                    user_id="alice",
                    team_id="fredlab",
                ),
            )
        )
    )

    assert seen["platform_chat_model_binding"] == trusted_binding

    # An invoker built for a direct/unmanaged turn (no trusted binding) must
    # forward None, not silently reuse some other invoker's value.
    seen.clear()
    unmanaged_invoker = agent_app_module.LocalRegistryAgentInvoker(
        registry={definition.agent_id: definition},
        access_token="token-1",
    )
    asyncio.run(
        unmanaged_invoker.invoke(
            AgentInvocationRequest(
                agent_id=definition.agent_id,
                message="hello",
                context=PortableContext(
                    request_id="req-2",
                    correlation_id="corr-2",
                    actor="alice",
                    tenant="tenant-a",
                    environment=PortableEnvironment.DEV,
                    session_id="session-1",
                    user_id="alice",
                    team_id="fredlab",
                ),
            )
        )
    )
    assert seen["platform_chat_model_binding"] is None


def test_build_runtime_services_wires_the_current_turns_binding_onto_the_invoker(
    monkeypatch, tmp_path
) -> None:
    """
    `_build_runtime_services` is the only place a `LocalRegistryAgentInvoker`
    is constructed in production code; this pins that it always passes THIS
    turn's own `BoundRuntimeContext.platform_chat_model_binding` — not a
    stale or foreign one — onto the invoker it builds. A narrow constructor-
    level check, deliberately paired with
    `test_local_registry_invoker_propagates_trusted_platform_binding_through_a_real_nested_turn`
    below, which proves the binding actually reaches a REAL nested agent
    turn rather than just this assignment.

    How to use it:
    - run in the default offline `fred-runtime` test suite
    """

    definition = _EchoAgent()
    registry = {definition.agent_id: definition}
    trusted_binding = ModelBinding(provider="openai", name="gpt-4o-mini")
    binding = BoundRuntimeContext(
        runtime_context=RuntimeContext(
            session_id="s", user_id="alice", team_id="fredlab"
        ),
        portable_context=PortableContext(
            request_id="r",
            correlation_id="c",
            actor="alice",
            tenant="fredlab",
            environment=PortableEnvironment.DEV,
            session_id="s",
            user_id="alice",
            team_id="fredlab",
        ),
        platform_chat_model_binding=trusted_binding,
    )

    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
    )
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    with TestClient(app):
        services = agent_app_module._build_runtime_services(
            definition,
            binding,
            team_id="fredlab",
            registry=registry,
            access_token="token-1",
        )

        assert isinstance(
            services.agent_invoker, agent_app_module.LocalRegistryAgentInvoker
        )
        assert (
            services.agent_invoker._platform_chat_model_binding  # noqa: SLF001 — pinning the private wiring itself
            == trusted_binding
        )

        # No registry → no in-process agent invoker at all (unrelated
        # existing invariant); confirms this wiring didn't change that gate.
        services_no_registry = agent_app_module._build_runtime_services(
            definition, binding, team_id="fredlab", access_token="token-1"
        )
        assert services_no_registry.agent_invoker is None


def test_build_runtime_services_uses_persisted_document_source_settings(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Any
) -> None:
    from fred_sdk.contracts.models import AgentTuning, StoredCapabilityConfig
    from pydantic import BaseModel

    class DocumentConfig(BaseModel):
        attachments: bool = True
        team_documents: bool = True

    class Registry:
        def __contains__(self, capability_id: str) -> bool:
            return capability_id == "document_access"

        def capability(self, capability_id: str) -> Any:
            assert capability_id == "document_access"
            return SimpleNamespace(ConfigModel=DocumentConfig)

    definition = _EchoAgent()
    tuning = AgentTuning(
        role=definition.role,
        description=definition.description,
        capability_config={
            "document_access": StoredCapabilityConfig(
                schema_version="0.2.0",
                config={"attachments": True, "team_documents": False},
            )
        },
    )
    binding = BoundRuntimeContext(
        runtime_context=RuntimeContext(
            session_id="s", user_id="alice", team_id="fredlab"
        ),
        portable_context=PortableContext(
            request_id="r",
            correlation_id="c",
            actor="alice",
            tenant="fredlab",
            environment=PortableEnvironment.DEV,
            session_id="s",
            user_id="alice",
            team_id="fredlab",
        ),
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
    )
    app = create_agent_app(
        registry={definition.agent_id: definition}, config=_build_test_config(tmp_path)
    )
    with TestClient(app):
        services = agent_app_module._build_runtime_services(
            definition,
            binding,
            team_id="fredlab",
            tuning=tuning,
            capability_registry=cast(Any, Registry()),
        )

    assert isinstance(services.tool_provider, agent_app_module.FredMcpToolProvider)
    assert services.tool_provider._agent.document_access_config == {
        "attachments": True,
        "team_documents": False,
    }


@pytest.mark.asyncio
async def test_build_runtime_services_binds_scratchpad_to_trusted_conversation_identity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _MemoryFilesystem:
        def __init__(self) -> None:
            self.files: dict[str, bytes] = {}

        async def read(self, path: str) -> bytes:
            try:
                return self.files[path]
            except KeyError as exc:
                raise FileNotFoundError(path) from exc

        async def write(self, path: str, data: bytes | str) -> None:
            self.files[path] = data.encode() if isinstance(data, str) else data

        async def list(self, prefix: str = "") -> list[Any]:
            return []

        async def mkdir(self, path: str) -> None:
            del path

    storage = _MemoryFilesystem()
    runtime_context = FredRuntimeContext(
        RuntimeConfig(
            knowledge_flow_url="http://knowledge-flow.invalid",
            filesystem=cast(Any, storage),
        )
    )
    monkeypatch.setattr(
        "fred_runtime.runtime_context._RUNTIME_CONTEXT", runtime_context
    )

    def _binding(
        *, trusted_session_id: str | None, request_id: str
    ) -> BoundRuntimeContext:
        return BoundRuntimeContext(
            runtime_context=RuntimeContext(session_id=trusted_session_id),
            portable_context=PortableContext(
                request_id=request_id,
                correlation_id=f"correlation-{request_id}",
                actor="alice",
                tenant="fredlab",
                environment=PortableEnvironment.DEV,
                session_id="portable-shadow",
            ),
        )

    definition = _EchoAgent()
    first = agent_app_module._build_runtime_services(
        definition,
        _binding(trusted_session_id="trusted-session", request_id="request-one"),
    ).conversation_filesystem
    fresh_same_session = agent_app_module._build_runtime_services(
        definition,
        _binding(trusted_session_id="trusted-session", request_id="request-two"),
    ).conversation_filesystem
    other_session = agent_app_module._build_runtime_services(
        definition,
        _binding(trusted_session_id="other-session", request_id="request-three"),
    ).conversation_filesystem
    request_fallback = agent_app_module._build_runtime_services(
        definition,
        _binding(trusted_session_id=None, request_id="fallback-request"),
    ).conversation_filesystem
    assert first is not None
    assert fresh_same_session is not None
    assert other_session is not None
    assert request_fallback is not None

    await first.write_text("/notes.md", "shared", origin="system")

    assert await fresh_same_session.read_text("/notes.md", origin="system") == "shared"
    with pytest.raises(ConversationScratchpadFileNotFoundError):
        await other_session.read_text("/notes.md", origin="system")

    await request_fallback.write_text("/fallback.md", "request scoped", origin="system")
    assert storage.files == {
        "conversations/trusted-session/scratchpad/notes.md": b"shared",
        "conversations/fallback-request/scratchpad/fallback.md": b"request scoped",
    }


def test_local_registry_invoker_propagates_trusted_platform_binding_through_a_real_nested_turn(
    monkeypatch, tmp_path
) -> None:
    """
    Merge blocker (Slice 1 review): proves the trusted platform chat binding
    reaches a nested `context.invoke_agent(...)` child through REAL nested
    execution, not merely a constructor assertion.

    `NodeContext.invoke_agent` (fred-runtime graph runtime) does
    nothing more than call `services.agent_invoker.invoke(request)` — this
    test calls that identical seam directly, so it exercises the same code a
    real TeamAgent "route" node runs, all the way through
    `LocalRegistryAgentInvoker.invoke` -> a REAL (non-mocked)
    `_iterate_runtime_event_payloads` call -> `_build_runtime_services` ->
    the child's own capability/tool context. The child's tool reads
    `ctx.binding.platform_chat_model_binding` — the exact field
    `RoutedChatModelFactory.select` reads unconditionally for the `chat`
    capability (`fred_runtime/model_routing/provider.py`) — so capturing it
    here is capturing precisely the input that would drive the child's own
    chat-model selection, not a proxy for it.

    How to use it:
    - run via the default offline `make test` suite in `fred-runtime`
    """
    captured: list[ModelBinding | None] = []

    @tool(
        "test.capture_platform_binding",
        description="Capture the bound platform chat model binding.",
    )
    async def _capture_platform_binding(ctx: ToolContext) -> str:
        captured.append(ctx.binding.platform_chat_model_binding)
        return "captured"

    class _CaptureBindingAgent(ReActAgent):
        agent_id: str = "test.capture_platform_binding_child"
        role: str = "Binding capture probe"
        description: str = "Captures the bound platform chat model binding via a tool."
        system_prompt_template: str = (
            "Use the capture_platform_binding tool, then answer."
        )
        tools = (_capture_platform_binding,)

    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call-nested-binding-1",
                        "name": "capture_platform_binding",
                        "args": {},
                    }
                ],
            ),
            AIMessage(content="Done."),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    child = _CaptureBindingAgent()
    registry: dict[str, ReActAgentDefinition] = {child.agent_id: child}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app):
        # As if resolved by control-plane for THIS managed parent turn —
        # never read from any client-controlled field.
        trusted_binding = ModelBinding.model_validate(
            {
                "provider": "openai",
                "name": "gpt-4o-mini",
                "settings": {"temperature": 0.2},
            }
        )
        parent_binding = BoundRuntimeContext(
            runtime_context=RuntimeContext(
                session_id="s", user_id="alice", team_id="fredlab"
            ),
            portable_context=PortableContext(
                request_id="req-parent",
                correlation_id="corr-parent",
                actor="alice",
                tenant="fredlab",
                environment=PortableEnvironment.DEV,
                session_id="s",
                user_id="alice",
                team_id="fredlab",
            ),
            platform_chat_model_binding=trusted_binding,
        )
        services = agent_app_module._build_runtime_services(
            child,
            parent_binding,
            team_id="fredlab",
            registry=registry,
            access_token="token-parent",
        )
        assert services.agent_invoker is not None

        result = asyncio.run(
            services.agent_invoker.invoke(
                AgentInvocationRequest(
                    agent_id=child.agent_id,
                    message="hello",
                    context=parent_binding.portable_context,
                )
            )
        )

    assert result.is_error is False
    assert captured == [trusted_binding]


def test_local_registry_invoker_child_cannot_replace_binding_via_portable_context() -> (
    None
):
    """
    Isolation (Slice 1 review): `PortableContext` is `extra="forbid"` — there
    is structurally no field on it (or on `AgentInvocationRequest`) a nested
    child, or a compromised parent, could use to carry a DIFFERENT platform
    chat binding into the nested turn. The only channel is the invoker's own
    private `platform_chat_model_binding` attribute, wired exclusively from
    `_build_runtime_services`'s own `BoundRuntimeContext`.

    How to use it:
    - run in the default offline `fred-runtime` test suite
    """
    with pytest.raises(Exception, match="platform_chat_model_binding"):
        PortableContext(
            request_id="req-1",
            correlation_id="corr-1",
            actor="alice",
            tenant="fredlab",
            environment=PortableEnvironment.DEV,
            session_id="s",
            user_id="alice",
            team_id="fredlab",
            platform_chat_model_binding={"provider": "attacker", "name": "forged"},  # pyright: ignore[reportCallIssue]
        )


async def _write_react_v2_checkpoint(
    checkpointer,
    *,
    thread_id: str,
    channel_values: dict[str, Any],
):
    """
    Write one ReAct-V2-shaped checkpoint through the real `FredSqlCheckpointer`
    (the same `aput` production code uses) — a native `interrupt()` leaves only
    a pending write on the `__interrupt__` channel (#2179).

    Always UNNAMESPACED, like production: LangGraph resets `checkpoint_ns` to
    `""` on every root-graph run, so a compiled ReAct agent's checkpoints can
    only ever land there (`test_langgraph_resets_root_checkpoint_namespace`).
    """

    checkpoint = empty_checkpoint()
    checkpoint_id = checkpoint["id"]
    checkpoint["channel_values"] = channel_values
    checkpoint["channel_versions"] = {key: checkpoint_id for key in channel_values}
    return await checkpointer.aput(
        checkpoint_config(thread_id=thread_id),
        checkpoint,
        {"source": "update", "step": 0, "parents": {}},
        dict(checkpoint["channel_versions"]),
    )


async def _write_react_v2_interrupt(
    checkpointer,
    *,
    thread_id: str,
    interrupt_id: str,
    occurrence_id: str | None = None,
    task_id: str = "task-1",
    channel_values: dict[str, Any] | None = None,
):
    """
    Write one ReAct-V2 checkpoint with a pending `"__interrupt__"` write
    carrying `interrupt_id` as LangGraph's own `Interrupt.id` (#2216) — the
    id `_validate_session_checkpoint_access` now requires an exact match
    against before accepting a resume. Mirrors the real production shape
    closely enough for `_pending_react_v2_interrupt_id` to read it back
    (`{"value": ..., "id": ...}`, matching the dict-shaped branch that
    function handles alongside real `Interrupt` dataclass instances).
    """

    stored_config = await _write_react_v2_checkpoint(
        checkpointer,
        thread_id=thread_id,
        channel_values=channel_values or {"messages": []},
    )
    payload = {"question": "proceed?"}
    if occurrence_id is not None:
        payload["occurrence_id"] = occurrence_id
    await checkpointer.aput_writes(
        stored_config,
        [("__interrupt__", {"value": payload, "id": interrupt_id})],
        task_id=task_id,
    )
    return stored_config


async def _hitl_claim_rows(checkpointer) -> list:
    """All rows currently in `checkpoint_hitl_claim`, for asserting a
    setup/pre-invocation failure left no claim behind (#2216)."""
    from sqlalchemy import select

    async with checkpointer.store.begin() as conn:
        return list(
            (await conn.execute(select(checkpointer.hitl_claim_table))).fetchall()
        )


def test_resume_accepts_react_v2_checkpoint_via_pending_interrupt_write(
    monkeypatch, tmp_path
) -> None:
    """
    Regression for #2179: `_validate_session_checkpoint_access` reads the
    thread's latest checkpoint and accepts the resume by finding its pending
    `"__interrupt__"` write whose `Interrupt.id` matches the client-supplied
    `interrupt_id` (#2216 tightened this from "any pending interrupt" to an
    exact id match).

    Written and read through the real `FredSqlCheckpointer` (SQLite), not a
    mock — #2179 flagged the missing coverage as exactly this gap: no test
    exercised a real write-then-read checkpoint round trip.
    """

    async def _fake_iterate_runtime_event_payloads(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        _ = (definition, access_token, team_id, registry, exchange_id)
        yield {"kind": "final", "sequence": 0, "content": "resumed"}

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None

        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id="session-react-v2",
                interrupt_id="xxh3-routing-hash-not-a-real-checkpoint-id",
            )
        )

        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "",
                "session_id": "session-react-v2",
                # LangGraph's Interrupt.id — never a real stored checkpoint
                # id (#2179's root cause) — but exactly the id the pending
                # write above carries (#2216's exact-match requirement).
                "interrupt_id": "xxh3-routing-hash-not-a-real-checkpoint-id",
                "resume_payload": {"choice_id": "proceed"},
                "runtime_context": {"user_id": "alice"},
            },
        )

    assert response.status_code == 200


@pytest.mark.parametrize(
    ("request_occurrence_id", "expected_detail"),
    [
        (None, "occurrence_id does not match"),
        ("call-stale", "occurrence_id does not match"),
    ],
)
def test_resume_rejects_missing_or_stale_occurrence_id(
    monkeypatch,
    request_occurrence_id,
    expected_detail,
) -> None:
    async def _fake_load_checkpoint(checkpointer, *, thread_id, checkpoint_ns=""):
        _ = (checkpointer, thread_id, checkpoint_ns)
        return {"id": "cp-1", "channel_values": {"messages": []}}, [
            (
                "task-1",
                "__interrupt__",
                {
                    "id": "interrupt-shared",
                    "value": {"occurrence_id": "call-current"},
                },
            )
        ]

    monkeypatch.setattr(agent_app_module, "load_checkpoint", _fake_load_checkpoint)
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(checkpointer=object())),
    )
    request = RuntimeExecuteRequest(
        agent_id="rags.sample.echo",
        input="",
        session_id="session-occurrence",
        interrupt_id="interrupt-shared",
        occurrence_id=request_occurrence_id,
        resume_payload={"choice_id": "proceed"},
    )

    with pytest.raises(agent_app_module.HTTPException) as exc:
        asyncio.run(agent_app_module._validate_session_checkpoint_access(request))

    assert exc.value.status_code == 409
    assert expected_detail in exc.value.detail


def test_resume_accepts_matching_occurrence_id(monkeypatch) -> None:
    async def _fake_load_checkpoint(checkpointer, *, thread_id, checkpoint_ns=""):
        _ = (checkpointer, thread_id, checkpoint_ns)
        return {"id": "cp-1", "channel_values": {"messages": []}}, [
            (
                "task-1",
                "__interrupt__",
                {
                    "id": "interrupt-shared",
                    "value": {"occurrence_id": "call-current"},
                },
            )
        ]

    monkeypatch.setattr(agent_app_module, "load_checkpoint", _fake_load_checkpoint)
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(checkpointer=object())),
    )
    request = RuntimeExecuteRequest(
        agent_id="rags.sample.echo",
        input="",
        session_id="session-occurrence",
        interrupt_id="interrupt-shared",
        occurrence_id="call-current",
        resume_payload={"choice_id": "proceed"},
    )

    asyncio.run(agent_app_module._validate_session_checkpoint_access(request))


def test_legacy_sibling_does_not_accept_an_unknown_occurrence(monkeypatch) -> None:
    async def _fake_load_checkpoint(checkpointer, *, thread_id, checkpoint_ns=""):
        _ = (checkpointer, thread_id, checkpoint_ns)
        return {"id": "cp-1", "channel_values": {"messages": []}}, [
            (
                "task-legacy",
                "__interrupt__",
                {"id": "interrupt-shared", "value": {}},
            ),
            (
                "task-current",
                "__interrupt__",
                {
                    "id": "interrupt-shared",
                    "value": {"occurrence_id": "call-current"},
                },
            ),
        ]

    monkeypatch.setattr(agent_app_module, "load_checkpoint", _fake_load_checkpoint)
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(checkpointer=object())),
    )
    request = RuntimeExecuteRequest(
        agent_id="rags.sample.echo",
        input="",
        session_id="session-occurrence",
        interrupt_id="interrupt-shared",
        occurrence_id="call-unknown",
        resume_payload={"choice_id": "proceed"},
    )

    with pytest.raises(agent_app_module.HTTPException) as exc:
        asyncio.run(agent_app_module._validate_session_checkpoint_access(request))

    assert exc.value.status_code == 409
    assert "occurrence_id does not match" in exc.value.detail


def test_resume_rejects_react_v2_checkpoint_without_pending_interrupt(
    monkeypatch, tmp_path
) -> None:
    """
    The mirror-negative of the acceptance test above: a ReAct V2 checkpoint
    with no pending `"__interrupt__"` write (turn simply finished, nothing
    waiting for approval) must still 409 — a checkpoint that exists is not
    a checkpoint that is waiting.
    """

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None

        asyncio.run(
            _write_react_v2_checkpoint(
                checkpointer,
                thread_id="session-react-v2-done",
                channel_values={"messages": []},
            )
        )

        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "",
                "session_id": "session-react-v2-done",
                "interrupt_id": "xxh3-routing-hash-not-a-real-checkpoint-id",
                "resume_payload": {"choice_id": "proceed"},
                "runtime_context": {"user_id": "alice"},
            },
        )

    assert response.status_code == 409
    assert response.json()["detail"] == "checkpoint is not waiting for resume."


def test_react_v2_interrupt_channel_constant_matches_langgraph() -> None:
    """
    Pins `agent_app._REACT_V2_INTERRUPT_CHANNEL` against LangGraph's own
    value. Hardcoded rather than imported in production code because the
    public `langgraph.constants.INTERRUPT` is itself deprecated ("removed in
    V2.0") — this test is the tripwire: if a LangGraph upgrade changes or
    removes that value, this fails loudly instead of silently reopening
    #2179.
    """

    import warnings

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        from langgraph.constants import INTERRUPT

    assert agent_app_module._REACT_V2_INTERRUPT_CHANNEL == INTERRUPT


def test_resume_builds_react_input_without_raising(monkeypatch, tmp_path) -> None:
    """
    Regression for the bug found immediately behind #2179's checkpoint fix
    (live-tested manually): `_iterate_runtime_event_payloads` builds
    `ReActInput(messages=())` unconditionally on a HITL resume
    (`agent_app.py`, "messages are ignored by the codec"), but
    `ReActInput.validate_messages` (`react_contract.py`) rejects an empty
    tuple — every ReAct V2 resume crashed with `ReActInput.messages must
    contain at least one message` the instant #2179's checkpoint 409 was
    fixed and this line became reachable for the first time. Fixed by
    bypassing validation with `model_construct` on resume, mirroring the
    Graph-agent branch just above it, which already did this.

    Uses a fake `AgentRuntime`/`Executor` (not a fake chat model) so this
    exercises the exact `react_input` object `_iterate_runtime_event_payloads`
    builds and passes to `executor.stream(...)`, without depending on
    LangGraph's own interrupt/resume mechanics.
    """

    from fred_sdk.contracts.react_contract import ReActInput, ReActOutput
    from fred_sdk.contracts.runtime import AgentRuntime, Executor, FinalRuntimeEvent

    seen: dict[str, object] = {}

    class _RecordingExecutor(Executor[ReActInput, ReActOutput]):
        async def invoke(self, input_model, config):  # noqa: ANN001
            raise NotImplementedError

        async def stream(self, input_model, config):  # noqa: ANN001
            seen["messages"] = input_model.messages
            yield FinalRuntimeEvent(content="resumed")

    class _FakeReActRuntime(
        AgentRuntime[ReActAgentDefinition, ReActInput, ReActOutput]
    ):
        def __init__(self, *, definition, services, capability_block=None):
            super().__init__(definition=definition, services=services)
            _ = capability_block

        async def build_executor(self, binding: BoundRuntimeContext):
            return _RecordingExecutor()

    monkeypatch.setattr(agent_app_module, "ReActRuntime", _FakeReActRuntime)
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None

        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id="session-react-input-resume",
                interrupt_id="xxh3-routing-hash-not-a-real-checkpoint-id",
            )
        )

        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "",
                "session_id": "session-react-input-resume",
                "interrupt_id": "xxh3-routing-hash-not-a-real-checkpoint-id",
                "resume_payload": {"choice_id": "proceed"},
                "runtime_context": {"user_id": "alice"},
            },
        )

    assert response.status_code == 200
    assert seen["messages"] == ()


@pytest.mark.asyncio
async def test_resolve_exchange_id_reuses_previous_on_resume() -> None:
    """
    A HITL resume must reuse the interrupted turn's exchange_id, not mint a
    fresh one — otherwise the pre-pause tool_call and the post-resume
    tool_result carry different exchange_ids, and the chat UI's per-exchange
    grouping (`toThreadMessages.ts`) can never reunite them: the trace step
    stays "in progress" forever even though the tool result did arrive
    (found via manual live testing of the #2179 fix).
    """

    class _FakeHistory:
        async def latest_exchange_id(self, session_id: str) -> str | None:
            assert session_id == "s1"
            return "exchange-42"

    resolved = await agent_app_module._resolve_exchange_id(
        resume_payload={"choice_id": "proceed"},
        session_id="s1",
        history_store=cast(HistoryStorePort, _FakeHistory()),
    )

    assert resolved == "exchange-42"


@pytest.mark.asyncio
async def test_resolve_exchange_id_does_not_query_history_for_a_normal_turn() -> None:
    """A normal (non-resume) turn always mints a fresh exchange_id and must
    not pay for a history lookup it doesn't need."""

    class _FailingHistory:
        async def latest_exchange_id(self, session_id: str) -> str | None:
            raise AssertionError("must not be queried for a normal turn")

    resolved = await agent_app_module._resolve_exchange_id(
        resume_payload=None,
        session_id="s1",
        history_store=cast(HistoryStorePort, _FailingHistory()),
    )

    assert resolved


@pytest.mark.asyncio
async def test_resolve_exchange_id_falls_back_when_nothing_persisted_yet() -> None:
    """Defensive fallback: a resume against a session with no persisted
    history yet (should not happen in practice) still gets a usable id
    instead of `None` reaching the runtime."""

    class _EmptyHistory:
        async def latest_exchange_id(self, session_id: str) -> str | None:
            return None

    resolved = await agent_app_module._resolve_exchange_id(
        resume_payload={"choice_id": "proceed"},
        session_id="s1",
        history_store=cast(HistoryStorePort, _EmptyHistory()),
    )

    assert resolved


def test_resume_reuses_exchange_id_from_the_interrupted_turn(
    monkeypatch, tmp_path
) -> None:
    """
    End-to-end proof through the real SQL history store: the first (pausing)
    call and the resume that completes it must persist under the SAME
    exchange_id.
    """

    call_count = 0

    async def _fake_iterate_runtime_event_payloads(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        nonlocal call_count
        call_count += 1
        _ = (definition, access_token, team_id, registry)
        yield {"kind": "final", "sequence": 0, "content": f"turn-{call_count}"}

    monkeypatch.setattr(
        agent_app_module,
        "_iterate_runtime_event_payloads",
        _fake_iterate_runtime_event_payloads,
    )
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None

        first = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "hello",
                "session_id": "session-exchange-continuity",
                "runtime_context": {"user_id": "alice"},
            },
        )
        assert first.status_code == 200

        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id="session-exchange-continuity",
                interrupt_id="xxh3-routing-hash-not-a-real-checkpoint-id",
            )
        )

        resume = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "",
                "session_id": "session-exchange-continuity",
                "interrupt_id": "xxh3-routing-hash-not-a-real-checkpoint-id",
                "resume_payload": {"choice_id": "proceed"},
                "runtime_context": {"user_id": "alice"},
            },
        )
        assert resume.status_code == 200

        history_store = get_runtime_context().config.history_store
        assert history_store is not None
        rows = asyncio.run(history_store.get("session-exchange-continuity"))

    exchange_ids = {row.exchange_id for row in rows}
    assert len(exchange_ids) == 1, (
        f"expected one shared exchange_id across the interrupted turn and its "
        f"resume, got {exchange_ids}"
    )


# ---------------------------------------------------------------------------
# #2216 P1 — HITL resume bound to a unique interrupt occurrence
# ---------------------------------------------------------------------------


def _make_counting_fake_iterate():
    """
    Shared fake `_iterate_runtime_event_payloads` for tests that only
    exercise the READ-ONLY early gate (`_validate_session_checkpoint_access`
    — the interrupt_id exact-match check): records every call's
    `interrupt_id` so a test can assert exactly which (and how many)
    resumes reached the runtime — a request rejected by that gate never
    reaches this function at all.

    Do NOT use this for tests that need the durable single-use CLAIM to be
    exercised (replay-after-success, concurrent duplicates): the claim is
    acquired deep inside the real `_iterate_runtime_event_payloads`, so
    faking that whole function out bypasses it entirely. Use
    `_make_counting_react_runtime` instead for those — it fakes only
    `ReActRuntime`/`Executor`, leaving the real claim code path intact.
    """

    calls: list[str | None] = []

    async def _fake(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        _ = (definition, access_token, team_id, registry, exchange_id)
        calls.append(request.interrupt_id)
        yield {"kind": "final", "sequence": 0, "content": f"turn-{len(calls)}"}

    return _fake, calls


def _make_counting_react_runtime():
    """
    Controllable `ReActRuntime`/`Executor` double that lets the REAL claim
    acquisition code in `_iterate_runtime_event_payloads` run (unlike
    `_make_counting_fake_iterate`, which bypasses that whole function).
    `calls` records one entry per actual `executor.stream(...)` — the real
    proof that a rejected or duplicate resume never executes the tool loop.
    """

    from fred_sdk.contracts.react_contract import ReActInput, ReActOutput
    from fred_sdk.contracts.runtime import AgentRuntime, Executor, FinalRuntimeEvent

    calls: list[int] = []

    class _RecordingExecutor(Executor[ReActInput, ReActOutput]):
        async def invoke(self, input_model, config):  # noqa: ANN001
            raise NotImplementedError

        async def stream(self, input_model, config):  # noqa: ANN001
            calls.append(len(calls) + 1)
            yield FinalRuntimeEvent(content=f"resumed-{len(calls)}")

    class _RecordingReActRuntime(
        AgentRuntime[ReActAgentDefinition, ReActInput, ReActOutput]
    ):
        def __init__(self, *, definition, services, capability_block=None):
            super().__init__(definition=definition, services=services)
            _ = capability_block

        async def build_executor(self, binding: BoundRuntimeContext):
            return _RecordingExecutor()

    return _RecordingReActRuntime, calls


def test_resume_stale_response_cannot_approve_a_later_interrupt(
    monkeypatch, tmp_path
) -> None:
    """
    #2216 P1 — the sequential stale-response attack:
    1. interrupt A is pending and gets resumed with its own id.
    2. the thread later reaches interrupt B — a DIFFERENT id.
    3. a delayed/duplicated response carrying A's stale id must be rejected
       (409) without ever reaching the runtime — B stays pending.
    4. resuming with B's own id succeeds and reaches the runtime exactly
       once.
    """

    fake_iterate, calls = _make_counting_fake_iterate()
    monkeypatch.setattr(
        agent_app_module, "_iterate_runtime_event_payloads", fake_iterate
    )
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    session_id = "session-stale-attack"

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None

        # 1. interrupt A is pending; resume it with its own id.
        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id=session_id,
                interrupt_id="interrupt-a",
            )
        )
        resume_a = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "",
                "session_id": session_id,
                "interrupt_id": "interrupt-a",
                "resume_payload": {"choice_id": "proceed"},
                "runtime_context": {"user_id": "alice"},
            },
        )
        assert resume_a.status_code == 200
        assert calls == ["interrupt-a"]

        # 2. the thread later reaches interrupt B — a different id.
        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id=session_id,
                interrupt_id="interrupt-b",
            )
        )
        assert "interrupt-a" != "interrupt-b"

        # 3. a stale/duplicated response for A must be rejected — and must
        # never reach the runtime (B's tool has not executed).
        stale_resume = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "",
                "session_id": session_id,
                "interrupt_id": "interrupt-a",
                "resume_payload": {"choice_id": "proceed"},
                "runtime_context": {"user_id": "alice"},
            },
        )
        assert stale_resume.status_code == 409
        assert stale_resume.json()["detail"] == (
            "interrupt_id does not match the pending HITL request for this session."
        )
        assert calls == ["interrupt-a"]  # unchanged — B never executed

        # 4. resuming with B's own id succeeds, exactly once.
        resume_b = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "",
                "session_id": session_id,
                "interrupt_id": "interrupt-b",
                "resume_payload": {"choice_id": "proceed"},
                "runtime_context": {"user_id": "alice"},
            },
        )
        assert resume_b.status_code == 200
        assert calls == ["interrupt-a", "interrupt-b"]


def _assert_hitl_already_resumed(message: str | None) -> None:
    """The rejected duplicate reads as itself, and stays traceable to a log line.

    Both halves matter: the sentence tells the user to stop retrying rather
    than to open a ticket, and the reference is what support correlates — a
    specific sentence does not exempt the turn from being traceable.
    """

    assert message is not None
    sentence, _, reference = message.partition("Reference: ")
    assert sentence == "This HITL request is already being resumed. "
    assert len(reference) == 32


def test_resume_replay_after_success_does_not_execute_again(
    monkeypatch, tmp_path
) -> None:
    """
    #2216 P1 — once an interrupt occurrence has been resumed successfully,
    replaying the SAME response (same interrupt_id) must not execute the
    tool a second time.

    The interrupt_id match check alone would NOT catch this: nothing in
    this fake advances the underlying checkpoint, so the replay still
    matches the (unchanged) pending interrupt at the early, read-only gate.
    It is the durable single-use CLAIM — acquired deep inside
    `_iterate_runtime_event_payloads`, immediately before invocation — that
    actually rejects it. That is also why the replay surfaces as a
    `RuntimeErrorEvent` (HTTP 200, kind="execution_error") rather than a
    clean 409: by the time the claim step runs, the streaming endpoint's
    response has already started (see `_claim_hitl_resume_before_invocation`'s
    docstring). Uses `_make_counting_react_runtime`, NOT
    `_make_counting_fake_iterate`, specifically so the real claim code path
    is exercised instead of bypassed.
    """

    RecordingReActRuntime, calls = _make_counting_react_runtime()
    monkeypatch.setattr(agent_app_module, "ReActRuntime", RecordingReActRuntime)
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    session_id = "session-replay"

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None
        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id=session_id,
                interrupt_id="interrupt-a",
            )
        )
        payload = {
            "agent_id": "rags.sample.echo",
            "input": "",
            "session_id": session_id,
            "interrupt_id": "interrupt-a",
            "resume_payload": {"choice_id": "proceed"},
            "runtime_context": {"user_id": "alice"},
        }

        first = client.post("/pod/v1/agents/execute", json=payload)
        assert first.status_code == 200
        assert first.json().get("kind") == "final"
        assert calls == [1]

        replay = client.post("/pod/v1/agents/execute", json=payload)

    assert replay.status_code == 200
    assert replay.json().get("kind") == "execution_error"
    _assert_hitl_already_resumed(replay.json().get("message"))
    assert calls == [1]  # unchanged — no second execution


@pytest.mark.parametrize(
    "interrupt_id",
    [
        pytest.param(None, id="missing"),
        pytest.param("", id="empty"),
        pytest.param("not-a-real-interrupt-id", id="malformed"),
        pytest.param("a" * 32, id="unknown-but-well-formed"),
    ],
)
def test_resume_rejects_non_matching_interrupt_id_variants(
    monkeypatch, tmp_path, interrupt_id
) -> None:
    """
    #2216 P1 fail-closed matrix: missing, empty, malformed, or simply
    unknown `interrupt_id` values must all be rejected the same way as a
    genuinely stale one — never treated as "some interrupt is pending, so
    let it through" (the pre-#2216 behavior).
    """

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    session_id = "session-invalid-input"

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None
        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id=session_id,
                interrupt_id="interrupt-real",
            )
        )

        body: dict[str, Any] = {
            "agent_id": "rags.sample.echo",
            "input": "",
            "session_id": session_id,
            "resume_payload": {"choice_id": "proceed"},
            "runtime_context": {"user_id": "alice"},
        }
        if interrupt_id is not None:
            body["interrupt_id"] = interrupt_id

        response = client.post("/pod/v1/agents/execute", json=body)

    assert response.status_code == 409
    assert response.json()["detail"] == (
        "interrupt_id does not match the pending HITL request for this session."
    )


def test_resume_rejects_token_belonging_to_another_thread(
    monkeypatch, tmp_path
) -> None:
    """A token that is genuinely valid — but for a DIFFERENT thread's
    pending interrupt — must not resume this thread's own pending
    interrupt."""

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None
        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id="session-thread-a",
                interrupt_id="interrupt-a",
            )
        )
        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id="session-thread-b",
                interrupt_id="interrupt-b",
            )
        )

        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "",
                "session_id": "session-thread-a",
                "interrupt_id": "interrupt-b",  # belongs to thread B, not A
                "resume_payload": {"choice_id": "proceed"},
                "runtime_context": {"user_id": "alice"},
            },
        )

    assert response.status_code == 409
    assert response.json()["detail"] == (
        "interrupt_id does not match the pending HITL request for this session."
    )


@pytest.mark.asyncio
async def test_concurrent_duplicate_resumes_have_exactly_one_winner(
    monkeypatch, tmp_path
) -> None:
    """
    #2216 P1 — two simultaneous resume requests for the SAME pending
    interrupt: the atomic claim (`_claim_hitl_resume_before_invocation`,
    which `_iterate_runtime_event_payloads` calls immediately before
    invoking the graph) must let exactly one through and reject every
    other one, deterministically (first writer wins), never both.
    """

    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    with TestClient(app):
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None
        await _write_react_v2_interrupt(
            checkpointer,
            thread_id="session-concurrent",
            interrupt_id="interrupt-a",
        )

        async def _attempt():
            try:
                claim = await agent_app_module._claim_hitl_resume_before_invocation(
                    session_id="session-concurrent",
                    checkpoint_ns="",
                    interrupt_id="interrupt-a",
                )
                return "ok" if claim is not None else "none"
            except RuntimeError:
                return "rejected"

        results = await asyncio.gather(*[_attempt() for _ in range(5)])

    assert results.count("ok") == 1
    assert results.count("rejected") == 4


@pytest.mark.asyncio
async def test_concurrent_duplicate_resumes_execute_the_tool_at_most_once(
    monkeypatch, tmp_path
) -> None:
    """
    #2216 — end to end through the real HTTP surface, not just the claim
    primitive: two GENUINELY concurrent `/agents/execute` requests
    resuming the SAME pending interrupt must result in
    `executor.stream(...)` — the tool loop itself — running at most once.

    Uses `httpx.AsyncClient` over `ASGITransport` (real concurrent
    coroutines racing the same running app), not two `TestClient` calls
    (synchronous, cannot overlap) and not two separate `create_agent_app`
    instances (`get_runtime_context()` is a single process-wide global —
    see `test_concurrent_claims_across_separate_checkpointer_instances_have_one_winner`
    in `test_sql_checkpointer_hitl_claim.py` for the cross-replica proof at
    the layer that constraint actually allows testing).
    """

    RecordingReActRuntime, calls = _make_counting_react_runtime()
    monkeypatch.setattr(agent_app_module, "ReActRuntime", RecordingReActRuntime)
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    session_id = "session-dup-http-concurrent"

    with TestClient(app):
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None
        await _write_react_v2_interrupt(
            checkpointer,
            thread_id=session_id,
            interrupt_id="interrupt-a",
        )

        payload = {
            "agent_id": "rags.sample.echo",
            "input": "",
            "session_id": session_id,
            "interrupt_id": "interrupt-a",
            "resume_payload": {"choice_id": "proceed"},
            "runtime_context": {"user_id": "alice"},
        }

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as async_client:
            responses = await asyncio.gather(
                async_client.post("/pod/v1/agents/execute", json=payload),
                async_client.post("/pod/v1/agents/execute", json=payload),
            )

    kinds = sorted(r.json().get("kind") for r in responses)
    assert [r.status_code for r in responses] == [200, 200]
    assert kinds == ["execution_error", "final"]
    assert calls == [1]  # the tool loop ran exactly once


def test_resume_runtime_setup_failure_leaves_no_claim_and_retry_succeeds(
    monkeypatch, tmp_path
) -> None:
    """
    #2216 — a runtime construction failure happens BEFORE the claim is ever
    acquired (the claim is acquired as late as possible, immediately
    before `executor.stream(...)` — see
    `_claim_hitl_resume_before_invocation`'s docstring and
    `_validate_session_checkpoint_access`'s read-only guarantee). A setup
    failure must therefore leave no claim row behind at all, so an
    immediate retry (once the failure condition clears) succeeds without
    waiting out any TTL.
    """

    from fred_sdk.contracts.react_contract import ReActInput, ReActOutput
    from fred_sdk.contracts.runtime import AgentRuntime, Executor, FinalRuntimeEvent

    attempt = 0

    class _FlakyReActRuntime(
        AgentRuntime[ReActAgentDefinition, ReActInput, ReActOutput]
    ):
        def __init__(self, *, definition, services, capability_block=None):
            super().__init__(definition=definition, services=services)
            _ = capability_block

        async def build_executor(self, binding: BoundRuntimeContext):
            nonlocal attempt
            attempt += 1
            if attempt == 1:
                raise RuntimeError("forced setup failure")

            class _RecordingExecutor(Executor[ReActInput, ReActOutput]):
                async def invoke(self, input_model, config):  # noqa: ANN001
                    raise NotImplementedError

                async def stream(self, input_model, config):  # noqa: ANN001
                    yield FinalRuntimeEvent(content="resumed")

            return _RecordingExecutor()

    monkeypatch.setattr(agent_app_module, "ReActRuntime", _FlakyReActRuntime)
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    session_id = "session-setup-failure"

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None
        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id=session_id,
                interrupt_id="interrupt-a",
            )
        )
        payload = {
            "agent_id": "rags.sample.echo",
            "input": "",
            "session_id": session_id,
            "interrupt_id": "interrupt-a",
            "resume_payload": {"choice_id": "proceed"},
            "runtime_context": {"user_id": "alice"},
        }

        first = client.post("/pod/v1/agents/execute", json=payload)
        # The runtime construction failure surfaces as a RuntimeErrorEvent
        # payload (see `_iterate_runtime_event_payloads`'s outer except), not
        # an HTTP error — the terminal-payload contract for a mid-turn
        # failure on the non-streaming endpoint.
        assert first.status_code == 200
        assert first.json().get("kind") == "execution_error"

        claim_rows = asyncio.run(_hitl_claim_rows(checkpointer))
        assert claim_rows == []  # setup failed before any claim was acquired

        retry = client.post("/pod/v1/agents/execute", json=payload)

    assert retry.status_code == 200
    assert retry.json().get("kind") == "final"
    assert attempt == 2


def test_resume_start_failure_releases_the_claim_for_a_retry(
    monkeypatch, tmp_path
) -> None:
    """
    #2216 — if `astart_hitl_resume` itself fails (a transient DB error)
    while the caller still legitimately holds 'claimed' status,
    `_claim_hitl_resume_before_invocation` releases the row so a retry
    does not have to wait out the TTL. Forces the failure by monkeypatching
    `FredSqlCheckpointer.astart_hitl_resume` to raise exactly once.
    """

    RecordingReActRuntime, calls = _make_counting_react_runtime()
    monkeypatch.setattr(agent_app_module, "ReActRuntime", RecordingReActRuntime)
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    real_astart = agent_app_module.FredSqlCheckpointer.astart_hitl_resume
    attempts = 0

    async def _flaky_astart(self, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("forced transient DB failure")
        return await real_astart(self, **kwargs)

    monkeypatch.setattr(
        agent_app_module.FredSqlCheckpointer, "astart_hitl_resume", _flaky_astart
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    session_id = "session-start-failure"

    with TestClient(app) as client:
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None
        asyncio.run(
            _write_react_v2_interrupt(
                checkpointer,
                thread_id=session_id,
                interrupt_id="interrupt-a",
            )
        )
        payload = {
            "agent_id": "rags.sample.echo",
            "input": "",
            "session_id": session_id,
            "interrupt_id": "interrupt-a",
            "resume_payload": {"choice_id": "proceed"},
            "runtime_context": {"user_id": "alice"},
        }

        first = client.post("/pod/v1/agents/execute", json=payload)
        assert first.status_code == 200
        assert first.json().get("kind") == "execution_error"
        assert calls == []  # never reached executor.stream(...)

        claim_rows = asyncio.run(_hitl_claim_rows(checkpointer))
        assert claim_rows == []  # released, not left stranded

        retry = client.post("/pod/v1/agents/execute", json=payload)

    assert retry.status_code == 200
    assert retry.json().get("kind") == "final"
    assert calls == [1]
    assert attempts == 2


@pytest.mark.asyncio
async def test_cancellation_after_start_leaves_the_claim_stuck_not_released(
    monkeypatch, tmp_path
) -> None:
    """
    #2216 item 3 — a cancelled turn (task cancellation, an SSE/browser
    disconnect, or the frontend's `AbortController` firing) after the claim
    reaches 'started' but before the turn finishes must NOT release or
    steal the claim. This is the documented, deliberate safety-first
    limitation (see `FredSqlCheckpointer.aclaim_hitl_resume`'s "Explicitly
    NOT guaranteed" section): a 'started' row has no automatic recovery —
    the occurrence stays permanently claimed until an operator purges the
    thread. Proves both halves of that limitation directly:
    (a) the claim row is still 'started', completely unchanged, after
    cancellation, and
    (b) a duplicate resume attempt for the same occurrence cannot enter the
    executor while that claim is held.

    `/agents/execute` consumes `_iterate_runtime_event_payloads` with a
    plain `[payload async for payload in ...]` in the SAME task as the ASGI
    request handling (no shielding, no background task) — so cancelling
    the outer coroutine that's `await`ing the HTTP call (exactly what
    happens when `httpx.ASGITransport` runs the app in-process) delivers a
    real `asyncio.CancelledError` at whatever point the generator is
    currently suspended, which is the same mechanism a real client
    disconnect or `AbortController` ultimately triggers server-side.
    """

    from fred_sdk.contracts.react_contract import ReActInput, ReActOutput
    from fred_sdk.contracts.runtime import AgentRuntime, Executor, FinalRuntimeEvent

    calls: list[int] = []
    started_running = asyncio.Event()

    class _HangingExecutor(Executor[ReActInput, ReActOutput]):
        async def invoke(self, input_model, config):  # noqa: ANN001
            raise NotImplementedError

        async def stream(self, input_model, config):  # noqa: ANN001
            calls.append(len(calls) + 1)
            started_running.set()
            # Never set — blocks forever, simulating a genuinely in-flight
            # invocation. The claim is already 'started' by the time this
            # runs (`_iterate_runtime_event_payloads` acquires it BEFORE
            # entering `executor.stream(...)`).
            await asyncio.Event().wait()
            yield FinalRuntimeEvent(content="unreachable")  # pragma: no cover

    class _HangingReActRuntime(
        AgentRuntime[ReActAgentDefinition, ReActInput, ReActOutput]
    ):
        def __init__(self, *, definition, services, capability_block=None):
            super().__init__(definition=definition, services=services)
            _ = capability_block

        async def build_executor(self, binding: BoundRuntimeContext):
            return _HangingExecutor()

    monkeypatch.setattr(agent_app_module, "ReActRuntime", _HangingReActRuntime)
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))
    session_id = "session-cancel-mid-invocation"

    with TestClient(app):
        checkpointer = get_runtime_context().config.checkpointer
        assert checkpointer is not None
        await _write_react_v2_interrupt(
            checkpointer,
            thread_id=session_id,
            interrupt_id="interrupt-a",
        )
        payload = {
            "agent_id": "rags.sample.echo",
            "input": "",
            "session_id": session_id,
            "interrupt_id": "interrupt-a",
            "resume_payload": {"choice_id": "proceed"},
            "runtime_context": {"user_id": "alice"},
        }

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as async_client:
            request_task = asyncio.ensure_future(
                async_client.post("/pod/v1/agents/execute", json=payload)
            )
            await asyncio.wait_for(started_running.wait(), timeout=5.0)

            request_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await request_task

            assert calls == [1]  # the executor started exactly once

            claim_rows = await _hitl_claim_rows(checkpointer)
            assert len(claim_rows) == 1
            assert claim_rows[0].status == "started"  # not released, not consumed

            # A duplicate resume attempt must not enter the executor while
            # the claim from the cancelled attempt is still held.
            duplicate = await async_client.post("/pod/v1/agents/execute", json=payload)

    assert duplicate.status_code == 200
    assert duplicate.json().get("kind") == "execution_error"
    _assert_hitl_already_resumed(duplicate.json().get("message"))
    assert calls == [1]  # the duplicate never reached the executor

    # The claim is still 'started', exactly as it was right after
    # cancellation — nothing about a rejected duplicate attempt changes it.
    claim_rows = await _hitl_claim_rows(checkpointer)
    assert len(claim_rows) == 1
    assert claim_rows[0].status == "started"


def test_normal_react_turn_without_resume_is_unaffected(monkeypatch, tmp_path) -> None:
    """#2216 non-regression: a plain ReAct turn with no interrupt at all
    must complete normally — the new checkpoint/claim logic is only reached
    when `resume_payload` is set."""

    fake_iterate, calls = _make_counting_fake_iterate()
    monkeypatch.setattr(
        agent_app_module, "_iterate_runtime_event_payloads", fake_iterate
    )
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_id": "rags.sample.echo",
                "input": "hello",
                "session_id": "session-normal-turn",
                "runtime_context": {"user_id": "alice"},
            },
        )

    assert response.status_code == 200
    assert calls == [None]


@pytest.mark.asyncio
async def test_normal_turn_does_not_query_the_checkpointer(monkeypatch) -> None:
    """#2216 non-regression: `_validate_session_checkpoint_access` must
    return immediately (no checkpointer lookup at all) for a turn that sets
    no `resume_payload` — matching the existing
    fast-path contract this function has always had."""

    def _boom():
        raise AssertionError(
            "a normal turn must not touch get_runtime_context() at all"
        )

    request = RuntimeExecuteRequest(
        agent_id="rags.sample.echo",
        input="hello",
        session_id="session-normal-fastpath",
        runtime_context=RuntimeContext(user_id="alice"),
    )

    monkeypatch.setattr(agent_app_module, "get_runtime_context", _boom)
    await agent_app_module._validate_session_checkpoint_access(request)


def test_execute_rejects_managed_request_without_team_before_resolution(
    monkeypatch, tmp_path
) -> None:
    async def _unexpected_resolution(**kwargs):
        raise AssertionError("invalid managed request reached instance resolution")

    monkeypatch.setattr(
        agent_app_module, "_resolve_agent_instance", _unexpected_resolution
    )
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )
    definition = _EchoAgent()
    registry: dict[str, ReActAgentDefinition] = {definition.agent_id: definition}
    app = create_agent_app(registry=registry, config=_build_test_config(tmp_path))

    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute",
            json={
                "agent_instance_id": "instance-without-team",
                "input": "hello",
                "runtime_context": {"user_id": "alice"},
            },
        )

    assert response.status_code == 422


def test_no_security_resolves_personal_team_before_iterate(
    monkeypatch, tmp_path
) -> None:
    """
    _stream must resolve team_id to "personal" and pass it to
    _iterate_runtime_event_payloads when security is disabled and the caller
    omits team_id.

    Why this exists:
    - the resolution happens in _stream(), before calling _iterate; this test
      catches any regression where KPIs and history would receive team_id=None
    - the fake _iterate captures the team_id it was called with so we can assert
      without running a real agent

    How to use it:
    - pytest tests/test_agent_app.py::test_no_security_resolves_personal_team_before_iterate
    """

    captured: dict[str, object] = {}

    async def _fake_iterate(
        definition,
        request,
        access_token=None,
        *,
        team_id=None,
        registry=None,
        exchange_id=None,
        **_kwargs,
    ):
        captured["team_id"] = team_id
        yield {"kind": "final", "sequence": 0, "content": "ok"}

    monkeypatch.setattr(
        agent_app_module, "_iterate_runtime_event_payloads", _fake_iterate
    )
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _EchoAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition},
        config=_build_test_config(tmp_path),  # security.user.enabled=False
    )

    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute/stream",
            # no team_id — _stream() must default to "personal"
            json={"agent_id": "rags.sample.echo", "input": "hello"},
        )

    assert response.status_code == 200
    assert captured["team_id"] == "personal"


def test_no_security_resolves_personal_team_in_portable_context(
    monkeypatch, tmp_path
) -> None:
    """
    When security is disabled and no team_id is provided, the agent's
    PortableContext must carry team_id="personal".

    Why this exists:
    - validates the full default chain end-to-end:
      no team_id in request → _iterate applies "personal" → PortableContext carries it
    - uses the _demo_team_scope authored tool as an observable side-effect
      (same pattern as test_create_agent_app_executes_managed_agent_instances)

    How to use it:
    - pytest tests/test_agent_app.py::test_no_security_resolves_personal_team_in_portable_context
    """

    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "name": "demo_team_scope",
                        "args": {},
                        "id": "call-team",
                        "type": "tool_call",
                    }
                ],
            ),
            AIMessage(content="team:personal"),
        ]
    )
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(model),
    )

    definition = _TeamScopeAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition},
        config=_build_test_config(tmp_path),
    )

    with TestClient(app) as client:
        response = client.post(
            "/pod/v1/agents/execute/stream",
            json={
                "agent_id": "sentinel.react.v2",
                "input": "what team?",
                # no team_id provided
            },
        )

    assert response.status_code == 200
    lines = [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    tool_results = [e for e in lines if e.get("kind") == "tool_result"]
    assert any("team:personal" in e.get("content", "") for e in tool_results), (
        f"Expected team:personal in tool_result events, got: {tool_results}"
    )


def test_apply_runtime_tuning_applies_system_prompt_from_values() -> None:
    """
    Ensure _apply_runtime_tuning writes prompts.system into system_prompt_template.

    Why this exists:
    - control-plane stores user-set field values in AgentTuning.values; the
      runtime must apply them at execution time, not silently drop them

    How to use it:
    - run in the default offline fred-runtime test suite

    Example:
    - `pytest tests/test_agent_app.py::test_apply_runtime_tuning_applies_system_prompt_from_values -q`
    """
    from fred_runtime.app.agent_app import _apply_runtime_tuning
    from fred_sdk.contracts.models import AgentTuning

    definition = _EchoAgent()
    assert (
        definition.system_prompt_template
        == "Use the demo_echo tool, then answer briefly."
    )

    tuning = AgentTuning(
        role=definition.role,
        description=definition.description,
        values={"prompts.system": "Custom override prompt."},
    )
    result = cast(_EchoAgent, _apply_runtime_tuning(definition, tuning))
    assert result.system_prompt_template == "Custom override prompt."
    assert result.policy().system_prompt_template == "Custom override prompt."


def test_apply_runtime_tuning_ignores_blank_system_prompt() -> None:
    """
    Ensure _apply_runtime_tuning does not override when prompts.system is blank.

    Why this exists:
    - an empty or whitespace-only value means "use the agent default"; the
      control-plane UI stores an empty string when the field is cleared

    How to use it:
    - run in the default offline fred-runtime test suite
    """
    from fred_runtime.app.agent_app import _apply_runtime_tuning
    from fred_sdk.contracts.models import AgentTuning

    definition = _EchoAgent()
    original = definition.system_prompt_template

    for blank in ("", "   "):
        tuning = AgentTuning(
            role=definition.role,
            description=definition.description,
            values={"prompts.system": blank},
        )
        result = cast(_EchoAgent, _apply_runtime_tuning(definition, tuning))
        assert result.system_prompt_template == original, (
            f"blank {blank!r} should not override"
        )


def test_apply_runtime_tuning_treats_empty_mcp_selection_as_activate_none(
    offline_runtime_context,
) -> None:
    """
    Ensure _apply_runtime_tuning distinguishes None from [] for MCP activation.

    Why this exists:
    - #1978 retired the MCP tuning trio: MCP servers are now selected through
      plain server-id entries in `selected_capability_ids` (#1988 dropped the
      `mcp:` id prefix — the capability id IS the catalog server id), but the
      tri-state semantics survive the migration — None=inherited template
      default (all of `definition.default_mcp_servers`), []=activate none, a
      non-empty list of server ids=exact subset
    - runtime execution must therefore not collapse an explicit empty
      selection back to "all tools"

    How to use it:
    - run in the default offline fred-runtime test suite

    Example:
    - `pytest tests/test_agent_app.py::test_apply_runtime_tuning_treats_empty_mcp_selection_as_activate_none -q`
    """
    from fred_runtime.app.agent_app import _apply_runtime_tuning
    from fred_sdk.contracts.models import AgentTuning, MCPServerRef

    definition = _EchoAgent().model_copy(
        update={
            "default_mcp_servers": (
                MCPServerRef(id="mcp-search"),
                MCPServerRef(id="mcp-storage"),
            )
        }
    )

    inherited = cast(
        _EchoAgent,
        _apply_runtime_tuning(
            definition,
            AgentTuning(
                role=definition.role,
                description=definition.description,
                selected_capability_ids=None,
            ),
        ),
    )
    disabled = cast(
        _EchoAgent,
        _apply_runtime_tuning(
            definition,
            AgentTuning(
                role=definition.role,
                description=definition.description,
                selected_capability_ids=[],
            ),
        ),
    )

    assert [server.id for server in inherited.default_mcp_servers] == [
        "mcp-search",
        "mcp-storage",
    ]
    assert list(disabled.default_mcp_servers) == []


def test_capability_block_delivers_mcp_agent_instructions_for_active_server(
    offline_runtime_context,
) -> None:
    """
    Ensure `_build_capability_block` delivers an active MCP server's catalog
    `agent_instructions` as an `McpPromptGroup`.

    Why this exists:
    - #1978 moved `agent_instructions` delivery off `_apply_runtime_tuning`
      (which no longer touches the system prompt for MCP at all) and onto
      each MCP server's own capability, assembled by `_build_capability_block`
      from the agent's selected capabilities. #1988 dropped the `mcp:` id
      prefix: the capability id IS the catalog server id (`server.id`). #2455
      moved delivery again, off a per-model-call middleware fragment and onto
      `block.mcp_prompt_groups`, inlined into the static ReAct tool-prompt
      suffix — the instructions must stay enforced even when an operator
      overrides `prompts.system`, since they are never folded into
      `system_prompt_template` itself.

    How to use it:
    - run in the default offline fred-runtime test suite

    Example:
    - `pytest tests/test_agent_app.py::test_capability_block_delivers_mcp_agent_instructions_for_active_server -q`
    """
    from fred_runtime.app.agent_app import _build_capability_block
    from fred_runtime.capabilities import CapabilityRegistry, register_mcp_capabilities
    from fred_sdk.contracts.capability import TeamScopePolicy
    from fred_sdk.contracts.models import (
        AgentTuning,
        MCPServerConfiguration,
        MCPServerRef,
    )
    from fred_sdk.contracts.runtime import RuntimeServices

    definition = _EchoAgent().model_copy(
        update={"default_mcp_servers": (MCPServerRef(id="mcp-search"),)}
    )
    registry = CapabilityRegistry()
    register_mcp_capabilities(
        registry,
        [
            MCPServerConfiguration.model_validate(
                {
                    "id": "mcp-search",
                    "name": "Search",
                    "agent_instructions": "Always cite retrieved claims.",
                }
            )
        ],
    )
    # #1988: the capability id IS the plain catalog server id (no `mcp:`
    # prefix), and team_scope flows from the catalog entry's default.
    registered = registry.capability("mcp-search")
    assert registered.manifest.id == "mcp-search"
    assert registered.manifest.team_scope is TeamScopePolicy.ADMIN_GATED
    tuning = AgentTuning(
        role=definition.role,
        description=definition.description,
        selected_capability_ids=["mcp-search"],
        values={"prompts.system": "Custom override prompt."},
    )

    block = _build_capability_block(
        registry,
        tuning,
        definition=definition,
        services=RuntimeServices(),
        user_id=None,
        session_id=None,
        team_id=None,
        agent_instance_id=None,
    )

    assert block is not None
    fragments = [group.agent_instructions for group in block.mcp_prompt_groups]
    assert fragments == ["Always cite retrieved claims."]


def test_capability_block_skips_mcp_agent_instructions_for_inactive_server(
    offline_runtime_context,
) -> None:
    """
    Ensure `_build_capability_block` skips a non-selected MCP server's
    behavioral instructions.

    Why this exists:
    - tool contracts should disappear when the corresponding MCP server is not
      part of the agent's effective `selected_capability_ids` — even though
      the pod's capability registry still advertises the server's capability
      (keyed by its plain server id, #1988) for other agents

    How to use it:
    - run in the default offline fred-runtime test suite

    Example:
    - `pytest tests/test_agent_app.py::test_capability_block_skips_mcp_agent_instructions_for_inactive_server -q`
    """
    from fred_runtime.app.agent_app import _build_capability_block
    from fred_runtime.capabilities import CapabilityRegistry, register_mcp_capabilities
    from fred_sdk.contracts.models import (
        AgentTuning,
        MCPServerConfiguration,
        MCPServerRef,
    )
    from fred_sdk.contracts.runtime import RuntimeServices

    definition = _EchoAgent().model_copy(
        update={
            "default_mcp_servers": (
                MCPServerRef(id="mcp-search"),
                MCPServerRef(id="mcp-storage"),
            )
        }
    )
    registry = CapabilityRegistry()
    register_mcp_capabilities(
        registry,
        [
            MCPServerConfiguration.model_validate(
                {
                    "id": "mcp-search",
                    "name": "Search",
                    "agent_instructions": "Always cite retrieved claims.",
                }
            ),
            MCPServerConfiguration.model_validate(
                {"id": "mcp-storage", "name": "Storage"}
            ),
        ],
    )
    tuning = AgentTuning(
        role=definition.role,
        description=definition.description,
        selected_capability_ids=["mcp-storage"],
    )

    block = _build_capability_block(
        registry,
        tuning,
        definition=definition,
        services=RuntimeServices(),
        user_id=None,
        session_id=None,
        team_id=None,
        agent_instance_id=None,
    )

    server_ids = [
        group.server_id
        for group in (block.mcp_prompt_groups if block is not None else ())
    ]
    assert server_ids == ["mcp-storage"]


def test_build_capability_block_for_graph_agent_returns_tools(
    offline_runtime_context,
) -> None:
    """
    Ensure `_build_capability_block` builds a non-empty block for a Graph agent.

    Why this exists:
    - `_build_capability_block` and `_effective_capability_ids` used to gate
      capabilities to `ReActAgentDefinition` only, raising `CapabilityError`
      for any `GraphAgentDefinition` selecting a real (non-MCP) capability.
      That gate is gone: a Graph agent can now select a capability and get
      its `tools()` output collected into `block.tools`, exactly like a
      ReAct agent would. Nothing yet reads `block.tools` on the Graph
      execution path — `GraphRuntime` still ignores `capability_block`
      entirely (Phase 4) — so this only proves the block builds without
      error, not that a graph node can invoke the tool.

    How to use it:
    - run in the default offline fred-runtime test suite

    Example:
    - `pytest tests/test_agent_app.py::test_build_capability_block_for_graph_agent_returns_tools -q`
    """
    from collections.abc import Mapping as _Mapping

    from fred_runtime.app.agent_app import _build_capability_block
    from fred_runtime.capabilities import CapabilityRegistry
    from fred_sdk.contracts.capability import (
        AgentCapability,
        CapabilityContext,
        CapabilityManifest,
        EmptyModel,
    )
    from fred_sdk.contracts.models import (
        AgentTuning,
        GraphAgentDefinition,
        GraphDefinition,
        GraphNodeDefinition,
    )
    from fred_sdk.contracts.runtime import RuntimeServices
    from langchain_core.tools import BaseTool
    from langchain_core.tools import tool as lc_tool
    from pydantic import BaseModel

    class _NoConfig(BaseModel):
        pass

    class _GraphToolCapability(AgentCapability[_NoConfig, _NoConfig, EmptyModel]):
        manifest = CapabilityManifest(
            id="graph_tool_cap",
            version="1.0.0",
            name="cap.graph_tool_cap.name",
            description="cap.graph_tool_cap.description",
            icon="Build",
        )
        ConfigModel = _NoConfig

        def tools(
            self, ctx: CapabilityContext[_NoConfig, EmptyModel]
        ) -> list[BaseTool]:
            del ctx

            @lc_tool
            def graph_probe(text: str) -> str:
                """Echo text back."""
                return text

            return [graph_probe]

    class _MinInput(BaseModel):
        message: str = ""

    class _MinState(BaseModel):
        message: str = ""

    class _MinGraphAgent(GraphAgentDefinition):
        agent_id: str = "test.graph_capability"
        role: str = "test"
        description: str = "test"
        # This test specifically exercises the Graph capability-block build
        # path — opt back in from GraphAgentDefinition's False default (see
        # AgentDefinition.supports_capabilities).
        supports_capabilities: bool = True

        def build_graph(self) -> GraphDefinition:
            return GraphDefinition(
                state_model_name="MinState",
                entry_node="n",
                nodes=(GraphNodeDefinition(node_id="n", title="N"),),
            )

        def input_model(self) -> type[BaseModel]:
            return _MinInput

        def state_model(self) -> type[BaseModel]:
            return _MinState

        def output_model(self) -> type[BaseModel]:
            return _MinInput

        def build_initial_state(
            self, input_model: BaseModel, binding: BoundRuntimeContext
        ) -> BaseModel:
            return _MinState(message=getattr(input_model, "message", ""))

        def node_handlers(self) -> _Mapping[str, object]:
            return {}

        def build_output(self, state: BaseModel) -> BaseModel:
            return _MinInput(message=getattr(state, "message", ""))

    definition = _MinGraphAgent()
    registry = CapabilityRegistry()
    registry.register(_GraphToolCapability())
    tuning = AgentTuning(
        role=definition.role,
        description=definition.description,
        selected_capability_ids=["graph_tool_cap"],
    )

    block = _build_capability_block(
        registry,
        tuning,
        definition=definition,
        services=RuntimeServices(),
        user_id=None,
        session_id=None,
        team_id=None,
        agent_instance_id=None,
    )

    assert block is not None
    assert [t.name for t in block.tools] == ["graph_probe"]


def test_build_capability_block_rejects_react_only_capability_for_graph_agent(
    offline_runtime_context,
) -> None:
    """
    A capability declaring `execution_models=("react",)` (a `middleware()`-only
    hook `tools()` can't express) must fail LOUDLY when a Graph agent selects
    it — never silently build with zero tools (CAPAB-02, RFC §3.9 "never
    silently degrade"). Companion to
    `test_build_capability_block_for_graph_agent_returns_tools` above, which
    proves the graph-capable ("react", "graph") case still works.

    Example:
    - `pytest tests/test_agent_app.py::test_build_capability_block_rejects_react_only_capability_for_graph_agent -q`
    """
    from collections.abc import Mapping as _Mapping

    from fred_runtime.app.agent_app import CapabilityError, _build_capability_block
    from fred_runtime.capabilities import CapabilityRegistry
    from fred_sdk.contracts.capability import (
        AgentCapability,
        CapabilityContext,
        CapabilityManifest,
        EmptyModel,
    )
    from fred_sdk.contracts.models import (
        AgentTuning,
        GraphAgentDefinition,
        GraphDefinition,
        GraphNodeDefinition,
    )
    from fred_sdk.contracts.runtime import RuntimeServices
    from langchain.agents.middleware import AgentMiddleware
    from pydantic import BaseModel

    class _NoConfig(BaseModel):
        pass

    class _ReactOnlyCapability(AgentCapability[_NoConfig, _NoConfig, EmptyModel]):
        manifest = CapabilityManifest(
            id="react_only_cap",
            version="1.0.0",
            name="cap.react_only_cap.name",
            description="cap.react_only_cap.description",
            icon="Build",
            execution_models=("react",),
        )
        ConfigModel = _NoConfig

        def middleware(
            self, ctx: CapabilityContext[_NoConfig, EmptyModel]
        ) -> list[AgentMiddleware]:
            del ctx
            return []

    class _MinInput(BaseModel):
        message: str = ""

    class _MinState(BaseModel):
        message: str = ""

    class _MinGraphAgent(GraphAgentDefinition):
        agent_id: str = "test.graph_capability_react_only"
        role: str = "test"
        description: str = "test"
        # This test specifically exercises the Graph capability-block build
        # path — opt back in from GraphAgentDefinition's False default (see
        # AgentDefinition.supports_capabilities).
        supports_capabilities: bool = True

        def build_graph(self) -> GraphDefinition:
            return GraphDefinition(
                state_model_name="MinState",
                entry_node="n",
                nodes=(GraphNodeDefinition(node_id="n", title="N"),),
            )

        def input_model(self) -> type[BaseModel]:
            return _MinInput

        def state_model(self) -> type[BaseModel]:
            return _MinState

        def output_model(self) -> type[BaseModel]:
            return _MinInput

        def build_initial_state(
            self, input_model: BaseModel, binding: BoundRuntimeContext
        ) -> BaseModel:
            return _MinState(message=getattr(input_model, "message", ""))

        def node_handlers(self) -> _Mapping[str, object]:
            return {}

        def build_output(self, state: BaseModel) -> BaseModel:
            return _MinInput(message=getattr(state, "message", ""))

    definition = _MinGraphAgent()
    registry = CapabilityRegistry()
    registry.register(_ReactOnlyCapability())
    tuning = AgentTuning(
        role=definition.role,
        description=definition.description,
        selected_capability_ids=["react_only_cap"],
    )

    with pytest.raises(CapabilityError, match="react_only_cap"):
        _build_capability_block(
            registry,
            tuning,
            definition=definition,
            services=RuntimeServices(),
            user_id=None,
            session_id=None,
            team_id=None,
            agent_instance_id=None,
        )


def test_build_capability_block_accepts_hitl_gated_capability_for_graph_agent(
    offline_runtime_context,
) -> None:
    """Graph now consumes the same capability HITL declarations as ReAct/Deep."""
    from collections.abc import Mapping as _Mapping

    from fred_runtime.app.agent_app import _build_capability_block
    from fred_runtime.capabilities import CapabilityRegistry
    from fred_sdk.contracts.capability import (
        AgentCapability,
        CapabilityContext,
        CapabilityManifest,
        EmptyModel,
        HitlSpec,
    )
    from fred_sdk.contracts.models import (
        AgentTuning,
        GraphAgentDefinition,
        GraphDefinition,
        GraphNodeDefinition,
    )
    from fred_sdk.contracts.runtime import RuntimeServices
    from langchain_core.tools import BaseTool
    from langchain_core.tools import tool as lc_tool
    from pydantic import BaseModel

    class _NoConfig(BaseModel):
        pass

    class _HitlGatedCapability(AgentCapability[_NoConfig, _NoConfig, EmptyModel]):
        manifest = CapabilityManifest(
            id="hitl_gated_cap",
            version="1.0.0",
            name="cap.hitl_gated_cap.name",
            description="cap.hitl_gated_cap.description",
            icon="Build",
        )
        ConfigModel = _NoConfig

        def tools(
            self, ctx: CapabilityContext[_NoConfig, EmptyModel]
        ) -> list[BaseTool]:
            del ctx

            @lc_tool
            def gated_probe(text: str) -> str:
                """Echo text back."""
                return text

            return [gated_probe]

        def hitl_specs(self) -> list[HitlSpec]:
            return [HitlSpec(tool="gated_probe", require=True)]

    class _MinInput(BaseModel):
        message: str = ""

    class _MinState(BaseModel):
        message: str = ""

    class _MinGraphAgent(GraphAgentDefinition):
        agent_id: str = "test.graph_capability_hitl_gated"
        role: str = "test"
        description: str = "test"
        # This test specifically exercises the Graph capability-block build
        # path — opt back in from GraphAgentDefinition's False default (see
        # AgentDefinition.supports_capabilities).
        supports_capabilities: bool = True

        def build_graph(self) -> GraphDefinition:
            return GraphDefinition(
                state_model_name="MinState",
                entry_node="n",
                nodes=(GraphNodeDefinition(node_id="n", title="N"),),
            )

        def input_model(self) -> type[BaseModel]:
            return _MinInput

        def state_model(self) -> type[BaseModel]:
            return _MinState

        def output_model(self) -> type[BaseModel]:
            return _MinInput

        def build_initial_state(
            self, input_model: BaseModel, binding: BoundRuntimeContext
        ) -> BaseModel:
            return _MinState(message=getattr(input_model, "message", ""))

        def node_handlers(self) -> _Mapping[str, object]:
            return {}

        def build_output(self, state: BaseModel) -> BaseModel:
            return _MinInput(message=getattr(state, "message", ""))

    definition = _MinGraphAgent()
    registry = CapabilityRegistry()
    registry.register(_HitlGatedCapability())
    tuning = AgentTuning(
        role=definition.role,
        description=definition.description,
        selected_capability_ids=["hitl_gated_cap"],
    )

    block = _build_capability_block(
        registry,
        tuning,
        definition=definition,
        services=RuntimeServices(),
        user_id=None,
        session_id=None,
        team_id=None,
        agent_instance_id=None,
    )

    assert block is not None
    assert block.hitl["gated_probe"].spec.require


def test_build_capability_block_ignores_stale_selection_for_capability_unsupported_graph_agent(
    offline_runtime_context,
) -> None:
    """
    A `GraphAgentDefinition` that leaves `supports_capabilities` at its False
    default (the honest "this agent doesn't support capabilities" signal, see
    `AgentDefinition.supports_capabilities`) must never build a block or raise
    — not even when the managed instance's saved tuning still names a
    HITL-gated, otherwise Graph-incompatible capability. This is exactly the
    live-broken-instance case the field was introduced to fix: an agent
    instance whose capability selection was saved back when the picker (still
    driven by pod-wide registration, not the definition's own declaration)
    wrongly offered it. `_effective_capability_ids` and `_build_capability_block`
    both discard the stale selection instead of erroring on it.

    Example:
    - `pytest tests/test_agent_app.py::test_build_capability_block_ignores_stale_selection_for_capability_unsupported_graph_agent -q`
    """
    from collections.abc import Mapping as _Mapping

    from fred_runtime.app.agent_app import _build_capability_block
    from fred_runtime.capabilities import CapabilityRegistry
    from fred_sdk.contracts.capability import (
        AgentCapability,
        CapabilityContext,
        CapabilityManifest,
        EmptyModel,
        HitlSpec,
    )
    from fred_sdk.contracts.models import (
        AgentTuning,
        GraphAgentDefinition,
        GraphDefinition,
        GraphNodeDefinition,
    )
    from fred_sdk.contracts.runtime import RuntimeServices
    from langchain_core.tools import BaseTool
    from langchain_core.tools import tool as lc_tool
    from pydantic import BaseModel

    class _NoConfig(BaseModel):
        pass

    class _HitlGatedCapability(AgentCapability[_NoConfig, _NoConfig, EmptyModel]):
        manifest = CapabilityManifest(
            id="document_extract",
            version="1.0.0",
            name="cap.document_extract.name",
            description="cap.document_extract.description",
            icon="Build",
        )
        ConfigModel = _NoConfig

        def tools(
            self, ctx: CapabilityContext[_NoConfig, EmptyModel]
        ) -> list[BaseTool]:
            del ctx

            @lc_tool
            def gated_probe(text: str) -> str:
                """Echo text back."""
                return text

            return [gated_probe]

        def hitl_specs(self) -> list[HitlSpec]:
            return [HitlSpec(tool="gated_probe", require=True)]

    class _MinInput(BaseModel):
        message: str = ""

    class _MinState(BaseModel):
        message: str = ""

    class _MinGraphAgent(GraphAgentDefinition):
        agent_id: str = "test.graph_capability_unsupported_stale_selection"
        role: str = "test"
        description: str = "test"
        # Deliberately NOT overriding `supports_capabilities` — this mirrors
        # a real GraphAgentDefinition subclass like Eva, which relies on the
        # False default rather than declaring it.

        def build_graph(self) -> GraphDefinition:
            return GraphDefinition(
                state_model_name="MinState",
                entry_node="n",
                nodes=(GraphNodeDefinition(node_id="n", title="N"),),
            )

        def input_model(self) -> type[BaseModel]:
            return _MinInput

        def state_model(self) -> type[BaseModel]:
            return _MinState

        def output_model(self) -> type[BaseModel]:
            return _MinInput

        def build_initial_state(
            self, input_model: BaseModel, binding: BoundRuntimeContext
        ) -> BaseModel:
            return _MinState(message=getattr(input_model, "message", ""))

        def node_handlers(self) -> _Mapping[str, object]:
            return {}

        def build_output(self, state: BaseModel) -> BaseModel:
            return _MinInput(message=getattr(state, "message", ""))

    definition = _MinGraphAgent()
    assert definition.supports_capabilities is False
    registry = CapabilityRegistry()
    registry.register(_HitlGatedCapability())
    # Mirrors the actual saved tuning on the live-broken Eva instance this bug
    # was reported against: a HITL-gated, non-MCP capability selected while
    # the picker was still (wrongly) offering it.
    tuning = AgentTuning(
        role=definition.role,
        description=definition.description,
        selected_capability_ids=["document_extract"],
    )

    block = _build_capability_block(
        registry,
        tuning,
        definition=definition,
        services=RuntimeServices(),
        user_id=None,
        session_id=None,
        team_id=None,
        agent_instance_id=None,
    )

    assert block is None


def test_capability_block_orders_mcp_prompt_groups_by_server_id(
    offline_runtime_context,
) -> None:
    """
    Ensure `block.mcp_prompt_groups` comes back id-sorted, not in selection
    order.

    Why this exists:
    - `build_runtime_tool_prompt_suffix` (#2455) renders each group's `Tools
      for {title}:` header in `mcp_prompt_groups` iteration order, with no
      sort of its own — it trusts the caller. `_build_capability_block`
      inherits `build_capability_agent_block`'s `sorted(capability id)` rule
      (RFC §5.3: "a UI reorder must not change behavior"), and since an MCP
      server's capability id IS its catalog server id (#1988), that's the
      same guarantee this test pins.
    - superseded assertion: before #2455 moved `agent_instructions` delivery
      off a per-model-call middleware fragment, this test guarded
      `_McpInstructionsMiddleware` instances against `create_agent`'s
      duplicate-`.name` rejection — a hazard specific to that mechanism and
      structurally impossible now that it no longer exists.

    How to use it:
    - run in the default offline fred-runtime test suite

    Example:
    - `pytest tests/test_agent_app.py::test_capability_block_orders_mcp_prompt_groups_by_server_id -q`
    """
    from fred_runtime.app.agent_app import _build_capability_block
    from fred_runtime.capabilities import CapabilityRegistry, register_mcp_capabilities
    from fred_sdk.contracts.models import (
        AgentTuning,
        MCPServerConfiguration,
        MCPServerRef,
    )
    from fred_sdk.contracts.runtime import RuntimeServices

    definition = _EchoAgent().model_copy(
        update={
            "default_mcp_servers": (
                MCPServerRef(id="mcp-search"),
                MCPServerRef(id="mcp-storage"),
            )
        }
    )
    registry = CapabilityRegistry()
    register_mcp_capabilities(
        registry,
        [
            MCPServerConfiguration.model_validate(
                {
                    "id": "mcp-search",
                    "name": "Search",
                    "agent_instructions": "Always cite retrieved claims.",
                }
            ),
            MCPServerConfiguration.model_validate(
                {
                    "id": "mcp-storage",
                    "name": "Storage",
                    "agent_instructions": "Prefer the newest object version.",
                }
            ),
        ],
    )
    tuning = AgentTuning(
        role=definition.role,
        description=definition.description,
        # Reverse-alphabetical selection order, on purpose: the assertion
        # below only holds if the block sorts by id rather than preserving
        # this order.
        selected_capability_ids=["mcp-storage", "mcp-search"],
    )

    block = _build_capability_block(
        registry,
        tuning,
        definition=definition,
        services=RuntimeServices(),
        user_id=None,
        session_id=None,
        team_id=None,
        agent_instance_id=None,
    )

    assert block is not None
    server_ids = [group.server_id for group in block.mcp_prompt_groups]
    assert server_ids == ["mcp-search", "mcp-storage"]


def test_build_mcp_capability_id_and_team_scope_come_from_the_catalog_server() -> None:
    """
    Ensure `build_mcp_capability` sets the manifest id to the plain catalog
    server id and forwards the server's `team_scope` verbatim.

    Why this exists:
    - #1988 removed the `mcp:` capability id prefix — the capability id IS
      `server.id`, unprefixed, so it survives `CAPABILITY_ID_PATTERN` (which
      rejects `:`) and can be written straight into OpenFGA tuples
    - `team_scope` must flow from the catalog entry, not default silently:
      an `admin_gated` server must stay admin-gated once registered as a
      capability, and a `default_on` server must stay default-on

    How to use it:
    - run in the default offline fred-runtime test suite

    Example:
    - `pytest tests/test_agent_app.py::test_build_mcp_capability_id_and_team_scope_come_from_the_catalog_server -q`
    """
    from fred_runtime.capabilities.mcp import build_mcp_capability
    from fred_sdk.contracts.capability import TeamScopePolicy
    from fred_sdk.contracts.models import MCPServerConfiguration

    admin_gated_server = MCPServerConfiguration.model_validate(
        {"id": "mcp-search", "name": "Search"}
    )
    default_on_server = MCPServerConfiguration.model_validate(
        {"id": "mcp-storage", "name": "Storage", "team_scope": "default_on"}
    )

    admin_gated_capability = build_mcp_capability(admin_gated_server)
    default_on_capability = build_mcp_capability(default_on_server)

    assert admin_gated_capability.manifest.id == "mcp-search"
    assert admin_gated_capability.manifest.team_scope is TeamScopePolicy.ADMIN_GATED
    assert default_on_capability.manifest.id == "mcp-storage"
    assert default_on_capability.manifest.team_scope is TeamScopePolicy.DEFAULT_ON


# ---------------------------------------------------------------------------
# RUNTIME-07 rev. 2 (C1) — pod-side OpenFGA authorization
# ---------------------------------------------------------------------------


class _FakeRebacEngine:
    """Minimal RebacEngine stand-in for `_authorize_execution_or_raise` tests."""

    def __init__(self, *, enabled: bool, deny: bool = False) -> None:
        self._enabled = enabled
        self._deny = deny
        self.calls: list[tuple[str, TeamPermission, str]] = []

    @property
    def enabled(self) -> bool:
        return self._enabled

    async def check_user_team_permission_or_raise(
        self, user: KeycloakUser, permission: TeamPermission, team_id: str
    ) -> str | None:
        self.calls.append((user.uid, permission, team_id))
        if self._deny:
            raise AuthorizationError(user.uid, permission.value, Resource.RESOURCES)
        return None


def _managed_request(team_id: str = "fredlab") -> RuntimeExecuteRequest:
    body: dict[str, object] = {"input": "hi", "agent_instance_id": "inst-1"}
    body["runtime_context"] = {"user_id": "alice", "team_id": team_id}
    return RuntimeExecuteRequest.model_validate(body)


def _wire_engine(
    monkeypatch, engine: object | None, *, security_profile: str | None = None
) -> None:
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: SimpleNamespace(
            config=SimpleNamespace(
                rebac_engine=engine, security_profile=security_profile
            )
        ),
    )


_ALICE = KeycloakUser(uid="alice", username="alice", roles=[], email=None)


@pytest.mark.asyncio
async def test_authorize_allows_when_user_holds_team_relation(
    monkeypatch, minimal_config
) -> None:
    """An enabled engine that grants CAN_USE_TEAM_AGENTS lets the request proceed."""
    engine = _FakeRebacEngine(enabled=True, deny=False)
    _wire_engine(monkeypatch, engine)
    container = PodApplicationContext(minimal_config)

    await agent_app_module._authorize_execution_or_raise(
        _managed_request(), _ALICE, container
    )

    assert engine.calls == [("alice", TeamPermission.CAN_USE_TEAM_AGENTS, "fredlab")]
    with container._audit_events_lock:
        events = list(container.audit_events_buffer)
    assert events[-1]["audit_event"] == "rebac_authorized"


@pytest.mark.asyncio
async def test_authorize_propagates_rebac_denial(monkeypatch, minimal_config) -> None:
    """Preserve a typed refusal for the route handler."""
    engine = _FakeRebacEngine(enabled=True, deny=True)
    _wire_engine(monkeypatch, engine)
    container = PodApplicationContext(minimal_config)

    with pytest.raises(AuthorizationError) as exc:
        await agent_app_module._authorize_execution_or_raise(
            _managed_request(), _ALICE, container
        )

    assert exc.value.action == TeamPermission.CAN_USE_TEAM_AGENTS.value


@pytest.mark.asyncio
async def test_authorize_skips_when_security_disabled(
    monkeypatch, minimal_config
) -> None:
    """No authenticated user (dev mode) → no OpenFGA call, no raise."""
    engine = _FakeRebacEngine(enabled=True, deny=True)
    _wire_engine(monkeypatch, engine)
    container = PodApplicationContext(minimal_config)

    await agent_app_module._authorize_execution_or_raise(
        _managed_request(), None, container
    )

    assert engine.calls == []


@pytest.mark.asyncio
async def test_authorize_skips_when_engine_disabled(
    monkeypatch, minimal_config
) -> None:
    """A disabled (Noop) engine → identity-only, no check even with a user."""
    engine = _FakeRebacEngine(enabled=False, deny=True)
    _wire_engine(monkeypatch, engine)
    container = PodApplicationContext(minimal_config)

    await agent_app_module._authorize_execution_or_raise(
        _managed_request(), _ALICE, container
    )

    assert engine.calls == []


@pytest.mark.asyncio
async def test_authorize_forbids_direct_agent_id_under_c3(
    monkeypatch, minimal_config
) -> None:
    """Direct agent_id execution is forbidden under the c3 profile (F-D)."""
    engine = _FakeRebacEngine(enabled=True, deny=False)
    _wire_engine(monkeypatch, engine, security_profile="c3")
    container = PodApplicationContext(minimal_config)
    direct = RuntimeExecuteRequest.model_validate(
        {"input": "hi", "agent_id": "demo.agent"}
    )

    with pytest.raises(agent_app_module.HTTPException) as exc:
        await agent_app_module._authorize_execution_or_raise(direct, _ALICE, container)

    assert exc.value.status_code == 403
    assert engine.calls == []


@pytest.mark.asyncio
async def test_authorize_allows_direct_agent_id_without_c3(
    monkeypatch, minimal_config
) -> None:
    """Direct agent_id execution stays identity-only in dev/non-c3 (no OpenFGA)."""
    engine = _FakeRebacEngine(enabled=True, deny=True)
    _wire_engine(monkeypatch, engine, security_profile=None)
    container = PodApplicationContext(minimal_config)
    direct = RuntimeExecuteRequest.model_validate(
        {"input": "hi", "agent_id": "demo.agent"}
    )

    await agent_app_module._authorize_execution_or_raise(direct, _ALICE, container)


_WORKER = KeycloakUser(
    uid="svc-worker",
    username="service-account-fred-evaluation-worker",
    roles=["service_agent"],
    email=None,
)


@pytest.mark.asyncio
async def test_authorize_allows_service_agent_scoped_to_team(
    monkeypatch, minimal_config
) -> None:
    """A service_agent caller is authorized for the request team WITHOUT any
    OpenFGA check (RFC EVAL-AUTH, Solution A) — audited as service_agent_authorized."""
    engine = _FakeRebacEngine(enabled=True, deny=True)  # would deny if consulted
    _wire_engine(monkeypatch, engine)
    container = PodApplicationContext(minimal_config)

    await agent_app_module._authorize_execution_or_raise(
        _managed_request(), _WORKER, container
    )

    assert engine.calls == []  # OpenFGA never consulted for a service identity
    with container._audit_events_lock:
        events = list(container.audit_events_buffer)
    assert events[-1]["audit_event"] == "service_agent_authorized"
    assert events[-1].get("team_id") == "fredlab"


_DELEGATION_CLIENT = _WORKER.model_copy(
    update={"client_id": "agents", "caller_roles": frozenset({"delegation_caller"})}
)


@pytest.mark.asyncio
async def test_authorize_never_admits_a_delegation_client_as_a_service_identity(
    monkeypatch, minimal_config
) -> None:
    """It holds the service role too; with delegation off it is still decided
    by OpenFGA, and holding no relation it is refused."""
    engine = _FakeRebacEngine(enabled=True, deny=True)
    _wire_engine(monkeypatch, engine)
    monkeypatch.setattr(agent_app_module, "get_delegation_runtime", lambda: None)
    container = PodApplicationContext(minimal_config)

    with preserved_delegation():
        initialize_delegation(CoreDelegationConfig())
        with pytest.raises(AuthorizationError):
            await agent_app_module._authorize_execution_or_raise(
                _managed_request(), _DELEGATION_CLIENT, container
            )

    assert engine.calls == [
        ("svc-worker", TeamPermission.CAN_USE_TEAM_AGENTS, "fredlab")
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("caller", "stamped"),
    [(_WORKER, "true"), (_DELEGATION_CLIENT, None)],
    ids=["service-identity", "delegation-client"],
)
async def test_only_a_service_identity_skips_the_per_tool_recheck(
    monkeypatch, minimal_config, caller: KeycloakUser, stamped: str | None
) -> None:
    """The stamp mirrors the admission: with delegation off the delegation
    client's tool calls are still re-authorized."""

    async def _noop(*args, **kwargs):
        return None

    resolved: list[dict] = []

    async def _fake_resolve(**kwargs):
        resolved.append(kwargs)
        return SimpleNamespace(
            team_id="fredlab", definition=None, agent_instance_name=None
        )

    monkeypatch.setattr(agent_app_module, "_validate_session_checkpoint_access", _noop)
    monkeypatch.setattr(agent_app_module, "_enforce_session_ownership", _noop)
    monkeypatch.setattr(agent_app_module, "_authorize_execution_or_raise", _noop)
    monkeypatch.setattr(agent_app_module, "_resolve_agent_instance", _fake_resolve)
    monkeypatch.setattr(
        agent_app_module, "_validate_resolved_team", lambda *a, **k: None
    )
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(control_plane_url=None)),
    )
    monkeypatch.setattr(agent_app_module, "get_delegation_runtime", lambda: None)
    request = RuntimeExecuteRequest.model_validate(
        {
            "input": "hi",
            "agent_instance_id": "inst-1",
            "runtime_context": {"team_id": "fredlab"},
        }
    )
    container = PodApplicationContext(minimal_config)
    container._kpi_writer = NoOpKPIWriter()
    container.initialize_control_plane_client()

    with preserved_delegation():
        initialize_delegation(CoreDelegationConfig())
        await agent_app_module._authorize_and_resolve(
            request,
            authenticated_user=caller,
            container=container,
            registry={},
            access_token="header-jwt",
        )

    assert resolved[0]["request"].context.get("is_service_agent") == stamped


_BOB = KeycloakUser(uid="bob", username="bob", roles=[], email=None)


@pytest.mark.asyncio
async def test_authorize_allows_personal_space_owner_via_rebac_check(
    monkeypatch, minimal_config
) -> None:
    """A human caller acting on their own canonical personal_team_id is authorized
    through the plain `CAN_USE_TEAM_AGENTS` team check — no special-casing here
    (AUTHZ-08, supersedes AUTHZ-05 item 8b). In the real system this succeeds
    because `RebacEngine.check_user_team_permission_or_raise` self-heals the
    owner's own `team_editor` tuple on first touch (which implies `team_member`,
    which `CAN_USE_TEAM_AGENTS` requires); this test only proves agent_app.py no
    longer short-circuits before the check, i.e. the engine IS consulted."""
    engine = _FakeRebacEngine(enabled=True, deny=False)  # models the self-healed tuple
    _wire_engine(monkeypatch, engine)
    container = PodApplicationContext(minimal_config)

    await agent_app_module._authorize_execution_or_raise(
        _managed_request(team_id=personal_team_id(_ALICE.uid)), _ALICE, container
    )

    assert engine.calls == [
        ("alice", TeamPermission.CAN_USE_TEAM_AGENTS, personal_team_id(_ALICE.uid))
    ]
    with container._audit_events_lock:
        events = list(container.audit_events_buffer)
    assert events[-1]["audit_event"] == "rebac_authorized"
    assert events[-1].get("team_id") == personal_team_id(_ALICE.uid)


@pytest.mark.asyncio
async def test_authorize_denies_other_users_personal_space_via_rebac_check(
    monkeypatch, minimal_config
) -> None:
    """Alice requesting Bob's personal space is denied — via the plain
    `CAN_USE_TEAM_AGENTS` team check, not a local identity guard. In the real
    system no tuple is ever provisioned for Alice on Bob's space (self-heal
    only ever grants the space's own owner), and `RebacEngine.add_relation`'s
    write-guard refuses any other
    shape naming a personal team (AUTHZ-08) — that invariant is proven in
    fred-core's own test suite, not here. This test only proves agent_app.py
    defers to the check rather than special-casing the outcome."""
    engine = _FakeRebacEngine(enabled=True, deny=True)  # models "no tuple exists"
    _wire_engine(monkeypatch, engine)
    container = PodApplicationContext(minimal_config)

    with pytest.raises(AuthorizationError):
        await agent_app_module._authorize_execution_or_raise(
            _managed_request(team_id=personal_team_id(_BOB.uid)), _ALICE, container
        )

    assert engine.calls == [
        ("alice", TeamPermission.CAN_USE_TEAM_AGENTS, personal_team_id(_BOB.uid))
    ]


@pytest.mark.asyncio
async def test_authorize_denies_bare_personal_alias(
    monkeypatch, minimal_config
) -> None:
    """The bare "personal" alias is not `is_personal_team_id`-shaped, so it is
    just an ordinary (always-tupleless) team id post-AUTHZ-08 — denied by the
    plain check like any other unknown team, not by a dedicated alias guard."""
    engine = _FakeRebacEngine(enabled=True, deny=True)
    _wire_engine(monkeypatch, engine)
    container = PodApplicationContext(minimal_config)

    with pytest.raises(AuthorizationError):
        await agent_app_module._authorize_execution_or_raise(
            _managed_request(team_id="personal"), _ALICE, container
        )

    assert engine.calls == [("alice", TeamPermission.CAN_USE_TEAM_AGENTS, "personal")]


# ---------------------------------------------------------------------------
# RUNTIME-07 rev. 2 (F-B / F-C) — JWT identity + private-per-owner sessions
# ---------------------------------------------------------------------------


class _FakeHistoryStore:
    """session_exists / session_belongs_to_user oracle for F-C tests."""

    def __init__(self, *, exists: bool, owner: str | None) -> None:
        self._exists = exists
        self._owner = owner

    async def session_exists(self, session_id: str) -> bool:
        return self._exists

    async def session_belongs_to_user(self, session_id: str, user_id: str) -> bool:
        return self._owner is not None and user_id == self._owner


def _wire_history(monkeypatch, store: object) -> None:
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(history_store=store)),
    )


@pytest.mark.asyncio
async def test_session_ownership_denies_other_users_session(
    monkeypatch, minimal_config
) -> None:
    """An existing session owned by another user → 403 (private-per-owner, F-C)."""
    _wire_history(monkeypatch, _FakeHistoryStore(exists=True, owner="bob"))
    container = PodApplicationContext(minimal_config)

    with pytest.raises(agent_app_module.HTTPException) as exc:
        await agent_app_module._enforce_session_ownership(
            "s-1", _ALICE, container, agent_instance_id="inst-1"
        )

    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_session_ownership_allows_owner(monkeypatch, minimal_config) -> None:
    """The session owner may continue/resume their own session."""
    _wire_history(monkeypatch, _FakeHistoryStore(exists=True, owner="alice"))
    container = PodApplicationContext(minimal_config)

    await agent_app_module._enforce_session_ownership(
        "s-1", _ALICE, container, agent_instance_id="inst-1"
    )


@pytest.mark.asyncio
async def test_session_ownership_allows_new_session(
    monkeypatch, minimal_config
) -> None:
    """A brand-new session (no rows yet) → allowed; the caller becomes owner."""
    _wire_history(monkeypatch, _FakeHistoryStore(exists=False, owner=None))
    container = PodApplicationContext(minimal_config)

    await agent_app_module._enforce_session_ownership(
        "s-1", _ALICE, container, agent_instance_id="inst-1"
    )


@pytest.mark.asyncio
async def test_session_ownership_skipped_when_security_disabled(
    monkeypatch, minimal_config
) -> None:
    """No authenticated user (dev) → ownership not enforced."""
    _wire_history(monkeypatch, _FakeHistoryStore(exists=True, owner="bob"))
    container = PodApplicationContext(minimal_config)

    await agent_app_module._enforce_session_ownership(
        "s-1", None, container, agent_instance_id="inst-1"
    )


# --- CTRLP-12 C1: can_manage_platform admin branch on the delete endpoints -----


class _FakePlatformRebacEngine:
    """RebacEngine stand-in exposing has_user_permission for the C1 admin branch,
    plus check_user_permission_or_raise for the /kpi-turns and /audit-events
    ring-buffer endpoints' CAN_MANAGE_PLATFORM gate."""

    def __init__(self, *, enabled: bool, grant: bool) -> None:
        self._enabled = enabled
        self._grant = grant
        self.calls: list[tuple[str, object, str]] = []

    @property
    def enabled(self) -> bool:
        return self._enabled

    async def has_user_permission(
        self, user: KeycloakUser, permission: object, resource_id: str, **_kw: object
    ) -> bool:
        self.calls.append((user.uid, permission, resource_id))
        return self._grant

    async def check_user_permission_or_raise(
        self, user: KeycloakUser, permission: object, resource_id: str, **_kw: object
    ) -> None:
        self.calls.append((user.uid, permission, resource_id))
        if not self._grant:
            raise AuthorizationError(user.uid, str(permission), Resource.RESOURCES)


@pytest.mark.asyncio
async def test_caller_can_manage_platform_true_when_enabled_and_granted(
    monkeypatch,
) -> None:
    """An enforcing engine that grants can_manage_platform → admin branch active."""
    engine = _FakePlatformRebacEngine(enabled=True, grant=True)
    _wire_engine(monkeypatch, engine)

    assert await agent_app_module._caller_can_manage_platform(_ALICE) is True
    assert engine.calls == [
        ("alice", OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID)
    ]


@pytest.mark.asyncio
async def test_caller_can_manage_platform_false_when_denied(monkeypatch) -> None:
    """An enforcing engine that refuses the permission → no bypass (still owner-gated)."""
    engine = _FakePlatformRebacEngine(enabled=True, grant=False)
    _wire_engine(monkeypatch, engine)

    assert await agent_app_module._caller_can_manage_platform(_ALICE) is False


@pytest.mark.asyncio
async def test_caller_can_manage_platform_false_when_engine_disabled(
    monkeypatch,
) -> None:
    """A disabled (Noop) engine never grants the bypass — fails closed, dev unchanged."""
    engine = _FakePlatformRebacEngine(enabled=False, grant=True)
    _wire_engine(monkeypatch, engine)

    assert await agent_app_module._caller_can_manage_platform(_ALICE) is False
    assert engine.calls == []  # a disabled engine is never consulted


@pytest.mark.asyncio
async def test_caller_can_manage_platform_false_when_no_caller(monkeypatch) -> None:
    """No authenticated caller → no bypass (authentication is never waived)."""
    engine = _FakePlatformRebacEngine(enabled=True, grant=True)
    _wire_engine(monkeypatch, engine)

    assert await agent_app_module._caller_can_manage_platform(None) is False
    assert engine.calls == []


def _get_kpi_turns_endpoint():
    """Grab the `/kpi-turns` route's raw endpoint function, bypassing FastAPI's
    dependency-injection layer so it can be called directly with explicit args."""
    router = agent_app_module._build_agent_router(
        registry={}, security_enabled=True, max_chat_input_chars=5_000
    )
    return next(
        route.endpoint
        for route in router.routes
        if isinstance(route, APIRoute) and route.endpoint.__name__ == "get_kpi_turns"
    )


@pytest.mark.asyncio
async def test_get_kpi_turns_requires_can_manage_platform_when_enforcing(
    monkeypatch, minimal_config
) -> None:
    """AUTHZ-05 review finding: item 8a's blanket removal of the org-level
    CAN_READ_METRICS check does not apply to this ring buffer — it exposes
    cross-user/cross-team session_id/user_id/team_id/token data for every
    caller that has hit this pod, unlike the tier-2 capabilities item 8a
    correctly deleted elsewhere. Gated on CAN_MANAGE_PLATFORM, same as the
    sibling `get_audit_events`, when ReBAC is actually enforcing."""
    endpoint = _get_kpi_turns_endpoint()
    container = PodApplicationContext(minimal_config)

    denying_engine = _FakePlatformRebacEngine(enabled=True, grant=False)
    _wire_engine(monkeypatch, denying_engine)
    with pytest.raises(AuthorizationError):
        await endpoint(limit=10, container=container, caller=_ALICE)
    assert denying_engine.calls == [
        ("alice", OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID)
    ]

    granting_engine = _FakePlatformRebacEngine(enabled=True, grant=True)
    _wire_engine(monkeypatch, granting_engine)
    assert await endpoint(limit=10, container=container, caller=_ALICE) == []


@pytest.mark.asyncio
async def test_get_kpi_turns_unchanged_in_dev_mode(monkeypatch, minimal_config) -> None:
    """Dev/no-security mode (no caller, or ReBAC disabled) stays exactly as
    before this fix: the diagnostic buffer remains reachable without a grant."""
    endpoint = _get_kpi_turns_endpoint()
    container = PodApplicationContext(minimal_config)

    _wire_engine(monkeypatch, None)
    assert await endpoint(limit=10, container=container, caller=None) == []

    disabled_engine = _FakePlatformRebacEngine(enabled=False, grant=False)
    _wire_engine(monkeypatch, disabled_engine)
    assert await endpoint(limit=10, container=container, caller=_ALICE) == []
    assert disabled_engine.calls == []  # a disabled engine is never consulted


@pytest.mark.asyncio
async def test_identity_is_stamped_from_jwt_and_body_tokens_neutralized(
    monkeypatch, minimal_config
) -> None:
    """F-B: _authorize_and_resolve overwrites user_id from the JWT and drops
    body-supplied access_token/refresh_token in favour of the header token."""

    async def _noop(*args, **kwargs):
        return None

    target = SimpleNamespace(
        team_id="fredlab", definition=None, agent_instance_name=None
    )

    async def _fake_resolve(**kwargs):
        return target

    monkeypatch.setattr(agent_app_module, "_validate_session_checkpoint_access", _noop)
    monkeypatch.setattr(agent_app_module, "_enforce_session_ownership", _noop)
    monkeypatch.setattr(agent_app_module, "_authorize_execution_or_raise", _noop)
    monkeypatch.setattr(agent_app_module, "_resolve_agent_instance", _fake_resolve)
    monkeypatch.setattr(
        agent_app_module, "_validate_resolved_team", lambda *a, **k: None
    )
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(control_plane_url=None)),
    )

    request = RuntimeExecuteRequest.model_validate(
        {
            "input": "hi",
            "agent_instance_id": "inst-1",
            "runtime_context": {
                "user_id": "attacker",
                "user_name": "Mallory",
                "user_email": "mallory@example.com",
                "team_id": "fredlab",
                "access_token": "body-token",
                "refresh_token": "body-refresh",
            },
        }
    )
    container = PodApplicationContext(minimal_config)
    container._kpi_writer = NoOpKPIWriter()
    container.initialize_control_plane_client()

    await agent_app_module._authorize_and_resolve(
        request,
        authenticated_user=_ALICE,
        container=container,
        registry={},
        access_token="header-jwt",
    )

    assert request.runtime_context is not None
    assert request.runtime_context.user_id == "alice"  # from JWT, not body
    # The agent names the person from the token only (username fallback).
    assert request.runtime_context.user_name == "alice"
    assert request.runtime_context.user_email is None
    assert request.runtime_context.access_token == "header-jwt"
    assert request.runtime_context.refresh_token is None
    assert request.effective_user_id() == "alice"


@pytest.mark.asyncio
async def test_authorize_and_resolve_times_pod_authz_and_runtime_binding_phases(
    monkeypatch, minimal_config
) -> None:
    """
    TURN-01 instrumentation: `_authorize_and_resolve` must time pod-side
    OpenFGA authorization and instance resolution as two distinct
    `runtime.stage_latency_ms` stages (pod_authz, runtime_binding), both
    before `_stream()`'s own `turn_start` — additive only,
    `agent.turn_completed`'s total_ms is untouched. This is the dedicated,
    Prometheus-labelled `runtime_stage` mechanism (isolated from the generic,
    unlabelled `app.phase_latency_ms`/`phase` used by Graph/checkpoint/KF).

    The runtime_binding stage must also carry a `trace.trace_id`, and that
    same id must reach `_resolve_agent_instance` as `request_id` (the value
    later sent as `X-Request-Id` to control-plane, TURN-01 correlation).
    """
    emitted: list[dict] = []

    class _RecordingKPIWriter(NoOpKPIWriter):
        def emit(self, **kwargs) -> None:
            emitted.append(kwargs)

    async def _noop(*args, **kwargs):
        return None

    resolve_calls: list[dict] = []
    target = SimpleNamespace(
        team_id="fredlab", definition=None, agent_instance_name=None
    )

    async def _fake_resolve(**kwargs):
        resolve_calls.append(kwargs)
        return target

    monkeypatch.setattr(agent_app_module, "_validate_session_checkpoint_access", _noop)
    monkeypatch.setattr(agent_app_module, "_enforce_session_ownership", _noop)
    monkeypatch.setattr(agent_app_module, "_authorize_execution_or_raise", _noop)
    monkeypatch.setattr(agent_app_module, "_resolve_agent_instance", _fake_resolve)
    monkeypatch.setattr(
        agent_app_module, "_validate_resolved_team", lambda *a, **k: None
    )
    monkeypatch.setattr(
        agent_app_module,
        "get_runtime_context",
        lambda: SimpleNamespace(config=SimpleNamespace(control_plane_url=None)),
    )

    request = RuntimeExecuteRequest.model_validate(
        {
            "input": "hi",
            "agent_instance_id": "inst-1",
            "runtime_context": {"user_id": "alice", "team_id": "fredlab"},
        }
    )
    container = PodApplicationContext(minimal_config)
    container._kpi_writer = _RecordingKPIWriter()
    container.initialize_control_plane_client()

    await agent_app_module._authorize_and_resolve(
        request,
        authenticated_user=_ALICE,
        container=container,
        registry={},
        access_token="header-jwt",
    )

    phases = {
        e["dims"]["runtime_stage"]: e
        for e in emitted
        if e["name"] == "runtime.stage_latency_ms"
    }
    assert set(phases) == {"pod_authz", "runtime_binding"}
    assert phases["pod_authz"].get("trace") is None

    binding_event = phases["runtime_binding"]
    assert binding_event["trace"] is not None
    trace_id = binding_event["trace"]["trace_id"]
    assert trace_id

    assert len(resolve_calls) == 1
    assert resolve_calls[0]["request_id"] == trace_id


@pytest.mark.parametrize(
    "accept_delegated_calls", [False, True], ids=["acting-only", "also-accepting"]
)
def test_delegation_startup_validates_the_account_status_model_and_writes_nothing(
    monkeypatch, tmp_path, _pod_inbound_security, accept_delegated_calls: bool
) -> None:
    """Every person without a suspension has an active account, so startup only
    reads the model: the engine exposes no write, and nothing else is awaited."""
    app, _ = _secured_pod(
        monkeypatch,
        tmp_path,
        caller_client_id="caller-1",
        accept_delegated_calls=accept_delegated_calls,
    )

    with TestClient(app):
        engine = get_runtime_context().config.rebac_engine
        assert engine is not None
        awaited = {
            name
            for name, value in vars(engine).items()
            if isinstance(value, AsyncMock) and value.await_count
        }

    assert awaited == {"validate_account_status_model"}
    engine.validate_account_status_model.assert_awaited_once_with()


@pytest.mark.parametrize(
    "accept_delegated_calls", [False, True], ids=["acting-only", "also-accepting"]
)
def test_delegation_refuses_to_start_on_a_model_without_the_suspended_relation(
    monkeypatch, tmp_path, _pod_inbound_security, accept_delegated_calls: bool
) -> None:
    """A model that cannot record a suspension cannot refuse anyone, so the pod
    stops before serving instead of admitting every person."""
    app, _ = _secured_pod(
        monkeypatch,
        tmp_path,
        caller_client_id="caller-1",
        account_status_model_error=RuntimeError(
            "Account status authorization model is not available."
        ),
        accept_delegated_calls=accept_delegated_calls,
    )

    with pytest.raises(
        RuntimeError, match="^Account status authorization model is not available.$"
    ):
        with TestClient(app):
            pass


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "endpoint_name,permission",
    [
        ("list_web_research_activity", OrganizationPermission.CAN_MANAGE_PLATFORM),
        ("erase_web_research_activity", OrganizationPermission.CAN_ADMINISTER_USERS),
    ],
)
async def test_web_activity_endpoints_restrict_readers_and_erasers(
    monkeypatch, minimal_config, endpoint_name, permission
):
    router = agent_app_module._build_agent_router(
        registry={}, security_enabled=True, max_chat_input_chars=5_000
    )
    endpoint = next(
        route.endpoint
        for route in router.routes
        if isinstance(route, APIRoute) and route.endpoint.__name__ == endpoint_name
    )
    container = PodApplicationContext(minimal_config)
    kwargs = {"user_id": "other", "caller": _ALICE, "container": container}
    if endpoint_name == "list_web_research_activity":
        kwargs["limit"] = 10
    denying = _FakePlatformRebacEngine(enabled=True, grant=False)
    _wire_engine(monkeypatch, denying)
    with pytest.raises(AuthorizationError):
        await endpoint(**kwargs)
    assert denying.calls == [("alice", permission, ORGANIZATION_ID)]
    _wire_engine(monkeypatch, None)
    with pytest.raises(agent_app_module.HTTPException) as error:
        await endpoint(**kwargs)
    assert error.value.status_code == 403
    granting = _FakePlatformRebacEngine(enabled=True, grant=True)
    _wire_engine(monkeypatch, granting)
    result = await endpoint(**kwargs)
    assert result == (
        [] if endpoint_name == "list_web_research_activity" else {"deleted": 0}
    )
