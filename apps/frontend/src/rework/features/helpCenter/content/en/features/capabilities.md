---
title: Capabilities
order: 15
description: What each capability does, what it does not do, and when it is useful.
icon: extension
---

# Capabilities

A **capability** is something an agent can do beyond answering: search the
space's documents, fill a presentation, produce a web page. They are enabled in
an agent's **Capabilities** tab (see [Agents](/help/en/features/agents)).

This page describes each one: what it does, its limits, and a case where it is
useful.

> **The list the interface shows is the authoritative one.** It depends on the
> deployment and on what the administrator opened to your team: a capability
> described here may not appear, and a deployment may offer others.

## Data and knowledge

### Documents

**What it does** - the agent reads and searches the documents you give it.
Two packs choose where it looks; turn on one or both:

- **Attachments** - users can attach files to the conversation (a paperclip
  appears in the chat). The agent reads them, summarizes them and answers
  questions about them.
- **Space documents** - the agent searches the documents of the space where it
  is used, and those of its home space (team or organization), then cites the
  useful passages. You can restrict it to specific folders of its home space.
  This pack also turns on [Document folders](/help/en/features/capabilities#document-folders): the agent
  can organize the documents of the conversation's space, always with your
  approval.

An agent sees nothing else: a project agent reads only the project's documents,
never the team's; a team agent used in its team reads only the team's. A team
agent opened in a project reads the whole project, plus the team folders it was
given.

With either pack, the agent can also read document text or collect the
information you ask for. The ways of reading are
detailed on [Documents](/help/en/features/resources).

**Its limits** - in its home space, the search sees only the libraries
attached to the agent. An attachment stays in its conversation and is never
added to the space's documents. Search returns the passages it judges relevant: it is
fast, but not exhaustive. Comparing documents only works on space documents,
so it comes with the **Space documents** pack.

The **Documents only** conversation mode uses whichever document sources the agent allows, including attachments. See [Conversations](/help/en/features/chat#choosing-the-answer-sources).

**Examples** - with **Attachments** only, attach a contract and ask the agent
to list its deadlines. With **Space documents**, ask what the team's procedures
say about incident response.

This capability groups several functions, which the **Advanced** view separates:

| Function             | What it does                                                         | Worth knowing                                                                                         |
| -------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Documents            | Searches the attachments, the space documents, or both               | May show a paperclip and a library or document selector in the conversation                           |
| Use tabular files    | Queries tabular files from libraries and attached CSV or Excel files | New CSV and Excel attachments are SQL-queryable; older Excel attachments may have only a text preview |
| Summarize a document | Produces a document's summary                                        | Confirmation enabled by default; adjustable length                                                    |
| Compare documents    | Finds the passages closest to a given passage                        | Works on space documents, never on an attachment                                                      |
| Read document text   | Reads converted document text in portions                            | Conversion may lose details from the original file                                                    |
| Extract information  | Collects information matching your request                           | May miss items; limits reported and confirmation enabled by default                                   |

Use tabular analysis to read the complete tables of attached CSV and Excel
files; the document reading tools are meant for text attachments.

In **Simple**, turning off one pack keeps what the other one still uses;
turning off both removes the **Documents** capability. In **Advanced**, the
**Documents** card starts with the **Attachments** and **Space documents**
switches: turning off both turns the card off. Existing agents keep
their settings until you change them.

### Search the web

In **Simple**, select **Search the web** to let the agent search public sources
and read web pages.

### Access to the team wiki

> **Beta.** The wiki carries a **Beta** badge in the team navigation: it is a
> proposal, not yet a settled feature. Its design may still change based on how
> it is used — feedback is welcome.

**What it does** — the agent reads the team's wiki pages and follows the rules
written there. Depending on the chosen mode, it can also **propose** pages and
edits. Enabling this capability for a team is also what gives its members a
wiki.

**Its limits** — no mode lets the agent delete, rename or move a page. A
proposal is always submitted to you before it is written. To add to a page,
the agent changes only the passages concerned; if its proposal changes or
removes existing lines, they are shown right in the confirmation request. The
wiki holds rules and notes written by the team; it does not replace the document corpus.

**In a project** — an agent of the team, opened in one of its projects, reads
both the project's wiki and the team's wiki. It proposes its changes to the
project's wiki, and to the team's wiki only when you explicitly ask for it.

**An example** — a team records its naming conventions in its wiki; the agent
in charge of writing minutes applies them without being reminded every time.

### Memory

**What it does** — in its home space, the agent keeps short notes from one
conversation to the next: a choice you made, a preference, a fact you confirmed. When it
keeps something, it tells you, and a small **Remembered** card appears in the
conversation. Click **Undo** on that card to remove the note right away. If
you correct something it kept, it updates the note, and the **Memory updated**
card lets you undo the change.

**A shared memory** — the memory belongs to the agent instance in its home
space, not to one conversation: everyone who uses that instance benefits from
it, including from projects that inherit the agent. It is for the team's work:
the agent declines to keep personal information
about a person (family, health, private life…). So do not entrust it with
anything you would not share with the space.

**An inherited agent only reads it** — when you chat with a team agent from a
project, it cannot change its memory or propose changes, even if you can edit
that team agent. Open a conversation in its home space or manage its notes
there to enrich it. For separate project notes, give a project agent the Memory
capability. An agent called by another agent also only reads its memory.

**Approved in the home space** — if you can edit the agent, what it keeps
for you applies right away. Otherwise, the agent proposes the note, the edit or
the removal: the card says **waiting for approval**, and the agent uses it only
once someone who can edit the agent approves it. Click **Undo** on the card to
withdraw your proposal.

**Where to manage it** — in the agent's home space, people who can edit it find
its notes in the **Memory** tab of its settings, once the agent is saved with Memory turned on:
they approve or reject the members' proposals under **To review**, can add
notes, edit them, remove them, and look at the **History** of removed or
replaced notes (who changed them, and when).

**See it during a conversation** — the **Memory** button, above **Full reasoning**
on the side of the conversation, opens a panel showing the notes waiting for
approval, then the notes the agent has kept. In its home space, if you can
edit the agent, you approve or reject proposals right there. In a project
conversation with an inherited agent, the panel is read-only.

**A confirmation in one specific case** — if the agent wants to keep or change a
note right after consulting a document or another source, it asks for your
approval first. Accept only if the note repeats what you yourself said or
confirmed: this keeps text the agent read from slipping into its memory without
you knowing. This confirmation can be turned off in the capability's settings.

**Its limits** — a note is at most 500 characters, an agent keeps at most
20 notes, and at most 20 proposals wait for approval. The memory adds to the agent's system prompt; it does not replace it.
If the agent says it keeps something but no **Remembered** card appears,
nothing was kept: turn on reasoning or choose a more capable model.

**An example** — "For our minutes, always use the short format." The agent
keeps it and applies it in the following conversations, including those of
your colleagues.

### Project process

**What it does** — in a project that follows a process, the agent knows where
the work stands: the phases and activities, what is done or in progress, the
decision points, who decides them and their decisions, the expected
documents and the deliverables already linked. It puts a document in an activity's deliverables folder
(**Deliverables**, or **Livrables** in a process associated in French): an
attachment, a file it has just produced or a project document. It can also
offer to link that document to an expected deliverable.

**Activities have a number** — the agent names them by their number, as in
the process view: "1.2" is the second activity of phase 1. You can do the
same: "put the report in activity 1.2".

**You stay in control** — filing a document and linking it to a deliverable
are two steps, each on its own card, as in **Document folders**. For the link,
the card reads for example: "Link “report.docx” to the deliverable “DCE
summary” of activity 1.1". **Link** makes the link, as from the process page;
**Refuse** changes nothing. If another document is already linked, the card
names the one it replaces. If the document was deleted meanwhile, the card
says the process no longer takes this link.

**Inputs too** — on an activity card, each input has its own **Link a
document**. Link the document the activity starts from, the tender file for
example: the agent launched from that card then knows which document you mean.
An input that is an earlier activity's deliverable shares that deliverable's
link. When the process names no inputs, the agent receives the deliverables of
activities done upstream and every expected document already linked.

**With your rights** — the agent acts on your behalf. If you can only view the
project, it tells you where the process stands but files and links nothing.

**How to turn it on** — in the agent's **Capabilities** tab, turn on
**Project process**, and **Document folders** too so that it can file
documents: with **Project process** alone, it reads the process and asks you
to save the file yourself. Agents created by applying a process to a project
already have both. A team agent that has it works in each of its projects that
follows a process; elsewhere, it says there is no process.

**Change the project in chat** — try “Finish activities 1.1 and 1.2 and
add a test activity after 1.2.” The card lists the proposed changes. Expand
the details to review the YAML edits, including dependencies. **Apply to project**
saves the entire card with your permissions. **Refuse** leaves the project
untouched. If the process changed, ask for a new proposal. Review any pending
draft in the editor before requesting plan edits in chat.

You can also reopen an activity. Each committee decision requires a separate
card. Review the date, outcome and any conditions before accepting. Only an
authorized person can record it. Use the progress page to skip work or reopen
a decision. Use the editor to create or attach an agent to the plan.

**An example** — "Put the summary you just wrote in the deliverables of
activity 1.1." The agent files it, then asks whether to link it to the
deliverable "DCE summary".

### Document folders

**What it does** — the agent browses the folders of the conversation's space,
creates a folder and saves a document in it: an attachment, a file it produced,
a document it is writing or a document of the space. It can also add a new
version of a document of the space from one of these files: the document keeps
its name, folder and links, and the previous version stays available. It can
also rename, move to another folder of the space, or delete a document or a
folder.

**Always with your approval** — before each creation, save, new version, rename,
move or deletion, a card shows you the action, the name of the document or folder,
the folder it is in and the space. **Save**, **Create**, **Add version**,
**Rename**, **Move** or **Delete** does it with your rights; **Refuse** changes nothing. One card covers
one action; if it fails for a moment, **Try again** runs it again, otherwise it
closes and the agent is told why.

**Where drafts live** — a document the agent is writing stays in the
conversation, visible in the **Files** panel, until someone saves it. You can
also save it yourself from that panel.

**How to turn it on** — in the agent's **Capabilities** tab, turn on the
**Space documents** pack, which includes it. To turn it on alone, or to take it
out of the pack, switch to the **Advanced** view and use the **Document
folders** switch.

**Its limits** — the agent acts only in the conversation's space, and only if
you can add documents there; otherwise it tells you why it changed nothing. It
saves a copy: if the name is taken, the copy gets a number, and the agent can
then propose a new version of the existing document instead, even while it is
still being analysed. If the document changed between its proposal and your
approval, the new version is not added: ask the agent again. It deletes only a folder with no
document in it, its empty subfolders going with it; for a folder holding
documents, it tells you and proposes nothing. A deleted document disappears as
if you had deleted it yourself.

**An example** — "File the minutes you just wrote in the Meetings folder." The
agent shows you the card; you accept, and the document appears in the folder.

## Document production

### Generate a Word document

**What it does** — the agent writes a document in a side panel opened beside
the conversation. The document is reworked over the exchanges, you can edit it
yourself, then download it as Word or Markdown.

**Its limits** — this is a text document: headings, paragraphs, lists. There is
no corporate template, no complex layout, no fine typographic control.

**An example** — "Write a summary note from the three reports we have just gone
through."

### Fill in a PowerPoint document

**What it does** — the agent fills a PowerPoint template you uploaded onto the
agent. Each place to fill is a marker placed in a slide and described in that
slide's comments; a marker may expect text, or an image taken from a Documents
folder.

**Its limits** — the agent fills a template, it does not design a presentation:
without an uploaded template the capability does not work. The template is
checked on upload and marker errors are reported to you. An agent duplicated or
copied to another team takes its own copy of the template.

**An example** — a five-slide monthly review template, which the agent fills
each month from the period's documents.

### Generate a presentation

**What it does** — the agent builds a PowerPoint presentation from your
request, on your company template or, without one, on the platform template. It
picks, for each slide, the template slide that fits the content best and fills
it. When the template has a slide that can hold a chart, numbers become
editable charts in the template's colours, from bars and pies to radar,
scatter and bubble charts; a pie shows percentages unless you give a unit
(M€, people…), then it shows the values. The deck appears in a preview beside the conversation and downloads as
`.pptx`. The info button next to the download shows **What was built**: each
slide, its kind, and what was shortened, left out or continued on another
slide.

**How to set it up** — enable the presentation builder on the agent. It uses
the shared template selected by a platform administrator, or the built-in Fred
template when none is configured. The administrator can upload a `.pptx`, follow
its background analysis, and review the detected slides in
[Administration](/help/en/features/administration#the-platform-presentation-template).
Agent-specific template uploads and their preparing status are not connected yet.

**Use a vision model** — optional image-based labeling is not available in Weaver.
Slides are analyzed and named by structural rules. Administrators can review and
correct the detected names and kinds manually.

To prepare a shared template, see
[Prepare your PowerPoint template](/help/en/guides/prepare-powerpoint-template).

**Enforce variety** — limits how many times the same slide comes back in a
presentation. **By slide name** (the default): each template slide is used at
most the chosen number of times. **By identified slide type**: each type
(bullet lists, for instance) comes back at most that many times, even on
different slides. With **1**, every slide is different; with **2** (the
default), a slide may come back once. The limit counts within each section: a
section (a country, for instance) may reuse the same slides as another.
Identical slides in a row are only made when you ask for them.
When the template holds too few slides
for the presentation asked, the agent does its best. On the first presentation
of a conversation, the agent is asked to revise the slides that repeat too
much. Switch off: no limit. A change applies from the next presentation,
without reading the template again.

**The thread of the presentation** — for each slide, the agent first decides
what the audience should take away, in one sentence, then chooses what to show
to prove it. That sentence opens the speaker notes, and the title sums it up
in a few words. It is shown on the slides only when you ask for the key
messages on the slides, and only on slides whose template has a place for
it. When content comes from your
documents or from what you wrote in the conversation, the notes say where it
comes from; general knowledge has no source. The agent only
makes figures up when you ask for sample or made-up data; the chart then says
so ("illustrative"). The agent does not check the figures: check them before
presenting.

**Validate the plan before building** — off by default. When on, the agent
first shows its plan for the first presentation of a conversation: the
audience, the main message, one line per slide and what the build would
change (a slide built as another kind, for instance). It waits for your answer:
approve it or say what to change, and it builds. To skip this step once, ask it
to build directly, without a plan. Once you approve the plan, the slides stay
as agreed: the agent is not asked to revise the ones that repeat. Changes to a
presentation already delivered never wait.

**Changing a delivered presentation** — ask in the same conversation: the
agent changes the last presentation it delivered there, never an older one.
Name the slides by their number in the file: change the text of slide 4, add
a slide after slide 2, move slide 6 after slide 3, remove slide 5. To give a
slide the look of another, ask for "the same layout as slide 3". The other
slides stay as they were.

**Pictures** — the agent takes pictures from a folder of your team's
documents: name the folder in your request ("the pictures in Images/Sites").
Only template slides with a picture area show one. A file that is not a usable
picture is left out, and **What was built** says so.

**Its limits** — the agent only uses slides the template holds: it does not
draw new ones. When the content does not fit any slide (too many items, for
instance), it splits or shortens it. If reading the template fails, the agent
stays unavailable: the form shows why; save the agent to read it again.

**An example** — "Prepare a ten-slide presentation of our quarterly results for
the executive committee."

### Generate an Excel file

**What it does** — the agent turns data from the conversation into an Excel
file you download from the chat. A standard table has a frozen, filterable
header row. Columns can display text, numbers, percentages,
amounts with their currency, or dates shown in your computer's date format.
The agent can add a totals row that Excel computes (sum, average, minimum,
maximum, count), and columns calculated row by row from other columns with
real Excel formulas: add, subtract, multiply, divide or share of the total (for
example "a Total incl. VAT column equal to Excl. VAT × 1.2"). It can also
write other Excel formulas: lookups in another sheet, conditional sums,
statistics (standard deviation, percentiles, rank), loan and investment
calculations, text formatting, working days and other dates, or a summary sheet
that reads the others ("add a Summary sheet with the total of each sheet"). The
files keep their formulas and show their results even in a viewer that does not
recalculate. Today's date is the date the file was created, shown as
**Calculated on** in the preview; Excel updates it when the file opens.

**Layout and formatting** - A sheet can have a merged title, colored headers
or totals, borders, and adjusted column widths and row heights. Describe the
layout you want, or attach a clear screenshot when the agent's model supports
images. The agent can also choose a layout from the content. With a screenshot,
it copies readable values and visible formatting and can estimate dimensions.

**Changing a generated file** — identify the file and ask for the change: "add a Variance column",
"add a row with these values", "split this table into 2 sheets, with North in
the first one". The agent changes only what you ask, the rest of the file stays
the same, and formulas follow the rows and columns that move. Each change
produces a new version ("Budget-v2.xlsx", "Budget-v3.xlsx"); the card of the
newest one shows **Latest version**, and earlier ones can still be downloaded.
This works long after the file was created, while it remains available in the same
conversation. Select the version you want to revise; a version that already has
a successor cannot create another one. When you ask to change the structure or formatting of a styled sheet, the agent can
regenerate the workbook with the requested layout.
If a merge would hide a value or formula while generating a sheet, the workbook
keeps those cells separate so that every value remains available.

**Its limits** — the agent writes every value itself, so the file stays modest
in size: at most 10 sheets, 5,000 rows per sheet and 50,000 cells in all;
beyond that, the agent tells you and suggests splitting the data. Charts are
not available yet: add them in Excel from the data. No colors by value, no
macros. The agent revises files it generated in the conversation; it does not
pick up a file you edited yourself in Excel. Edits that cannot preserve
existing formula references are refused with an explanation. Some formulas are not
available, such as random numbers and links to websites or other files. Deleting the
conversation removes its generated files as part of the conversation cleanup.

**The preview** - The **Preview** button opens a read-only view beside the
conversation. It shows merged cells, colors and other formatting from the
workbook for up to 2,000 rows per sheet. Use the button below the grid to show
up to 500 more rows at a time. Drag the right edge of a column
heading or the bottom edge of a row number to resize it. Double-click either
edge to fit the content shown in the preview. Double-click the top-left corner
of the grid to fit all the displayed columns and rows on the current sheet.
These size adjustments affect only the preview, not the downloaded workbook.
Download the file to edit the cells in Excel or see the rest of the sheet.

**An example** - "Put these expenses into an Excel file with a merged title,
a blue header row, amounts in euros and a highlighted total."

### Generate a web page (HTML/CSS)

**What it does** — the agent produces a web page or component, shown in a
preview beside the conversation. The preview downloads as HTML, PDF or an
image.

**Its limits** — HTML and CSS only: no JavaScript, so nothing interactive. The
preview is read-only and the page produced stays modest in size; beyond that,
the agent has to trim it. This is not a publishing tool: nothing is put online.

**An example** — "Present these indicators as a one-page dashboard I can export
to PDF."

## Intelligence and orchestration

### Reasoning

**What it does** — a mode where the agent takes the time to break the problem
down before answering. It is not a capability you enable on the agent: it
follows the chosen language model and is set in the conversation (see
[Conversations](/help/en/features/chat#choosing-the-model-and-reasoning)).

**Its limits** — it is only offered with the models the administrator enabled
it for. Answers are slower and more expensive. It adds little to a simple
lookup, more to a multi-step analysis.

**An example** — comparing two offers across a dozen criteria and justifying a
ranking.

### Asking other agents

**What it does** — the agent can hand a task to other agents, which answer
with their own instructions and connectors. By default, it can ask **every
agent of the space** where the conversation takes place: in a project, the
project's agents and the team agents added to the project, even when the agent
itself comes from the team. An agent added to the space later can be asked at
once, with nothing to set. The other agent works in the conversation's space:
it reads all of that space's documents, plus those of its own space, limited
to the folders chosen in its settings.

To narrow the list, choose **Specific agents…** on the capability card, check
the agents you want and, for each one, choose how: **Autonomous** (the agent
decides when to ask it) or **On request** (the agent can only ask it when the
user mentions it with `@` in a message, see
[Conversations](/help/en/features/chat#mentioning-an-agent)).

A chosen agent that is no longer available (disabled, deleted or no longer
reachable) is no longer asked: the list shows it as no longer available,
uncheck it to remove it. What the other agent consumes is counted on the
conversation's space: a project that asks an agent of its team pays for that
consumption.

**Its limits** — the other agent only receives the request the agent writes
for it, never the conversation. It cannot ask you questions or run actions that
need your approval, and it cannot ask another agent in turn.

**An example** — a sales assistant that asks the legal agent to check a clause
before drafting its answer.

## Outside the packs

The **Simple** view presents packs: coherent sets, enabled with one
click on their card. The **Advanced** view may reveal capabilities belonging to no pack —
notably administration capabilities reserved for operations agents. They follow
the same rule as the others: your team only sees them if the administrator
opened them to it.

Some agents, such as guided workflow agents, come with their capabilities and
offer no packs. The form lists them under **Included with this agent**: they
stay on, and you set their options there, for example to bind the agent to
specific libraries.

## Technical diagrams

Enable Technical diagrams in an agent's Advanced tools when offered by your organization. Organization-required tools remain governed by the administrator. Describe the graph's nodes, connections and layout in chat. The selected diagram is the default target for changes; an explicit diagram reference takes priority.

Open diagrams from Files. Each diagram has one tab with zoom, fit, draw.io and PNG export. A reference in an answer opens its exact historical revision; Latest returns to the current revision. Preview runs locally without external network access. Diagrams remain available when reopening the conversation or its prepared fork, including when the original conversation has been deleted. Importing arbitrary XML and deleting individual diagrams are not supported.
