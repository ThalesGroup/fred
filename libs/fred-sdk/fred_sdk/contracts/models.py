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
Core authoring contract for Fred v2 agents.

This module matters because it defines the language an agent author uses to
describe a business role in Fred. The important question is not "how do I wire
LangGraph?" but "what kind of service am I building for a user?"

The v2 contract therefore separates the authoring surface from the execution
engine used later by the runtime. Authors describe the service in Fred terms;
the runtime then delegates execution to the appropriate implementation engine
such as the LangChain/LangGraph ReAct stack or the deep-agent runtime.

The main authoring families are:
- `ReActAgentDefinition` for assistants whose value comes from flexible
  conversation plus tools
- `DeepAgentDefinition` as a specialized ReAct authoring shape when the service
  still behaves like an assistant but needs a deeper planning/execution engine
- `GraphAgentDefinition` for services whose value comes from a clear business
  journey with explicit steps, decisions, and guarded actions

The models in this file are intentionally pure. They describe what the agent
is, what it needs, and what a developer or product owner should be able to
inspect safely before anything is executed.
"""

from __future__ import annotations

import json
import logging
from abc import ABC, abstractmethod
from collections.abc import Mapping
from enum import Enum
from typing import (
    TYPE_CHECKING,
    Any,
    ClassVar,
    Dict,
    List,
    Literal,
    Optional,
    Protocol,
    TypeAlias,
    Union,
)
from urllib.parse import urlsplit

from pydantic import (
    AliasChoices,
    AnyUrl,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    # Method parameter annotations only, never Pydantic fields — `context`
    # reaches fred_core.model and fred_core.store, which a Knowledge Base pod
    # importing FieldSpec has no business installing.
    from .context import BoundRuntimeContext, ConversationTurn

# ---------------------------------------------------------------------------
# Agent tuning and MCP types — canonical SDK home.
# These were previously defined in core/agents/agent_spec.py.  That module
# now re-exports them from here so the rest of the monorepo keeps working.
# ---------------------------------------------------------------------------

FieldType = Literal[
    "string",
    "text",
    "text-multiline",
    "number",
    "integer",
    "boolean",
    "select",
    "array",
    "object",
    "prompt",
    "secret",
    "url",
]

# Scalar value that an admin can store for a FieldSpec field.
# Arrays and objects are composed from these scalars.
TuningScalar: TypeAlias = Union[str, int, float, bool]
TuningValue: TypeAlias = Union[
    TuningScalar, list[TuningScalar], dict[str, TuningScalar]
]


class UIHints(BaseModel):
    """UI hints for rendering the field in a user interface."""

    multiline: bool = False
    max_lines: int = 6
    placeholder: Optional[str] = None
    markdown: bool = False
    textarea: bool = False
    group: Optional[str] = None
    hide: bool = False
    widget: Optional[str] = Field(
        default=None,
        description=(
            "Names a frontend form widget to render this field instead of "
            "the type-derived default input. Resolved first against the "
            "owning capability plugin's `configWidgets` (custom widgets, "
            "AGENT-CAPABILITY-RFC §9 item 4, #1903), then against stock "
            "widgets — known stock ids: 'document_libraries' "
            "(library/document tree picker for an array of library tag ids). "
            "Unknown ids fall back to the default input, so older frontends "
            "degrade gracefully."
        ),
    )
    visible_when: Optional[str] = Field(
        default=None,
        description=(
            "Key of a sibling field in the same form: this field is only "
            "shown while that sibling's effective value (current input or its "
            "declared default) is truthy. Display-only — the value is kept, "
            "and backends must not rely on the field being hidden."
        ),
    )
    advanced: bool = Field(
        default=False,
        description=(
            "Renders the field inside the form's collapsed 'Advanced "
            "settings' disclosure instead of the main section. Display-only."
        ),
    )


class FieldSpec(BaseModel):
    """Specification for a tunable field in an agent."""

    key: str
    type: FieldType
    title: str
    description: Optional[str] = None
    description_by_lang: Optional[Dict[str, str]] = None
    required: bool = False
    default: TuningValue | None = None
    default_by_lang: Optional[Dict[str, str]] = None
    enum: Optional[List[str]] = None
    min: Optional[float] = None
    max: Optional[float] = None
    pattern: Optional[str] = None
    item_type: Optional[FieldType] = None
    ui: UIHints = UIHints()
    # Scope classification for catalog-declared fields (MCP servers): True resets
    # the value when the agent is copied to another scope, False declares an
    # identifier-like field public. See `fred_sdk.contracts.capability.scope`.
    scope_private: Optional[bool] = None


# Params of the stock composer widgets `AgentCapability.chat_controls` emits
# (RFC AGENT-CAPABILITY-RFC.md §3.3). They live beside `FieldSpec`/`UIHints` —
# the agent-form half of the same UI contract — so a capability package
# describes its whole UI surface with fred-sdk alone.

SearchPolicyName: TypeAlias = Literal["strict", "hybrid", "semantic"]
RagScopeName: TypeAlias = Literal["corpus_only", "hybrid", "general_only"]


class DocumentScopeControlParams(BaseModel):
    """
    Params for the `document_scope` composer widget: which pickers to show,
    and, when `bound_library_ids` is set, the library scope the selection is
    pinned to, read-only.

    Every emitter passes all three fields explicitly, so the defaults never
    ship — they state the widget's own permissive resting state for anyone
    parsing params back.
    """

    libraries: bool = True
    documents: bool = True
    bound_library_ids: list[str] | None = None


class SearchPolicyControlParams(BaseModel):
    """
    Params for the `search_policy` enum-row widget: its default value.

    The default is only what the composer opens on; the value the user then
    picks travels on `RuntimeContext`, never in a capability's turn options.
    """

    default: SearchPolicyName = "hybrid"


class RagScopeControlParams(BaseModel):
    """
    Params for the `rag_scope` enum-row widget: its default value and, when
    narrowed, the choices offered (None = all of them).

    Same split as `SearchPolicyControlParams` — default here, chosen value on
    `RuntimeContext`.
    """

    default: RagScopeName = "hybrid"
    options: list[RagScopeName] | None = None


class ClientAuthMode(str, Enum):
    USER_TOKEN = "user_token"  # nosec B105
    NO_TOKEN = "no_token"  # nosec B105
    # The workload's own bearer plus the delegation grant, carried outside tool
    # arguments — the person's token is never forwarded to the server.
    DELEGATED = "delegated"
    OAUTH = "oauth"


MCP_OAUTH_LOOPBACK_HOSTS = ("localhost", "127.0.0.1", "::1")


def _validate_oauth_url(value: str) -> str:
    parts = urlsplit(value)
    loopback_http = (
        parts.scheme == "http" and parts.hostname in MCP_OAUTH_LOOPBACK_HOSTS
    )
    if (
        (parts.scheme != "https" and not loopback_http)
        or not parts.hostname
        or parts.username is not None
        or "?" in value
        or "#" in value
        or "\\" in value
        or any(ord(char) <= 32 or ord(char) == 127 for char in value)
    ):
        raise ValueError("An MCP OAuth URL must use HTTPS or loopback HTTP")
    return value


def _oauth_client_schema(schema: dict[str, Any]) -> None:
    """Expose the client binding rules to inline and file-based Helm catalogs."""

    def requires(*fields: str) -> dict[str, Any]:
        return {
            "properties": {field: {"type": "string"} for field in fields},
            "required": list(fields),
            "additionalProperties": True,
        }

    schema["if"] = {**requires("flow"), "properties": {"flow": {"const": "id_jag"}}}
    schema["then"] = requires("issuer", "client_id", "client_secret_env")
    schema["else"] = {
        "if": requires("client_secret_env"),
        "then": requires("issuer", "client_id"),
        "else": {"if": requires("client_id"), "then": requires("issuer")},
    }


class MCPOAuthConfiguration(BaseModel):
    """Grant policy and optional issuer or client pin for one MCP resource."""

    model_config = ConfigDict(extra="forbid", json_schema_extra=_oauth_client_schema)

    flow: Literal["authorization_code", "id_jag"] = "authorization_code"
    issuer: str | None = None
    client_id: str | None = Field(
        default=None, min_length=1, max_length=1024, pattern=r"\S"
    )
    client_secret_env: str | None = Field(
        default=None, pattern=r"^[A-Za-z_][A-Za-z0-9_]*$"
    )
    scopes: list[str] = Field(default_factory=list)

    @field_validator("issuer")
    @classmethod
    def validate_issuer(cls, value: str | None) -> str | None:
        """Validate the operator-pinned issuer and preserve its exact spelling."""
        return _validate_oauth_url(value) if value is not None else None

    @model_validator(mode="after")
    def validate_client_binding(self) -> "MCPOAuthConfiguration":
        if self.client_id and not self.issuer:
            raise ValueError("A pre-registered MCP client requires an issuer")
        if self.client_secret_env and not self.client_id:
            raise ValueError("An MCP client secret requires a pre-registered client")
        if self.flow == "id_jag":
            if self.issuer is None or self.client_secret_env is None:
                raise ValueError(
                    "ID-JAG requires an issuer, client_id and client_secret_env"
                )
            if urlsplit(self.issuer).scheme != "https":
                raise ValueError("An ID-JAG MCP client requires an HTTPS issuer")
        return self


class MCPServerSettings(BaseModel):
    """Transport and authentication settings for a catalog entry."""

    model_config = ConfigDict(extra="forbid")

    oauth: MCPOAuthConfiguration | None = None


class TeamScopePolicy(str, Enum):
    """How a capability becomes usable by a team (RFC §7, §8.3).

    Lives here (not in `capability.manifest`) so `MCPServerConfiguration` can
    declare a per-server `team_scope` without an import cycle; re-exported from
    `capability.manifest` for its original import path.
    """

    DEFAULT_ON = "default_on"
    ADMIN_GATED = "admin_gated"


class MCPServerConfiguration(BaseModel):
    """Configuration for an MCP server."""

    id: str
    name: str = Field(
        ..., description="react-i18next key for the name of the MCP server."
    )
    description: Optional[str] = Field(
        None, description="react-i18next key for the description of the MCP server."
    )
    transport: Literal["sse", "stdio", "websocket", "streamable_http"] | None = Field(
        "sse",
        description="MCP server transport: sse, stdio, websocket or streamable_http.",
    )
    url: Optional[str] = Field(None, description="URL and endpoint of the MCP server")
    sse_read_timeout: Optional[int] = Field(
        60 * 5,
        description="How long (in seconds) the client will wait for a new event before disconnecting",
    )
    command: Optional[str] = Field(
        None,
        description="Command to run for stdio transport.",
    )
    args: Optional[List[str]] = Field(
        None,
        description="Args to give the command as a list.",
    )
    env: Optional[Dict[str, str]] = Field(
        None, description="Environment variables to give the MCP server"
    )
    enabled: bool = Field(True, description="If false, this MCP server is ignored.")
    auth_mode: ClientAuthMode = Field(
        ClientAuthMode.USER_TOKEN, description="Client authentication mode."
    )
    settings: MCPServerSettings = Field(default_factory=MCPServerSettings)
    agent_instructions: str | None = Field(
        default=None,
        description=(
            "Non-negotiable behavioral instructions enforced whenever this "
            "server is active. The runtime appends them to the effective "
            "system prompt after any operator override."
        ),
    )
    prompt_group_title: str | None = Field(
        default=None,
        description=(
            "Short, plain-English phrase completing 'Tools for {title}:' in "
            "the ReAct system prompt's grouped tool list (e.g. 'tabular "
            "action', 'document search'). Unlike `name`/`description`, this "
            "is NOT an i18n key — it is rendered directly into the "
            "model-facing system prompt, never through the frontend. Falls "
            "back to the raw catalog `id` when unset."
        ),
    )
    config_fields: List[FieldSpec] = Field(
        default_factory=list,
        description=(
            "User-facing configuration options declared by this server. "
            "Rendered in the agent form beneath the server's activation checkbox. "
            "Values flow into RuntimeContext as tuning field values at execution time."
        ),
    )
    team_scope: TeamScopePolicy = Field(
        TeamScopePolicy.ADMIN_GATED,
        description=(
            "Team scoping of the capability this server becomes (#1988): "
            "admin_gated (default) requires a platform admin to enable the "
            "server per team; default_on makes it usable by every team."
        ),
    )

    @model_validator(mode="after")
    def validate_oauth_mode(self) -> MCPServerConfiguration:
        """Bind external OAuth policy to one explicit Streamable HTTP resource."""
        if self.auth_mode is ClientAuthMode.OAUTH:
            if self.url is None or self.transport != "streamable_http":
                raise ValueError("MCP OAuth requires a Streamable HTTP URL")
            _validate_oauth_url(self.url)
            if self.settings.oauth is None:
                self.settings = self.settings.model_copy(
                    update={"oauth": MCPOAuthConfiguration()}
                )
            elif (
                self.settings.oauth.issuer
                and urlsplit(self.url).scheme
                != urlsplit(self.settings.oauth.issuer).scheme
            ):
                raise ValueError(
                    "MCP OAuth resource and issuer must use the same scheme"
                )
        elif self.settings.oauth is not None:
            raise ValueError("MCP oauth settings require auth_mode: oauth")
        return self


class MCPServerRef(BaseModel):
    """
    Reference to an MCP server by logical id.

    Why this model exists:
    - agents should reference one logical MCP server by id rather than hard-code
      transport details such as URLs, commands, or environment variables
    - Fred resolves the concrete MCP configuration later for the current
      environment, tenant, and user

    How to use:
    - store the logical server id in `id`
    - for v2 agent profiles, prefer named constants exported from
      `fred_sdk.support.builtins` instead of repeating raw string ids

    Example:
    - `MCPServerRef(id="mcp-knowledge-flow-mcp-tabular")`
    """

    id: str = Field(..., validation_alias=AliasChoices("id", "name"))
    require_tools: list[str] = Field(default_factory=list)
    locked: bool = Field(
        default=False,
        description=(
            "When True the server is displayed in the enrollment form but its "
            "toggle is read-only. The operator can see and configure the server "
            "but cannot remove it. Used by specialized templates to protect their "
            "canonical tool set."
        ),
    )


class StoredCapabilityConfig(BaseModel):
    """
    One persisted capability-config slice (RFC AGENT-CAPABILITY §3.8, §3.9).

    Why this model exists:
    - a capability instance's config is stored as the envelope
      `{"schema_version": manifest.version, "config": {...}}`; the pod's
      `validate_config` produces it and it is persisted verbatim — opaque to
      control-plane, schema-owned by the pod
    - `schema_version` is what lets agent assembly run the capability's lazy
      `upgrade_config` hook when the stored shape predates the installed
      capability version — never a mass row migration
    """

    schema_version: str = Field(min_length=1)
    config: dict[str, Any] = Field(default_factory=dict)


class PreparationCopyAsset(BaseModel):
    """Bounded original carried between the control plane and a capability copy."""

    slot_key: str = Field(min_length=1, max_length=128)
    filename: str = Field(min_length=1, max_length=255)
    content_base64: str = Field(min_length=1, max_length=90 * 1024 * 1024)


class CapabilityConfigCopyRequest(BaseModel):
    """
    Body of the pod's `copy-config` operation: one stored capability config,
    prepared for a new agent instance, possibly in another scope.

    Teams are today's only scope; the scopes differ when the team ids differ.
    """

    config: StoredCapabilityConfig
    source_team_id: str = Field(min_length=1)
    source_agent_instance_id: str = Field(min_length=1)
    target_team_id: str = Field(min_length=1)
    target_agent_instance_id: str = Field(min_length=1)
    asset_files: dict[str, str] | None = Field(
        default=None,
        description=(
            "Configuration files by asset key, base64-encoded. When set, the pod "
            "reads the files from here instead of the source agent instance, so a "
            "copy can be prepared from an exported snapshot."
        ),
    )
    preparation_assets: list[PreparationCopyAsset] | None = None


class CapabilityConfigExportRequest(BaseModel):
    """
    Body of the pod's `export-config` operation: one stored capability config of
    an existing agent instance, exported so it can be copied later without
    reading that instance again.
    """

    config: StoredCapabilityConfig
    team_id: str = Field(min_length=1)
    agent_instance_id: str = Field(min_length=1)
    preparation_assets: list[PreparationCopyAsset] | None = None


class CapabilityConfigExportResult(StoredCapabilityConfig):
    """
    The pod's answer to `export-config`: the upgraded envelope with scope-private
    settings reset, and its configuration files by asset key, base64-encoded.
    """

    files: dict[str, str] = Field(default_factory=dict)


class CapabilityConfigCopyResult(StoredCapabilityConfig):
    """
    The pod's answer to `copy-config`: the envelope to persist, plus what the
    capability left for an editor to redo in the new scope. Persist only
    `schema_version` and `config`.
    """

    notices: list[str] = Field(default_factory=list)
    preparation_assets: list[PreparationCopyAsset] = Field(default_factory=list)


class AgentTuning(BaseModel):
    """Runtime-editable tuning surface for one agent."""

    role: str = Field(..., description="The agent's mandatory role for discovery.")
    description: str = Field(
        ..., description="The agent's mandatory description for the UI."
    )
    tags: List[str] = Field(default_factory=list)
    fields: List[FieldSpec] = Field(default_factory=list)
    recommended_chat_profile_id: str | None = Field(
        default=None,
        description=(
            "The chat profile this instance's conversations start on, set by "
            "the agent's editor. `None` follows the team default, including "
            "later changes to it. Ranks above the team default and below the "
            "user's per-conversation choice; the pod ignores it when its "
            "model is not usable by the team or is team-disabled."
        ),
    )

    # The MCP tuning trio (mcp_servers / selected_mcp_server_ids /
    # mcp_config_values) was retired at Tier 1 (#1978, RFC §3.8): an MCP server
    # is now an `mcp:<server>` capability. Its activation is an entry in
    # `selected_capability_ids` and its per-server config is an ordinary
    # `capability_config` slice — one mechanism, not two.
    selected_capability_ids: list[str] | None = Field(
        default=None,
        description=(
            "Capability selection. None follows the template selection and [] "
            "clears the selection. Managed runtime bindings can contribute "
            "inherited tools separately. Validated against the capabilities the "
            "instance's bound pod advertises."
        ),
    )
    capability_config: dict[str, StoredCapabilityConfig] = Field(
        default_factory=dict,
        description=(
            "Per-capability stored config keyed by capability id. Each slice "
            "is the pod-validated envelope returned by validate_config, "
            "persisted verbatim — opaque to control-plane, validated against "
            "the capability's StoredConfigModel at agent-assembly time (lazy "
            "upgrade_config on schema_version mismatch, RFC §3.9)."
        ),
    )
    values: dict[str, TuningValue] = Field(
        default_factory=dict,
        description=(
            "User-set agent tuning values keyed by FieldSpec.key, forwarded "
            "from control-plane. This surface is reserved for agent-authored "
            "fields such as prompts.* and settings.*."
        ),
    )

    def dump(self) -> str:
        """Return a concise JSON summary for logging."""
        data = self.model_dump(exclude_defaults=True, mode="json")
        summary = {
            "description": data.get("description", self.description),
            "role": data.get("role", self.role),
            "tags": data.get("tags", []),
        }
        field_count = len(self.fields)
        if field_count > 0:
            summary["tunable_fields_count"] = field_count
        return json.dumps(summary, indent=2)


class AgentSettings(Protocol):
    """
    Minimal agent settings shape expected by authored-tool runtime helpers.

    Why this exists:
    - authored tools only need a few fields (id, name, team_id, tuning) and
      should not depend on a full backend settings model
    - using a Protocol keeps the SDK decoupled from backend persistence details

    How to use it:
    - pass any object with these attributes into authored-tool runtimes
    - backend implementations can satisfy this with their own settings model

    Example:
        >>> class Settings:
        ...     id = "agent-1"
        ...     name = "Example"
        ...     team_id = None
        ...     tuning = AgentTuning(role="r", description="d")
        >>> settings = Settings()
    """

    id: str
    name: str
    team_id: str | None
    tuning: "AgentTuning | None"


class FrozenModel(BaseModel):
    """Shared strict model base for the v2 agent contract."""

    model_config = ConfigDict(extra="forbid", frozen=True, arbitrary_types_allowed=True)


class ExecutionCategory(str, Enum):
    """Top-level execution family used by runtime dispatch and inspection."""

    GRAPH = "graph"
    REACT = "react"
    DEEP = "deep"
    PROXY = "proxy"


class PreviewKind(str, Enum):
    """Safe preview rendering format shown to developers in inspection views."""

    NONE = "none"
    MERMAID = "mermaid"
    DAG = "dag"
    TEXT = "text"


class GraphNodeShape(str, Enum):
    """Visual hint for graph previews; does not affect runtime behavior."""

    RECT = "rect"
    ROUND = "round"
    DIAMOND = "diamond"


class ToolRefRequirement(FrozenModel):
    """
    Declares one Fred platform tool your agent can call.

    Use the constants from fred_sdk.support.builtins —
    do not write tool_ref strings by hand. Built-ins use underscore names;
    previously published dotted built-in refs are accepted as aliases.

    Available constants:
        TOOL_REF_KNOWLEDGE_SEARCH          — search document libraries
        TOOL_REF_SIMILARITY_SEARCH         — compare an anchor passage against
                                              explicit target documents
        TOOL_REF_TRACES_SUMMARIZE_CONVERSATION — summarise an execution trace

    The description field is what the model reads to decide when to call the
    tool — make it concrete and action-oriented.

    Example:
    ```python
    from fred_sdk.support.builtins import (
        TOOL_REF_KNOWLEDGE_SEARCH,
    )

    declared_tool_refs = (
        ToolRefRequirement(
            tool_ref=TOOL_REF_KNOWLEDGE_SEARCH,
            description="Search the selected document libraries for relevant evidence.",
        ),
    )
    ```

    Note: `kind` and `required` are framework fields — leave them at their defaults.
    """

    kind: Literal["tool_ref"] = "tool_ref"
    required: bool = True
    description: str | None = None
    tool_ref: str = Field(..., min_length=1)


ToolRequirement: TypeAlias = ToolRefRequirement


class AgentPreview(FrozenModel):
    """Non-executable preview payload returned by inspection endpoints."""

    kind: PreviewKind
    content: str = ""
    note: str | None = None

    @classmethod
    def none(cls, *, note: str | None = None) -> "AgentPreview":
        return cls(kind=PreviewKind.NONE, content="", note=note)


class AgentInspection(FrozenModel):
    """
    Safe summary of an agent as a product capability.

    Inspection is meant to answer practical questions such as:
    - what role does this agent play?
    - what can it tune?
    - what tools or MCP services does it expect?
    - is it fundamentally a ReAct assistant or a workflow agent?
    """

    agent_id: str
    role: str
    description: str
    description_by_lang: Optional[Dict[str, str]] = None
    tags: tuple[str, ...] = ()
    fields: tuple[FieldSpec, ...] = ()
    execution_category: ExecutionCategory
    declared_tool_refs: tuple[ToolRequirement, ...] = Field(
        default=(),
        description=(
            "Exact Fred runtime tools declared by the agent author. "
            "This exists so inspection and UIs can explain what the agent expects "
            "before runtime binding happens."
        ),
    )
    default_mcp_servers: tuple[MCPServerRef, ...] = Field(
        default=(),
        description=(
            "Default MCP servers Fred should attach for this agent. "
            "These are runtime tool providers, not substitutes for first-class "
            "Fred declared tool refs."
        ),
    )
    preview: AgentPreview = Field(default_factory=AgentPreview.none)


class GraphNodeDefinition(FrozenModel):
    """One named business step in a graph authoring definition."""

    node_id: str = Field(..., min_length=1)
    title: str = Field(..., min_length=1)
    description: str | None = None
    shape: GraphNodeShape = GraphNodeShape.RECT
    on_error: str | None = Field(
        default=None,
        description=(
            "Node to route to when this handler raises an unhandled exception. "
            "When set, the runtime catches the exception, writes 'node_error' "
            "into the graph state, emits a NodeErrorRuntimeEvent, and continues "
            "execution at the named node instead of crashing. "
            "Leave None to propagate the exception (existing behaviour)."
        ),
    )


class GraphEdgeDefinition(FrozenModel):
    """Unconditional transition from one graph node to another."""

    source: str = Field(..., min_length=1)
    target: str = Field(..., min_length=1)
    label: str | None = None


class GraphRouteDefinition(FrozenModel):
    """Named branch target emitted by conditional node handlers."""

    route_key: str = Field(..., min_length=1)
    target: str = Field(..., min_length=1)
    label: str | None = None


class GraphConditionalDefinition(FrozenModel):
    """Conditional routing table attached to one source node."""

    source: str = Field(..., min_length=1)
    routes: tuple[GraphRouteDefinition, ...]
    default_route_key: str | None = None

    @model_validator(mode="after")
    def validate_default_route(self) -> "GraphConditionalDefinition":
        route_keys = {route.route_key for route in self.routes}
        if (
            self.default_route_key is not None
            and self.default_route_key not in route_keys
        ):
            raise ValueError(
                f"default_route_key={self.default_route_key!r} is not declared in routes for source={self.source!r}"
            )
        return self


class GraphDefinition(FrozenModel):
    """
    Pure structure of a business journey.

    A graph definition is not the executable runtime. It is the shape of the
    service path the business wants to guarantee: where a request is routed,
    where context is gathered, where a human is asked to choose, and where an
    action may safely happen.
    """

    state_model_name: str = Field(..., min_length=1)
    entry_node: str = Field(..., min_length=1)
    nodes: tuple[GraphNodeDefinition, ...]
    edges: tuple[GraphEdgeDefinition, ...] = ()
    conditionals: tuple[GraphConditionalDefinition, ...] = ()

    @model_validator(mode="after")
    def validate_topology(self) -> "GraphDefinition":
        node_ids = [node.node_id for node in self.nodes]
        unique_node_ids = set(node_ids)

        if len(unique_node_ids) != len(node_ids):
            raise ValueError(
                "GraphDefinition.nodes must contain unique node_id values."
            )

        if self.entry_node not in unique_node_ids:
            raise ValueError(
                f"GraphDefinition.entry_node={self.entry_node!r} is not declared in nodes."
            )

        for edge in self.edges:
            if edge.source not in unique_node_ids:
                raise ValueError(
                    f"Graph edge source={edge.source!r} is not declared in nodes."
                )
            if edge.target not in unique_node_ids:
                raise ValueError(
                    f"Graph edge target={edge.target!r} is not declared in nodes."
                )

        for conditional in self.conditionals:
            if conditional.source not in unique_node_ids:
                raise ValueError(
                    f"Graph conditional source={conditional.source!r} is not declared in nodes."
                )
            for route in conditional.routes:
                if route.target not in unique_node_ids:
                    raise ValueError(
                        f"Graph conditional target={route.target!r} is not declared in nodes."
                    )

        for node in self.nodes:
            if node.on_error is not None and node.on_error not in unique_node_ids:
                raise ValueError(
                    f"Node {node.node_id!r} declares on_error={node.on_error!r} "
                    "which is not declared in nodes."
                )

        return self

    def to_mermaid(self) -> str:
        """
        Render a safe, purely structural Mermaid preview.
        This does not compile or activate anything.
        """

        def sanitize_id(raw: str) -> str:
            text = "".join(ch if (ch.isalnum() or ch == "_") else "_" for ch in raw)
            if not text:
                text = "node"
            if text[0].isdigit():
                text = f"n_{text}"
            reserved = {
                "class",
                "classdef",
                "click",
                "default",
                "end",
                "flowchart",
                "graph",
                "linkstyle",
                "style",
                "subgraph",
            }
            if text.lower() in reserved:
                text = f"node_{text}"
            return text

        id_map: dict[str, str] = {}
        used: set[str] = set()
        for node in self.nodes:
            base = sanitize_id(node.node_id)
            candidate = base
            suffix = 2
            while candidate in used:
                candidate = f"{base}_{suffix}"
                suffix += 1
            id_map[node.node_id] = candidate
            used.add(candidate)

        def node_line(node: GraphNodeDefinition) -> str:
            node_id = id_map[node.node_id]
            label = node.title.replace('"', '\\"')
            if node.shape == GraphNodeShape.ROUND:
                return f'  {node_id}(["{label}"]);'
            if node.shape == GraphNodeShape.DIAMOND:
                return f'  {node_id}{{"{label}"}};'
            return f'  {node_id}["{label}"];'

        lines: list[str] = ["flowchart TD;"]
        for node in self.nodes:
            lines.append(node_line(node))

        lines.append(f"  START([Start]) --> {id_map[self.entry_node]};")

        for edge in self.edges:
            source = id_map[edge.source]
            target = id_map[edge.target]
            if edge.label:
                label = edge.label.replace('"', '\\"')
                lines.append(f"  {source} -->|{label}| {target};")
            else:
                lines.append(f"  {source} --> {target};")

        for conditional in self.conditionals:
            source = id_map[conditional.source]
            for route in conditional.routes:
                target = id_map[route.target]
                label = (route.label or route.route_key).replace('"', '\\"')
                lines.append(f"  {source} -->|{label}| {target};")

        return "\n".join(lines) + "\n"


class ToolSelectionPolicy(FrozenModel):
    """
    Declarative policy controlling how tool usage is explored in a ReAct turn.

    Practical presets:
    - default assistant: `allow_parallel_calls=False`, no explicit call limit
    - fast investigation: `allow_parallel_calls=True` for independent reads
    - strict mode: set `max_tool_calls_per_turn=1` to cap exploration
    """

    allow_parallel_calls: bool = Field(
        default=False,
        description=(
            "Allow the runtime to execute independent tool calls in parallel. "
            "DECLARATIVE ONLY today: the ReAct runtime does not pass this to "
            "the model, and its sole production effect is one sentence in "
            "`AgentPreview.summary` (`AGENT-THINKING-API-RFC.md` §C.8 measured "
            "this and recorded it as 'Decorative. Never reaches the model')."
        ),
    )
    max_tool_calls_per_turn: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Cap on tool calls in one assistant turn. ENFORCED: the ReAct frame "
            "appends LangChain's `ToolCallLimitMiddleware` with this as its "
            "`run_limit` whenever it is set (`react/middleware/frame.py`), "
            "placed after the HITL gate so `after_model`'s reverse ordering "
            "blocks an over-limit call before a human is ever asked about it. "
            "`None` (the default) means no cap — the middleware is not appended "
            "at all. See `MODEL-REASONING-ENABLEMENT-RFC.md` §9: this is the "
            "guardrail reasoning-capable agents are expected to set, because "
            "reasoning on a tool loop was measured re-issuing duplicate calls."
        ),
    )


class ToolApprovalPolicy(FrozenModel):
    """
    Declarative human-approval policy for ReAct tool execution.

    Why this is separate from tool selection:
    - tool selection answers "may the agent call tools?"
    - tool approval answers "when must a human validate a tool call first?"

    How to read this policy:
    - `enabled=False`: no approval pauses
    - `enabled=True`: apply explicit tool list first, then runtime heuristics
      for read-only vs mutating tool names

    Example:
    - `enabled=True` and `always_require_tools=("delete_ticket",)` means
      `delete_ticket` always pauses for approval, and mutating tools like
      `update_*` also pause via heuristic.
    """

    enabled: bool = Field(
        default=False,
        description="Enable human approval checks before selected tool executions.",
    )
    always_require_tools: tuple[str, ...] = Field(
        default=(),
        description=(
            "Exact tool names that always require approval when enabled, "
            "for example ('delete_ticket', 'artifact.publish')."
        ),
    )


class ReActPolicy(FrozenModel):
    """
    Compact description of a broad tool-using assistant.

    This is the right abstraction when the developer wants to describe how the
    assistant should behave in general, not to script a workflow step by step.

    `system_prompt_template` carries the whole behaviour — strategy, tone and
    the sharp operating rules alike; the runtime adds the platform-wide blocks,
    the tool listing and the output contract around it at execution time.

    Common policy shapes:
    - "Prompt only": no tools, no approval
    - "RAG helper": search tools + grounding rules in the template
    - "Operations copilot": tools + explicit approval on risky actions
    """

    system_prompt_template: str = Field(
        ...,
        min_length=1,
        description=(
            "Primary assistant instructions rendered as the runtime system prompt."
        ),
    )
    tool_selection: ToolSelectionPolicy = Field(
        default_factory=ToolSelectionPolicy,
        description="How tool calls are selected and paced during a turn.",
    )
    tool_approval: ToolApprovalPolicy = Field(
        default_factory=ToolApprovalPolicy,
        description=(
            "When a tool call must pause for explicit human validation first."
        ),
    )


class ProxyTransportKind(str, Enum):
    """Transport mechanism used by proxy agents to reach external executors."""

    HTTP = "http"
    MCP = "mcp"
    QUEUE = "queue"


class ProxySpec(FrozenModel):
    """
    Typed transport target for a `ProxyAgentDefinition`.

    Exactly one target style is valid:
    - HTTP/MCP: `endpoint_url`
    - QUEUE: `queue_name`
    """

    transport: ProxyTransportKind
    endpoint_url: AnyUrl | None = None
    queue_name: str | None = None
    timeout_ms: int = Field(default=5000, ge=100)

    @model_validator(mode="after")
    def validate_target(self) -> "ProxySpec":
        if self.transport in {ProxyTransportKind.HTTP, ProxyTransportKind.MCP}:
            if self.endpoint_url is None:
                raise ValueError(
                    f"endpoint_url is required when transport={self.transport.value!r}."
                )
            if self.queue_name is not None:
                raise ValueError(
                    f"queue_name must be omitted when transport={self.transport.value!r}."
                )

        if self.transport == ProxyTransportKind.QUEUE:
            if self.queue_name is None:
                raise ValueError("queue_name is required when transport='queue'.")
            if self.endpoint_url is not None:
                raise ValueError("endpoint_url must be omitted when transport='queue'.")

        return self


_DEPRECATED_REASONING_WARNED: set[type] = set()


def _warn_deprecated_reasoning_once(cls: type) -> None:
    """One warning per definition class, not per instance or turn."""

    if cls in _DEPRECATED_REASONING_WARNED:
        return
    _DEPRECATED_REASONING_WARNED.add(cls)
    logger.warning(
        "[fred-sdk] %s sets reasoning_enabled/reasoning_default_on: these "
        "AgentDefinition fields are deprecated and ignored (reasoning follows "
        "the model now); remove them before the next SDK minor.",
        cls.__qualname__,
    )


class AgentDefinition(FrozenModel, ABC):
    """
    Pure declaration of a business-facing agent.

    Concrete subclasses describe the role, the editable business surface, and
    the execution style. Fred runtime turns that declaration into a live agent
    later.
    """

    agent_id: str = Field(..., min_length=1)
    role: str = Field(..., min_length=1)
    description: str = Field(..., min_length=1)
    description_by_lang: Optional[Dict[str, str]] = None
    tags: tuple[str, ...] = ()
    fields: tuple[FieldSpec, ...] = ()
    tuning_values: dict[str, TuningValue] = Field(
        default_factory=dict,
        description=(
            "Runtime tuning values forwarded from control-plane enrollment. "
            "Keyed by FieldSpec.key. Read via context.tuning_values in graph steps "
            "or via definition.tuning_values in react prompting. "
            "Populated by _apply_runtime_tuning; do not set manually in agent definitions."
        ),
    )
    execution_category: ExecutionCategory
    public: bool = True
    """
    Whether this agent is a user-facing entry point.

    Public agents (the default) appear in /v1/models and /agents listings so
    that OpenAI-compatible frontends and developer tools can discover them.

    Set to False for sub-agents that are only invoked internally via
    context.invoke_agent() — e.g. the child agents of a TeamAgent in route
    mode.  They must still be registered so the runtime can find and execute
    them, but they should not be presented as top-level chat models.
    """
    supports_capabilities: bool = Field(
        default=True,
        description=(
            "Whether this agent honestly participates in capability selection "
            "(the platform's HITL-gated tool packs offered by agent-instance "
            "creation/editing), as opposed to just happening to have some "
            "compatible capability registered on its pod. Defaults to True on "
            "the shared base — ReAct agents' whole execution model is tool/"
            "capability selection, so every existing ReAct agent keeps working "
            "unchanged. GraphAgentDefinition overrides this to False by default "
            "(see there) since today's graph node functions do not consume "
            "capability-provided tools; a graph agent author who deliberately "
            "wants their agent to participate opts back in explicitly with "
            "`supports_capabilities = True` on their own definition. This is "
            "orthogonal to `declared_tool_refs` / `default_mcp_servers` (the "
            "separate, older mechanism both agent kinds already use to declare "
            "their own hardcoded tool needs) — do not conflate the two. With "
            "False, the capabilities listed in `default_mcp_servers` are still "
            "shown as included with the agent: always active and configurable, "
            "never selectable."
        ),
    )
    reasoning_enabled: bool = Field(
        default=False,
        deprecated=True,
        description=(
            "Deprecated, ignored. Reasoning now follows the model: platform "
            "admins enable it per model and teams set its default. Accepted "
            "for one SDK minor so existing pods still load, then removed."
        ),
    )
    reasoning_default_on: bool = Field(
        default=False,
        deprecated=True,
        description="Deprecated, ignored. See `reasoning_enabled`.",
    )

    @model_validator(mode="after")
    def _warn_deprecated_reasoning_fields(self) -> "AgentDefinition":
        # Read through __dict__: attribute access on a deprecated field warns.
        values = self.__dict__
        if values.get("reasoning_enabled") or values.get("reasoning_default_on"):
            _warn_deprecated_reasoning_once(type(self))
        return self

    def preview(self) -> AgentPreview:
        return AgentPreview.none(note="No preview provided by this agent definition.")

    def _build_inspection(
        self,
        *,
        declared_tool_refs: tuple[ToolRequirement, ...] = (),
        default_mcp_servers: tuple[MCPServerRef, ...] = (),
    ) -> AgentInspection:
        """
        Build the shared inspection payload for one agent definition.

        Why this exists:
        - all v2 agent families share the same safe inspection shape
        - only some families expose tool refs or MCP defaults, so the shared builder
          should accept those values explicitly instead of forcing them onto every base
          contract

        How to use:
        - call from `inspect()` in the concrete family with the tool/MCP surface
          that actually belongs to that family

        Example:
        - `return self._build_inspection(declared_tool_refs=self.declared_tool_refs, default_mcp_servers=self.default_mcp_servers)`
        """

        return AgentInspection(
            agent_id=self.agent_id,
            role=self.role,
            description=self.description,
            description_by_lang=self.description_by_lang,
            tags=self.tags,
            fields=self.fields,
            execution_category=self.execution_category,
            declared_tool_refs=declared_tool_refs,
            default_mcp_servers=default_mcp_servers,
            preview=self.preview(),
        )

    def inspect(self) -> AgentInspection:
        """
        Return the safe inspection payload for this agent definition.

        Why this exists:
        - callers need one non-activating introspection entrypoint on every v2 agent
        - the base contract should still work for agent families with no local tool
          declaration surface, such as proxy agents

        How to use:
        - call through `inspect_agent(...)` or directly on the definition

        Example:
        - `inspection = definition.inspect()`
        """

        return self._build_inspection()


class GraphAgentDefinition(AgentDefinition, ABC):
    """
    Authoring contract for workflow-shaped agents.

    Use this when the user experience depends on a clear business journey:
    qualify, identify, collect context, ask for approval, then act. The graph
    expresses that journey in a way that remains understandable to developers,
    product owners, and demo audiences.
    """

    execution_category: ExecutionCategory = ExecutionCategory.GRAPH
    supports_capabilities: bool = Field(
        default=False,
        description=(
            "Graph agents default to False: no graph agent's node functions "
            "consume capability-provided tools today (they use "
            "`declared_tool_refs` / `default_mcp_servers` or direct calls "
            "instead), so the honest default is 'not offered'. Override to "
            "True on a specific GraphAgentDefinition subclass only if that "
            "agent's own node functions genuinely read from the capability/"
            "tool-selection surface at runtime."
        ),
    )
    declared_tool_refs: tuple[ToolRequirement, ...] = Field(
        default=(),
        description=(
            "Exact Fred tools declared by this workflow agent. "
            "Use this when graph nodes may invoke first-class Fred tools during "
            "execution."
        ),
    )
    default_mcp_servers: tuple[MCPServerRef, ...] = Field(
        default=(),
        description=(
            "Default MCP servers Fred should attach for this workflow agent. "
            "Use this when graph execution should see external MCP tools at runtime."
        ),
    )

    @abstractmethod
    def build_graph(self) -> GraphDefinition:
        """Return the pure structural graph definition."""

    @abstractmethod
    def input_model(self) -> type[BaseModel]:
        """Return the typed input model accepted by the graph runtime."""

    @abstractmethod
    def state_model(self) -> type[BaseModel]:
        """Return the typed mutable state model used during graph execution."""

    @abstractmethod
    def output_model(self) -> type[BaseModel]:
        """Return the typed final output model produced by the graph runtime."""

    conversation_history_max_turns: ClassVar[int] = 20
    """Maximum number of prior turns carried forward. Oldest-first truncation."""

    @abstractmethod
    def build_initial_state(
        self,
        input_model: BaseModel,
        binding: BoundRuntimeContext,
    ) -> BaseModel:
        """
        Build the initial graph state for one execution.

        This method MUST remain pure: it may derive values from the bound
        runtime context, but MUST NOT perform I/O.
        """

    def _turn_carry_fields(self) -> frozenset[str]:
        """
        Return the set of state field names that carry forward across turns.

        The default includes ``conversation_history`` when the state model
        declares it (i.e. inherits from ``ConversationalState``).  Override to
        add agent-specific continuity fields.
        """
        state_fields = self.state_model().model_fields
        if "conversation_history" in state_fields:
            return frozenset({"conversation_history"})
        return frozenset()

    def build_turn_state(
        self,
        input_model: BaseModel,
        binding: BoundRuntimeContext,
        previous_state: BaseModel | None = None,
        invocation_turns: tuple[ConversationTurn, ...] = (),
    ) -> BaseModel:
        """
        Build the initial state for a new turn, carrying forward continuity fields.

        Carry-forward policy (P1–P3 from the memory RFC):
        - Only fields declared by ``_turn_carry_fields()`` are carried from
          ``previous_state``; all other fields come from ``build_initial_state``.
        - When there is no ``previous_state`` but ``invocation_turns`` is
          non-empty, those turns seed ``conversation_history`` on the first
          callee turn so the sub-agent understands the caller's context.
        - Agents whose state does not include ``ConversationalState`` are
          completely unaffected by this default implementation.
        """
        base = self.build_initial_state(input_model, binding)
        carry_fields = self._turn_carry_fields()
        if not carry_fields:
            return base

        max_turns = self.__class__.conversation_history_max_turns

        if previous_state is not None:
            base_fields = set(type(base).model_fields)
            prev_fields = set(type(previous_state).model_fields)
            shared = carry_fields & base_fields & prev_fields
            updates: dict[str, object] = {}
            for field_name in shared:
                value = getattr(previous_state, field_name)
                if field_name == "conversation_history":
                    value = tuple(value[-max_turns:])
                updates[field_name] = value
            return base.model_copy(update=updates) if updates else base

        if invocation_turns and "conversation_history" in carry_fields:
            return base.model_copy(
                update={"conversation_history": tuple(invocation_turns[-max_turns:])}
            )

        return base

    def build_completed_state(self, state: BaseModel) -> BaseModel:
        """
        Normalize the terminal graph state before it is persisted.

        Called by the runtime after the last node completes and before
        checkpointing. The default implementation is the identity function.
        Override (or let ``TeamAgent`` auto-generate) to append a
        ``ConversationTurn`` so that turn N+1 sees the completed exchange.
        """
        return state

    @abstractmethod
    def node_handlers(self) -> Mapping[str, object]:
        """
        Return executable node handlers keyed by `GraphDefinition.node_id`.

        The runtime validates and binds these handlers; authors do not manage
        LangGraph directly.
        """

    @abstractmethod
    def build_output(self, state: BaseModel) -> BaseModel:
        """
        Build the final typed output from the terminal graph state.

        This method MUST remain pure.
        """

    def preview(self) -> AgentPreview:
        graph = self.build_graph()
        return AgentPreview(
            kind=PreviewKind.MERMAID,
            content=graph.to_mermaid(),
        )

    def inspect(self) -> AgentInspection:
        """
        Return the safe inspection payload for this workflow agent.

        Why this exists:
        - graph agents expose declared tool refs and optional MCP defaults as part of
          their executable contract
        - inspection should surface that without activating runtime dependencies

        How to use:
        - call when UI or backend needs the non-executable graph summary

        Example:
        - `inspection = graph_definition.inspect()`
        """

        return self._build_inspection(
            declared_tool_refs=self.declared_tool_refs,
            default_mcp_servers=self.default_mcp_servers,
        )


class ReActAgentDefinition(AgentDefinition, ABC):
    """
    Authoring contract for broad assistants and tool supervisors.

    Use this when the service is mainly conversational: understand the request,
    decide whether tools are useful, and answer naturally. The business value
    comes from flexibility, not from enforcing a fixed step-by-step process.
    """

    execution_category: ExecutionCategory = ExecutionCategory.REACT
    declared_tool_refs: tuple[ToolRequirement, ...] = Field(
        default=(),
        description=(
            "Exact Fred tools declared by this conversational agent. "
            "Use this for first-class Fred tool refs such as `knowledge_search`."
        ),
    )
    default_mcp_servers: tuple[MCPServerRef, ...] = Field(
        default=(),
        description=(
            "Default MCP servers Fred should attach for this conversational agent. "
            "Use this when external MCP tools should be available by default at runtime."
        ),
    )

    @abstractmethod
    def policy(self) -> ReActPolicy:
        """Return the pure ReAct policy used by the platform runtime."""

    def inspect(self) -> AgentInspection:
        """
        Return the safe inspection payload for this ReAct agent.

        Why this exists:
        - ReAct agents expose declared tool refs and optional MCP defaults as part of
          their authoring/runtime contract
        - inspection should show that surface without constructing LangChain tools

        How to use:
        - call when UI or backend needs the non-activating ReAct summary

        Example:
        - `inspection = react_definition.inspect()`
        """

        return self._build_inspection(
            declared_tool_refs=self.declared_tool_refs,
            default_mcp_servers=self.default_mcp_servers,
        )

    def preview(self) -> AgentPreview:
        policy = self.policy()
        tool_count = len(self.declared_tool_refs)
        summary = (
            "ReAct runtime\n"
            f"- Declared tools: {tool_count}\n"
            f"- Parallel tool calls: {'yes' if policy.tool_selection.allow_parallel_calls else 'no'}\n"
            f"- Human approval: {'yes' if policy.tool_approval.enabled else 'no'}\n"
        )
        if policy.tool_selection.max_tool_calls_per_turn is not None:
            summary += f"- Max tool calls per turn: {policy.tool_selection.max_tool_calls_per_turn}\n"
        return AgentPreview(kind=PreviewKind.TEXT, content=summary)


class DeepAgentDefinition(ReActAgentDefinition, ABC):
    """
    Authoring contract for deep-agent style assistants.

    Runtime intent:
    - keep the same message/tool contract as ReAct
    - allow a dedicated deep runtime implementation
    """

    execution_category: ExecutionCategory = ExecutionCategory.DEEP


class ProxyAgentDefinition(AgentDefinition, ABC):
    """Authoring contract for agents delegated to an external runtime endpoint."""

    execution_category: ExecutionCategory = ExecutionCategory.PROXY

    @abstractmethod
    def proxy_spec(self) -> ProxySpec:
        """Return the pure proxy transport specification."""

    def preview(self) -> AgentPreview:
        spec = self.proxy_spec()
        target = (
            spec.queue_name
            if spec.transport == ProxyTransportKind.QUEUE
            else str(spec.endpoint_url)
        )
        summary = (
            "Proxy runtime\n"
            f"- Transport: {spec.transport.value}\n"
            f"- Target: {target}\n"
            f"- Timeout (ms): {spec.timeout_ms}\n"
        )
        return AgentPreview(kind=PreviewKind.TEXT, content=summary)
