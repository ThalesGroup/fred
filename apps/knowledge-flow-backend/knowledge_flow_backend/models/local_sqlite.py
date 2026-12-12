# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Resolve Control Plane tables in a separate local SQLite file."""

from contextlib import closing
from pathlib import Path
from sqlite3 import OperationalError

from fred_core.sql import SchemaNotMigratedError
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine

from knowledge_flow_backend.common.structures import StorageConfig
from knowledge_flow_backend.models.table_ownership import OWNED_TABLES, REQUIRED_TABLES


def _separate_control_plane(storage: StorageConfig) -> Path | None:
    if not storage.postgres.sqlite_path or not storage.control_plane_sqlite_path:
        return None
    path = Path(storage.control_plane_sqlite_path).expanduser().absolute()
    return None if path == Path(storage.postgres.sqlite_path).expanduser().absolute() else path


def required_main_tables(storage: StorageConfig) -> frozenset[str]:
    # SQLAlchemy's default inspector only sees main. The connection hook
    # verifies the foreign tables before any attached connection can be used.
    return OWNED_TABLES if _separate_control_plane(storage) else REQUIRED_TABLES


def attach_control_plane(engine: AsyncEngine, storage: StorageConfig) -> None:
    path = _separate_control_plane(storage)
    if path is None:
        return
    uri = path.as_uri() + "?mode=rw"

    @event.listens_for(engine.sync_engine, "do_connect")
    def enable_uri(dialect, record, args, kwargs):
        # mode=rw prevents SQLite from creating an empty Control Plane file.
        kwargs["uri"] = True

    @event.listens_for(engine.sync_engine, "connect")
    def attach(connection, record):
        try:
            with closing(connection.cursor()) as cursor:
                try:
                    cursor.execute("ATTACH DATABASE ? AS control_plane", (uri,))
                except OperationalError:
                    raise SchemaNotMigratedError(
                        "Cannot open the local Control Plane database. Check storage.control_plane_sqlite_path and run make -C apps/control-plane-backend db-upgrade."
                    ) from None
                check_tables(cursor)
        except BaseException:
            connection.close()
            raise

    def check_tables(cursor):
        foreign = REQUIRED_TABLES - OWNED_TABLES
        # Unqualified queries resolve main first. A stale local copy
        # must never authorize a file copy or hide a live reference.
        cursor.execute("SELECT lower(name) FROM main.sqlite_master WHERE type IN ('table', 'view')")
        shadowed = foreign.intersection(name for (name,) in cursor.fetchall())
        if shadowed:
            raise SchemaNotMigratedError(f"Local Knowledge Flow tables shadow Control Plane tables: {sorted(shadowed)}. For a combined database omit storage.control_plane_sqlite_path.")
        cursor.execute("SELECT lower(name) FROM control_plane.sqlite_master WHERE type='table'")
        missing = foreign.difference(name for (name,) in cursor.fetchall())
        if missing:
            raise SchemaNotMigratedError(f"Missing Control Plane tables: {sorted(missing)}. Run make -C apps/control-plane-backend db-upgrade.")
