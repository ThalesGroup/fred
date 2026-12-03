---
schema: 1
title: "Prepare Fred v3.20.0 and cover reverted and dependency changes"
impact: none
configuration: none
configuration_reason: "Release documentation and synchronized Python package versions add no deployment settings."
no_action_reason: "The shared agent base image change was reverted. The KaTeX and lxml-html-clean dependency updates need no operator configuration or data migration."
covers: [b3d643beb6375c91037e11f35335dfa8a1d0296e, 27c626f8ce39f2466181fe2641c380c444ab8a1c, 3f837b307e90abf2d19f68ef080526029f2946d2, e03d3ec48cb364caf4a84ebca214355f3ad34a13]
---

## Applicability

All Fred v3.20.0 deployments. The shared agent base image proposal and its
revert cancel out. KaTeX 0.18.8 updates math rendering dependencies, and
lxml-html-clean 0.4.7 updates a web research dependency.

## Prerequisites

Use the published code and chart from the same release.

## Configuration

This preparation introduces no new deployment settings.

## Upgrade

Follow the upgrade procedures in this release guide.

## Validation

Confirm standard service startup. Render a formula in chat and, where web
research is enabled, fetch a public web page.

## Rollback

Use the rollback procedures for the affected features in this release guide.

## Limitations

Deployment-specific settings and activation steps remain in the relevant
feature procedures.
