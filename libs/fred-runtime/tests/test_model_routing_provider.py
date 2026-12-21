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
Offline unit tests for `RoutedChatModelFactory` / `provider.py` — new
scaffolding, since this module had zero existing unit coverage before the
platform-wide model binding override feature (only `ModelRoutingResolver`,
`resolve_team_override`, and catalog loading were covered, in
`test_model_routing.py`).

Focus: the platform-binding bypass added to `select()` and the
`usable_model_ids` gate-skip added to `build_for_chat` — both must be correct
independently of everything the resolver/team-policy layers already do,
which `test_model_routing.py` continues to cover on its own.

Trusted-channel hardening: the platform binding moved from the client-forwarded
`RuntimeContext.platform_model_bindings` (removed) to the TRUSTED
`BoundRuntimeContext.platform_chat_model_binding`, and the bypass is now
chat-only (V1 scope) rather than capability-generic. Tests below exercise the
new field and prove a value smuggled onto `RuntimeContext` (which no longer
has a field for it at all) cannot reach `select()`.

No mocks, no network, no filesystem side effects. `FakeListChatModel`
(langchain_core's own test double) stands in for a real chat model so
`build_for_chat`'s `isinstance(model, BaseChatModel)` check has something
real to check against.
"""

from __future__ import annotations

import httpx
import pytest
from fred_core.common import ModelConfiguration
from fred_runtime.model_routing.catalog import ModelCatalog
from fred_runtime.model_routing.contracts import (
    ModelCapability,
    ModelNotUsableError,
    ModelProfile,
    ModelRoutingPolicy,
    ModelSelection,
    ModelSelectionRequest,
    ModelSelectionSource,
    TeamRoutingProfileDriftError,
)
from fred_runtime.model_routing.provider import (
    ModelProvider,
    RoutedChatModelFactory,
    _react_input_limit,
)
from fred_runtime.model_routing.resolver import ModelRoutingResolver
from fred_runtime.runtime_support.context_compaction import compaction_threshold_percent
from fred_runtime.runtime_support.llm_diagnostics import (
    MODEL_ID_METADATA,
    MODEL_ROUTE_METADATA,
    REACT_INPUT_LIMIT_METADATA,
)
from fred_runtime.support.reasoning_replay import replays_native_reasoning
from fred_sdk.contracts.capability.manifest import model_capability_id
from fred_sdk.contracts.context import (
    BoundRuntimeContext,
    ModelBinding,
    PortableContext,
    PortableEnvironment,
    RuntimeContext,
)
from fred_sdk.contracts.models import AgentDefinition, ExecutionCategory
from langchain_anthropic import ChatAnthropic
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_openai import ChatOpenAI
from pydantic import SecretStr

# ---------------------------------------------------------------------------
# Fixtures / test doubles
# ---------------------------------------------------------------------------


class _FakeAgentDefinition(AgentDefinition):
    """`AgentDefinition` declares no abstract methods of its own — a bare
    subclass is instantiable and is all `select`/`build_for_chat` need
    (they only read `definition.agent_id`)."""


def _agent_definition(agent_id: str = "rico") -> AgentDefinition:
    return _FakeAgentDefinition(
        agent_id=agent_id,
        role="role",
        description="description",
        execution_category=ExecutionCategory.REACT,
    )


def _model_config(
    provider: str = "openai", name: str = "gpt-4o", settings: dict | None = None
) -> ModelConfiguration:
    return ModelConfiguration(provider=provider, name=name, settings=settings or {})


def _profile(
    profile_id: str,
    capability: ModelCapability = ModelCapability.CHAT,
    provider: str = "openai",
    name: str = "gpt-4o",
) -> ModelProfile:
    return ModelProfile(
        profile_id=profile_id,
        capability=capability,
        model=_model_config(provider=provider, name=name),
    )


def _policy(
    *,
    profile_id: str = "default.chat",
    capability: ModelCapability = ModelCapability.CHAT,
    agent_profile_overrides: dict[str, str] | None = None,
    extra_profiles: tuple[ModelProfile, ...] = (),
) -> ModelRoutingPolicy:
    return ModelRoutingPolicy(
        default_profile_by_capability={capability: profile_id},
        profiles=(_profile(profile_id, capability=capability), *extra_profiles),
        agent_profile_overrides=agent_profile_overrides or {},
    )


def _portable_context() -> PortableContext:
    return PortableContext(
        request_id="req-1",
        correlation_id="corr-1",
        actor="tester",
        tenant="tenant-1",
        environment=PortableEnvironment.DEV,
    )


def _binding(
    *,
    runtime_context: RuntimeContext | None = None,
    usable_model_ids: tuple[str, ...] | None = None,
    platform_chat_model_binding: ModelBinding | None = None,
) -> BoundRuntimeContext:
    return BoundRuntimeContext(
        runtime_context=runtime_context or RuntimeContext(),
        portable_context=_portable_context(),
        usable_model_ids=usable_model_ids,
        platform_chat_model_binding=platform_chat_model_binding,
    )


class _RaisingResolver:
    """Stands in for `ModelRoutingResolver` and fails the test if it is ever
    consulted — used to prove the platform-binding bypass in `select()` is
    unconditional and returns before the resolver runs at all."""

    def resolve(self, request: ModelSelectionRequest) -> ModelSelection:
        raise AssertionError(
            f"resolver.resolve() must not be called when a platform binding "
            f"exists for capability={request.capability!r}"
        )

    def profile_or_none(self, profile_id: str) -> ModelProfile | None:
        raise AssertionError("resolver.profile_or_none() must not be called")


class _RecordingProvider(ModelProvider):
    """Real `ModelProvider` double: records the `ModelConfiguration` it was
    asked to build and returns a `FakeListChatModel` so `build_for_chat`'s
    `isinstance(model, BaseChatModel)` check passes."""

    def __init__(self) -> None:
        self.calls: list[tuple[ModelConfiguration, ModelCapability]] = []

    def build_model(
        self, model_config: ModelConfiguration, *, capability: ModelCapability
    ) -> object:
        self.calls.append((model_config, capability))
        return FakeListChatModel(responses=["ok"])


def _factory(
    *, resolver: object, provider: ModelProvider | None = None
) -> RoutedChatModelFactory:
    return RoutedChatModelFactory(resolver=resolver, provider=provider)  # type: ignore[arg-type]


def test_routed_model_carries_the_pod_compaction_threshold() -> None:
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(_policy()),
        provider=_RecordingProvider(),
        context_compaction_threshold_percent=42,
    )
    for model_factory in (factory, factory.with_provider(_RecordingProvider())):
        result, _ = model_factory.build_for_chat(
            definition=_agent_definition(), binding=_binding()
        )
        assert compaction_threshold_percent(result) == 42


def test_routed_model_uses_the_smaller_served_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _ProviderWithNativeProfile(_RecordingProvider):
        def build_model(self, model_config, *, capability):
            return FakeListChatModel(
                responses=["ok"], profile={"max_input_tokens": 128_000}
            )

    monkeypatch.setenv("OPENAI_API_KEY", "offline-test")
    manual = _profile("manual", name="same-wire-name").model_copy(
        update={"context_window_tokens": 128_000, "max_output_tokens": 2048}
    )
    matching = manual.model_copy(
        update={
            "model": _model_config(
                name="same-wire-name",
                settings={"base_url": "https://gateway.example/v1/"},
            )
        }
    )
    other = manual.model_copy(
        update={
            "profile_id": "unrelated-endpoint",
            "model": _model_config(
                name="same-wire-name", settings={"base_url": "https://other.example/v1"}
            ),
        }
    )
    catalog = ModelCatalog.model_validate(
        {
            "profiles": (matching, other),
            "default_profile_by_capability": {"chat": "manual"},
            "discovery": [
                {"source_id": "gateway", "base_url": "https://gateway.example/v1"}
            ],
        }
    ).resolve_discovery(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "id": "same-wire-name",
                            "max_model_len": 32_768,
                            "max_input_tokens": 30_000,
                            "max_output_tokens": 2048,
                        },
                    ]
                },
            )
        )
    )
    factory = RoutedChatModelFactory(
        resolver=ModelRoutingResolver(catalog.to_policy()),
        provider=_ProviderWithNativeProfile(),
        catalog=catalog,
    )
    model, _ = factory.build_for_chat(
        definition=_agent_definition(), binding=_binding()
    )
    assert (model.metadata or {}).get(REACT_INPUT_LIMIT_METADATA) == 30_000
    assert model.profile == {"max_input_tokens": 128_000}
    other_model, _ = factory.build_for_chat(
        definition=_agent_definition(),
        binding=_binding(),
        profile_id="unrelated-endpoint",
    )
    assert (other_model.metadata or {}).get(REACT_INPUT_LIMIT_METADATA) == 125_952
    binding = ModelBinding.model_validate(
        {
            "provider": "openai",
            "name": "same-wire-name",
            "settings": {"base_url": "https://gateway.example/v1"},
        }
    )
    forced_model, selection = factory.build_for_chat(
        definition=_agent_definition(),
        binding=_binding(platform_chat_model_binding=binding),
    )
    assert selection.source == ModelSelectionSource.PLATFORM_BINDING
    assert (forced_model.metadata or {}).get(REACT_INPUT_LIMIT_METADATA) == 30_000


def test_nominal_token_limit_is_not_used_for_a_gateway_from_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    monkeypatch.setenv("OPENAI_BASE_URL", "https://gateway.invalid/v1")
    openai_model = ChatOpenAI(
        model="gpt-4.1-mini",
        api_key=SecretStr("offline-test"),
        profile={"max_input_tokens": 1_047_576},
    )
    assert (
        _react_input_limit(openai_model, _model_config(name="gpt-4.1-mini"), None)
        is None
    )

    monkeypatch.delenv("ANTHROPIC_API_URL", raising=False)
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://gateway.invalid")
    claude = ChatAnthropic(
        model_name="claude-sonnet-4-6",
        api_key=SecretStr("offline-test"),
        profile={"max_input_tokens": 1_000_000},
        timeout=None,
        stop=None,
    )
    assert (
        _react_input_limit(
            claude, _model_config(provider="anthropic", name="claude-sonnet-4-6"), None
        )
        is None
    )


def test_mistral_replay_is_selected_per_profile_on_a_shared_model() -> None:
    class _SharedProvider(_RecordingProvider):
        model = ChatOpenAI(model="mistral", api_key=SecretStr("offline-test"))

        def build_model(self, model_config, *, capability):
            return self.model

    gateway = _profile("gateway", name="mistral")
    native = _profile("native", name="mistral").model_copy(
        update={"replay_mistral_thinking": True}
    )
    provider = _SharedProvider()
    factory = _factory(
        resolver=ModelRoutingResolver(
            ModelRoutingPolicy(
                default_profile_by_capability={
                    ModelCapability.CHAT: gateway.profile_id
                },
                profiles=(gateway, native),
            ),
        ),
        provider=provider,
    )

    native_model, _ = factory.build_for_chat(
        definition=_agent_definition(), binding=_binding(), profile_id=native.profile_id
    )
    gateway_model, _ = factory.build_for_chat(
        definition=_agent_definition(), binding=_binding()
    )

    assert replays_native_reasoning(native_model)
    assert not replays_native_reasoning(gateway_model)
    assert type(provider.model) is ChatOpenAI
    assert isinstance(native_model, ChatOpenAI) and isinstance(
        gateway_model, ChatOpenAI
    )
    assert (
        native_model.async_client
        is gateway_model.async_client
        is provider.model.async_client
    )

    history = [
        AIMessage(
            content="",
            tool_calls=[{"name": "docs.search", "id": "call-1", "args": {}}],
        ),
        ToolMessage("Unknown tool", tool_call_id="call-1"),
    ]
    for model in (native_model, gateway_model):
        wire = model._get_request_payload(history)["messages"]
        assert wire[0]["tool_calls"][0]["function"]["name"] == "docs_search"
    assert (
        provider.model._get_request_payload(history)["messages"][0]["tool_calls"][0][
            "function"
        ]["name"]
        == "docs.search"
    )


def test_invocation_metadata_uses_model_identity_and_distinct_routes() -> None:
    class _SharedProvider(_RecordingProvider):
        model = FakeListChatModel(responses=["ok"])

        def build_model(self, model_config, *, capability):
            return self.model

    primary = _profile("Medium").model_copy(update={"model_id": "explicit-id"})
    secondary = primary.model_copy(update={"profile_id": "Medium secondary"})
    provider = _SharedProvider()
    factory = _factory(
        resolver=ModelRoutingResolver(
            ModelRoutingPolicy(
                default_profile_by_capability={
                    ModelCapability.CHAT: primary.profile_id
                },
                profiles=(primary, secondary),
                agent_profile_overrides={"secondary": secondary.profile_id},
            )
        ),
        provider=provider,
    )
    first, first_selection = factory.build_for_chat(
        definition=_agent_definition(), binding=_binding()
    )
    second, second_selection = factory.build_for_chat(
        definition=_agent_definition("secondary"), binding=_binding()
    )
    direct, direct_selection = factory.build_for_chat(
        definition=_agent_definition(),
        binding=_binding(
            platform_chat_model_binding=ModelBinding(provider="openai", name="wire")
        ),
    )
    identity = model_capability_id("openai", "explicit-id")
    assert first_selection.capability_id == second_selection.capability_id == identity
    for model, key, route in (
        (first, identity, "Medium"),
        (second, identity, "Medium secondary"),
        (direct, direct_selection.capability_id, "Platform binding"),
    ):
        assert model.metadata is not None
        assert model.metadata[MODEL_ID_METADATA] == key
        assert model.metadata[MODEL_ROUTE_METADATA] == route
    assert direct_selection.capability_id == model_capability_id("openai", "wire")
    assert MODEL_ROUTE_METADATA not in (provider.model.metadata or {})


# ---------------------------------------------------------------------------
# select() — platform binding bypass
# ---------------------------------------------------------------------------


class TestSelectPlatformBindingBypass:
    def test_platform_binding_wins_and_resolver_is_never_consulted(self) -> None:
        binding = ModelBinding(provider="ollama", name="internal-model")
        factory = _factory(resolver=_RaisingResolver())

        selection = factory.select(
            definition=_agent_definition(),
            binding=_binding(platform_chat_model_binding=binding),
            capability=ModelCapability.CHAT,
        )

        assert selection.source == ModelSelectionSource.PLATFORM_BINDING
        assert selection.capability == ModelCapability.CHAT
        assert selection.profile_id == "platform-binding:chat"
        assert selection.model.provider == "ollama"
        assert selection.model.name == "internal-model"

    def test_platform_binding_wins_over_matching_static_override(self) -> None:
        # A real resolver whose *static* agent_profile_overrides would pick a
        # distinctly different model if it were ever consulted.
        policy = _policy(
            agent_profile_overrides={"rico": "override.chat"},
            extra_profiles=(
                _profile("override.chat", provider="azure", name="static-override"),
            ),
        )
        resolver = ModelRoutingResolver(policy)
        platform_binding = ModelBinding(provider="ollama", name="internal-model")
        factory = _factory(resolver=resolver)

        selection = factory.select(
            definition=_agent_definition("rico"),
            binding=_binding(platform_chat_model_binding=platform_binding),
            capability=ModelCapability.CHAT,
        )

        assert selection.source == ModelSelectionSource.PLATFORM_BINDING
        assert selection.model.provider == "ollama"
        assert selection.model.name == "internal-model"
        # The static override, if it had won, would have produced this model —
        # confirm it did not.
        assert selection.model.name != "static-override"

    def test_platform_binding_wins_over_user_choice_and_team_levels(self) -> None:
        # No static override: the user choice, the recommendation and the team
        # default would each resolve if the binding did not short-circuit.
        resolver = ModelRoutingResolver(_policy())
        platform_binding = ModelBinding(provider="ollama", name="internal-model")
        runtime_context = RuntimeContext(
            chat_default_profile_id="default.chat",
            chat_profile_id="default.chat",
        )
        factory = _factory(resolver=resolver)

        selection = factory.select(
            definition=_agent_definition("rico"),
            binding=_binding(
                runtime_context=runtime_context,
                platform_chat_model_binding=platform_binding,
            ),
            capability=ModelCapability.CHAT,
        )

        assert selection.source == ModelSelectionSource.PLATFORM_BINDING
        assert selection.model.provider == "ollama"
        assert selection.model.name == "internal-model"

    @pytest.mark.parametrize(
        "capability",
        [ModelCapability.EMBEDDING, ModelCapability.LANGUAGE, ModelCapability.IMAGE],
    )
    def test_platform_binding_never_applies_outside_chat_in_v1(
        self, capability: ModelCapability
    ) -> None:
        """V1 scope: the platform binding is chat-only. Even
        when `platform_chat_model_binding` is set, a non-chat capability
        request must fall through to the resolver untouched — proving
        `select()`'s capability check, not just the (now chat-only) field
        name, actually gates the bypass."""
        binding = ModelBinding.model_validate(
            {
                "provider": "vertex-ai",
                "name": "text-embedding-004",
                "settings": {"project": "proj-1", "location": "us-central1"},
            }
        )
        resolver = ModelRoutingResolver(_policy(capability=capability))
        factory = _factory(resolver=resolver)

        selection = factory.select(
            definition=_agent_definition(),
            binding=_binding(platform_chat_model_binding=binding),
            capability=capability,
        )

        assert selection.source == ModelSelectionSource.DEFAULT
        assert selection.model.provider != "vertex-ai"

    def test_forged_runtime_context_field_cannot_reach_select(self) -> None:
        """A caller-supplied `RuntimeContext` cannot express a platform
        binding at all — the field was removed entirely from the
        client-forwarded contract. Constructing it with the old kwarg is
        silently ignored (unknown field), and `select()` still falls through
        to the resolver exactly as if no platform binding existed."""
        runtime_context = RuntimeContext.model_validate(
            {
                "platform_model_bindings": {
                    "chat": {"provider": "attacker", "name": "forged-model"}
                }
            }
        )
        assert not hasattr(runtime_context, "platform_model_bindings")
        resolver = ModelRoutingResolver(_policy())
        factory = _factory(resolver=resolver)

        selection = factory.select(
            definition=_agent_definition("rico"),
            binding=_binding(runtime_context=runtime_context),
            capability=ModelCapability.CHAT,
        )

        assert selection.source == ModelSelectionSource.DEFAULT
        assert selection.model.provider != "attacker"

    def test_no_platform_binding_regression_unchanged(self) -> None:
        """No platform binding at all: fully existing resolver/team-policy
        behavior, exercised exactly as before this feature."""
        resolver = ModelRoutingResolver(_policy())
        factory = _factory(resolver=resolver)

        selection = factory.select(
            definition=_agent_definition("rico"),
            binding=_binding(runtime_context=RuntimeContext()),
            capability=ModelCapability.CHAT,
        )

        assert selection.source == ModelSelectionSource.DEFAULT
        assert selection.profile_id == "default.chat"

    def test_no_platform_binding_team_policy_drift_still_raises(self) -> None:
        """Regression guard: team routing policy naming a profile absent from
        this deployment's catalog still raises `TeamRoutingProfileDriftError`
        exactly as before, when no platform binding masks it."""
        resolver = ModelRoutingResolver(_policy())
        runtime_context = RuntimeContext(chat_default_profile_id="ghost.profile")
        factory = _factory(resolver=resolver)

        with pytest.raises(TeamRoutingProfileDriftError):
            factory.select(
                definition=_agent_definition("rico"),
                binding=_binding(runtime_context=runtime_context),
                capability=ModelCapability.CHAT,
            )


# ---------------------------------------------------------------------------
# build_for_chat() — usable_model_ids gate skip for platform-bound selections
# ---------------------------------------------------------------------------


class TestBuildForChatUsableModelIdsGateSkip:
    def test_platform_binding_preserves_reasoning_when_enabled(self) -> None:
        """A platform binding is the complete model configuration for this
        selection path, so its typed reasoning setting must reach the provider
        when the platform reasoning toggle enables that concrete model."""
        binding_model = ModelBinding.model_validate(
            {
                "provider": "openai",
                "name": "gpt-5",
                "settings": {"reasoning_effort": "high"},
            }
        )
        provider = _RecordingProvider()
        factory = _factory(resolver=_RaisingResolver(), provider=provider)

        factory.build_for_chat(
            definition=_agent_definition(),
            binding=_binding(
                runtime_context=RuntimeContext(
                    reasoning_enabled_model_ids=[
                        model_capability_id("openai", "gpt-5")
                    ],
                    reasoning=True,
                ),
                platform_chat_model_binding=binding_model,
            ),
        )

        built_config, _ = provider.calls[0]
        assert built_config.settings is not None
        assert built_config.settings["reasoning_effort"] == "high"

    def test_platform_binding_bypasses_empty_usable_model_ids(self) -> None:
        """THE critical gate-bypass regression test. Without the
        `selection.source != PLATFORM_BINDING` guard in `build_for_chat`,
        every team's every turn breaks the moment a platform binding is set
        on any ReBAC-enabled deployment, because a platform-bound
        (provider, name) pair by design may not correspond to any
        pod-declared, ReBAC-admitted capability id. `usable_model_ids=()`
        (empty, not None) is the sharpest version of that: ReBAC active,
        nothing enabled for this team at all — and it must still not raise.
        """
        binding_model = ModelBinding(provider="ollama", name="internal-model")
        provider = _RecordingProvider()
        factory = _factory(resolver=_RaisingResolver(), provider=provider)

        model, selection = factory.build_for_chat(
            definition=_agent_definition(),
            binding=_binding(
                usable_model_ids=(), platform_chat_model_binding=binding_model
            ),
        )

        assert selection.source == ModelSelectionSource.PLATFORM_BINDING
        assert isinstance(model, BaseChatModel)
        assert len(provider.calls) == 1
        built_config, built_capability = provider.calls[0]
        assert built_config.provider == "ollama"
        assert built_config.name == "internal-model"
        assert built_capability == ModelCapability.CHAT

    def test_non_platform_selection_still_gated_by_usable_model_ids(self) -> None:
        """Regression guard: the ReBAC gate itself is untouched for every
        selection source other than PLATFORM_BINDING."""
        resolver = ModelRoutingResolver(_policy())
        provider = _RecordingProvider()
        factory = _factory(resolver=resolver, provider=provider)

        with pytest.raises(ModelNotUsableError):
            factory.build_for_chat(
                definition=_agent_definition("rico"),
                binding=_binding(runtime_context=RuntimeContext(), usable_model_ids=()),
            )
        assert provider.calls == []

    def test_no_platform_binding_no_rebac_restriction_unchanged(self) -> None:
        """Regression guard: `usable_model_ids=None` (ReBAC disabled) with no
        platform binding builds successfully exactly as before."""
        resolver = ModelRoutingResolver(_policy())
        provider = _RecordingProvider()
        factory = _factory(resolver=resolver, provider=provider)

        model, selection = factory.build_for_chat(
            definition=_agent_definition("rico"),
            binding=_binding(runtime_context=RuntimeContext(), usable_model_ids=None),
        )

        assert selection.source == ModelSelectionSource.DEFAULT
        assert isinstance(model, BaseChatModel)


# ---------------------------------------------------------------------------
# build_chat_for_profile() — platform helpers outside any agent turn
# ---------------------------------------------------------------------------


def _helper_policy() -> ModelRoutingPolicy:
    return ModelRoutingPolicy(
        default_profile_by_capability={ModelCapability.CHAT: "default.chat"},
        profiles=(
            ModelProfile(
                profile_id="default.chat",
                capability=ModelCapability.CHAT,
                model=_model_config(
                    name="gpt-5", settings={"reasoning_effort": "high"}
                ),
                supports_thinking=True,
            ),
            _profile("rico.chat", name="other"),
            _profile("embed", name="embedder", capability=ModelCapability.EMBEDDING),
        ),
        agent_profile_overrides={"rico": "rico.chat"},
    )


class TestBuildChatForProfile:
    def test_none_builds_the_pod_default_without_reasoning(self) -> None:
        provider = _RecordingProvider()
        factory = _factory(
            resolver=ModelRoutingResolver(_helper_policy()), provider=provider
        )

        model, name, plain = factory.build_chat_for_profile(None)

        assert isinstance(model, BaseChatModel)
        assert name == "gpt-5"
        assert plain is None
        assert len(provider.calls) == 1
        built_config, built_capability = provider.calls[0]
        assert built_capability == ModelCapability.CHAT
        assert "reasoning_effort" not in (built_config.settings or {})

    def test_a_known_chat_profile_is_built(self) -> None:
        provider = _RecordingProvider()
        factory = _factory(
            resolver=ModelRoutingResolver(_helper_policy()), provider=provider
        )

        _model, name, _plain = factory.build_chat_for_profile("rico.chat")

        assert name == "other"
        assert provider.calls[0][0].name == "other"

    @pytest.mark.parametrize(
        ("profile_id", "reason"),
        [
            ("gone.chat", "not in this pod's catalog"),
            ("embed", "not a chat profile (embedding)"),
        ],
    )
    def test_unknown_or_non_chat_profile_falls_back_to_the_default(
        self, profile_id: str, reason: str, caplog: pytest.LogCaptureFixture
    ) -> None:
        factory = _factory(
            resolver=ModelRoutingResolver(_helper_policy()),
            provider=_RecordingProvider(),
        )

        _model, name, plain = factory.build_chat_for_profile(
            profile_id, reasoning_effort="high"
        )

        assert name == "gpt-5"
        assert plain is not None  # the reasoning model and its fallback
        (warning,) = [
            r.getMessage() for r in caplog.records if profile_id in r.getMessage()
        ]
        assert reason in warning

    def test_on_keeps_an_on_off_profile_setting(self) -> None:
        provider = _RecordingProvider()
        factory = _factory(
            resolver=ModelRoutingResolver(_helper_policy()), provider=provider
        )

        # No declared levels: any non-off choice means "on" at the profile's value.
        _m, _n, plain = factory.build_chat_for_profile(
            "default.chat", reasoning_effort="low"
        )
        factory.build_chat_for_profile(None, reasoning_effort="medium")

        sent = [(c.settings or {}).get("reasoning_effort") for c, _ in provider.calls]
        # Each build: the plain fallback first, then the reasoning model.
        assert sent == [None, "high", None, "high"]
        assert plain is not None

    def test_reasoning_is_ignored_without_supports_thinking(self) -> None:
        policy = _helper_policy()
        no_aptitude = ModelProfile(
            profile_id="plain.chat",
            capability=ModelCapability.CHAT,
            model=_model_config(name="plain"),
        )
        policy = policy.model_copy(update={"profiles": (*policy.profiles, no_aptitude)})
        provider = _RecordingProvider()
        factory = _factory(resolver=ModelRoutingResolver(policy), provider=provider)

        _m, _n, plain = factory.build_chat_for_profile(
            "plain.chat", reasoning_effort="high"
        )

        assert "reasoning_effort" not in (provider.calls[0][0].settings or {})
        assert plain is None
        assert (
            factory.build_chat_for_profile("rico.chat", reasoning_effort="high")[2]
            is None
        )

    @pytest.mark.parametrize(
        ("levels", "sent"), [(("high",), "high"), (None, None)], ids=["one", "none"]
    )
    def test_thinking_profile_without_own_effort(
        self, levels: tuple[str, ...] | None, sent: str | None
    ) -> None:
        # One declared level is "on"; with neither a level nor its own value
        # there is nothing to send, so any choice builds without reasoning.
        thinking = ModelProfile(
            profile_id="think.chat",
            capability=ModelCapability.CHAT,
            model=_model_config(name="think"),
            supports_thinking=True,
            reasoning_efforts=levels,  # type: ignore[arg-type]
        )
        policy = _helper_policy()
        policy = policy.model_copy(update={"profiles": (*policy.profiles, thinking)})
        provider = _RecordingProvider()
        factory = _factory(resolver=ModelRoutingResolver(policy), provider=provider)

        _m, _n, plain = factory.build_chat_for_profile(
            "think.chat", reasoning_effort="low"
        )

        assert (provider.calls[-1][0].settings or {}).get("reasoning_effort") == sent
        assert (plain is not None) == (sent is not None)
        assert thinking.reasoning_on_effort == sent

    @pytest.mark.parametrize(
        ("levels", "choice", "sent"),
        [
            (("low", "medium", "high"), "low", "low"),
            (("low", "medium", "high"), "off", None),
            (("low", "high"), "medium", "high"),  # tie: the stronger level
            (("medium", "high"), "low", "medium"),
            (("low", "medium"), "high", "medium"),
        ],
    )
    def test_declared_levels_clamp_the_choice_for_this_call_only(
        self, levels: tuple[str, ...], choice: str, sent: str | None
    ) -> None:
        levelled = ModelProfile(
            profile_id="gpt.levels",
            capability=ModelCapability.CHAT,
            model=_model_config(
                name="gpt-5.1", settings={"reasoning_effort": levels[-1]}
            ),
            supports_thinking=True,
            reasoning_efforts=levels,  # type: ignore[arg-type]
        )
        policy = _helper_policy()
        policy = policy.model_copy(update={"profiles": (*policy.profiles, levelled)})
        provider = _RecordingProvider()
        factory = _factory(resolver=ModelRoutingResolver(policy), provider=provider)

        _m, _n, plain = factory.build_chat_for_profile(
            "gpt.levels", reasoning_effort=choice
        )

        assert (provider.calls[-1][0].settings or {}).get("reasoning_effort") == sent
        assert (plain is not None) == (sent is not None)
        # The shared catalog config is never mutated.
        assert levelled.model.settings == {"reasoning_effort": levels[-1]}

    def test_missing_chat_default_raises(self) -> None:
        resolver = ModelRoutingResolver(
            _policy(profile_id="embed", capability=ModelCapability.EMBEDDING)
        )
        with pytest.raises(ValueError):
            _factory(resolver=resolver).build_chat_for_profile(None)
