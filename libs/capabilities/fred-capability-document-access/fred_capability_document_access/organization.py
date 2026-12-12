# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Tools for an agent that files documents in its conversation's space.

The tools and their schemas come from the native Control Plane MCP, bound to the
conversation and to the person the agent acts for. Reading a folder needs no
approval. Creating a folder or saving a document is the person's decision: the call
pauses on an approval card in the chat, which does it with the person's own rights
before the run resumes; the tool then only reads what became of it.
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

LIST_TOOL = "list_folder"
CREATE_TOOL = "create_folder"
SAVE_TOOL = "save_to_folder"

_CONTRACT = """
DOCUMENT FOLDERS
You can file documents in the folders of this conversation's space, and only there.
list_folder shows a folder's subfolders and documents with their ids, whether the
person can add to it, and this conversation's attachments and produced files; call
it to find a folder before creating or saving, since folders change outside the
conversation. create_folder and save_to_folder ask the person to confirm in the
conversation; they act only once confirmed. save_to_folder saves a copy: an
attachment, a produced file, a document of this space, a document you wrote here,
this conversation's Word document or a workspace file; the source stays where it
is. Drafts you write stay in this conversation until saved. Give the saved document
a clear name with its extension. Say a document is saved or a folder exists only
when the tool confirms it, with the name and folder it returns. When the person can
only read this space, tell them what you would file instead.
"""


class _ToolContract(AgentMiddleware):
    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        return await handler(
            add_prompt_fragment(
                request, block="tools", title="Document folders", text=_CONTRACT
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
        for part in parts:
            text = part if isinstance(part, str) else None
            if isinstance(part, dict):
                text = part.get("text")
            if not isinstance(text, str):
                continue
            try:
                value = json.loads(text)
            except (TypeError, ValueError):
                continue
            if isinstance(value, dict):
                results.append(value)
    return results


def _needs_confirmation(request: HitlGateRequest) -> bool:
    """Ask the person, unless the last listing says they can only read here: the
    tool then refuses by itself without acting. Without a listing, ask."""

    listings = _tool_results(request.messages, LIST_TOOL)
    return not listings or listings[-1].get("can_write") is not False


def _named(messages: Sequence[Any], wanted: object) -> str | None:
    """The name an earlier listing gave the entry with id `wanted`."""

    if not isinstance(wanted, str):
        return None
    for listing in reversed(_tool_results(messages, LIST_TOOL)):
        for key in ("folders", "documents", "conversation_files"):
            for entry in listing.get(key) or ():
                if isinstance(entry, dict) and entry.get("id") == wanted:
                    name = entry.get("name")
                    return name if isinstance(name, str) else None
        folder = listing.get("folder")
        if isinstance(folder, dict) and folder.get("id") == wanted:
            path = folder.get("path")
            return path if isinstance(path, str) else None
    return None


def _approval_metadata(request: HitlGateRequest) -> dict[str, str]:
    """Names for the card, when an earlier listing gave them; the card reads the
    destination itself and only falls back on these."""

    args = request.tool_call.get("args")
    args = args if isinstance(args, dict) else {}
    found = {
        "folder_name": _named(
            request.messages, args.get("folder_id") or args.get("parent_id")
        ),
        "source_name": _named(request.messages, args.get("document_id")),
    }
    return {key: value for key, value in found.items() if value}


class DocumentOrganizationCapability(
    AgentCapability[EmptyModel, EmptyModel, EmptyModel]
):
    ConfigModel = EmptyModel
    manifest = CapabilityManifest(
        id="document_organization",
        version="0.1.0",
        name="capability.document_organization.name",
        description="capability.document_organization.description",
        icon="drive_file_move",
        kind="tool",
        execution_models=("react",),
        available_to_subagents=False,
    )

    def hitl_specs(self) -> Sequence[HitlSpec]:
        """Every write is the person's decision: their card acts with their own
        rights before the run resumes; the tool then only reads the outcome."""

        return [
            HitlSpec(
                tool=tool,
                require=True,
                when=_needs_confirmation,
                metadata=_approval_metadata,
            )
            for tool in (CREATE_TOOL, SAVE_TOOL)
        ]

    def middleware(
        self, ctx: CapabilityContext[EmptyModel, EmptyModel]
    ) -> Sequence[AgentMiddleware]:
        return [_ToolContract()]
