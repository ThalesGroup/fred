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
import dataclasses
import json
import json as _json
import logging
import pathlib
import shutil
import tempfile
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from enum import Enum
from functools import partial
from typing import Dict, List, Literal, Optional, Type

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response, StreamingResponse
from fred_core import (
    ORGANIZATION_ID,
    AuthorizationError,
    DocumentPermission,
    KeycloakUser,
    OrganizationPermission,
    RebacEngine,
    Resource,
    TagPermission,
    TeamMetadataStore,
    TeamPermission,
    get_current_user,
)
from fred_core.common.team_id import TeamId
from fred_core.documents.document_structures import (
    DocumentMetadata,
    FileInfo,
    FileType,
    Identity,
    ProcessingStage,
    SourceInfo,
    SourceType,
    Tagging,
)
from fred_core.documents.session_attachments import lock_attachment_documents
from fred_core.kpi import KPIActor, KPIWriter
from fred_core.kpi.kpi_writer import to_kpi_actor
from fred_core.logs.context import bind_operation_context, operation_log_scope
from fred_core.scheduler import SchedulerBackend
from fred_core.security.delegation import holds_caller_role
from fred_core.security.oidc import is_conversation_fork_workload, require_own_credential_or_service
from fred_core.security.structure import is_service_agent
from langchain_core.documents import Document
from pydantic import BaseModel, Field
from sqlalchemy import text

from knowledge_flow_backend.application_context import ApplicationContext, get_kpi_writer, get_rebac_engine
from knowledge_flow_backend.common.structures import (
    IngestionProcessingProfile,
    Status,
)
from knowledge_flow_backend.core.processors.input.common.base_input_processor import InputValidationError
from knowledge_flow_backend.core.processors.input.excel_processor.excel_processor import ExcelProcessor
from knowledge_flow_backend.core.processors.input.fast_text_processor.base_fast_text_processor import (
    BaseFastTextProcessor,
    FastTextOptions,
    FastTextResult,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_email_processor import FastEmailProcessor
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_csv_processor import (
    FastLiteCsvProcessor,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_doc_processor import (
    FastLiteDocProcessor,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_docx_processor import (
    FastLiteDocxProcessor,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_image_processor import (
    FastLiteImageProcessor,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_odt_processor import (
    FastLiteOdtProcessor,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_pdf_processor import FastLitePdfProcessor
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_ppt_processor import (
    FastLitePptProcessor,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_pptx_processor import (
    FastLitePptxProcessor,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_plain_text_processor import (
    FastPlainTextProcessor,
)
from knowledge_flow_backend.core.processors.input.fast_text_processor.fast_spreadsheet_processor import (
    FastSpreadsheetProcessor,
)
from knowledge_flow_backend.core.processors.output.excel_processor.excel_table_registration_processor import ExcelTableRegistrationProcessor
from knowledge_flow_backend.core.processors.output.tabular_processor.tabular_processor import TabularProcessor
from knowledge_flow_backend.core.stores.vector.base_vector_store import (
    CHUNK_ID_FIELD,
    BaseVectorStore,
)
from knowledge_flow_backend.features.ingestion.attachment_preview import PreviewBusyError, delete_preview, read_owned_preview, store_preview
from knowledge_flow_backend.features.ingestion.attachment_references import attachment_sessions, register_attachment_ingestion
from knowledge_flow_backend.features.ingestion.ingestion_service import get_ingestion_service
from knowledge_flow_backend.features.scheduler.activities import output_process
from knowledge_flow_backend.features.scheduler.push_files_activities import push_input_process
from knowledge_flow_backend.features.scheduler.scheduler_service import IngestionTaskService
from knowledge_flow_backend.features.scheduler.scheduler_structures import (
    FileToProcess,
    FileToProcessWithoutUser,
)
from knowledge_flow_backend.features.tabular.artifacts import FAST_INGEST_SOURCE_TAG, document_artifact_prefix, read_tabular_artifact, read_tabular_multi_artifact
from knowledge_flow_backend.features.tag.synchronized import refuse_if_synchronized_by_id

logger = logging.getLogger(__name__)
_SVG_FAST_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="svg-fast")
_SVG_FAST_ADMISSION_TIMEOUT_S = 30


async def _authorize_fast_ingest_delete(
    rebac: RebacEngine,
    user: KeycloakUser,
    document_uid: str,
    vector_store: BaseVectorStore,
    *,
    owner_id: str | None = None,
    allow_platform_bypass: bool = True,
) -> bool:
    """Authorize a fast-ingest artifact delete. Returns whether the caller was
    authorized via the platform-admin bypass rather than by owning the
    document — the caller must thread this into every subsequent per-document
    ownership check for this request (`_delete_attachment_tabular_dataset`),
    or a platform-driven delete on someone else's document silently no-ops
    downstream instead of acting.

    Fast-ingested attachments carry no ReBAC tuple, so a document-level READ
    check can never resolve for them: classification (tagged documents
    refused outright; otherwise tabular ownership via `uploaded_by`, or
    vectors-only ownership via the chunk's own `scope`/`user_id`) always runs
    first, for every caller including the platform-admin bypass
    (`can_manage_platform`, e.g. the control-plane lifecycle worker erasing a
    session's attachments). The bypass only ever waives *ownership* within a
    branch, never the classification that reaches it — a forged or mistaken
    `document_uid` naming a real corpus document (control-plane does not
    itself verify that association) is refused regardless of caller. Full
    rationale: DESIGN.md, "Session-Scoped Attachment Datasets".
    """
    is_platform_admin = allow_platform_bypass and await rebac.has_user_permission(user, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID)

    def deny() -> AuthorizationError:
        return AuthorizationError(user.uid, DocumentPermission.DELETE.value, Resource.DOCUMENTS)

    if is_service_agent(user) and not is_platform_admin:
        raise deny()
    metadata = await ApplicationContext.get_instance().get_metadata_store().get_metadata_by_uid(document_uid)

    if metadata is not None and metadata.tags.tag_ids:
        raise deny()

    if metadata is not None and metadata.source_tag == FAST_INGEST_SOURCE_TAG and (read_tabular_artifact(metadata) is not None or read_tabular_multi_artifact(metadata) is not None):
        if owner_id is not None and metadata.identity.uploaded_by != owner_id:
            raise deny()
        if is_platform_admin:
            return True
        if metadata.identity.uploaded_by == user.uid:
            return False
        raise deny()

    if metadata is not None:
        # Untagged, but not a recognized fast-ingest tabular artifact either —
        # not classifiable as an attachment. Refuse regardless of caller.
        raise deny()

    if is_platform_admin:
        if await asyncio.to_thread(vector_store.is_session_scoped_document, document_uid) and (
            owner_id is None or await asyncio.to_thread(vector_store.may_delete_session_document, document_uid, owner_id)
        ):
            return True
        raise deny()
    if await asyncio.to_thread(vector_store.may_delete_session_document, document_uid, user.uid):
        return False
    raise deny()


async def _authorize_upload_targets(user: KeycloakUser, tags: List[str]) -> None:
    """Every target folder must be one this caller may write in, and not a machine's.

    Every right is checked before any folder is read, so a caller holding none is
    told that and never learns from a refusal which folders a machine fills. A
    machine writing into its own library needs no second pass at all.
    """
    for tag_id in tags:
        await get_rebac_engine().check_user_permission_or_raise(user, TagPermission.UPDATE, tag_id)
    if not tags or (is_service_agent(user) and not holds_caller_role(user)):
        return

    tag_store = ApplicationContext.get_instance().get_tag_store()
    for tag_id in tags:
        await refuse_if_synchronized_by_id(tag_store, tag_id, user)


class ImportConflictDecision(str, Enum):
    """What the user answered about a file whose name the folder already holds."""

    OVERWRITE = "overwrite"
    SKIP = "skip"


@dataclasses.dataclass(frozen=True)
class ImportPlan:
    """What each file of one import is to become, decided before any write.

    Names absent from every field are ordinary new documents. The plan is
    resolved once per request rather than per file: the question is one query
    for the whole batch, and a decision taken mid-batch would already be as
    stale as one taken at its start.
    """

    overwrite_uid: Dict[str, str]
    """File name → the document uid it replaces, keeping that document's identity."""

    skipped: List[str]
    """The user chose to keep the document already there; import nothing."""

    undecided: List[str]
    """Conflicts with no answer — most often a name taken since the user was
    asked. Never resolved on their behalf."""

    ambiguous: List[str]
    """The folder holds more than one document under that name, so "the
    existing document" does not identify one. Reachable by adding a document to
    a folder that already holds its name — `add_tag_id_to_document` has no
    collision guard, unlike `rename_document`."""


EMPTY_IMPORT_PLAN = ImportPlan(overwrite_uid={}, skipped=[], undecided=[], ambiguous=[])


async def _plan_import(filenames: List[str], tags: List[str], decisions: Dict[str, ImportConflictDecision]) -> ImportPlan:
    """Ask the destination folder which of these names it already holds, and
    pair each answer with what the user decided about it.

    Scoped to the folder the documents land in — its first tag.
    """
    destination = tags[0] if tags else None
    if not destination:
        return EMPTY_IMPORT_PLAN

    store = ApplicationContext.get_instance().get_metadata_store()
    held = await store.document_uids_by_name_in_tag(destination, filenames)
    if not held:
        return EMPTY_IMPORT_PLAN

    overwrite_uid: Dict[str, str] = {}
    skipped: List[str] = []
    undecided: List[str] = []
    ambiguous: List[str] = []
    for filename in dict.fromkeys(filenames):
        uids = held.get(filename)
        if not uids:
            continue
        decision = decisions.get(filename)
        if decision is None:
            undecided.append(filename)
        elif decision is ImportConflictDecision.SKIP:
            skipped.append(filename)
        elif len(uids) > 1:
            ambiguous.append(filename)
        else:
            overwrite_uid[filename] = uids[0]
    return ImportPlan(overwrite_uid=overwrite_uid, skipped=skipped, undecided=undecided, ambiguous=ambiguous)


UNDECIDED_CONFLICT_MESSAGE = "A document named '{filename}' already exists in this folder. Choose to overwrite it or to keep it."
AMBIGUOUS_CONFLICT_MESSAGE = "This folder holds more than one document named '{filename}'. Rename or delete one of them before importing again."


STEP_UPLOAD_PREPARATION = "upload preparation"
STEP_QUEUED_FOR_PROCESSING = "queued for processing"
STEP_PROCESSING = "processing"
STEP_FINISHED = "Finished"


class IngestionInput(BaseModel):
    tags: List[str] = []
    source_tag: str = "fred"
    profile: IngestionProcessingProfile | None = None
    # Keyed by file name: a batch never repeats one (the client splits a
    # repeated leaf name across batches), so the name identifies the file.
    conflict_decisions: Dict[str, ImportConflictDecision] = {}


class QuotaPrecheckRequest(BaseModel):
    """A declared upload batch to check against storage quota BEFORE any byte
    is uploaded (#2360). Sizes come from the client (`File.size`) and can lie —
    the post-receive check in the upload endpoints stays the enforcement point;
    this is a UX/bandwidth optimization that lets the caller reject a whole
    batch up front instead of file by file after transfer.

    `team_id` covers destinations whose tags don't exist yet at precheck time
    (a folder dropped at a team corpus root); "personal" means no team.
    """

    tags: List[str] = []
    team_id: Optional[str] = None
    total_size: int = Field(..., ge=0)


class QuotaPrecheckResponse(BaseModel):
    """Verdict for a quota precheck; scope/owner/current/limit are only set on
    denial (the numbers of the first owner whose quota the batch would blow)."""

    allowed: bool
    scope: Optional[Literal["team", "personal"]] = None
    owner_id: Optional[str] = None
    current: Optional[int] = None
    limit: Optional[int] = None


class ImportDestinationNames(BaseModel):
    """The names one import wants to write into one destination folder.

    An import can target several folders at once (a dropped directory becomes
    one folder per subdirectory), so the check is asked per destination.
    """

    tag_id: str
    names: List[str] = []


class ImportNameConflicts(BaseModel):
    """The subset of `names` that folder `tag_id` already holds."""

    tag_id: str
    names: List[str]


class ImportNameCheckRequest(BaseModel):
    destinations: List[ImportDestinationNames] = []


class ImportNameCheckResponse(BaseModel):
    """Only the destinations with at least one conflict are listed; an import
    with nothing to resolve gets an empty list."""

    conflicts: List[ImportNameConflicts] = []


class FastIngestResponse(BaseModel):
    """Result of one fast-ingested chat attachment (`POST /fast/ingest`).

    `tabular_available` is true for new CSV and Excel attachments, whose
    complete datasets are stored without vector previews. A failed build
    rejects the upload rather than returning an unusable attachment.
    """

    document_uid: str
    chunks: int
    total_chars: int
    truncated: bool
    scope: str
    summary_md: str
    summary_chars: int
    summary_truncated: bool
    tabular_available: bool


class ProcessingProgress(BaseModel):
    """
    Represents the progress of a file processing operation. It is used to report in
    real-time the status of the processing pipeline to the REST remote client.
    Attributes:
        step (str): The current step in the processing pipeline.
        filename (str): The name of the file being processed.
        status (str): The status of the processing operation.
        document_uid (Optional[str]): A unique identifier for the document, if available.

    Steps are emitted as high-level phases:
        - upload preparation
        - queued for processing
        - processing
        - Finished
    """

    step: str
    filename: str
    status: Status
    error: Optional[str] = None
    document_uid: Optional[str] = None
    task_id: Optional[str] = None


def _dynamic_import_processor(class_path: str):
    """
    Lightweight dynamic import helper for processor classes.

    We keep this local to avoid exposing ApplicationContext internals while
    still allowing admins to assemble pipelines from known processor classes.
    """
    module_path, class_name = class_path.rsplit(".", 1)
    module = __import__(module_path, fromlist=[class_name])
    return getattr(module, class_name)


def upload_basename(raw_filename: str | None) -> str:
    """Leaf name of a client-supplied upload filename.

    Browsers upload a file picked out of a folder (a `webkitdirectory` input or
    a dropped directory) under its RELATIVE path as the multipart filename, and
    a hostile client can send `../` segments outright — the raw value must never
    reach a filesystem path.
    """
    leaf = (raw_filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    return leaf if leaf not in ("", ".", "..") else "uploaded_file"


def uploadfile_to_path(file: UploadFile, *, filename: str | None = None) -> pathlib.Path:
    """
    Persist one uploaded file into a single temporary work directory.

    Why this exists:
    - Large uploads should be written once to disk and then reused by the rest
      of the ingestion pipeline.
    - Keeping the file under `<temp>/input/` preserves the existing workdir
      layout expected by downstream processors.

    How to use:
    - Pass the FastAPI `UploadFile`.
    - The returned path always points to `<temp>/input/<filename>`.
    - `filename` overrides the multipart name for a caller that names the
      document itself rather than letting the upload name it. It goes through
      the same leaf-name reduction, so an override is no more trusted than a
      browser's.
    """
    tmp_dir = pathlib.Path(tempfile.mkdtemp()) / "input"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    tmp_path = tmp_dir / upload_basename(filename if filename is not None else file.filename)
    with open(tmp_path, "wb") as f_out:
        shutil.copyfileobj(file.file, f_out)
    return tmp_path


def cleanup_uploaded_temp_file(file_path: pathlib.Path) -> None:
    """
    Remove one temporary upload work directory created by `uploadfile_to_path`.

    Why this exists:
    - End-to-end ingestion persists uploads into the shared content store, so
      the API-side temporary workdir should be deleted once that hand-off or
      synchronous processing path finishes.
    - Keeping one cleanup helper avoids duplicating slightly different `/tmp`
      deletion logic across ingestion endpoints.

    How to use:
    - Pass the exact path returned by `uploadfile_to_path(...)`.
    - The helper removes the parent temporary workdir recursively with
      best-effort logging and never raises on cleanup failures.

    Example:
    - `cleanup_uploaded_temp_file(uploadfile_to_path(file))`
    """
    temp_root = file_path.parent.parent
    try:
        if temp_root.exists():
            shutil.rmtree(temp_root)
    except Exception:  # noqa: BLE001
        logger.warning("Failed to clean up temporary upload workdir: %s", temp_root, exc_info=True)


def cleanup_uploaded_temp_file_after(pending_save: asyncio.Future[None] | None, file_path: pathlib.Path) -> None:
    """
    Same as `cleanup_uploaded_temp_file`, but waits for a content-store write still
    running in a worker thread: cancelling the request cannot stop that thread, so
    deleting the workdir right away would pull its input out from under it.
    """
    if pending_save is None or pending_save.done():
        cleanup_uploaded_temp_file(file_path)
        return

    def _after_save(task: asyncio.Future[None]) -> None:
        if not task.cancelled() and task.exception() is not None:
            logger.warning("Content-store write failed after its upload request was cancelled", exc_info=task.exception())
        cleanup_uploaded_temp_file(file_path)

    pending_save.add_done_callback(_after_save)


async def resolve_tag_owners(tags: List[str], user: KeycloakUser) -> tuple[set[str], set[str]]:
    """Resolve the owning team(s) and personal-space user(s) for a list of tag ids.

    Team ownership prefers ReBAC, falling back to team metadata by `tag.owner_id`;
    a tag resolving to neither is personal. One path, so quota enforcement and
    task `team_id` tagging agree on who owns a tag, whichever surface asks.
    """
    tag_store = ApplicationContext.get_instance().get_tag_store()
    rebac = ApplicationContext.get_instance().get_rebac_engine()

    team_ids: set[str] = set()
    user_ids: set[str] = set()
    for tag_id in tags:
        tag = await tag_store.get_tag_by_id(tag_id)
        if not tag or not tag.owner_id:
            continue

        resolved_for_tag: list[str] = []
        try:
            from fred_core import RebacDisabledResult, RebacReference, RelationType, Resource

            subjects = await rebac.lookup_subjects(RebacReference(type=Resource.TAGS, id=tag.id), RelationType.OWNER, Resource.TEAM)
            if not isinstance(subjects, RebacDisabledResult) and subjects:
                for sub in subjects:
                    resolved_for_tag.append(sub.id)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Could not resolve team owners via ReBAC for tag '%s'; falling back to team metadata lookup: %s",
                tag.id,
                exc,
            )

        if not resolved_for_tag:
            try:
                engine = ApplicationContext.get_instance().get_pg_async_engine()
                store = TeamMetadataStore(engine)
                meta = await store.get_by_team_id(TeamId(tag.owner_id))
                if meta is not None:
                    resolved_for_tag.append(tag.owner_id)
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Could not confirm team ownership for tag '%s' via team metadata lookup: %s",
                    tag.id,
                    exc,
                )

        if resolved_for_tag:
            for t_id in resolved_for_tag:
                if t_id.startswith("personal-"):
                    user_ids.add(t_id[len("personal-") :])
                else:
                    team_ids.add(t_id)
        else:
            owner_id = tag.owner_id
            if owner_id == "personal" or owner_id is None:
                owner_id = user.uid
            elif owner_id.startswith("personal-"):
                owner_id = owner_id[len("personal-") :]
            user_ids.add(owner_id)

    if len(team_ids) == 1:
        bind_operation_context(team_id=next(iter(team_ids)))
    elif team_ids or user_ids:
        bind_operation_context(clear=("team_id",))
    return team_ids, user_ids


class IngestionController:
    """
    Controller for handling ingestion-related operations.
    This controller provides endpoints for uploading and processing documents.
    """

    def _build_fast_text_registry(self) -> Dict[str, Type[BaseFastTextProcessor]]:
        cfg = ApplicationContext.get_instance().get_config()
        registry: Dict[str, Type[BaseFastTextProcessor]] = {}
        if cfg.attachment_processors:
            # Watch out this makes it possible to configure arbitrary class paths, but since this is an admin-level config and we require the classes to be a known base type.
            # More importantly the processors in action here must absolutely be fast and lightweight, so we don't want to allow arbitrary processor classes that might do heavy
            # processing or have large dependencies. These fast processors re used whenever user attach files to their conversations, so they need to be optimized for speed and low resource usage
            # to keep the user experience smooth.
            for entry in cfg.attachment_processors:
                cls = _dynamic_import_processor(entry.class_path)
                if not issubclass(cls, BaseFastTextProcessor):
                    raise TypeError(f"{entry.class_path} is not a BaseFastTextProcessor")
                suffix = entry.suffix.lower()
                if suffix.startswith("*."):
                    suffix = suffix[1:]
                registry[suffix] = cls
        if not registry:
            registry[".pdf"] = FastLitePdfProcessor
            registry[".docx"] = FastLiteDocxProcessor
            registry[".doc"] = FastLiteDocProcessor
            registry[".odt"] = FastLiteOdtProcessor
            registry[".pptx"] = FastLitePptxProcessor
            registry[".ppt"] = FastLitePptProcessor
            registry[".csv"] = FastLiteCsvProcessor
            registry[".txt"] = FastPlainTextProcessor
            registry[".md"] = FastPlainTextProcessor
            registry[".xlsx"] = FastSpreadsheetProcessor
            registry[".xls"] = FastSpreadsheetProcessor
            registry[".xlsm"] = FastSpreadsheetProcessor
            registry[".png"] = FastLiteImageProcessor
            registry[".jpg"] = FastLiteImageProcessor
            registry[".jpeg"] = FastLiteImageProcessor
            registry[".gif"] = FastLiteImageProcessor
            registry[".bmp"] = FastLiteImageProcessor
            registry[".svg"] = FastLiteImageProcessor
            registry[".webp"] = FastLiteImageProcessor
            registry[".ico"] = FastLiteImageProcessor
            registry[".msg"] = FastEmailProcessor
            registry[".eml"] = FastEmailProcessor
        logger.info(f"[INGESTION][FAST TEXT] Fast text processor registry: {registry}")
        return registry

    def _get_fast_text_processor(self, filename: str) -> BaseFastTextProcessor:
        ext = pathlib.Path(filename).suffix.lower()
        processor_class = self._fast_text_registry.get(ext) or self._fast_text_registry.get("*")
        if processor_class is None:
            raise HTTPException(status_code=400, detail=f"No fast text processor configured for '{ext or filename}'")
        class_path = f"{processor_class.__module__}.{processor_class.__name__}"
        if class_path not in self._fast_text_instances:
            self._fast_text_instances[class_path] = processor_class()
        return self._fast_text_instances[class_path]

    async def _extract_fast_text(self, filename: str, raw_path: pathlib.Path, options: FastTextOptions, *, keep_image_preview: bool = False) -> FastTextResult:
        processor = self._get_fast_text_processor(filename)
        if not isinstance(processor, FastLiteImageProcessor):
            return await asyncio.to_thread(processor.extract, raw_path, options=options)

        extract_image = partial(processor.extract, raw_path, options=options, keep_preview=keep_image_preview)
        if pathlib.Path(filename).suffix.lower() == ".svg":
            try:
                await asyncio.wait_for(self._svg_fast_slots.acquire(), timeout=_SVG_FAST_ADMISSION_TIMEOUT_S)
            except TimeoutError:
                logger.warning("[IMAGE] SVG vision queue full for %s; indexing markup facts only", filename)
                return await asyncio.to_thread(extract_image, use_vision=False)
            # Keep SVG render waits out of the shared executor used by other uploads.
            try:
                loop = asyncio.get_running_loop()
                work = loop.run_in_executor(_SVG_FAST_EXECUTOR, extract_image)
                try:
                    return await asyncio.shield(work)
                except asyncio.CancelledError:
                    # The worker still needs its temp file and admission permit.
                    while not work.done():
                        try:
                            await asyncio.shield(work)
                        except asyncio.CancelledError:
                            continue
                        except Exception:
                            break
                    if not work.cancelled():
                        work.exception()
                    raise
            finally:
                self._svg_fast_slots.release()
        return await asyncio.to_thread(extract_image)

    def _preload_uploaded_files(self, files: List[UploadFile]) -> list[tuple[str, pathlib.Path]]:
        preloaded_files: list[tuple[str, pathlib.Path]] = []
        for file in files:
            filename = upload_basename(file.filename)
            input_temp_file = uploadfile_to_path(file)
            logger.info(f"File {filename} saved to temp storage at {input_temp_file}")
            preloaded_files.append((filename, input_temp_file))
        return preloaded_files

    @staticmethod
    def _plan_events(plan: ImportPlan) -> list[str]:
        """One event per file the plan excludes, emitted before the import starts.

        A skip and an unanswered conflict are both outcomes, not failures: the
        client shows the first as "kept the existing document" and the second
        as still awaiting an answer.
        """
        events: list[str] = []
        for filename in plan.skipped:
            events.append(IngestionController._progress_event(step=STEP_UPLOAD_PREPARATION, status=Status.IGNORED, filename=filename))
        for filename in plan.undecided:
            events.append(
                IngestionController._progress_event(
                    step=STEP_UPLOAD_PREPARATION,
                    status=Status.CONFLICT,
                    filename=filename,
                    error=UNDECIDED_CONFLICT_MESSAGE.format(filename=filename),
                )
            )
        for filename in plan.ambiguous:
            events.append(
                IngestionController._progress_event(
                    step=STEP_UPLOAD_PREPARATION,
                    status=Status.FAILED,
                    filename=filename,
                    error=AMBIGUOUS_CONFLICT_MESSAGE.format(filename=filename),
                )
            )
        return events

    @staticmethod
    def _files_to_import(preloaded_files: list[tuple[str, pathlib.Path]], plan: ImportPlan) -> list[tuple[str, pathlib.Path]]:
        """Drop the files the plan excludes, releasing their temporary copies —
        nothing downstream will reach the `finally` that normally does it."""
        excluded = set(plan.skipped) | set(plan.undecided) | set(plan.ambiguous)
        kept: list[tuple[str, pathlib.Path]] = []
        for filename, input_temp_file in preloaded_files:
            if filename in excluded:
                cleanup_uploaded_temp_file(input_temp_file)
            else:
                kept.append((filename, input_temp_file))
        return kept

    def _scheduler_backend(self) -> SchedulerBackend:
        if self.scheduler_task_service is None:
            return SchedulerBackend.MEMORY
        return ApplicationContext.get_instance().get_scheduler_backend()

    @staticmethod
    def _format_exception_message(exc: Exception) -> str:
        if isinstance(exc, InputValidationError):
            return str(exc)
        return f"{type(exc).__name__}: {str(exc).strip() or 'No error message'}"

    @staticmethod
    def _progress_event(
        *,
        step: str,
        status: Status,
        filename: str,
        document_uid: Optional[str] = None,
        error: Optional[str] = None,
    ) -> str:
        return (
            ProcessingProgress(
                step=step,
                status=status,
                filename=filename,
                document_uid=document_uid,
                error=error,
            ).model_dump_json()
            + "\n"
        )

    async def _store_fast_vectors(self, *, document_uid: str, docs: list[Document]) -> tuple[str, int]:
        payload = {"documents": [{"page_content": d.page_content, "metadata": d.metadata} for d in docs]}
        if self.scheduler_task_service is None:
            ids = self.vector_store.add_documents(docs)
            chunks = len(ids) if isinstance(ids, (list, tuple, set)) else len(docs)
            return SchedulerBackend.MEMORY.value, chunks

        result = await self.scheduler_task_service.store_fast_vectors(payload=payload)
        chunks = int((result or {}).get("chunks", len(docs)))
        return self._scheduler_backend().value, chunks

    async def _delete_fast_vectors(self, *, document_uid: str) -> str:
        if self.scheduler_task_service is None:
            self.vector_store.delete_vectors_for_document(document_uid=document_uid)
            return SchedulerBackend.MEMORY.value

        await self.scheduler_task_service.delete_fast_vectors(payload={"document_uid": document_uid})
        return self._scheduler_backend().value

    async def _build_attachment_tabular_dataset(
        self,
        *,
        user: KeycloakUser,
        document_uid: str,
        filename: str,
        raw_path: pathlib.Path,
    ) -> None:
        """
        Build a SQL-queryable `tabular_v1` dataset for one CSV chat attachment.

        Why this exists:
        - Chat-attached CSVs get the same DuckDB/Parquet dataset corpus CSV
          ingestion produces, so the tabular tools can answer precise
          questions (counts, filters, aggregates) the fast-text markdown
          preview cannot (DESIGN.md, "Session-Scoped Attachment Datasets").

        How to use:
        - Call with the raw upload path, before it is cleaned up.
        - Raises on failure — deliberately not best-effort. CSV attachments
          skip vector-chunking entirely (DESIGN.md, "Session-Scoped
          Attachment Datasets"), so there is no fallback retrieval path left
          if this fails; the caller must reject the upload rather than
          accept an attachment the agent can neither search nor query,
          exactly like the "no text could be extracted" empty-file check
          above.
        - Reuses the upload `document_uid` so the bracketed id given to the
          agent resolves to this SQL dataset.
        - Persists metadata with no tags, so no ReBAC tuple is created —
          `TabularService._resolve_owned_attachment_dataset` authorizes this
          document class by ownership metadata instead.
        - Builds `DocumentMetadata` directly rather than going through
          `IngestionService.extract_metadata()`/`process_metadata()`: those
          assume a corpus document. `process_metadata()`
          requires `source_tag` to resolve against the operator-configured
          `document_sources` registry (`resolve_source_type`), which a chat
          attachment was never meant to be a member of.
        - Not atomic (P2, codex review): `TabularProcessor.process()` uploads
          the Parquet object to `content_store` before returning — updating
          `metadata.extensions["tabular_v1"]` in memory only, shared,
          unchanged code also used by corpus ingestion — so metadata
          persistence below is a genuinely separate step that can fail after
          the artifact already exists. Every cleanup path (delete, corpus
          audit) is metadata-driven, so an artifact with no metadata row
          pointing at it can never be found again on its own. If persistence
          fails here, the just-uploaded artifact is deleted directly before
          re-raising, rather than left as a permanent orphan.
        """
        metadata = DocumentMetadata(
            identity=Identity(document_name=filename, document_uid=document_uid, title=filename, uploaded_by=user.uid),
            source=SourceInfo(source_type=SourceType.PUSH, source_tag=FAST_INGEST_SOURCE_TAG),  # type: ignore[reportCallIssue]  # basedpyright doesn't recognize Field(None, ...) positional defaults as satisfying SourceInfo's synthesized __init__; pull_location genuinely defaults to None (document_structures.py) -- same false positive as scripts/seed_synthetic_corpus.py:119
            file=FileInfo(file_type=FileType.CSV, mime_type="text/csv"),
            tags=Tagging(tag_ids=[]),
        )
        await asyncio.to_thread(self._tabular_processor.process, str(raw_path), metadata, emit_pointer_chunk=False)
        try:
            await self.service.metadata_service.save_document_metadata(user, metadata)
        except Exception:
            logger.warning(
                "[FAST TEXT][INGEST] Metadata save failed after Parquet upload for doc_uid=%s; deleting the orphaned artifact",
                document_uid,
                exc_info=True,
            )
            try:
                await asyncio.to_thread(self._delete_tabular_artifact_objects, document_uid=document_uid)
            except Exception:
                # Best-effort: a failure here must not mask the metadata-save
                # error below, which is what the caller actually needs to see.
                logger.warning(
                    "[FAST TEXT][INGEST] Failed to delete orphaned artifact for doc_uid=%s",
                    document_uid,
                    exc_info=True,
                )
            raise

    async def _build_attachment_excel_dataset(self, *, user: KeycloakUser, document_uid: str, filename: str, raw_path: pathlib.Path) -> str:
        """Run the corpus Excel processors and persist their table roadmap."""
        metadata = DocumentMetadata(
            identity=Identity(document_name=filename, document_uid=document_uid, title=filename, uploaded_by=user.uid),
            source=SourceInfo(source_type=SourceType.PUSH, source_tag=FAST_INGEST_SOURCE_TAG),  # type: ignore[reportCallIssue]
            file=FileInfo(
                file_type=FileType.XLSX,
                mime_type={
                    ".xls": "application/vnd.ms-excel",
                    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
                }[pathlib.Path(filename).suffix.lower()],
            ),
            tags=Tagging(tag_ids=[]),
        )

        def build() -> str:
            with tempfile.TemporaryDirectory(prefix="fred-attachment-excel-") as temporary:
                output_dir = pathlib.Path(temporary) / "output"
                converted = ExcelProcessor().convert_file_to_markdown(raw_path, output_dir, document_uid)
                entries = json.loads((output_dir / "tables.json").read_text(encoding="utf-8"))
                if not entries or any(not entry.get("object_key") for entry in entries):
                    raise ValueError("Workbook contains no complete set of queryable tables")
                ExcelTableRegistrationProcessor().process(converted["md_file"], metadata)
                artifact = read_tabular_multi_artifact(metadata)
                if artifact is None or not artifact.tables:
                    raise ValueError("Workbook contains no queryable table")
                ApplicationContext.get_instance().get_content_store().save_output(document_uid, output_dir)
                metadata.mark_stage_done(ProcessingStage.PREVIEW_READY)
                return pathlib.Path(converted["md_file"]).read_text(encoding="utf-8")

        try:
            preview = await asyncio.to_thread(build)
            await self.service.metadata_service.save_document_metadata(user, metadata)
            return preview
        except Exception:
            try:
                await asyncio.to_thread(self._delete_tabular_artifact_objects, document_uid=document_uid)
                await asyncio.to_thread(ApplicationContext.get_instance().get_content_store().delete_content, document_uid)
            except Exception:
                logger.warning("Failed to clean up Excel attachment artifacts for %s", document_uid, exc_info=True)
            try:
                await ApplicationContext.get_instance().get_metadata_store().delete_metadata(document_uid)
            except Exception:
                logger.warning("Failed to clean up Excel attachment metadata for %s", document_uid, exc_info=True)
            raise

    async def _delete_fast_ingest_artifacts(
        self,
        *,
        user: KeycloakUser,
        document_uid: str,
        storage_key: str | None,
        is_platform_bypass: bool,
    ) -> str:
        """
        Delete one fast-ingested document's retrieval artifacts.

        Why this exists:
        - chat attachments need a single cleanup path for the retrieval artifacts

        How to use:
        - call from the DELETE `/fast/delete/{document_uid}` route
        - `is_platform_bypass` must be the value `_authorize_fast_ingest_delete`
          already returned for this same request — e.g. scheduled conversation
          erasure (CTRLP-12) authenticates as a minted platform service
          bearer, never as the document's own uploader, so the tabular
          cleanup below must honor the same bypass its caller was already
          granted instead of re-deriving ownership and silently no-oping.

        Note: `storage_key` is accepted for backward-compatible call sites but ignored —
        chat attachments no longer store a raw copy in workspace storage (FILES-04).
        """

        del storage_key
        backend = await self._delete_fast_vectors(document_uid=document_uid)
        await asyncio.to_thread(delete_preview, ApplicationContext.get_instance().get_content_store(), document_uid)
        await self._delete_attachment_tabular_dataset(user=user, document_uid=document_uid, is_platform_bypass=is_platform_bypass)
        return backend

    @staticmethod
    async def _store_attachment_preview(*, document_uid: str, image: bytes) -> None:
        # Best effort: without a preview the agent still answers from the description.
        try:
            if await asyncio.to_thread(store_preview, ApplicationContext.get_instance().get_content_store(), document_uid, image):
                logger.info("[FAST TEXT][INGEST] Stored image preview doc_uid=%s bytes=%d", document_uid, len(image))
            else:
                logger.warning("[FAST TEXT][INGEST] Image preview not stored, over the size cap: doc_uid=%s bytes=%d", document_uid, len(image))
        except Exception:
            logger.warning("[FAST TEXT][INGEST] Could not store image preview doc_uid=%s", document_uid, exc_info=True)

    async def _delete_attachment_tabular_dataset(self, *, user: KeycloakUser, document_uid: str, is_platform_bypass: bool) -> None:
        """
        Delete one attachment's tabular dataset, if it has one. Raises on
        failure rather than swallowing it — a caught-and-logged failure here
        used to report a successful erasure upstream with the dataset still
        orphaned and nothing left to retry it.

        Re-verifies ownership itself rather than trusting the caller's
        authorization (same test as `TabularService._resolve_owned_attachment_dataset`),
        including the tags check, since `_authorize_fast_ingest_delete`'s
        chunk-count fallback was designed for a different document class and
        `is_platform_bypass` must be threaded in rather than re-derived — see
        `_authorize_fast_ingest_delete`'s docstring and DESIGN.md,
        "Session-Scoped Attachment Datasets", for why.

        Deletes the Parquet objects and metadata row directly rather than
        `MetadataService.delete_document_and_artifacts_trusted`: that method
        also releases storage-quota accounting, which requires a live
        Postgres engine even to determine there is nothing to release for a
        tagless, quota-exempt attachment.
        """
        context = ApplicationContext.get_instance()
        metadata_store = context.get_metadata_store()
        metadata = await metadata_store.get_metadata_by_uid(document_uid)
        if metadata is None or (read_tabular_artifact(metadata) is None and read_tabular_multi_artifact(metadata) is None):
            return
        if metadata.source_tag != FAST_INGEST_SOURCE_TAG:
            return
        if metadata.tags.tag_ids:
            return
        if not is_platform_bypass and metadata.identity.uploaded_by != user.uid:
            return
        await asyncio.to_thread(self._delete_tabular_artifact_objects, document_uid=document_uid)
        if read_tabular_multi_artifact(metadata) is not None:
            await asyncio.to_thread(context.get_content_store().delete_content, document_uid)
        await metadata_store.delete_metadata(document_uid)

    @staticmethod
    def _delete_tabular_artifact_objects(*, document_uid: str) -> None:
        """
        Delete every Parquet object under one document's tabular-artifact prefix.

        Why this exists:
        - Shared by the normal delete path and `_build_attachment_tabular_dataset`'s
          own compensating cleanup: both need to remove a document's Parquet
          object(s) directly from `content_store`, independent of whatever
          state (or absence) the metadata row is in.
        - Synchronous on purpose: `content_store.list_objects`/`delete_object`
          are blocking network calls (GCS/MinIO SDKs). Both call sites run it
          through `asyncio.to_thread` (P2, codex review) rather than await it
          directly, so a slow object-store round trip doesn't stall the
          event loop.
        """
        context = ApplicationContext.get_instance()
        content_store = context.get_content_store()
        artifacts_prefix = context.get_config().storage.tabular_store.artifacts_prefix
        prefix = document_artifact_prefix(artifacts_prefix=artifacts_prefix, document_uid=document_uid)
        for stored_object in content_store.list_objects(prefix):
            content_store.delete_object(stored_object.key)

    async def _resolve_tag_owners(self, tags: List[str], user: KeycloakUser) -> tuple[set[str], set[str]]:
        return await resolve_tag_owners(tags, user)

    async def _evaluate_quota(
        self,
        total_upload_size: int,
        tags: List[str],
        user: KeycloakUser,
        extra_team_ids: Optional[set[str]] = None,
    ) -> QuotaPrecheckResponse:
        """Would `total_upload_size` bytes exceed the owning team's or user's quota?

        Single implementation behind both the pre-receive precheck endpoint
        (declared sizes) and the post-receive upload enforcement
        (`_check_quota_before_upload`), so the two can never drift (#2360).

        A tagless batch is checked against the caller's personal quota, not
        exempt: `tags` defaults to `[]`, so returning early here let any caller
        bypass quota entirely by omitting tags (#2150). `extra_team_ids` covers
        owners whose tags don't exist yet (a folder dropped at a team corpus
        root prechecks before its library tags are created).

        Fail CLOSED on unreadable counters: treating a store error as 0 turned
        any transient blip into a full quota bypass (#2150 review) — those
        paths still raise (400 malformed owner / 503 unverifiable) rather than
        answering allowed.
        """
        if total_upload_size <= 0:
            return QuotaPrecheckResponse(allowed=True)

        team_ids, user_ids = await self._resolve_tag_owners(tags, user)
        if extra_team_ids:
            team_ids |= extra_team_ids
        if not team_ids and not user_ids:
            user_ids = {user.uid}

        cfg = ApplicationContext.get_instance().get_config()

        if team_ids:
            default_limit = cfg.app.default_team_max_resources_storage_size
            engine = ApplicationContext.get_instance().get_pg_async_engine()
            store = TeamMetadataStore(engine)
            for team_id in team_ids:
                allowed, current, max_size = await store.check_quota(TeamId(team_id), total_upload_size, default_limit=default_limit)
                if not allowed:
                    return QuotaPrecheckResponse(allowed=False, scope="team", owner_id=team_id, current=current, limit=max_size)

        personal_limit = cfg.app.personal_max_resources_storage_size
        if user_ids and personal_limit is not None and personal_limit > 0:
            from uuid import UUID

            from fred_core import get_user_store

            user_store = get_user_store()
            for user_id_str in user_ids:
                try:
                    user_uuid = UUID(user_id_str)
                except ValueError:
                    logger.warning("Cannot check personal quota for malformed user id '%s'; rejecting upload", user_id_str)
                    raise HTTPException(status_code=400, detail="Cannot resolve the storage owner for this upload.")
                try:
                    user_row = await user_store.find_user_by_id(user_uuid)
                except Exception as exc:  # noqa: BLE001
                    logger.warning("Could not read personal storage usage for '%s'; rejecting upload: %s", user_id_str, exc)
                    raise HTTPException(status_code=503, detail="Storage quota cannot be verified right now; please retry.")
                current = user_row.current_resources_storage_size or 0 if user_row else 0

                if current + total_upload_size > personal_limit:
                    return QuotaPrecheckResponse(allowed=False, scope="personal", owner_id=user_id_str, current=current, limit=personal_limit)

        return QuotaPrecheckResponse(allowed=True)

    @staticmethod
    async def _replaced_bytes(plan: ImportPlan) -> int:
        """How much the documents this import replaces already occupy.

        Read at the same moment as the rest of the check, so a document deleted
        since the plan was drawn simply credits nothing.
        """
        if not plan.overwrite_uid:
            return 0
        store = ApplicationContext.get_instance().get_metadata_store()
        total = 0
        for document_uid in plan.overwrite_uid.values():
            replaced = await store.get_metadata_by_uid(document_uid)
            if replaced and replaced.file:
                total += replaced.file.file_size_bytes or 0
        return total

    async def _check_quota_before_upload(self, files: List[UploadFile], tags: List[str], user: KeycloakUser, plan: ImportPlan = EMPTY_IMPORT_PLAN) -> None:
        """Reject (400) an upload that would exceed the owning team's or user's
        quota. Post-receive enforcement point — the sizes are read from the
        actually-received files, unlike the client-declared precheck. Kept even
        with the precheck in place: declared sizes can lie.

        What the import costs is not what it carries: a file the plan leaves out
        is never stored, and one replacing a document costs the difference
        between the two. Charging the whole batch refused replacements that free
        space, on exactly the teams closest to their limit.
        """
        excluded = set(plan.skipped) | set(plan.undecided) | set(plan.ambiguous)
        total_upload_size = 0
        for f in files:
            if upload_basename(f.filename) in excluded:
                continue
            file_size = getattr(f, "size", None)
            if file_size is not None:
                total_upload_size += file_size
            else:
                f.file.seek(0, 2)
                total_upload_size += f.file.tell()
                f.file.seek(0)

        total_upload_size = max(0, total_upload_size - await self._replaced_bytes(plan))

        verdict = await self._evaluate_quota(total_upload_size, tags, user)
        if not verdict.allowed:
            owner_str = f"team '{verdict.owner_id}'" if verdict.scope == "team" else "personal space"
            limit_str = f"{verdict.limit} bytes" if verdict.limit else "unlimited"
            raise HTTPException(
                status_code=400,
                detail=f"Storage quota exceeded for {owner_str}: limit is {limit_str}, current usage is {verdict.current} bytes, attempting to upload {total_upload_size} bytes.",
            )

    async def _stream_upload_process(
        self,
        *,
        preloaded_files: list[tuple[str, pathlib.Path]],
        plan: ImportPlan = EMPTY_IMPORT_PLAN,
        user: KeycloakUser,
        tags: list[str],
        source_tag: str,
        profile: IngestionProcessingProfile,
        scheduler_task_service: IngestionTaskService | None,
        background_tasks: BackgroundTasks | None,
        kpi: KPIWriter,
        kpi_actor: KPIActor,
    ):
        success = 0
        last_error: str | None = None
        total = len(preloaded_files)
        scheduled_candidates: list[tuple[str, str, str | None, str | None]] = []
        bind_operation_context(clear=("document_uid", "task_id"))

        for event in self._plan_events(plan):
            yield event

        for filename, input_temp_file in preloaded_files:
            with operation_log_scope(completion=False, clear=("document_uid", "task_id")):
                file_started = time.perf_counter()
                file_status = "error"
                file_type = pathlib.Path(filename).suffix.lstrip(".") or None
                current_step = STEP_UPLOAD_PREPARATION
                pending_save: asyncio.Future[None] | None = None
                try:
                    output_temp_dir = input_temp_file.parent.parent

                    yield ProcessingProgress(step=current_step, status=Status.IN_PROGRESS, filename=filename).model_dump_json() + "\n"
                    overwrites = plan.overwrite_uid.get(filename)
                    metadata = await self.service.extract_metadata(
                        user,
                        file_path=input_temp_file,
                        tags=tags,
                        source_tag=source_tag,
                        profile=profile,
                    )
                    if overwrites:
                        metadata = await self.service.adopt_existing_document(user, metadata, overwrites)
                    bind_operation_context(document_uid=metadata.document_uid)
                    metadata_file_type = getattr(metadata, "file_type", None)
                    file_type = metadata_file_type or file_type
                    pending_save = asyncio.ensure_future(asyncio.to_thread(self.service.save_input, user, metadata=metadata, input_dir=output_temp_dir / "input"))
                    await asyncio.shield(pending_save)

                    if scheduler_task_service is None:
                        yield (
                            ProcessingProgress(
                                step=current_step,
                                status=Status.SUCCESS,
                                filename=filename,
                                document_uid=metadata.document_uid,
                            ).model_dump_json()
                            + "\n"
                        )

                        current_step = STEP_PROCESSING
                        yield ProcessingProgress(step=current_step, status=Status.IN_PROGRESS, filename=filename).model_dump_json() + "\n"
                        metadata = await push_input_process(user=user, metadata=metadata, input_file=str(input_temp_file), profile=profile)
                        file_to_process = FileToProcess(
                            document_uid=metadata.document_uid,
                            external_path=None,
                            source_tag=source_tag,
                            tags=tags,
                            profile=profile,
                            processed_by=user,
                        )
                        metadata = await output_process(file=file_to_process, metadata=metadata, accept_memory_storage=True)
                        yield (
                            ProcessingProgress(
                                step=current_step,
                                status=Status.SUCCESS,
                                filename=filename,
                                document_uid=metadata.document_uid,
                            ).model_dump_json()
                            + "\n"
                        )
                        yield (
                            ProcessingProgress(
                                step=STEP_FINISHED,
                                status=Status.FINISHED,
                                filename=filename,
                                document_uid=metadata.document_uid,
                            ).model_dump_json()
                            + "\n"
                        )
                        success += 1
                        file_status = "ok"
                    else:
                        await self.service.save_metadata(user, metadata=metadata)

                        file_task_id: Optional[str] = None

                        yield (
                            ProcessingProgress(
                                step=current_step,
                                status=Status.SUCCESS,
                                filename=filename,
                                document_uid=metadata.document_uid,
                                task_id=file_task_id,
                            ).model_dump_json()
                            + "\n"
                        )

                        scheduled_candidates.append((filename, metadata.document_uid, file_type, file_task_id))
                        file_status = "queued"
                except Exception as e:
                    error_message = self._format_exception_message(e)
                    last_error = error_message
                    logger.exception("Ingestion error during '%s' for file '%s'", current_step, filename, exc_info=True)
                    yield self._progress_event(step=current_step, status=Status.FAILED, filename=filename, error=error_message)
                finally:
                    cleanup_uploaded_temp_file_after(pending_save, input_temp_file)
                    duration_ms = (time.perf_counter() - file_started) * 1000.0
                    logger.info("Upload preparation completed", extra={"outcome": file_status, "duration_ms": duration_ms})
                    kpi.emit(
                        name="ingestion.document_duration_ms",
                        type="timer",
                        value=duration_ms,
                        unit="ms",
                        dims={"file_type": file_type, "status": file_status, "source": "api"},
                        actor=kpi_actor,
                    )

        if scheduler_task_service is not None and scheduled_candidates:
            current_step = STEP_QUEUED_FOR_PROCESSING
            try:
                files_to_schedule = [
                    FileToProcessWithoutUser(
                        source_tag=source_tag,
                        tags=tags,
                        document_uid=document_uid,
                        display_name=filename,
                        profile=profile,
                        task_id=task_id,
                    )
                    for filename, document_uid, _, task_id in scheduled_candidates
                ]
                scheduler_background_tasks = background_tasks
                # For streaming responses, FastAPI BackgroundTasks run only after
                # the stream completes; this would prevent live progress updates
                # with the in-memory scheduler.
                if self._scheduler_backend() == SchedulerBackend.MEMORY:
                    scheduler_background_tasks = None
                definition, handle = await scheduler_task_service.submit_documents(
                    user=user,
                    pipeline_name="upload_ui_async",
                    files=files_to_schedule,
                    background_tasks=scheduler_background_tasks,
                )
                bind_operation_context(workflow_id=handle.workflow_id)
                logger.info("Ingestion accepted", extra={"outcome": "accepted", "document_count": len(definition.files)})
                task_ids = {file.document_uid: file.task_id for file in definition.files}
                scheduled_candidates = [(name, uid, kind, task_ids[uid]) for name, uid, kind, _ in scheduled_candidates]
                for filename, document_uid, _, task_id in scheduled_candidates:
                    with operation_log_scope(completion=False, document_uid=document_uid, task_id=task_id):
                        # Canonical progress event carrying task_id, like the preparation
                        # and processing steps — so the UI can correlate every step of the
                        # sequence to its task. workflow_id is bound server-side (above) and
                        # is not consumed by the client, so it is no longer put on the wire.
                        yield (
                            ProcessingProgress(
                                step=current_step,
                                status=Status.SUCCESS,
                                filename=filename,
                                document_uid=document_uid,
                                task_id=task_id,
                            ).model_dump_json()
                            + "\n"
                        )
                # Emit queued processing status so the UI can track via SSE task events.
                for filename, document_uid, _, task_id in scheduled_candidates:
                    yield (
                        ProcessingProgress(
                            step=STEP_PROCESSING,
                            status=Status.IN_PROGRESS,
                            filename=filename,
                            document_uid=document_uid,
                            task_id=task_id,
                        ).model_dump_json()
                        + "\n"
                    )
                success += len(scheduled_candidates)
            except Exception as e:
                error_message = self._format_exception_message(e)
                last_error = error_message
                logger.exception("Scheduler submission failed for /upload-process-documents", exc_info=True)
                for filename, _, _, _ in scheduled_candidates:
                    yield self._progress_event(step=current_step, status=Status.FAILED, error=error_message, filename=filename)

        overall_status = Status.SUCCESS if success == total else Status.FAILED
        logger.info("Upload batch completed", extra={"outcome": "succeeded" if success == total else "failed", "accepted_count": success, "document_count": total})
        done_payload: dict = {"step": "done", "status": overall_status}
        if last_error:
            done_payload["error"] = last_error
        yield json.dumps(done_payload) + "\n"

    def __init__(self, router: APIRouter):
        self.logger = logging.getLogger(self.__class__.__name__)
        self._svg_fast_slots = asyncio.Semaphore(2)
        self.service = get_ingestion_service()
        self._fast_text_registry = self._build_fast_text_registry()
        self._fast_text_instances: Dict[str, BaseFastTextProcessor] = {}
        self.embedder = ApplicationContext.get_instance().get_embedder()
        self.vector_store: BaseVectorStore = ApplicationContext.get_instance().get_create_vector_store(self.embedder)
        self._tabular_processor = TabularProcessor()
        scheduler_cfg = ApplicationContext.get_instance().get_config().scheduler
        processing_cfg = ApplicationContext.get_instance().get_config().processing
        max_parallelism = ApplicationContext.get_instance().get_config().scheduler.temporal.ingestion_workflow_parallelism
        self.scheduler_task_service: IngestionTaskService | None = None
        if scheduler_cfg.enabled:
            self.scheduler_task_service = IngestionTaskService(
                scheduler_config=scheduler_cfg,
                processing_config=processing_cfg,
                metadata_service=self.service.metadata_service,
                max_parallelism=max_parallelism,
            )
        logger.info("IngestionController initialized.")

        @router.post(
            "/upload-documents",
            tags=["Processing"],
            summary="Upload documents only — defer processing to backend (e.g., Temporal)",
        )
        async def upload_documents_sync(
            files: List[UploadFile] = File(...),
            metadata_json: str = Form(...),
            user: KeycloakUser = Depends(get_current_user),
        ) -> StreamingResponse:
            parsed_input = IngestionInput(**json.loads(metadata_json))
            tags = parsed_input.tags
            source_tag = parsed_input.source_tag
            profile = parsed_input.profile or ApplicationContext.get_instance().get_config().processing.default_profile

            await _authorize_upload_targets(user, tags)
            plan = await _plan_import([upload_basename(f.filename) for f in files], tags, parsed_input.conflict_decisions)
            await self._check_quota_before_upload(files, tags, user, plan)

            preloaded_files = self._preload_uploaded_files(files)
            plan_events = self._plan_events(plan)
            preloaded_files = self._files_to_import(preloaded_files, plan)

            total = len(preloaded_files)

            async def event_stream():
                success = 0
                for event in plan_events:
                    yield event
                for filename, input_temp_file in preloaded_files:
                    current_step = STEP_UPLOAD_PREPARATION
                    pending_save: asyncio.Future[None] | None = None
                    try:
                        yield self._progress_event(step=current_step, status=Status.IN_PROGRESS, filename=filename)
                        overwrites = plan.overwrite_uid.get(filename)
                        metadata = await self.service.extract_metadata(
                            user,
                            file_path=input_temp_file,
                            tags=tags,
                            source_tag=source_tag,
                            profile=profile,
                        )
                        if overwrites:
                            metadata = await self.service.adopt_existing_document(user, metadata, overwrites)
                        output_temp_dir = input_temp_file.parent.parent
                        pending_save = asyncio.ensure_future(asyncio.to_thread(self.service.save_input, user, metadata=metadata, input_dir=output_temp_dir / "input"))
                        await asyncio.shield(pending_save)
                        await self.service.save_metadata(user, metadata=metadata)
                        yield self._progress_event(
                            step=current_step,
                            status=Status.SUCCESS,
                            filename=filename,
                            document_uid=metadata.document_uid,
                        )
                        yield self._progress_event(
                            step=STEP_FINISHED,
                            status=Status.FINISHED,
                            filename=filename,
                            document_uid=metadata.document_uid,
                        )

                        success += 1

                    except Exception as e:
                        error_message = self._format_exception_message(e)
                        yield self._progress_event(
                            step=current_step,
                            status=Status.FAILED,
                            filename=filename,
                            error=error_message,
                        )
                    finally:
                        cleanup_uploaded_temp_file_after(pending_save, input_temp_file)

                overall_status = Status.SUCCESS if success == total else Status.FAILED
                logger.info("Upload batch completed", extra={"outcome": "succeeded" if success == total else "failed", "accepted_count": success, "document_count": total})
                yield json.dumps({"step": "done", "status": overall_status}) + "\n"

            return StreamingResponse(event_stream(), media_type="application/x-ndjson")

        @router.post(
            "/upload-process-documents",
            tags=["Processing"],
            summary="Upload and process documents immediately (end-to-end)",
            description="Ingest and process one or more documents synchronously in a single step.",
        )
        async def process_documents_sync(
            background_tasks: BackgroundTasks,
            files: List[UploadFile] = File(...),
            metadata_json: str = Form(...),
            user: KeycloakUser = Depends(get_current_user),
            kpi: KPIWriter = Depends(get_kpi_writer),
        ) -> StreamingResponse:
            kpi_actor = to_kpi_actor(user)
            parsed_input = IngestionInput(**json.loads(metadata_json))
            tags = parsed_input.tags
            source_tag = parsed_input.source_tag
            profile = parsed_input.profile or ApplicationContext.get_instance().get_config().processing.default_profile

            await _authorize_upload_targets(user, tags)
            plan = await _plan_import([upload_basename(f.filename) for f in files], tags, parsed_input.conflict_decisions)
            await self._check_quota_before_upload(files, tags, user, plan)

            preloaded_files = self._preload_uploaded_files(files)
            event_stream = self._stream_upload_process(
                preloaded_files=self._files_to_import(preloaded_files, plan),
                plan=plan,
                user=user,
                tags=tags,
                source_tag=source_tag,
                profile=profile,
                scheduler_task_service=self.scheduler_task_service,
                background_tasks=background_tasks if self.scheduler_task_service is not None else None,
                kpi=kpi,
                kpi_actor=kpi_actor,
            )

            return StreamingResponse(event_stream, media_type="application/x-ndjson")

        @router.post(
            "/quota/precheck",
            tags=["Processing"],
            summary="Check a declared upload batch against storage quota before any byte is sent",
            description=(
                "Answers whether `total_size` bytes would exceed the storage quota of the "
                "destination (tags' owning team, explicit `team_id`, or the caller's personal "
                "space) so a whole batch can be rejected before any upload starts. Advisory "
                "only: the upload endpoints re-check against the actually-received sizes."
            ),
        )
        async def quota_precheck(
            precheck: QuotaPrecheckRequest,
            user: KeycloakUser = Depends(get_current_user),
        ) -> QuotaPrecheckResponse:
            # Mirror the upload endpoints' authorization so the precheck leaks
            # no team's usage numbers to callers who couldn't upload there.
            await _authorize_upload_targets(user, precheck.tags)
            team_id = None if precheck.team_id in (None, "personal") else precheck.team_id
            if team_id:
                await get_rebac_engine().check_user_team_permission_or_raise(
                    user=user,
                    permission=TeamPermission.CAN_UPDATE_RESOURCES,
                    team_id=team_id,
                )
            return await self._evaluate_quota(
                precheck.total_size,
                precheck.tags,
                user,
                extra_team_ids={team_id} if team_id else None,
            )

        @router.post(
            "/documents/name-check",
            tags=["Processing"],
            summary="Which of these names does each destination folder already hold?",
            description=(
                "Answers, before any byte is sent, which of the given file names already "
                "identify a document in each destination folder, so the user can decide to "
                "overwrite or skip once for the whole import. Advisory only, and not "
                "re-checked at write time: a name a teammate creates in between is not "
                "seen, and both imports create a document."
            ),
        )
        async def import_name_check(
            request: ImportNameCheckRequest,
            user: KeycloakUser = Depends(get_current_user),
        ) -> ImportNameCheckResponse:
            # Same authorization as an import into those folders: a caller who
            # could not write there learns nothing about what they contain.
            await _authorize_upload_targets(user, [destination.tag_id for destination in request.destinations])

            store = ApplicationContext.get_instance().get_metadata_store()
            conflicts: List[ImportNameConflicts] = []
            for destination in request.destinations:
                if not destination.names:
                    continue
                held = await store.document_uids_by_name_in_tag(destination.tag_id, destination.names)
                # Keep the caller's order rather than the store's, and drop the
                # duplicates a single import can legitimately carry.
                names = list(dict.fromkeys(name for name in destination.names if name in held))
                if names:
                    conflicts.append(ImportNameConflicts(tag_id=destination.tag_id, names=names))
            return ImportNameCheckResponse(conflicts=conflicts)

        @router.post(
            "/fast/text",
            tags=["Processing"],
            summary="Fast text extraction for a single file",
            description=(
                """
                Extract a compact text representation of a file without full ingestion.
                Supported: PDF, DOCX, DOC, ODT, CSV, PPTX, PPT, MD. Intended for agent use where fast, dependency-light text is needed.
            """
            ),
        )
        async def fast_markdown(
            file: UploadFile = File(...),
            options_json: Optional[str] = Form(None, description="JSON string of FastTextOptions"),
            fmt: str = Query("json", alias="format", description="Response format: 'json' or 'text'"),
            user: KeycloakUser = Depends(get_current_user),
        ):
            # AUTHZ-05 §27/8a: stateless extraction, nothing persisted or
            # team-owned — the org-level CAN_PROCESS_CONTENT gate it used is
            # removed (item 8a); authentication alone is sufficient.
            # Validate extension
            filename = file.filename or "uploaded"

            # Store to temp
            raw_path = uploadfile_to_path(file)

            # Parse options
            opts = FastTextOptions()
            if options_json:
                try:
                    payload = _json.loads(options_json)
                    if not isinstance(payload, dict):
                        raise ValueError("options_json must be an object")
                    allowed = {f.name for f in dataclasses.fields(FastTextOptions)}
                    filtered = {k: v for k, v in payload.items() if k in allowed}
                    opts = FastTextOptions(**filtered)
                except Exception as e:
                    raise HTTPException(status_code=400, detail=f"Invalid options_json: {e}")
            opts.fast = True

            # Extract
            try:
                logger.debug("[FAST TEXT] Extracting text for %s with options %s", filename, opts)
                result = await self._extract_fast_text(filename, raw_path, opts)
                logger.info(
                    "[FAST TEXT] user=%s file=%s format=%s chars=%s pages=%s  truncated=%s",
                    user.uid,
                    filename,
                    fmt,
                    result.total_chars,
                    result.page_count,
                    result.truncated,
                )
                if not result.text or result.total_chars == 0:
                    logger.warning(
                        "[FAST TEXT] EMPTY FILE user=%s file=%s format=%s (page_count=%s truncated=%s)",
                        user.uid,
                        filename,
                        fmt,
                        result.page_count,
                        result.truncated,
                    )
                    raise HTTPException(
                        status_code=422,
                        detail={
                            "code": "fast_text_empty_extraction",
                            "message": f"No text could be extracted from {filename}.",
                        },
                    )
            except HTTPException:
                raise
            except Exception as e:
                logger.error(f"[FAST TEXT] Extraction failed for {filename}: {e}", exc_info=True)
                raise HTTPException(status_code=400, detail=str(e))
            finally:
                cleanup_uploaded_temp_file(raw_path)

            if fmt.lower() == "text":
                return Response(content=result.text, media_type="text/plain; charset=utf-8")
            logger.info(f"[FAST TEXT] Returning JSON result for {filename} with text length {len(result.text or '')}")
            # Default JSON payload
            return {
                "document_name": result.document_name,
                "total_chars": result.total_chars,
                "truncated": result.truncated,
                "text": result.text,
                "pages": [{"page_no": p.page_no, "char_count": p.char_count, "markdown": p.text} for p in (result.pages or [])],
                "extras": result.extras or {},
            }

        @router.post(
            "/fast/ingest",
            tags=["Processing"],
            summary="Fast ingest of a single file (fast path for attachments)",
            description=(
                """
                Ingest a chat attachment as scoped vectors or a complete tabular dataset.
                CSV and Excel use the tabular route; other supported files use fast text extraction.
                Returns ingest metadata and a compact summary for UI previews.
            """
            ),
        )
        async def fast_ingest(
            file: UploadFile = File(...),
            options_json: Optional[str] = Form(None, description="JSON string of FastTextOptions"),
            session_id: Optional[str] = Form(None, description="Optional chat session id for scoping"),
            scope: str = Form("session", description="Logical scope label, default 'session'"),
            user: KeycloakUser = Depends(get_current_user),
        ) -> FastIngestResponse:
            """
            Why this exists:
            - Chat attachments need a direct ingestion path for text or tabular content.
            - Spreadsheets build complete datasets; other supported files store scoped vectors.

            How to use:
            - Upload one file plus optional `options_json`, `session_id`, and `scope`.
            - The handler builds tabular artifacts for spreadsheets or text vectors for other files, then returns UI preview metadata.
            """
            # AUTHZ-05 §27/8a: session-scoped chat-attachment vectors, not
            # team-owned — the org-level CAN_PROCESS_CONTENT gate it used is
            # removed (item 8a); authentication alone is sufficient.
            filename = file.filename or "uploaded"

            # Parse options
            opts = FastTextOptions()
            include_summary = True
            summary_max_chars: Optional[int] = 12_000
            if options_json:
                try:
                    payload = _json.loads(options_json)
                    if not isinstance(payload, dict):
                        raise ValueError("options_json must be an object")
                    include_summary = bool(payload.get("include_summary", True))
                    summary_max_chars_raw = payload.get("summary_max_chars", 12_000)
                    if summary_max_chars_raw is None:
                        summary_max_chars = None
                    else:
                        summary_max_chars = int(summary_max_chars_raw)
                        if summary_max_chars <= 0:
                            summary_max_chars = None
                    allowed = {f.name for f in dataclasses.fields(FastTextOptions)}
                    filtered = {k: v for k, v in payload.items() if k in allowed}
                    opts = FastTextOptions(**filtered)
                except Exception as e:
                    raise HTTPException(status_code=400, detail=f"Invalid options_json: {e}")
            opts.fast = True

            # Store to temp
            raw_path = uploadfile_to_path(file)
            document_uid = uuid.uuid4().hex
            bind_operation_context({"session_id": session_id} if session_id else {}, document_uid=document_uid)
            tabular_available = False

            if pathlib.Path(filename).suffix.lower() in {".xls", ".xlsx", ".xlsm"}:
                try:
                    try:
                        roadmap = await self._build_attachment_excel_dataset(user=user, document_uid=document_uid, filename=filename, raw_path=raw_path)
                    except Exception:
                        logger.exception("[FAST TEXT][INGEST] Failed to build Excel dataset for %s", filename)
                        raise HTTPException(
                            status_code=422,
                            detail={"code": "tabular_dataset_build_failed", "message": f"Could not build a queryable dataset from {filename}."},
                        )
                finally:
                    cleanup_uploaded_temp_file(raw_path)
                summary_md = roadmap.replace("\x00", "").strip() if include_summary else ""
                summary_truncated = False
                if summary_max_chars is not None and len(summary_md) > summary_max_chars:
                    summary_md = summary_md[:summary_max_chars].rstrip() + "\n…"
                    summary_truncated = True
                if session_id and scope == "session":
                    await register_attachment_ingestion(document_uid, user.uid, session_id)
                return FastIngestResponse(
                    document_uid=document_uid,
                    chunks=0,
                    total_chars=len(roadmap),
                    truncated=False,
                    scope=scope,
                    summary_md=summary_md,
                    summary_chars=len(summary_md),
                    summary_truncated=summary_truncated,
                    tabular_available=True,
                )

            # The tabular build (best-effort, after vectors below) still needs
            # the raw file, so cleanup now wraps the whole handler instead of
            # just fast-text extraction.
            try:
                # Extract fast text
                result: FastTextResult
                try:
                    result = await self._extract_fast_text(filename, raw_path, opts, keep_image_preview=scope == "session" and bool(session_id))
                    logger.info(
                        "[FAST TEXT][INGEST] user=%s file=%s chars=%s pages=%s truncated=%s",
                        user.uid,
                        filename,
                        result.total_chars,
                        result.page_count,
                        result.truncated,
                    )
                    text = result.text or ""
                    if not text.strip() and not result.pages:
                        logger.warning(
                            "[FAST TEXT][INGEST] EMPTY FILE user=%s file=%s (page_count=%s truncated=%s)",
                            user.uid,
                            filename,
                            result.page_count,
                            result.truncated,
                        )
                        raise HTTPException(
                            status_code=422,
                            detail={
                                "code": "fast_text_empty_extraction",
                                "message": f"No text could be extracted from {filename}.",
                            },
                        )
                except HTTPException:
                    raise
                except Exception as e:
                    raise HTTPException(status_code=400, detail=str(e))

                is_csv = filename.lower().endswith(".csv")
                docs: list[Document] = []
                chunks = 0

                # CSV gets a real tabular_v1 dataset below (exact SQL, full
                # data) instead of a text-chunked vector preview: a truncated
                # markdown-table chunk is exactly the kind of imprecise
                # answer source ATTACH-TAB-01 exists to move away from for
                # this file type, and it would compete with the deterministic
                # SQL path instead of complementing it (DESIGN.md,
                # "Session-Scoped Attachment Datasets"). `summary_md` below
                # still uses the extracted text for the UI preview card.
                if not is_csv:
                    if result.pages:
                        # Ingest per-page to keep chunks smaller and recall higher.
                        for p in result.pages:
                            chunk_uid = uuid.uuid4().hex
                            doc_meta = {
                                "document_uid": document_uid,
                                CHUNK_ID_FIELD: chunk_uid,
                                "file_name": filename,
                                "document_name": filename,
                                "title": filename,
                                "user_id": user.uid,
                                "session_id": session_id,
                                "scope": scope,
                                "retrievable": True,
                                "source": "fast_ingest",
                                # Whole pages are dropped past the char cap; the vectors
                                # are the only copy, so readers must be able to say so.
                                "truncated": result.truncated,
                                "page": p.page_no,
                            }
                            docs.append(Document(page_content=p.text or "", metadata=doc_meta))
                    else:
                        # Single combined doc fallback
                        chunk_uid = uuid.uuid4().hex
                        doc_meta = {
                            "document_uid": document_uid,
                            CHUNK_ID_FIELD: chunk_uid,
                            "file_name": filename,
                            "document_name": filename,
                            "title": filename,
                            "user_id": user.uid,
                            "session_id": session_id,
                            "scope": scope,
                            "retrievable": True,
                            "source": "fast_ingest",
                            "truncated": result.truncated,
                        }
                        docs.append(Document(page_content=text, metadata=doc_meta))

                    try:
                        scheduler_backend, chunks = await self._store_fast_vectors(document_uid=document_uid, docs=docs)
                        logger.info(
                            "[FAST TEXT][INGEST] Stored vectors backend=%s doc_uid=%s chunks=%d user=%s session=%s scope=%s per_page=%s",
                            scheduler_backend,
                            document_uid,
                            chunks,
                            user.uid,
                            session_id,
                            scope,
                            bool(result.pages),
                        )
                    except HTTPException:
                        raise
                    except Exception:
                        logger.exception("[FAST TEXT][INGEST] Failed to store vectors for %s", filename)
                        raise HTTPException(status_code=500, detail="Failed to store vectors")
                    if result.preview_image:
                        await self._store_attachment_preview(document_uid=document_uid, image=result.preview_image)
                else:
                    logger.info(
                        "[FAST TEXT][INGEST] Skipped vector chunking for CSV doc_uid=%s user=%s file=%s (tabular dataset covers search and SQL)",
                        document_uid,
                        user.uid,
                        filename,
                    )
                    # No fallback retrieval path is left for a CSV once vector
                    # chunking is skipped, so a build failure must reject the
                    # upload — same as the empty-file check above — rather
                    # than accept an attachment the agent can neither search
                    # nor query.
                    try:
                        await self._build_attachment_tabular_dataset(
                            user=user,
                            document_uid=document_uid,
                            filename=filename,
                            raw_path=raw_path,
                        )
                        tabular_available = True
                    except HTTPException:
                        raise
                    except Exception:
                        logger.exception("[FAST TEXT][INGEST] Failed to build tabular dataset for %s", filename)
                        raise HTTPException(
                            status_code=422,
                            detail={
                                "code": "tabular_dataset_build_failed",
                                "message": f"Could not build a queryable dataset from {filename}.",
                            },
                        )
            finally:
                cleanup_uploaded_temp_file(raw_path)

            summary_md = ""
            summary_truncated = False
            if include_summary:
                summary_md = (result.text or "").replace("\x00", "").strip()
                if not summary_md:
                    summary_md = "_(No summary returned by Knowledge Flow)_"
                elif summary_max_chars is not None and len(summary_md) > summary_max_chars:
                    summary_md = summary_md[:summary_max_chars].rstrip() + "\n…"
                    summary_truncated = True

            if session_id and scope == "session":
                try:
                    await register_attachment_ingestion(document_uid, user.uid, session_id)
                except Exception:
                    try:
                        await self._delete_fast_ingest_artifacts(user=user, document_uid=document_uid, storage_key=None, is_platform_bypass=False)
                    except Exception:
                        logger.exception("Could not clean up attachment %s after registration failed", document_uid)
                    raise
            logger.info("Attachment ingestion completed", extra={"outcome": "succeeded"})
            return FastIngestResponse(
                document_uid=document_uid,
                chunks=chunks,
                total_chars=result.total_chars,
                truncated=result.truncated,
                scope=scope,
                summary_md=summary_md,
                summary_chars=len(summary_md),
                summary_truncated=summary_truncated,
                tabular_available=tabular_available,
            )

        @router.get(
            "/fast/preview/{document_uid}",
            tags=["Processing"],
            summary="Read the image preview of a fast-ingested chat image",
            description="Return the bounded PNG or JPEG kept for a chat image attachment, to its uploader only.",
            response_class=Response,
            responses={
                200: {"content": {"image/png": {}, "image/jpeg": {}}},
                404: {"description": "No preview readable by this caller"},
                503: {"description": "Too many preview reads in progress, try later"},
            },
        )
        async def get_fast_preview(
            document_uid: str,
            session_id: str = Query(..., description="Conversation the attachment belongs to"),
            user: KeycloakUser = Depends(get_current_user),
        ) -> Response:
            # 404 for "not yours" too: a delegated caller reads any 403 as lost authority.
            # A plain 503 (no denial cause) makes the runtime skip the image, nothing more.
            try:
                preview = await read_owned_preview(ApplicationContext.get_instance().get_content_store(), self.vector_store, document_uid, user.uid, session_id)
            except PreviewBusyError:
                logger.warning("[FAST TEXT][PREVIEW] Busy, preview not read: doc_uid=%s", document_uid)
                raise HTTPException(status_code=503, detail="Preview temporarily unavailable")
            if preview is None:
                raise HTTPException(status_code=404, detail="Preview not found")
            image, media_type = preview
            return Response(content=image, media_type=media_type, headers={"Cache-Control": "private, no-store"})

        @router.delete(
            "/fast/delete/{document_uid}",
            tags=["Processing"],
            summary="Delete artifacts for a fast-ingested document",
            description="Remove fast-ingest vectors and any associated user-storage upload for one attachment.",
        )
        async def delete_fast_artifacts(
            document_uid: str,
            session_id: Optional[str] = Query(None, description="Optional session_id for scoped cleanup"),
            storage_key: Optional[str] = Query(
                None,
                description="Optional user-storage key to delete alongside the fast-ingest artifacts.",
            ),
            user: KeycloakUser = Depends(require_own_credential_or_service),
        ):
            try:
                rebac = get_rebac_engine()
                cleanup_workload = is_conversation_fork_workload(user, ApplicationContext.get_instance().get_config().security.conversation_fork_client_id)
                is_platform_bypass = not cleanup_workload and await rebac.has_user_permission(user, OrganizationPermission.CAN_MANAGE_PLATFORM, ORGANIZATION_ID)
                if is_service_agent(user) and not (cleanup_workload or is_platform_bypass):
                    raise AuthorizationError(user.uid, DocumentPermission.DELETE.value, Resource.DOCUMENTS)
                artifact_owner = user
                async with attachment_sessions()() as session, session.begin():
                    await lock_attachment_documents(session, [document_uid])
                    live = await session.scalar(
                        text("""
                        SELECT 1 FROM session_attachments
                        WHERE document_uid = :uid AND released_at IS NULL LIMIT 1
                    """),
                        {"uid": document_uid},
                    )
                    if live:
                        raise HTTPException(status_code=409, detail="attachment_still_referenced")
                    owner_id = await session.scalar(
                        text("""
                        SELECT s.user_id FROM session_attachments a JOIN session_metadata s USING (session_id)
                        WHERE a.document_uid = :uid AND a.session_id = :session
                          AND a.released_at IS NOT NULL LIMIT 1
                    """),
                        {"uid": document_uid, "session": session_id},
                    )
                    ingestion_owner = await session.scalar(
                        text("""
                        SELECT user_id FROM session_attachment_ingestions WHERE document_uid = :uid
                    """),
                        {"uid": document_uid},
                    )
                    if (cleanup_workload or (is_service_agent(user) and session_id)) and not owner_id:
                        raise HTTPException(status_code=403, detail="attachment_release_missing")
                    if cleanup_workload and owner_id:
                        artifact_owner = KeycloakUser(uid=owner_id, username="", roles=[])
                    if (owner_id and ingestion_owner and owner_id != ingestion_owner) or (ingestion_owner and not is_platform_bypass and ingestion_owner != artifact_owner.uid):
                        raise HTTPException(status_code=403, detail="attachment_owner_mismatch")
                    if ingestion_owner is None:
                        is_platform_bypass = await _authorize_fast_ingest_delete(rebac, artifact_owner, document_uid, self.vector_store, owner_id=owner_id, allow_platform_bypass=not cleanup_workload)
                        if owner_id:
                            await session.execute(
                                text("""
                                INSERT INTO session_attachment_ingestions (document_uid, user_id, session_id, deleting)
                                VALUES (:uid, :owner, :session, true)
                                """),
                                {"uid": document_uid, "owner": owner_id, "session": session_id},
                            )
                    else:
                        await session.execute(
                            text("UPDATE session_attachment_ingestions SET deleting = true WHERE document_uid = :uid"),
                            {"uid": document_uid},
                        )
                await self._delete_fast_ingest_artifacts(
                    user=artifact_owner,
                    document_uid=document_uid,
                    storage_key=storage_key,
                    is_platform_bypass=is_platform_bypass,
                )
                if owner_id is None and ingestion_owner is not None:
                    async with attachment_sessions()() as session, session.begin():
                        await session.execute(
                            text("DELETE FROM session_attachment_ingestions WHERE document_uid = :uid AND deleting"),
                            {"uid": document_uid},
                        )
                logger.info(
                    "[FAST TEXT][INGEST] Deleted artifacts for doc_uid=%s user=%s session=%s storage_key=%s",
                    document_uid,
                    user.uid,
                    session_id,
                    storage_key,
                )
            except HTTPException:
                raise
            except AuthorizationError:
                raise
            except Exception:
                logger.exception(
                    "[FAST TEXT][INGEST] Failed to delete artifacts for doc_uid=%s",
                    document_uid,
                )
                raise HTTPException(status_code=500, detail="Failed to delete fast-ingest artifacts")
            return {
                "status": "ok",
                "document_uid": document_uid,
                "session_id": session_id,
                "storage_key": storage_key,
            }
