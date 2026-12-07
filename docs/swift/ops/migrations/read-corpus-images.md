---
schema: 1
title: "Inspect standalone corpus images with read_image"
impact: none
configuration: none
configuration_reason: "The existing vision profile and document search settings apply to corpus image reads."
no_action_reason: "The runtime streams existing image documents through the existing authorized content endpoint. Libraries do not require re-ingestion."
---
## Applicability

Vision-enabled agent profiles with document search and access to a library containing JPEG or PNG images.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. Existing image documents can be read on demand.

## Validation

Start a conversation without attachments with a vision-enabled agent. Ask about a visual detail in a JPEG or PNG in a selected library. The trace shows document search followed by `read_image` and an answer based on the opened image.

## Rollback

Use the normal rollback procedure. This change introduces no data migration.

## Limitations

Corpus reads cover standalone JPEG and PNG documents up to 50 million pixels per image, with a 4 MiB corpus image budget per turn. Figures embedded in documents remain part of the parent image discovery feature.
