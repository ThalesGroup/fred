# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Tools for an agent working in a project that follows a business process.

The tools and their schemas come from the native Control Plane MCP, bound to the
conversation's project and to the person it acts for. Linking a document to a
deliverable stays the person's decision: `propose_deliverable_link` proposes it,
the person accepts or refuses it on a card, and Control Plane links it with their
own rights.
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
PROJECT PROCESS TOOLS
Activities are numbered phase.activity in process order: "1.2" is the second
activity of phase 1. Designate an activity by its number, with the person and in
tool calls. The process changes outside the conversation: call read_process_state
at the start of every turn that concerns the process, even when an earlier result
is in the history, and answer from that fresh read. It returns the phases and
activities with their numbers and statuses, the checkpoints, the roles that validate,
what the person you act for can do now (your_actions), each expected deliverable
with its linked document or none, the expected inputs, each activity's
deliverables folder and the files of this conversation.
A checkpoint is a named decision point between phases, listed on its own: the
phases it waits for (needs), its deciders, criteria and required deliverables,
its status and your_actions, and once taken its decision (Go, Go with conditions
or No-Go) with its day, conditions, participants, comment and minutes. The phases
whose needs name it start after a Go or a Go with conditions; a No-Go stops the
process. Report a Go with conditions with its conditions.
Each activity lists its inputs, the documents it works from: by default every
validated deliverable upstream and every linked expected document; when
inputs_declared is true, only the inputs the process names. An input with a
document is a project document the people linked to it: when asked what an
activity works from or about its inputs, name that document and read it by its
id before answering. An input whose available is false is not available yet:
list it with the others, say it is not available yet and, when produced_by is
given, which activity will produce it; without produced_by, it is a document the
project brings, which the people link to the process once they have it. A missing
input never prevents starting an activity: work can start from the available
inputs, with what is assumed in place of the missing one said plainly.
To file a document as a deliverable, save a copy with save_to_folder into the
activity's deliverables_folder.id, then propose_deliverable_link with the
document id it returns. propose_deliverable_link links a project document to an
expected deliverable once the person accepts it on a card; its result says what
they decided. A file of this conversation is not a project document: save it
first, then propose the copy.
Once a phase is decided, or a checkpoint that requires them, the links of its
deliverables stay as they are until someone reopens it, and a finished process takes no link: read_process_state
gives such a deliverable a link_refused reason, and propose_deliverable_link
refuses it with that reason; tell the person instead of proposing.
Starting, finishing, validating, deciding a checkpoint, reopening and completing are
the people's actions, never yours. your_actions lists those the person you act
for can take now on an activity, a phase, a checkpoint or the process, and the roles marked
yours are the ones they hold. When the next step is in their your_actions, tell
them it is theirs to do; otherwise name the role it waits for.
Never claim a document is filed or linked unless the tool confirmed it. When the
person can only read the project, say what you would file or link instead.
"""


class _ProjectProcessContract(AgentMiddleware):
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

    def middleware(
        self, ctx: CapabilityContext[EmptyModel, EmptyModel]
    ) -> Sequence[AgentMiddleware]:
        return [_ProjectProcessContract()]
