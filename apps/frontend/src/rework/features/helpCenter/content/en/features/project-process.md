---
title: A project's process
order: 34
description: Associate a process with a project, then follow its phases, decisions and deliverables.
icon: dashboard_2
---

# A project's process

A project can follow a process: its phases, activities and expected
deliverables then show in the project's **Progress** page, and everyone sees where
the work stands. A project that follows a process opens on its Progress page. A
project without a process has no Progress page: it opens on its agents.

## Associating a process

The process is chosen when creating the project, in **Business process** of
the **New project** window, or later in the project settings, **Process**
section (you need to be an **Editor** of the project). If associating fails at
creation, the project is still created and opens on that section. When the
project already follows a process, the section names it and leads to its
Progress page; a project's process cannot be removed or replaced. Otherwise,
**Associate a business process** opens a window that gives two choices:

- **pick a process published** by one of your teams, in the version published
  at that time;
- **Create a process for this project**: **Create** opens the editor, and the
  process stays visible only in this project. Once the process is written,
  **Associate**, at the top of the editor, links it to the project.

Before confirming, give the **process roles** to project members. A role may
stay without a member: the decisions it owns wait until someone is
assigned. Roles and their members show on one line at the top of the Progress page;
when they do not all fit, the icon at the end of the line shows them all. They
can be changed later from that same icon, **Edit roles**. A role with
guidance opens it with the small icon to the right of its member choice.

Associating also creates a folder per phase and per activity in the project's
documents, arranged and numbered like the process. Each piece of work without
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
are validated. Meanwhile their card shows **To validate**, and the **Validate
the Commitments** button opens the agent to review and enable it.

The project works on **its own copy** of the process: a new version published
by the team does not change it.

## Following the process

The process guides the work and shows where it stands. Only one thing holds
it back: a decision point not yet decided Go locks the work after it (see
below). The Progress page starts with the **Process** card: its name, its state,
its roles, **History** and **Adjust process**. The process graph fills the rest
of the page and shows the phases in order. The inside of each phase reads like
the process itself: work that follows goes from left to right, joined by lines,
and work run in parallel stacks in a column. Each activity is a card, with "Activity 1.2" above its name and a
status icon. An activity that holds others shows its status on that line, and
its activities below, drawn the same way. Cards take the size of their
content; locked work is dimmed, its activities included. A phase still to do shows its status
in colour, to stand out at a glance.

Click a phase, a card or a decision point: its detail opens in a panel, on the
right of the page, over its whole height. The graph moves so the chosen card
stays in sight; clicking another card changes the detail without closing the
panel. Drag its left edge to widen or narrow it (or, with that edge selected
from the keyboard, the left and right arrows): its width is kept. On a small
screen, the panel sits under the graph. Its header stays at the top while its
content scrolls. The cross or the Escape key closes the panel. When you arrive on the Progress page, the panel is
closed and the graph is centred on what is in progress furthest upstream: an
activity in progress, or a decision whose awaited work is finished. Otherwise
it is centred on the next work to do, or on the end of the process once
everything is done. After a No-Go, it is centred on the decision that stopped
the process. The page address keeps what is open: reloading it, or sending it
to a colleague, opens the same detail again.

The panel shows only the work of what you chose, preceded by its number (1.2,
1.2.1): its state, its description, its own guidance (the phase's is on the
phase) and its wiki page, opened by the icon next to the cross. An activity,
or a phase without activities, shows its work right there. A phase or an activity
that holds others lists them and shows their progress. Select a name to open
its details. With write access, check an activity to finish it or uncheck it
to reopen it. Locked activities must wait for the required decision. To reopen
a skipped activity, open its details. Checking a box never approves a decision.

When the process does not
describe a phase or an activity without activities yet (no description, agent
or expected deliverable), the panel says so; it
is run and finished like the others. The detail also shows "After
1.1" for an activity that follows another: a suggested order, never a lock.
Click **Guidance** to open it and scroll through the text. Drag the bottom
handle to adjust the height, or focus it with Tab and use the up and down
arrows. The browser remembers the height.

For each activity without activities:

- its state, at the top of the panel: **To do**, **In progress**, **Done** or
  **Skipped**. An activity moves to **In progress** by itself, as soon as its
  agent is launched from the card or a document lands in its **Deliverables**
  folder, saved by a person or by an agent;
- at the bottom of the panel, **Skip** and **Finish**, for any member who can
  write. Finishing stays possible even when deliverables are missing. A done
  or skipped activity only offers **Reopen**;
- the **inputs**, when the process names them: the documents the activity
  needs, each flagged while it is missing. Otherwise, the activity's agent
  receives the deliverables of the activities done and decision points
  decided upstream, and the expected documents already linked, with no block
  on screen;
- **Launch the agent**: opens a conversation with the advised agent, the
  message already started with the activity's number and name;
- **Wiki page** or **Create the wiki page**, the icon next to the cross: the activity's page in the
  project Wiki. When an activity is finished or reopened, its **Automatic
  follow-up** notes it with the date and the person's name.

The panel shows only what exists: an activity without an advised agent or
deliverable has no empty block. A phase, like an activity that
holds others, is **Done** once its required activities are done or skipped
with at least one done and the decision points between its activities are
decided, and **Skipped** when all were skipped. An optional
phase nobody started is not owed.

A review within a phase that only shares minutes, for example a meeting to
review the proposal, is an activity like any other: its deliverable is the
minutes. When a committee decides what comes next there, it is a decision
point between activities (see below).

## Decision points

Between two phases, the process can place a **decision point**, for example
"Go / No-Go" or "Submission committee". It is the only decision the process
records. It shows as a diamond, with its name underneath, between the phases
it waits for and those that follow it: grey until it is decided, green for a
**Go** or a **Go with conditions** (its mark tells them apart), red for a **No-Go**. When several
phases run in parallel, their links meet at a single decision point. Click the
diamond: its detail opens in the panel:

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

The committee decides when it meets, at any time; a decision point that
follows another one is decided once that one is decided Go or Go with
conditions. Until a decision point is
decided **Go** or **Go with conditions**, the phases after it are **locked**:
dimmed, with all their activities, they show a padlock in place of their
state, and its tooltip names
the decision awaited, as does their detail. A
locked phase still opens to read its activities, but at no level can they be finished,
skipped, have their agent launched or their deliverables linked. A No-Go shows
a **Process stopped** banner and the work after it stays locked. A phase
that follows another with no decision point between them is never locked. The
decision is also written in the **Automatic follow-up** of the Wiki
page of each phase it waits for. Once decided, the panel shows the recorded
decision and **Reopen the decision**, with a required reason, for the deciders
and the project **Owner**. Reopening clears the decision, which stays in the
history, and locks the phases after it again; the Wiki notes that it was
cancelled.

A decision point can also stand inside a phase, or inside an activity that
holds others, between its activities: for example a bid kick-off before the
writing, or a board review before the filing. It is decided the same way, once
the phase or activity holding it is no longer locked. Its
diamond sits on the line, between the activities it waits for and those that
follow it, with its name underneath; clicking it opens its detail in the
panel. Until it is decided **Go** or
**Go with conditions**, the activities after it are locked, with all their
activities; a No-Go stops the process. Its deliverables go in its folder under
**Decisions**, like those of a decision point between phases, and the work
after it receives them.

The process is done once the phases it owes are done and every decision point
is decided.

**History**, on the Process card, lists every action, with its author, date
and comment.

## Linking deliverables

The **deliverable** name describes the expected result. If the file doesn't
exist yet, create it and upload it to the project's **Documents**, for example
in the activity's **Deliverables** folder. To use content from a Wiki page,
save it as a Markdown file and upload that file.

A deliverable's link icon, **Link a document**, opens the
project's documents, sorted by folder, with a search; a double-click links the
chosen document right away. The linked document shows under the deliverable,
with **Open the document**, on the activity as among the final deliverables,
and the same icon, struck through, **Unlink**, detaches it without deleting it from the project. A link can
change at any time, even after a decision.

An agent of the process can also file a document it produced, in two steps,
each on its own card in the conversation: it first saves a copy into the
activity's **Deliverables** folder, then proposes to link that copy to the
deliverable. Nothing is filed or linked without your agreement. If another
document is already linked, the link card names the one it replaces.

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

In **View**, open **Priorities** to name your levels, choose their colors and
order them from most to least urgent. Use the pencil on a phase, activity or
subactivity to select a level or **No priority**. After you apply the changes,
the card and detail show the name and color. Dependencies and progress stay
the same.

To remove a level, unassign it from all steps first. You can rename it or
change its color for all assigned steps at once.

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
