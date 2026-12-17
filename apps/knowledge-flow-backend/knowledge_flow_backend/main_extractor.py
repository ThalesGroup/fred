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
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import httpx2
from anyio.to_thread import run_sync
from fastapi import FastAPI, HTTPException, Request, Response
from fred_core import log_setup
from fred_core.documents.document_structures import DocumentMetadata, FileInfo, Identity, SourceInfo, SourceType
from fred_core.logs.null_log_store import NullLogStore
from fred_core.tasks.models import IngestionProcessingProfile

from knowledge_flow_backend.common.config_loader import get_loaded_config_file_path, load_configuration
from knowledge_flow_backend.common.extraction_device import require_extraction_cuda
from knowledge_flow_backend.common.remote_extraction import RemoteExtractorConfig, extraction_ssl_context, extraction_token
from knowledge_flow_backend.common.structures import Configuration
from knowledge_flow_backend.features.scheduler.extraction_process import (
    SHUTDOWN_RESERVE_SECONDS,
    ExtractionProcessError,
    ExtractionRequest,
    ExtractionStopUnconfirmed,
    ExtractionTimeout,
    run_extraction_in_process,
)
from knowledge_flow_backend.features.scheduler.remote_artifacts import pack_artifacts
from knowledge_flow_backend.features.scheduler.remote_protocol import (
    CALLBACK_CREDENTIAL_HEADER,
    CALLBACK_PATH,
    CLAIM_HEADER,
    DIGEST_HEADER,
    EXTRACT_PATH,
    HEARTBEAT_SECONDS,
    JOB_HEADER,
    LEASE_SECONDS,
    FailureCode,
    RemoteFailure,
    RemoteJob,
    TransferLimitError,
    file_body,
    now_utc,
    receive_file,
)

logger = logging.getLogger(__name__)


class CallbackRejected(RuntimeError):
    """The base revoked the attempt or rejected this worker's credentials."""


class Extractor:
    """Run the supervised input stage behind a small asynchronous HTTP API."""

    def __init__(self, config: RemoteExtractorConfig, configuration: Configuration) -> None:
        self.config = config
        self.app = configuration.app
        self.token = extraction_token(config.token_env)
        self.callback_url = str(config.callback_url).rstrip("/")
        self.client = httpx2.AsyncClient(verify=extraction_ssl_context(config.callback_ca_file), timeout=httpx2.Timeout(15, connect=5), trust_env=False)
        self.slots = asyncio.Semaphore(config.concurrency)
        self.tasks: set[asyncio.Task[None]] = set()

    async def close(self) -> None:
        """Stop the remaining supervised extractions before shutting down."""
        for task in tuple(self.tasks):
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        await self.client.aclose()

    async def _callback(self, job: RemoteJob, claim: str, credential: str, action: str, *, failure: RemoteFailure | None = None, bundle: Path | None = None, digest: str = "") -> int:
        origin = f"{self.callback_url}{CALLBACK_PATH}/{job.job_id}/{job.attempt}"
        headers = {"Authorization": f"Bearer {credential}", CLAIM_HEADER: claim}
        if bundle is not None:
            headers.update({"Content-Type": "application/x-tar", "Content-Length": str(bundle.stat().st_size), DIGEST_HEADER: digest})
        failures = 0
        while failures < 3:
            try:
                if bundle is not None:
                    async with self.client.stream("PUT", f"{origin}/{action}", headers=headers, content=file_body(bundle)) as response:
                        status = response.status_code
                else:
                    response = await self.client.post(f"{origin}/{action}", headers=headers, json=failure.model_dump() if failure else None)
                    status = response.status_code
                if status < 500 and status not in {408, 429}:
                    return status
                if status == 429:
                    await asyncio.sleep(2)
                    continue
            except httpx2.RequestError:
                logger.debug("Extraction callback transport interrupted: job=%s action=%s", job.job_id, action)
            failures += 1
            await asyncio.sleep(failures)
        raise RuntimeError(f"Extraction callback unavailable ({action})")

    async def _pulse(self, job: RemoteJob, claim: str, credential: str) -> None:
        last_contact = asyncio.get_running_loop().time()
        while True:
            await asyncio.sleep(HEARTBEAT_SECONDS)
            try:
                async with asyncio.timeout(HEARTBEAT_SECONDS):
                    status = await self._callback(job, claim, credential, "heartbeat")
            except (TimeoutError, RuntimeError):
                if asyncio.get_running_loop().time() - last_contact >= LEASE_SECONDS:
                    raise CallbackRejected("Worker lost its extraction lease") from None
                continue
            if status != 204:
                raise CallbackRejected(f"Extraction heartbeat rejected (HTTP {status})")
            last_contact = asyncio.get_running_loop().time()

    async def _execute(self, job: RemoteJob, claim: str, credential: str, input_file: Path, workspace: Path) -> None:
        output = workspace / "output"
        metadata = DocumentMetadata(
            identity=Identity(document_uid=job.document_uid, document_name=job.filename, title=None),
            source=SourceInfo(source_type=SourceType.PUSH, source_tag=None, pull_location=None),
            file=FileInfo(file_size_bytes=job.size, sha256=job.sha256, mime_type=job.mime_type),
        )
        request = ExtractionRequest(
            input_path=str(input_file),
            output_dir=str(output),
            metadata_json=metadata.model_dump_json(),
            profile=job.profile.value,
            config_file=get_loaded_config_file_path(),
            log_format=self.app.log_format,
            log_level=self.app.log_level,
            defer_publication=True,
        )
        clock = asyncio.get_running_loop()
        check_after = 0.0

        def remaining_workspace_bytes() -> int:
            used = 0
            for count, item in enumerate(workspace.rglob("*"), start=1):
                try:
                    used += item.stat(follow_symlinks=False).st_size
                except FileNotFoundError:
                    continue
                if used > self.config.max_workspace_bytes or count > 4 * self.config.max_artifacts:
                    raise TransferLimitError("Extraction workspace limit exceeded")
            return self.config.max_workspace_bytes - used

        def check_workspace() -> None:
            nonlocal check_after
            now = clock.time()
            if now >= check_after:
                check_after = now + 1
                remaining_workspace_bytes()

        error: FailureCode
        try:
            await run_extraction_in_process(
                request=request,
                budget_seconds=(job.deadline - now_utc()).total_seconds() - SHUTDOWN_RESERVE_SECONDS,
                heartbeat=check_workspace,
            )
            bundle = workspace / "result.tar"
            workspace_bytes = remaining_workspace_bytes()
            digest = await run_sync(lambda: pack_artifacts(output, bundle, self.config, workspace_bytes=workspace_bytes))
        except ExtractionStopUnconfirmed:
            logger.critical("Cannot confirm extraction subprocess termination: job=%s", job.job_id, exc_info=True)
            os._exit(1)
        except ExtractionTimeout:
            error = "deadline_exceeded"
        except TransferLimitError:
            error = "limit_exceeded"
        except ExtractionProcessError as exc:
            error = "invalid_input" if exc.permanent else "worker_failed"
        except Exception:
            logger.exception("Could not prepare extraction result: job=%s", job.job_id)
            error = "worker_failed"
        else:
            status = await self._callback(job, claim, credential, "result", bundle=bundle, digest=digest)
            if status in {413, 422}:
                error = "limit_exceeded" if status == 413 else "worker_failed"
            elif status == 204:
                return
            else:
                raise CallbackRejected(f"Extraction outcome rejected (HTTP {status})")
        status = await self._callback(job, claim, credential, "failure", failure=RemoteFailure(code=error))
        if status != 204:
            raise CallbackRejected(f"Extraction outcome rejected (HTTP {status})")

    async def _run(self, job: RemoteJob, claim: str, credential: str, input_file: Path, directory: TemporaryDirectory[str]) -> None:
        work = asyncio.create_task(self._execute(job, claim, credential, input_file, Path(directory.name)))
        pulse = asyncio.create_task(self._pulse(job, claim, credential))
        try:
            async with asyncio.timeout((job.deadline - now_utc()).total_seconds()):
                done, _ = await asyncio.wait((work, pulse), return_when=asyncio.FIRST_COMPLETED)
                await (work if work in done else pulse)
        except (CallbackRejected, TimeoutError, RuntimeError) as error:
            logger.warning("Remote job=%s ended without callback delivery: %s", job.job_id, error)
        finally:
            work.cancel()
            pulse.cancel()
            await asyncio.gather(work, pulse, return_exceptions=True)
            try:
                await run_sync(directory.cleanup)
            finally:
                self.slots.release()

    async def accept(self, request: Request) -> Response:
        """Authenticate, spool and claim the document before scheduling conversion."""
        authorization = request.headers.get("authorization", "")
        if not secrets.compare_digest(authorization.encode(), f"Bearer {self.token}".encode()):
            raise HTTPException(401, "Invalid remote extraction service credentials")
        try:
            job = RemoteJob.from_header(request.headers.get(JOB_HEADER, ""))
        except ValueError as error:
            raise HTTPException(422, "Invalid remote extraction job") from error
        if job.callback_url != self.callback_url or job.profile not in self.config.profiles:
            raise HTTPException(422, "Extraction profile or callback does not match the worker")
        credential = request.headers.get(CALLBACK_CREDENTIAL_HEADER, "")
        if not credential or len(credential) > 128:
            raise HTTPException(422, "Missing extraction callback credential")
        if job.size > self.config.max_input_bytes:
            raise HTTPException(413, "Extraction input exceeds worker limits")
        if self.slots.locked():
            raise HTTPException(429, "Extraction worker at capacity")
        await self.slots.acquire()
        directory = None
        handed_off = False
        try:
            directory = TemporaryDirectory(prefix="fred-extractor-")
            file = Path(directory.name) / "input" / job.filename
            file.parent.mkdir()
            claim = str(uuid4())
            async with asyncio.timeout((job.deadline - now_utc()).total_seconds()):
                digest = await receive_file(request, file, limit=self.config.max_input_bytes, expected_size=job.size)
                if digest != job.sha256:
                    raise ValueError("Invalid input checksum")
                status = await self._callback(job, claim, credential, "claim")
            if status == 409:
                return Response(status_code=202)
            if status == 410:
                raise HTTPException(408, "Base extraction claim expired")
            if status != 204:
                raise HTTPException(422, f"Base declined extraction claim (HTTP {status})")
            task = asyncio.create_task(self._run(job, claim, credential, file, directory))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)
            handed_off = True
            return Response(status_code=202)
        except TransferLimitError as error:
            raise HTTPException(413, "Extraction input exceeds worker limits") from error
        except ValueError as error:
            raise HTTPException(422, "Invalid extraction input") from error
        except TimeoutError as error:
            raise HTTPException(408, "Extraction dispatch deadline expired") from error
        except RuntimeError as error:
            raise HTTPException(503, "Extraction callback is unavailable") from error
        finally:
            if not handed_off:
                if directory is not None:
                    await run_sync(directory.cleanup)
                self.slots.release()


def create_app() -> FastAPI:
    """Serve the extractor entry point directly or behind an HTTPS ingress."""
    configuration = load_configuration()
    config = configuration.remote_extractor
    if config is None:
        raise ValueError("Standalone worker requires remote_extractor configuration")
    if config.require_cuda:
        for profile in config.profiles:
            policy = configuration.processing.get_profile_config(profile)
            pdf_processors = [entry.class_path for entry in policy.input_processors if entry.suffix.lower() == ".pdf"]
            if (pdf_processors or profile is IngestionProcessingProfile.rich) and (
                policy.pdf.extractor != "docling" or pdf_processors != ["knowledge_flow_backend.core.processors.input.pdf_markdown_processor.pdf_markdown_processor.PdfMarkdownProcessor"]
            ):
                raise ValueError(f"{profile} requires the Docling PDF processor when require_cuda is enabled")
    log_setup(
        service_name="knowledge-flow",
        service_role="worker",
        log_level=configuration.app.log_level,
        log_format=configuration.app.log_format,
        store=NullLogStore(),
    )
    runtime = Extractor(config, configuration)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        try:
            if config.require_cuda:
                model = Path(configuration.processing.path_base_model) / "models/official_models/PP-OCRv6_tiny_det_onnx/inference.onnx"
                await run_sync(require_extraction_cuda, model)
            yield
        finally:
            await runtime.close()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.post(EXTRACT_PATH)(runtime.accept)

    @app.get("/healthz")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    return app
