---
title: Commands
order: 45
description: Run a prompt from the input field, by typing / or $.
icon: bolt
---

# Commands

A **command** is a shortcut to a prompt, yours or a team's. In a conversation,
type `/` or `$` followed by its name: when you send, the agent receives the prompt's
text directly, without going through the library.

It pays off on the requests you make over and over: a review, a summary, a
framed search.

You can mix both prefixes in one message, for example `$summary /proofread`.

## Give a prompt a command

On the **Prompts** page, any prompt can carry a command: one short word,
lowercase, no accents and no spaces: `summary`, `review`, `internal-note`. The
field sits just under the prompt's title.

> In your personal space, you can give a command to any of your prompts: it
> follows you into all your conversations. In a team, it requires the
> **Editor** role, like creating a prompt; every member of the team can then
> use it.

A command belongs to one space: two teams can each have their own `/summary`,
and you can have yours, but inside one team or inside your personal space it
can only point at a single prompt. A prompt without a command stays usable as
usual from the library.

When you import a prompt whose command is already taken in the receiving
space, a suffix is added (`/summary-2`) so both stay reachable.

## Manage the conversation

Type `/` and choose a row under **Commands** with a click, **Enter** or **Tab**.
The command runs as soon as you select it. If you type the full command on
its own, press **Enter** to run it.

- `/new` opens a new conversation with the same agent. You can return to
  the previous one from the conversation list.
- `/fork` branches from the latest assistant reply. The original conversation
  remains available.
- `/compact` summarizes earlier exchanges in a supported conversation, even
  before automatic compaction is needed, and keeps the latest exchange in full.
  Availability is indicated by the context window ring in the composer.
  Wait for the current response
  or approval to finish before using it. The original messages and documents
  stay accessible. The chat shows manual compaction in progress and confirms
  when it succeeds.
  If the last reply has no checkpoint, continue the conversation before using
  `/compact`.
- `/clear` asks for confirmation before deleting the conversation and starting
  over with the same agent. Support access is revoked. History, checkpoints,
  attachments and generated files are erased according to your space's
  retention policy.

If the agent is still working, `/fork` silently waits for the current reply
and any messages already queued. The branch opens automatically. Stopping
the reply or leaving the conversation cancels the command. If branching is
unavailable on the latest reply, you see an error. Earlier replies are never
selected automatically.

`$new`, `$fork`, `$compact` and `$clear` can still invoke prompts or skills with those names.
They never trigger conversation actions.

## Run a command

In a conversation's input field, type `/` or `$`: the list of commands opens above
it. You can do this anywhere in your message, even when the field already
contains text: start the command after a space or on a new line.

Keep typing to search. The list keeps the commands whose name contains what
you type, in upper or lower case, and puts first the ones whose name starts
with it.

The list can contain up to four sections.

1. **Team "name of the team"**: the commands of the conversation's team;
2. **Personal space**: your own commands, offered whatever the agent;
3. **Platform skills** for the skills available to the agent.
4. **Commands** for managing the conversation, only when you start a message with `/`.

A part with nothing to offer does not appear. In your personal space, your
commands are listed once, under **Personal space**. If the commands cannot be
loaded, the list says so: type `/` or `$` again to retry.

If the team and you have a command with the same name, it appears in both
parts: pick the row you want, and that exact prompt is the one that runs. If
you type the name without picking a row, the team's command comes first, then
yours if the team has none.

- **↓** and **↑** move through the list.
- A click, **Enter** or **Tab** immediately runs an action under **Commands**.
- For a prompt or skill, the same gesture inserts it into your message.
  You can add text before pressing **Enter** to send.
- **Esc** closes the list and keeps what you typed.

The added command shows as a small label in your message. Click it to read the
prompt's text again before sending. The label holds as long as the command
stands on its own, with a space or a line break on each side: if you type a
character right against it, it becomes ordinary text again.

You can place several prompt commands and several platform skills anywhere in
a message, in the order you like; the list keeps offering your commands after
the first one. The text written before, between and after is kept. On send,
each prompt's text takes the place of its own command and all the chosen
skills are requested together. Each command has its own label, and you can use
the same command more than once.

For example, `First /summary then /tone please /graph` sends "First",
the summary prompt, "then", the tone prompt, and "please /graph", in
that order.

A message can hold up to 16 prompt commands. If one of them can no longer be
used, for example because its prompt was deleted, nothing is sent: a message
tells you which command to remove or choose again, and what you wrote stays in
the field.

## What the conversation shows

Your message appears as you typed it, with a label for each command instead of
the prompts' full text, so the conversation stays readable. Click a label to
open the text that was actually sent for that command, if you want to check
it. Copying the message gives the line you typed.

To adapt a prompt before sending it, go through the library instead: see
[Prompts](/help/en/features/prompts) and
[Conversations](/help/en/features/chat).

## Platform skills

Some agents come with skills: ready-made procedures provided by the platform.
When the agent offers some, they appear in the list under **Platform skills**.
Type `/` or `$`, choose a skill with **↑/↓** then **Enter**, **Tab** or a click, and
add a request if you wish. For example:

`/meeting-minutes Summarize these meeting notes: we chose option A; Alex will draft the proposal.`

As with a prompt, choosing a skill adds it to your message without sending
anything: press Enter again or use the send button. You can send
`/meeting-minutes` alone: the agent uses what the conversation already
contains or asks you for the missing notes. Some skills show, after their
name, a hint of what is useful to give them; it is never mandatory.

The skill stays where you insert it in the text. Typing its exact name after
`/` or `$`, then a space (for example `$meeting-minutes `), also selects it;
pasting uses the same format. Copying the whole message or selecting only the
skill's name keeps the original prefix. If a prompt has the same name as a skill,
pick the row you want in the list: their icon tells them apart.

The skills offered depend on the chosen agent. The instructions of a selected
skill are loaded before the agent answers. Some skills can only be selected
by you; others can only be chosen by the agent and do not appear in the list.
The agent may also use eligible skills on an ordinary request. A line in the details of its answer
then shows the skill's name and who asked for it: you, the agent or an agent
it handed part of the work to. It stays visible when you reopen the
conversation.

A skill's instructions remain valid for the rest of the conversation and apply
when the request calls for them. They give the agent no additional tool or
permission.

`/skill` is reserved. An older prompt with that command remains available in the
library and editable; rename its command to restore its command shortcut. It
cannot be newly assigned, imported or promoted with the reserved command.
