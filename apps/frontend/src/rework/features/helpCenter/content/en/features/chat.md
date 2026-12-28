---
title: Conversations
order: 20
description: Resume an exchange, attach a file, insert a prompt, collect a document.
icon: forum
---

# Conversations

Each exchange with an agent is a **conversation**. It keeps the messages, the
attachments and the documents produced.

How to ask a question and read an answer is covered in
[Your first conversation](/help/en/getting-started/first-conversation); this page
covers the rest.

## Managing your conversations

The list on the left keeps your conversations. A **Group by agent** switch
changes the display (off by default). You can **resume** one, **start** a new
one, or **delete** one.

Select the magnifying glass in **Conversations** to search your messages and
final replies in the current personal or team space. Each result shows the
agent, conversation title, and message date. The matching words or phrase appear
in bold in the excerpt. Select a result to open the matching message with a brief
highlight. Choose **Show more results** to see up to five more conversations once
they are ready. The next group is prepared while you browse the results. If the
search reaches its time limit, choose **Try again** to continue. The dialog tells
you when all results are shown and gives the total number of matching messages
when available.

To rename a conversation, click its title and edit it in place. Press Enter or
leave the field to save, or press Escape to cancel.

A deleted conversation is **hidden immediately**, then permanently erased at the
end of the retention period the team sets. With no period set, erasure is
immediate.

## Attaching a file

You can attach a file to a message: the agent takes it into account **for the
duration of that conversation**, and cannot reach it from another one. For a
lasting, shared document, use the team's
[Documents](/help/en/features/resources) page.

Attaching a file assumes the agent has the **Attachments** pack; without it the
paperclip does not appear.

Images appear above your message: select the thumbnail or stack to open all of
them. Use the arrow buttons or Left/Right keys to navigate, and Escape to close.
The Files panel opens the image above its extracted description. Filenames stay
in the conversation when a file is removed; an unavailable preview does not
mean the file was deleted.

With a vision-capable model, newly submitted images can be inspected visually.
Up to five images are selected for a turn; older files remain available for
explicit selection or inspection by the agent. This is not an upload limit.

## Choosing the answer sources

**Documents only** asks the agent to answer from documents, without filling gaps
from general knowledge. It includes conversation attachments and space documents
when both sources are enabled. If the agent allows only one source, only that
source is searched. When the documents do not contain the answer, the agent is
instructed to say so.

**General knowledge + documents** combines the enabled document sources with
general knowledge. **General knowledge** skips document search.

## Choosing the model and reasoning

The button to the right of the input field shows the language model that
answers. A conversation starts on the model the agent recommends. Open the
button to pick another model among those enabled for the team: the choice
holds for this conversation only, and a new conversation starts again on the
recommended model.

When the model can reason, the same menu offers **Low** or **High
(Reasoning)**. It starts on the setting the team chose for that model.
Reasoning gives more considered answers, but slower and more expensive ones.

If the chosen model is no longer available, a message says so and the
conversation goes back to the recommended model.

## Inserting a prompt

Rather than retyping a recurring request, insert a saved prompt into the input
field, then edit it before sending. It is a shortcut for that message, not a
lasting setting of the conversation.

The panel offers prompts from the conversation's space and, when accessible,
your personal space in the same organization. It does not offer marketplace
publications. See [Prompts](/help/en/features/prompts).

To use its command name, type `/` in the input field,
even when it already contains text: see
[Commands](/help/en/features/commands).

## Mentioning an agent

When the agent can ask other agents (by default, every agent of the
conversation's space; in a project, the project's agents and the team agents
added to it), type `@` in the input field to list them, then pick one: its name
appears as a badge in your message. The mention tells the agent you want that
agent's help; the agent decides whether to ask it. Remove the badge to cancel
the mention. Hover the badge to see which space the agent comes from, useful
when two agents share a name. A message with a mention waits for the agent to
finish its answer: it cannot join an answer in progress. An agent set to
**On request** can only be asked when you mention it. See
[Capabilities](/help/en/features/capabilities#asking-other-agents).

## Understanding a tool step

Open a step in the execution trace to see what the tool inspected or produced:
for example a document, a search, a table or a generated file. Available details
depend on what the tool recorded. Pending, empty and failed results are identified;
an empty result does not mean the tool failed. These details also remain available
when you reopen a conversation. An unfamiliar tool may show only its name and
status. Opening a step does not run it again.

## Rereading an exchange with another agent

When the agent asked another one, the execution trace shows an **Asked** step
followed by its name. Click it: the exchange opens in a panel on the right,
with the request the other agent received and its answer. You can reread it,
not reply to it; close the panel to go back to the conversation.

The step also says how the call ended:

- no further word: the other agent answered;
- **Needs more information**: something is missing; the agent looks for it or
  asks you;
- **Could not answer**: the call failed, for example when the agent already
  asked other agents as many times as allowed for this answer;
- **Took too long to answer**: the other agent took too long;
- **Unavailable right now**: the other agent could not start.

In the last three cases, the agent carries on without that help and tells you.

## Reusing a sent message

In an empty field, the up arrow brings back your last message of the
conversation; press it again to go further back, and the down arrow to come
forward. Edit the text, then send it. A message run through a command comes
back as its `/command` line.

## Reading the business context

When the organization, the team or the project has a context, the **Business
context** button opens it beside the conversation: it is what the agents know
about the space. See
[Teams and permissions](/help/en/features/teams-and-permissions).

## Introducing yourself to the agents

In your profile, **My context** lets you tell every agent about yourself: your
role, your expertise, how you like answers (up to 1,500 characters). It is
managed only by you. Agents and their models receive it in every space,
including when an agent calls another for you. It guides the answers but never overrides the rules
of the space or the agent's instructions.

## Collecting a produced document

Some agents produce a file — a written document, a deck, a web page. It appears
in the conversation, where you download it. A document written during a
conversation comes as Word or Markdown.

When a generated file opens in the right-hand panel, select **Expand panel**
(the four-corner icon next to the close button) to fill the conversation area.
The left sidebar stays visible if it was open. Select **Restore split view**
to return to the panel's previous width. In narrow windows the panel already
fills the screen.

To keep a file with the space's documents, open the conversation's **Files**
panel, then, in the file's actions, **Save to resources**. Choose the folder: a
copy is filed there and analysed like a document you uploaded. This works for
an attachment, a produced file or a document still being written. Until you
save it, a draft stays in the conversation.

## Accepting what the agent proposes

An agent files nothing in the space without you. When it wants to create,
rename, move or delete a folder, save, rename, move or delete a document, add a new version
of a document or link a document to a deliverable of the process, a card appears
in the conversation. It names the space, the folder and the name the document or
folder will have, and the agent that asks. Its button (**Create**, **Save**,
**Rename**, **Move**, **Delete**, **Add version** or **Link**) does it with your rights at
that moment; **Refuse** changes nothing, and the agent is told.

In a project, ask the agent to [change the process](/help/en/features/capabilities#project-process)
or finish activities. The card shows the changes and their consequences.
**Apply to project** saves them together. A committee decision always has its
own card. To explore the controls, leave the card open and choose **Discover**
in your profile, then **Confirm a process change**.

On a deletion card, the **Delete** button is red: check the name before you
accept. A deleted document disappears from the space and from search, as if you
had deleted it yourself.

If the action fails for a moment, for example because the document is being
analysed, the card says why and stays open: **Try again** runs the same action
again. If it cannot succeed, for example because the folder is gone, you can no
longer edit the space, or the agent never wrote the document, the card says why
and closes: the agent is told and carries on. If the document or folder changed
since the agent proposed it, nothing is done: ask the agent again. A card left unanswered expires after seven days, without changing
anything. A card that can no longer act, because it is done, refused, expired or
failed for good, only offers **Close**.

If something goes wrong, see
[Common problems](/help/en/troubleshooting/common-problems).
