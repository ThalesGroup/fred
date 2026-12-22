# Acme demo

These five JSON files are the checked-in demo input to `make bundle-demo`;
`skill_packs.json` adds the distributed skills to Acme from the English pack.
`prompt_packs.json` uses the same packager to add the four English starter
prompts and their categories to Acme (four prompts total).
This is user-facing demo data. Automated tests never read it or the generated
ZIP; they own independent synthetic inputs. See the
[validation boundaries](../../../../validation/README.md).

The people, spaces and roles are described once, with the rule each person
illustrates, in [Example people and spaces](../../../../docs/architecture/02-journeys.md#example-people-and-spaces).
Keep that roster and these files identical. The output is `target/acme.zip`:
four accounts, one organization (Acme), two teams (Bid, Cybersecurity), and no
precreated projects. Usernames follow `firstname.lastname`. Every account uses
the demo password `Azerty123_`. No account has platform roles; the platform
administrator (`admin`) is bootstrapped separately and is absent from the ZIP. Personal spaces are created on demand.

Alice configures Acme's models, agents and MCP connections. Léa leads Bid with
Elena and Marta; Marta is also the only member of Cybersecurity. Each owner has
explicit Editor and Analyst grants to prepare content and evaluations without
switching accounts. Bid's three collaborators create the NOVA-DOC process and
project through the UI.
The ZIP contains no documents or corpus data.

Import is additive: replay preserves existing identities and passwords and does
not delete old accounts or spaces. This roster describes a fresh installation;
importing it over an older demo does not rename or clean up that demo.

To add another organization demo, place its declarations in a sibling directory
under `demos/` and use the existing packager, for example from `apps/control-plane`:

```sh
make bundle-demo DEMO_PROVISIONING_FIXTURE_DIR=demos/example DEMO_BUNDLE_FILE=target/example.zip
```

Create that directory first with the same version-2 declaration format. No test
account, expected count or test fixture needs to change. Fred owns the source;
the deployment factory distributes the generated ZIP without modifying it.
