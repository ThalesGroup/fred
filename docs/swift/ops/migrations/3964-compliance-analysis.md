---
schema: 1
title: "Review declared agent descriptions from Compliance"
impact: minor
configuration: none
configuration_reason: "The review uses the existing Temporal scheduler, Control Plane workload identity, and configured Runtime chat model."
---

Run the Control Plane Alembic upgrade and deploy the Runtime, Control Plane
API and Control Plane Temporal worker together. The Runtime must trust the
configured Control Plane service client. A deployment with no configured
Temporal scheduler can still download the Compliance workbooks.

Sign in as a Compliance officer and start each review from Administration.
Check that the latest report opens with its generation date and prompt
revision. Try a Lumi that declares candidate ranking and one with an empty
description. Verify the prompt editor saves a revision independently of the
platform-wide and creation assistant prompts.
