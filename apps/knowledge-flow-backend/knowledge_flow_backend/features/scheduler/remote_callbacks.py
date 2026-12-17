# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import asyncio
import logging
import tarfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID, uuid4

import anyio
from anyio.to_thread import run_sync
from fastapi import APIRouter, HTTPException, Request, Response

from knowledge_flow_backend.common.remote_extraction import RemoteExtractionConfig
from knowledge_flow_backend.core.stores.content.base_content_store import BaseContentStore
from knowledge_flow_backend.features.scheduler.remote_artifacts import read_artifacts
from knowledge_flow_backend.features.scheduler.remote_attempts import AttemptRejected, RemoteAttempts, ResultReservation
from knowledge_flow_backend.features.scheduler.remote_protocol import CALLBACK_PATH, CLAIM_HEADER, DIGEST_HEADER, RemoteFailure, TransferLimitError, now_utc, receive_file, result_key, valid_digest
from knowledge_flow_backend.features.scheduler.remote_tables import verify_spreadsheet_bundle

logger = logging.getLogger(__name__)


@contextmanager
def _callback_errors() -> Iterator[None]:
    try:
        yield
    except AttemptRejected as error:
        raise HTTPException(error.status, str(error)) from error
    except TransferLimitError as error:
        raise HTTPException(413, "Extraction artifact limit exceeded") from error
    except (ValueError, tarfile.TarError) as error:
        raise HTTPException(422, "Invalid extraction result") from error
    except TimeoutError as error:
        raise HTTPException(410, "Extraction attempt expired") from error


def _callback_identity(request: Request) -> tuple[str, str]:
    scheme, _, credential = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not credential or len(credential) > 128:
        raise HTTPException(401, "Missing extraction callback credential")
    try:
        claim = str(UUID(request.headers.get(CLAIM_HEADER, "")))
    except ValueError as error:
        raise HTTPException(400, "Invalid extraction claim") from error
    return credential, claim


def remote_callback_router(prefix: str, config: RemoteExtractionConfig, attempts: RemoteAttempts, storage: BaseContentStore, *, artifacts_prefix: str = "tabular/datasets") -> APIRouter:
    """Receive worker callbacks without exposing the base document or task APIs."""
    router = APIRouter(prefix=prefix + CALLBACK_PATH, include_in_schema=False)
    uploads = anyio.CapacityLimiter(4)

    @router.post("/{job_id}/{attempt}/claim", status_code=204)
    async def claim(job_id: UUID, attempt: int, request: Request) -> Response:
        with _callback_errors():
            await attempts.claim(str(job_id), attempt, *_callback_identity(request))
        return Response(status_code=204)

    @router.post("/{job_id}/{attempt}/heartbeat", status_code=204)
    async def heartbeat(job_id: UUID, attempt: int, request: Request) -> Response:
        with _callback_errors():
            await attempts.heartbeat(str(job_id), attempt, *_callback_identity(request))
        return Response(status_code=204)

    @router.post("/{job_id}/{attempt}/failure", status_code=204)
    async def failure(job_id: UUID, attempt: int, request: Request) -> Response:
        identity = _callback_identity(request)
        with _callback_errors():
            body = bytearray()
            async with asyncio.timeout(10):
                async for chunk in request.stream():
                    if len(body) + len(chunk) > 1024:
                        raise TransferLimitError("Failure report too large")
                    body.extend(chunk)
            failure = RemoteFailure.model_validate_json(body)
            await attempts.fail(str(job_id), attempt, *identity, failure.code)
        return Response(status_code=204)

    @router.put("/{job_id}/{attempt}/result", status_code=204)
    async def result(job_id: UUID, attempt: int, request: Request) -> Response:
        digest = request.headers.get(DIGEST_HEADER, "")
        identity = _callback_identity(request)
        if not valid_digest(digest):
            raise HTTPException(400, "Invalid result digest")
        with _callback_errors():
            reservation = await attempts.reserve_result(str(job_id), attempt, *identity, digest)
            if reservation is None:
                return Response(status_code=204)
            try:
                uploads.acquire_nowait()
            except anyio.WouldBlock as error:
                raise HTTPException(429, "Result upload capacity reached") from error
            try:
                async with asyncio.timeout((reservation.deadline - now_utc()).total_seconds()):
                    await _receive_result(job_id, attempt, request, identity, digest, reservation)
            finally:
                uploads.release()
        return Response(status_code=204)

    async def _receive_result(job_id: UUID, attempt: int, request: Request, identity: tuple[str, str], digest: str, reservation: ResultReservation) -> None:
        """Store the verified bundle before acknowledging the callback."""
        with TemporaryDirectory(prefix="fred-extraction-result-") as directory:
            packed = Path(directory) / "result.tar"
            if await receive_file(request, packed, limit=config.max_result_bytes) != digest:
                raise ValueError("Invalid extraction result checksum")

            def validate() -> None:
                verify_spreadsheet_bundle(
                    packed,
                    read_artifacts(packed, config),
                    artifacts_prefix,
                    document_uid=reservation.document_uid,
                    source_revision=reservation.source_revision,
                )

            await run_sync(validate)
            object_id = str(uuid4())
            key = result_key(str(job_id), attempt, object_id, digest)
            await run_sync(lambda: storage.put_file(key, packed, content_type="application/x-tar"))
            if not await attempts.accept_result(str(job_id), attempt, *identity, digest, object_id):
                try:
                    await run_sync(storage.delete_object, key)
                except Exception:
                    logger.warning("Could not remove duplicate result upload: job=%s", job_id, exc_info=True)

    return router


async def clean_remote_attempts(attempts: RemoteAttempts, storage: BaseContentStore) -> None:
    """Reclaim a bounded batch of expired result staging."""
    for row in await attempts.claim_cleanup():
        prefix = f"remote-extraction/{row.job_id}/"
        for remote_file in await asyncio.to_thread(storage.list_objects, prefix):
            suffix = remote_file.key.removeprefix(prefix)
            attempt, separator, _ = suffix.partition("/")
            if separator and attempt.isdecimal() and int(attempt) <= row.attempt:
                await asyncio.to_thread(storage.delete_object, remote_file.key)
        await attempts.finish_cleanup(row)


async def sweep_remote_attempts(attempts: RemoteAttempts, storage: BaseContentStore) -> None:
    """Run the bounded staging sweep and recover from transient store errors."""
    while True:
        try:
            await clean_remote_attempts(attempts, storage)
        except Exception:
            logger.exception("Could not clean up expired remote extraction artifacts")
        await asyncio.sleep(60)
