---
title: Teams and permissions
order: 50
description: Who may do what in a team, how you get in, and who creates teams.
icon: groups
---

# Teams and permissions

Every piece of content belongs to a team and is visible only to its members.
What you may do depends on your **role** in that team.

Your conversations are private: only you can read them, in every space.

## Member, plus three roles

Everyone in a team is a **Member**: they use the agents, read the team's files,
hold their own conversations (visible only to them) and can leave the team.

Three roles add to Member. They **stack**: one person can hold several, each
granted separately.

| Role        | Member, plus                                                   | Cannot, without another role                      |
| ----------- | -------------------------------------------------------------- | ------------------------------------------------- |
| **Editor**  | Create and edit agents, prompts and documents                  | Manage members or team settings                   |
| **Analyst** | Create and run evaluation campaigns, manage evaluation corpora | Touch the general corpus, members or settings     |
| **Owner**   | Manage members and their roles, the team's settings and policy | **Create or edit an agent, a prompt, a document** |

> **Owner and Editor are two distinct permissions, not two rungs.** Like every
> member, an Owner uses the team's agents and reads its documents; they change
> them only when they are also an Editor.

Receiving a role makes you a Member of the team. An Owner takes someone out of
the team with **Remove** in **Settings → Members**; to leave it yourself, choose
**Leave team** in that page's menu. The person then loses all their roles in
the team. A team always keeps **at least one Owner** —
removing the last one is refused.

The same holds in an organization: its Owner and its Admin are members of it
too.

The organization's **Owner** manages its members from the cog beside the
organization name, in **Members**. They can add anyone with an account on the
platform, give them roles or remove them from the organization. The **Admin**
and **Observer** roles are shown there but cannot be changed from this page.
A person who still holds roles in the organization's teams, or in their
personal space, must be removed from those first.

## Publishing agents

Every **Editor** can share the team's agents with the whole organization
through the agents marketplace. A team **Owner** may take an agent down from
the marketplace without being an Editor. How publishing works is explained on
the [Agents](/help/en/features/agents#the-agents-marketplace) page.

Publishing is **enabled for each team by the platform administrator**, who
also sets how many agents a team may publish. If the administrator turns it
off later, the team's published agents leave the marketplace.

## Getting into a team

The **marketplace** lists the teams visible in your organization. A **public**
team appears there and is joined in one click if it is open; otherwise a team
Owner has to add you or send you an invite link. A **private** team does not
appear at all, and is never joined alone: ask one of its members.

Note: a private team **cannot** be open to free joining. You get in when one of
its Owners adds you or sends you an invite link.

### Invite links

A team Owner can open **Settings → Members → Invite link** and turn on
**Enable invitation by link**. The team then has one link, shown in full with a
**Copy** button, to share however they like (chat, e-mail…). Opening it and
choosing **Join the team** makes you a **Member**; an Owner can then give you
other roles.

The link only works for people who already have access to the platform. It does
not give access to the platform itself: without that access, the link leads to
the page that explains how to request it.

Turning the switch off pauses the link: it stops working until the switch is
turned on again, with the same link. **Generate a new link** replaces it for
good: the previous link no longer works. Neither removes the people who already
joined.

## Who creates teams

Creating a team is an administration action: it requires the platform role
**Platform admin** or **Team manager**. These roles are granted and are not part
of an ordinary user's rights. If you need a team, ask your administrator for
one.

An important detail: **whoever creates a team does not become its
Owner.** The initial Owners are named explicitly at creation
time. The separation is deliberate: creating a team belongs to platform
administration, running one belongs to the team.

## The team description

Every team has a **description**: a few sentences stating what the team wants
to achieve with AI. It is required when the team is created (20 to 500
characters) and appears on the team's card in the marketplace, so that
everyone understands what the team is for.

A team **Owner** can rewrite it at any time in the team's **Settings**, but
cannot leave it empty.

A team created before descriptions became required shows "Description to be
completed by the team owner." until one is written. Its Owners see a
reminder on the team's home page and in its settings; the reminder disappears
as soon as the description is saved.

## The business context

An organization, a team and a project can each have a **context**: a text that
describes the space to the agents — its stakes, goals, constraints, vocabulary
and the rules to follow. Every agent used in the space receives it with each
message, without anyone having to repeat it.

Contexts add up. An agent used in a project receives the organization's
context, then the team's, then the project's: each one adds detail to the
broader ones, without relaxing their rules.

Only the space's **Owner** writes its context, in **Settings > Context**, up to
3,000 characters. Your personal space has a context too: you write it under its
gear, **Context**, and it stays private. Every member can read it in the conversation, through the
**Business context** button, guests included, and so can the members of the
spaces below it.

## Team settings

The **Settings** page gathers what governs the team. Access to each section
depends on your role.

- **Members** — add, remove, change roles, share invite links (**Owner**).
- **Settings** — the team's description, its marketplace visibility, how it is
  joined, and the **retention** period after which deleted conversations are
  permanently erased (**Owner**).
- **Context** — what the team's agents should know about it (**Owner**).
- **Models** — among the language models the platform opens to the team: which
  ones members can use, the default one, and whether reasoning starts on for
  each (**Owner**; Editors and Analysts can view it). The default model cannot
  be disabled. Disabling a model first shows the agents that recommended it:
  they then follow the team's default model. Conversations that were using it
  go back to the agent's recommended model. A model the platform newly opens
  arrives enabled.

## Team projects

A team can hold **projects**. The team's **Projects** entry shows the projects
visible to its members, plus those you already belong to. Open a project you
are a member of, or choose **Join** when it is open to every team member. Other
projects are joined by invitation.

The team's **Owner** creates a project with the **Create** button on this page.
In **Settings**, they give it a name, a description and, if they wish, an
avatar, a visibility, a joining mode and a retention period. In **Members**,
they pick its people among the team's members, who become members of the
project, and any roles they add, with at least one Owner. They are a member of
the project themselves only if they add themselves to the list.

A project's **Owner** sets it up from the project's settings gear, in
**Settings**: its name, description, avatar, the retention period for deleted
conversations, its visibility and how it is joined. For a project, the last two
address the team's members:

- **Visible to team members** — the project appears in the team's project list;
  **Hidden** — only its members see it.
- **Any team member can join** — a team member enters the project in one click,
  with the Member role; **By invitation** — the Owner adds members.

A hidden project cannot be joined freely, even when it is open.

A project's **Overview** has an **Activity** tab: its agents, documents,
recent Wiki pages, latest members to join and most active agents over 7, 30
or 90 days. Owners and Analysts also see the tokens used over the same period.
When the project follows a
process, the **Process** tab opens first.

Until a project sets its own retention period, it follows its team's, then the
platform's when the team has not set one.

## Evaluation application

Open the registered evaluator through the team's **Apps** entry. It is a
standalone application, not a team settings section. It must be deployed,
registered and enabled for your team; its access permissions still apply.
If it is unavailable, contact your administrator. See
[Evaluate an agent](/help/en/guides/evaluate-agents).

## Platform roles

Five roles exist outside teams. They carry cross-cutting responsibilities and
**give no access to a team's data**:

| Role                       | Responsibility                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| **Platform admin**         | Everything below, plus deleting a team, managing users, and rescuing a team left with no Owner |
| **Team manager**           | Creating teams and seeing the list of all teams                                                |
| **Feature manager**        | Opening or closing the functions available to each team                                        |
| **Platform prompt editor** | Editing the shared instructions added to every agent                                           |
| **Platform observer**      | Reading platform-wide usage indicators                                                         |

> **A platform role never replaces a team role.** A platform admin with no role
> in your team cannot touch its agents. And nobody, whatever their role, reads
> your conversations or reaches your personal space.

## How it is enforced

Every permission is a server-side record, checked **on every action** — not
merely hidden in the interface. Signing in proves who you are; it grants no role
by itself.

Missing a permission? See
[Common problems](/help/en/troubleshooting/common-problems).
