"""Adapter evidence, not an exception name, decides whether writes have settled."""

from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from fred_core.filesystem.gcs_filesystem import GcsFilesystem
from fred_core.filesystem.minio_filesystem import MinioFilesystem
from fred_runtime.conversation_filesystem import ConversationFilesystemService
from fred_runtime.runtime_support.session_fence import SessionFence
from fred_sdk.contracts.runtime import ConversationScratchpadStorageError
from google.api_core.exceptions import Forbidden
from minio.error import S3Error
from requests import Response
from urllib3 import HTTPResponse


def refused_storage(
    backend, stage, *, uncertain=False, require_erasure=True
) -> tuple[Any, Exception, MagicMock]:
    storage: Any = (MinioFilesystem if backend == "minio" else GcsFilesystem).__new__(
        MinioFilesystem if backend == "minio" else GcsFilesystem
    )
    storage.bucket_name, storage.prefix = "synthetic", None
    storage.require_erasure = require_erasure
    storage.client = MagicMock()
    error: Exception = TimeoutError("synthetic unknown outcome")
    if not uncertain:
        if backend == "minio":
            error = S3Error(
                HTTPResponse(status=403),
                "AccessDenied",
                "private",
                "private-key",
                "request",
                "host",
            )
        else:
            response = Response()
            response.status_code = 403
            error = Forbidden("private", response=response)
    if backend == "minio":
        listing = storage.client.list_objects
        upload = storage.client.put_object
    else:
        storage.base_prefix = ""
        storage.bucket = MagicMock()
        listing = storage.client.list_blobs
        upload = storage.bucket.blob.return_value.upload_from_string
    listing.return_value = [SimpleNamespace(name="root/", object_name="root/")]
    if stage == "mkdir":
        upload.side_effect = error
    elif stage == "write":
        upload.side_effect = [None, error]
    else:
        listing.side_effect = error  # No mutating SDK method has been invoked.
    return storage, error, upload


@pytest.mark.asyncio
@pytest.mark.parametrize("backend", ["minio", "gcs"])
@pytest.mark.parametrize("stage", ["mkdir", "write", "preflight"])
async def test_certain_refusal_releases_only_operation_not_its_manifest(
    backend, stage, monkeypatch
):
    storage, _, upload = refused_storage(backend, stage)
    fence = MagicMock(spec=SessionFence)
    fence.begin_filesystem_write = AsyncMock(return_value="operation")
    fence.end_filesystem_write = AsyncMock()
    namespace = ConversationFilesystemService(
        storage, "session", fence=fence
    ).scratchpad()
    # The quota recount precedes the durable intent; isolate the mutating sequence.
    monkeypatch.setattr(namespace, "_recount", AsyncMock(return_value={}))
    with pytest.raises(ConversationScratchpadStorageError):
        await namespace.write_text("note", "synthetic")
    fence.end_filesystem_write.assert_awaited_once_with("operation")
    assert upload.call_count == {"mkdir": 1, "write": 2, "preflight": 1}[stage]


@pytest.mark.asyncio
@pytest.mark.parametrize("backend", ["minio", "gcs"])
@pytest.mark.parametrize("stage", ["mkdir", "write"])
async def test_transport_uncertainty_never_acknowledges_operation(
    backend, stage, monkeypatch
):
    storage, _, _ = refused_storage(backend, stage, uncertain=True)
    fence = MagicMock(spec=SessionFence)
    fence.begin_filesystem_write = AsyncMock(return_value="operation")
    fence.end_filesystem_write = AsyncMock()
    namespace = ConversationFilesystemService(
        storage, "session", fence=fence
    ).scratchpad()
    monkeypatch.setattr(namespace, "_recount", AsyncMock(return_value={}))
    with pytest.raises(ConversationScratchpadStorageError):
        await namespace.write_text("note", "synthetic")
    fence.end_filesystem_write.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("backend", ["minio", "gcs"])
@pytest.mark.parametrize("size", [1, 9 * 1024 * 1024])
async def test_non_erasure_mode_preserves_provider_error(backend, size):
    storage, error, _ = refused_storage(backend, "mkdir", require_erasure=False)
    with pytest.raises(type(error)) as caught:
        await storage.write("root/file", b"x" * size)
    assert caught.value is error


@pytest.mark.asyncio
@pytest.mark.parametrize("backend", ["minio", "gcs"])
async def test_multipart_or_resumable_refusal_remains_ambiguous(backend):
    storage, error, _ = refused_storage(backend, "mkdir")
    with pytest.raises(type(error)) as caught:
        await storage.write("root/file", b"x" * (9 * 1024 * 1024))
    assert caught.value is error


@pytest.mark.asyncio
@pytest.mark.parametrize("backend", ["minio", "gcs"])
@pytest.mark.parametrize("status", [None, 408, 429, 500, 503])
async def test_response_without_definitive_refusal_stays_unknown(backend, status):
    storage, error, upload = refused_storage(backend, "mkdir")
    if backend == "minio":
        error = S3Error(
            cast(Any, None) if status is None else HTTPResponse(status=status),
            "AccessDenied",
            "private",
            "private",
            "request",
            "host",
        )
    else:
        response = None if status is None else Response()
        if response is not None:
            response.status_code = status
        error = Forbidden("private", response=response)
    upload.side_effect = error
    with pytest.raises(type(error)) as caught:
        await storage.mkdir("root")
    assert caught.value is error


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "backend,limit", [("minio", 5 * 1024 * 1024), ("gcs", 8 * 1024 * 1024)]
)
@pytest.mark.parametrize("growth", [0, 1])
async def test_single_request_threshold_matches_sdk_upload_boundary(
    backend, limit, growth
):
    from fred_core.filesystem.structures import FilesystemWriteSettledError

    storage, error, _ = refused_storage(backend, "mkdir")
    expected = type(error) if growth else FilesystemWriteSettledError
    with pytest.raises(expected):
        await storage.write("root/file", b"x" * (limit + growth))


@pytest.mark.asyncio
@pytest.mark.parametrize("code", ["RequestTimeout", "UnknownFailure"])
async def test_s3_error_status_alone_never_attests_completion(code):
    storage, _, upload = refused_storage("minio", "mkdir")
    error = S3Error(
        HTTPResponse(status=400), code, "private", "private", "request", "host"
    )
    upload.side_effect = error
    with pytest.raises(S3Error) as caught:
        await storage.mkdir("root")
    assert caught.value is error


@pytest.mark.asyncio
async def test_generic_gcs_error_does_not_attest_completion():
    from google.api_core.exceptions import GoogleAPICallError

    storage, _, upload = refused_storage("gcs", "mkdir")
    response = Response()
    response.status_code = 400
    error = GoogleAPICallError("private", response=response)
    upload.side_effect = error
    with pytest.raises(GoogleAPICallError) as caught:
        await storage.mkdir("root")
    assert caught.value is error
