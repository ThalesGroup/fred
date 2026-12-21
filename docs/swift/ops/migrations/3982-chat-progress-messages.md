---
schema: 1
title: "Show assistant progress messages between chat activity sections"
impact: none
configuration: local
configuration_reason: "The bundled apps/fred-agents/config/platform_prompt.json adds concise progress guidance. Production chart values and configuration keys are unchanged."
no_action_reason: "The existing runtime events and conversation history carry progress text. A normal runtime and frontend upgrade enables its display and search without changing stored data."
after: [group-chat-tool-attempts]
---
## Applicability

Deployments using the managed chat with ReAct or Deep agents.

## Prerequisites

Use the normal deployment prerequisites.

## Configuration

The default platform instructions encourage concise, conversational updates
about findings, decisions and the effect of user clarifications. Deployments
with custom platform instruction files can keep their existing file. The runtime recognizes genuine assistant preambles whenever they occur.

## Upgrade

Deploy the runtime and frontend normally. The existing thought event structure
and history channel stay compatible with older clients.

## Validation

Start a multi-step agent task. When an assistant progress message arrives before
a tool round, verify that the confirmed message appears above the compact activity
it closes. Confirm the completed activity title is short, with the tool count
and recorded duration beside it. Expand a section to inspect its individual
calls, action icons and outcomes. Verify that only the latest running tool
appears in the header and each active tool row has a wave in the expanded
list. Check that the wave continues between calls
and while an overlapping call is outstanding, then stops during reply prose
after the last result. On a section containing reasoning, open the brain icon on the right and check that all of its reasoning
appears in the right-hand panel with the associated tool rows, including retries
and late results. Confirm that the final answer stays visible while **Work
steps** folds the preceding activities and progress messages. Expand the steps
after reopening the conversation, and verify that conversation search reveals
the matching progress message. Clarify a requirement during a longer task and
verify that the agent acknowledges the change and explains its approach as it
continues working. Once the final reply is complete, a single Work steps disclosure
immediately above it should fold all work segments of the exchange, including
those preceding the clarification.
The clarification stays visible in the conversation.

When streamed text pauses for 1.5 seconds without an active tool, check for
**Thinking...** below it. On a provider that streams the presentation tool
name early, check that the pencil and **Preparing PowerPoint content** give
way to the real tool and leave no extra call in history. When a reply has both web and document
sources, the web links appear directly below it, before document cards and files.

## Rollback

Use the normal rollback procedure. Previous clients display the same recorded
progress text in their reasoning timeline, and prior runtimes ignore the new
presentation convention.

## Limitations

Earlier saved reasoning blocks cannot identify which text was originally a
user-facing preamble. Agents that emit no progress text keep the existing
activity behavior with the collapsed preview until the turn ends.

During a mixed-version rollout, an older frontend still displays new progress
blocks in the reasoning timeline. It opens a search hit for a progress message
at the conversation level until the frontend is upgraded.
