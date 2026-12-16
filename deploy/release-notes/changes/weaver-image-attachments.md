---
schema: 1
title: "Use attached images in agent turns and browse them in the conversation"
impact: none
configuration: none
configuration_reason: "The existing attachment pipeline, document access context and admitted model offer determine image availability and vision support."
no_action_reason: "Normal deployment provides the image artifacts and conversation UI; no separate image service, store or activation setting is required."
---
## Applicability

Fresh Weaver installations using conversation attachments with compatible ReAct,
Deep or Graph agents.

## Prerequisites

Deploy matching Control Plane, Knowledge Flow, worker, Agent Pod and frontend
versions. Image understanding requires an admitted model offer with vision support.

## Configuration

No additional configuration is required. Existing attachment controls and model
offers continue to govern availability; unsupported models retain descriptive
fallback behavior without an automatic model change.

## Upgrade

Use the normal deployment procedure. Ingestion publishes a bounded PNG or JPEG
preview inside the existing document generation. The original, derived artifact
and conversation references retain their existing ownership and deletion lifecycle.
No SQL migration or separate image catalogue is introduced. Upgrades from Swift
or earlier Weaver installations remain unsupported.

## Validation

Attach images, send a question and inspect the captured model call using a test
model. Verify that only submitted or explicitly selected images are included,
with at most five automatic images. A subsequent turn without image selection
must not automatically resend their pixels; an explicit request to read an older
image remains subject to document access and availability.

Open the chat gallery and file preview, navigate by keyboard, reload the history
and delete an attachment. Check that the saved name remains visible and that a
temporary network failure is not presented as deletion. Fork the conversation,
delete the origin and verify that available copied images use target references.

## Rollback

Use the normal application rollback procedure. No SQL migration is introduced;
existing document lifecycle operations own generated image artifacts.

## Limitations

Missing or unusable previews and models without vision use a descriptive fallback.
Authentication, authorization and cancellation errors remain errors. Pixel data
is transient model input; persisted conversation records retain file references.
Names that were never recorded before a file was deleted cannot be reconstructed.
Automated checks do not establish browser, live-model or deployed acceptance.
