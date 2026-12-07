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
`_project_model_catalog_entries` (OBSERV-02 v3, `AGENT-CAPABILITY-RFC.md`
§8.7) — the pure grouping logic behind `GET /agents/models-catalog`.

Pulled out of the route as a standalone function specifically so it's
unit-testable without a running FastAPI app (agent_app.py has no existing
TestClient harness).
"""

from __future__ import annotations

from fred_core.common import ModelConfiguration
from fred_runtime.app.agent_app import (
    _project_model_catalog_entries,
    _project_model_catalog_response,
)
from fred_runtime.model_routing.catalog import ModelCatalog
from fred_runtime.model_routing.contracts import ModelCapability, ModelProfile


def _profile(
    profile_id: str,
    *,
    capability: ModelCapability = ModelCapability.CHAT,
    provider: str | None = "openai",
    name: str | None = "gpt-5.1",
    description: str | None = None,
    display_name: str | None = None,
    supports_thinking: bool = False,
    settings: dict | None = None,
    model_id: str | None = None,
) -> ModelProfile:
    return ModelProfile(
        profile_id=profile_id,
        capability=capability,
        model=ModelConfiguration(provider=provider, name=name, settings=settings),
        description=description,
        model_id=model_id,
        model_display_name=display_name,
        supports_thinking=supports_thinking,
    )


def _catalog(profiles: tuple[ModelProfile, ...]) -> ModelCatalog:
    return ModelCatalog(
        default_profile_by_capability={ModelCapability.CHAT: profiles[0].profile_id}
        if profiles
        else {},
        profiles=profiles,
    )


def test_one_entry_per_distinct_provider_and_name() -> None:
    # Same (provider, name) used by chat and a legacy language profile: one
    # admin enablement decision, while the chat routing subset stays typed.
    catalog = _catalog(
        (
            _profile("chat.openai.gpt51", capability=ModelCapability.CHAT),
            _profile("language.openai.gpt51", capability=ModelCapability.LANGUAGE),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert len(entries) == 1
    assert entries[0].provider == "openai"
    assert entries[0].name == "gpt-5.1"
    assert entries[0].profile_ids == ["chat.openai.gpt51", "language.openai.gpt51"]
    assert entries[0].chat_profile_ids == ["chat.openai.gpt51"]
    assert entries[0].platform_binding is not None


def test_non_chat_profile_before_chat_does_not_hide_the_chat_binding() -> None:
    catalog = ModelCatalog(
        default_profile_by_capability={ModelCapability.CHAT: "chat.openai.gpt51"},
        profiles=(
            _profile("language.openai.gpt51", capability=ModelCapability.LANGUAGE),
            _profile("chat.openai.gpt51", capability=ModelCapability.CHAT),
        ),
    )

    entries = _project_model_catalog_entries(catalog)
    assert len(entries) == 1
    assert entries[0].platform_binding is not None


def test_platform_binding_keeps_safe_effective_settings() -> None:
    catalog = ModelCatalog(
        common_model_settings={"temperature": 0.2, "timeout": {"read": 10}},
        profiles=(
            _profile(
                "chat.gateway.small",
                settings={"base_url": "https://models.example/v1", "max_retries": 2},
            ),
        ),
    )

    binding = _project_model_catalog_entries(catalog)[0].platform_binding

    assert binding is not None
    assert binding.provider == "openai"
    assert binding.settings.base_url == "https://models.example/v1"
    assert binding.settings.temperature == 0.2
    assert binding.settings.max_retries == 2
    assert "timeout" not in binding.settings.model_dump(exclude_none=True)


def test_platform_binding_omits_unsafe_or_ambiguous_catalog_settings() -> None:
    unsafe = _catalog((_profile("chat.unsafe", settings={"api_key": "pod-only"}),))
    assert _project_model_catalog_entries(unsafe)[0].platform_binding is None

    ambiguous = _catalog(
        (
            _profile("chat.a", settings={"temperature": 0.2}),
            _profile("chat.b", settings={"temperature": 0.8}),
        )
    )
    assert _project_model_catalog_entries(ambiguous)[0].platform_binding is None


def test_sibling_profiles_sharing_provider_and_name_are_all_listed() -> None:
    # TEAM-ROUTING-POLICY-RFC.md §7.1: enablement is coarser (provider, name)
    # than routing (profile_id) — profile_ids must carry every sibling so
    # control-plane/frontend can still offer each one once the capability is
    # enabled, and translate any of them back to this entry's capability id.
    catalog = _catalog(
        (
            _profile("chat.openai.gpt51.default", provider="openai", name="gpt-5.1"),
            _profile("chat.openai.gpt51.creative", provider="openai", name="gpt-5.1"),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert len(entries) == 1
    assert entries[0].profile_ids == [
        "chat.openai.gpt51.default",
        "chat.openai.gpt51.creative",
    ]
    assert entries[0].chat_profile_ids == entries[0].profile_ids


def test_distinct_provider_name_pairs_have_their_own_profile_ids() -> None:
    catalog = _catalog(
        (
            _profile("p1", provider="openai", name="gpt-5.1"),
            _profile("p2", provider="azure", name="gpt-5.1"),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    by_provider = {e.provider: e.profile_ids for e in entries}
    assert by_provider == {"openai": ["p1"], "azure": ["p2"]}


def test_distinct_providers_or_names_produce_distinct_entries() -> None:
    catalog = _catalog(
        (
            _profile("p1", provider="openai", name="gpt-5.1"),
            _profile("p2", provider="azure", name="gpt-5.1"),
            _profile("p3", provider="openai", name="gpt-4o"),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert {(e.provider, e.name) for e in entries} == {
        ("openai", "gpt-5.1"),
        ("azure", "gpt-5.1"),
        ("openai", "gpt-4o"),
    }
    assert len({e.id for e in entries}) == 3  # every id is unique too


def test_entry_id_uses_the_shared_fred_sdk_helper() -> None:
    from fred_sdk.contracts.capability.manifest import model_capability_id

    catalog = _catalog((_profile("p1", provider="openai", name="gpt-5.1"),))

    entries = _project_model_catalog_entries(catalog)

    assert entries[0].id == model_capability_id("openai", "gpt-5.1")


# ---------------------------------------------------------------------------
# model_id — explicit model identity for gateways that reuse one wire name
# ---------------------------------------------------------------------------


def test_model_id_separates_profiles_that_share_provider_and_wire_name() -> None:
    # The gateway case: both profiles must send `model: mistral`, but they are
    # two different models for the label, the reasoning toggle and `can_use`.
    from fred_sdk.contracts.capability.manifest import model_capability_id

    catalog = _catalog(
        (
            _profile(
                "chat.gw.small",
                name="mistral",
                model_id="mistral-small",
                display_name="Mistral Small 4",
                supports_thinking=True,
            ),
            _profile(
                "chat.gw.medium",
                name="mistral",
                model_id="mistral-medium",
                display_name="Mistral Medium 3.1",
            ),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert [entry.id for entry in entries] == [
        model_capability_id("openai", "mistral-small"),
        model_capability_id("openai", "mistral-medium"),
    ]
    assert [entry.display_name for entry in entries] == [
        "Mistral Small 4",
        "Mistral Medium 3.1",
    ]
    assert [entry.profile_ids for entry in entries] == [
        ["chat.gw.small"],
        ["chat.gw.medium"],
    ]
    # Aptitude follows the profile that declared it, not its gateway sibling.
    assert [entry.thinking_profile_ids for entry in entries] == [["chat.gw.small"], []]
    # The wire name is untouched on both — that is what reaches the provider.
    assert {entry.name for entry in entries} == {"mistral"}


def test_the_same_profiles_without_model_id_still_merge() -> None:
    # Unchanged behaviour for every catalog authored before the field existed.
    catalog = _catalog(
        (
            _profile("chat.gw.small", name="mistral", display_name="Mistral Small 4"),
            _profile("chat.gw.medium", name="mistral"),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert len(entries) == 1
    assert entries[0].display_name == "Mistral Small 4"
    assert entries[0].profile_ids == ["chat.gw.small", "chat.gw.medium"]


def test_a_profile_with_model_id_never_merges_with_one_without() -> None:
    catalog = _catalog(
        (
            _profile("chat.gw.small", name="mistral", model_id="mistral-small"),
            _profile("chat.gw.plain", name="mistral"),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert [entry.profile_ids for entry in entries] == [
        ["chat.gw.small"],
        ["chat.gw.plain"],
    ]


def test_model_ids_that_normalize_to_one_id_produce_one_entry() -> None:
    # `model_capability_id` normalizes non-id-safe characters, so two spellings
    # can land on one id. Grouping on that id keeps them ONE entry; two entries
    # sharing an id would re-create the merge, hidden behind a by-id union.
    catalog = _catalog(
        (
            _profile("chat.gw.a", name="mistral", model_id="mistral/small"),
            _profile("chat.gw.b", name="mistral", model_id="mistral-small"),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert len(entries) == 1
    assert entries[0].profile_ids == ["chat.gw.a", "chat.gw.b"]


def test_empty_catalog_returns_no_entries() -> None:
    assert _project_model_catalog_entries(_catalog(())) == []


# ---------------------------------------------------------------------------
# thinking_profile_ids (REASON-01, MODEL-REASONING-ENABLEMENT-RFC.md §5.3)
# ---------------------------------------------------------------------------


def test_thinking_profile_ids_is_the_supports_thinking_subset() -> None:
    # The §5.3 case verbatim, and the reason aptitude is per profile: the same
    # (provider, name) is declared twice — reasoning-capable as a chat profile,
    # not as a language one. One model entry, one thinking profile.
    catalog = _catalog(
        (
            _profile(
                "chat.mistral.small",
                capability=ModelCapability.CHAT,
                name="mistral-small-latest",
                supports_thinking=True,
            ),
            _profile(
                "language.mistral.small",
                capability=ModelCapability.LANGUAGE,
                name="mistral-small-latest",
            ),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert len(entries) == 1
    assert entries[0].profile_ids == ["chat.mistral.small", "language.mistral.small"]
    assert entries[0].chat_profile_ids == ["chat.mistral.small"]
    assert entries[0].thinking_profile_ids == ["chat.mistral.small"]


def test_thinking_profile_ids_is_empty_when_no_profile_declares_aptitude() -> None:
    # Empty is what makes the admin row show NO reasoning control at all
    # (§5.3): aptitude is not an administrator's choice.
    catalog = _catalog((_profile("p1"), _profile("p2", name="gpt-4o")))

    entries = _project_model_catalog_entries(catalog)

    assert all(entry.thinking_profile_ids == [] for entry in entries)


def test_thinking_profile_ids_never_leaks_across_models() -> None:
    catalog = _catalog(
        (
            _profile("thinker", name="gpt-5.1", supports_thinking=True),
            _profile("plain", name="gpt-4o"),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert {e.name: e.thinking_profile_ids for e in entries} == {
        "gpt-5.1": ["thinker"],
        "gpt-4o": [],
    }


# NOTE (#2387): `test_reasoning_effort_is_derived_from_the_thinking_profile_settings`
# and its `None` counterpart lived here. `_ModelCatalogEntry.reasoning_effort`
# was a DISPLAY projection — it existed so control-plane could snapshot the
# level and the composer could render "Élevé". The chip is a plain on/off now,
# so the projection has no consumer and is gone.
#
# The setting itself is untouched and still governs behaviour: the pod applies
# `settings.reasoning_effort` from `models_catalog.yaml` at model construction
# (`model_routing/provider.py`, `REASONING_SETTING_KEYS`), which is covered by
# tests/test_model_enforcement.py — not by this projection suite.


# ---------------------------------------------------------------------------
# display_name — ops name the model, the frontend stops guessing
# ---------------------------------------------------------------------------


def test_display_name_is_carried_from_the_declaring_profile() -> None:
    # The whole point of the field: "claude-sonnet-4-6" cannot be turned into
    # "Claude Sonnet 4.6" by any id-splitting rule, because the same hyphen is
    # a variant separator elsewhere ("gpt-4.1-mini"). Ops decide.
    catalog = _catalog(
        (
            _profile(
                "chat.anthropic.claude-sonnet",
                provider="anthropic",
                name="claude-sonnet-4-6",
                display_name="Claude Sonnet 4.6",
            ),
        )
    )

    assert _project_model_catalog_entries(catalog)[0].display_name == (
        "Claude Sonnet 4.6"
    )


def test_display_name_is_none_when_no_profile_declares_one() -> None:
    # None keeps the frontend on its heuristic: the field is additive, so a
    # catalog that never adopts it renders as it always did.
    catalog = _catalog((_profile("p1"),))

    assert _project_model_catalog_entries(catalog)[0].display_name is None


def test_the_first_declaring_profile_names_the_model() -> None:
    # Sibling profiles share one (provider, name) and so one display name.
    # A later sibling only fills a gap the first left; it never overrides a
    # name already declared, so the label cannot depend on YAML ordering
    # between two profiles that both named the model.
    catalog = _catalog(
        (
            _profile(
                "chat.mistral.small",
                provider="openai",
                name="mistral-small-latest",
                display_name="Mistral Small",
            ),
            _profile(
                "language.mistral.small",
                capability=ModelCapability.LANGUAGE,
                provider="openai",
                name="mistral-small-latest",
                display_name="Mistral Small (language)",
            ),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert len(entries) == 1
    assert entries[0].display_name == "Mistral Small"


def test_a_later_sibling_can_name_an_unnamed_model() -> None:
    catalog = _catalog(
        (
            _profile("chat.mistral.small", name="mistral-small-latest"),
            _profile(
                "language.mistral.small",
                capability=ModelCapability.LANGUAGE,
                name="mistral-small-latest",
                display_name="Mistral Small",
            ),
        )
    )

    assert _project_model_catalog_entries(catalog)[0].display_name == "Mistral Small"


def test_display_name_never_leaks_across_models() -> None:
    catalog = _catalog(
        (
            _profile(
                "named", name="mistral-small-latest", display_name="Mistral Small"
            ),
            _profile("unnamed", name="gpt-4o"),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert {e.name: e.display_name for e in entries} == {
        "mistral-small-latest": "Mistral Small",
        "gpt-4o": None,
    }


# ---------------------------------------------------------------------------
# _project_model_catalog_response — the two pod-owned precedence levels
# control-plane needs to predict the routed chat model (#2387)
# ---------------------------------------------------------------------------


def test_response_advertises_the_pod_chat_default() -> None:
    catalog = _catalog((_profile("chat.a"), _profile("chat.b", name="gpt-4.1")))
    response = _project_model_catalog_response(catalog)
    assert response.default_chat_profile_id == "chat.a"


def test_response_infers_single_manual_chat_default() -> None:
    catalog = ModelCatalog(
        default_profile_by_capability={}, profiles=(_profile("chat.a"),)
    )
    response = _project_model_catalog_response(catalog)
    assert response.default_chat_profile_id == "chat.a"


def test_response_chat_default_is_none_with_multiple_manual_chat_profiles() -> None:
    catalog = ModelCatalog(
        default_profile_by_capability={},
        profiles=(_profile("chat.a"), _profile("chat.b", name="gpt-4.1")),
    )
    response = _project_model_catalog_response(catalog)
    assert response.default_chat_profile_id is None


def test_response_advertises_static_chat_agent_overrides() -> None:
    catalog = ModelCatalog(
        default_profile_by_capability={ModelCapability.CHAT: "chat.a"},
        profiles=(_profile("chat.a"), _profile("chat.b", name="gpt-4.1")),
        agent_profile_overrides={"rico": "chat.b"},
    )
    response = _project_model_catalog_response(catalog)
    assert response.agent_chat_profile_overrides == {"rico": "chat.b"}


def test_response_drops_a_non_chat_static_override() -> None:
    """Mirrors the runtime's own skip: a static override naming a profile of a
    different capability can never route a chat turn, so advertising it would
    make control-plane predict a model the pod would not use."""

    catalog = ModelCatalog(
        default_profile_by_capability={ModelCapability.CHAT: "chat.a"},
        profiles=(
            _profile("chat.a"),
            _profile("embed.a", capability=ModelCapability.EMBEDDING, name="embed-3"),
        ),
        agent_profile_overrides={"rico": "embed.a"},
    )
    response = _project_model_catalog_response(catalog)
    assert response.agent_chat_profile_overrides == {}


def test_response_drops_a_static_override_naming_an_absent_profile() -> None:
    catalog = ModelCatalog(
        default_profile_by_capability={ModelCapability.CHAT: "chat.a"},
        profiles=(_profile("chat.a"),),
        agent_profile_overrides={"rico": "ghost"},
    )
    response = _project_model_catalog_response(catalog)
    assert response.agent_chat_profile_overrides == {}


def test_response_keeps_only_the_chat_entries_of_a_mixed_override_map() -> None:
    catalog = ModelCatalog(
        default_profile_by_capability={ModelCapability.CHAT: "chat.a"},
        profiles=(
            _profile("chat.a"),
            _profile("chat.b", name="gpt-4.1"),
            _profile("embed.a", capability=ModelCapability.EMBEDDING, name="embed-3"),
        ),
        agent_profile_overrides={"rico": "chat.b", "vito": "embed.a", "nico": "ghost"},
    )
    response = _project_model_catalog_response(catalog)
    assert response.agent_chat_profile_overrides == {"rico": "chat.b"}


def test_response_models_match_the_entries_projection() -> None:
    """The response must not re-derive the inventory — same list, same order."""

    catalog = _catalog((_profile("chat.a"), _profile("chat.b", name="gpt-4.1")))
    response = _project_model_catalog_response(catalog)
    assert response.models == _project_model_catalog_entries(catalog)


def test_vision_declaration_is_used_by_chat_without_public_projection() -> None:
    profile = ModelProfile.model_validate(
        {
            **_profile("chat.vision", name="gpt-4o").model_dump(),
            "supports_vision": True,
        }
    )
    catalog = _catalog((profile,))

    assert profile.supports_vision is True
    assert "supports_vision" not in profile.model_dump()
    assert (
        "vision_profile_ids"
        not in _project_model_catalog_entries(catalog)[0].model_dump()
    )
    assert (
        "vision_profile_ids"
        not in _project_model_catalog_response(catalog).model_dump()
    )


def test_reasoning_efforts_lists_only_profiles_with_selectable_levels() -> None:
    levelled = ModelProfile(
        profile_id="chat.gpt.levels",
        capability=ModelCapability.CHAT,
        model=ModelConfiguration(provider="openai", name="gpt-5.1"),
        supports_thinking=True,
        reasoning_efforts=("high", "low"),
    )
    catalog = _catalog(
        (
            levelled,
            _profile(
                "chat.gpt.onoff",
                supports_thinking=True,
                settings={"reasoning_effort": "high"},
            ),
        )
    )

    entries = _project_model_catalog_entries(catalog)

    assert entries[0].reasoning_efforts == {"chat.gpt.levels": ["low", "high"]}


def test_thinking_profile_with_nothing_to_send_reports_no_levels() -> None:
    single = ModelProfile(
        profile_id="chat.gpt.single",
        capability=ModelCapability.CHAT,
        model=ModelConfiguration(provider="openai", name="gpt-5.1"),
        supports_thinking=True,
        reasoning_efforts=("high",),
    )
    catalog = _catalog((single, _profile("chat.gpt.bare", supports_thinking=True)))

    (entry,) = _project_model_catalog_entries(catalog)

    # A single level is on/off (absent); no level and no own value: empty.
    assert entry.reasoning_efforts == {"chat.gpt.bare": []}
