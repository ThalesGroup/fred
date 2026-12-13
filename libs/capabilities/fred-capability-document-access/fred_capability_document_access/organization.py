# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Tools for an agent that files documents in its conversation's space.

The tools and their schemas come from the native Control Plane MCP, bound to the
conversation and to the person the agent acts for. Reading a folder needs no
approval. Creating a folder or saving a document is a proposal Control Plane checks
and stores: the person accepts or refuses it on a card in the chat, and the tool
returns what they decided (arc42 §3.7).
"""

from collections.abc import Awaitable, Callable, Sequence

from fred_sdk.contracts.capability import (
    AgentCapability,
    CapabilityContext,
    CapabilityManifest,
    EmptyModel,
)
from fred_sdk.contracts.prompt_utils import add_prompt_fragment
from langchain.agents.middleware.types import (
    AgentMiddleware,
    ModelRequest,
    ModelResponse,
)

_CONTRACT = """
DOCUMENT FOLDERS
You can file documents in the folders of this conversation's space, and only there.
list_folder shows a folder's subfolders and documents with their ids, whether the
person can add to it, and this conversation's attachments and produced files; call
it to find a folder before creating or saving, since folders change outside the
conversation. create_folder, save_to_folder and add_version show the person a card
naming the folder or document; nothing changes unless they accept it, and the result
says what they decided, or why it failed. save_to_folder saves a copy: an
attachment, a produced file, a document of this space, a document you wrote here,
this conversation's Word document or a workspace file; the source stays where it
is. add_version updates a document of this space with such a file instead: it keeps
its name, folder and links, and its previous version stays retrievable. Drafts you
write stay in this conversation until saved. Give the saved document a clear name
with its extension. Say a document is saved or a folder exists only
when the tool confirms it, with the name and folder it returns. When the person can
only read this space, tell them what you would file instead.
"""


class _DocumentFoldersContract(AgentMiddleware):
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

    def middleware(
        self, ctx: CapabilityContext[EmptyModel, EmptyModel]
    ) -> Sequence[AgentMiddleware]:
        return [_DocumentFoldersContract()]
