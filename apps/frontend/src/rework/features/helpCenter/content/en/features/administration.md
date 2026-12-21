---
title: Platform administration
order: 60
description: What reaches beyond a single team, and why you probably cannot see it.
icon: admin_panel_settings
---

# Platform administration

Some decisions reach beyond one team: which teams exist, which functions are
open to them, who holds a platform role. They live in the **administration
console**.

> Access to these surfaces is reserved to platform roles (see
> [Teams and permissions](/help/en/features/teams-and-permissions)): not seeing
> them is the expected behaviour. This page indicates who to address a request
> to.

## Getting there

Select **Technical console** in the main navigation. The console opens the
first administration page your roles give you access to.

## What is in it

- **Teams** — the list of every team, and team creation.
- **Platform roles** — who holds which cross-cutting role.
- **Users** — the platform's accounts.
- **Features** — the catalogue of functions and their opening per team.
- **Platform prompts** — two tabs: the **platform system prompt**, the shared
  instructions prepended to every agent's own, and the **creation assistant**,
  which helps users draft an agent from the agent form. For the assistant you
  can adapt its instructions and restore the default at any time (keep the
  `{language}` text, replaced with the user's language), and choose the model
  it uses; by default, the platform's default model. The **Reasoning**
  setting next to it lets that model think before answering when it can.
  It is off by default: in our tests it made drafts slower and costlier
  without clearly better results, so we recommend an intermediate model
  without reasoning. Depending on the model it is a switch or a choice of levels from
  Off to High; a higher level thinks longer. When reasoning is slow, the
  assistant also asks the same model without it and keeps the first proposal
  ready, which uses more tokens. This choice does not change the model of the
  agents it drafts. If the default instructions change
  after you customised them, a warning says so and lets you view them. Anyone
  who can edit a team's agents can read these instructions and the chosen
  model, so never put confidential notes in them.
- **User interface** — the default theme and the themes available to users.
- **Announcements** — the banners and patch notes shown to users.
- **Marketplaces** — who may publish agents to the marketplace, and how many.
- **Analytics** — platform-wide usage indicators.
- **Activity** — running work and its history.
- **Self-test** and **Corpus audit** — the health checks.
- **Platform data** — export and import of the platform's state.

## The interface theme

Each user picks their theme (Pebble, Cobalt, Cloud…) and their light, dark or
system mode in **Profile** → **Interface: theme and mode**.

On the **User interface** page, each theme has its tile, with its three main
colors. A **Platform admin** decides there:

- the **offered themes**: a disabled theme disappears from users' profile;
- the **default theme**, with **Set as default**: the one users get until they
  choose one. Pebble is the default until someone changes it. The default theme
  is always offered.

Each change is saved at once.

A user whose theme is no longer offered moves to the default theme. Their choice is kept: it comes back if the theme is offered again. Picking a theme in
the profile, even the one already shown, keeps it afterwards if the default
theme changes. When a single theme is offered, the profile only shows the mode. Changes apply at once
for the administrator, and for other users when they return to the
application or within a minute.

To add a theme in your organization's colors, see
[Create a custom theme](/help/en/guides/custom-theme).

## Marketplaces

On the **Marketplaces** page, a **Platform admin** decides in which teams the
editors may publish agents to the marketplace (see
[Agents](/help/en/features/agents#the-agents-marketplace)):

- a **Publishing** row: **Disabled** or **Enabled**, and how
  many agents a team may publish (5 unless changed). Every team follows it,
  including teams created later;
- per team, **Off**, **Default** or **On**. Its **Max agents** follows the
  default value; **Customize** gives it its own, with a way back to the default.

Turning publishing off for a team removes its published agents from the
marketplace; the confirmation states how many first. Lowering the max agents
keeps the agents already published but blocks new publications.

## The platform presentation template

On the **Features** page, the **Generate a presentation** row has a
**Platform settings** icon. A **Platform admin** or a **Feature manager**
chooses there the PowerPoint template of agents without one of their own (the
built-in template until changed):

- **Upload a .pptx template** — the file is read in the background. Until the
  reading succeeds, or if it fails, agents keep the previous template.
- **Use a vision model** — Knowledge Flow's configured model reads this
  template's slides when available. The switch applies at the next
  upload or **Run the analysis again**, and changes nothing for agents. It has
  no effect on the built-in template, which is already read.
- **Review slides** — rename a slide, change its kind or set it aside. The
  edits are saved when the review closes and apply to every agent using this
  template. A new reading of the same file keeps them; another file starts
  without edits. With no uploaded template, you edit the built-in template's
  slides the same way.
- **Resetting to the built-in template** — deletes the template and every edit,
  including edits to the built-in template, after a confirmation.
- **Upload a ZIP of images** - pictograms and pictures (JPEG, PNG, SVG, WebP,
  GIF; 64 MiB at most) that agents without a template of their own can place in
  their decks. When a vision model is available, each image is described
  automatically, so agents find it by what it shows, not only by its file name. Invalid files are ignored and listed; the
  previous library stays in use until the new one is ready, and removing it asks
  for a confirmation. An agent with its own ZIP uses its own images instead.
  The replacement has its own status and file report. Use **Discard the
  replacement ZIP** to keep the active library.

A change reaches every agent within a minute.

## Who opens functions to your team

Opening a function is the responsibility of a **Platform admin** or a **Feature
manager**, never of a team administrator. That is why a function can show as not
allowed in an agent's configuration: nobody in your team can open it, and the
request has to be addressed to the platform.

When a function an agent already uses is closed again, that agent is
**suspended** until it is restored.

## The Analytics page

Analytics and My usage are shown only when the deployment has an OpenSearch KPI
store. Without one, these pages are hidden for every role.

The **Analytics** page shows how the platform is used over a period you choose
(7 or 30 days, the last 3 or 12 months, a month or your own dates; the arrows move to
the previous or next period). Each figure is compared with the previous period
of the same length.

Its tabs: **Overview**, **Adoption** (who has access, who comes, who sends
messages, and whether newcomers come back), **Usage**, **Teams**, **Agents and
tools**, **Quality and cost** (failed answers, tokens, estimated cost in euros
and footprint) and **Technical** (storage, web research, instructions length).
Each indicator has a short explanation behind its info icon. Conversations,
messages, cost, tokens, footprint, visitors and active users also have a chart
icon that shows how they evolved over the period.

**Scope** narrows the page to a few teams, or comes back to **Whole platform**.
Some figures are not attached to a team and say so when teams are selected.

**User filter** limits every figure to people whose account attributes match
conditions, built like a platform access rule (for example "organisation
equals …"). Only the attributes the access rule records are offered, with
their last known value. Before you apply it, the filter shows how many people
match and how many are "without data": those who have not signed in since the
rule started using that attribute. A few configuration figures (agents
existing, team members, storage) are not filtered; the filter's info icon
lists them.

The **Days counted** button (gear icon) chooses whether weekends and French
public holidays count. By default they are left out of every figure and the
export; your choice is remembered.

**Export** downloads the current period and scope as a workbook, with
the same figures and explanations. It contains no names, emails or messages.

## Compliance export

In **Administration > Compliance**, choose a usage period and select
**Download ZIP export**. The period selector is shared with **Analytics**.
Choose **Last 12 completed months** for a historical export,
**Last completed month** for monthly reporting, or a month from the timeline.
To set your own period, enter a start date and an inclusive end date, then
select **Apply**. Select **Until now** to include usage through the download
time. Dates use the Europe/Paris time zone.

The ZIP contains three Excel workbooks with English column headers.

- The team inventory has one filterable row per collaborative team, with the
  team name first and one column per list. If Excel cannot fit the list in
  a cell or display the administrator contacts in alignment, the cell refers
  to **List details**, where the full list can be filtered by team.
  People with both administrator and editor roles appear
  in both columns and count as one team member. The other members column
  lists people who hold neither role.
- The assistant inventory has one filterable row per assistant, with its name
  first, its assigned capabilities, active catalog tools and period totals
  for conversations, turns, tokens and compute time. An active tool must be
  activated for the assistant and permitted for its team. The filename uses
  the configured plural name in lowercase, with `agents.xlsx` as the fallback
  for an incompatible filename.
- `usage.xlsx` has **Period** and **By month** worksheets, one row per assistant
  in each. **By month** has five columns per month, such as
  `2026-10 Tokens used` and `2026-10 Unique users`. An account counts once per
  assistant in each month it uses it. **Period** counts each account once per
  assistant across the full selected date range. **About** records the exact
  dates.

Names and email addresses come from the configured directory. Administrator
names and email addresses appear in adjacent columns in both inventories.
Blank usage cells indicate missing values or an unavailable usage read. Check
the source for each worksheet in **About**. Recent events can appear in one
worksheet first because the period total and monthly detail are read separately.
When the platform enforces relationship-based access control (ReBAC),
platform administrators and holders of the **Compliance officer** role
can download the export.

A platform administrator can grant and revoke **Compliance officer** in
**Administration > Platform roles**. This role gives access to the Compliance
page and its export.

## A team's analytics

A team's **Analytics** page (in its settings) shows a team **Admin** the same
analytics as the **Analytics** page, limited to their team: the same tabs
except **Technical**, the same periods and comparisons, costs in euros. There
is no scope choice: the page always shows the selected team. Figures that
only make sense across teams (active teams, share of team conversations, the
teams table) are left out; the **Teams** tab shows the team's members, how
many are active and their share.

**Export** downloads the workbook of that team only. It says nothing
about the platform's other teams.

The last tab, **My usage**, shows your own token usage, by agent and by
model, with its footprint and estimated cost. The team's Editors, Analysts and
Members see only this personal part, under the name **My usage** in the
team's settings, and in your personal space it comes with your skills.

## Two usage pages, not to be confused

- **Your team's usage** — the team's **Analytics** page, whose team part is for
  the team's **Admins**.
- **The platform's usage** — the console's **Analytics** page, across all users
  or the chosen teams. It requires the **Platform observer** role.
