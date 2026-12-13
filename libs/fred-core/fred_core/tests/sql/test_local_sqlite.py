# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from fred_core.sql.local_sqlite import check_local_database, merge_local_databases


def _create(path: Path, sql: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as db:
        db.executescript(sql)


def test_merge_keeps_history_stamps_and_triggers(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    root = tmp_path / ".fred"
    destination = root / "fred.sqlite3"
    check_local_database(destination)
    control = root / "control-plane/control_plane.sqlite3"
    knowledge = root / "knowledge-flow/knowledge-flow.db"
    runtime = root / "fred-agents/runtime.sqlite3"
    _create(
        control,
        "CREATE TABLE sessions (id INTEGER PRIMARY KEY); INSERT INTO sessions VALUES (1);",
    )
    _create(
        knowledge,
        "CREATE TABLE docs (id INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO docs VALUES (9); DELETE FROM docs;",
    )
    _create(
        runtime,
        """
        CREATE TABLE alembic_version_runtime (revision TEXT);
        INSERT INTO alembic_version_runtime VALUES ('v2');
        CREATE TABLE history (id INTEGER REFERENCES sessions(id), data BLOB);
        INSERT INTO history VALUES (1, X'00FF');
        CREATE INDEX ix_history ON history(id);
        CREATE TRIGGER notify AFTER INSERT ON history BEGIN
            UPDATE alembic_version_runtime SET revision='triggered';
        END;
    """,
    )
    originals = {path: path.read_bytes() for path in (control, knowledge, runtime)}
    with pytest.raises(RuntimeError, match="db-merge-local"):
        check_local_database(destination)
    check_local_database(tmp_path / "custom.sqlite3")
    assert merge_local_databases(root) == destination
    check_local_database(destination)
    assert destination.stat().st_mode & 0o077 == 0
    assert all(path.read_bytes() == data for path, data in originals.items())
    with pytest.raises(FileExistsError):
        merge_local_databases(root)
    with closing(sqlite3.connect(destination)) as db:
        assert db.execute(
            "SELECT data FROM sessions JOIN history USING (id)"
        ).fetchone() == (b"\x00\xff",)
        assert db.execute("INSERT INTO docs DEFAULT VALUES").lastrowid == 10
        assert db.execute("PRAGMA index_list(history)").fetchone()[1] == "ix_history"
        assert db.execute(
            "SELECT revision FROM alembic_version_runtime"
        ).fetchone() == ("v2",)
        db.execute("INSERT INTO history VALUES (1, NULL)")
        assert db.execute(
            "SELECT revision FROM alembic_version_runtime"
        ).fetchone() == ("triggered",)


def test_collision_does_not_publish_a_partial_database(tmp_path):
    with pytest.raises(ValueError, match="No legacy"):
        merge_local_databases(tmp_path)
    for path in (
        "control-plane/control_plane.sqlite3",
        "knowledge-flow/knowledge-flow.db",
    ):
        _create(tmp_path / path, "CREATE TABLE users (id INTEGER);")
    with pytest.raises(ValueError, match="Duplicate object"):
        merge_local_databases(tmp_path)
    assert not (tmp_path / "fred.sqlite3").exists()


def test_only_runtime_installed(tmp_path):
    _create(
        tmp_path / "fred-agents/runtime.sqlite3", "CREATE TABLE history (id INTEGER);"
    )
    with closing(sqlite3.connect(merge_local_databases(tmp_path))) as db:
        assert db.execute("SELECT * FROM history").fetchall() == []


def test_missing_parent_reports_the_relationship_without_publishing(tmp_path):
    _create(
        tmp_path / "knowledge-flow/knowledge-flow.db",
        """
        CREATE TABLE metadata (id INTEGER PRIMARY KEY);
        CREATE TABLE labels (doc INTEGER REFERENCES metadata(id));
        INSERT INTO labels VALUES (3);
        """,
    )
    with pytest.raises(ValueError, match="labels .*missing parent in metadata"):
        merge_local_databases(tmp_path)
    assert not (tmp_path / "fred.sqlite3").exists()
