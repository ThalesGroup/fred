# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Offline transition from the three development databases to one SQLite file."""

from __future__ import annotations

import os
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

_LEGACY = (
    "control-plane/control_plane.sqlite3",
    "knowledge-flow/knowledge-flow.db",
    "fred-agents/runtime.sqlite3",
)


def _sources(root: Path) -> list[Path]:
    return [root / name for name in _LEGACY if (root / name).is_file()]


def check_local_database(path: Path) -> None:
    """Avoid silently opening an empty workspace when upgrading a checkout."""
    if (
        path == Path.home() / ".fred/fred.sqlite3"
        and not path.exists()
        and _sources(path.parent)
    ):
        raise RuntimeError(
            "Found legacy development databases. Stop all three services, back up "
            "~/.fred and run 'make db-merge-local' at the repository root."
        )


def _copy_schema(db: sqlite3.Connection, source: Path) -> None:
    db.execute("ATTACH DATABASE ? AS legacy", (source.as_uri() + "?mode=ro",))
    # Replay the stored definitions so older checkouts keep their exact Alembic
    # revisions. Copy data before triggers and indexes, entirely inside SQLite.
    with db:
        db.execute("BEGIN")
        for kind, name, ddl in db.execute(
            "SELECT type, name, sql FROM legacy.sqlite_schema "
            "WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' "
            "ORDER BY type != 'table', rowid"
        ):
            if db.execute(
                "SELECT 1 FROM main.sqlite_schema WHERE name = ? COLLATE NOCASE",
                (name,),
            ).fetchone():
                raise ValueError(f"Duplicate object {name} in {source.name}")
            db.execute(ddl)
            if kind == "table":
                table = '"' + name.replace('"', '""') + '"'
                db.execute(f"INSERT INTO main.{table} SELECT * FROM legacy.{table}")
        if db.execute(
            "SELECT 1 FROM legacy.sqlite_schema WHERE name='sqlite_sequence'"
        ).fetchone():
            db.execute(
                "DELETE FROM main.sqlite_sequence WHERE name IN (SELECT name FROM legacy.sqlite_sequence)"
            )
            db.execute(
                "INSERT INTO main.sqlite_sequence SELECT * FROM legacy.sqlite_sequence"
            )
    db.execute("DETACH DATABASE legacy")


def merge_local_databases(root: Path) -> Path:
    destination = root / "fred.sqlite3"
    if destination.exists():
        raise FileExistsError(f"Refusing to overwrite {destination}")
    sources = _sources(root)
    if not sources:
        raise ValueError(
            "No legacy databases found. Use 'make db-upgrade' for a fresh checkout."
        )
    with TemporaryDirectory(dir=root) as staging:
        scratch = Path(staging) / destination.name
        scratch.touch(mode=0o600)
        with closing(sqlite3.connect(scratch.as_uri(), uri=True)) as db:
            db.execute("PRAGMA foreign_keys=OFF")
            for source in sources:
                _copy_schema(db, source)
            if db.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                raise ValueError("SQLite integrity check failed")
            violation = db.execute("PRAGMA foreign_key_check").fetchone()
            if violation:
                child, row_id, parent, _ = violation
                raise ValueError(
                    f"SQLite foreign key check failed in {child} (rowid {row_id}), "
                    f"missing parent in {parent}. Check the legacy files before retrying."
                )
        # Publish only a complete file. An overlapping launch cannot be overwritten.
        os.link(scratch, destination)
    return destination


if __name__ == "__main__":
    try:
        print(
            f"Created {merge_local_databases(Path.home() / '.fred')}. Run 'make db-upgrade' next."
        )
    except (OSError, sqlite3.Error, ValueError) as error:
        raise SystemExit(str(error)) from error
