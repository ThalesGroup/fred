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

"""Admin capability-enablement API contract (CAPAB-01 / #1980, RFC §8.5)."""

from __future__ import annotations

from typing import Any, Literal

from fred_sdk.contracts.capability.manifest import TeamScopePolicy
from fred_sdk.contracts.context import ModelBinding
from fred_sdk.contracts.models import FieldSpec
from pydantic import BaseModel, Field, field_validator

PersonalScope = Literal["enabled", "disabled", "default"]


class ImpactedInstanceSummary(BaseModel):
    """One agent instance affected by a capability change (admin drill-down)."""

    agent_instance_id: str
    team_id: str
    display_name: str


class CapabilityEnablementItem(BaseModel):
    """One capability's admin-facing scope + enablement state (RFC §8.5)."""

    id: str
    # Mirrors `CapabilityCatalogEntry`: provenance travels as its own fields
    # because `id` is a composite mangled to be colon-free for OpenFGA, and
    # `version` is absent for kinds that have none rather than defaulted.
    runtime_id: str | None = None
    source_id: str | None = None
    name: str = Field(description="i18n key")
    version: str = Field(description="Stored-config schema version.")
    public_version: str | None = Field(
        default=None, description="Shown to a human; absent when the kind has none."
    )
    icon: str
    team_scope: TeamScopePolicy
    default_on: bool = Field(
        description="Whether the platform-wide default_on marker is set."
    )
    agent_default: bool | None = Field(
        default=None,
        description="Automatic inclusion in eligible agents. Null means the tool cannot be inherited.",
    )
    enabled_team_ids: list[str] = Field(
        default_factory=list,
        description="Teams carrying an explicit `enabled` grant.",
    )
    disabled_team_ids: list[str] = Field(
        default_factory=list,
        description=(
            "Teams carrying an explicit `disabled` opt-out (the tri-state "
            "'disabled' position). For a default_on capability it also "
            "subtracts from the inherited roster."
        ),
    )
    total_team_count: int = Field(
        default=0,
        description=(
            "Platform-wide team count — the denominator for a default_on "
            "capability's inherited access. Counts every team in the org, not "
            "just the ones the calling admin belongs to."
        ),
    )
    total_personal_space_count: int = Field(
        default=0,
        description=(
            "Platform-wide personal-space count (= realm user count; one "
            "personal space per user) — the denominator for personal-class "
            "access (RFC §8.4), as total_team_count is for default_on."
        ),
    )
    personal_scope: PersonalScope = Field(
        default="default",
        description=(
            "Personal-space class position (RFC §8.4): `enabled` = usable by all "
            "personal spaces (`personal_on` tuple present); `disabled` = blocked "
            "for all personal spaces (`personal_disabled` present); `default` = "
            "neither, personal spaces follow `default_on` like any team."
        ),
    )
    team_settings_fields: list[FieldSpec] = Field(
        default_factory=list,
        description="The enable-with-settings form (rendered like config fields).",
    )
    platform_settings_fields: list[FieldSpec] = Field(default_factory=list)
    kind: Literal["tool", "agent", "model", "app", "knowledge_base"] = Field(
        default="tool",
        description=(
            '"tool": a pod-advertised capability. "agent": a control-plane'
            "-side projection of an agent template into this same catalog"
            " (CAPAB-01, RFC §8.6) — every team's access to every agent is an"
            ' explicit admin grant, exactly like a tool. "model": a'
            " pod-advertised projection of one models_catalog.yaml"
            ' (provider, name) pair (OBSERV-02 v3, RFC §8.7). "app":'
            " a control-plane projection of one installed Fred application."
            ' "knowledge_base": a control-plane projection of one published'
            " Knowledge Base definition — same enablement shape as an"
            " application, on its own ReBAC type so no capability or"
            " application grant can make one usable."
        ),
    )
    default_capability_ids: list[str] = Field(
        default_factory=list,
        description=(
            'For a `kind="agent"` row: the template\'s default tool/MCP '
            "capability ids (RFC §8.6 `depends_on` gate, GitHub #2004 item 5). "
            "Enabling the agent for a team 409s unless each of these is "
            "already usable by that team - exposed so the admin UI can "
            "disable the grant up front and explain why (GitHub #2408). "
            'Always empty for `kind="tool"`/`"model"`.'
        ),
    )
    suspended_instances: int = Field(
        default=0,
        description=(
            "Agent instances this capability breaks AT REST, across every team "
            "(#1975 health). DERIVED per request — `suspension_reason` records "
            "why an instance is suspended, never which capability did it, so an "
            "instance broken by capa1 while also selecting capa2 must not count "
            "against capa2. An instance is counted when it selects this "
            "capability AND its team lacks `can_use` on it OR its pod no longer "
            "advertises it."
        ),
    )
    health_unknown_instances: int = Field(
        default=0,
        description=(
            "Instances selecting this capability whose runtime pod was "
            "unreachable, so their health is UNKNOWN rather than broken. Kept "
            "separate from `suspended_instances`: the reconciliation sweep skips "
            "an unreachable pod rather than suspending on a transient outage "
            "(#1975, RFC §3.9), and this count reports the same way."
        ),
    )
    suspended_instance_details: list[ImpactedInstanceSummary] = Field(
        default_factory=list,
        description=(
            "The agents behind `suspended_instances`, named for the health-column "
            "drill-down (which agents, in which team). Same derivation as the "
            "count — one entry per (instance, this capability) the instance is "
            "broken by at rest. Empty for a healthy capability; carries `team_id` "
            "so the admin surface can group by team."
        ),
    )
    thinking_profile_ids: list[str] = Field(
        default_factory=list,
        description=(
            'For a `kind="model"` row: the models_catalog.yaml profile ids of '
            "this model that declare `supports_thinking` (REASON-01, "
            "`MODEL-REASONING-ENABLEMENT-RFC.md` §5.3). Always empty for other "
            "kinds. **The admin row renders a reasoning control only when this "
            "is non-empty** — aptitude is not an administrator's choice, nobody "
            "can make a model reason that cannot."
        ),
    )
    reasoning_enabled: bool = Field(
        default=False,
        description=(
            "Whether this model's thinking-capable profiles may run with "
            "reasoning on, platform-wide (REASON-01 §5). GLOBAL, with no "
            "subject: an activation, not a permission — per-team model access "
            "remains the untouched ReBAC `can_use` axis (§5.1/§5.4). No stored "
            "row means `false` (§5.6): enabling a model and enabling its "
            "reasoning are two separate admin actions, in that order."
        ),
    )
    model_display_name: str | None = Field(
        default=None,
        description=(
            'For a `kind="model"` row: the effective label. A saved admin '
            "name takes priority over pod catalog metadata. `name` remains "
            "the wire model value. Display only."
        ),
    )
    model_display_name_override: str | None = Field(
        default=None,
        description="The platform administrator's saved label, if any. Clear to restore the pod label.",
    )
    model_discovery_source_id: str | None = Field(
        default=None,
        description="The pod-advertised discovery source for this model, if any.",
    )
    model_runtime_ids: list[str] = Field(
        default_factory=list,
        description="Runtime pods currently advertising this model.",
    )
    model_chat_profile_ids: list[str] = Field(default_factory=list)
    model_platform_binding: ModelBinding | None = None
    model_fallback_profile_ids: list[str] = Field(default_factory=list)
    model_capabilities: list[str] = Field(default_factory=list)
    model_chat_capability_verified: bool = False
    model_reasoning_efforts: dict[str, list[str]] = Field(default_factory=dict)
    model_context_window_tokens: int | None = Field(default=None, gt=0)
    model_max_input_tokens: int | None = Field(default=None, gt=0)
    model_max_output_tokens: int | None = Field(default=None, gt=0)
    route_base_url: str | None = Field(
        default=None,
        description=(
            "Ingress-relative base URL of the capability's own routes on its "
            "pod, for its platform settings panel; null when it has none."
        ),
    )


class CapabilityEnablementList(BaseModel):
    items: list[CapabilityEnablementItem] = Field(default_factory=list)


class EnableTeamCapabilityRequest(BaseModel):
    """Enable-with-settings payload; validated against team_settings_fields."""

    settings: dict[str, Any] = Field(default_factory=dict)


class SetCapabilityDefaultOnRequest(BaseModel):
    default_on: bool


class SetCapabilityAgentDefaultRequest(BaseModel):
    enabled: bool


class CapabilityAgentDefaultResult(BaseModel):
    capability_id: str
    enabled: bool


class SetCapabilityPersonalScopeRequest(BaseModel):
    """Set the personal-space class tri-state for a capability (RFC §8.4)."""

    scope: PersonalScope


class SetModelReasoningRequest(BaseModel):
    """Switch one model's platform-wide reasoning on or off (REASON-01 §5)."""

    reasoning_enabled: bool


class SetModelDisplayNameRequest(BaseModel):
    display_name: str | None

    @field_validator("display_name")
    @classmethod
    def _validate_display_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        name = value.strip()
        if (
            not name
            or len(name) > 160
            or any(ord(char) < 32 or ord(char) == 127 for char in name)
        ):
            raise ValueError("display_name must be 1-160 printable characters")
        return name


class ModelDisplayNameResult(BaseModel):
    capability_id: str
    display_name: str | None


class ModelReasoningResult(BaseModel):
    """The stored state after a reasoning toggle write (REASON-01 §5).

    Carries no impact counts, unlike the enablement results above: this toggle
    suspends nothing and revives nothing. It changes *how* a model runs, never
    *whether* an agent may run at all — a reasoning-off agent still works, it
    just stops reasoning.
    """

    capability_id: str
    reasoning_enabled: bool


class TeamCapabilityEnablementResult(BaseModel):
    capability_id: str
    team_id: str
    enabled: bool
    settings: dict[str, Any] = Field(default_factory=dict)
    suspended_instances: int = Field(
        default=0,
        description="Dependent agent instances suspended by this change (#1975).",
    )
    revived_instances: int = Field(
        default=0,
        description=(
            "Dependent agent instances whose suspension this GRANT cleared "
            "(#1975). Only availability suspensions are cleared; an instance "
            "still missing another capability stays suspended, and a "
            "`capability_config_invalid` one is never touched here (RFC §3.9)."
        ),
    )


class CapabilityDefaultOnResult(BaseModel):
    capability_id: str
    default_on: bool
    suspended_instances: int = 0
    revived_instances: int = Field(
        default=0,
        description="Dependent instances revived by turning default-on ON (#1975).",
    )
    reasoning_disabled: bool = Field(
        default=False,
        description=(
            "True when switching this model OFF also switched its reasoning off "
            "(REASON-01, MODEL-REASONING-ENABLEMENT-RFC.md §5.7). Reported so the "
            "admin sees the second state change instead of discovering it later "
            "in the row."
        ),
    )


class CapabilityPersonalScopeResult(BaseModel):
    capability_id: str
    scope: PersonalScope
    suspended_instances: int = Field(
        default=0,
        description=(
            "Dependent PERSONAL-space instances suspended by this change (#1975)."
        ),
    )
    revived_instances: int = Field(
        default=0,
        description=(
            "Dependent PERSONAL-space instances whose suspension this GRANT "
            "cleared (#1975). Only availability suspensions are cleared; an "
            "instance still missing another capability stays suspended, and a "
            "`capability_config_invalid` one is never touched here (RFC §3.9)."
        ),
    )


class CapabilityImpactPreview(BaseModel):
    """What a pending revoke WOULD break — the pre-disable dialog (#1975)."""

    capability_id: str
    suspended_instances: int = Field(
        default=0,
        description=(
            "Agents that work today and would be suspended by this change. "
            "Excludes agents already broken by this capability — revoking it "
            "again does not newly break them."
        ),
    )
    health_unknown_instances: int = Field(
        default=0,
        description="Selecting instances whose pod is unreachable (impact unknown).",
    )
    published_instances: int = Field(
        default=0,
        description=(
            "Of the agents that would be suspended, those published to the "
            "marketplace: suspension removes them from it."
        ),
    )
    instances: list[ImpactedInstanceSummary] = Field(
        default_factory=list,
        description="The affected agents, for the admin drill-down.",
    )
