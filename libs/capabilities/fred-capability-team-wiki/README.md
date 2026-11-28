# fred-capability-team-wiki

The `team_wiki` capability reads a space's shared knowledge and, in `read_write`
mode, proposes contributions through `RuntimeServices.team_wiki`. See the
[Wiki journey](../../../docs/architecture/05-documents.md#sharing-a-page-or-file-in-the-wiki)
for sharing and publication rules.

Installing this package registers the capability through the `fred.capabilities`
entry point. Use `make code-quality` for package checks and
`uv run pytest tests/test_team_wiki.py tests/test_registry.py` for its unit tests.
