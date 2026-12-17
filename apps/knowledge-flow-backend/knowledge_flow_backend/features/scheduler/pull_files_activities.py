# Copyright Thales 2025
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
import pathlib
import tempfile

from fred_core import KeycloakUser
from fred_core.documents.document_structures import DocumentMetadata, ProcessingStage, ProcessingStatus
from fred_core.logs.context import bind_operation_context
from temporalio import activity

from knowledge_flow_backend.common.structures import IngestionProcessingProfile
from knowledge_flow_backend.features.scheduler.activity_utils import (
    await_with_heartbeat,
    raise_if_document_deleted,
    to_thread_with_heartbeat,
)
from knowledge_flow_backend.features.scheduler.extraction_process import extract_document
from knowledge_flow_backend.features.scheduler.kpi_utils import (
    emit_temporal_activity_queue_wait_kpi,
    emit_temporal_activity_result_kpis,
)
from knowledge_flow_backend.features.scheduler.logging_context import ingestion_activity
from knowledge_flow_backend.features.scheduler.remote_publication import remote_publication
from knowledge_flow_backend.features.scheduler.scheduler_structures import FileToProcess

logger = logging.getLogger(__name__)


async def resolve_pull_input_file_for_worker(
    *,
    metadata: DocumentMetadata,
    working_dir: pathlib.Path,
) -> pathlib.Path:
    source_tag = getattr(metadata.source, "source_tag", None)
    pull_location = getattr(metadata.source, "pull_location", None)
    if not source_tag or not pull_location:
        raise FileNotFoundError(f"Pull input missing source metadata for document {metadata.document_uid}: source_tag={source_tag!r}, pull_location={pull_location!r}.")

    from knowledge_flow_backend.application_context import ApplicationContext

    loader = ApplicationContext.get_instance().get_content_loader(source_tag)
    fetched = await asyncio.to_thread(loader.fetch_by_relative_path, pull_location, working_dir / "input")
    if fetched.exists() and fetched.is_file():
        return fetched

    raise FileNotFoundError(f"Pull input file not found after fetch for document {metadata.document_uid} (source_tag={source_tag}, pull_location={pull_location}).")


@activity.defn
@ingestion_activity
async def create_pull_file_metadata(file: FileToProcess) -> DocumentMetadata:
    """
    Why:
    This is the first pull-document activity and therefore the right place to
    observe queue wait before ingestion work starts.

    How:
    Emit the Temporal queue-wait KPI, then fetch the source file and persist its
    extracted metadata.
    """
    assert file.external_path, "Pull files must have an external path"
    assert file.source_tag, "Pull files must have a source tag"
    logger = activity.logger
    started_at = asyncio.get_running_loop().time()
    logger.info("Pull metadata activity started")
    emit_temporal_activity_queue_wait_kpi(phase="metadata")
    from knowledge_flow_backend.application_context import ApplicationContext
    from knowledge_flow_backend.features.ingestion.ingestion_service import get_ingestion_service

    context = ApplicationContext.get_instance()
    loader = context.get_content_loader(file.source_tag)

    # Step 2: Fetch local file path from loader (downloads if needed)
    with tempfile.TemporaryDirectory() as tmpdir:
        destination = pathlib.Path(tmpdir)
        # Source loaders perform synchronous network/file I/O. Keep it off the
        # common worker's event loop; the shared helper also supports local calls.
        full_path = await to_thread_with_heartbeat(
            loader.fetch_by_relative_path,
            file.external_path,
            destination,
            heartbeat_details={"stage": "pull_metadata_fetch", "source_tag": file.source_tag},
        )

        if not full_path.exists() or not full_path.is_file():
            raise FileNotFoundError(f"Pull file not found after fetch: {full_path}")

        logger.info(f"[SCHEDULER][ACTIVITY][CREATE_PULL_FILE_METADATA] Fetched file path={full_path}")

        # Step 3: Extract and save metadata
        ingestion_service = get_ingestion_service()
        metadata = await ingestion_service.extract_metadata(
            file.processed_by,
            full_path,
            tags=file.tags,
            source_tag=file.source_tag,
            profile=file.profile,
        )
        bind_operation_context(document_uid=metadata.document_uid)
        metadata.source.pull_location = file.external_path
        logger.info("Pull document metadata created")

        await ingestion_service.save_metadata(file.processed_by, metadata=metadata)

        logger.info(f"[SCHEDULER][ACTIVITY][CREATE_PULL_FILE_METADATA] Metadata extracted and saved uid={metadata.document_uid}")
        emit_temporal_activity_result_kpis(
            phase="metadata",
            started_at_monotonic=started_at,
            metadata=metadata,
            file=file,
            status="success",
        )
        return metadata


@activity.defn
@ingestion_activity
async def pull_input_process(
    user: KeycloakUser,
    metadata: DocumentMetadata,
    profile: IngestionProcessingProfile | str | None = None,
    logging_context: str | None = None,
    task_id: str | None = None,
) -> DocumentMetadata:
    """
    Process pull-file input and persist generated output in content storage.
    The file is always re-fetched on the current worker.
    """
    logger = activity.logger
    started_at = asyncio.get_running_loop().time()
    logger.info("[SCHEDULER][ACTIVITY][PULL_INPUT_PROCESS] Starting uid=%s", metadata.document_uid)
    logger.info("[SCHEDULER][ACTIVITY][PULL_INPUT_PROCESS] profile=%r type=%s", profile, type(profile).__name__)

    from knowledge_flow_backend.features.ingestion.ingestion_service import get_ingestion_service

    ingestion_service = get_ingestion_service()
    publication = remote_publication(ingestion_service, user, metadata, profile)

    try:
        if publication is not None:
            await publication.begin()
        else:
            metadata.set_stage_status(ProcessingStage.PREVIEW_READY, ProcessingStatus.IN_PROGRESS)
            raise_if_document_deleted(await ingestion_service.persist_progress(user, metadata=metadata), metadata.document_uid)

        with tempfile.TemporaryDirectory(prefix=f"doc-{metadata.document_uid}-") as tmpdir:
            working_dir = pathlib.Path(tmpdir)
            input_dir = working_dir / "input"
            output_dir = working_dir / "output"
            input_dir.mkdir(exist_ok=True)
            output_dir.mkdir(exist_ok=True)

            # Only a genuinely absent source is a FileNotFoundError: the loader
            # already raises one when the fetch finds nothing. Wrapping every
            # failure in one made a transient source outage look permanent.
            resolved_input_file = await await_with_heartbeat(
                resolve_pull_input_file_for_worker(
                    metadata=metadata,
                    working_dir=working_dir,
                ),
                heartbeat_details={
                    "stage": "pull_input_restore",
                    "document_uid": metadata.document_uid,
                },
            )

            source_revision = await extract_document(
                input_path=resolved_input_file,
                output_dir=output_dir,
                metadata=metadata,
                profile=profile,
                stage="pull_input_process",
                started_at=started_at,
                in_process_fallback=lambda: to_thread_with_heartbeat(
                    ingestion_service.process_input,
                    user,
                    resolved_input_file,
                    output_dir,
                    metadata,
                    profile,
                    heartbeat_details={
                        "stage": "pull_input_process",
                        "document_uid": metadata.document_uid,
                    },
                ),
            )
            if publication is not None:
                if source_revision is None:
                    raise RuntimeError("Remote extraction did not provide a source revision")
                await publication.publish(output_dir, source_revision, resolved_input_file.suffix.lower())
            else:
                await to_thread_with_heartbeat(
                    ingestion_service.save_output,
                    user,
                    metadata,
                    output_dir,
                    heartbeat_details={"stage": "pull_input_save_output", "document_uid": metadata.document_uid},
                )

        if publication is None:
            if not ingestion_service.context.is_tabular_file(metadata.document_name):
                metadata.mark_stage_done(ProcessingStage.PREVIEW_READY)
            await ingestion_service.persist_progress(user, metadata=metadata)
        logger.info("[SCHEDULER][ACTIVITY][PULL_INPUT_PROCESS] completed uid=%s", metadata.document_uid)
        emit_temporal_activity_result_kpis(
            phase="input",
            started_at_monotonic=started_at,
            metadata=metadata,
            status="success",
        )
        return metadata
    except Exception as exc:
        error_message = f"{type(exc).__name__}: {str(exc).strip() or 'No error message'}"
        try:
            if publication is not None:
                await publication.fail(error_message)
            else:
                metadata.mark_stage_error(ProcessingStage.PREVIEW_READY, error_message)
                await ingestion_service.persist_progress(user, metadata=metadata)
        except Exception:
            logger.exception(
                "[SCHEDULER][ACTIVITY][PULL_INPUT_PROCESS] failed to persist error state uid=%s",
                metadata.document_uid,
                exc_info=True,
            )
        logger.exception(
            "[SCHEDULER][ACTIVITY][PULL_INPUT_PROCESS] failed uid=%s",
            metadata.document_uid,
            exc_info=True,
        )
        emit_temporal_activity_result_kpis(
            phase="input",
            started_at_monotonic=started_at,
            metadata=metadata,
            status="error",
            exc=exc,
        )
        raise
