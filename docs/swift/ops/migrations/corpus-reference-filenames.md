---
schema: 1
title: "Show uploaded filenames on corpus chat references"
impact: none
configuration: none
configuration_reason: "The frontend reads the filename and document metadata already included in search results."
no_action_reason: "Saved references use their existing metadata after the frontend upgrade."
---
## Applicability

Deployments that show corpus search results in chat.

## Prerequisites

The normal deployment prerequisites apply.

## Configuration

Citation cards use the existing document search configuration.

## Upgrade

Deploy the frontend normally.

## Validation

Search an uploaded document whose embedded title differs from its filename.
Check the filename and extension on its reference card and in the dialog
heading. The details show the distinct title and any recorded author, folder
paths, page or section.

## Rollback

Use the normal frontend rollback procedure.

## Limitations

References saved without a filename use their stored title.
