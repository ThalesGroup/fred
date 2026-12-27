# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Local implementation of the SDK author-composition port."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable, Mapping
from typing import Any, cast

from fred_core.documents.selection import DocumentScope
from fred_sdk.contracts.context import (
    AgentInvocationRequest,
    AgentInvocationResult,
    ToolFailure,
    ToolFailureCode,
)
from fred_sdk.contracts.execution import ExecutionGrantAction
from fred_sdk.contracts.models import GraphAgentDefinition, ReActAgentDefinition
from fred_sdk.contracts.runtime import AgentInvokerPort

from fred_runtime.app.execution_request import _AgentExecuteRequest
from fred_runtime.capabilities import CapabilityRegistry
from fred_runtime.common.outbound_credentials import OutboundCredentialProvider
from fred_runtime.model_routing.turn import current_turn
from fred_runtime.runtime_support.authority import (
    AuthorityLostError,
    DelegationUnavailableError,
    RunStopError,
)
from fred_runtime.runtime_support.checkpoints import active_checkpoint_write
from fred_runtime.runtime_support.run_scope import register_run_child

# The reason a child's terminal event carries when the platform stopped it. The
# parent must end on that same reason, so each one maps back to the error the
# engines already turn into a terminal event.
# A child turn that failed reports a message, never a downstream status.
_CHILD_FAILURE = ToolFailure(code=ToolFailureCode.unexpected)

_CHILD_STOP_ERRORS: dict[str, type[RunStopError]] = {
    error.reason: error
    for error in (
        AuthorityLostError,
        DelegationUnavailableError,
        RunStopError,
    )
}


class LocalRegistryAgentInvoker(AgentInvokerPort):
    """SDK composition under the current authority, by code definition reference.

    Weaver permits only the already admitted definition and instance. This is
    not managed delegation by UUID: it opens no separately admitted child
    conversation and can seed explicit prior turns. Cross-instance calls use
    AgentDelegationPort instead. The authority guard is intentionally retained.
    """

    def __init__(
        self,
        registry: Mapping[str, ReActAgentDefinition | GraphAgentDefinition],
        access_token: str | None,
        capability_registry: CapabilityRegistry | None = None,
        *,
        execute: Callable[..., AsyncIterator[dict[str, Any]]],
        platform_prompt: str | None = None,
        document_scope: DocumentScope = DocumentScope(),
        credentials: OutboundCredentialProvider | None = None,
    ) -> None:
        self._execute = execute
        self._document_scope = document_scope
        self._registry = registry
        self._access_token = access_token
        self._capability_registry = capability_registry
        # The parent's provider object, not a credential read off it: a child
        # asks it per call, so it observes whatever the run's own provider does.
        self._credentials = credentials
        # Descendants share RunScope's fixed authority; this prompt is unrelated.
        self._platform_prompt = platform_prompt

    async def invoke(self, request: AgentInvocationRequest) -> AgentInvocationResult:
        authority = current_turn()
        authority.check(agent_id=request.agent_id)
        authority.check_context(request.context, request.agent_id)
        definition = self._registry.get(request.agent_id)
        if definition is None:
            return AgentInvocationResult(
                agent_id=request.agent_id,
                content=f"Agent '{request.agent_id}' is not registered in this pod.",
                failure=ToolFailure(code=ToolFailureCode.resource_unavailable),
            )

        context_dict = request.context.model_dump(mode="json")
        space = authority.binding.space
        context_dict["space_id"] = str(space.id)
        context_dict["team_id"] = str(space.team_id) if space.team_id else None
        context_dict["agent_instance_id"] = str(authority.binding.agent.instance_id)
        context_dict.setdefault("execution_action", ExecutionGrantAction.EXECUTE.value)
        # RFC AGENT-INVOKE: apply the caller's per-call scope onto the callee's
        # retrieval context. These keys are read back when the callee's
        # RuntimeContext is built, so they narrow its document/library/search world.
        # Scope narrows only; the callee still runs under the delegated identity.
        if request.scope is not None:
            if request.scope.document_uids is not None:
                context_dict["selected_document_uids"] = list(
                    request.scope.document_uids
                )
            if request.scope.library_ids is not None:
                context_dict["selected_document_libraries_ids"] = list(
                    request.scope.library_ids
                )
            if request.scope.search_policy is not None:
                context_dict["search_policy"] = request.scope.search_policy
        execute_request = _AgentExecuteRequest.model_construct(
            agent_id=request.agent_id,
            agent_instance_id=str(authority.binding.agent.instance_id),
            message=request.message,
            context=context_dict,
            resume_payload=None,
            invocation_turns=request.prior_turns,
            # A child has no user to offer "continue" to.
            interrupted_action="restart",
        )

        execute_request._document_scope = self._document_scope

        # Each child names itself on the run it shares with its parent, so a
        # receiver attributes its calls to this agent and not to the caller.
        child_credentials = (
            self._credentials.for_agent(request.agent_id)
            if self._credentials is not None
            else None
        )
        return await self._start_child(
            definition, execute_request, request, child_credentials
        )

    async def _start_child(
        self,
        definition: ReActAgentDefinition | GraphAgentDefinition,
        execute_request: _AgentExecuteRequest,
        request: AgentInvocationRequest,
        credentials: OutboundCredentialProvider | None,
    ) -> AgentInvocationResult:
        """Run one child as a task of the parent's run rather than inline: a run
        the platform ends must be able to cancel work already in flight, and
        `cancel_children()` can only reach a task."""

        # A local child must never replace its parent's reply checkpoint.
        checkpoint_token = active_checkpoint_write.set(None)
        try:
            child = asyncio.create_task(
                self._consume_child(definition, execute_request, request, credentials)
            )
        finally:
            active_checkpoint_write.reset(checkpoint_token)
        register_run_child(cast(asyncio.Task[object], child))
        try:
            return await child
        except asyncio.CancelledError:
            if not child.done() and not child.cancelling():
                child.cancel()
            raise

    async def _consume_child(
        self,
        definition: ReActAgentDefinition | GraphAgentDefinition,
        execute_request: _AgentExecuteRequest,
        request: AgentInvocationRequest,
        credentials: OutboundCredentialProvider | None,
    ) -> AgentInvocationResult:
        """Run one child turn and reduce its events to the caller's result."""

        final_result: AgentInvocationResult | None = None
        content_parts: list[str] = []
        async for payload in self._execute(
            definition,
            execute_request,
            access_token=self._access_token,
            registry=self._registry,
            capability_registry=self._capability_registry,
            credential_provider=credentials,
            platform_prompt=self._platform_prompt,
        ):
            kind = payload.get("kind")
            if kind == "final":
                final_result = AgentInvocationResult(
                    agent_id=request.agent_id,
                    content=str(payload.get("content") or ""),
                    structured=payload.get("structured"),
                )
                continue
            if kind == "execution_error":
                stop_error = _CHILD_STOP_ERRORS.get(str(payload.get("reason") or ""))
                if stop_error is not None:
                    # The platform stopped the child, so the parent ends on the
                    # same reason instead of handing the child's message to its
                    # model as if it were an answer.
                    raise stop_error()
                final_result = AgentInvocationResult(
                    agent_id=request.agent_id,
                    content=str(payload.get("message") or ""),
                    failure=_CHILD_FAILURE,
                )
                continue

            if kind == "assistant_delta":
                content_parts.append(payload.get("delta", ""))
            elif kind == "node_error":
                return AgentInvocationResult(
                    agent_id=request.agent_id,
                    content=payload.get("error_message", "Unknown error"),
                    failure=_CHILD_FAILURE,
                )
        if final_result is not None:
            return final_result

        return AgentInvocationResult(
            agent_id=request.agent_id,
            content="".join(content_parts),
            failure=None if content_parts else _CHILD_FAILURE,
        )
