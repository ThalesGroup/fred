---
schema: 1
title: "Expose manual Weaver workflows in GitHub Actions"
impact: none
configuration: none
configuration_reason: "Only GitHub Actions forms and job conditions change. Deployment settings and secrets stay the same."
no_action_reason: "The workflow changes apply in GitHub and require no changes to running services or stored data."
---
## Applicability

Maintainers running checks or publishing development builds from the Actions tab.

## Prerequisites

Manual runs require write access to the repository.

## Configuration

GitHub reads the manual forms from the default branch and runs the workflow from
the selected ref. Keep the forms in sync with their Weaver counterparts.

## Upgrade

Deploy Fred normally. No additional operator action is required.

## Validation

Open Build and Push Docker Images in Actions and confirm that Run workflow offers
the weaver branch. To publish, select weaver, wait for the Docker run to succeed,
then select weaver in Package and push Helm Charts at the same commit.

## Rollback

Revert the workflow changes to restore the previous forms. No data rollback is required.

## Limitations

Selecting swift skips the new manual jobs. Its existing manual Docker check
still builds without publishing and ignores the Weaver-only Trivy option.
