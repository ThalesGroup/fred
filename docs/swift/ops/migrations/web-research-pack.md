---
schema: 1
title: "Add a web research pack to the Simple agent form"
impact: none
configuration: none
configuration_reason: "The agent form uses the existing web research capability and its current deployment settings."
no_action_reason: "The new card selects the same capability already offered in Advanced, with the same stored selection."
---

## Applicability

Deployments upgrading the frontend.

## Prerequisites

For the validation below, use a space and agent template that offer web research.

## Configuration

Use the current web research configuration.

## Upgrade

Deploy the frontend through the normal upgrade procedure.

## Validation

Start creating an agent. In the Simple capabilities view, select **Search the
web** under **Data and knowledge**. Open Advanced and check that web research
is selected.

## Rollback

Roll back the frontend through the normal deployment procedure.

## Limitations

The pack follows the capabilities offered by the selected template.
