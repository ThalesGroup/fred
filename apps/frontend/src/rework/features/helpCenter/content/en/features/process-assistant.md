---
title: The process assistant
order: 35
description: Write a team process in a conversation, with your documents.
icon: auto_awesome
---

# The process assistant

A **process** describes work your team does again and again: its phases, its
activities, who reviews or decides, the expected deliverables and the agents
that help. The **process assistant** writes it with you, in a conversation on
the right of the editor.

## Working with the assistant

Open a team process, or a project's process in edit mode. The assistant shows
on the right; the **Assistant** button opens it again when it is hidden.

- Describe how you work in your own words. The assistant proposes phases,
  activities, roles and deliverables, and asks when something is unclear.
- When a decision (a committee, a Go / No-Go) governs what comes next, the
  assistant proposes a **decision point** between the phases, with its
  criteria, its inputs and, when needed, deliverables of its own such as
  minutes, and asks you who decides it. Phases run in parallel meet at a
  single decision point. Until it is decided Go, the phases after it stay
  locked.
- A review held during a phase, which does not stop what follows, becomes an
  activity named like the meeting instead, for example "Business and
  financial review", whose minutes are its deliverable. Decision points are
  kept for real decisions.
- It names inputs only for the first activities, those starting from the
  expected documents: the others receive the deliverables of the activities
  done and decision points decided upstream on their own. Ask it to name
  inputs when an activity must be limited to some documents or require them.
- Each change shows at once in the view and in the process text. While it
  works, the editor is read-only.
- The assistant saves the draft even when a rule is broken, then explains
  what is left to fix.
- If you edit the draft at the same time, it reads your version again and
  redoes its change on it: it never overwrites your work.

Publishing the process, applying it to a project and making decisions stay
with you: the assistant only edits the draft.

## Attaching your documents

Attach your reference documents to the conversation: a procedure, a
deliverable template, a past file. The **Documents read** bar, above the
message field, lists what the assistant reads, and flags a document still
**being read** or **unreadable**.

## One conversation per process

Each draft has its own conversation: reopening the editor brings it back.
**New conversation** starts another one, without touching the draft.

## The process's agents

For each activity, the assistant first looks for an existing agent of the
team or the project. When a team agent fits, the process reuses it as it is:
applying the process to a project simply adds that agent to the project,
without creating a new one. If it no longer exists in the team at that time,
the apply window tells you and it is removed from the process. When none fits,
it proposes a new agent in one sentence.
Once you accept, it describes it precisely: its role and the phases it
serves, the documents it uses, the deliverables it produces, the expected
tone, who uses it and the main risks.
In the editor's view, the first two lines of this description show under the
agent; the **Read the brief** button opens it in full.

When the process is applied to a project, each new agent's instructions,
description and Commitments text are written automatically from that description.
The agents created stay **disabled** until a person reviews and validates
their [Commitments](/help/en/features/agents#the-commitments-tab-review-before-enabling).

## Agents in the project

Agents created by applying the process follow the project with it: they know
where the activities stand, named by their number ("1.2"), put their documents
in each activity's deliverables folder and ask you before linking a document
to a deliverable. To give another agent this skill, turn on its
[Project process](/help/en/features/capabilities#project-process) capability.

## Follow-up in the Wiki

Each activity has its page in the project Wiki. When an activity is finished
or reopened, the platform adds a dated line, with the person's name and the
linked deliverables, to the **Automatic follow-up** section at the bottom of
the page (**Suivi automatique** when the process was associated in French).
Write your notes above that section: the platform leaves them untouched. When
the page reaches its maximum size, the platform removes its own oldest
follow-up lines, never your text.

## For administrators

In **Platform prompts**, the **Process assistant** tab sets the assistant's
instructions and the model it uses. Without a dedicated choice, it follows the
creation assistant's model, then the organization's default model.
