---
title: A project's process
order: 34
description: Associate a process with a project, then follow its phases, validations and deliverables.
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
stay without a member: the validations it owns wait until someone is
assigned. Roles can be changed later with **Edit roles**.

Associating also creates a folder per phase and per activity in the project's
documents, each activity with an **Inputs** and a **Deliverables** folder, and
a Wiki page per phase. These folders and the Wiki follow-up are written in the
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

The **Process** tab of the Overview shows the phases in order. Click a phase
to see its activities. For each activity:

- its state: **To do**, **In progress**, **To validate**, **Done** or
  **Skipped**;
- the buttons available now, for example **Start**, **Finish** or
  **Validate**. A greyed-out button explains why the action is not possible
  for you now: it is reserved to a role, its phase is already decided, or the
  process is finished. This holds for every button of the page, **Link a
  document** and **Unlink** included;
- **To be validated by**: the role that validates the activity, and the people
  who hold it;
- the **inputs**, when the process names them: the documents the activity
  needs, each flagged while it is missing. Otherwise the activity's agent
  receives every deliverable already validated upstream and every expected
  document already linked, with no block on screen;
- **Launch the agent**: opens a conversation with the advised agent, the
  message already started with the activity's number and name;
- **Wiki page** or **Create the wiki page**: the activity's page in the
  project's Wiki.

A card shows only what exists: an activity with no advised agent and no
deliverable has no empty block.

## Decision points

A phase can end with a **decision point**, for example "Go / No-Go" or
"Proposal review". It shows as a diamond on the line after the phase: grey
while upcoming, green for a **Go**, orange for a **Go with conditions**, red
for a **No-Go**. Click the diamond, or the button of the same name under the
phase title, to open its panel:

- the **criteria** to check and the **required deliverables**, with their
  state;
- the **deciders**: the roles that can record the decision (any member who
  can write when none is given);
- the **decision**: one person records it for the committee, with no vote per
  member. They pick **Go**, **Go with conditions** (the conditions are then
  required) or **No-Go** (a comment is then required), give the date, and can
  add the **participants** among the project members, a comment and the
  **minutes**, a project document.

A Go, with or without conditions, opens the next phases. A No-Go stops the
process until someone reopens that phase. The decision is also written in the
**Automatic follow-up** of the phase's Wiki page. Once decided, the panel shows
the recorded decision.

A phase without a decision point is validated with **Validate the phase**, by
any member who can write. Once every phase is through, **Complete the
process** closes the work.

**History** lists every action, with its author, date and comment.

## Who skips and reopens, and what is frozen

- Skipping or reopening an activity is for the role that validates it.
  Skipping an optional phase, or reopening any phase already validated,
  decided (Go, Go with conditions or No-Go) or skipped, is for the deciders of
  its decision point. While the
  process waits for **Complete the process**, the role that completes it can
  also reopen a phase. The project's **Owner** can always do all of this. When
  no role validates or decides, any member who can write can.
- Once a phase is validated, decided or skipped, the documents linked to its
  deliverables stay as they are, and so do the documents its decision point
  requires: reopen the phase to change them. Reopening a phase clears its
  decision, which stays in the history and in the Wiki.
- A deleted document no longer counts as linked: link another one before the
  phase is validated. Decisions already taken stay in the journal; deleted
  minutes drop out of their decision. Before a
  linked document is deleted, the confirmation, in Documents as on an agent's
  card, names the deliverable and the activity it leaves with no document. To
  replace its content and keep the link, add a new version from **Manage versions**
  instead.
- A finished process, done or stopped by a No-Go, takes no more actions,
  links or applied adjustments until someone reopens one of its phases. Its
  draft can still be edited and its roles changed.

## Linking deliverables

Each activity expects **deliverables**. **Link a document** opens the
project's documents, by folder, with a search; a double-click links the chosen
document right away. The linked document shows under the deliverable, and
**Unlink** detaches it without deleting it from the project, as long as its
phase is not validated, decided or skipped (see above).

An agent of the process can also offer to link a document it produced: a card
asks for your agreement in the conversation, and nothing is linked without
it.

## Adapting the project's process

**Adjust process** opens the editor on the project's copy, with
[the process assistant](/help/en/features/process-assistant). Your changes
are saved as you write, without changing the follow-up until they are
applied.

**Apply to the project** first shows what will change:

- **Applied without impact**: changes that touch no work already done;
- **To confirm**: changes that touch work in progress, with their
  consequence;
- **Refused**: changes to a phase already validated, decided (Go or No-Go)
  or skipped, which must be reopened first, and any change to a finished
  process;
- the **agents to create** in the project.

A team agent the process names is added only if it is enabled in a team you
can read; otherwise it is listed **To confirm** and removed from the
process when applied.

Only the project's copy changes: the team's process stays as it is. **Close
the editor** goes back to the follow-up; the draft is kept for next time.
