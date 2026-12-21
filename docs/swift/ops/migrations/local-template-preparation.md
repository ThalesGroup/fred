---
schema: 1
title: "Prepare PowerPoint and Word templates on a local workstation"
after: [shared-development-sqlite]
impact: minor
configuration: local
configuration_reason: "Development configuration.yaml enables the fred-agents preparation source and in-process Runtime hooks. Existing local templates may need re-upload. Production settings, Helm, API schemas and SQL schemas are unchanged."
---

## Applicability

For developers running Control Plane, fred-agents and Knowledge Flow on one
workstation. Shared deployments continue to use the
[Temporal preparation worker](reusable-capability-preparation.md).

## Prerequisites

Keep the original PPTX and DOCX files before upgrading. Back up the shared
development database and storage directories. Use one OS user and private
loopback services. Install LibreOffice for PowerPoint preview PDFs. Configure
a Knowledge Flow text model for Word and a vision model for optional PowerPoint
slide labelling.

## Configuration

Use the development `configuration.yaml` files. Control Plane and fred-agents
enable the scheduler with `backend: memory`. The fred-agents catalog source in
Control Plane uses `preparation_enabled: true` and `preparation_client_id: local-dev`.
The Runtime lists `ppt_builder` and `word_template` in
`preparation.enabled_capabilities`. Keep user security, M2M and ReBAC disabled
without a security profile. Use loopback URLs for all three APIs.

Knowledge Flow's development `chat_model` (Word) and `vision_model`
(PowerPoint) use `mistral-small-latest` at `https://api.mistral.ai/v1` through
the OpenAI-compatible client. These settings also apply to other local text
and vision tasks. The agent's chat catalog does not configure Knowledge Flow.
Set `OPENAI_API_KEY` for Knowledge Flow to a Mistral key. If set,
`KNOWLEDGE_FLOW_CHAT_API_KEY` and `KNOWLEDGE_FLOW_VISION_API_KEY` take
precedence for their respective roles. To keep another provider, configure
its model, endpoint and key together. Restart Knowledge Flow after changes.

## Upgrade

1. Complete the [shared SQLite upgrade](shared-development-sqlite.md) if needed.
   No further database migration is required.
2. Run `CONFIG_FILE=./config/configuration.yaml make run HOST=127.0.0.1` from
   the repository root. The three APIs handle local preparation.
3. For templates saved through the legacy readers, re-upload the original
   files in platform defaults and in each affected agent. Restore the order
   and labels of Word templates and check any PowerPoint pattern overrides.
   A saved file hash alone cannot reconstruct a shared preparation. Templates
   that already have current shared results need no re-upload.

## Validation

Save an agent with a PPTX and a library of two DOCX files. Check that the save
returns before analysis finishes, then check the PowerPoint layouts, preview
and Word library order. Copy the agent and check that its own preparations
succeed. For a platform template, check that a failed replacement leaves the
previous template active. Retry the candidate after correcting the cause.

## Rollback

Stop the services and restore the previous code and configuration together.
The legacy readers use their previous data. Keep originals for any templates
added since the upgrade. There is no schema change to reverse.

## Limitations

FastAPI runs the delivery in the Control Plane process. The Runtime performs
the analysis in its API process. SQL retains status and input references.
An interrupted job has no automatic replay. If the status remains pending or
running, reopen the preparation after its deadline (20 minutes for PowerPoint,
60 minutes for Word) and retry. A failed request can be retried immediately.
A subsequent preparation triggers bounded cleanup of eligible obsolete files.
Use Temporal for durable recovery and replicated services.
