---
name: handoff
description: Prepare a concise handoff note so someone can resume the conversation's work in a new session.
license: MIT
metadata:
  fred-argument-hint: "[optional focus for the next session]"
  fred-disable-model-invocation: "true"
  author: Matt Pocock and Fred contributors
  upstream-revision: 4536c43243015826ff5a107fa6379f3f2419ae6c
---

# Handoff

Write one concise Markdown note for someone resuming the work in another
conversation. Use the user's language. If they give a focus with the command,
organize the note around it. Otherwise use the current goal. If context is
sparse, state what the recipient still needs to know.

- State the goal, desired outcome, and constraints to carry forward.
- Describe the current state, completed work and key decisions. Preserve the
  reasons that affect what to do next.
- Identify blockers, open questions and unverified claims. Give the first
  actionable next step and any checks to repeat. Date the note if the date
  is available and flag details that can go stale.
- Point to relevant, shareable sources or artifacts. Summarize only the context
  needed to use them. Note when the recipient needs the user to provide access
  or a file. Suggest relevant skills when useful.

Omit secrets, identifying personal data and private instructions. Return
the note directly in chat, ready to copy. Leave sharing and starting the next
conversation to the user.

See [attribution](NOTICE.md) and the [MIT license](LICENSE.txt).
