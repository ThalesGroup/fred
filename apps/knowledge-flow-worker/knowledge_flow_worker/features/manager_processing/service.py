# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Persistence adapter used by the existing push activities and ingestion pipeline."""

import asyncio
import json
import shutil
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import cast, get_args
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fred_core.documents.document_structures import DocumentMetadata, FileInfo, Identity, ProcessingStage, ProcessingStatus, SourceInfo, SourceType
from fred_core.documents.processing_profile import IngestionProcessingProfile
from fred_knowledge.tabular.artifacts import read_tabular_artifact, read_tabular_multi_artifact
from temporalio import activity, exceptions

from knowledge_flow_worker.application_context import EXTENSION_CATEGORY, ApplicationContext
from knowledge_flow_worker.common.processing_profile_context import processing_profile_scope
from knowledge_flow_worker.core.processing_pipeline import PREVIEW_FILENAMES, select_extracted_index_file
from knowledge_flow_worker.features.manager_processing.artifacts import Artifacts
from knowledge_flow_worker.features.manager_processing.client import ManagerClient, ManagerError, raise_permanent_failure
from knowledge_flow_worker.features.manager_processing.contracts import Claim, Commit, Descriptor, Failure, FailureCode, Stage, Work, WriteReceipt
from knowledge_flow_worker.features.manager_processing.persistence import scoped_pipeline
from knowledge_flow_worker.features.scheduler.activity_utils import ThreadStopUnconfirmed, to_thread_with_heartbeat


class ManagedIngestionService:
    def __init__(self, descriptor: Descriptor, source: str):
        self.context = ApplicationContext.get_instance()
        self.descriptor = descriptor
        self.source = source
        settings = self.context.configuration.manager_processing
        if settings is None:
            raise ManagerError("worker_failed", permanent=True)
        self.settings = settings
        self.artifacts = Artifacts(self.settings)
        self.output_dir = None
        self.vectors = None
        self.output_finished = False
        self.failure_code: FailureCode = "indexing_failed" if descriptor.stage == "indexing" else "extraction_failed"

    def _open_workspace(self):
        d = self.descriptor
        receipt = WriteReceipt(work=d.work, generation=d.generation, write_id=uuid4(), completed=False, workspace=True)
        with ManagerClient(self.settings) as client:
            client.post(f"/document-processing/{d.work.processing_id}/writes", receipt)
        directory = Path(tempfile.gettempdir()) / f"manager-{d.generation}-{receipt.write_id}"
        directory.mkdir(mode=0o700)
        return directory, receipt

    def _close_workspace(self, directory, receipt):
        shutil.rmtree(directory)
        with ManagerClient(self.settings) as client:
            client.post(f"/document-processing/{receipt.work.processing_id}/writes", receipt.model_copy(update={"completed": True}))

    @asynccontextmanager
    async def workspace(self):
        directory, receipt = await to_thread_with_heartbeat(self._open_workspace, require_thread_stop=True)
        stopped = True
        try:
            yield directory
        except ThreadStopUnconfirmed:
            stopped = False
            raise
        finally:
            if stopped:
                await to_thread_with_heartbeat(self._close_workspace, directory, receipt, require_thread_stop=True)

    @property
    def extraction_context(self) -> str:
        return self.descriptor.model_dump_json()

    @property
    def already_committed(self) -> bool:
        return self.descriptor.committed is not None

    async def get_metadata(self, user, document_uid):
        d = self.descriptor
        if user.uid != d.actor or document_uid != str(d.work.document_id):
            raise exceptions.ApplicationError("manager identity mismatch", non_retryable=True)
        metadata = DocumentMetadata(
            identity=Identity(document_uid=document_uid, document_name=d.name, title=None, uploaded_by=d.actor),
            source=SourceInfo(source_type=SourceType.PUSH, source_tag=self.source, pull_location=None),
            file=FileInfo(file_size_bytes=d.size, mime_type=d.mime, sha256=d.work.original_sha256),
        )
        metadata.processing.profile = IngestionProcessingProfile(d.work.profile)
        metadata.mark_stage_done(ProcessingStage.RAW_AVAILABLE)
        if not self.already_committed:
            try:
                await asyncio.to_thread(self._prepare)
            except Exception as exc:
                self.record_failure(exc)
                await asyncio.to_thread(self._abandon)
                raise_permanent_failure(exc)
                raise
        return metadata

    def _prepare(self):
        directory, receipt = self._open_workspace()
        try:
            (directory / "policy.json").write_text(json.dumps(self.descriptor.profile_settings))
            self._commit(directory)
        finally:
            self._close_workspace(directory, receipt)

    def _commit(self, output: Path, metadata: DocumentMetadata | None = None):
        d = self.descriptor
        count = self.vectors.count if self.vectors else 0
        rows = metadata.file.row_count if metadata else None
        if metadata is not None:
            if d.stage == "indexing":
                single = read_tabular_artifact(metadata)
                multi = read_tabular_multi_artifact(metadata)
                tabular = metadata.processing.stages.get(ProcessingStage.SQL_INDEXED) == ProcessingStatus.DONE and (single is not None or bool(multi and multi.tables))
                category = EXTENSION_CATEGORY.get(Path(d.name).suffix.lower())
                if category in {"tabular", "spreadsheet"} and (
                    not tabular or (category == "tabular" and (single is None or multi is not None)) or (category == "spreadsheet" and (multi is None or single is not None))
                ):
                    raise ManagerError("indexing_failed")
                metadata.source.retrievable = count > 0 or tabular
            (output / "metadata.json").write_text(metadata.model_dump_json())
        retained = set()
        if d.stage == "indexing" and metadata is not None:
            # This partition depends only on the immutable descriptor, never on
            # which files happen to exist after a partial or concurrent attempt.
            selected = self._indexing_inputs()
            rewritten = {"metadata.json", "chunks.jsonl"}
            if EXTENSION_CATEGORY.get(Path(d.name).suffix.lower()) == "tabular":
                rewritten.add("output.md")
            predecessor = d.predecessor
            if predecessor is None:
                raise ManagerError("integrity_failure", permanent=True)
            retained = {a.path for a in predecessor.manifest.artifacts} - selected - rewritten
        manifest = self.artifacts.publish(d, output, retained=retained, chunks=count, vectors=count, rows=rows)
        manifest.vector_ordinals = self.vectors.ordinals if self.vectors else []
        with ManagerClient(self.settings) as client:
            client.post(f"/document-processing/{d.work.processing_id}/commit", Commit(work=d.work, stage=d.stage, manifest=manifest))

    def get_local_copy(self, user, metadata, target_dir: Path) -> Path:
        d = self.descriptor
        if metadata.document_uid != str(d.work.document_id) or user.uid != d.actor:
            raise ManagerError("access_changed", permanent=True)
        selected = self._indexing_inputs() if d.stage == "indexing" else None
        needs_original = selected is None or EXTENSION_CATEGORY.get(Path(d.name).suffix.lower()) == "tabular"
        if (d.size if needs_original else 0) + d.max_output_bytes > self.settings.temporary_bytes:
            raise ManagerError("capacity_exceeded", permanent=True)
        if needs_original:
            name = Path(d.name)
            # Only Office converters need an opaque path for their subprocess diagnostics.
            # Other processors use the basename in searchable previews and transcripts.
            input_name = f"source{name.suffix.lower()}" if name.suffix.lower() in {".doc", ".docx", ".ppt", ".pptx", ".odt"} else name.name
            with ManagerClient(self.settings) as client:
                client.original(d, target_dir / "input" / input_name)
        self.artifacts.restore(d, target_dir / "output", selected=selected)
        if d.stage == "indexing":
            self._read_email_facts(metadata, target_dir / "output")
        return target_dir

    def _indexing_inputs(self) -> set[str]:
        d = self.descriptor
        if d.predecessor is None:
            raise ManagerError("integrity_failure", permanent=True)
        paths = {Path(a.path) for a in d.predecessor.manifest.artifacts}
        roots = {path for path in paths if path.parent == Path(".")}
        selected = {"policy.json"}
        suffix = Path(d.name).suffix.lower()
        category = EXTENSION_CATEGORY.get(suffix)
        if category != "tabular":
            source = select_extracted_index_file(roots)
            if source is None:
                raise ManagerError("integrity_failure", permanent=True)
            selected.add(source.as_posix())
            if category != "spreadsheet":
                preview = next((name for name in PREVIEW_FILENAMES if Path(name) in roots), None)
                if preview is None:
                    raise ManagerError("integrity_failure", permanent=True)
                selected.add(preview)
            sidecar = "tables.json" if category == "spreadsheet" else "pptx_slide_assets.json"
            if Path(sidecar) in roots:
                selected.add(sidecar)
        if suffix in {".eml", ".msg"} and Path("metadata.json") in roots:
            selected.add("metadata.json")
        return selected

    def _read_email_facts(self, metadata: DocumentMetadata, output_dir: Path):
        if Path(self.descriptor.name).suffix.lower() not in {".eml", ".msg"}:
            return
        artifact = output_dir / "metadata.json"
        if not artifact.exists():
            return  # A predecessor produced by a worker predating email metadata.
        if artifact.stat().st_size > 2_097_152:
            raise ManagerError("integrity_failure", permanent=True)
        extracted = json.loads(artifact.read_text(encoding="utf-8"))
        email = (extracted.get("extensions") or {}).get("email")
        if email is None:
            return
        # Never restore identity/placement from extractor-owned bytes. These
        # three fields are generation facts, with no catalog editing API.
        facts = extracted.get("identity") or {}
        metadata.identity = Identity.model_validate({**metadata.identity.model_dump(), **{key: facts.get(key) for key in ("title", "author", "created")}})
        metadata.extensions = {**(metadata.extensions or {}), "email": email}

    def save_output(self, user, metadata, output_dir):
        self._read_email_facts(metadata, output_dir)
        self._commit(output_dir, metadata)
        metadata.mark_stage_done(ProcessingStage.PREVIEW_READY)

    async def persist_progress(self, user, metadata):
        if any(status == ProcessingStatus.FAILED for status in metadata.processing.stages.values()):
            await asyncio.to_thread(self._abandon)
        elif self.output_finished and self.output_dir is not None:
            await to_thread_with_heartbeat(self._commit, self.output_dir, metadata, require_thread_stop=True)
        return True

    def record_failure(self, error: BaseException | None):
        # Only exact stable codes cross the callback boundary; provider diagnostics stay private.
        codes = get_args(FailureCode)
        seen = set()
        while error is not None and id(error) not in seen:
            seen.add(id(error))
            if str(error) in codes:
                self.failure_code = cast(FailureCode, str(error))
                return
            error = error.__cause__ or error.__context__

    def _abandon(self):
        d = self.descriptor
        code = self.failure_code
        with ManagerClient(self.settings) as client:
            client.post(f"/document-processing/{d.work.processing_id}/abandon", Failure(work=d.work, stage=d.stage, generation=d.generation, code=code))

    def get_preview_file(self, user, metadata, output_dir):
        for name in PREVIEW_FILENAMES:
            candidate = output_dir / name
            if candidate.is_file():
                return candidate
        raise FileNotFoundError("No published preview output")

    def process_output(self, user, input_file_name, output_dir, input_file_metadata, profile=None):
        with processing_profile_scope(profile) as normalized_profile:
            self.pipeline_manager, self.vectors = scoped_pipeline(self.context, self.descriptor, output_dir, self.artifacts, include_output=True)
            pipeline = self.pipeline_manager.get_pipeline_for_profile(normalized_profile)
            result = pipeline.process_output(input_file_name=input_file_name, output_dir=output_dir, input_file_metadata=input_file_metadata)
            if EXTENSION_CATEGORY.get(Path(input_file_name).suffix.lower()) == "tabular":
                import duckdb

                from knowledge_flow_worker.features.content.tabular_preview import dataframe_to_markdown_preview

                artifact = (result.extensions or {})["tabular_v1"]
                parquet = output_dir / artifact["object_key"]
                with duckdb.connect(":memory:") as connection:
                    frame = connection.read_parquet(str(parquet)).limit(200).df()
                (output_dir / "output.md").write_text(dataframe_to_markdown_preview(frame))
        self.output_dir = output_dir
        self.output_finished = True
        return result


async def manager_service(source: str | None, stage: Stage, *, file=None):
    context = ApplicationContext.get_instance()
    settings = context.configuration.manager_processing
    if source is None or not source.startswith("manager:"):
        raise exceptions.ApplicationError("manager worker requires a manager document source", non_retryable=True)
    try:
        _, installation, operation = source.split(":")
        installation = UUID(installation)
        operation = UUID(operation)
        if settings is None:
            raise ValueError("manager processing is not configured")
        info = activity.info()
        activity_id = uuid5(NAMESPACE_URL, f"{info.workflow_id}/{info.workflow_run_id}/{info.activity_id}")
        execution = uuid5(NAMESPACE_URL, f"{info.workflow_id}/{info.workflow_run_id}/{info.activity_id}/{info.attempt}")

        def claim():
            with ManagerClient(settings) as client:
                work = Work.model_validate(client.get(f"/document-processing/{operation}/work"))
                if work.installation_id != installation:
                    raise ManagerError("integrity_failure", permanent=True)
                descriptor = Descriptor.model_validate(
                    client.post(f"/document-processing/{operation}/claim", Claim(work=work, stage=stage, execution_id=execution, activity_id=activity_id, attempt=info.attempt))
                )
                from knowledge_flow_worker.features.scheduler.scheduler_structures import FileToProcess

                if file is not None and file != FileToProcess.model_validate(descriptor.file):
                    raise ManagerError("integrity_failure", permanent=True)
                return descriptor

        descriptor = await asyncio.to_thread(claim)
        return ManagedIngestionService(descriptor, source)
    except ManagerError as error:
        raise exceptions.ApplicationError(error.code, non_retryable=error.permanent) from None
    except (ValueError, KeyError):
        raise exceptions.ApplicationError("invalid manager document source", non_retryable=True) from None
