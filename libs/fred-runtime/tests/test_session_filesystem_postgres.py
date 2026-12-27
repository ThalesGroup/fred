# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Object operations use real PostgreSQL locks/FKs with deployment role limits."""

import asyncio

import pytest
from fred_runtime.conversation_filesystem import (
    _FILESYSTEM_WRITES,
    ConversationFilesystemService,
)
from fred_runtime.runtime_support.active_turn import ActiveTurnStore
from fred_runtime.runtime_support.session_fence import (
    SessionFence,
    SessionPurgedError,
    SessionWritesPending,
)
from fred_sdk.contracts.runtime import (
    ConversationScratchpadQuotaExceededError,
    ConversationScratchpadStorageError,
)
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from test_conversation_filesystem import _MemoryFilesystem
from test_session_ownership import OTHER, SESSION, _migrate
from test_session_ownership import database as database

pytestmark = [
    pytest.mark.integration,
    pytest.mark.integration_postgres,
    pytest.mark.asyncio,
]


async def _delete_root(cp):
    async with cp.begin() as conn:
        await conn.execute(
            text("DELETE FROM session_metadata WHERE session_id=:id"), {"id": SESSION}
        )


async def test_root_restricted_until_objects_are_erased_and_cannot_reopen(database):
    cp, runtime = database
    await _migrate(runtime)
    fence = SessionFence(runtime)
    token = await fence.begin_filesystem_write(SESSION)
    with pytest.raises(IntegrityError):
        await _delete_root(cp)
    await fence.end_filesystem_write(token)
    # No writer remains, but its content manifest still owns external files.
    with pytest.raises(IntegrityError):
        await _delete_root(cp)
    await fence.close(SESSION)
    await fence.acknowledge_purge(SESSION)
    with pytest.raises(SessionPurgedError):
        await SessionFence(runtime).begin_filesystem_write(SESSION)
    await _delete_root(cp)
    for _ in range(2):
        await SessionFence(runtime).close(SESSION)
        await SessionFence(runtime).acknowledge_purge(SESSION)
        with pytest.raises(IntegrityError):
            await SessionFence(runtime).begin_filesystem_write(SESSION)
    # A missing root for one conversation does not close its neighbour.
    other_token = await SessionFence(runtime).begin_filesystem_write(OTHER)
    await fence.end_filesystem_write(other_token)


async def test_cancelled_file_writer_blocks_purge_until_actual_completion(database):
    cp, runtime = database
    await _migrate(runtime)
    entered, release = asyncio.Event(), asyncio.Event()

    class SlowFilesystem(_MemoryFilesystem):
        async def write(self, path, data):
            entered.set()
            await release.wait()
            await super().write(path, data)

    fence = SessionFence(runtime)
    storage = SlowFilesystem()
    service = ConversationFilesystemService(storage, SESSION, fence=fence)
    writer = asyncio.create_task(service.scratchpad().write_text("note", "private"))
    await entered.wait()
    writer.cancel()
    with pytest.raises(asyncio.CancelledError):
        await writer
    # Another replica sees the committed intent after caller cancellation.
    with pytest.raises(SessionWritesPending):
        await SessionFence(runtime).close(SESSION)
    with pytest.raises(IntegrityError):
        await _delete_root(cp)
    release.set()
    await asyncio.gather(*tuple(_FILESYSTEM_WRITES))
    await fence.close(SESSION)
    await service.purge()
    await fence.acknowledge_purge(SESSION)
    await _delete_root(cp)
    assert storage.files == {}
    with pytest.raises(ConversationScratchpadStorageError):
        await service.namespace("deep", max_bytes=1024, max_files=10).write_bytes(
            "late.pptx", b"private"
        )
    await (
        ConversationFilesystemService(storage, OTHER, fence=fence)
        .namespace("deep", max_bytes=1024, max_files=10)
        .write_bytes("retained", b"other")
    )
    await service.purge()
    assert storage.files == {f"conversations/{OTHER}/deep/retained": b"other"}


async def test_uncertain_remote_result_survives_restart_and_never_expires(database):
    cp, runtime = database
    await _migrate(runtime)

    class UncertainFilesystem(_MemoryFilesystem):
        async def write(self, path, data):
            await super().write(path, data)
            raise TimeoutError("Remote result is unknown")

    storage = UncertainFilesystem()
    service = ConversationFilesystemService(
        storage, SESSION, fence=SessionFence(runtime)
    )
    with pytest.raises(ConversationScratchpadStorageError):
        await service.scratchpad().write_text("note", "private")
    # Dispose all pooled connections, as after runtime restart. No lease expires.
    await runtime.dispose()
    for _ in range(2):
        with pytest.raises(SessionWritesPending):
            await SessionFence(runtime).close(SESSION)
        with pytest.raises(IntegrityError):
            await _delete_root(cp)
    assert storage.files


@pytest.mark.parametrize("namespace_id", ("scratchpad", ".deep"))
async def test_turn_handoff_recounts_a_late_write_without_promising_strict_quota(
    database,
    namespace_id: str,
) -> None:
    cp, runtime = database
    await _migrate(runtime)
    entered, release = asyncio.Event(), asyncio.Event()

    class SlowFilesystem(_MemoryFilesystem):
        async def write(self, path: str, data: bytes | str) -> None:
            entered.set()
            await release.wait()
            await super().write(path, data)

    storage_a, storage_b = SlowFilesystem(), _MemoryFilesystem()
    storage_b.files = storage_a.files
    service_a = ConversationFilesystemService(
        storage_a, SESSION, fence=SessionFence(runtime)
    )
    service_b = ConversationFilesystemService(
        storage_b, SESSION, fence=SessionFence(runtime)
    )
    first = service_a.namespace(namespace_id, max_bytes=100, max_files=10)
    second = service_b.namespace(namespace_id, max_bytes=100, max_files=10)
    # Warm the second process before the first process changes storage.
    await second.write_text("seed", "")
    leases = ActiveTurnStore(runtime)
    first_turn = await leases.take(SESSION)
    assert first_turn is not None
    second_turn = None
    writer = asyncio.create_task(first.write_bytes("late", b"x" * 40))
    try:
        await asyncio.wait_for(entered.wait(), timeout=5)
        writer.cancel()
        with pytest.raises(asyncio.CancelledError):
            await writer
        await first_turn.release()
        second_turn = await leases.take(SESSION)
        assert second_turn is not None
        # The new lease does not wait for remote PUTs from the previous turn.
        await second.write_bytes("current", b"x" * 80)
        with pytest.raises(IntegrityError):
            await _delete_root(cp)
        release.set()
        await asyncio.gather(*tuple(_FILESYSTEM_WRITES))
        assert sum(map(len, storage_b.files.values())) == 120
        before = dict(storage_b.files)
        with pytest.raises(ConversationScratchpadQuotaExceededError) as error:
            await second.write_text("refused", "x")
        assert (error.value.resource, error.value.attempted) == ("bytes", 121)
        assert storage_b.files == before
        # Refusing a quota must not register an uncertain object operation.
        fence = SessionFence(runtime)
        await fence.close(SESSION)
        await service_b.purge()
        await fence.acknowledge_purge(SESSION)
        await _delete_root(cp)
    finally:
        release.set()
        await asyncio.gather(writer, return_exceptions=True)
        await asyncio.gather(*tuple(_FILESYSTEM_WRITES), return_exceptions=True)
        await first_turn.release()
        if second_turn is not None:
            await second_turn.release()


async def test_writer_and_close_serialize_at_first_operation(database):
    _, runtime = database
    await _migrate(runtime)
    first, second = SessionFence(runtime), SessionFence(runtime)
    results = await asyncio.gather(
        first.begin_filesystem_write(SESSION),
        second.close(SESSION),
        return_exceptions=True,
    )
    token, close = results
    if isinstance(token, str):
        assert isinstance(close, SessionWritesPending)
        await first.end_filesystem_write(token)
    else:
        assert isinstance(token, SessionPurgedError)
        assert close is None
    await second.close(SESSION)
    await second.acknowledge_purge(SESSION)
    with pytest.raises(SessionPurgedError):
        await first.begin_filesystem_write(SESSION)


async def test_conversion_keeps_tempfiles_owned_until_cleanup_even_if_caller_cancels(
    database, monkeypatch, tmp_path
):
    import tempfile
    import threading

    from fred_core.conversion import office_pdf

    cp, runtime = database
    await _migrate(runtime)
    entered, release = threading.Event(), threading.Event()
    paths = []

    def convert(source_path, **kwargs):
        assert kwargs["strict_cleanup"] is True
        paths.append(source_path)
        entered.set()
        assert release.wait(timeout=10)
        pdf = source_path.with_suffix(".pdf")
        pdf.write_bytes(b"private-pdf")
        return pdf

    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(office_pdf, "convert_office_file_to_pdf", convert)
    fence = SessionFence(runtime)
    service = ConversationFilesystemService(_MemoryFilesystem(), SESSION, fence=fence)
    caller = asyncio.create_task(
        service.convert_office_to_pdf(b"private-pptx", suffix=".pptx")
    )
    assert await asyncio.to_thread(entered.wait, 5)
    assert paths[0].read_bytes() == b"private-pptx"
    caller.cancel()
    with pytest.raises(asyncio.CancelledError):
        await caller
    with pytest.raises(SessionWritesPending):
        await SessionFence(runtime).close(SESSION)
    with pytest.raises(IntegrityError):
        await _delete_root(cp)
    release.set()
    await asyncio.gather(*tuple(_FILESYSTEM_WRITES))
    assert not paths[0].parent.exists()
    await fence.close(SESSION)
    await fence.acknowledge_purge(SESSION)
    await _delete_root(cp)
    with pytest.raises(IntegrityError):
        await service.convert_office_to_pdf(b"late-private", suffix=".pptx")
    assert len(paths) == 1


async def test_conversion_cleanup_failure_remains_pending(database, monkeypatch):
    from fred_core.conversion import office_pdf

    cp, runtime = database
    await _migrate(runtime)

    async def uncertain(*args, **kwargs):
        assert kwargs["strict_cleanup"] is True
        raise OSError("Temporary-file cleanup incomplete")

    monkeypatch.setattr(office_pdf, "convert_office_bytes_to_pdf", uncertain)
    service = ConversationFilesystemService(
        _MemoryFilesystem(), SESSION, fence=SessionFence(runtime)
    )
    with pytest.raises(OSError):
        await service.convert_office_to_pdf(b"private", suffix=".pptx")
    await runtime.dispose()
    with pytest.raises(SessionWritesPending):
        await SessionFence(runtime).close(SESSION)
    with pytest.raises(IntegrityError):
        await _delete_root(cp)


async def test_unattested_failure_before_put_still_blocks_erasure_after_restart(
    database,
):
    """The current fence cannot distinguish a failed mkdir from an uncertain PUT."""
    cp, runtime = database
    writes = []

    class RefusedDirectory(_MemoryFilesystem):
        async def mkdir(self, path):
            raise PermissionError("synthetic directory refusal")

        async def write(self, path, data):
            writes.append(path)
            await super().write(path, data)

    storage = RefusedDirectory()
    service = ConversationFilesystemService(
        storage, SESSION, fence=SessionFence(runtime)
    )
    with pytest.raises(ConversationScratchpadStorageError):
        await service.scratchpad().write_text("note", "synthetic")
    assert not writes and not storage.files
    await runtime.dispose()
    with pytest.raises(SessionWritesPending):
        await SessionFence(runtime).close(SESSION)
    with pytest.raises(IntegrityError):
        await _delete_root(cp)


@pytest.mark.parametrize("cancel_caller", [False, True])
async def test_settled_failure_preserves_partial_objects_until_purge(
    database, cancel_caller
):
    from fred_core.filesystem.structures import FilesystemWriteSettledError

    cp, runtime = database
    entered, finish = asyncio.Event(), asyncio.Event()

    class SettledFailure(_MemoryFilesystem):
        async def write(self, path, data):
            await super().write(path, data[:3])
            entered.set()
            await finish.wait()
            raise FilesystemWriteSettledError("synthetic completed failure")

    storage = SettledFailure()
    fence = SessionFence(runtime)
    service = ConversationFilesystemService(storage, SESSION, fence=fence)
    caller = asyncio.create_task(service.scratchpad().write_text("note", "synthetic"))
    await entered.wait()
    if cancel_caller:
        caller.cancel()
        with pytest.raises(asyncio.CancelledError):
            await caller
    with pytest.raises(SessionWritesPending):
        await SessionFence(runtime).close(SESSION)
    finish.set()
    await asyncio.gather(caller, *tuple(_FILESYSTEM_WRITES), return_exceptions=True)
    assert storage.files  # An acknowledged failure does not certify erasure.
    async with runtime.connect() as conn:
        assert (
            await conn.scalar(
                text("SELECT count(*) FROM runtime_session_file_write WHERE pending")
            )
            == 0
        )
        assert (
            await conn.scalar(
                text(
                    "SELECT count(*) FROM runtime_session_file_write WHERE NOT pending"
                )
            )
            == 1
        )
    with pytest.raises(IntegrityError):
        await _delete_root(cp)
    await fence.close(SESSION)
    await service.purge()
    await fence.acknowledge_purge(SESSION)
    await _delete_root(cp)
    assert storage.files == {}


async def test_real_s3_refusal_releases_intent_and_purge_preserves_neighbour(
    database, tmp_path
):
    """Real MinIO SDK against owned SeaweedFS S3, with real PostgreSQL fences."""
    import json
    import subprocess
    from uuid import uuid4

    from fred_core.filesystem.minio_filesystem import MinioFilesystem

    cp, runtime = database
    config = tmp_path / "s3.json"
    config.write_text(
        json.dumps(
            {
                "identities": [
                    {
                        "name": "owner",
                        "credentials": [
                            {
                                "accessKey": "fixture-owner",
                                "secretKey": "fixture-owner-secret",  # pragma: allowlist secret - disposable fixture
                            }
                        ],
                        "actions": ["Admin", "Read", "Write", "List", "Tagging"],
                    },
                    {
                        "name": "reader",
                        "credentials": [
                            {
                                "accessKey": "fixture-reader",
                                "secretKey": "fixture-reader-secret",  # pragma: allowlist secret - disposable fixture
                            }
                        ],
                        "actions": ["Read", "List"],
                    },
                ]
            }
        )
    )
    name = f"fred-fork1-s3-{uuid4().hex}"
    subprocess.run(
        [
            "docker",
            "run",
            "--pull=never",
            "-d",
            "--name",
            name,
            "-p",
            "127.0.0.1::8333",
            "--tmpfs",
            "/tmp:rw,size=256m",
            "-v",
            f"{tmp_path}:/fixture:ro",
            "chrislusf/seaweedfs:4.29",
            "server",
            "-s3",
            "-s3.config=/fixture/s3.json",
            "-dir=/tmp",
            "-volume.max=16",
        ],
        check=True,
        capture_output=True,
    )
    try:
        endpoint = (
            "http://"
            + subprocess.check_output(
                ["docker", "port", name, "8333/tcp"], text=True
            ).strip()
        )
        storage = None
        for _ in range(40):
            try:
                storage = await asyncio.to_thread(
                    MinioFilesystem,
                    endpoint,
                    "fixture-owner",
                    "fixture-owner-secret",
                    "fork-fixture",
                    False,
                    True,
                )
                break
            except Exception:
                await asyncio.sleep(0.25)
        assert storage is not None, "owned S3 fixture did not become ready"
        readonly = await asyncio.to_thread(
            MinioFilesystem,
            endpoint,
            "fixture-reader",
            "fixture-reader-secret",
            "fork-fixture",
            False,
            True,
        )
        fence = SessionFence(runtime)
        with pytest.raises(ConversationScratchpadStorageError):
            await (
                ConversationFilesystemService(readonly, SESSION, fence=fence)
                .scratchpad()
                .write_text("note", "synthetic")
            )
        async with runtime.connect() as conn:
            assert (
                await conn.scalar(
                    text(
                        "SELECT count(*) FROM runtime_session_file_write WHERE pending"
                    )
                )
                == 0
            )
        source = ConversationFilesystemService(storage, OTHER, fence=fence).scratchpad()
        await source.write_text("note", "retained fixture")
        target = ConversationFilesystemService(storage, SESSION, fence=fence)
        await target.scratchpad().write_bytes("copied", await source.read_bytes("note"))
        await fence.close(SESSION)
        await target.purge()
        await fence.acknowledge_purge(SESSION)
        await _delete_root(cp)
        assert await storage.list(f"conversations/{SESSION}") == []
        assert await source.read_text("note") == "retained fixture"
        with pytest.raises(ConversationScratchpadStorageError):
            await target.scratchpad().write_text("late", "must not return")
    finally:
        subprocess.run(["docker", "rm", "-f", name], check=True, capture_output=True)
