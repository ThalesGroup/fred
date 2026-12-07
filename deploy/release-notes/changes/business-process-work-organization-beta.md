---
schema: 1
title: "Introduce the beta work organization capability"
impact: minor
configuration: none
configuration_reason: "The capability uses existing catalogue enablement, agent selection, Wiki, Resources and Control Plane settings; no new deployment setting is introduced."
---
## Applicability

Fresh Weaver installations evaluating document-grounded project organization.
The capability is marked Beta; this release does not certify the completeness
of an agent's interpretation of a business process.

## Prerequisites

Deploy matching Control Plane, frontend and Fred Agent Pod versions. Use the
normal PostgreSQL schema initialization hook. The schema includes migrations
0065 through 0067; never change SQLx checksums or reset shared data to install it.
As elsewhere in Weaver, upgrades from Swift or an older Weaver database are not
supported.

## Configuration

Use the existing capability catalogue to enable `business_process` and its Wiki
and document-reading dependencies, then select the organization pack on a ReAct
assistant. The Beta badge is a maturity indicator, not an authorization bypass
or an additional deployment flag.

## Upgrade

Install the matching components on a fresh Weaver database through the normal
deployment procedure. No new external service or Temporal workflow is required.
An Editor can confirm a proposed Wiki procedure in an existing project to adopt
its organization. Team publication produces a reusable definition instead.

## Validation

Check that the organization capability has a Beta badge in Simple and Advanced
agent editing. In a project, ask an equipped assistant to propose an organization
from supplied process documents, inspect its sources, and confirm the proposal.
Verify that the project link appears and displays the saved organization.

As an Editor, edit the source procedure and confirm the revision, then reset and
recreate the organization. Confirm that project documents, conversations and
existing Wiki content remain. Reset deliberately removes the organization, its
tracking state and its decisions; the UI requires explicit confirmation.

## Rollback

Disable the capability using existing governance controls to stop new agent
admissions, or roll back matching components against a compatible database
backup. Previously admitted turns retain their existing admission authority.
Do not roll back SQLx migrations in place. Disabling the capability does not
delete the project's saved content or organization.

## Limitations

One saved organization per project. Human publication, formal decisions and
reset retain existing authenticated permission checks. The model cannot confirm
those actions by generating approval text. Automatic workflow transitions,
business compliance certification and reliable use with every model are not
part of this beta. The product intent, current behavior and evaluation journey
are documented in the Control Plane README's work organization section.
