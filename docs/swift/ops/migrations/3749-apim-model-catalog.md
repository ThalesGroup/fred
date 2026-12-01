---
schema: 1
title: "Refresh bundled APIM and public GPT-6 model catalog"
impact: none
configuration: local
configuration_reason: "The bundled Fred agents catalog changes its APIM profiles and reads three APIM identifiers from environment variables; deployments with an overridden catalog are unaffected."
no_action_reason: "Production catalogs are managed separately, so this change requires no release migration action. Local users of the bundled catalog may need to reassign retired profile selections."
---
## Applicability

Fred agents deployments using the bundled model catalog. Knowledge Flow can also
use the new Azure APIM environment references in its model configuration.

## Prerequisites

Confirm that the APIM product authorizes the selected deployments and that the pod
has its APIM subscription key and Azure AD client secret.
Inventory team chat defaults and agent instance recommendations that refer to
profiles removed from the bundled catalog.

## Configuration

Set `AZURE_TENANT_ID`, `AZURE_AD_CLIENT_ID`, and `AZURE_AD_CLIENT_SCOPE` to
the identifiers for the selected APIM product in Fred agents and Knowledge Flow
environments. Keep `AZURE_AD_CLIENT_SECRET` and
`AZURE_APIM_SUBSCRIPTION_KEY` available to both services. The local `.env`
templates list these variables; actual `.env` files remain untracked.

The bundled catalog replaces its old APIM GPT-4o entry with GPT-6 Sol,
GPT-6 Luna, Gemini 3.5 Flash, and GPT-6 Astra. Its public OpenAI profiles
are GPT-6 Luna, GPT-6.1 Terra, GPT-6.2 Sol, and GPT-6.2 Astra. Public OpenAI
profiles require a suitable `OPENAI_API_KEY`.

## Upgrade

Reassign stored team defaults and agent instance recommendations that use
retired profile IDs to profiles available in the new catalog before rollout.
Deploy the updated image and configuration together. Restart Fred agents pods
if the catalog is mounted through a ConfigMap `subPath`.

## Validation

List available chat profiles and confirm that the four APIM profiles appear
with `(APIM)` in their display names. Run one synthetic chat turn with an
authorized APIM profile. If Knowledge Flow uses Azure APIM, verify an embedding
and a chat request with its configured deployments. Check a team that
previously selected a retired profile and confirm that routing succeeds.

## Rollback

Restore the previous catalog and image, then restart affected pods. No data
migration is involved.

## Limitations

The bundled catalog does not change deployment owned model catalogs. A single
`OPENAI_API_KEY` is shared by the bundled Mistral discovery source and public
OpenAI profiles, so use separate pods when those sources require different keys.
