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

In supported conversations, compaction can run automatically as the context
window of the selected model fills, including while the agent is working with
tools. You can still read the original messages in the conversation.
While the summary is in progress, a centered separator identifies the
compaction as automatic or manual.
The conversation shows **Context compacted automatically** before the reply
that used the summary, or **Context compacted manually** after the last
reply when you run the command. These notices stay visible after reloading.

- The **context window** ring in the composer estimates how much space the
  retained history takes up for the next reply. When available, hover over it
  or use Tab to see the tokens used, the model's input budget and the percentage
  remaining. The estimate updates after a reply, a model change or `/compact`.
  For workflow conversations with compaction enabled, the ring estimates shared
  conversation memory. Individual workflow steps can add their own model inputs.
- The **tokens processed** counter at the top adds the reported totals for
  recorded model calls. History counts each time it is sent. Hover over the
  count or reach it with Tab to see the input and output when the breakdown
  is complete. The **Input** row shows the cache reads when available.

Tokens read from the provider's cache are part of the input and take up space
in the context window.

## Branching from a reply

Use **Branch from this reply** to start a separate conversation from a
completed reply. The branch keeps the conversation through that reply and
starts with the source title. Older replies may lack this action.
If the branch needs a summary, the agent builds it from the conversation
through the reply you selected.

To branch from the latest reply, send `/fork` on its own.
If preparation fails, open the branch and choose **Retry preparation** when
available. This retries the same branch.

While the branch is being prepared, a spinner appears in the conversation
and in the sidebar. The input field and tools become available again when the branch is
ready. It inherits attachments sent by the selected reply
that are still available, along with Office exports whose versions can be
identified. You can resume editing in the chat when the reply captured the
Word, PowerPoint Builder or Excel editing state. Files created by Deep agents
stay with the source.

## Attaching a file

You can attach a file to a message. The agent can use it in that conversation
and in branches that inherited it. To share a document with your team, use the
team's [resources](/help/en/features/resources).

Attaching a file assumes the agent has the **Attachments** pack; without it the
paperclip does not appear.

## Connecting an external tool

When an external tool needs your authorization, use the puzzle icon next to
the input field to open **External tool connections**. Select the sign-in icon
beside the server and authorize the connection in the separate window. The tool
then becomes available in the conversation. Use the sign-out icon to disconnect
the external account.

Servers listed under **Enterprise SSO** share one sign-in session.

## Following a reply's activity

The activity line starts with **Thinking...**, then shows the latest tool
started. Retries of that tool keep the same label. The line shows **Awaiting
confirmation** during an approval pause and summarizes the duration after the
reply. Select the line to open the execution trace for that reply.

While a reply is in progress or awaiting confirmation, the collapsed line
also shows the beginning of the latest available reasoning, starting before
the first tool. The first three lines remain readable as the rest of the text
arrives. Select the preview to read the complete reasoning, or open the
activity line to see it in the timeline. A completed, collapsed reply shows
its duration summary.

A subtle colour wave moves across Thinking and the current tool's label, continuing through any open tool details to the attempts still
running. The completed summary is static.

Consecutive calls to the same tool share a row. Its indicator stays green
while the group is in progress. When the agent moves to another tool or
finishes the turn, the group can turn red once every attempt has reported a
failure.

A tool row shows its outcome next to its name. For a collapsed group, the
beginning of its latest reasoning appears on the timeline below it. Expand
the group to read each recorded reasoning block in order among its numbered
attempts.
Calls launched in the same batch can share one reasoning block. When the
agent switches tools, the
reasoning for the switch appears between the tool rows. Select an attempt or a
reasoning block to open its details. A call shown on its own opens its request
and result directly.

## Choosing the answer sources

**Documents only** asks the agent to answer from documents, without filling gaps
from general knowledge. It includes conversation attachments and team documents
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

A prompt carrying a command runs shorter still: type `/` in the input field,
even when it already contains text: see
[Commands](/help/en/features/commands).

## Reusing a sent message

In an empty field, the up arrow brings back your last message of the
conversation; press it again to go further back, and the down arrow to come
forward. Edit the text, then send it. A message run through a command comes
back as its `/command` line.

## Collecting a produced document

Some agents produce a file — a written document, a deck, a web page. It appears
in the conversation, where you download it. A document written during a
conversation comes as Word or Markdown.

When a generated file opens in the right-hand panel, select **Expand panel**
(the four-corner icon next to the close button) to fill the conversation area.
The left sidebar stays visible if it was open. Select **Restore split view**
to return to the panel's previous width. In narrow windows the panel already
fills the screen.

If something goes wrong, see
[Common problems](/help/en/troubleshooting/common-problems).
