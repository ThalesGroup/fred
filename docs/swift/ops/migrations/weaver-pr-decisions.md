---
schema: 1
title: "Record architecture decisions in PRs during the Weaver transition"
impact: none
configuration: none
configuration_reason: "Only contributor instructions and the GitHub pull request template change."
no_action_reason: "The notes guide code review and porting without changing any deployed service or stored data."
---

## Applicability

Contributors opening pull requests during the Weaver transition.

## Prerequisites

No operator prerequisites.

## Configuration

No application or deployment settings change.

## Upgrade

No deployment action is required.

## Validation

Check that section 3 of the pull request template prompts authors for
architecture decisions and Weaver porting notes.

## Rollback

Revert the contributor guidance and template together.

## Limitations

GitHub does not update the descriptions of existing pull requests automatically.
