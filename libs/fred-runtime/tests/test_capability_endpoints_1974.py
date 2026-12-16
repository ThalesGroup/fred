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
Capability product surface on the pod (#1974, RFC AGENT-CAPABILITY-RFC.md
§3.4, §3.7–§3.8).

Covers:
- `GET /agents/templates` advertises the pod's installed capabilities as
  serializable `CapabilityCatalogEntry` projections (`available_capabilities`)
- `POST /agents/capabilities/{id}/validate-config` — the agent-save
  round-trip: pod-validated config wrapped in the
  `{"schema_version", "config"}` envelope; asset-slot cardinality/extension
  enforced with uniform 422s BEFORE capability code runs; binaries reach
  `validate_config` while only storage keys enter the returned envelope
- managed execution assembles the tuning-selected capabilities into the
  agent (typed config reaches the capability tool) and fails LOUDLY on an
  unknown selected capability id
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any
from unittest.mock import AsyncMock

import pytest
from _tracer_capability import TracerEchoCapability, install_tracer_entry_point
from conftest import StaticChatModelFactory, ToolFriendlyFakeChatModel
from fastapi.testclient import TestClient
from fred_runtime.app import agent_app as agent_app_module
from fred_runtime.app import create_agent_app
from fred_runtime.capabilities.errors import UnknownCapabilityError
from fred_sdk.contracts.capability import (
    AgentCapability,
    AssetSlot,
    CapabilityContext,
    CapabilityManifest,
    EmptyModel,
    UploadedFile,
)
from fred_sdk.contracts.capability.context import SaveContext
from fred_sdk.contracts.context import BoundRuntimeContext
from fred_sdk.contracts.models import (
    GraphAgentDefinition,
    GraphDefinition,
    GraphNodeDefinition,
    MCPServerRef,
)
from langchain.agents.middleware import AgentMiddleware
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from pydantic import BaseModel
from test_agent_app import _build_test_config, _EchoAgent
from weaver_fixtures import INSTANCE_ID, SPACE_ID, create_managed_app, managed_payload

pytestmark = pytest.mark.usefixtures("offline_pod_infrastructure")

# ---------------------------------------------------------------------------
# Test capabilities
# ---------------------------------------------------------------------------

DECK_VALIDATE_CALLS: list[list[str]] = []
PROBE_RUNS: list[dict[str, Any]] = []


class _DeckConfig(BaseModel):
    title: str = "untitled"


class _DeckStored(_DeckConfig):
    """Stored shape adds the derived asset storage key (RFC §3.2)."""

    template_key: str = ""


class _DeckCapability(AgentCapability[_DeckConfig, _DeckStored, EmptyModel]):
    """Asset-bearing capability: exactly one .pptx in slot 'template'."""

    manifest = CapabilityManifest(
        id="deck_filler",
        version="1.0.0",
        name="capability.deck_filler.name",
        description="capability.deck_filler.description",
        icon="Slideshow",
        assets=[
            AssetSlot(
                key="template",
                accepted_types=[".pptx"],
                min_count=1,
                max_count=1,
            )
        ],
    )
    ConfigModel = _DeckConfig
    StoredConfigModel = _DeckStored

    async def validate_config(
        self,
        config: _DeckConfig,
        uploads: Mapping[str, list[UploadedFile]],
        ctx: SaveContext,
    ) -> _DeckStored:
        DECK_VALIDATE_CALLS.append(sorted(uploads))
        upload = uploads["template"][0]
        assert upload.content  # the binary reached capability code
        # RFC §3.8: store the blob through the KF-backed asset store and keep
        # ONLY the storage key in the stored config — never the bytes.
        return _DeckStored(
            title=config.title,
            template_key=f"kf://agent-assets/{upload.filename}",
        )

    def middleware(
        self, ctx: CapabilityContext[_DeckStored, EmptyModel]
    ) -> list[AgentMiddleware]:
        return []


class _ProbeConfig(BaseModel):
    uppercase: bool = False


class _ProbeMiddleware(AgentMiddleware):
    def __init__(self, ctx: CapabilityContext[_ProbeConfig, EmptyModel]) -> None:
        super().__init__()
        config = ctx.config
        identity = ctx.identity

        @tool
        def probe_echo(text: str) -> str:
            """Echo the given text back."""

            PROBE_RUNS.append(
                {
                    "text": text,
                    "uppercase": config.uppercase,
                    "user_id": identity.user_id,
                    "team_id": identity.team_id,
                    "agent_instance_id": identity.agent_instance_id,
                }
            )
            return text.upper() if config.uppercase else text

        self.tools = [probe_echo]


class _ProbeCapability(AgentCapability[_ProbeConfig, _ProbeConfig, EmptyModel]):
    """Records the typed context its tool runs with."""

    manifest = CapabilityManifest(
        id="probe_echo",
        version="1.0.0",
        name="capability.probe_echo.name",
        description="capability.probe_echo.description",
        icon="Sensors",
    )
    ConfigModel = _ProbeConfig

    def middleware(
        self, ctx: CapabilityContext[_ProbeConfig, EmptyModel]
    ) -> list[AgentMiddleware]:
        return [_ProbeMiddleware(ctx)]


def _app_with_capabilities(
    tmp_path, monkeypatch, *capabilities, model=None, tuning=None, **config_kwargs
):
    # Offline pods have no models catalog; stub the factory like every other
    # agent_app test does.
    install_tracer_entry_point(monkeypatch)
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            model or ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
        raising=True,
    )
    definition = _EchoAgent()
    config = _build_test_config(tmp_path, **config_kwargs)
    registry = {definition.agent_id: definition}
    if tuning is None:
        app = create_agent_app(registry=registry, config=config)
    else:
        app = create_managed_app(
            monkeypatch,
            registry=registry,
            config=config,
            tuning={
                "role": "Echo tool agent",
                "description": "Echo with capabilities",
                "mcp_servers": [],
                **tuning,
            },
        )
    client = TestClient(app)
    client.__enter__()  # run lifespan → boot registry on app.state
    for capability in capabilities:
        # Only add capabilities not already discovered, so the registry's
        # fail-on-duplicate invariant is not tripped when a local venv happens
        # to have a real capability package installed out-of-band.
        if capability.manifest.id not in app.state.capability_registry:
            app.state.capability_registry.register(capability)
    return client


# ---------------------------------------------------------------------------
# Catalog advertisement
# ---------------------------------------------------------------------------


def test_templates_advertise_pod_capabilities(tmp_path, monkeypatch) -> None:
    client = _app_with_capabilities(tmp_path, monkeypatch, TracerEchoCapability())
    try:
        response = client.get("/pod/v1/agents/templates")
        assert response.status_code == 200
        entries = response.json()[0]["available_capabilities"]
        # `fred-runtime` declares NO `fred.capabilities` entry point of its
        # own — it ships the framework, not a capability — so discovery in its
        # test venv finds nothing and the only entry here is the fixture the
        # helper registered explicitly.
        # Every real capability lives in a SEPARATE package under
        # libs/capabilities/ (fred-capability-document-access, -documents,
        # -ppt-filler, ...) that is not a declared dependency here; they only
        # show up if a local venv happens to have them installed out-of-band
        # (e.g. via a monorepo-wide `make` command) — do not add them to this
        # list, that made the test pass locally while failing in CI's clean
        # environment.
        #
        # Reasoning is deliberately NOT here: it is a property of how the model
        # is called, not a tool an agent uses: it is chosen per turn on the
        # model, through a platform-emitted composer control (REASON-01 §6/§7).
        assert [e["id"] for e in entries] == ["tracer_echo"]
        entry = entries[0]
        assert entry["version"] == TracerEchoCapability.manifest.version
        assert entry["config_fields"][0]["key"] == "uppercase"
        assert entry["assets"] == []
    finally:
        client.__exit__(None, None, None)


class _MinGraphInput(BaseModel):
    message: str = ""


class _MinGraphState(BaseModel):
    message: str = ""


class _MinGraphAgent(GraphAgentDefinition):
    """The smallest valid `GraphAgentDefinition` — for catalog-filtering tests only."""

    agent_id: str = "test.graph_catalog_filter"
    role: str = "test"
    description: str = "test"
    # This test specifically exercises the execution_models filter for a Graph
    # agent that DOES participate in capability selection — opt back in from
    # GraphAgentDefinition's False default (see AgentDefinition.supports_capabilities).
    supports_capabilities: bool = True

    def build_graph(self) -> GraphDefinition:
        return GraphDefinition(
            state_model_name="MinGraphState",
            entry_node="n",
            nodes=(GraphNodeDefinition(node_id="n", title="N"),),
        )

    def input_model(self) -> type[BaseModel]:
        return _MinGraphInput

    def state_model(self) -> type[BaseModel]:
        return _MinGraphState

    def output_model(self) -> type[BaseModel]:
        return _MinGraphInput

    def build_initial_state(
        self, input_model: BaseModel, binding: BoundRuntimeContext
    ) -> BaseModel:
        return _MinGraphState(message=getattr(input_model, "message", ""))

    def node_handlers(self) -> Mapping[str, object]:
        return {}

    def build_output(self, state: BaseModel) -> BaseModel:
        return _MinGraphInput(message=getattr(state, "message", ""))


class _MinGraphOptedOutAgent(GraphAgentDefinition):
    """The smallest valid `GraphAgentDefinition` that leaves `supports_capabilities`
    at its False default — for the opt-out-honesty test only, mirrors Eva."""

    agent_id: str = "test.graph_capabilities_opted_out"
    role: str = "test"
    description: str = "test"

    def build_graph(self) -> GraphDefinition:
        return GraphDefinition(
            state_model_name="MinGraphState",
            entry_node="n",
            nodes=(GraphNodeDefinition(node_id="n", title="N"),),
        )

    def input_model(self) -> type[BaseModel]:
        return _MinGraphInput

    def state_model(self) -> type[BaseModel]:
        return _MinGraphState

    def output_model(self) -> type[BaseModel]:
        return _MinGraphInput

    def build_initial_state(
        self, input_model: BaseModel, binding: BoundRuntimeContext
    ) -> BaseModel:
        return _MinGraphState(message=getattr(input_model, "message", ""))

    def node_handlers(self) -> Mapping[str, object]:
        return {}

    def build_output(self, state: BaseModel) -> BaseModel:
        return _MinGraphInput(message=getattr(state, "message", ""))


class _ReactOnlyProbeCapability(
    AgentCapability[_ProbeConfig, _ProbeConfig, EmptyModel]
):
    manifest = CapabilityManifest(
        id="react_only_probe",
        version="1.0.0",
        name="cap.react_only_probe.name",
        description="cap.react_only_probe.description",
        icon="Build",
        execution_models=("react",),
    )
    ConfigModel = _ProbeConfig

    def middleware(
        self, ctx: CapabilityContext[_ProbeConfig, EmptyModel]
    ) -> list[AgentMiddleware]:
        return [_ProbeMiddleware(ctx)]


def test_templates_hide_react_only_capabilities_from_graph_templates(
    tmp_path, monkeypatch
) -> None:
    """
    CAPAB-02: `_build_capability_block` already refuses a Graph agent's
    selection of a `execution_models=("react",)` capability with a loud
    `CapabilityError` — but a picker that still LISTS it invites exactly the
    "select it, save it, discover the incompatibility at first launch" flow
    that refusal exists to prevent. `GET /agents/templates` must filter
    `available_capabilities` per template by execution model.
    """
    install_tracer_entry_point(monkeypatch)
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
        raising=True,
    )
    react_definition = _EchoAgent()
    graph_definition = _MinGraphAgent()
    app = create_agent_app(
        registry={
            react_definition.agent_id: react_definition,
            graph_definition.agent_id: graph_definition,
        },
        config=_build_test_config(tmp_path),
    )
    client = TestClient(app)
    with client:
        app.state.capability_registry.register(_ReactOnlyProbeCapability())
        response = client.get("/pod/v1/agents/templates")
        assert response.status_code == 200
        by_id = {t["template_agent_id"]: t for t in response.json()}

        react_ids = {
            e["id"] for e in by_id[react_definition.agent_id]["available_capabilities"]
        }
        graph_ids = {
            e["id"] for e in by_id[graph_definition.agent_id]["available_capabilities"]
        }

        assert "react_only_probe" in react_ids
        assert "react_only_probe" not in graph_ids
        # A tools()-based capability (default execution_models) stays offered
        # to both — the filter must not over-hide.
        assert "tracer_echo" in react_ids
        assert "tracer_echo" in graph_ids


def test_templates_hide_all_capabilities_for_definition_that_opts_out(
    tmp_path, monkeypatch
) -> None:
    """
    `available_capabilities` must be `[]` for a definition that declares
    `supports_capabilities=False` (`GraphAgentDefinition`'s default) and no
    default capability, regardless of what happens to be registered on this pod — this is exactly
    the Eva bug: `available_capabilities` used to be computed purely from the
    pod's `capability_registry`, so a Graph agent's list was only accidentally
    empty when the pod happened to have nothing graph-compatible registered.
    Register something real (below, `tracer_echo`, which passes the
    `execution_models` filter that `test_templates_hide_react_only_capabilities_from_graph_templates`
    covers) and the honest-opt-out definition must still advertise nothing.
    """
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
        raising=True,
    )
    install_tracer_entry_point(monkeypatch)
    graph_definition = _MinGraphOptedOutAgent()
    app = create_agent_app(
        registry={graph_definition.agent_id: graph_definition},
        config=_build_test_config(tmp_path),
    )
    client = TestClient(app)
    with client:
        # The registry is deliberately NON-empty here (the helper above makes
        # `tracer_echo` discoverable): this must be `[]` because the definition
        # opts out, not because nothing happened to be registered. Without that,
        # the assertion holds trivially and stops guarding anything.
        response = client.get("/pod/v1/agents/templates")
        assert response.status_code == 200
        by_id = {t["template_agent_id"]: t for t in response.json()}

        assert by_id[graph_definition.agent_id]["available_capabilities"] == []


class _OtherGraphCapability(TracerEchoCapability):
    """A second graph-compatible capability, registered but not a default."""

    manifest = TracerEchoCapability.manifest.model_copy(
        update={"id": "other_graph_probe"}
    )


def test_templates_list_only_included_capabilities_for_definition_that_opts_out(
    tmp_path, monkeypatch
) -> None:
    """
    A definition without free selection still advertises the capabilities it
    includes (its `default_mcp_servers`), so the form can show and configure
    them; nothing else registered on the pod is offered beside them.
    """
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
        raising=True,
    )
    install_tracer_entry_point(monkeypatch)
    graph_definition = _MinGraphOptedOutAgent().model_copy(
        update={"default_mcp_servers": (MCPServerRef(id="tracer_echo"),)}
    )
    app = create_agent_app(
        registry={graph_definition.agent_id: graph_definition},
        config=_build_test_config(tmp_path),
    )
    client = TestClient(app)
    with client:
        app.state.capability_registry.register(_OtherGraphCapability())
        response = client.get("/pod/v1/agents/templates")
        assert response.status_code == 200
        template = {t["template_agent_id"]: t for t in response.json()}[
            graph_definition.agent_id
        ]

        assert [e["id"] for e in template["available_capabilities"]] == ["tracer_echo"]
        # Its config form travels with it: included, yet still configurable.
        assert template["available_capabilities"][0]["config_fields"]
        assert template["supports_capabilities"] is False
        assert template["default_capability_ids"] == ["tracer_echo"]


def test_default_capability_id_unknown_fails_pod_boot(tmp_path, monkeypatch) -> None:
    """
    A template's `default_mcp_servers` names a capability id uniformly (RFC
    §2) — MCP-derived or native, resolved against the one pod capability
    registry. An id this pod does not have installed must abort boot loudly,
    not silently vanish the first time /agents/templates is called.
    """
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
        raising=True,
    )
    definition = _EchoAgent().model_copy(
        update={"default_mcp_servers": (MCPServerRef(id="does-not-exist"),)}
    )
    with pytest.raises(UnknownCapabilityError, match="rags.sample.echo"):
        create_agent_app(
            registry={definition.agent_id: definition},
            config=_build_test_config(tmp_path),
        )


def test_default_capability_ids_include_native_capability(
    tmp_path, monkeypatch
) -> None:
    """
    A native (non-MCP) capability id is a legitimate `default_mcp_servers`
    entry, resolved against the same registry as an MCP one, and surfaced
    verbatim on the unified `default_capability_ids` wire field control-plane
    reads to resolve a `selected_capability_ids = None` instance (#1980).
    """
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
        raising=True,
    )
    install_tracer_entry_point(monkeypatch)
    definition = _EchoAgent().model_copy(
        update={"default_mcp_servers": (MCPServerRef(id="tracer_echo"),)}
    )
    app = create_agent_app(
        registry={definition.agent_id: definition},
        config=_build_test_config(tmp_path),
    )
    with TestClient(app) as client:
        response = client.get("/pod/v1/agents/templates")
        assert response.status_code == 200
        assert response.json()[0]["default_capability_ids"] == ["tracer_echo"]


def test_template_default_tuning_carries_no_per_agent_reasoning(
    tmp_path, monkeypatch
) -> None:
    """Reasoning follows the model, not the agent: a template advertises no
    per-agent reasoning offer or default."""
    monkeypatch.setattr(
        agent_app_module,
        "_build_chat_model_factory",
        lambda config: StaticChatModelFactory(
            ToolFriendlyFakeChatModel(responses=[AIMessage(content="unused")])
        ),
        raising=True,
    )
    definition = _EchoAgent()
    app = create_agent_app(
        registry={definition.agent_id: definition},
        config=_build_test_config(tmp_path),
    )
    with TestClient(app) as client:
        response = client.get("/pod/v1/agents/templates")
        assert response.status_code == 200
        tuning = response.json()[0]["default_tuning"]
        assert "reasoning_enabled" not in tuning
        assert "reasoning_default_on" not in tuning
        assert tuning["recommended_chat_profile_id"] is None


# ---------------------------------------------------------------------------
# validate-config: the agent-save round-trip
# ---------------------------------------------------------------------------


def test_validate_config_returns_versioned_envelope(tmp_path, monkeypatch) -> None:
    client = _app_with_capabilities(tmp_path, monkeypatch, TracerEchoCapability())
    try:
        response = client.post(
            "/pod/v1/agents/capabilities/tracer_echo/validate-config",
            data={"config": json.dumps({"uppercase": True})},
        )
        assert response.status_code == 200
        assert response.json() == {
            "schema_version": TracerEchoCapability.manifest.version,
            "config": {"uppercase": True},
        }
    finally:
        client.__exit__(None, None, None)


def test_validate_config_receives_saved_context(tmp_path, monkeypatch) -> None:
    seen = []

    async def inspect(self, config, uploads, ctx):
        seen.append(ctx)
        return config

    monkeypatch.setattr(TracerEchoCapability, "validate_config", inspect)
    client = _app_with_capabilities(tmp_path, monkeypatch, TracerEchoCapability())
    try:
        response = client.post(
            "/pod/v1/agents/capabilities/tracer_echo/validate-config",
            data={
                "config": "{}",
                "space_id": SPACE_ID,
                "agent_instance_id": INSTANCE_ID,
                "previous_config": json.dumps({"uppercase": True}),
            },
        )
        assert response.status_code == 200
        assert seen[0].identity.space_id == SPACE_ID
        assert seen[0].identity.agent_instance_id == INSTANCE_ID
        assert seen[0].previous_config == {"uppercase": True}
        assert seen[0].callable_agents is not None
        for invalid in ["[]", "null", "not-json"]:
            response = client.post(
                "/pod/v1/agents/capabilities/tracer_echo/validate-config",
                data={"config": "{}", "previous_config": invalid},
            )
            assert response.status_code == 422
        assert len(seen) == 1
    finally:
        client.__exit__(None, None, None)


def test_validate_config_unknown_capability_is_404(tmp_path, monkeypatch) -> None:
    client = _app_with_capabilities(tmp_path, monkeypatch, TracerEchoCapability())
    try:
        response = client.post(
            "/pod/v1/agents/capabilities/ghost/validate-config",
            data={"config": "{}"},
        )
        assert response.status_code == 404
        assert "ghost" in response.json()["detail"]
    finally:
        client.__exit__(None, None, None)


def test_validate_config_invalid_value_is_422(tmp_path, monkeypatch) -> None:
    client = _app_with_capabilities(tmp_path, monkeypatch, TracerEchoCapability())
    try:
        response = client.post(
            "/pod/v1/agents/capabilities/tracer_echo/validate-config",
            data={"config": json.dumps({"uppercase": "not-a-bool"})},
        )
        assert response.status_code == 422
        assert "tracer_echo" in response.json()["detail"]
    finally:
        client.__exit__(None, None, None)


def test_slot_cardinality_violation_is_422_before_capability_code(
    tmp_path, monkeypatch
) -> None:
    DECK_VALIDATE_CALLS.clear()
    client = _app_with_capabilities(tmp_path, monkeypatch, _DeckCapability())
    try:
        response = client.post(
            "/pod/v1/agents/capabilities/deck_filler/validate-config",
            data={"config": json.dumps({"title": "Q3"})},
        )
        assert response.status_code == 422
        assert (
            response.json()["detail"]
            == "Asset slot 'template': expected exactly 1 file(s), got 0."
        )
        assert DECK_VALIDATE_CALLS == []  # capability code never ran
    finally:
        client.__exit__(None, None, None)


def test_slot_extension_violation_is_422_before_capability_code(
    tmp_path, monkeypatch
) -> None:
    DECK_VALIDATE_CALLS.clear()
    client = _app_with_capabilities(tmp_path, monkeypatch, _DeckCapability())
    try:
        response = client.post(
            "/pod/v1/agents/capabilities/deck_filler/validate-config",
            data={"config": "{}"},
            files={"template": ("notes.txt", b"plain text", "text/plain")},
        )
        assert response.status_code == 422
        assert (
            response.json()["detail"]
            == "Asset slot 'template': file 'notes.txt' has an unsupported "
            "type; accepted: .pptx."
        )
        assert DECK_VALIDATE_CALLS == []
    finally:
        client.__exit__(None, None, None)


def test_undeclared_slot_is_422(tmp_path, monkeypatch) -> None:
    client = _app_with_capabilities(tmp_path, monkeypatch, _DeckCapability())
    try:
        response = client.post(
            "/pod/v1/agents/capabilities/deck_filler/validate-config",
            data={"config": "{}"},
            files=[
                ("template", ("deck.pptx", b"\x00", "application/octet-stream")),
                ("sidecar", ("extra.pptx", b"\x00", "application/octet-stream")),
            ],
        )
        assert response.status_code == 422
        assert (
            response.json()["detail"]
            == "Asset slot 'sidecar': capability 'deck_filler' declares no "
            "such upload slot."
        )
    finally:
        client.__exit__(None, None, None)


def test_valid_upload_reaches_capability_and_only_keys_persist(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setattr(agent_app_module, "require_permission", AsyncMock())
    DECK_VALIDATE_CALLS.clear()
    client = _app_with_capabilities(tmp_path, monkeypatch, _DeckCapability())
    try:
        response = client.post(
            "/pod/v1/agents/capabilities/deck_filler/validate-config",
            data={"config": json.dumps({"title": "Q3 review"}), "team_id": "space-1"},
            files={"template": ("deck.pptx", b"\x50\x4b\x03\x04", "application/pptx")},
        )
        assert response.status_code == 200
        envelope = response.json()
        assert envelope["schema_version"] == "1.0.0"
        assert envelope["config"] == {
            "title": "Q3 review",
            "template_key": "kf://agent-assets/deck.pptx",
        }
        # only the storage key persists — never the binary
        assert "\x50" not in json.dumps(envelope)
        assert DECK_VALIDATE_CALLS == [["template"]]
    finally:
        client.__exit__(None, None, None)


# ---------------------------------------------------------------------------
# Managed execution assembles selected capabilities
# ---------------------------------------------------------------------------


def _execute_managed(client: TestClient, message: str) -> dict[str, Any]:
    response = client.post(
        "/pod/v1/agents/execute",
        headers={"Authorization": "Bearer test-token"},
        json=managed_payload(
            {
                "agent_instance_id": "instance-cap-1",
                "input": message,
                "session_id": "cap-session",
                "runtime_context": {"user_id": "alice", "team_id": "fredlab"},
            }
        ),
    )
    assert response.status_code == 200
    return response.json()


def test_managed_execution_runs_selected_capability_with_typed_config(
    monkeypatch, tmp_path
) -> None:
    PROBE_RUNS.clear()
    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {"id": "call-1", "name": "probe_echo", "args": {"text": "hello"}}
                ],
            ),
            AIMessage(content="Capability run complete."),
        ]
    )
    tuning = {
        "selected_capability_ids": ["probe_echo"],
        "capability_config": {
            "probe_echo": {
                "schema_version": "1.0.0",
                "config": {"uppercase": True},
            }
        },
    }
    client = _app_with_capabilities(
        tmp_path,
        monkeypatch,
        _ProbeCapability(),
        tuning=tuning,
        model=model,
        control_plane_url="http://control-plane:8222/control-plane/v1",
    )
    try:
        payload = _execute_managed(client, "shout hello")
        assert payload["kind"] == "final"
        assert payload["content"] == "Capability run complete."
        assert PROBE_RUNS == [
            {
                "text": "hello",
                "uppercase": True,
                "user_id": "alice",
                "team_id": SPACE_ID,
                "agent_instance_id": INSTANCE_ID,
            }
        ]
    finally:
        client.__exit__(None, None, None)


def test_managed_execution_with_demo_capability_end_to_end(
    monkeypatch, tmp_path
) -> None:
    model = ToolFriendlyFakeChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {"id": "call-1", "name": "tracer_echo", "args": {"text": "ping"}}
                ],
            ),
            AIMessage(content="Echo done."),
        ]
    )
    tuning = {
        "selected_capability_ids": ["tracer_echo"],
        "capability_config": {
            "tracer_echo": {
                "schema_version": TracerEchoCapability.manifest.version,
                "config": {"uppercase": True},
            }
        },
    }
    client = _app_with_capabilities(
        tmp_path,
        monkeypatch,
        TracerEchoCapability(),
        tuning=tuning,
        model=model,
        control_plane_url="http://control-plane:8222/control-plane/v1",
    )
    try:
        payload = _execute_managed(client, "ping")
        # A successful final proves the capability tool was resolvable and
        # callable inside the loop — an unknown tool would have errored.
        assert payload["kind"] == "final"
        assert payload["content"] == "Echo done."
    finally:
        client.__exit__(None, None, None)


def test_managed_execution_with_unknown_capability_fails_loudly(
    monkeypatch, tmp_path
) -> None:
    model = ToolFriendlyFakeChatModel(responses=[AIMessage(content="never used")])
    tuning = {"selected_capability_ids": ["ghost"]}
    client = _app_with_capabilities(
        tmp_path,
        monkeypatch,
        TracerEchoCapability(),
        tuning=tuning,
        model=model,
        control_plane_url="http://control-plane:8222/control-plane/v1",
    )
    try:
        payload = _execute_managed(client, "hi")
        # RFC §3.9: never a silent degrade — the turn surfaces a runtime
        # error naming the missing capability.
        assert payload["kind"] != "final"
        assert "ghost" in json.dumps(payload)
    finally:
        client.__exit__(None, None, None)


@pytest.mark.parametrize("service_available", [False, True])
def test_inventory_and_templates_gate_default_activation_on_services(
    tmp_path, monkeypatch, service_available
) -> None:
    class DefaultCapability(TracerEchoCapability):
        manifest = TracerEchoCapability.manifest.model_copy(
            update={
                "id": "default_tool",
                "supports_default_activation": True,
                "default_activation_services": ("web_research",),
            }
        )

    client = _app_with_capabilities(tmp_path, monkeypatch, DefaultCapability())
    try:
        from dataclasses import replace
        from unittest.mock import Mock

        runtime = agent_app_module.get_runtime_context()
        monkeypatch.setattr(
            runtime,
            "_config",
            replace(
                runtime.config,
                web_research_factory=Mock() if service_available else None,
            ),
        )
        inventory = client.get("/pod/v1/agents/capabilities")
        assert inventory.status_code == 200
        templates = client.get("/pod/v1/agents/templates")
        assert templates.status_code == 200
        for entries in [
            inventory.json()["capabilities"],
            templates.json()[0]["available_capabilities"],
        ]:
            by_id = {entry["id"]: entry for entry in entries}
            assert (
                by_id["default_tool"]["supports_default_activation"]
                is service_available
            )
            assert by_id["tracer_echo"]["supports_default_activation"] is False
    finally:
        client.__exit__(None, None, None)
