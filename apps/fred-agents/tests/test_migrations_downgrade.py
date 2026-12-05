from __future__ import annotations

import sqlite3
from pathlib import Path

from fred_runtime.__main__ import main


def _database_state(database_path: Path) -> tuple[set[str], set[str], str | None]:
    with sqlite3.connect(database_path) as connection:
        tables = {
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
        runtime_revisions = {
            row[0]
            for row in connection.execute(
                "SELECT version_num FROM alembic_version_runtime"
            )
        }
        capability_revision = connection.execute(
            "SELECT version_num FROM cap_writable_document_alembic_version"
        ).fetchone()
    return (
        tables,
        runtime_revisions,
        capability_revision[0] if capability_revision else None,
    )


def test_cli_downgrades_only_selected_tree(tmp_path: Path, monkeypatch) -> None:
    database_path = tmp_path / "migrations.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")

    assert main(["migrate"]) == 0
    tables, runtime_revisions, capability_revision = _database_state(database_path)
    assert "runtime_web_research_activity" in tables
    assert "runtime_turn_steering" not in tables
    assert "session_active_turn" in tables
    assert "runtime_web_research_settings" in tables
    assert "cap_writable_document_docs" in tables
    assert runtime_revisions == {"g3c4d5e6f7a8"}  # pragma: allowlist secret
    assert capability_revision == "w2r3i4t5a6b7"  # pragma: allowlist secret

    # The CLI requires a complete revision ID, never a relative downgrade.
    assert main(["downgrade", "runtime", "-1"]) == 2
    assert _database_state(database_path)[1] == runtime_revisions

    # Ownership migrations advance SQLite's revision without changing its schema.
    # PostgreSQL deliberately refuses these downgrades to preserve purge fencing.
    for target_revision in (
        "b8c9d0e1f2a3",  # pragma: allowlist secret
        "a7b8c9d0e1f2",  # pragma: allowlist secret
        "f6a7b8c9d0e1",  # pragma: allowlist secret
    ):
        assert main(["downgrade", "runtime", target_revision]) == 0
        tables, runtime_revisions, capability_revision = _database_state(database_path)
        assert "runtime_web_research_activity" in tables
        assert "runtime_turn_steering" in tables
        assert "session_active_turn" not in tables
        assert "cap_writable_document_docs" in tables
        # The incident branch remains above the shared ancestor a7b8c9d0e1f2.
        expected = {target_revision}
        if target_revision == "b8c9d0e1f2a3":  # pragma: allowlist secret
            expected.add("b34a0d59ef71")  # pragma: allowlist secret
        assert runtime_revisions == expected
        assert capability_revision == "w2r3i4t5a6b7"  # pragma: allowlist secret

    target_revision = "e5f6a7b8c9d0"  # pragma: allowlist secret
    assert main(["downgrade", "runtime", target_revision]) == 0
    tables, runtime_revisions, capability_revision = _database_state(database_path)
    assert "runtime_web_research_activity" in tables
    assert "runtime_turn_steering" not in tables
    assert "cap_writable_document_docs" in tables
    assert runtime_revisions == {target_revision}
    assert capability_revision == "w2r3i4t5a6b7"  # pragma: allowlist secret

    capability_target = "w1r2i3t4a5b6"  # pragma: allowlist secret
    assert main(["downgrade", "capability:writable_document", capability_target]) == 0
    tables, runtime_revisions, capability_revision = _database_state(database_path)
    assert "runtime_web_research_activity" in tables
    assert "runtime_turn_steering" not in tables
    assert "cap_writable_document_docs" in tables
    assert runtime_revisions == {target_revision}
    assert capability_revision == capability_target

    assert main(["downgrade", "capability:writable_document", "base"]) == 0
    tables, runtime_revisions, capability_revision = _database_state(database_path)
    assert "runtime_web_research_activity" in tables
    assert "runtime_turn_steering" not in tables
    assert "cap_writable_document_docs" not in tables
    assert runtime_revisions == {target_revision}
    assert capability_revision is None

    assert main(["migrate"]) == 0
    tables, runtime_revisions, capability_revision = _database_state(database_path)
    assert "runtime_web_research_activity" in tables
    assert "runtime_turn_steering" not in tables
    assert "session_active_turn" in tables
    assert "runtime_web_research_settings" in tables
    assert "cap_writable_document_docs" in tables
    assert runtime_revisions == {"g3c4d5e6f7a8"}  # pragma: allowlist secret
    assert capability_revision == "w2r3i4t5a6b7"  # pragma: allowlist secret
