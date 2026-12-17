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
`AgentCapability` — the Tier 0 abstraction for modular agent features
(#1973, RFC AGENT-CAPABILITY-RFC.md §3.2).

Why this module exists:
- one abstraction carries a feature's declaration (manifest), its save-time
  validation, its computed chat surface, and its runtime middleware stack —
  replacing the per-feature scatter the RFC measures in §1.1

How to use:
- subclass with the three generic parameters and declare `manifest` plus the
  typed models; implement `tools()` — the primary, execution-model-agnostic
  authoring surface every simple capability needs::

      class PptFillerCapability(AgentCapability[PptConfig, PptStored, PptTurn]):
          manifest = CapabilityManifest(id="ppt_filler", ...)
          ConfigModel = PptConfig
          StoredConfigModel = PptStored     # defaults to ConfigModel if omitted
          TurnOptionsModel = PptTurn        # defaults to EmptyModel if omitted

          def tools(self, ctx): ...

  `middleware()` has a default that wraps `tools()` for `create_agent()`
  (ReAct); override `middleware()` directly only for ReAct-loop-specific hooks
  a plain tool cannot express (dynamic per-turn prompt injection, model-call
  wrapping). Static, per-turn-identical prompt text has a cheaper path — see
  `McpCapability.prompt_group()`.

- installing the package IS the registration: declare a `fred.capabilities`
  entry point pointing at the subclass (RFC §4, §7)

Contract rules (RFC §3.2, §5.3):
- returned middleware must act only on the capability's own tools and state
  channels; capabilities must be mutually order-independent
- interrupt/HITL middleware is excluded — declare `HitlSpec`s instead (§5.4)
- capability `state_schema` channels are JSON-primitive by default; typed
  (pydantic) channels opt into the checkpointer msgpack allowlist via
  `manifest.state_models` (§5.2 spike rule, #1971)
"""

from __future__ import annotations

from abc import ABC
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any, ClassVar, Generic, Literal, TypeVar, cast

from langchain.agents.middleware import AgentMiddleware
from pydantic import BaseModel, ConfigDict

from .context import CapabilityContext, CapabilityIdentity, EmptyModel, SaveContext
from .drafts import ConversationDrafts
from .fork import CapabilityForkState
from .hitl import HitlSpec
from .manifest import CapabilityManifest, ChatControlSpec, UploadedFile
from .preparation import CapabilityObjects, PreparationContext, PreparationResult

if TYPE_CHECKING:
    from langchain_core.tools import BaseTool
    from sqlalchemy.ext.asyncio import AsyncSession

ConfigT = TypeVar("ConfigT", bound=BaseModel)
StoredT = TypeVar("StoredT", bound=BaseModel)
TurnOptionsT = TypeVar("TurnOptionsT", bound=BaseModel)


class CapabilityReadiness(BaseModel):
    """
    Whether a saved capability slice can serve turns yet. `pending` and
    `failed` keep the agent suspended (`capability_pending`); `detail` is the
    plain-language failure shown to the editor.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    state: Literal["ready", "pending", "failed"]
    detail: str | None = None

    @classmethod
    def ready(cls) -> "CapabilityReadiness":
        return cls(state="ready")

    @classmethod
    def pending(cls) -> "CapabilityReadiness":
        return cls(state="pending")

    @classmethod
    def failed(cls, detail: str) -> "CapabilityReadiness":
        return cls(state="failed", detail=detail)


class AgentCapability(ABC, Generic[ConfigT, StoredT, TurnOptionsT]):
    """
    One modular agent feature: declaration + validation + runtime middleware.

    The four typed models (RFC §3.2):
    - `ConfigModel`: what the user SENDS at agent creation (drives
      `manifest.config_fields`)
    - `StoredConfigModel`: what the platform PERSISTS after
      `validate_config` enrichment; defaults to `ConfigModel`, and a
      capability deriving state at save time declares it as a SUBCLASS of
      `ConfigModel` (RFC §3.2)
    - `TurnOptionsModel`: typed chat-time values (RFC §3.5); `EmptyModel`
      if none
    - `TeamSettingsModel`: typed per-team enablement settings (RFC §8.2);
      `EmptyModel` until Tier 3
    """

    manifest: ClassVar[CapabilityManifest]
    ConfigModel: ClassVar[type[BaseModel]]
    StoredConfigModel: ClassVar[type[BaseModel]]
    TurnOptionsModel: ClassVar[type[BaseModel]] = EmptyModel
    TeamSettingsModel: ClassVar[type[BaseModel]] = EmptyModel
    # Opt-in: preserve typed composer targets across HITL segments and reloads.
    persist_turn_options: ClassVar[bool] = False

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        # StoredConfigModel defaults to ConfigModel (RFC §3.2). Only default it
        # when the subclass declares its own ConfigModel and no
        # StoredConfigModel is visible anywhere in the MRO.
        if (
            "ConfigModel" in cls.__dict__
            and getattr(cls, "StoredConfigModel", None) is None
        ):
            cls.StoredConfigModel = cls.__dict__["ConfigModel"]

    async def validate_config(
        self,
        config: ConfigT,
        uploads: Mapping[str, list[UploadedFile]],
        ctx: SaveContext,
    ) -> StoredT:
        """
        Agent-save-time input → stored transform (RFC §3.2, §3.8).

        Default: validate the input against `StoredConfigModel` unchanged —
        correct for capabilities without save-time enrichment. Override to
        parse uploads, raise typed validation errors, store asset binaries
        through `ctx.services` and keep only their keys.
        """

        del uploads, ctx
        return cast(StoredT, self.StoredConfigModel.model_validate(config.model_dump()))

    async def prepare(self, ctx: PreparationContext) -> PreparationResult:
        """Persist/reuse the result for the exact CP preparation, without a turn."""
        raise NotImplementedError("This capability has no durable preparation")

    async def retire_preparation(self, ctx: PreparationContext) -> None:
        """Fence late writes and release derived bytes; replay must be harmless.

        Raise while erasure cannot be established: the preparation stays uncleaned.
        """
        raise NotImplementedError("This capability has no durable preparation")

    def bind_objects(self, objects: CapabilityObjects) -> None:
        """Receive this capability's object namespace at pod startup. Default: unused."""
        del objects

    async def capture_fork_state(
        self, session_id: str, user_id: str, agent_instance_id: str
    ) -> CapabilityForkState | None:
        """Capture coherent private state, then persist its objects outside SQL."""
        return None

    async def prepare_turn_publication(
        self, identity: CapabilityIdentity, exchange_id: str
    ) -> CapabilityForkState | None:
        """Prepare successful-turn writes and their exact fork snapshot outside SQL.

        Tools stage drafts without public UI parts. None means no pending writes;
        immutable objects are prepared here, never in the publication transaction.
        """
        return None

    async def publish_turn(
        self,
        session: AsyncSession,
        identity: CapabilityIdentity,
        exchange_id: str,
        prepared: CapabilityForkState,
        parts: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        """Validate/publish prepared drafts in the history transaction, SQL only.

        Validate optimistic heads and the exact prepared snapshot; fail closed on
        a stale candidate. Preserve other capabilities' parts and append final
        references. A repeated exchange must be harmless.
        """
        raise NotImplementedError("This capability has no staged turn publication")

    async def restore_fork_state(
        self,
        session: AsyncSession,
        session_id: str,
        user_id: str,
        agent_instance_id: str,
        snapshot: CapabilityForkState,
        object_bytes: Mapping[str, bytes],
    ) -> None:
        """Restore into the caller's transaction; no external I/O is allowed."""
        raise NotImplementedError("This capability has no editable fork state")

    async def conversation_drafts(
        self, session_id: str, user_id: str, agent_instance_id: str
    ) -> ConversationDrafts | None:
        """The person's drafts this capability holds in the conversation, read
        when the agent proposes an action. Default None: not reported."""
        return None

    def chat_controls(self, config: StoredT) -> list[ChatControlSpec]:
        """
        Computed chat-time control descriptors for one agent instance
        (RFC §3.3). Evaluated at session-prep time, never persisted (§3.7).
        List order = display order. Default: no chat controls.
        """

        del config
        return []

    def upgrade_config(self, stored: Mapping[str, Any], from_version: str) -> StoredT:
        """
        Migrate an old stored-config shape (RFC §3.9). Runs lazily at read
        time. Default: plain `StoredConfigModel` validation. A raising upgrade
        suspends the agent (`capability_config_invalid`).
        """

        del from_version
        return cast(StoredT, self.StoredConfigModel.model_validate(stored))

    def validate_export(self, stored: StoredT) -> None:
        """Reject an export that would lose an active source-scope dependency.

        Called with upgraded settings before private fields are reset. Raise
        ValueError with an editor-facing reason, without private identifiers.
        Ordinary cross-space copies retain their existing reset/save contract.
        """
        del stored

    async def readiness(
        self, stored: StoredT, identity: CapabilityIdentity
    ) -> CapabilityReadiness:
        """
        Whether this instance's saved slice is ready to serve turns, for a
        capability whose save starts background work. Asked by control-plane
        after a save, on listings and on re-checks, so it must return quickly:
        it only consults persisted results and never starts work. Default: ready.
        The UI names the pending work from the frontend locale key
        `capability.<id>.preparing` when the capability ships one.
        """

        del stored, identity
        return CapabilityReadiness.ready()

    def hitl_specs(self) -> Sequence[HitlSpec]:
        """
        Approval declarations for this capability's tools (RFC §5.4), merged
        into the single platform HITL gate at assembly. Default: none.
        """

        return ()

    @classmethod
    def migrations_location(cls) -> str | None:
        """
        Filesystem path to this capability's own Alembic script directory
        (RFC §7.1).

        Why this exists:
        - a capability that declares `manifest.tables` ships its own migration
          scripts, applied under a per-capability version table
          (`cap_<id>_alembic_version`) — never rebased against fred-runtime's
          tree or another capability's (RFC §7.1)
        - `python -m fred_runtime migrate` discovers installed capabilities via
          the same `fred.capabilities` entry points and, for each one that
          returns a location here, runs `alembic upgrade head` against it

        How to use:
        - return an absolute path to the package's Alembic dir (the dir holding
          `env.py` + `versions/`), typically resolved relative to `__file__`
        - return `None` (default) when the capability owns no tables
        """

        return None

    def tools(
        self, ctx: CapabilityContext[StoredT, TurnOptionsT]
    ) -> Sequence["BaseTool"]:
        """
        The runtime half, execution-model-agnostic (RFC §3.2, §5): the plain
        LangChain tools this capability's turn exposes, bound to `ctx`. This is
        the PRIMARY authoring surface — implement this, not `middleware()`,
        unless the capability needs a ReAct-loop-specific hook `middleware()`
        offers (prompt injection, model-call wrapping) that a plain tool
        cannot express.

        Default: no tools.
        """

        del ctx
        return ()

    def middleware(
        self, ctx: CapabilityContext[StoredT, TurnOptionsT]
    ) -> Sequence["AgentMiddleware"]:
        """
        The ReAct-loop-only escape hatch (RFC §3.2, §5): the LangChain
        middleware STACK carrying this capability's tools and hooks, bound to
        the turn's context. Authored list order is preserved within this
        capability's block (§5.3). Only `create_agent()` (ReAct) consumes
        this; Graph agents never see it (Invariant A).

        Default: wraps `tools()` in one generic tool-carrier middleware, which
        is correct for every capability whose only runtime need is exposing
        tools. Override directly only for a genuine ReAct-loop hook `tools()`
        cannot express (prompt injection outside the static prompt, model-call
        wrapping) — a capability that only needs to contribute static,
        per-turn-identical prompt text has a cheaper path than this hook: see
        `McpCapability.prompt_group()`, consumed by whatever assembles the
        static system prompt, not by a per-model-call middleware.
        """

        tools = self.tools(ctx)
        if not tools:
            return []
        return [ToolCarrierMiddleware(tools, capability_id=self.manifest.id)]

    def subagent_middleware(
        self, ctx: CapabilityContext[StoredT, TurnOptionsT]
    ) -> Sequence["AgentMiddleware"]:
        """
        What a capability kept from subagents (`available_to_subagents=False`)
        still gives the agent when it runs as a delegated child or callee:
        read-only context, never tools. The memory capability puts the agent's
        own notes in front of the model this way, without its write tools.
        Ignored when the capability is available to subagents.

        Default: nothing.
        """

        del ctx
        return ()


class ToolCarrierMiddleware(AgentMiddleware):
    """
    Carries one capability's `tools()` output for `create_agent()` to bind.

    Public (not `_`-prefixed) so the runtime assembly loop
    (`fred_runtime.capabilities.assembly.build_capability_agent_block`) can
    build it directly from the SAME `tools(ctx)` call used for
    `CapabilityAgentBlock.tools`/HITL binding, instead of letting the default
    `middleware()` above call `tools(ctx)` a second, separate time (CAPAB-02)
    — one `tools()` call per capability per assembly, one set of tool
    instances shared by every consumer.
    """

    def __init__(self, tools: Sequence["BaseTool"], *, capability_id: str) -> None:
        super().__init__()
        self.tools = list(tools)
        self._capability_id = capability_id

    @property
    def name(self) -> str:
        # Unique per capability. An agent may select several tool-bearing
        # capabilities, each contributing one of these instances;
        # `create_agent` rejects a middleware list with duplicate `.name`s
        # ("Please remove duplicate middleware instances."), and the base
        # default is the shared class name. Keying on the capability id keeps
        # every instance distinct (mirrors the now-removed
        # `_McpInstructionsMiddleware`, `fred_runtime/capabilities/mcp.py`,
        # which hit this exact bug first, before #2455 removed it entirely).
        return f"ToolCarrier[{self._capability_id}]"
