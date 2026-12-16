# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
import asyncio
from typing import cast
from unittest.mock import AsyncMock
from uuid import UUID

import httpx
import pytest
from fred_core.documents.image_preview import IMAGE_PREVIEW_MAX_BYTES
from fred_core.documents.selection import DocumentScope
from fred_core.documents.transport import DOCUMENT_CONTEXT_HEADER, DocumentAccessContext
from fred_core.kpi import BaseKPIWriter
from fred_runtime.common.kf_document_client import KfDocumentClient


class Stream(httpx.AsyncByteStream):
    def __init__(self, chunks, block=False):
        self.chunks, self.block, self.closed = chunks, block, False
        self.entered = asyncio.Event()

    async def __aiter__(self):
        self.entered.set()
        if self.block:
            await asyncio.Event().wait()
        for chunk in self.chunks:
            yield chunk

    async def aclose(self):
        self.closed = True


def client_response(chunks, headers=None, block=False):
    stream = Stream(chunks, block)
    response = httpx.Response(
        200,
        headers=headers or {"Content-Type": "image/png"},
        stream=stream,
        request=httpx.Request("GET", "http://kf/documents/id/image"),
    )
    client = KfDocumentClient.__new__(KfDocumentClient)
    client._request_with_token_refresh = AsyncMock(return_value=response)
    return client, stream


CONTEXT = DocumentAccessContext(
    space_id=UUID(int=1),
    authorized_space_ids=(),
    document_scope=DocumentScope.from_ids([], []),
)
PNG = b"\x89PNG\r\n\x1a\nimage"


@pytest.mark.asyncio
async def test_image_preview_stream_preserves_document_authority_and_closes():
    client, stream = client_response(
        [PNG], {"Content-Type": "image/png", "Content-Length": str(len(PNG))}
    )
    blob = await client.fetch_image_preview(document_uid="id", document_context=CONTEXT)
    assert (blob.bytes, blob.content_type, blob.filename, blob.size) == (
        PNG,
        "image/png",
        "image-preview.png",
        len(PNG),
    )
    args = cast(AsyncMock, client._request_with_token_refresh).call_args.kwargs
    assert args["headers"] == {DOCUMENT_CONTEXT_HEADER: CONTEXT.model_dump_json()}
    assert args["path"] == "/documents/id/image" and args["stream"] is True
    assert stream.closed


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "headers,chunks",
    [
        ({"Content-Type": "image/svg+xml"}, [PNG]),
        (
            {
                "Content-Type": "image/png",
                "Content-Length": str(IMAGE_PREVIEW_MAX_BYTES + 1),
            },
            [PNG],
        ),
        ({"Content-Type": "image/png"}, [PNG, b"x" * IMAGE_PREVIEW_MAX_BYTES]),
        ({"Content-Type": "image/png", "Content-Length": "100"}, [PNG]),
        ({"Content-Type": "image/png"}, [b"not an image"]),
    ],
)
async def test_invalid_images_close_stream(headers, chunks):
    client, stream = client_response(chunks, headers)
    with pytest.raises(ValueError):
        await client.fetch_image_preview(document_uid="id", document_context=CONTEXT)
    assert stream.closed


@pytest.mark.asyncio
async def test_cancelled_image_read_closes_response():
    client, stream = client_response([], block=True)
    task = asyncio.create_task(
        client.fetch_image_preview(document_uid="id", document_context=CONTEXT)
    )
    await stream.entered.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert stream.closed


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [404, 500, 302])
async def test_failed_streaming_response_is_closed_by_shared_request(status):
    from contextlib import nullcontext
    from types import SimpleNamespace
    from unittest.mock import Mock

    from fred_runtime.common.kf_base_client import KfBaseClient

    stream = Stream([])
    response = httpx.Response(
        status,
        stream=stream,
        request=httpx.Request("GET", "http://kf/documents/id/image"),
    )
    client = KfBaseClient.__new__(KfBaseClient)
    client._kpi = cast(
        BaseKPIWriter, SimpleNamespace(timer=Mock(return_value=nullcontext()))
    )
    client._kpi_dims = Mock(return_value={})
    client._kpi_actor = Mock(return_value=None)
    client.credential_provider = Mock(return_value=SimpleNamespace(delegated=False))
    client._execute_authenticated_request = AsyncMock(return_value=response)
    with pytest.raises(httpx.HTTPStatusError):
        await client._request_with_token_refresh(
            "GET", "/documents/id/image", phase_name="test", stream=True
        )
    assert stream.closed


@pytest.mark.asyncio
async def test_image_preview_deadline_closes_slow_stream(monkeypatch):
    client, stream = client_response([], block=True)
    timeout = asyncio.timeout
    monkeypatch.setattr(
        "fred_runtime.common.kf_document_client.asyncio.timeout",
        lambda _: timeout(0.01),
    )
    with pytest.raises(TimeoutError):
        await client.fetch_image_preview(document_uid="id", document_context=CONTEXT)
    assert stream.closed
