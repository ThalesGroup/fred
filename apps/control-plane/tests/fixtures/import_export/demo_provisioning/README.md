# Demo provisioning fixture and dependent tests

These five JSON files are the checked-in demo input to `make bundle-demo`;
`skill_packs.json` adds the distributed skills to each organization,
from the English pack for Acme and the French pack for Globex.
`prompt_packs.json` uses the same packager to add the four French Swift starter
prompts and their categories to each organization (eight prompts total).
The generated ZIP is also used by specific integration and browser tests. Their
fixed user, space and request counts describe this fixture, not limits of the importer.
Other bundles are supported when they follow the provisioning contract.

Offline unit tests use synthetic declarations and temporary skill/prompt packs.
They do not read this fixture or depend on its accounts, roles or counts. The
packaging tests cover resource selection, paths with spaces, replacement of old
ZIP entries and preservation of a valid ZIP when an input is missing.

The people, spaces and roles are described once, with the rule each person
illustrates, in [Example people and spaces](../../../../../../docs/architecture/02-journeys.md#example-people-and-spaces).
Keep that roster and these files identical. The bundle contains 14 accounts,
two organizations (Acme, Globex), two teams (Research, Support) and one project
(Atlas, in Research). Every account uses the test password `Azerty123_`. No
personal space is created during import; the platform account is bootstrapped
separately.

The `lea.morel`, `elena.rossi` and `marta.silva` accounts have no platform roles
or space memberships. They prepare the manual Asteria Digital bid demo:
the operator creates the organization,
team and project through the UI after import. They are separate from Acme's `lea`
and `elena` accounts. Reimport preserves existing identities and passwords.

`boss` is a test convenience account, not a persona: it holds every role on every
space of both organizations plus all platform roles. Never use it to demonstrate or
test a rule.

| Test | What it checks against the demo |
| --- | --- |
| `provisioning_prompts_preserve_edits_and_categories_on_replay` | Integration test in `tests/integration.rs`: preserves prompt edits and categories across repeated imports. |
| `real_keycloak_service_account_provisions_complete_bundle` | Integration test in `tests/integration.rs`: imports the real Make artifact through HTTP into disposable services and asserts identities, space roles and platform grants. |
| `provisioning_browser_journey` | Browser test in `tests/browser_provisioning.rs`: builds the demo ZIP and exercises provisioning, memberships and personal spaces through the UI. |

When changing this fixture's users, spaces or roles, update the example table
and review the dependent assertions. Update expectations only for the intended
fixture change; preserve the packaging, authorization and failure guarantees.
