# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Tool contract of the process editor's assistant.

Its tools and their schemas come from the native Control Plane MCP; its
instructions are the organization's settings. Only the platform's process
assistant carries this capability: the Control Plane never offers it to an agent.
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
PROCESS DRAFT TOOLS
read_process returns the draft this conversation edits, its revision, its
diagnostics, the agents an activity can name and the format reference. Read it
before a change. People name a phase or an activity by the number they see
(phase 3, activity 3.1) or by name, a checkpoint by name: find it in the outline
read_process and edit_process return, and edit it by the path given there; never
count positions in the text. If nothing matches, ask. edit_process saves targeted
operations at that revision, all or nothing. When it answers 409, read again and
redo the change on the new text. For a checkpoint between X and Y, use
add_checkpoint after X before [Y]. Tell the person the references an edit fixed
(changes.references).
When it refuses an operation, correct the path or key with the suggestions given.
A saved draft can still hold errors: they are listed with their path; publishing
waits until a person fixes them or asks you to. Never claim a change the tool did
not confirm.
Prefer an existing team agent when one fits the role: give its agents entry a
team_agent set to the agent's logical name, never with a brief. Write a brief
only for an agent that no existing one can play.
"""


class _ProcessAuthoringContract(AgentMiddleware):
    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        return await handler(
            add_prompt_fragment(
                request, block="tools", title="Process draft", text=_CONTRACT
            )
        )


class ProcessAuthoringCapability(AgentCapability[EmptyModel, EmptyModel, EmptyModel]):
    ConfigModel = EmptyModel
    manifest = CapabilityManifest(
        id="process_authoring",
        version="0.1.0",
        name="capability.process_authoring.name",
        description="capability.process_authoring.description",
        icon="account_tree",
        kind="tool",
        execution_models=("react",),
        available_to_subagents=False,
    )

    def middleware(
        self, ctx: CapabilityContext[EmptyModel, EmptyModel]
    ) -> Sequence[AgentMiddleware]:
        return [_ProcessAuthoringContract()]
