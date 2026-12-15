---
title: A project's process
order: 34
description: Associate a process with a project, then follow its phases, decisions and deliverables.
icon: dashboard_2
---

# A project's process

A project can follow a process: its phases, activities and expected
deliverables then show in the project's **Overview**, and everyone sees where
the work stands.

## Associating a process

In a project, open **Overview** in the left menu. As long as the project has
no process, the **Activity** tab offers **Associate a business process** (you
need to be an **Editor** of the project). The window that opens gives two
choices:

- **pick a process published** by one of your teams, in the version published
  at that time;
- **Create a process for this project**: **Create** opens the editor, and the
  process stays visible only in this project. Once the process is written,
  **Associate**, at the top of the editor, links it to the project.

Before confirming, give the **process roles** to project members. A role may
stay without a member: the decisions it owns wait until someone is
assigned. Roles can be changed later with **Edit roles**; a role with
**Guidance** shows it under its member choice, folded.

Associating also creates a folder per phase and per activity in the project's
documents, arranged and numbered like the process. A group of phases has no
folder and no page: its phases stay at the first level, numbered within the
group (3.1 Prepare the baseline). Each piece of work without
activities, activity or phase, has an **Inputs** and a **Deliverables**
folder. A Wiki page is created per phase. When a decision point has deliverables of its own,
such as minutes, they go in a folder named after it, under **Decisions**.
These folders and the Wiki follow-up are written in the
language of the person who associates the process: in French, the folders are
named **Entrants** and **Livrables**. They keep that language afterwards,
whoever changes the process. The agents the process plans are
offered to you: remove those you do not want. Created agents stay disabled
until their
[Commitments](/help/en/features/agents#the-commitments-tab-review-before-enabling)
are validated.

The project works on **its own copy** of the process: a new version published
by the team does not change it.

## Following the process

The process guides the work and shows where it stands. Only one thing holds
it back: a decision point not yet decided Go locks the phases after it (see
below). The **Process** tab of the Overview shows the phases in order, those of
a group in a frame named after it. Each phase lists its activities as small
cards: number, name and a status icon; those that follow one another stand one
below the other, those run in parallel side by side, and an activity that
holds others shows them in its card. Hovering a small card shows the full
name. Click a phase or a small card: its detail shows under the phases, with
its path on top: the group, as a label, then the phase and the activities above
it, each opening with a click. An activity's detail shows its own guidance; the
phase's and the group's are on their own detail.
There, activities are preceded by their number (1.2, 1.2.1). An activity that
holds others shows their cards inside its own; its state comes from them and
it has no button. A group's guidance shows with each of its phases. A phase without activities shows its own work
directly, as an activity does. When the process names them, a card also shows
the **owner** and **contributors**, and "After 1.1" for an activity that
follows another: a suggested order, never a lock. The folded **Guidance**
opens with a click. For each activity without activities:

- its state, at the top of the card: **To do**, **In progress**, **Done** or
  **Skipped**. An activity moves to **In progress** by itself, as soon as its
  agent is launched from the card or a document lands in its **Deliverables**
  folder, saved by a person or by an agent;
- at the bottom of the card, **Skip** and **Finish**, for any member who can
  write. Finishing stays possible even when deliverables are missing. A done
  or skipped activity only offers **Reopen**;
- the **inputs**, when the process names them: the documents the activity
  needs, each flagged while it is missing. Otherwise, the activity's agent
  receives the deliverables of the activities done and decision points
  decided upstream, and the expected documents already linked, with no block
  on screen;
- **Launch the agent**: opens a conversation with the advised agent, the
  message already started with the activity's number and name;
- **Wiki page** or **Create the wiki page**: the activity's page in the
  project Wiki. When an activity is finished or reopened, its **Automatic
  follow-up** notes it with the date and the person's name.

A card shows only what exists: an activity without an advised agent or
deliverable has no empty block. A phase, like an activity that
holds others, is **Done** once its required activities are done or skipped
with at least one done, and **Skipped** when all were skipped. An optional
phase nobody started is not owed.

A review within a phase, for example a meeting to review the proposal, is an
activity like any other: its deliverable is the minutes.

## Decision points

Between two phases, the process can place a **decision point**, for example
"Go / No-Go" or "Submission committee". It is the only decision the process
records. It shows as a diamond, with its name underneath, between the phases
it waits for and those that follow it: grey until it is decided, green for a
**Go** or a **Go with conditions** (its mark tells them apart), red for a **No-Go**. When several
phases run in parallel, their links meet at a single decision point. Click the
diamond: its detail shows under the phases, in place of a phase's:

- its description, the **criteria** to check and the **inputs**, the
  deliverables the committee examines, with those not linked yet: a pointer
  for the committee, never an obstacle;
- its own **deliverables**, for example the meeting minutes, linked like an
  activity's;
- the **deciders**: the roles that can record the decision (any member who
  can write when none is given);
- the **decision**: one person records it for the committee, without each
  member voting. They choose **Go**, **Go with conditions** (conditions are
  then required) or **No-Go** (a comment is then required), give the date
  and can add a comment.

The committee decides when it meets, at any time. Until a decision point is
decided **Go** or **Go with conditions**, the phases after it are **locked**:
a padlock replaces their state, and its tooltip names the decision awaited. A
locked phase still opens to read its activities, but at no level can they be finished,
skipped, have their agent launched or their deliverables linked. A No-Go shows
a **Process stopped** banner and the following phases stay locked. A phase
that follows another with no decision point between them is never locked. The
decision is also written in the **Automatic follow-up** of the Wiki
page of each phase it waits for. Once decided, the panel shows the recorded
decision and **Reopen the decision**, with a required reason, for the deciders
and the project **Owner**. Reopening clears the decision, which stays in the
history, and locks the phases after it again; the Wiki notes that it was
cancelled.

The process is done once the phases it owes are done and every decision point
is decided.

**History** lists every action, with its author, date and comment.

## Linking deliverables

Each activity, and each decision point that plans some, expects
**deliverables**. **Link a document** opens the
project's documents, sorted by folder, with a search; a double-click links the
chosen document right away. The linked document shows under the deliverable,
and **Unlink** detaches it without deleting it from the project. A link can
change at any time, even after a decision.

An agent of the process can also propose to link a document it produced: a
card asks for your agreement in the conversation, and nothing is linked
without it.

A deleted document no longer counts as linked. Decisions already taken stay
in the journal. Before a linked document is deleted, the confirmation, in
Documents as on an agent's card, names the deliverable and the activity or
decision point it leaves without a document. To
replace its content while keeping the link, add a new version from **Manage
versions** instead.

## Adapting the project's process

**Adjust process** opens the editor on the project's copy, with
[the process assistant](/help/en/features/process-assistant). Your changes
are saved as you write, without changing the follow-up until they are
applied.

**Apply to the project** first shows what will change:

- **Applied without impact**: changes that touch no work already done;
- **To confirm**: changes that touch work in progress or a decision already
  taken, with their consequence;
- the **agents to create** in the project.

A team agent the process names is added only if it is enabled in a team you
can read; otherwise it is listed **To confirm** and removed from the
process when applied.

Only the project's copy changes: the team's process stays as it is. **Close
the editor** goes back to the follow-up; the draft is kept for next time.
