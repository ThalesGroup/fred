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
Capability registry boot validation and entry-point discovery (#1973, RFC §4).

Pins the four named boot failures (each must fail pod startup loudly), the
`fred.capabilities` entry-point discovery path (installing the package IS the
registration — zero code edits), and the checkpointer msgpack allowlist
composition (RFC §5.2 spike rule, #1971).
"""

from __future__ import annotations

from importlib.metadata import EntryPoint
from typing import Any, Literal

import pytest
from _tracer_capability import TracerEchoCapability, install_tracer_entry_point
from fred_runtime.capabilities import (
    CapabilityRegistrationError,
    CapabilityRegistry,
    DefaultOnRequiredSettingsError,
    DuplicateCapabilityIdError,
    DuplicateChatPartKindError,
    InvalidExecutionModelError,
    MissingRequiredEnvError,
    boot_capability_registry,
)
from fred_sdk.contracts.capability import (
    AgentCapability,
    AssetSlot,
    CapabilityContext,
    CapabilityManifest,
    EmptyModel,
    TeamScopePolicy,
)
from fred_sdk.contracts.models import FieldSpec
from pydantic import BaseModel, model_validator

# ---------------------------------------------------------------------------
# Capability factory
# ---------------------------------------------------------------------------


class _Config(BaseModel):
    threshold: int = 1


def _capability(
    cap_id: str, **manifest_overrides: Any
) -> AgentCapability[Any, Any, Any]:
    team_settings_model = manifest_overrides.pop("team_settings_model", None)

    manifest_kwargs: dict[str, Any] = dict(
        id=cap_id,
        version="1.0.0",
        name=f"cap.{cap_id}.name",
        description=f"cap.{cap_id}.description",
        icon="TestIcon",
        # This factory always builds a middleware()-only capability (below);
        # declare it explicitly so tests exercising an unrelated boot
        # invariant don't also trip the new `execution_models` one (CAPAB-02)
        # — tests for that invariant itself override this back out.
        execution_models=("react",),
    )
    manifest_kwargs.update(manifest_overrides)

    class _Cap(AgentCapability[_Config, _Config, EmptyModel]):
        manifest = CapabilityManifest(**manifest_kwargs)
        ConfigModel = _Config

        def middleware(self, ctx: CapabilityContext[_Config, EmptyModel]) -> list[Any]:
            return []

    if team_settings_model is not None:
        _Cap.TeamSettingsModel = team_settings_model
    return _Cap()


class _TracerCardPart(BaseModel):
    type: Literal["tracer_card"] = "tracer_card"
    payload: str = ""


class _OtherTracerCardPart(BaseModel):
    type: Literal["tracer_card"] = "tracer_card"
    body: str = ""


class _LinkCollidingPart(BaseModel):
    type: Literal["link"] = "link"


class _RequiredTeamSettings(BaseModel):
    api_budget: int  # required — no default


class _OptionalTeamSettings(BaseModel):
    api_budget: int = 10


class _TypedStateDoc(BaseModel):
    body: str = ""


# ---------------------------------------------------------------------------
# The four named boot failures (RFC §4 — fail pod startup loudly)
# ---------------------------------------------------------------------------


def test_duplicate_capability_id_fails_boot() -> None:
    registry = CapabilityRegistry()
    registry.register(_capability("cap_a"))
    with pytest.raises(DuplicateCapabilityIdError, match="cap_a"):
        registry.register(_capability("cap_a"))


def test_duplicate_chat_part_kind_across_capabilities_fails_boot() -> None:
    registry = CapabilityRegistry()
    registry.register(_capability("cap_a", chat_parts=[_TracerCardPart]))
    registry.register(_capability("cap_b", chat_parts=[_OtherTracerCardPart]))
    with pytest.raises(DuplicateChatPartKindError, match="tracer_card"):
        registry.validate(env={})


def test_chat_part_kind_colliding_with_builtin_uipart_fails_boot() -> None:
    registry = CapabilityRegistry()
    registry.register(_capability("cap_a", chat_parts=[_LinkCollidingPart]))
    with pytest.raises(DuplicateChatPartKindError, match="link"):
        registry.validate(env={})


def test_missing_required_env_fails_boot() -> None:
    registry = CapabilityRegistry()
    registry.register(_capability("cap_env", required_env=["DEMO_API_KEY"]))
    with pytest.raises(MissingRequiredEnvError, match="cap_env.*DEMO_API_KEY"):
        registry.validate(env={})


def test_present_required_env_passes_boot() -> None:
    registry = CapabilityRegistry()
    registry.register(_capability("cap_env", required_env=["DEMO_API_KEY"]))
    registry.validate(env={"DEMO_API_KEY": "secret"})  # pragma: allowlist secret


def test_default_on_with_required_team_settings_fails_boot() -> None:
    registry = CapabilityRegistry()
    registry.register(
        _capability(
            "cap_scope",
            team_scope=TeamScopePolicy.DEFAULT_ON,
            team_settings_model=_RequiredTeamSettings,
        )
    )
    with pytest.raises(DefaultOnRequiredSettingsError, match="cap_scope"):
        registry.validate(env={})


def test_default_on_with_all_default_team_settings_passes_boot() -> None:
    registry = CapabilityRegistry()
    registry.register(
        _capability(
            "cap_scope",
            team_scope=TeamScopePolicy.DEFAULT_ON,
            team_settings_model=_OptionalTeamSettings,
        )
    )
    registry.validate(env={})


# ---------------------------------------------------------------------------
# execution_models — a middleware()-only capability must declare it
# explicitly, or it silently claims Graph compatibility it doesn't have
# (CAPAB-02, RFC §3.2, §3.9)
# ---------------------------------------------------------------------------


def test_middleware_only_capability_forgetting_execution_models_fails_boot() -> None:
    """
    The trap the third independent review found: a `middleware()`-only
    capability that never mentions `execution_models` at all keeps the class
    default (`("react", "graph")`), which claims Graph compatibility it does
    not have. A capability author forgetting this must fail LOUD at boot,
    not silently ship a Graph no-op. Deliberately NOT using the `_capability`
    factory above — it injects `execution_models=("react",)` by default
    precisely so OTHER tests don't trip this invariant; this test's whole
    point is the case where the field is never mentioned at all.
    """

    class _ForgotCap(AgentCapability[_Config, _Config, EmptyModel]):
        manifest = CapabilityManifest(
            id="cap_forgot",
            version="1.0.0",
            name="cap.cap_forgot.name",
            description="cap.cap_forgot.description",
            icon="TestIcon",
        )
        ConfigModel = _Config

        def middleware(self, ctx: CapabilityContext[_Config, EmptyModel]) -> list[Any]:
            return []

    registry = CapabilityRegistry()
    registry.register(_ForgotCap())
    with pytest.raises(InvalidExecutionModelError, match="cap_forgot"):
        registry.validate(env={})


def test_middleware_only_capability_declaring_execution_models_passes_boot() -> None:
    registry = CapabilityRegistry()
    registry.register(_capability("cap_declared", execution_models=("react",)))
    registry.validate(env={})


def test_middleware_only_capability_explicitly_claiming_graph_fails_boot() -> None:
    """
    The gap the fourth independent review found: the boot check only caught
    a capability that never MENTIONED `execution_models`. Writing
    `execution_models=("react", "graph")` out explicitly on a
    `middleware()`-only capability is exactly as wrong — it still has zero
    `tools()` output, so it is still a Graph no-op — but it used to pass,
    since the field was technically "declared". The check must be on the
    VALUE, not on whether the author bothered to type it.
    """
    registry = CapabilityRegistry()
    registry.register(
        _capability("cap_wrongly_graph", execution_models=("react", "graph"))
    )
    with pytest.raises(InvalidExecutionModelError, match="cap_wrongly_graph"):
        registry.validate(env={})


def test_tools_based_capability_needs_no_execution_models_declaration() -> None:
    """A `tools()`-based capability is execution-model-agnostic by
    construction — it never needs to declare `execution_models` at all."""

    class _ToolsCap(AgentCapability[_Config, _Config, EmptyModel]):
        manifest = CapabilityManifest(
            id="cap_tools_only",
            version="1.0.0",
            name="cap.cap_tools_only.name",
            description="cap.cap_tools_only.description",
            icon="TestIcon",
        )
        ConfigModel = _Config

        def tools(self, ctx: CapabilityContext[_Config, EmptyModel]) -> list[Any]:
            del ctx
            return []

    registry = CapabilityRegistry()
    registry.register(_ToolsCap())
    registry.validate(env={})


def test_mcp_capability_is_exempt_from_execution_models_declaration() -> None:
    """
    `McpCapability` overrides `middleware()` (the instruction-fragment
    prompt) without implementing `tools()`, exactly the shape
    `_validate_execution_models` otherwise flags — but its tools reach every
    execution model through `FredMcpToolProvider`, a path entirely outside
    `tools()`/`middleware()`. It must stay exempt.
    """
    from fred_runtime.capabilities.mcp import build_mcp_capability
    from fred_sdk.contracts.models import MCPServerConfiguration

    server = MCPServerConfiguration.model_validate({"id": "mcp-search", "name": "S"})
    registry = CapabilityRegistry()
    registry.register(build_mcp_capability(server))
    registry.validate(env={})


# ---------------------------------------------------------------------------
# Entry-point discovery — installing the package IS the registration
# ---------------------------------------------------------------------------


def test_entry_point_discovery_registers_capability_with_zero_code_edits() -> None:
    entry = EntryPoint(
        name="tracer_echo",
        value="_tracer_capability:TracerEchoCapability",
        group="fred.capabilities",
    )
    registry = CapabilityRegistry()
    registered = registry.discover(entry_points=[entry])

    assert registered == ["tracer_echo"]
    assert "tracer_echo" in registry
    assert isinstance(registry.capability("tracer_echo"), TracerEchoCapability)
    registry.validate(env={})


def test_entry_point_rejects_non_capability_target() -> None:
    entry = EntryPoint(
        name="bogus",
        value="_tracer_capability:TracerEchoConfig",
        group="fred.capabilities",
    )
    registry = CapabilityRegistry()
    with pytest.raises(CapabilityRegistrationError, match="bogus"):
        registry.discover(entry_points=[entry])


def test_boot_registry_discovers_installed_capabilities(monkeypatch) -> None:
    # Installing a package that declares a `fred.capabilities` entry point IS
    # the registration. fred-runtime declares none of its own — it ships the
    # framework — so the test supplies one the way an installed package would.
    install_tracer_entry_point(monkeypatch)

    registry = boot_capability_registry(env={})

    assert "tracer_echo" in registry


def test_boot_registry_is_empty_without_installed_capabilities(monkeypatch) -> None:
    # A bare fred-runtime venv discovers nothing, and that must boot cleanly
    # rather than raise: a pod with no capability package installed is valid.
    from fred_runtime.capabilities import registry as registry_module

    monkeypatch.setattr(registry_module, "_installed_entry_points", lambda group: [])

    assert boot_capability_registry(env={}).ids() == ()


# ---------------------------------------------------------------------------
# Checkpointer msgpack allowlist composition (RFC §5.2 spike rule)
# ---------------------------------------------------------------------------


def test_registry_composes_msgpack_allowlist_from_state_models() -> None:
    registry = CapabilityRegistry()
    registry.register(_capability("cap_typed", state_models=[_TypedStateDoc]))
    registry.register(_capability("cap_plain"))

    assert registry.msgpack_allowlist() == (
        (_TypedStateDoc.__module__, "_TypedStateDoc"),
    )


@pytest.mark.asyncio
async def test_checkpointer_extends_allowlist_and_keeps_legacy_entry() -> None:
    from fred_runtime.runtime_support.sql_checkpointer import FredSqlCheckpointer
    from sqlalchemy.ext.asyncio import create_async_engine

    engine = create_async_engine("sqlite+aiosqlite://")
    try:
        checkpointer = FredSqlCheckpointer(
            engine,
            extra_msgpack_allowlist=((_TypedStateDoc.__module__, "_TypedStateDoc"),),
        )
        doc = _TypedStateDoc(body="typed")
        restored = checkpointer.serde.loads_typed(checkpointer.serde.dumps_typed(doc))
        assert isinstance(restored, _TypedStateDoc)
        assert restored.body == "typed"

        # The legacy entry stays composed in (handoff rule, #1972).
        legacy = FredSqlCheckpointer._FRED_MSGPACK_ALLOWLIST
        assert (
            "agentic_backend.core.agents.v2.contracts.context",
            "ToolContentKind",
        ) in legacy
    finally:
        await engine.dispose()


@pytest.mark.parametrize("model_name", ["ConfigModel", "StoredConfigModel"])
def test_default_activation_rejects_models_that_require_setup(model_name: str) -> None:
    class RequiresSetup(BaseModel):
        enabled: bool = False

        @model_validator(mode="after")
        def require_setup(self):
            if not self.enabled:
                raise ValueError("Setup is required")
            return self

    capability = _capability("needs_setup", supports_default_activation=True)
    setattr(type(capability), model_name, RequiresSetup)
    with pytest.raises(
        CapabilityRegistrationError, match="empty agent and stored config"
    ):
        CapabilityRegistry().register(capability)


@pytest.mark.parametrize(
    "requirements",
    [
        {
            "config_fields": [
                FieldSpec(key="key", type="string", title="Key", required=True)
            ]
        },
        {"assets": [AssetSlot(key="template", accepted_types=[".docx"], min_count=1)]},
    ],
)
def test_default_activation_rejects_required_inputs(requirements) -> None:
    with pytest.raises(
        CapabilityRegistrationError, match="requires configuration or assets"
    ):
        CapabilityRegistry().register(
            _capability("needs_input", supports_default_activation=True, **requirements)
        )


def test_default_activation_accepts_optional_inputs() -> None:
    registry = CapabilityRegistry()
    registry.register(
        _capability(
            "optional_input",
            supports_default_activation=True,
            assets=[AssetSlot(key="template", accepted_types=[".pptx"])],
        )
    )
    registry.validate(env={})


def test_mcp_cannot_claim_default_activation() -> None:
    from fred_sdk.contracts.capability.mcp import McpCapability

    class Mcp(McpCapability):
        manifest = _capability("external", supports_default_activation=True).manifest

    with pytest.raises(CapabilityRegistrationError, match="native tools only"):
        CapabilityRegistry().register(Mcp())
