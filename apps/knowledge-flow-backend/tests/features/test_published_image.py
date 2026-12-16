# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
import asyncio
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.testclient import TestClient
from fred_core.documents.access import PublishedArtifact
from fred_core.documents.image_preview import IMAGE_PREVIEW_MAX_BYTES
from fred_core.documents.selection import DocumentScope
from fred_core.documents.transport import DOCUMENT_CONTEXT_HEADER, DocumentAccessContext
from fred_core.security.delegation import AssertedUser
from fred_core.sql.bounded_work import BoundedSqlWork
from minio.error import S3Error

from knowledge_flow_backend.features.content import published_image as module

DOC = UUID(int=1)
PERSON = AssertedUser(uid="alice", client_id="pod", run_id="run", agent_id="agent")
ACCESS = DocumentAccessContext(space_id=UUID(int=2), authorized_space_ids=(), document_scope=DocumentScope.from_ids([], []), conversation_id=UUID(int=3), attachment_ids=(DOC,))
PNG = b"\x89PNG\r\n\x1a\nimage"


@pytest.fixture
def reader(monkeypatch):
    engine = MagicMock()
    storage = MagicMock()
    storage.read_bytes.return_value = PNG
    context = SimpleNamespace(get_pg_async_engine=lambda: engine, get_published_artifact_reader=lambda: storage)
    monkeypatch.setattr(module.ApplicationContext, "get_instance", lambda: context)
    scope = object()
    resolver = AsyncMock(return_value=scope)
    lookup = AsyncMock(return_value=PublishedArtifact("generation/", len(PNG), "a" * 64))
    monkeypatch.setattr(module, "resolve_scope", resolver)
    monkeypatch.setattr(module, "published_artifact", lookup)
    return SimpleNamespace(storage=storage, resolver=resolver, lookup=lookup, scope=scope, conn=engine.connect.return_value.__aenter__.return_value)


@pytest.mark.asyncio
async def test_image_read_uses_scope_and_verified_manifest(reader):
    response = await module.published_image(PERSON, str(DOC), ACCESS)
    assert response.body == PNG
    assert response.headers["content-type"] == "image/png"
    assert response.headers["content-length"] == str(len(PNG))
    assert response.headers["cache-control"] == "no-store"
    reader.resolver.assert_awaited_once_with(reader.conn, ACCESS, user_id=PERSON.uid)
    reader.lookup.assert_awaited_once_with(reader.conn, reader.scope, DOC, "image-preview.png")
    args = reader.storage.read_bytes.call_args.args
    assert args[0] == "generation/" and args[1].size == len(PNG) and args[1].sha256 == "a" * 64


@pytest.mark.asyncio
async def test_jpeg_is_resolved_only_by_fixed_manifest_names(reader):
    jpeg = b"\xff\xd8\xffimage"
    reader.lookup.side_effect = [None, PublishedArtifact("current/", len(jpeg), "b" * 64)]
    reader.storage.read_bytes.return_value = jpeg
    response = await module.published_image(PERSON, str(DOC), ACCESS)
    assert response.headers["content-type"] == "image/jpeg"
    assert reader.lookup.call_args.args[-1] == "image-preview.jpg"


@pytest.mark.asyncio
@pytest.mark.parametrize("size", [0, IMAGE_PREVIEW_MAX_BYTES + 1])
async def test_manifest_size_checked_before_object_allocation(reader, size):
    reader.lookup.return_value = PublishedArtifact("generation/", size, "a" * 64)
    with pytest.raises(HTTPException) as error:
        await module.published_image(PERSON, str(DOC), ACCESS)
    assert error.value.status_code == 502
    reader.storage.read_bytes.assert_not_called()


@pytest.mark.asyncio
async def test_missing_or_nonvisible_artifact_never_reads_objects(reader):
    reader.lookup.return_value = None
    with pytest.raises(HTTPException) as error:
        await module.published_image(PERSON, str(DOC), ACCESS)
    assert error.value.status_code == 404
    reader.storage.read_bytes.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure,expected", [(S3Error(response=None, code="NoSuchKey", message="missing", resource="", request_id="", host_id=""), 404), (RuntimeError("database unavailable"), None)])
async def test_only_absent_objects_become_not_found(reader, failure, expected):
    reader.storage.read_bytes.side_effect = failure
    with pytest.raises(HTTPException if expected else RuntimeError) as error:
        await module.published_image(PERSON, str(DOC), ACCESS)
    if expected:
        assert error.value.status_code == expected


@pytest.mark.asyncio
async def test_mislabeled_artifact_is_not_served(reader):
    reader.storage.read_bytes.return_value = b"<svg></svg>"
    with pytest.raises(HTTPException) as error:
        await module.published_image(PERSON, str(DOC), ACCESS)
    assert error.value.status_code == 502


def test_image_route_context_delegation_and_binary_openapi(monkeypatch):
    reader = AsyncMock(return_value=module.Response(PNG, media_type="image/png"))
    monkeypatch.setattr(module, "published_image", reader)
    app, router = FastAPI(), APIRouter(prefix="/knowledge-flow/v1")
    module.ImageController(router)
    app.include_router(router)
    app.dependency_overrides[module.delegated_person] = lambda: PERSON
    with TestClient(app) as client:
        path = f"/knowledge-flow/v1/documents/{DOC}/image"
        assert client.get(path).status_code == 403
        assert client.get(path, headers={DOCUMENT_CONTEXT_HEADER: "{}"}).status_code == 400
        response = client.get(path, headers={DOCUMENT_CONTEXT_HEADER: ACCESS.model_dump_json()})
    assert response.status_code == 200 and response.content == PNG
    reader.assert_awaited_once_with(PERSON, str(DOC), ACCESS)
    content = app.openapi()["paths"]["/knowledge-flow/v1/documents/{document_uid}/image"]["get"]["responses"]["200"]["content"]
    assert set(content) == {"image/png", "image/jpeg"}


@pytest.mark.asyncio
async def test_timed_out_image_io_retains_capacity_until_thread_finishes(reader):
    entered, finish = threading.Event(), threading.Event()

    def blocking(*_):
        entered.set()
        finish.wait(5)
        return PNG

    reader.storage.read_bytes.side_effect = blocking
    work = BoundedSqlWork(1)
    try:
        with pytest.raises(TimeoutError):
            await work.run(lambda: module.published_image(PERSON, str(DOC), ACCESS), timeout=0.05, finish_on_cancel=True)
        assert entered.is_set()
        with pytest.raises(TimeoutError, match="saturated"):
            await work.run(lambda: module.published_image(PERSON, str(DOC), ACCESS), timeout=1, finish_on_cancel=True)
    finally:
        finish.set()
        await asyncio.gather(*work._tasks)
    await asyncio.sleep(0)
    assert not work._tasks


@pytest.mark.asyncio
async def test_one_five_image_batch_uses_bounded_queue(monkeypatch):
    import httpx

    active, peak = 0, 0

    async def read(*_):
        nonlocal active, peak
        active += 1
        peak = max(active, peak)
        await asyncio.sleep(0.01)
        active -= 1
        return module.Response(PNG, media_type="image/png")

    monkeypatch.setattr(module, "published_image", read)
    app, router = FastAPI(), APIRouter()
    module.ImageController(router)
    app.include_router(router)
    app.dependency_overrides[module.delegated_person] = lambda: PERSON
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://kf") as client:
        responses = await asyncio.gather(*(client.get(f"/documents/{DOC}/image", headers={DOCUMENT_CONTEXT_HEADER: ACCESS.model_dump_json()}) for _ in range(5)))
    assert all(response.status_code == 200 for response in responses)
    assert peak == 4


@pytest.mark.asyncio
async def test_cancelled_image_io_retains_capacity_until_thread_finishes(reader):
    entered, finish = threading.Event(), threading.Event()

    def blocking(*_):
        entered.set()
        finish.wait(5)
        return PNG

    reader.storage.read_bytes.side_effect = blocking
    work = BoundedSqlWork(1)
    request = asyncio.create_task(work.run(lambda: module.published_image(PERSON, str(DOC), ACCESS), timeout=1, finish_on_cancel=True))
    try:
        await asyncio.to_thread(entered.wait, 1)
        assert entered.is_set()
        request.cancel()
        await asyncio.sleep(0)
        with pytest.raises(TimeoutError, match="saturated"):
            await work.run(lambda: module.published_image(PERSON, str(DOC), ACCESS), timeout=1, finish_on_cancel=True)
    finally:
        finish.set()
        with pytest.raises(asyncio.CancelledError):
            await request
    await asyncio.sleep(0)
    assert not work._tasks
