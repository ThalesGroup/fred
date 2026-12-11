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
Capability manifest — the declaration half of a capability (#1973, RFC §3.1).

Why this module exists:
- one declarative object drives the product contract and the generated UI:
  agent-creation fields, upload slots, contributed chat parts and side panels,
  the capability router, owned tables, required env vars, and team scoping
- the runtime registry (fred-runtime) validates manifests at pod boot and
  fails startup loudly on conflicts (RFC §4)

How to use:
- declare one `CapabilityManifest` as the `manifest` ClassVar of an
  `AgentCapability` subclass; keep `version` bumped per release — it is the
  cache key for computed surfaces (RFC §3.7) and the stored-config schema
  version (RFC §3.9)
"""

from __future__ import annotations

import re
from typing import Any, Literal, get_args, get_origin

from fred_core.security.rebac.capability_authz import (
    APPLICATION_CAPABILITY_NAMESPACE_PREFIX as _CORE_APPLICATION_CAPABILITY_NAMESPACE_PREFIX,
)
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..context import ModelBinding
from ..models import FieldSpec, TeamScopePolicy
from .preparation import PLATFORM_SETTINGS_UPDATED_AT, PreparationSpec

# Capability ids live in OpenFGA object ids (`capability:<id>`, RFC §8.1) and
# URL path segments (`/capabilities/{id}/...`, §9.1). OpenFGA forbids `:`,
# `#`, `*` and whitespace in object ids; this pattern is the conservative
# URL-safe subset, enforced at declaration so a bad id fails pod boot loudly
# instead of crashing control-plane tuple writes (#1988).
CAPABILITY_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$"

# Reserved id prefix for every `kind="model"` catalog entry (OBSERV-02 v3,
# AGENT-CAPABILITY-RFC.md §8.7 — same structural-collision guard
# `AGENT_CAPABILITY_NAMESPACE_PREFIX` already gives `kind="agent"`
# projections, control-plane-side in `product/service.py`). `kind="model"`
# entries are likewise a projection — no `CapabilityManifest` of kind
# "model" is ever authored — but unlike "agent" they are advertised BY the
# runtime pod (`GET /agents/models-catalog`), not synthesized from data
# control-plane already has. It lives in fred-sdk because both the runtime
# (id generation, `model_capability_id` below) and control-plane read it.
# Reserved catalog prefixes distinguish models, applications and agent templates.
# Application entries resolve to a separate authorization resource type.
MODEL_CAPABILITY_NAMESPACE_PREFIX = "model__"

# Retain the compatibility import from the shared application identifier owner.
APPLICATION_CAPABILITY_NAMESPACE_PREFIX = _CORE_APPLICATION_CAPABILITY_NAMESPACE_PREFIX

# Reasoning effort levels a catalog profile may declare (`reasoning_efforts`),
# weakest first; the order is what "nearest offered level" is measured on.
ReasoningEffortLevel = Literal["low", "medium", "high"]
REASONING_EFFORT_LEVELS: tuple[ReasoningEffortLevel, ...] = ("low", "medium", "high")


def model_capability_id(provider: str, name: str) -> str:
    """Stable, namespaced capability id for one model identity.

    One entry per distinct identity, not per `models_catalog.yaml` profile —
    administrative model enablement is independent from the typed consumer
    (`chat` today, potentially `embedding` later). The runtime passes the
    profile's `model_id` here when it declares one, so a gateway serving
    several models under one wire name still yields distinct ids
    (`RUNTIME-EXECUTION-CONTRACT.md` §8.78). Non-id-safe characters
    (anything outside `CAPABILITY_ID_PATTERN`'s charset) are normalized to
    `-` so a provider/model name containing e.g. `:` or `/` never produces
    an id OpenFGA would reject.
    """
    safe_provider = re.sub(r"[^A-Za-z0-9._-]", "-", provider)
    safe_name = re.sub(r"[^A-Za-z0-9._-]", "-", name)
    return f"{MODEL_CAPABILITY_NAMESPACE_PREFIX}{safe_provider}__{safe_name}"


class UploadedFile(BaseModel):
    """One uploaded asset binary handed to `validate_config` (RFC §3.4)."""

    filename: str
    content: bytes


class AssetSlot(BaseModel):
    """
    One named upload slot on the agent-creation form (RFC §3.4).

    Why this exists:
    - `min_count`/`max_count` covers "exactly one .pptx", "up to N reference
      PDFs", and mixed cases with several slots — no special mechanism
    - the platform enforces cardinality and extension per slot BEFORE calling
      the capability; `validate_config` only owns content validation
    """

    key: str = Field(min_length=1)
    accepted_types: list[str]
    min_count: int = Field(default=0, ge=0)
    max_count: int | None = 1

    @model_validator(mode="after")
    def _check_cardinality(self) -> "AssetSlot":
        if self.max_count is not None and self.max_count < max(1, self.min_count):
            raise ValueError(
                f"AssetSlot '{self.key}': max_count={self.max_count} must be None "
                f"(unbounded) or >= max(1, min_count={self.min_count})."
            )
        return self


class ChatControlSpec(BaseModel):
    """
    One computed chat-time control descriptor (RFC §3.3).

    How to use:
    - `widget` is resolved against the composer-control registry; unknown ids
      are silently skipped by the frontend (forward-compatible)
    - list order returned by `AgentCapability.chat_controls` = display order
    """

    widget: str = Field(min_length=1)
    params: BaseModel | None = None


class ChatControlItem(BaseModel):
    """
    JSON-safe projection of one computed chat control (#1976, RFC §3.3, §3.7).

    Why this exists:
    - `ChatControlSpec.params` is a live `BaseModel` (typed inside a capability);
      this is the wire shape the pod returns from the chat-controls evaluation
      endpoint — the same relationship `CapabilityCatalogEntry` has to
      `CapabilityManifest`
    """

    widget: str = Field(min_length=1)
    params: dict[str, Any] | None = None

    @classmethod
    def from_spec(cls, spec: "ChatControlSpec") -> "ChatControlItem":
        """Project a live `ChatControlSpec` into its JSON-safe item."""

        return cls(
            widget=spec.widget,
            params=spec.params.model_dump(mode="json") if spec.params else None,
        )


class ChatControlDescriptor(BaseModel):
    """
    One computed chat control tagged with its owning capability (#1976).

    Why this exists:
    - control-plane flattens the per-capability pod results into ONE ordered
      list on `ExecutionPreparation` (the slot CHAT-UI §3.4 reserved for
      `effective_chat_options`); `capability_id` makes each entry self-describing
      so the composer resolves each `widget` against the owning capability's
      plugin registry (RFC §9). List order is display order.
    """

    capability_id: str = Field(min_length=1)
    widget: str = Field(min_length=1)
    params: dict[str, Any] | None = None

    @classmethod
    def from_item(
        cls, capability_id: str, item: "ChatControlItem"
    ) -> "ChatControlDescriptor":
        """Tag one wire item with its owning capability id."""

        return cls(capability_id=capability_id, widget=item.widget, params=item.params)


class SidePanelSpec(BaseModel):
    """One side panel a capability mounts beside the chat (RFC §3.1)."""

    widget: str = Field(min_length=1)
    params: BaseModel | None = None


def chat_part_kind(part: type[BaseModel]) -> str:
    """
    Extract the discriminator value of one contributed chat part (RFC §3.6).

    Why this exists:
    - chat parts extend the `UiPart` union, discriminated on the `type` field
      (`LinkPart.type = "link"`, `GeoPart.type = "geo"`); the runtime registry
      must reject duplicate discriminators at boot to keep the union
      unambiguous

    How to use:
    - declare the part with `type: Literal["<kind>"] = "<kind>"`
    """

    field_info = part.model_fields.get("type")
    if field_info is None:
        raise ValueError(
            f"Chat part {part.__name__} has no 'type' discriminator field; "
            'declare it as `type: Literal["<kind>"] = "<kind>"`.'
        )
    annotation = field_info.annotation
    args = get_args(annotation)
    if (
        get_origin(annotation) is Literal
        and len(args) == 1
        and isinstance(args[0], str)
    ):
        return args[0]
    if isinstance(field_info.default, str) and field_info.default:
        return field_info.default
    raise ValueError(
        f"Chat part {part.__name__} must declare 'type' as a single-value "
        "string Literal (the chat-part kind)."
    )


class CapabilityManifest(BaseModel):
    """
    The declaration half of a capability (RFC §3.1).

    Notes:
    - `router` is a FastAPI `APIRouter` (typed `Any` — fred-sdk does not
      depend on fastapi); auto-mounted under `/capabilities/{id}/...` (§9.1)
    - `tables` are SQLAlchemy `DeclarativeBase` subclasses (typed `Any` —
      fred-sdk does not depend on sqlalchemy); migrations ship with the
      package (§7.1)
    - `state_models` opts typed (pydantic) capability state channels into the
      checkpointer msgpack allowlist at registration; JSON-primitive channels
      need no entry (§5.2 spike rule, #1971)
    """

    model_config = ConfigDict(arbitrary_types_allowed=True)

    id: str = Field(min_length=1, pattern=CAPABILITY_ID_PATTERN)
    # The stored-config schema version: `assembly.py` compares it against each
    # persisted slice and calls `upgrade_config` on a mismatch. Almost every
    # capability also uses it as its public semver, which is why the catalog
    # falls back to it.
    version: str = Field(min_length=1)
    # What the catalog shows a human, when that differs from the schema version
    # above. Leave it unset to publish `version`; set it explicitly to None to
    # publish nothing — an MCP server's `version` is a schema constant, so
    # surfacing it put the same "v1" on every MCP row.
    public_version: str | None = None
    name: str = Field(min_length=1, description="i18n key")
    description: str = Field(min_length=1, description="i18n key")
    icon: str = Field(
        min_length=1,
        description=(
            "Material Symbols name in snake_case (e.g. 'graphic_eq', "
            "'find_in_page'). Must be in the frontend's supported set — the "
            "`materialIcons` list in "
            "apps/frontend/src/rework/components/shared/utils/Type.ts; extend "
            "that list to adopt a new glyph. Unknown names fall back to a "
            "generic capability icon in the UI."
        ),
    )

    config_fields: list[FieldSpec] = Field(default_factory=list)
    # Per-team enablement settings form (CAPAB-01 / #1980, RFC §8.2). Mirrors
    # `config_fields`: the metadata-driven declaration of the admin
    # enable-with-settings form, rendered through the SAME field-spec mechanism
    # (`ManagedAgentFieldSpec` → `TuningFieldRenderer`). The runtime-side typed
    # counterpart is `AgentCapability.TeamSettingsModel`; keep the two aligned.
    # A capability with a REQUIRED team-settings field cannot be default-on
    # (nobody has filled the settings) — enforced at seed time control-plane
    # side.
    team_settings_fields: list[FieldSpec] = Field(default_factory=list)
    # Non-secret settings editable across teams from Admin > Features.
    platform_settings_fields: list[FieldSpec] = Field(default_factory=list)
    assets: list[AssetSlot] = Field(default_factory=list)
    preparation: PreparationSpec | None = None
    chat_parts: list[type[BaseModel]] = Field(default_factory=list)
    side_panels: list[SidePanelSpec] = Field(default_factory=list)

    router: Any | None = None
    tables: list[Any] = Field(default_factory=list)
    required_env: list[str] = Field(default_factory=list)
    state_models: list[type[BaseModel]] = Field(default_factory=list)

    team_scope: TeamScopePolicy = TeamScopePolicy.ADMIN_GATED
    # "tool" (the only kind before CAPAB-01 agent-visibility): an MCP server or
    # other pod-side capability an agent activates. "agent": control-plane-side
    # only projection of an agent template into this same FGA-gated object
    # space (CAPAB-01, RFC §8.6) — no `CapabilityManifest` of kind "agent" is
    # ever authored; this discriminator exists on `CapabilityCatalogEntry` for
    # that projection and is carried here only so the two models stay aligned.
    # "model" (OBSERV-02 v3, AGENT-CAPABILITY-RFC.md §8.7): same story —
    # no `CapabilityManifest` of kind "model" is ever authored either, it is
    # a runtime-advertised projection of one `models_catalog.yaml` (provider,
    # name) pair.
    kind: Literal["tool", "agent", "model"] = "tool"
    # Which execution models this capability's runtime actually works under
    # (CAPAB-02, RFC §3.2/§3.9). Default = both, correct for any capability
    # whose only runtime need is `tools()` (execution-model-agnostic by
    # construction). A capability that overrides `middleware()` for a
    # ReAct-specific hook (dynamic per-turn tools, `before_model` state edits,
    # prompt injection) WITHOUT also implementing `tools()` MUST declare
    # `("react",)` explicitly — selecting it on a Graph agent then fails
    # loudly at assembly instead of silently contributing no tools.
    execution_models: tuple[Literal["react", "graph"], ...] = ("react", "graph")
    # Whether this capability may be exposed to delegated subagents.
    available_to_subagents: bool = True
    supports_default_activation: bool = Field(
        default=False,
        description="Allows platform-wide agent inheritance with the tool's built-in defaults.",
    )
    default_activation_services: tuple[
        Literal["platform_sql", "web_research"], ...
    ] = ()

    @model_validator(mode="after")
    def _check_execution_models(self) -> "CapabilityManifest":
        if any(
            field.key == PLATFORM_SETTINGS_UPDATED_AT
            for field in self.platform_settings_fields
        ):
            raise ValueError(
                f"{PLATFORM_SETTINGS_UPDATED_AT} is reserved for the runtime."
            )
        if self.supports_default_activation and (
            self.kind != "tool"
            or any(field.required for field in self.config_fields)
            or any(slot.min_count > 0 for slot in self.assets)
            or (
                self.preparation is not None
                and self.preparation.activation_field is None
            )
        ):
            raise ValueError(
                f"Capability '{self.id}': only tools without required agent settings, "
                "assets or unconditional preparation can be inherited."
            )
        if self.preparation is not None:
            declared = {slot.key for slot in self.assets}
            missing = set(self.preparation.asset_slots) - declared
            if missing:
                raise ValueError(
                    f"CapabilityManifest '{self.id}': preparation refers to "
                    f"undeclared asset slots: {sorted(missing)}"
                )
        if not self.execution_models:
            raise ValueError(
                f"CapabilityManifest '{self.id}': execution_models must not be empty."
            )
        if "react" not in self.execution_models:
            # No capability runtime need is Graph-only: `tools()` is the only
            # Graph-visible surface, and it feeds the ReAct binding
            # identically (via the default middleware() wrap) — there is no
            # equivalent "ReAct-only escape hatch" mechanism in reverse. A
            # declaration missing "react" cannot correspond to anything the
            # runtime can actually build, so it fails at declaration time
            # rather than silently being ignored (nothing today even reads
            # this field on the ReAct assembly path, which would otherwise
            # make ("graph",) a lie the runtime never catches).
            raise ValueError(
                f"CapabilityManifest '{self.id}': execution_models must "
                'include "react" — there is no Graph-only capability shape '
                "(every Graph-visible tool is also ReAct-visible, since "
                'tools() feeds both). Use ("react",) or the default '
                '("react", "graph").'
            )
        return self


class CapabilityCatalogEntry(BaseModel):
    """
    Serializable catalog projection of one capability manifest (#1974, RFC §3.8, §7).

    Why this model exists:
    - `CapabilityManifest` carries live Python objects (router, tables,
      chat-part classes) and cannot go on the wire; this is the JSON-safe
      subset the pod advertises and control-plane aggregates into the product
      catalog — the same pattern as the runtime template advertisement
    - `version` doubles as the stored-config `schema_version` the save
      round-trip stamps on each persisted slice (`StoredCapabilityConfig`)

    How to use:
    - pod side: `CapabilityCatalogEntry.from_manifest(capability.manifest)`
    - control-plane side: parse the pod response with this same model — never
      a parallel hand-declared copy
    """

    id: str = Field(min_length=1)
    # Which pod advertises this entry, and the identifier its author wrote.
    # `id` above is a composite mangled to be colon-free for OpenFGA, so it
    # cannot be parsed back without coupling the reader to a ReBAC storage
    # detail. Both are None for kinds that no pod hosts.
    runtime_id: str | None = None
    source_id: str | None = None
    # The stored-config schema version. Always present: it is half of the
    # chat-controls cache key alongside the config hash, so a config-shape
    # change invalidates what was cached for the old shape.
    version: str = Field(min_length=1)
    # What a human is shown, when the kind has one. Absent for agents, models
    # and MCP servers, whose `version` above is a schema constant — surfacing
    # it put the same "v1" on every row, which reads as information and is not.
    public_version: str | None = Field(default=None, min_length=1)
    name: str = Field(min_length=1, description="i18n key")
    description: str = Field(min_length=1, description="i18n key")
    icon: str = Field(
        min_length=1,
        description="Material Symbols name; see CapabilityManifest.icon",
    )
    config_fields: list[FieldSpec] = Field(default_factory=list)
    # Per-team enablement settings form (CAPAB-01 / #1980, RFC §8.2). Advertised
    # so control-plane can render + validate the admin enable-with-settings form
    # without a parallel hand-declared copy.
    team_settings_fields: list[FieldSpec] = Field(default_factory=list)
    platform_settings_fields: list[FieldSpec] = Field(default_factory=list)
    assets: list[AssetSlot] = Field(default_factory=list)
    preparation: PreparationSpec | None = None
    team_scope: TeamScopePolicy = TeamScopePolicy.ADMIN_GATED
    supports_default_activation: bool = False
    # "tool" (pod-advertised capability), "agent" (control-plane-side
    # projection of an agent template into this catalog, CAPAB-01 RFC §8.6),
    # or "model" (pod-advertised projection of one models_catalog.yaml
    # model identity, OBSERV-02 v3, RFC §8.7) — see
    # `CapabilityManifest.kind`. "app" is a control-plane-side projection of
    # a registered product application, and "knowledge_base" of a published
    # Knowledge Base definition; neither is authorable as a CapabilityManifest.
    kind: Literal["tool", "agent", "model", "app", "knowledge_base"] = "tool"
    # See `CapabilityManifest.execution_models` (CAPAB-02). Advertised so a
    # future catalog/UI filter can hide a ReAct-only capability from a Graph
    # template's picker instead of only failing loud at selection time.
    execution_models: tuple[Literal["react", "graph"], ...] = ("react", "graph")
    # Ingress-relative base URL of this capability's auto-mounted router
    # (`{pod_base_url}/capabilities/{id}`), or None when the capability ships
    # no `router` (#1979, RFC §9.1). The template-bound (pre-save) surface
    # reads it straight from the catalog; the instance-bound (in-session)
    # surface reads the same value off `ExecutionPreparation`. No proxy — the
    # browser calls the pod directly, same as runtime SSE.
    route_base_url: str | None = None
    # Tool/MCP capability ids a `kind="agent"` entry activates by default (its
    # template's `AgentDefinition.default_mcp_servers`, projected here so the
    # admin enablement write path can gate granting the agent capability on
    # those dependencies already being usable by the team — RFC §8.6,
    # 2026-07-19 `depends_on` fast-follow, GitHub #2004 item 5). Always empty
    # for `kind="tool"` entries.
    default_capability_ids: tuple[str, ...] = Field(default_factory=tuple)
    # Every `models_catalog.yaml` profile_id sharing this entry's model
    # identity — TEAM-ROUTING-POLICY-RFC.md §7.1: a team routing policy picks
    # by profile_id, finer-grained than this entry's identity-keyed
    # capability id. This complete inventory supports model enablement; typed
    # policy consumers use the explicit subset below. Always empty for
    # kind="tool"/"agent" entries — only `kind="model"` populates it.
    model_profile_ids: tuple[str, ...] = Field(default_factory=tuple)
    model_capabilities: tuple[str, ...] = Field(default_factory=tuple)
    model_chat_capability_verified: bool = False
    model_runtime_ids: tuple[str, ...] = Field(default_factory=tuple)
    # Set from the pod's discovery inventory; absent for YAML-only models.
    model_discovery_source_id: str | None = None
    # The chat-capable subset of `model_profile_ids`. Team routing is a
    # chat-only contract, so its picker and write validation consume this
    # explicit projection instead of guessing from profile-id conventions.
    # A future embedding policy will expose its own typed subset when it has
    # a production consumer. Always empty for kind="tool"/"agent" entries.
    model_chat_profile_ids: tuple[str, ...] = Field(default_factory=tuple)
    model_platform_binding: ModelBinding | None = None
    # The subset of `model_profile_ids` declaring `supports_thinking`
    # (`MODEL-REASONING-ENABLEMENT-RFC.md` §5.3, REASON-01). Aptitude is
    # declared per profile, where the behaviour actually differs; the admin
    # reasoning toggle is keyed per model, because that is what this entry's
    # id is. This field is the derived projection between the two — never
    # authored, computed by the pod inside the same model-identity grouping
    # that produces `model_profile_ids`. Empty = no reasoning-capable profile,
    # so the admin row shows no reasoning control at all (an administrator
    # cannot make a model reason). Always empty for kind="tool"/"agent".
    model_thinking_profile_ids: tuple[str, ...] = Field(default_factory=tuple)
    # Reasoning levels per thinking profile id, for profiles declaring at least
    # two (`reasoning_efforts`); empty when a platform helper has no level to
    # send (no own `reasoning_effort` either). Any other thinking profile is on/off.
    model_reasoning_efforts: dict[str, tuple[ReasoningEffortLevel, ...]] = Field(
        default_factory=dict
    )
    # The ops-authored `model_display_name` from `models_catalog.yaml` — the
    # label the composer shows for this model. None = unnamed, and the
    # frontend derives one from the capability id. Display only; nothing
    # routes or authorizes on it. Only `kind="model"` entries populate it.
    model_display_name: str | None = None
    model_context_window_tokens: int | None = Field(default=None, gt=0)
    model_max_input_tokens: int | None = Field(default=None, gt=0)
    model_max_output_tokens: int | None = Field(default=None, gt=0)

    @classmethod
    def from_manifest(
        cls,
        manifest: CapabilityManifest,
        *,
        route_base_url: str | None = None,
    ) -> "CapabilityCatalogEntry":
        """
        Project a live manifest into its JSON-safe catalog entry.

        `route_base_url` is supplied by the pod (which alone knows its own
        ingress prefix) only when the capability declares a `router`; it stays
        None otherwise so the frontend can tell "no reachable routes" from an
        empty string.
        """

        return cls(
            id=manifest.id,
            # A manifest's own id is already the author's identifier — no pod
            # prefix is folded into it, unlike the agent and model projections.
            source_id=manifest.id,
            version=manifest.version,
            # `model_fields_set` separates "did not say" from "said none", so a
            # capability can publish no version without a sentinel value.
            public_version=(
                manifest.public_version
                if "public_version" in manifest.model_fields_set
                else manifest.version
            ),
            name=manifest.name,
            description=manifest.description,
            icon=manifest.icon,
            config_fields=[f.model_copy(deep=True) for f in manifest.config_fields],
            team_settings_fields=[
                f.model_copy(deep=True) for f in manifest.team_settings_fields
            ],
            platform_settings_fields=[
                f.model_copy(deep=True) for f in manifest.platform_settings_fields
            ],
            assets=[slot.model_copy(deep=True) for slot in manifest.assets],
            preparation=manifest.preparation,
            team_scope=manifest.team_scope,
            supports_default_activation=manifest.supports_default_activation,
            kind=manifest.kind,
            execution_models=manifest.execution_models,
            route_base_url=route_base_url if manifest.router is not None else None,
        )
