# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Tools for an agent working in a project that follows a business process.

The tools and their schemas come from the native Control Plane MCP, bound to the
conversation's project and to the person it acts for. Linking a document to a
deliverable stays the person's decision: `propose_deliverable_link` pauses for
their confirmation in the chat, and their card links it with their own rights.
"""

import json
from collections.abc import Awaitable, Callable, Iterable, Sequence
from typing import Any

from fred_sdk.contracts.capability import (
    AgentCapability,
    CapabilityContext,
    CapabilityManifest,
    EmptyModel,
    HitlGateRequest,
    HitlSpec,
)
from fred_sdk.contracts.prompt_utils import add_prompt_fragment
from langchain.agents.middleware.types import (
    AgentMiddleware,
    ModelRequest,
    ModelResponse,
)

READ_TOOL = "read_process_state"
FILE_TOOL = "file_deliverable"
LINK_TOOL = "propose_deliverable_link"

_CONTRACT = """
PROJECT PROCESS TOOLS
Activities are numbered phase.activity in process order: "1.2" is the second
activity of phase 1. Designate an activity by its number, with the person and in
tool calls. The process changes outside the conversation: call read_process_state
at the start of every turn that concerns the process, even when an earlier result
is in the history, and answer from that fresh read. It returns the phases and
activities with their numbers, statuses, gates, the roles that validate, each
expected deliverable with its linked document or none, the expected inputs, each
activity's Livrables folder and the files of this conversation.
Each activity lists its inputs, the documents it works from. An input with a
document is a project document the people linked to it: when asked what an
activity works from or about its inputs, name that document and read it by its
id before answering. An input whose available is false is not available yet:
list it with the others, say it is not available yet and, when produced_by is
given, which activity will produce it.
file_deliverable puts a copy of a document into an activity's Livrables folder;
it does not link it. propose_deliverable_link asks the person to link a project
document to an expected deliverable; they confirm or refuse in the conversation.
A file of this conversation is not a project document: file it first, then
propose the copy that file_deliverable returns.
Once a phase is decided, the links of its deliverables stay as they are until
someone reopens it, and a finished process takes no link: read_process_state
gives such a deliverable a link_refused reason, and propose_deliverable_link
answers refused with it; tell the person instead of proposing.
Never claim a document is filed or linked unless the tool confirmed it. When the
person can only read the project, say what you would file or link instead.
"""


class _ToolContract(AgentMiddleware):
    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        return await handler(
            add_prompt_fragment(
                request, block="tools", title="Project process", text=_CONTRACT
            )
        )


def _tool_results(messages: Iterable[Any], name: str) -> list[dict[str, Any]]:
    """Structured results of earlier `name` calls, oldest first."""

    results: list[dict[str, Any]] = []
    for message in messages:
        if (
            getattr(message, "type", None) != "tool"
            or getattr(message, "name", None) != name
        ):
            continue
        content = getattr(message, "content", None)
        parts = [content] if isinstance(content, str) else list(content or ())
        texts = [
            part if isinstance(part, str) else part.get("text")
            for part in parts
            if isinstance(part, (str, dict))
        ]
        for text in texts:
            if not isinstance(text, str):
                continue
            try:
                value = json.loads(text)
            except (TypeError, ValueError):
                continue
            if isinstance(value, dict):
                results.append(value)
    return results


def _latest_state(messages: Sequence[Any]) -> dict[str, Any] | None:
    results = _tool_results(messages, READ_TOOL)
    return results[-1] if results else None


def _activity(
    state: dict[str, Any], designation: object
) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """The designated activity with its phase."""

    if not isinstance(designation, str):
        return None
    wanted = designation.strip()
    for phase in state.get("phases") or ():
        for activity in phase.get("activities") or ():
            if wanted in (activity.get("number"), activity.get("key")):
                return phase, activity
    return None


def _needs_confirmation(request: HitlGateRequest) -> bool:
    """Ask the person, unless the last read shows the tool will refuse by itself
    without acting: a read-only person, a deliverable whose link the process
    refuses now (`link_refused`: its phase or a later gate requiring it is
    decided, or the process is finished), an unknown activity or deliverable, or
    a file of this conversation rather than a project document. The refusal is
    the server's own rule, read as is. Without a read, ask."""

    state = _latest_state(request.messages)
    if state is None:
        return True
    if state.get("can_write") is False:
        return False
    args = request.tool_call.get("args")
    args = args if isinstance(args, dict) else {}
    conversation_files = {f.get("id") for f in state.get("conversation_files") or ()}
    if args.get("document_id") in conversation_files:
        return False
    found = _activity(state, args.get("activity"))
    if found is None:
        return False
    _, activity = found
    deliverable = args.get("deliverable")
    if not isinstance(deliverable, str):
        return False
    for item in activity.get("deliverables") or ():
        if item.get("key") == deliverable.strip():
            return not item.get("link_refused")
    return False


def _document_name(messages: Sequence[Any], document_id: str) -> str | None:
    """The document's name as an earlier tool result gave it."""

    def walk(value: object) -> str | None:
        if isinstance(value, dict):
            if value.get("id") == document_id and isinstance(value.get("name"), str):
                return value["name"]
            for item in value.values():
                found = walk(item)
                if found:
                    return found
        elif isinstance(value, list):
            for item in value:
                found = walk(item)
                if found:
                    return found
        return None

    for name in (FILE_TOOL, READ_TOOL):
        for result in reversed(_tool_results(messages, name)):
            found = walk(result)
            if found:
                return found
    return None


def _approval_metadata(request: HitlGateRequest) -> dict[str, str]:
    """The proposed document's name for the card, when an earlier result named it."""

    args = request.tool_call.get("args")
    document_id = args.get("document_id") if isinstance(args, dict) else None
    if not isinstance(document_id, str):
        return {}
    name = _document_name(request.messages, document_id)
    return {"document_name": name} if name else {}


class ProjectProcessCapability(AgentCapability[EmptyModel, EmptyModel, EmptyModel]):
    ConfigModel = EmptyModel
    manifest = CapabilityManifest(
        id="project_process",
        version="0.1.0",
        name="capability.project_process.name",
        description="capability.project_process.description",
        icon="account_tree",
        kind="tool",
        execution_models=("react",),
        available_to_subagents=False,
    )

    def hitl_specs(self) -> Sequence[HitlSpec]:
        """Linking is the person's decision: the card links with their own rights
        before the run resumes; the tool then only reads the outcome."""

        return [
            HitlSpec(
                tool=LINK_TOOL,
                require=True,
                when=_needs_confirmation,
                metadata=_approval_metadata,
            )
        ]

    def middleware(
        self, ctx: CapabilityContext[EmptyModel, EmptyModel]
    ) -> Sequence[AgentMiddleware]:
        return [_ToolContract()]
