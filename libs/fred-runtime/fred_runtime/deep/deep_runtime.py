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
Minimal runtime for v2 deep-agent definitions.

This runtime deliberately reuses the ReAct transport/event layer and only swaps
the compiled agent constructor to `deepagents.create_deep_agent`.

How to read this file:
- a deep agent is still in the ReAct family at the Fred contract level
- it keeps the same typed input/output and runtime events as `ReActRuntime`
- the only intended difference here is the internal planning/execution engine
"""

from __future__ import annotations

import logging
from collections.abc import Collection, Mapping, Sequence
from dataclasses import replace
from pathlib import PurePosixPath
from typing import cast

from deepagents.backends import CompositeBackend
from deepagents.backends.protocol import BackendProtocol
from deepagents.middleware.filesystem import FilesystemMiddleware, FilesystemPermission
from deepagents.middleware.skills import SkillsMiddleware
from deepagents.middleware.unsupported_content import UnsupportedContentMiddleware
from fred_core.kpi import BaseKPIWriter
from fred_sdk.contracts.context import BoundRuntimeContext
from fred_sdk.contracts.models import ReActAgentDefinition, ToolApprovalPolicy
from fred_sdk.contracts.runtime import (
    ConversationFilesystemPort,
    Executor,
    RuntimeServices,
    TracerPort,
    WorkspaceFsPort,
)
from fred_sdk.contracts.skills import SkillsPort
from langchain.agents.middleware import AgentMiddleware, TodoListMiddleware
from langchain.agents.middleware.tool_call_limit import ToolCallLimitMiddleware
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import ContentBlock
from langchain_core.tools import BaseTool
from langgraph.types import Checkpointer

from fred_runtime.capabilities.assembly import (
    CapabilityAgentBlock,
    collect_available_tool_names,
)
from fred_runtime.conversation_filesystem import ConversationFilesystemService
from fred_runtime.deep.concat_files import ConcatFilesMiddleware
from fred_runtime.deep.conversation_backend import ConversationNamespaceBackend
from fred_runtime.deep.conversation_files import TOOL_NAMES, ConversationFilesMiddleware
from fred_runtime.deep.conversation_port import DeepConversationFilesystemPort
from fred_runtime.react.middleware.checkpoint_hygiene import CheckpointHygieneMiddleware
from fred_runtime.react.middleware.current_date import CurrentDateMiddleware
from fred_runtime.react.middleware.hitl import (
    DeepChildHitlMiddleware,
    FredHitlMiddleware,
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
from fred_runtime.react.middleware.vision import VisionMiddleware, turn_images
from fred_runtime.react.react_model_adapter import extract_model_name_from_object
from fred_runtime.react.react_prompting import (
    compose_system_prompt as _compose_system_prompt,
)
from fred_runtime.react.react_prompting import (
    render_prompt_template as _render_prompt_template,
)
from fred_runtime.react.react_runtime import (
    ReActInput,
    ReActOutput,
    ReActRuntime,
    _CompiledReActAgent,
    _TransportBackedReActExecutor,
)
from fred_runtime.react.react_tool_binding import (
    BoundTool,
    ReActToolBinder,
)
from fred_runtime.react.react_tool_binding import (
    build_runtime_tool_prompt_suffix as _build_runtime_tool_prompt_suffix,
)
from fred_runtime.react.react_tool_binding import (
    tabular_tools_bound as _tabular_tools_bound,
)
from fred_runtime.react.react_tool_resolution import ReActRuntimeToolResolver
from fred_runtime.runtime_support.run_scope import in_nested_run
from fred_runtime.runtime_support.tool_approval import (
    CapabilityHitlBinding,
    proposing_tool_names,
)
from fred_runtime.runtime_support.turn_steering import TurnSteeringMiddleware
from fred_runtime.skills.catalog import PlatformSkills
from fred_runtime.skills.native import (
    NATIVE_SKILLS_SYSTEM_PROMPT,
    NativeSkillPolicyMiddleware,
)

logger = logging.getLogger(__name__)

_SUBAGENT_FRAMING = (
    "You are running as a sub-agent: another instance of yourself delegated one "
    "task to you. There is no user in this conversation and no one to ask. "
    "Instructions about greeting a user, asking what to do next or offering "
    "options do not apply here. Do not ask clarifying questions or delegate "
    "further. Carry out the task as described, preserve its arguments, and make "
    "reasonable assumptions where it is silent. Report any action requiring "
    "human approval to the parent agent instead of attempting to bypass it."
)

_FILESYSTEM_TOOL_NAMES: tuple[str, ...] = (
    "ls",
    "read_file",
    "write_file",
    "edit_file",
    "glob",
    "grep",
    "execute",
)
_SAFE_FILESYSTEM_TOOL_NAMES: frozenset[str] = frozenset(
    name for name in _FILESYSTEM_TOOL_NAMES if name != "execute"
)
_CONVERSATION_FILESYSTEM_PROMPT = (
    "# Conversation filesystem\n\n"
    "- `/` is the shared workspace for collaboration between the "
    "parent agent and its sub-agents in this conversation.\n"
    "- In managed Fred conversations, users can preview and download current "
    "root workspace files from the Conversation files panel. Explicit "
    "publication creates a separate catalogue copy; it is not required to "
    "read a working file in that panel.\n"
    "- Use absolute paths when creating or editing shared files, for example "
    "`/notes.md`.\n"
    "- `/.deep/` is reserved for runtime artifacts. Do not write or edit files "
    "there. Other mounted filesystems may also be read-only."
)


class DeepAgentRuntime(ReActRuntime):
    """
    Runtime implementation for `DeepAgentDefinition`.

    Scope is intentionally minimal:
    - deep agents are specialized ReAct agents in Fred v2
    - same typed input/output and events as ReAct
    - deep-agent planner/runtime from `deepagents`
    """

    def __init__(
        self,
        *,
        definition: ReActAgentDefinition,
        services: RuntimeServices,
        capability_block: CapabilityAgentBlock | None = None,
        conversation_filesystem: ConversationFilesystemService | None = None,
        subagent_permissions: list[FilesystemPermission] | None = None,
    ) -> None:
        super().__init__(
            definition=definition,
            services=services,
            capability_block=capability_block,
        )
        self._conversation_filesystem = conversation_filesystem
        self._subagent_permissions = (
            tuple(subagent_permissions) if subagent_permissions is not None else None
        )

    async def build_executor(
        self, binding: BoundRuntimeContext
    ) -> Executor[ReActInput, ReActOutput]:
        self._scope_skills(binding)
        if self._model is None:
            raise RuntimeError("DeepAgentRuntime model is not initialized.")

        # DeepAgentRuntime overrides build_executor wholesale, so it needs its
        # own copy of ReActRuntime's "[V2][EXECUTOR] build start" line under
        # this module's own logger to stay distinguishable in the logs.
        logger.debug(
            "build start runtime=%s agent=%s declared_tool_refs=%r toolset_key=%r",
            type(self).__name__,
            self.definition.agent_id,
            [r.tool_ref for r in self.definition.declared_tool_refs],
            self._toolset_key(),
        )

        policy = self.definition.policy()
        if policy.system_prompt_template is None:
            raise RuntimeError(
                "DeepAgentRuntime requires a non-empty system_prompt_template."
            )
        if policy.tool_selection.max_tool_calls_per_turn is not None:
            raise NotImplementedError(
                "DeepAgentRuntime does not support per-turn tool-call limits in this minimal version."
            )
        capability_block = self._capability_block
        _reject_capability_filesystem_middleware(capability_block)

        capability_filesystem = self.services.conversation_filesystem
        if isinstance(capability_filesystem, DeepConversationFilesystemPort):
            backend, permissions = mount_skills(
                capability_filesystem.backend,
                capability_filesystem.permissions,
                self.services.skills,
            )
        else:
            backend, permissions = build_conversation_filesystem(
                self._conversation_filesystem, skills=self.services.skills
            )
        filesystem = (
            DeepConversationFilesystemPort(backend, permissions)
            if (
                capability_filesystem is None and self.services.workspace_fs is not None
            )
            or isinstance(capability_filesystem, DeepConversationFilesystemPort)
            or self.services.skills is not None
            else capability_filesystem
        )
        services = replace(self.services, conversation_filesystem=filesystem)
        catalogue = services.workspace_fs
        if catalogue is not None:
            catalogue.bind(binding)

        runtime_tools = ReActRuntimeToolResolver(
            declared_tool_refs=self.definition.declared_tool_refs,
            toolset_key=self._toolset_key(),
            services=services,
            binding=binding,
            include_skill_tools=False,
            capability_tool_names=tuple(tool.name for tool in capability_block.tools)
            if capability_block is not None
            else (),
        ).resolve_tools()
        bound_tools = ReActToolBinder(
            runtime_tools=runtime_tools,
            tracer=self.services.tracer,
            binding=binding,
        ).build_tools()
        parent_only = (
            capability_block.parent_only_capability_ids
            if capability_block
            else frozenset()
        )
        child_bound_tools = [
            tool
            for tool in bound_tools
            if tool.runtime_name != "ask_user" and tool.mcp_server_id not in parent_only
        ]
        child_capability_block = (
            capability_block.subagent_block or capability_block
            if capability_block is not None
            else None
        )
        available_tool_names = collect_available_tool_names(
            (
                *(bound_tool.runtime_name for bound_tool in bound_tools),
                *sorted(_SAFE_FILESYSTEM_TOOL_NAMES),
                *(("concat_files",) if filesystem is not None else ()),
                *(
                    TOOL_NAMES
                    if filesystem is not None and catalogue is not None
                    else ()
                ),
            ),
            capability_block,
        )
        child_available_tool_names = collect_available_tool_names(
            (
                *(tool.runtime_name for tool in child_bound_tools),
                *sorted(_SAFE_FILESYSTEM_TOOL_NAMES),
                *(("concat_files",) if filesystem is not None else ()),
            ),
            child_capability_block,
        )
        base_system_prompt = _render_prompt_template(
            policy.system_prompt_template,
            binding=binding,
            agent_id=self.definition.agent_id,
        )

        def compose_prompt(
            tools: Sequence[BoundTool],
            block: CapabilityAgentBlock | None,
            names: Collection[str],
        ) -> str:
            return _compose_system_prompt(
                base_system_prompt,
                binding=binding,
                tool_suffix="\n\n".join(
                    part
                    for part in (
                        _build_runtime_tool_prompt_suffix(
                            tools,
                            mcp_prompt_groups=block.mcp_prompt_groups if block else (),
                            capability_tools=block.tools if block else (),
                        ),
                        _filesystem_prompt_suffix(available_tool_names=names),
                    )
                    if part
                ),
                tabular_tools_available=_tabular_tools_bound(tools),
            )

        system_prompt = compose_prompt(
            bound_tools, capability_block, available_tool_names
        )
        child_system_prompt = compose_prompt(
            child_bound_tools, child_capability_block, child_available_tool_names
        )
        # Bind the child's effective policy to both its custom tools and
        # Deep's built-in filesystem tools.
        child_permissions = list(
            self._subagent_permissions
            if self._subagent_permissions is not None
            else permissions
        )
        if self.services.skills is not None:
            child_permissions = skills_permissions(
                child_permissions, self.services.skills
            )
        child_filesystem = DeepConversationFilesystemPort(backend, child_permissions)
        tools = [bound_tool.tool for bound_tool in bound_tools]
        proposing_tools = proposing_tool_names(tools)
        compiled_agent = _create_compiled_deep_agent(
            model=self._model,
            tools=tools,
            subagent_tools=[tool.tool for tool in child_bound_tools],
            system_prompt=system_prompt,
            subagent_system_prompt=child_system_prompt,
            checkpointer=cast(Checkpointer, self.services.checkpointer),
            middleware=_build_deepagent_runtime_middleware(
                tracer=self.services.tracer,
                kpi=self.services.kpi_writer,
                binding=binding,
                approval_policy=policy.tool_approval,
                proposing_tools=proposing_tools,
                available_tool_names=available_tool_names,
                capability_block=capability_block,
                filesystem=filesystem,
                catalogue=catalogue,
                skills=self.services.skills,
            ),
            subagent_middleware=_build_deepagent_runtime_middleware(
                tracer=self.services.tracer,
                kpi=self.services.kpi_writer,
                binding=binding,
                approval_policy=policy.tool_approval,
                proposing_tools=proposing_tools,
                available_tool_names=child_available_tool_names,
                capability_block=child_capability_block,
                filesystem=child_filesystem,
                catalogue=catalogue,
                skills=self.services.skills,
                child=True,
            ),
            backend=backend,
            permissions=permissions,
            subagent_permissions=child_permissions,
            skills=["/skills/"] if self.services.skills is not None else None,
        )
        return _TransportBackedReActExecutor(
            compiled_agent=compiled_agent,
            binding=binding,
            services=services,
            runtime_class_name=type(self).__name__,
            available_tool_names=available_tool_names,
            tool_display_names={
                tool.runtime_name: tool.display_name
                for tool in runtime_tools
                if tool.display_name
            },
            model_name=extract_model_name_from_object(self._model),
            preload_selected_skill=False,
            collect_subgraph_artifacts=True,
        )


class _AdmittedContentMiddleware(UnsupportedContentMiddleware):
    @property
    def name(self) -> str:
        # Deep's supported named replacement keeps its final-input filter slot.
        return "UnsupportedContentMiddleware"

    def _is_supported(
        self, block: ContentBlock, *, model: BaseChatModel, in_tool_message: bool
    ) -> bool:
        images = turn_images()
        if images is not None and block["type"] == "image" and not in_tool_message:
            return images.supports(model)
        return super()._is_supported(
            block, model=model, in_tool_message=in_tool_message
        )


def _create_compiled_deep_agent(
    *,
    model: BaseChatModel,
    tools: Sequence[BaseTool],
    system_prompt: str,
    subagent_system_prompt: str | None = None,
    checkpointer: Checkpointer,
    subagent_tools: Sequence[BaseTool] | None = None,
    middleware: Sequence[AgentMiddleware],
    subagent_middleware: Sequence[AgentMiddleware],
    backend: BackendProtocol,
    permissions: list[FilesystemPermission],
    subagent_permissions: list[FilesystemPermission] | None = None,
    skills: list[str] | None = None,
) -> _CompiledReActAgent:
    try:
        from deepagents import create_deep_agent
    except Exception as exc:  # pragma: no cover - optional dependency
        raise RuntimeError(
            "DeepAgentRuntime requires the optional `deepagents` package."
        ) from exc

    from deepagents.middleware.subagents import (
        DEFAULT_SUBAGENT_PROMPT,
        GENERAL_PURPOSE_SUBAGENT,
        SubAgent,
    )

    parent_permissions = permissions
    policy = next(
        (m for m in middleware if isinstance(m, NativeSkillPolicyMiddleware)), None
    )
    if policy is not None:
        parent_permissions = skills_permissions(parent_permissions, policy.skills)
    child_permissions = (
        subagent_permissions if subagent_permissions is not None else parent_permissions
    )
    child_policy = next(
        (m for m in subagent_middleware if isinstance(m, NativeSkillPolicyMiddleware)),
        None,
    )
    if child_policy is not None:
        child_permissions = skills_permissions(child_permissions, child_policy.skills)
    # Local model-name profiles cannot override the admitted offer's vision facts.
    parent_middleware = [*middleware, _AdmittedContentMiddleware()]
    child_middleware = [*subagent_middleware, _AdmittedContentMiddleware()]
    if skills is not None:
        # DeepAgents replaces its native skills slot by name, preserving hooks
        # and ordering on both the parent and our explicit child graph.
        for frame in (parent_middleware, child_middleware):
            frame.append(
                cast(
                    AgentMiddleware,
                    SkillsMiddleware(
                        backend=backend,
                        sources=skills,
                        system_prompt=NATIVE_SKILLS_SYSTEM_PROMPT,
                    ),
                )
            )
    # Explicitly replace the library's general-purpose child, which otherwise
    # has neither Fred's composed prompt nor its middleware frame.
    subagent: SubAgent = {
        "name": GENERAL_PURPOSE_SUBAGENT["name"],
        "description": GENERAL_PURPOSE_SUBAGENT["description"],
        "system_prompt": "\n\n".join(
            (
                subagent_system_prompt or system_prompt,
                _SUBAGENT_FRAMING,
                DEFAULT_SUBAGENT_PROMPT,
            )
        ),
        "tools": list(subagent_tools if subagent_tools is not None else tools),
        "middleware": child_middleware,
        "permissions": child_permissions,
        "skills": skills or [],
    }
    return cast(
        _CompiledReActAgent,
        create_deep_agent(
            model=model,
            tools=list(tools),
            system_prompt=system_prompt,
            middleware=parent_middleware,
            subagents=[subagent],
            checkpointer=checkpointer,
            backend=backend,
            permissions=parent_permissions,
            skills=skills,
        ),
    )


def build_conversation_filesystem(
    conversation_filesystem: ConversationFilesystemService | None,
    *,
    skills: SkillsPort | None = None,
) -> tuple[CompositeBackend, list[FilesystemPermission]]:
    """Compose virtual routes, per-route quotas and agent rules together."""
    if conversation_filesystem is None:
        raise RuntimeError("DeepAgentRuntime requires a conversation filesystem.")
    quotas = conversation_filesystem.quotas
    backend = CompositeBackend(
        default=ConversationNamespaceBackend(
            conversation_filesystem,
            namespace_id="scratchpad",
            max_bytes=quotas.scratchpad_max_bytes,
            max_files=quotas.scratchpad_max_files,
        ),
        routes={
            "/.deep/": ConversationNamespaceBackend(
                conversation_filesystem,
                namespace_id=".deep",
                max_bytes=quotas.deep_max_bytes,
                max_files=quotas.deep_max_files,
            ),
            **(
                {"/skills/": _native_skills_backend(skills)}
                if skills is not None
                else {}
            ),
        },
        artifacts_root="/.deep",
    )
    permissions = _conversation_permissions()
    if skills is not None:
        permissions = skills_permissions(permissions, skills)
    return backend, permissions


def _native_skills_backend(skills: SkillsPort) -> BackendProtocol:
    if not isinstance(skills, PlatformSkills):
        raise ValueError("Deep skills require an admitted platform snapshot")
    return skills.filesystem_backend


def mount_skills(
    backend: BackendProtocol,
    permissions: list[FilesystemPermission],
    skills: SkillsPort | None,
) -> tuple[BackendProtocol, list[FilesystemPermission]]:
    """Mount the admitted snapshot without changing capability routes."""
    if skills is None:
        return backend, permissions
    routes = dict(backend.routes) if isinstance(backend, CompositeBackend) else {}
    mounted = routes.get("/skills/")
    if mounted is _native_skills_backend(skills):
        return backend, skills_permissions(permissions, skills)
    if any(
        route.rstrip("/") == "/skills"
        or route.startswith("/skills/")
        or "/skills/".startswith(route.rstrip("/") + "/")
        for route in routes
    ):
        raise ValueError("Deep filesystem route collides with /skills/")
    routes["/skills/"] = _native_skills_backend(skills)
    return CompositeBackend(
        default=backend.default if isinstance(backend, CompositeBackend) else backend,
        routes=routes,
        artifacts_root=backend.artifacts_root
        if isinstance(backend, CompositeBackend)
        else "/",
    ), skills_permissions(permissions, skills)


def skills_permissions(
    permissions: list[FilesystemPermission],
    skills: SkillsPort | None = None,
) -> list[FilesystemPermission]:
    roots = (
        [str(PurePosixPath(m["path"]).parent) for m in skills.native_metadata]
        if isinstance(skills, PlatformSkills)
        else [f"/skills/{s.name}" for s in skills.catalog.skills]
        if skills is not None
        else []
    )
    return [
        FilesystemPermission(
            operations=["write"], paths=["/skills", "/skills/**"], mode="deny"
        ),
        *(
            [
                FilesystemPermission(
                    operations=["read"],
                    paths=["/skills", "/skills/"]
                    + [path for root in roots for path in (root, root + "/**")],
                    mode="allow",
                ),
                FilesystemPermission(
                    operations=["read"], paths=["/skills/**"], mode="deny"
                ),
            ]
            if skills is not None
            else []
        ),
        *permissions,
    ]


def _conversation_permissions() -> list[FilesystemPermission]:
    return [
        FilesystemPermission(
            operations=["write"], paths=["/.deep", "/.deep/**"], mode="deny"
        )
    ]


def _reject_capability_filesystem_middleware(
    capability_block: CapabilityAgentBlock | None,
) -> None:
    if capability_block is None:
        return
    if any(
        isinstance(middleware, FilesystemMiddleware)
        for middleware in capability_block.middleware
    ):
        raise RuntimeError(
            "Deep capability middleware must not provide FilesystemMiddleware; "
            "use the runtime conversation filesystem backend through the standard "
            "root workspace instead."
        )


def _unavailable_filesystem_tool_names(
    available_tool_names: Collection[str],
) -> tuple[str, ...]:
    """Return Deep filesystem names that the runtime did not bind."""
    return tuple(
        name for name in _FILESYSTEM_TOOL_NAMES if name not in available_tool_names
    )


def _filesystem_prompt_suffix(*, available_tool_names: Collection[str]) -> str:
    """Describe Deep's mounted filesystem scope and unavailable operations."""
    unavailable_tool_names = _unavailable_filesystem_tool_names(available_tool_names)
    parts = [_CONVERSATION_FILESYSTEM_PROMPT]
    if TOOL_NAMES[2] in available_tool_names:
        parts.append(
            "Deliver saved Markdown/CSV workspace files with publish_conversation_file. "
            "On a later turn, list_conversation_files and read_conversation_file recover "
            "the deliverable into the workspace: pass the listed document_id to "
            "read_conversation_file, never content_id (which identifies a revision). "
            "Retain that read's content_id for "
            "replacement; never refresh it at publication time. Editor buffers are "
            "not synchronized with workspace files. Announce delivery only after the "
            "tool returns the CP receipt and download link."
        )
    if unavailable_tool_names:
        parts.append(
            "The following filesystem tools are disabled in this runtime: "
            f"{', '.join(unavailable_tool_names)}. Do not call them."
        )
    return "\n\n".join(parts)


def _build_deepagent_runtime_middleware(
    *,
    tracer: TracerPort | None,
    kpi: BaseKPIWriter | None,
    binding: BoundRuntimeContext,
    approval_policy: ToolApprovalPolicy,
    available_tool_names: Collection[str],
    proposing_tools: Collection[str] = (),
    capability_block: CapabilityAgentBlock | None = None,
    filesystem: ConversationFilesystemPort | None = None,
    catalogue: WorkspaceFsPort | None = None,
    child: bool = False,
    skills: SkillsPort | None = None,
) -> list[AgentMiddleware]:
    """Keep hygiene outermost and guard disabled tools before HITL runs.

    After-model hooks run in reverse order; see the execution contract §8.77.
    """
    capability_hitl: Mapping[str, CapabilityHitlBinding] | None = (
        capability_block.hitl if capability_block is not None else None
    )
    middleware: list[AgentMiddleware] = [
        *(
            (cast(AgentMiddleware, NativeSkillPolicyMiddleware(skills, binding, kpi)),)
            if isinstance(skills, PlatformSkills)
            else ()
        ),
        CheckpointHygieneMiddleware(
            max_history_messages=None,
            binding=binding,
            kpi=kpi,
        ),
        *(
            (
                TurnSteeringMiddleware(
                    binding.portable_context.session_id,
                    binding.portable_context.baggage.get("pending_message_id"),
                    binding.portable_context.baggage.get("exchange_id"),
                    binding.runtime_context.user_id,
                    binding.portable_context.baggage.get("agent_instance_id"),
                ),
            )
            if not child
            and binding.portable_context.baggage.get("steering_enabled") == "true"
            else ()
        ),
        # Deep Agents no longer installs planning for non-Codex models.
        cast(AgentMiddleware, TodoListMiddleware()),
        *(capability_block.middleware if capability_block is not None else ()),
        *((ConcatFilesMiddleware(filesystem),) if filesystem is not None else ()),
        *(
            (
                ConversationFilesMiddleware(
                    filesystem, catalogue, binding.runtime_context.session_id
                ),
            )
            if filesystem is not None
            and catalogue is not None
            and binding.runtime_context.session_id
            else ()
        ),
        RateLimitRetryMiddleware(kpi=kpi, binding=binding),
        ToolCallTextRecoveryMiddleware(kpi=kpi),
        *(
            (
                VisionMiddleware(
                    automatic=not child,
                    register_tool="read_image" not in available_tool_names,
                ),
            )
            if (images := turn_images()) is not None and images.references
            else ()
        ),
        CurrentDateMiddleware(),
        UserIdentityMiddleware(binding),
        TracingKpiMiddleware(
            tracer=tracer,
            kpi=kpi,
            binding=binding,
            role="child" if child else "root",
        ),
        ToolObservabilityMiddleware(
            kpi=kpi, binding=binding, tracer=tracer, skills=skills
        ),
        # Neither a native child nor a delegated callee can reach a human (#3799).
        (DeepChildHitlMiddleware if child or in_nested_run() else FredHitlMiddleware)(
            binding=binding,
            approval_policy=approval_policy,
            available_tool_names=available_tool_names,
            capability_hitl=capability_hitl,
            proposing_tools=proposing_tools,
        ),
    ]
    for tool_name in _unavailable_filesystem_tool_names(available_tool_names):
        middleware.append(
            cast(
                AgentMiddleware,
                ToolCallLimitMiddleware(
                    tool_name=tool_name,
                    run_limit=0,
                    exit_behavior="continue",
                ),
            )
        )
    return middleware
