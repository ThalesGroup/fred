---
schema: 1
title: "Generation API selection for organization model catalogues"
impact: none
configuration: none
configuration_reason: "Catalogue defaults and model exceptions use the existing organization administration and provider credential configuration."
no_action_reason: "Normal Control Plane initialization applies migration 0020. Selecting a different generation API is optional."
---
## Applicability

Fresh Weaver installations with organization-managed model catalogues.

## Prerequisites

Use the normal Control Plane schema initialization and deploy the matching frontend.
Migration 0020 updates the organization model read view and adds the shared
connection projection.

## Configuration

Organization Owners can select Chat Completions or Responses for a catalogue
and set exceptions on individual generation models. New sources at the
official OpenAI API root suggest Responses.

## Upgrade

Use the normal Weaver deployment procedure. A catalogue already configured
with Chat Completions or Responses keeps its selection until an Owner changes it.

## Validation

Change a managed catalogue's generation API and verify the effective API in its
model list. Set an exception on a model and return it to the catalogue default.
Run a chat turn with that model on a provider that supports the selected API.

## Rollback

To undo a catalogue choice, set the previous API in the same form. Roll back
the application and database together using a matching backup. Preserve the
SQLx migration history.

## Limitations

Choose an API supported by the model's provider. Deployment configuration
continues to govern file-configured catalogues. Weaver supports fresh installs.
