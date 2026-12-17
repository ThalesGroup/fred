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

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import TYPE_CHECKING

from fred_core import KeycloakUser, TagPermission
from fred_core.documents.document_models import DocumentMetadataRow
from fred_core.documents.document_structures import DocumentMetadata, ProcessingStage, ProcessingStatus
from fred_core.sql.async_session import make_session_factory
from fred_core.tasks.models import IngestionProcessingProfile
from sqlalchemy import select
from temporalio import activity
from temporalio.exceptions import ApplicationError

from knowledge_flow_backend.common.cancellation import raise_if_cancelled
from knowledge_flow_backend.common.remote_extraction import routed_extraction_profile
from knowledge_flow_backend.features.scheduler.activity_utils import to_thread_with_heartbeat
from knowledge_flow_backend.features.scheduler.remote_tables import WORKBOOK_SUFFIXES, publish_remote_tables

if TYPE_CHECKING:
    from knowledge_flow_backend.features.ingestion.ingestion_service import IngestionService


class RemotePublication:
    """Serialize remote preview publication with document replacement."""

    def __init__(self, service: "IngestionService", user: KeycloakUser, metadata: DocumentMetadata) -> None:
        self.service = service
        self.user = user
        self.metadata = metadata
        self.sessions = make_session_factory(service.context.get_pg_async_engine())
        self.started = False

    async def _authorize(self) -> frozenset[str]:
        """Check the current document's tags before opening a write transaction."""
        current = await self.service.context.get_metadata_store().get_metadata_by_uid(self.metadata.document_uid)
        if current is None:
            raise ApplicationError("Document no longer exists", type="DocumentMissing", non_retryable=True)
        tags = frozenset(current.tags.tag_ids or [])
        for tag_id in tags:
            await self.service.metadata_service.rebac.check_user_permission_or_raise(self.user, TagPermission.UPDATE, tag_id)
        return tags

    @asynccontextmanager
    async def _current(self, tags: frozenset[str], source_revision: str | None = None) -> AsyncIterator[DocumentMetadata]:
        """Hold the document row while publishing its canonical output and stage."""
        async with self.sessions.begin() as session:
            row = await session.scalar(select(DocumentMetadataRow).where(DocumentMetadataRow.document_uid == self.metadata.document_uid).with_for_update())
            if row is None:
                raise ApplicationError("Document was deleted while extracting remotely", type="DocumentMissing", non_retryable=True)
            current = DocumentMetadata.model_validate(row.doc)
            if tags != frozenset(current.tags.tag_ids or []):
                raise ApplicationError("Document scope changed before remote extraction could write")
            actual_revision = current.file.sha256
            if (
                actual_revision != self.metadata.file.sha256
                or (source_revision and actual_revision and source_revision != actual_revision)
                or current.processing.stages.get(ProcessingStage.RAW_AVAILABLE) == ProcessingStatus.IN_PROGRESS
            ):
                raise ApplicationError("Document was replaced while extracting remotely", type="DocumentSourceChanged", non_retryable=True)
            yield current
            row.doc = {**(row.doc or {}), "processing": current.processing.model_dump(mode="json")}
            self.metadata.processing = current.processing

    async def begin(self) -> None:
        """Authorize processing and set the preview stage on the current document."""
        tags = await self._authorize()
        async with self._current(tags) as current:
            current.set_stage_status(ProcessingStage.PREVIEW_READY, ProcessingStatus.IN_PROGRESS)
        self.started = True

    async def publish(self, output_dir: Path, source_revision: str, suffix: str) -> None:
        """Publish the accepted output and attach its preview to the current revision."""
        tags = await self._authorize()
        async with self._current(tags, source_revision) as current:
            if current.processing.stages.get(ProcessingStage.PREVIEW_READY) not in {ProcessingStatus.IN_PROGRESS, ProcessingStatus.DONE}:
                raise ApplicationError("Document no longer has an active extraction", type="DocumentSourceChanged", non_retryable=True)

            def save() -> None:
                if suffix in WORKBOOK_SUFFIXES:
                    publish_remote_tables(
                        output_dir,
                        self.service.content_store,
                        self.service.context.get_config().storage.tabular_store.artifacts_prefix,
                        document_uid=current.document_uid,
                        source_revision=source_revision,
                    )
                raise_if_cancelled("remote preview publication")
                self.service.save_output(self.user, current, output_dir)

            await to_thread_with_heartbeat(
                save,
                heartbeat_details={"stage": "remote_extraction_publish", "document_uid": current.document_uid},
                drain_on_cancel=True,
                keep_until_stopped=True,
            )

    async def fail(self, message: str) -> None:
        """Record extraction failure only on the revision that was processing."""
        if not self.started:
            return
        tags = await self._authorize()
        async with self._current(tags) as current:
            current.mark_stage_error(ProcessingStage.PREVIEW_READY, message)


def remote_publication(service: "IngestionService", user: KeycloakUser, metadata: DocumentMetadata, profile: IngestionProcessingProfile | str | None) -> RemotePublication | None:
    """Use revision-bound publication for scheduled profiles routed over HTTP."""
    if not activity.in_activity():
        return None
    selected = routed_extraction_profile(service.context.get_config(), profile)
    return RemotePublication(service, user, metadata) if selected is not None else None
