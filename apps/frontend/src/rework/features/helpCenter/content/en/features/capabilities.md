---
title: Capabilities
order: 15
description: What each capability does, what it does not do, and when it is useful.
icon: extension
---

# Capabilities

A **capability** is something an agent can do beyond answering: search the
team's documents, fill a presentation, produce a web page. They are enabled in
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
- **Team documents** - the agent searches the team's documents and cites the
  useful passages. You can restrict it to specific folders.

With either pack, the agent can also read document text or collect the
information you ask for. The ways of reading are
detailed on [Resources](/help/en/features/resources).

**Its limits** - the search in team documents sees only the libraries attached
to the agent. An attachment stays in its conversation and is never added to
the team's documents. Search returns the passages it judges relevant: it is
fast, but not exhaustive. Comparing documents only works on team documents, so
it comes with the **Team documents** pack.

The **Documents only** conversation mode uses whichever document sources the agent allows, including attachments. See [Conversations](/help/en/features/chat#choosing-the-answer-sources).

**Examples** - with **Attachments** only, attach a contract and ask the agent
to list its deadlines. With **Team documents**, ask what the team's procedures
say about incident response.

This capability groups several functions, which the **Advanced** view separates:

| Function             | What it does                                                         | Worth knowing                                                                                         |
| -------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Documents            | Searches the attachments, the team documents, or both                | May show a paperclip and a library or document selector in the conversation                           |
| Use tabular files    | Queries tabular files from libraries and attached CSV or Excel files | New CSV and Excel attachments are SQL-queryable; older Excel attachments may have only a text preview |
| Summarize a document | Produces a document's summary                                        | Confirmation enabled by default; adjustable length                                                    |
| Compare documents    | Finds the passages closest to a given passage                        | Works on team documents, never on an attachment                                                       |
| Read document text   | Reads converted document text in portions                            | Conversion may lose details from the original file                                                    |
| Extract information  | Collects information matching your request                           | May miss items; limits reported and confirmation enabled by default                                   |

Use tabular analysis to read the complete tables of attached CSV and Excel
files; the document reading tools are meant for text attachments.

In **Simple**, turning off one pack keeps what the other one still uses;
turning off both removes the **Documents** capability. In **Advanced**, the
**Documents** card starts with the **Attachments** and **Team documents**
switches: turning off both turns the card off. Existing agents keep
their settings until you change them.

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
removes existing lines, they are shown right in the approval request. The wiki holds rules
and notes written by the team; it does not replace the document corpus.

**An example** — a team records its naming conventions in its wiki; the agent
in charge of writing minutes applies them without being reminded every time.

### Search the web

In **Simple**, select **Search the web** to let the agent search public sources
and read web pages.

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
slide's comments; a marker may expect text, or an image taken from a resource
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

**How to set it up** — upload a `.pptx` template on the agent and save. The
template is then read in the background: meanwhile the agent shows
**Preparing — reading the PowerPoint template** and is not available; it will
be available again on its own in a few minutes, when the reading is done, and
you can close the window in the meantime. Then
**Review slides** shows each slide found, with its name and kind: rename a
slide, change its kind, or set it aside. Nothing is mandatory.
The template and **Validate the plan before building** are shown first;
**Review slides**, the vision model and variety sit under **Advanced
settings**. **Review slides** also appears under the template when the reading
set slides aside.
To prepare a template the agent understands well, see
[Prepare your PowerPoint template](/help/en/guides/prepare-powerpoint-template).

**Without a template on the agent** — the agent uses the one the
administrator chose for the whole platform (the form shows **Template set by
the administrator** and the file name, see
[Administration](/help/en/features/administration#the-platform-presentation-template));
without one, the built-in template. Uploading a template on the agent
always takes over.

**Image library**. When the option is available, upload a ZIP of JPEG, PNG,
SVG, WebP or GIF images in the capability settings and save. The card reports
skipped files and their reasons after preparation. Describe the pictogram or
picture you want when you ask for a deck: when a vision model is available,
each image is described at preparation, so the agent finds it by what it shows,
in French or English. Otherwise it finds it by its file name. The agent's ZIP
takes precedence. An agent with its own template and no ZIP has no company
library. An agent that inherits its template can use the platform library. The
template and ZIP share a 64 MiB limit. The template determines how many pictures
fit on each slide. A slide with just pictures and an optional title can continue
across slides when it runs out of slots.

**Use a vision model** — Knowledge Flow's configured vision model looks at
each template slide to name it and understand what it is for. When that model
is unavailable, the switch is locked and slides are named by rules, which
works but names them less precisely.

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
resources: name the folder in your request ("the pictures in Images/Sites").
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

**Changing the last file** — just ask for the change: "add a Variance column",
"add a row with these values", "split this table into 2 sheets, with North in
the first one". The agent changes only what you ask, the rest of the file stays
the same, and formulas follow the rows and columns that move. Each change
produces a new version ("Budget-v2.xlsx", "Budget-v3.xlsx"); the card of the
newest one shows **Latest version**, and earlier ones can still be downloaded.
This works long after the file was created, in the same conversation. When you
ask to change the structure or formatting of a styled sheet, the agent can
regenerate the workbook with the requested layout.
If a merge would hide a value or formula while generating a sheet, the workbook
keeps those cells separate so that every value remains available.

**Its limits** — the agent writes every value itself, so the file stays modest
in size: at most 10 sheets, 5,000 rows per sheet and 50,000 cells in all;
beyond that, the agent tells you and suggests splitting the data. Charts are
not available yet: add them in Excel from the data. No colors by value, no
macros. Only the last file created in the conversation can be changed; the agent
does not pick up a file you edited yourself in Excel. Edits that cannot preserve
existing formula references are refused with an explanation. Some formulas are not
available, such as random numbers and links to websites or other files. Workbooks and their previews are erased
with the conversation according to your space's retention policy.

**The preview** - The **Preview** button opens a read-only view beside the
conversation. It shows merged cells, colors and other formatting from the
workbook for up to 2,000 rows per sheet. Use the button below the grid to show
up to 500 more rows at a time. Drag the right edge of a column
heading or the bottom edge of a row number to resize it. Double-click either
edge to fit the content shown in the preview. Double-click the top-left corner
of the grid to fit all the displayed columns and rows on the current sheet.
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
