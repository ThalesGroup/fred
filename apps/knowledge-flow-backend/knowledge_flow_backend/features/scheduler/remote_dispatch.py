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
import secrets
from datetime import timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING
from uuid import NAMESPACE_URL, uuid5

import httpx2
from fred_core.documents.document_structures import DocumentMetadata
from fred_core.tasks.models import IngestionProcessingProfile
from temporalio import activity
from temporalio.exceptions import ApplicationError

from knowledge_flow_backend.common.remote_extraction import RemoteExtractionConfig, extraction_ssl_context, extraction_token
from knowledge_flow_backend.features.scheduler.activity_utils import await_with_heartbeat, to_thread_with_heartbeat
from knowledge_flow_backend.features.scheduler.remote_artifacts import restore_bundle
from knowledge_flow_backend.features.scheduler.remote_attempts import AttemptRejected, RemoteAttempts
from knowledge_flow_backend.features.scheduler.remote_protocol import (
    CALLBACK_CREDENTIAL_HEADER,
    EXTRACT_PATH,
    JOB_HEADER,
    PERMANENT_FAILURES,
    RemoteJob,
    file_body,
    file_digest,
    now_utc,
    result_key,
)

if TYPE_CHECKING:
    from knowledge_flow_backend.application_context import ApplicationContext

logger = logging.getLogger(__name__)


class RemoteExtractionDispatcher:
    """Dispatch an existing Temporal activity to a worker URL and accept its result."""

    def __init__(self, config: RemoteExtractionConfig, context: "ApplicationContext") -> None:
        self.config = config
        self.context = context
        self.attempts = RemoteAttempts(context.get_pg_async_engine())
        self.clients: dict[IngestionProcessingProfile, httpx2.AsyncClient] = {}

    async def close(self) -> None:
        """Close the per-profile connection pools on worker shutdown."""
        for client in self.clients.values():
            await client.aclose()

    def _client(self, profile: IngestionProcessingProfile) -> httpx2.AsyncClient:
        client = self.clients.get(profile)
        if client is None:
            endpoint = self.config.profiles[profile]
            client = httpx2.AsyncClient(verify=extraction_ssl_context(endpoint.ca_file), timeout=httpx2.Timeout(30, connect=5), trust_env=False)
            self.clients[profile] = client
        return client

    async def _send(self, job: RemoteJob, input_path: Path, credential: str) -> None:
        endpoint = self.config.profiles[job.profile]
        client = self._client(job.profile)
        headers = {
            "Authorization": f"Bearer {extraction_token(endpoint.token_env)}",
            "Content-Type": "application/octet-stream",
            "Content-Length": str(job.size),
            JOB_HEADER: job.header(),
            CALLBACK_CREDENTIAL_HEADER: credential,
        }
        url = str(endpoint.url).rstrip("/") + EXTRACT_PATH
        last_error: Exception | None = None
        failures = 0
        while failures < 3:
            response_status: int | None = None
            try:
                # The worker may have accepted the job before the response was lost.
                async with client.stream("POST", url, headers=headers, content=file_body(input_path)) as response:
                    response_status = response.status_code
                    if response.status_code == 202:
                        return
                    if 400 <= response.status_code < 500 and response.status_code not in {408, 429}:
                        raise ApplicationError(f"Remote extraction worker declined {job.profile} (HTTP {response.status_code})", non_retryable=True)
                    last_error = RuntimeError(f"HTTP {response.status_code}")
            except httpx2.RequestError as error:
                last_error = error
            row = await self.attempts.read(str(job.job_id))
            if row and row.attempt == job.attempt and row.claim_id:
                return
            if response_status == 429:
                # Remote slots may be shared by several base replicas.
                await asyncio.sleep(2)
            else:
                failures += 1
                await asyncio.sleep(failures)
        raise ApplicationError(f"Could not dispatch {job.profile} remote extraction: {last_error}") from last_error

    async def _wait(self, job: RemoteJob, input_path: Path, credential: str) -> tuple[int, str, str]:
        row = await self.attempts.begin(job, credential)
        if row.result_sha256 and row.result_object_id:
            return row.attempt, row.result_object_id, row.result_sha256
        await self._send(job, input_path, credential)
        while True:
            row = await self.attempts.read(str(job.job_id))
            if row is None or row.cancelled:
                raise ApplicationError("Remote extraction attempt is no longer active")
            if row.attempt != job.attempt:
                raise ApplicationError("Remote extraction attempt was superseded")
            if row.result_sha256 and row.result_object_id:
                return row.attempt, row.result_object_id, row.result_sha256
            if row.failure:
                raise ApplicationError(f"Remote extraction failed: {row.failure}", type="RemoteExtractionError", non_retryable=row.failure in PERMANENT_FAILURES)
            if row.lease_until.replace(tzinfo=timezone.utc) <= now_utc():
                raise ApplicationError("Remote extraction worker stopped reporting liveness")
            await asyncio.sleep(2)

    async def extract(self, *, input_path: Path, output_dir: Path, metadata: DocumentMetadata, profile: IngestionProcessingProfile, budget_seconds: float) -> str:
        """Resolve one attempt and restore its result for the existing publication step."""
        info = activity.info()
        job_id = uuid5(NAMESPACE_URL, f"fred-remote-extraction/{info.namespace}/{info.workflow_id}/{info.workflow_run_id}/{info.activity_id}")
        details = {"stage": "remote_extraction", "document_uid": metadata.document_uid}
        credential = secrets.token_urlsafe(32)
        deadline = now_utc() + timedelta(seconds=budget_seconds)
        try:
            async with asyncio.timeout(budget_seconds):
                size = input_path.stat().st_size
                if size > self.config.max_input_bytes:
                    raise ApplicationError("Input is too large for remote extraction", non_retryable=True)
                digest = await to_thread_with_heartbeat(file_digest, input_path, heartbeat_details=details, drain_on_cancel=True)
                if metadata.file.sha256 and metadata.file.sha256 != digest:
                    raise ApplicationError("Document source changed before remote extraction", non_retryable=True)
                job = RemoteJob(
                    job_id=job_id,
                    attempt=info.attempt,
                    profile=profile,
                    document_uid=metadata.document_uid,
                    filename=input_path.name,
                    mime_type=metadata.file.mime_type,
                    size=size,
                    sha256=digest,
                    deadline=deadline,
                    callback_url=str(self.config.callback_url).rstrip("/"),
                )
                attempt, object_id, result = await await_with_heartbeat(self._wait(job, input_path, credential), heartbeat_details=details)
                current = await self.context.get_metadata_store().get_metadata_by_uid(metadata.document_uid)
                if current is None or (current.file.sha256 and current.file.sha256 != digest):
                    raise ApplicationError("Document source is no longer current", non_retryable=True)
                storage = self.context.get_content_store()
                with TemporaryDirectory(prefix="fred-extraction-restore-") as directory:
                    key = result_key(str(job_id), attempt, object_id, result)

                    def restore() -> None:
                        restore_bundle(
                            storage.get_object_stream(key),
                            Path(directory) / "result.tar",
                            digest=result,
                            limits=self.config,
                            output_dir=output_dir,
                        )

                    await to_thread_with_heartbeat(restore, heartbeat_details=details, drain_on_cancel=True)
                return digest
        except AttemptRejected as error:
            raise ApplicationError(str(error), non_retryable=error.status == 422) from error
        except TimeoutError as error:
            raise ApplicationError("Remote extraction exceeded its activity budget") from error
        finally:
            try:
                await self.attempts.cancel(str(job_id), info.attempt, credential)
            except Exception:
                logger.exception("Could not revoke remote extraction attempt %s", job_id)
