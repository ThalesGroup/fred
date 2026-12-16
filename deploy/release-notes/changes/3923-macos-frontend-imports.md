---
schema: 1
title: "Fix frontend module resolution on macOS"
impact: none
configuration: none
configuration_reason: "Only React component import statements change. No application or deployment configuration is modified."
no_action_reason: "The correction requires no database migration, data conversion or additional operator action."
---

## Applicability

Weaver frontend development on case-insensitive filesystems, particularly macOS.

## Prerequisites

Use the existing supported Node.js and npm versions required by the frontend.

## Configuration

No application, environment or Helm chart configuration changes are required.

## Upgrade

Use the corrected frontend source or deploy the updated frontend through the normal deployment procedure.

## Validation

Start the frontend using make run on macOS and verify that Vite resolves the PersonalUsage and TeamAnalytics components correctly.

Run the frontend regression tests and TypeScript type-check.

## Rollback

Use the normal frontend rollback procedure. No database or persistent data changes need to be reverted.

## Limitations

This correction addresses the identified module resolution collisions. It does not introduce broader macOS platform compatibility changes.
