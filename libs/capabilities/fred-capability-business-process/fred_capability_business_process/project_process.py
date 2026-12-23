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
Phases and activities are numbered in process order: "1.2" is the second activity
of phase 1, "1.2.1" the first activity inside activity 1.2. Activities nest two
levels at most under a phase. Designate a phase or an activity by its number, with
the person and in tool calls. The process changes outside the conversation: call
read_process_state at the start of every turn that concerns the process, even when
an earlier result is in the history, and answer from that fresh read. It returns
the phases and their activities with their numbers and statuses, the checkpoints,
the roles that decide, what the person you act for can do now (your_actions), each
expected deliverable with its linked document or none, the expected inputs, the
deliverables folders and the files of this conversation. It holds no guidance.
read_process_element returns one element in full: a phase or an activity by number
or key, a checkpoint or a role by key, with its guidance (the know-how: what is
expected, pitfalls, quality criteria, who does what), the guidance of the process
and of what holds it, its owner, contributor or deciding roles, and its inputs,
deliverables and activities; for a phase or an activity, the checkpoints it comes
after (checkpoints_before) with their decision and conditions. Call it before working on an activity, and whenever
the person mentions a phase, an activity, a checkpoint or a role; work from its
guidance and say which role owns the work when it matters.
The work a person acts on is an activity without activities, or a phase without
activities, which is worked on as one activity is. An activity holding others has
no actions of its own: its status comes from them, and so does a phase's. An
activity may list in after the numbers of the activities beside it it is meant to
come after: an order to follow, never a lock. When asked what to do next, prefer
the work whose after is done, and say when one is started out of order.
The process guides the work and shares its progress. An activity is in progress
once someone works on it or a deliverable is filed, and done or skipped when a
person says so, even with deliverables missing.
A checkpoint is a named decision point between phases, listed on its own, or
between the activities of a phase or an activity, listed in that phase or activity
(checkpoints, with inside giving its number). It shows the work it waits for
(needs: phases, or the activities beside it), its deciders, criteria, the deliverables it presents
and those still missing, its own deliverables (such as its minutes) with their
deliverables_folder, its status and your_actions, and once taken its decision
(Go, Go with conditions or No-Go) with its day, who recorded it, its conditions
and comment. Its committee decides whenever it meets. Until it is decided Go or Go
with conditions, the work after it is locked with everything below it: its
locked_by names it, and nobody can start, finish, skip or reopen it nor link its
deliverables. A No-Go stops the process and keeps it locked. An activity's needs
names the checkpoints beside it it waits for. When asked to work on locked work,
say which decision it waits for; you may still read and
prepare drafts, but do not propose a link there. Report a Go with conditions with
its conditions.
Each activity lists its inputs, the documents it works from: by default every
deliverable of finished work elsewhere in its phase or in the phases before it,
of a decided checkpoint before it, between phases or between activities, and every
linked expected document; when
inputs_declared is true, only the inputs the process names. An input with a
document is a project document the people linked to it: when asked what an
activity works from or about its inputs, name that document and read it by its
id before answering. An input whose available is false is not available yet:
list it with the others, say it is not available yet and, when produced_by is
given, which activity or checkpoint will produce it; without produced_by, it is a document the
project brings, which the people link to the process once they have it. A missing
input never prevents working on an activity: work can start from the available
inputs, with what is assumed in place of the missing one said plainly.
To file a document as a deliverable, save a copy with save_to_folder, when you
have it, into the deliverables_folder.id of its activity or checkpoint, then
propose_deliverable_link with the document id it returns, naming the activity by
its number or the checkpoint by its key. propose_deliverable_link links a
project document to an expected deliverable once the person accepts it on a
card; its result says what they decided. A file of this conversation is not a
project document: save it first, then propose the copy. Without save_to_folder,
you cannot save it: ask the person to save the file into that folder with Save to
resources in the conversation files panel, then to link it from the activity in
the project's process.
Finishing, skipping or reopening an activity, deciding a checkpoint and reopening
a decision are the people's actions, never yours. your_actions lists those the
person you act for can take now on an activity or a checkpoint, and the roles
marked yours are the ones they hold. When the next step is in their your_actions,
tell them it is theirs to do; for a decision they cannot take, name the role it
waits for.
Never claim a document is filed or linked unless the tool confirmed it. When the
person can only read the project, say what you would file or link instead.
"""


class _ProjectProcessContract(AgentMiddleware):
    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        if not any(
            (tool.get("name") if isinstance(tool, dict) else tool.name)
            == "read_process_state"
            for tool in request.tools
        ):
            return await handler(request)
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
