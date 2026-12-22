# Demo provisioning fixture and dependent tests

These five JSON files are the checked-in demo input to `make bundle-demo`;
`skill_packs.json` adds the distributed skills to Acme from the English pack.
`prompt_packs.json` uses the same packager to add the four French Swift starter
prompts and their categories to Acme (four prompts total).
The generated ZIP is also used by specific integration and browser tests. Their
fixed user, space and request counts describe this fixture, not limits of the importer.
Other bundles are supported when they follow the provisioning contract.

Offline unit tests use synthetic declarations and temporary skill/prompt packs.
They do not read this fixture or depend on its accounts, roles or counts. The
packaging tests cover resource selection, paths with spaces, replacement of old
ZIP entries and preservation of a valid ZIP when an input is missing.

The people, spaces and roles are described once, with the rule each person
illustrates, in [Example people and spaces](../../../../../../docs/architecture/02-journeys.md#example-people-and-spaces).
Keep that roster and these files identical. The output is `target/acme.zip`:
seven accounts, one organization (Acme), two teams (Research, Bid), and no
precreated projects. Usernames follow `lastname.firstname`. Every account uses
the test password `Azerty123_`. No account has platform roles; the platform
administrator is bootstrapped separately. Personal spaces are created on demand.

Research is ready for the ArxivAI corpus. Bid is ready for the manual NOVA-DOC
journey: its three collaborators create their process and project through the UI.
The ZIP contains no documents or corpus data.

Import is additive: replay preserves existing identities and passwords and does
not delete old accounts or spaces. This roster describes a fresh installation;
importing it over an older demo does not rename or clean up that demo.

| Test | What it checks against the demo |
| --- | --- |
| `provisioning_prompts_preserve_edits_and_categories_on_replay` | Integration test in `tests/integration.rs`: preserves prompt edits and categories across repeated imports. |
| `real_keycloak_service_account_provisions_complete_bundle` | Integration test in `tests/integration.rs`: imports the real Make artifact through HTTP into disposable services and asserts identities, space roles and platform grants. |
| `provisioning_browser_journey` | Browser test in `tests/browser_provisioning.rs`: builds the demo ZIP and exercises provisioning, memberships and personal spaces through the UI. |

When changing this fixture's users, spaces or roles, update the example table
and review the dependent assertions. Update expectations only for the intended
fixture change; preserve the packaging, authorization and failure guarantees.
