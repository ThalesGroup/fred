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

Starting a new conversation closes the right-hand panel.
To view a file again, reopen the previous conversation and select its file card.

Select the magnifying glass in **Conversations** to search your messages, the agent's progress messages and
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

## Branching from a reply

Use **Branch from this reply** to start a separate conversation from a
completed reply. The branch keeps the conversation through that reply and
starts with the source title. Older replies may lack this action.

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

The activity line starts with **Thinking...**, then shows the tools
still running. Retries within the same activity keep their label. The line shows
**Awaiting confirmation** during an approval pause. Select the line to open
the activity's execution trace.

If the text pauses for 1.5 seconds with no tool running, **Thinking...**
appears below the last paragraph. A pencil and a short label show which
deliverable the model is preparing (PowerPoint, Excel, Word, HTML or a diagram).
After a progress message, the pencil appears only below that message. Without
a message between calls, you can also see preparation at the bottom of the
expanded activity. When the tool starts, select its call to see the details.
Some models announce the tool only once its content is ready.

During longer tasks, the agent can briefly explain its findings, decisions and
how it takes a clarification into account while continuing to work. Tools
already started stay above the progress message, even if their results arrive
later. Once those calls finish, the title summarizes what the tools did,
for example **Read and wrote files** or **Created deliverables**.
The next tool starts a new activity line, even when
it uses the same tool. Once the final reply is ready, each message followed
by work has its own **Work steps** section. Open the corresponding section
to revisit activity and progress messages before or after a clarification.
Two messages with no activity between them stay together.

While work is in progress, up to three lines from the start of the latest
available reasoning appear below the current activity, even after a progress
message or when tools are expanded. A wave moves across the preview while
the reasoning continues. Select the preview to open the right-hand panel.
The preview disappears while that reasoning is open.

If reasoning was the only activity, the preview stays above the answer, even
in history, without a **Work steps** section. If a tool ran, the preview
disappears when the reply is complete.

When calls overlap, the header shows only the most recently started tool
that is still running. Expand the activity to see each call on its own row.

A subtle wave moves across Thinking, then across the icon and
name of each running tool, including calls in the expanded activity. It stays active
between calls and while any overlapping call is still running. The label
becomes static when the reply starts arriving after the last result.
With reduced motion enabled, labels and previews stay still and the steps open and close immediately.

Expand an activity to see its calls in order and the status of each call
(success, failure, running or awaiting confirmation). A globe marks a web search.
A newspaper shows when a tool reads a web page, and an open book marks a document
read. Look for a text snippet for targeted extraction, a picture for image
analysis and a pencil for file creation or editing. Select a call to see its
request, result and execution time when available.

After the reply, open **Work steps** and expand an activity. If it has
recorded reasoning, select **View reasoning** above the calls.
The panel shows the reasoning in order alongside the tools
and their outcomes. **Hide restatements** shortens leading passages that
repeat earlier sentences. Copying follows the displayed text. The original
history stays intact.

When the tour highlights the agent's activity, you can explore the reasoning
panel and press **Escape** to close it without leaving the step. If a tooltip
is visible, **Escape** dismisses the tooltip first.

When a reply cites web pages, expand **Sources** just below the answer to
open the links. Document sources appear next, followed by any generated files.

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
