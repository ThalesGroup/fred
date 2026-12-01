# fred-capability-team-wiki

The `team_wiki` capability reads a space's shared knowledge and, in `read_write`
mode, proposes contributions through `RuntimeServices.team_wiki`. See the
[Wiki journey](../../../docs/architecture/05-documents.md#sharing-a-page-or-file-in-the-wiki)
for sharing and publication rules.

The independent `agent_notes` capability loads one published document of up to
4,000 Markdown characters into the instance's instructions each turn. Selecting it
is the opt-in; it needs no shared Wiki selection or additional configuration.
ReAct and Deep use the same middleware; Graph and inherited Deep subagents do not.
Drafts use the Wiki confirmation and editor review flow, with no model-side
publication. Failed loads stop the model call rather than dropping instructions.

Installing this package registers both capabilities through the `fred.capabilities`
entry point. Use `make code-quality` for package checks and
`uv run pytest tests/test_team_wiki.py tests/test_agent_notes.py tests/test_registry.py` for its unit tests.
