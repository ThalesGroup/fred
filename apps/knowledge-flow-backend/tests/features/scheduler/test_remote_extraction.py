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
import hashlib
import os
from dataclasses import replace
from datetime import timedelta
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx2
import pytest
import pytest_asyncio
import yaml
from fastapi import FastAPI
from fred_core import KeycloakUser
from fred_core.documents import PostgresDocumentMetadataStore
from fred_core.documents.document_structures import DocumentMetadata, FileInfo, Identity, ProcessingStage, ProcessingStatus, SourceInfo, SourceType
from fred_core.tasks.models import IngestionProcessingProfile
from langchain_core.embeddings import DeterministicFakeEmbedding
from sqlalchemy import update
from sqlalchemy.ext.asyncio import create_async_engine
from temporalio.exceptions import ApplicationError
from temporalio.testing import ActivityEnvironment

from knowledge_flow_backend.common.remote_extraction import RemoteExtractionConfig, RemoteExtractorConfig
from knowledge_flow_backend.common.structures import AppConfig
from knowledge_flow_backend.core.stores.content.filesystem_content_store import FileSystemContentStore
from knowledge_flow_backend.features.scheduler import remote_attempts
from knowledge_flow_backend.features.scheduler.activities import output_process
from knowledge_flow_backend.features.scheduler.extraction_process import ExtractionRequest, run_extraction_in_process
from knowledge_flow_backend.features.scheduler.pull_files_activities import pull_input_process
from knowledge_flow_backend.features.scheduler.push_files_activities import push_input_process
from knowledge_flow_backend.features.scheduler.remote_artifacts import pack_artifacts, read_artifacts
from knowledge_flow_backend.features.scheduler.remote_attempts import AttemptRejected, RemoteAttempts
from knowledge_flow_backend.features.scheduler.remote_callbacks import clean_remote_attempts, remote_callback_router
from knowledge_flow_backend.features.scheduler.remote_protocol import CALLBACK_CREDENTIAL_HEADER, CLAIM_HEADER, DIGEST_HEADER, EXTRACT_PATH, JOB_HEADER, RemoteJob, TransferLimitError, now_utc
from knowledge_flow_backend.features.scheduler.remote_publication import RemotePublication
from knowledge_flow_backend.features.scheduler.scheduler_structures import FileToProcess
from knowledge_flow_backend.main_extractor import Extractor
from knowledge_flow_backend.models.remote_extraction import RemoteExtractionRow

BASE = "https://fred.example/knowledge-flow/v1"
PROFILE = IngestionProcessingProfile.rich
CALLBACK = "/knowledge-flow/v1/internal/remote-extractions"


@pytest.fixture
def routes():
    return RemoteExtractionConfig.model_validate({"callback_url": BASE, "profiles": {"rich": {"url": "https://gpu.example", "token_env": "TEST_EXTRACTOR_TOKEN"}}})


@pytest_asyncio.fixture
async def engine():
    url = os.getenv("FRED_REMOTE_EXTRACTION_TEST_DB")
    if not url:
        pytest.skip("Set FRED_REMOTE_EXTRACTION_TEST_DB to a migrated disposable PostgreSQL database")
    database = create_async_engine(url)
    try:
        yield database
    finally:
        await database.dispose()


@pytest.fixture
def job():
    return RemoteJob(job_id=uuid4(), attempt=1, profile=PROFILE, document_uid="doc-1", filename="test.pdf", size=0, sha256="a" * 64, deadline=now_utc() + timedelta(minutes=2), callback_url=BASE)


def _callback_app(config, attempts, store):
    app = FastAPI()
    app.include_router(remote_callback_router("/knowledge-flow/v1", config, attempts, store))
    return app


def test_artifact_integrity_and_relative_paths(tmp_path, routes):
    output = tmp_path / "output"
    output.mkdir()
    (output / "preview.md").write_text("Preview")
    (output / "aperçu.png").write_bytes(b"image")
    bundle = tmp_path / "bundle.tar"
    with pytest.raises(TransferLimitError, match="bundle"):
        pack_artifacts(output, bundle, routes, workspace_bytes=1024)
    assert not bundle.exists()
    pack_artifacts(output, bundle, routes, workspace_bytes=16 * 1024)
    restored = tmp_path / "restored"
    read_artifacts(bundle, routes, output_dir=restored)
    assert (restored / "aperçu.png").read_bytes() == b"image"
    bundle.write_bytes(bundle.read_bytes().replace(b"Preview", b"INVALID", 1))
    with pytest.raises(ValueError, match="checksum"):
        read_artifacts(bundle, routes)
    (output / "symlink").symlink_to(tmp_path)
    with pytest.raises(ValueError, match="regular"):
        pack_artifacts(output, bundle, routes)


@pytest.mark.asyncio
async def test_worker_accepts_asynchronously_and_bounds_profile_and_capacity(job, monkeypatch):
    monkeypatch.setenv("TEST_EXTRACTOR_TOKEN", "test-token")
    config = RemoteExtractorConfig.model_validate({"token_env": "TEST_EXTRACTOR_TOKEN", "callback_url": BASE, "profiles": ["rich"]})
    runtime = Extractor(config, SimpleNamespace(app=AppConfig()))
    monkeypatch.setattr(runtime, "_callback", AsyncMock(return_value=204))
    running, stopped = asyncio.Event(), asyncio.Event()

    async def hold_extraction(**_):
        running.set()
        try:
            await asyncio.Future()
        finally:
            stopped.set()

    monkeypatch.setattr("knowledge_flow_backend.main_extractor.run_extraction_in_process", hold_extraction)
    worker = FastAPI()
    worker.post(EXTRACT_PATH)(runtime.accept)
    content = b"PDF data"
    job = job.model_copy(update={"size": len(content), "sha256": hashlib.sha256(content).hexdigest()})
    headers = {"Authorization": "Bearer test-token", CALLBACK_CREDENTIAL_HEADER: "credential", JOB_HEADER: job.header()}
    invalid_profile = job.model_copy(update={"profile": IngestionProcessingProfile.fast})
    try:
        async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=worker), base_url="https://gpu.example") as client:
            assert (await client.post(EXTRACT_PATH, headers={**headers, JOB_HEADER: invalid_profile.header()}, content=content)).status_code == 422
            assert (await client.post(EXTRACT_PATH, headers=headers, content=content)).status_code == 202
            await asyncio.wait_for(running.wait(), timeout=5)
            assert (await client.post(EXTRACT_PATH, headers=headers, content=content)).status_code == 429
            assert not stopped.is_set()
    finally:
        await runtime.close()
    assert stopped.is_set()


@pytest.mark.integration
@pytest.mark.asyncio
async def test_callback_authorization_expiry_and_replay(routes, engine, job, tmp_path):
    attempts = RemoteAttempts(engine)
    callback_attempts = RemoteAttempts(engine)
    stored = FileSystemContentStore(tmp_path / "docs", tmp_path / "objects")
    app = _callback_app(routes, callback_attempts, stored)
    await attempts.begin(job, "first")
    output = tmp_path / "output"
    output.mkdir()
    (output / "output.md").write_text("The extraction result")
    bundle = tmp_path / "result.tar"
    digest = pack_artifacts(output, bundle, routes)
    prefix = f"{CALLBACK}/{job.job_id}"
    headers = {"Authorization": "Bearer first", CLAIM_HEADER: str(uuid4()), DIGEST_HEADER: digest}

    async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), base_url="https://fred.example") as client:
        assert (await client.post(prefix + "/1/claim", headers={**headers, "Authorization": "Bearer wrong"})).status_code == 401
        assert (await client.post(prefix + "/1/claim", headers=headers)).status_code == 204
        assert (await client.post(prefix + "/1/claim", headers={**headers, CLAIM_HEADER: str(uuid4())})).status_code == 409
        await attempts.begin(job.model_copy(update={"attempt": 2}), "second")
        assert (await client.put(prefix + "/1/result", headers=headers, content=bundle.read_bytes())).status_code == 410
        headers["Authorization"] = "Bearer second"
        assert (await client.post(prefix + "/2/claim", headers=headers)).status_code == 204
        assert (await client.put(prefix + "/2/result", headers=headers, content=b"invalid")).status_code == 422
        assert (await client.put(prefix + "/2/result", headers=headers, content=bundle.read_bytes())).status_code == 204
        assert (await client.put(prefix + "/2/result", headers=headers, content=bundle.read_bytes())).status_code == 204
    row = await attempts.begin(job.model_copy(update={"attempt": 3}), "third")
    assert (row.attempt, row.result_sha256) == (2, digest)
    assert len(stored.list_objects(f"remote-extraction/{job.job_id}/")) == 1
    abandoned = job.model_copy(update={"job_id": uuid4()})
    await attempts.begin(abandoned, "abandoned")
    stored.put_file(f"remote-extraction/{abandoned.job_id}/1/unfinished.tar", bundle, content_type="application/x-tar")
    async with engine.begin() as connection:
        await connection.execute(update(RemoteExtractionRow).where(RemoteExtractionRow.job_id.in_([str(job.job_id), str(abandoned.job_id)])).values(cleanup_after=now_utc() - timedelta(seconds=1)))
    await clean_remote_attempts(callback_attempts, stored)
    for job_id in (job.job_id, abandoned.job_id):
        assert await attempts.read(str(job_id)) is None
        assert stored.list_objects(f"remote-extraction/{job_id}/") == []


@pytest.mark.integration
@pytest.mark.asyncio
@pytest.mark.parametrize("pull", [False, True], ids=["push", "pull"])
async def test_mixed_profiles_resume_after_remote_worker_loss(routes, engine, tmp_path, monkeypatch, app_context, pull):
    monkeypatch.setenv("TEST_EXTRACTOR_TOKEN", "test-token")
    monkeypatch.setattr(remote_attempts, "LEASE_SECONDS", 1)
    worker_config = RemoteExtractorConfig.model_validate(
        {"token_env": "TEST_EXTRACTOR_TOKEN", "callback_url": BASE, "profiles": ["rich"], "max_input_bytes": 64 * 1024, "max_workspace_bytes": 1024**2}
    )
    configuration = app_context.get_config()
    runtime = Extractor(worker_config, configuration)
    input_dir = tmp_path / "original"
    input_dir.mkdir()
    source = input_dir / "source.md"
    source.write_text("An original")
    user = KeycloakUser(uid="user", username="user", roles=[])
    store = FileSystemContentStore(tmp_path / "docs", tmp_path / "objects")
    callback_store = FileSystemContentStore(tmp_path / "docs", tmp_path / "objects")
    document_store = PostgresDocumentMetadataStore(engine=engine)
    documents = {}
    for profile in IngestionProcessingProfile:
        source_info = SourceInfo(source_type=SourceType.PULL, source_tag="pull", pull_location=source.name) if pull else SourceInfo(source_type=SourceType.PUSH)
        document = DocumentMetadata(identity=Identity(document_uid=str(uuid4()), document_name=source.name), source=source_info, file=FileInfo())
        document.mark_stage_done(ProcessingStage.RAW_AVAILABLE)
        document.processing.profile = profile
        store.save_input(document.document_uid, input_dir)
        await document_store.save_metadata(document)
        documents[profile] = document
    base = _callback_app(routes, RemoteAttempts(engine), callback_store)
    worker = FastAPI()
    worker.post(EXTRACT_PATH)(runtime.accept)
    await runtime.client.aclose()
    runtime.client = httpx2.AsyncClient(transport=httpx2.ASGITransport(app=base))

    async def update_document(_user, metadata):
        return await document_store.update_metadata(metadata)

    monkeypatch.setattr(configuration, "remote_extraction", routes)
    embedder = DeterministicFakeEmbedding(size=8)
    monkeypatch.setattr(app_context, "_output_processor_instances", {})
    monkeypatch.setattr(app_context, "get_embedder", lambda: embedder)
    monkeypatch.setattr(app_context, "get_pg_async_engine", lambda: engine)
    monkeypatch.setattr(app_context, "get_content_store", lambda: store)
    monkeypatch.setattr(app_context, "get_metadata_store", lambda: document_store)
    monkeypatch.setattr(app_context, "get_content_loader", lambda _tag: SimpleNamespace(fetch_by_relative_path=lambda _path, _destination: source))
    monkeypatch.setattr(
        "knowledge_flow_backend.features.ingestion.ingestion_service.MetadataService",
        lambda: SimpleNamespace(update_document_metadata=update_document, rebac=SimpleNamespace(check_user_permission_or_raise=AsyncMock())),
    )
    dispatcher = app_context.get_remote_extraction_dispatcher()
    worker_transport = httpx2.ASGITransport(app=worker)
    dispatches = 0

    async def dispatch(request: httpx2.Request) -> httpx2.Response:
        nonlocal dispatches
        dispatches += 1
        if dispatches == 1:
            raise httpx2.ConnectError("Worker unavailable", request=request)
        response = await worker_transport.handle_async_request(request)
        if dispatches == 2:
            assert response.status_code == 202
            raise httpx2.ReadError("Acknowledgement lost", request=request)
        return response

    dispatcher.clients[PROFILE] = httpx2.AsyncClient(transport=httpx2.MockTransport(dispatch))
    remote_runs = 0
    locals_seen = []
    run_id = str(uuid4())

    async def remote_process(*, request, **_):
        nonlocal remote_runs
        remote_runs += 1
        if remote_runs == 1:
            raise asyncio.CancelledError
        output = Path(request.output_dir)
        output.mkdir()
        (output / "output.md").write_text("Remote")
        (output / "image.png").write_bytes(b"Preview")

    async def local_process(*, request, **_):
        locals_seen.append(request.profile)
        (Path(request.output_dir) / "output.md").write_text(f"Local {request.profile}")

    monkeypatch.setattr("knowledge_flow_backend.main_extractor.run_extraction_in_process", remote_process)
    monkeypatch.setattr("knowledge_flow_backend.features.scheduler.extraction_process.run_extraction_in_process", local_process)

    async def run(profile, attempt):
        document = documents[profile].model_copy(deep=True)
        env = ActivityEnvironment()
        env.info = replace(env.info, workflow_run_id=run_id, activity_id=profile.value, attempt=attempt, start_to_close_timeout=timedelta(seconds=90))
        if pull:
            return await env.run(partial(pull_input_process, user, document, profile=profile))
        return await env.run(partial(push_input_process, user, document, profile=profile))

    async def index(metadata):
        profile = metadata.processing.profile
        file = FileToProcess(processed_by=user, document_uid=metadata.document_uid, source_tag="fred", profile=profile)
        env = ActivityEnvironment()
        env.info = replace(env.info, task_queue="common")
        # The common output activity uses Fred's usual processors and a local test index.
        indexed = await env.run(output_process, file, metadata, True)
        assert indexed.processing.stages[ProcessingStage.VECTORIZED] == ProcessingStatus.DONE
        return app_context.get_vector_store().get_document_chunk_count(document_uid=metadata.document_uid)

    try:
        rich = asyncio.create_task(run(PROFILE, 1))
        local = await asyncio.gather(
            run(IngestionProcessingProfile.fast, 1),
            run(IngestionProcessingProfile.medium, 1),
        )
        assert set(locals_seen) == {"fast", "medium"}
        for metadata in local:
            assert await index(metadata) == 1
        with pytest.raises(ApplicationError, match="stopped reporting") as error:
            await rich
        assert not error.value.non_retryable
        result = await run(PROFILE, 2)
        preview = tmp_path / "docs" / result.document_uid / "output"
        assert (preview / "output.md").read_text() == "Remote"
        assert (preview / "image.png").read_bytes() == b"Preview"
        replayed = await run(PROFILE, 3)
        assert replayed.processing.stages[ProcessingStage.PREVIEW_READY] == ProcessingStatus.DONE
        assert await index(replayed) == 1
        assert remote_runs == 2
        assert dispatches == 3
        assert len(store.list_objects("remote-extraction/")) == 1
    finally:
        await runtime.close()
        await dispatcher.close()


@pytest.mark.integration
@pytest.mark.asyncio
async def test_postgres_serializes_competing_worker_claims(job, engine):
    first = RemoteAttempts(engine)
    second = RemoteAttempts(engine)
    job_id = str(job.job_id)
    await first.begin(job, "credential")
    claims = [str(uuid4()), str(uuid4())]
    results = await asyncio.gather(
        first.claim(job_id, 1, "credential", claims[0]),
        second.claim(job_id, 1, "credential", claims[1]),
        return_exceptions=True,
    )
    assert results.count(None) == 1
    error = next(item for item in results if item is not None)
    assert isinstance(error, AttemptRejected)
    assert error.status == 409
    winning_claim = claims[results.index(None)]
    await first.cancel(job_id, 1, "wrong-credential")
    await second.heartbeat(job_id, 1, "credential", winning_claim)
    await second.reserve_result(job_id, 1, "credential", winning_claim, "b" * 64)
    object_id = str(uuid4())
    assert await second.accept_result(job_id, 1, "credential", winning_claim, "b" * 64, object_id)
    assert not await first.accept_result(job_id, 1, "credential", winning_claim, "b" * 64, str(uuid4()))
    row = await first.begin(job.model_copy(update={"attempt": 2}), "next")
    assert row.result_sha256 == "b" * 64
    assert row.result_object_id == object_id


@pytest.mark.integration
@pytest.mark.asyncio
async def test_remote_publication_checks_authority_and_revision(engine, tmp_path):
    store = PostgresDocumentMetadataStore(engine=engine)
    metadata = DocumentMetadata(
        identity=Identity(document_uid=str(uuid4()), document_name="original.pdf"),
        source=SourceInfo(source_type=SourceType.PUSH),
        file=FileInfo(sha256="a" * 64),
    )
    current = metadata.model_copy(deep=True)
    current.tags.tag_ids = ["private"]
    await store.save_metadata(current)
    permission = AsyncMock(side_effect=PermissionError)
    service = SimpleNamespace(
        context=SimpleNamespace(get_metadata_store=lambda: store, get_pg_async_engine=lambda: engine),
        metadata_service=SimpleNamespace(rebac=SimpleNamespace(check_user_permission_or_raise=permission)),
    )
    user = KeycloakUser(uid="user", username="user", roles=[])
    publication = RemotePublication(service, user, metadata)
    with pytest.raises(PermissionError):
        await publication.begin()
    assert permission.await_args.args[-1] == "private"
    await publication.fail("Unstarted")
    assert (await store.get_metadata_by_uid(metadata.document_uid)).processing.stages == {}
    permission.side_effect = None
    await publication.begin()
    current.file.sha256 = "b" * 64
    await store.save_metadata(current)
    with pytest.raises(ApplicationError, match="replaced"):
        await publication.publish(tmp_path, "a" * 64, ".pdf")
    with pytest.raises(ApplicationError, match="replaced"):
        await publication.fail("Superseded")
    latest = await store.get_metadata_by_uid(metadata.document_uid)
    assert latest.file.sha256 == "b" * 64
    assert latest.processing.stages == {}


@pytest.mark.asyncio
async def test_standalone_subprocess_extracts_a_pdf(tmp_path):
    from reportlab.pdfgen.canvas import Canvas

    source = tmp_path / "document.pdf"
    pdf = Canvas(str(source))
    pdf.drawString(40, 750, "Remote extraction works")
    pdf.save()
    fixture = Path(__file__).resolve().parents[3] / "config" / "configuration_worker.yaml"
    config = yaml.safe_load(fixture.read_text())
    config["storage"].pop("opensearch", None)
    config["storage"]["postgres"] = {"sqlite_path": str(tmp_path / "unused.sqlite")}
    config["storage"]["vector_store"] = {"type": "in_memory"}
    config["content_storage"] = {"type": "local", "root_path": str(tmp_path / "unused-content")}
    config["filesystem"] = {"type": "local"}
    config["scheduler"]["enabled"] = False
    config_path = tmp_path / "worker.yaml"
    config_path.write_text(yaml.safe_dump(config))
    metadata = DocumentMetadata(
        identity=Identity(document_uid="standalone-test", document_name=source.name),
        source=SourceInfo(source_type=SourceType.PUSH),
    )
    output = tmp_path / "result"
    request = ExtractionRequest(
        input_path=str(source),
        output_dir=str(output),
        metadata_json=metadata.model_dump_json(),
        profile="fast",
        config_file=str(config_path),
        defer_publication=True,
    )
    await run_extraction_in_process(request=request, budget_seconds=45, heartbeat=lambda: None)
    local_output = tmp_path / "local"
    await run_extraction_in_process(
        request=replace(request, output_dir=str(local_output), defer_publication=False),
        budget_seconds=45,
        heartbeat=lambda: None,
    )
    remote_preview = (output / "output.md").read_text()
    assert "Remote extraction works" in remote_preview
    assert remote_preview == (local_output / "output.md").read_text()
    assert not (tmp_path / "unused.sqlite").exists()
