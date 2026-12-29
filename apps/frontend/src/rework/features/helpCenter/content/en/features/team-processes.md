---
title: Team processes
order: 33
description: Describe a way of working of the team, then publish it for its projects.
icon: account_tree
---

# Team processes

A **process** describes work the team does again and again, for example
answering a call for tenders: its **phases**, the **activities** of each
phase, the **roles** that decide, the expected **deliverables**
and the advised **agents**. The team writes its processes once; each project
of the team can then associate one and follow it step by step (see
[A project's process](/help/en/features/project-process)).

## Finding the processes

In a team, the **Processes** entry of the left menu opens the **Team
processes** list. Each row shows:

- the **structure**: the number of phases and agents;
- the **version**: the latest published version, a draft in progress, or
  **Not published**; **To fix** flags a draft that contains an error;
- **Used by**: the number of projects that follow this process.

The **All**, **Published** and **Drafts** filters narrow the list.

## Creating a process

**New process** opens the editor, empty. The draft exists only from the first
change, written or asked of the assistant: going back to the list without
writing anything leaves no empty process. You need to be an **Editor** of the
team; other members read the processes without changing them.

The simplest way is to describe how you work to
[the process assistant](/help/en/features/process-assistant), on the right of
the editor: it writes the process with you, from your documents.

## The editor

The editor shows the same process in two ways, chosen at the top:

- **View**: the roles, then each phase with its activities, the advised agents and the expected deliverables, and between the phases
  the **decision points**. Inside a phase, or an activity that holds others,
  the activities follow one another left to right as on the project, with
  their own decision points between them. You can edit it directly: **Add a
  decision point** after a phase, after an activity another activity beside
  it waits for, or after a decision point the work waits for, so that two
  decisions follow one another, then pick its deciders; the work that waited for it then waits
  for the decision point, and waits for the phase or activity again if the
  decision point is removed; its name, criteria, inputs and
  deliverables of its own, such as minutes, are written in the YAML or with
  the assistant. Decision points are the only decisions the process records,
  and the only thing that holds the work back: until one is decided Go, the
  work after it is locked. Phases run in parallel meet at a single
  decision point.
- An activity can hold others, two levels at most under a phase. Each gets a
  number that follows the order of the text: 1 for the first phase, 1.2 for
  its second activity, 1.2.1 for the first activity inside that one. The
  activities of a phase have no order, except those that follow others: their
  card then says "After 1.2.1". It is a suggested order, never a lock.
- A phase without activities is worked on as an activity is: it carries its
  own advised agents and deliverables.
- A phase or an activity can name an **owner** and **contributors** among the
  process roles; they show on its card.
- The **description** fits in one or two sentences, for the card. The
  **guidance** holds the whole know-how: what is expected, pitfalls, quality
  criteria. The process and each phase, activity, decision point and role can
  have its own; it stays folded on screen and agents read it before working.
- A decision between two phases becomes a decision point. A decision a
  committee takes during a phase, for example a bid kick-off before the
  writing, becomes a decision point between its activities: it is written in
  the phase, or in the activity that holds those activities, under
  `checkpoints`, and the activities after it name it in their `needs`. They
  stay locked, with all their activities, until its Go. A phase or an activity
  is done only once its activities are done and those decision points decided.
- A review that only produces minutes stays an activity named like the
  meeting, for example "Business and financial review", with the minutes as
  its deliverable.
- **YAML**: the full text of the process, for those who prefer writing.

Both stay in sync. If the text contains an error, the view shows the last
correct version, read-only, until it is fixed.

The **Checks** panel lists errors and warnings, with the line concerned and,
for an unknown name, close values.

The draft saves itself as you write: **Saved** shows next to the title. If
someone else edits the same process at the same time, their latest version is
reloaded and a message tells you so.

In **View**, open **Priorities** to define the names, colors and order of
this process's levels. Use the pencil on a phase or activity to assign a level.
Steps have no priority by default.

## Publishing a version

A project can only associate a **published** process. When the draft is
ready and free of errors, **Publish version** opens a summary:

- the changes since the previous version (or a note that this is the first
  version);
- the number of agents that will be offered for creation in each project that
  applies the process;
- the projects already associated with the previous version: they **stay on
  it**. Publishing never changes the work in progress in a project.

A published version can no longer change. To evolve the process, keep editing
the draft, then publish the next version.

## Deleting a process

In the list, a row's bin icon deletes the process, draft included, after a
confirmation that says how many projects use it. You need to be an **Editor**
of the team. The process leaves the list and can no longer be associated with
a project. The projects using it are not affected: they keep the applied
version, their follow-up, deliverables and decisions. The key of a process
already published stays reserved in the team.
