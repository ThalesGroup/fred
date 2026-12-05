# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Offline checks for acknowledgement recovery; SQL locking uses PostgreSQL tests."""

import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, MagicMock

import pytest
from asyncpg import exceptions as pg_errors
from fred_runtime.conversation_filesystem import (
    _FILESYSTEM_WRITES,
    ConversationFilesystemService,
)
from fred_runtime.runtime_support import session_fence
from fred_runtime.runtime_support.session_fence import SessionFence
from fred_sdk.contracts.runtime import ConversationScratchpadStorageError
from sqlalchemy.dialects.postgresql.asyncpg import AsyncAdapt_asyncpg_dbapi
from sqlalchemy.exc import DBAPIError, OperationalError, ProgrammingError
from sqlalchemy.exc import TimeoutError as SQLAlchemyTimeoutError
from test_conversation_filesystem import _MemoryFilesystem


def _asyncpg_dbapi_error(error_type, *, pgcode_only=False):
    error = error_type("Database response")
    original = AsyncAdapt_asyncpg_dbapi.Error(str(error), error)
    if pgcode_only:
        original.sqlstate = None
    return DBAPIError(None, None, original, connection_invalidated=False)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_stage", ("execute", "commit_reply"))
@pytest.mark.parametrize("cancel_caller", (False, True))
async def test_completed_write_retries_only_acknowledgement_until_sql_recovers(
    monkeypatch, caplog, failure_stage, cancel_caller
):
    pending = {"operation"}
    attempts, active_transactions = 0, 0
    delays = []
    retrying, recover = asyncio.Event(), asyncio.Event()
    unavailable = OperationalError(None, None, OSError("private connection details"))

    @asynccontextmanager
    async def transaction():
        nonlocal attempts, active_transactions
        attempts += 1
        active_transactions += 1
        conn = MagicMock()
        conn.execute = AsyncMock()
        if failure_stage == "execute" and attempts <= 7:
            conn.execute.side_effect = unavailable
        try:
            yield conn
            pending.discard("operation")
            if failure_stage == "commit_reply" and attempts <= 7:
                raise unavailable
        finally:
            active_transactions -= 1

    async def sleep(delay):
        assert active_transactions == 0
        delays.append(delay)
        retrying.set()
        await recover.wait()

    engine = MagicMock()
    engine.begin = transaction
    fence = SessionFence(engine)
    admitted = AsyncMock(return_value="operation")
    monkeypatch.setattr(fence, "begin_filesystem_write", admitted)
    monkeypatch.setattr(session_fence.asyncio, "sleep", sleep)
    storage = _MemoryFilesystem()
    write = AsyncMock(wraps=storage.write)
    monkeypatch.setattr(storage, "write", write)
    service = ConversationFilesystemService(storage, "conversation-a", fence=fence)
    caller = asyncio.create_task(service.scratchpad().write_text("note", "private"))
    try:
        await asyncio.wait_for(retrying.wait(), timeout=5)
        assert pending == ({"operation"} if failure_stage == "execute" else set())
        assert storage.files == {
            "conversations/conversation-a/scratchpad/note": b"private"
        }
        if cancel_caller:
            caller.cancel()
            with pytest.raises(asyncio.CancelledError):
                await caller
        assert _FILESYSTEM_WRITES  # The known success is still held by its task.
        recover.set()
        await asyncio.wait_for(asyncio.gather(*tuple(_FILESYSTEM_WRITES)), timeout=5)
        if not cancel_caller:
            await caller
        assert not pending
        assert attempts == 8
        assert delays == [0.5, 1, 2, 4, 8, 10, 10]
        write.assert_awaited_once()
        admitted.assert_awaited_once()
        assert sum("will retry" in record.message for record in caplog.records) == 1
        assert "private connection details" not in caplog.text
    finally:
        recover.set()
        await asyncio.gather(caller, *tuple(_FILESYSTEM_WRITES), return_exceptions=True)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    (
        OSError("Connection refused"),
        SQLAlchemyTimeoutError("Pool unavailable"),
        DBAPIError(None, None, Exception("Disconnected"), connection_invalidated=True),
        _asyncpg_dbapi_error(pg_errors.CannotConnectNowError),
        _asyncpg_dbapi_error(pg_errors.TooManyConnectionsError),
        _asyncpg_dbapi_error(pg_errors.AdminShutdownError),
        _asyncpg_dbapi_error(pg_errors.CrashShutdownError),
        _asyncpg_dbapi_error(pg_errors.SerializationError),
        _asyncpg_dbapi_error(pg_errors.DeadlockDetectedError),
        _asyncpg_dbapi_error(pg_errors.CannotConnectNowError, pgcode_only=True),
    ),
)
async def test_acknowledgement_recovers_connection_and_pool_failures(
    monkeypatch, error
):
    engine = MagicMock()
    # Each successful transaction exposes an async SQL connection.
    connection = MagicMock()
    connection.execute = AsyncMock()
    transaction = MagicMock()
    transaction.__aenter__ = AsyncMock(return_value=connection)
    transaction.__aexit__ = AsyncMock(return_value=False)
    engine.begin.side_effect = [error, transaction]
    sleep = AsyncMock()
    monkeypatch.setattr(session_fence.asyncio, "sleep", sleep)

    await SessionFence(engine).end_filesystem_write("operation")

    assert engine.begin.call_count == 2
    sleep.assert_awaited_once_with(0.5)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    (
        ProgrammingError(None, None, Exception("Invalid SQL")),
        _asyncpg_dbapi_error(pg_errors.UndefinedTableError),
        _asyncpg_dbapi_error(pg_errors.InvalidPasswordError),
        _asyncpg_dbapi_error(pg_errors.PostgresError),
        TypeError("Bug"),
        asyncio.CancelledError(),
    ),
)
async def test_acknowledgement_does_not_retry_programming_errors_or_cancellation(
    monkeypatch, error
):
    engine = MagicMock()
    engine.begin.side_effect = error
    sleep = AsyncMock()
    monkeypatch.setattr(session_fence.asyncio, "sleep", sleep)

    with pytest.raises(type(error)):
        await SessionFence(engine).end_filesystem_write("operation")

    assert engine.begin.call_count == 1
    sleep.assert_not_awaited()


@pytest.mark.asyncio
async def test_uncertain_object_write_never_starts_acknowledgement(monkeypatch):
    storage = _MemoryFilesystem()
    original_write = storage.write

    async def uncertain_write(path, data):
        await original_write(path, data)
        raise TimeoutError("Remote completion is unknown")

    monkeypatch.setattr(storage, "write", uncertain_write)
    fence = MagicMock(spec=SessionFence)
    fence.begin_filesystem_write = AsyncMock(return_value="operation")
    fence.end_filesystem_write = AsyncMock()
    service = ConversationFilesystemService(storage, "conversation-a", fence=fence)

    with pytest.raises(ConversationScratchpadStorageError):
        await service.scratchpad().write_text("note", "private")

    assert storage.files
    fence.begin_filesystem_write.assert_awaited_once()
    fence.end_filesystem_write.assert_not_awaited()
