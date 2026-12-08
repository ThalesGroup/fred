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

from __future__ import annotations

import asyncio
import resource
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import duckdb
import pytest
from fred_core import DocumentPermission, KeycloakUser, RebacDisabledResult, TagPermission, is_service_agent
from fred_core.common import OwnerFilter
from fred_core.documents.document_store import BaseDocumentMetadataStore as BaseMetadataStore
from fred_core.documents.document_structures import (
    DocumentMetadata,
    FileInfo,
    FileType,
    Identity,
    ProcessingStage,
    ProcessingStatus,
    SourceInfo,
    SourceType,
    Tagging,
)
from fred_core.security.delegation import holds_caller_role

from knowledge_flow_backend.application_context import ApplicationContext
from knowledge_flow_backend.core.processors.output.tabular_processor.tabular_processor import TabularProcessor
from knowledge_flow_backend.core.stores.content.filesystem_content_store import FileSystemContentStore
from knowledge_flow_backend.features.metadata.service import MetadataService
from knowledge_flow_backend.features.tabular.artifacts import (
    FAST_INGEST_SOURCE_TAG,
    TABULAR_EXTENSION_KEY,
    TABULAR_MULTI_EXTENSION_KEY,
    document_artifact_prefix,
    duckdb_dtype_to_literal,
    max_categories,
    read_tabular_artifact,
)
from knowledge_flow_backend.features.tabular.diagnostics import TabularDatasetNotFoundError, TabularDatasetPermissionError
from knowledge_flow_backend.features.tabular.execution import open_duckdb_connection
from knowledge_flow_backend.features.tabular.service import TabularDatasetAccessUnsupportedError, TabularDatasetReadError, TabularService
from knowledge_flow_backend.features.tabular.structures import TabularQueryRequest, TabularSearchRequest
from knowledge_flow_backend.features.tag.structure import MissingTeamIdError


def _user(uid: str = "u-1") -> KeycloakUser:
    return KeycloakUser(
        uid=uid,
        username=uid,
        email=f"{uid}@example.com",
        roles=["admin"],
    )


def _metadata(
    *,
    document_uid: str,
    file_name: str,
    tag_ids: list[str] | None = None,
    tag_names: list[str] | None = None,
) -> DocumentMetadata:
    return DocumentMetadata(
        identity=Identity(document_name=file_name, document_uid=document_uid, title=file_name),
        source=SourceInfo(source_type=SourceType.PUSH, source_tag="uploads"),
        file=FileInfo(file_type=FileType.CSV, mime_type="text/csv"),
        tags=Tagging(tag_ids=_library_of(document_uid) if tag_ids is None else tag_ids, tag_names=tag_names or []),
    )


def _rows_store(rows: list[DocumentMetadata]) -> SimpleNamespace:
    """Uid and folder lookups over fixed rows, for resolver-level tests."""

    async def by_uids(uids):
        return [row for row in rows if row.document_uid in uids]

    async def in_tags(tag_ids):
        return [row for row in rows if set(row.tags.tag_ids or []) & set(tag_ids)]

    return SimpleNamespace(get_metadata_by_uids=by_uids, metadata_in_tags=in_tags)


def _library_of(document_uid: str) -> list[str]:
    """A folder per test document: ReBAC grants documents through folders only."""
    return [f"lib-{document_uid}"]


async def _ingest_csv(
    *,
    tmp_path: Path,
    metadata_store,
    document_uid: str,
    file_name: str,
    content: str,
    tag_ids: list[str] | None = None,
    tag_names: list[str] | None = None,
) -> DocumentMetadata:
    csv_path = tmp_path / file_name
    csv_path.write_text(content, encoding="utf-8")

    processor = TabularProcessor()
    metadata = _metadata(
        document_uid=document_uid,
        file_name=file_name,
        tag_ids=tag_ids,
        tag_names=tag_names,
    )
    processed_metadata = processor.process(str(csv_path), metadata)
    await MetadataService().save_document_metadata(_user(), processed_metadata)
    return processed_metadata


def _attachment_metadata(*, document_uid: str, file_name: str, uploaded_by: str) -> DocumentMetadata:
    """Metadata shaped like a fast-ingested chat attachment: no tags (so no
    ReBAC tuple gets created — see `_persist_metadata_and_follow_up`), marked
    with the same `source_tag` the vector chunks carry."""
    metadata = DocumentMetadata(
        identity=Identity(document_name=file_name, document_uid=document_uid, title=file_name),
        source=SourceInfo(source_type=SourceType.PUSH, source_tag=FAST_INGEST_SOURCE_TAG),
        file=FileInfo(file_type=FileType.CSV, mime_type="text/csv"),
        tags=Tagging(tag_ids=[], tag_names=[]),
    )
    metadata.identity.uploaded_by = uploaded_by
    return metadata


async def _ingest_attachment_csv(
    *,
    tmp_path: Path,
    document_uid: str,
    file_name: str,
    content: str,
    uploaded_by: str,
) -> DocumentMetadata:
    csv_path = tmp_path / file_name
    csv_path.write_text(content, encoding="utf-8")

    processor = TabularProcessor()
    metadata = _attachment_metadata(document_uid=document_uid, file_name=file_name, uploaded_by=uploaded_by)
    processed_metadata = processor.process(str(csv_path), metadata, emit_pointer_chunk=False)
    await MetadataService().save_document_metadata(_user(), processed_metadata)
    return processed_metadata


async def _ingest_excel_workbook(*, tmp_path: Path, document_uid: str, extra_tables: int = 0) -> tuple[DocumentMetadata, Path]:
    """Run spreadsheet input + output for Ventes, Cibles and optional extra sheets.

    Returns the saved metadata and the local output directory (output.md +
    tables.json), which callers can upload as document preview content.
    """
    from openpyxl import Workbook

    from knowledge_flow_backend.core.processors.input.excel_processor.excel_processor import ExcelProcessor
    from knowledge_flow_backend.core.processors.output.excel_processor.excel_table_registration_processor import ExcelTableRegistrationProcessor

    workbook_path = tmp_path / f"{document_uid}.xlsx"
    workbook = Workbook()
    ventes = workbook.active
    assert ventes is not None
    ventes.title = "Ventes"
    for row in [("city", "amount"), ("Paris", 10), ("Lyon", 20)]:
        ventes.append(row)
    cibles = workbook.create_sheet("Cibles")
    for row in [("city", "target"), ("Paris", 15), ("Lyon", 25)]:
        cibles.append(row)
    for index in range(extra_tables):
        extra = workbook.create_sheet(f"Extra {index + 1}")
        for row in [("city", "amount"), ("Paris", index), ("Lyon", index + 10)]:
            extra.append(row)
    workbook.save(str(workbook_path))

    metadata = DocumentMetadata(
        identity=Identity(document_name=f"{document_uid}.xlsx", document_uid=document_uid, title=document_uid),
        source=SourceInfo(source_type=SourceType.PUSH, source_tag="uploads"),
        file=FileInfo(file_type=FileType.XLSX),
        tags=Tagging(tag_ids=_library_of(document_uid), tag_names=[]),
    )

    output_dir = tmp_path / f"{document_uid}-output"
    processor = ExcelProcessor()
    # This helper builds a deterministic workbook with openpyxl. Formula
    # recalculation through LibreOffice is covered by the integration suite.
    processor.recalc = False
    processor.convert_file_to_markdown(workbook_path, output_dir, document_uid)
    metadata = ExcelTableRegistrationProcessor().process(str(output_dir / "output.md"), metadata)
    await MetadataService().save_document_metadata(_user(), metadata)
    return metadata, output_dir


class _FakeRebac:
    """Keep folder discovery separate from authoritative document permissions."""

    def __init__(self, readable_document_uids: set[str], readable_tag_ids: set[str] | None = None):
        self.readable_document_uids = readable_document_uids
        self.readable_tag_ids = {tag for uid in readable_document_uids for tag in _library_of(uid)} if readable_tag_ids is None else readable_tag_ids
        self.checked_document_uids: list[str] = []

    async def lookup_user_resources(self, user, permission):
        del user
        assert permission is TagPermission.READ, f"readable {permission.__class__.__name__} must not be enumerated"
        return [SimpleNamespace(id=tag_id) for tag_id in sorted(self.readable_tag_ids)]

    async def has_user_permission(self, user, permission, resource_id):
        del user
        assert permission is DocumentPermission.READ
        self.checked_document_uids.append(resource_id)
        return resource_id in self.readable_document_uids


class _FakeRebacDisabled:
    """Simulates a ReBAC-disabled deployment: `lookup_user_resources` returns
    the marker `RebacDisabledResult()` rather than a real resource list.
    `has_user_permission` intentionally answers `True` unconditionally here —
    the adversarial case for the fix under test: even if the "forbidden vs.
    not found" fallback in `describe_documents`/`_select_query_datasets`
    also treats a disabled ReBAC as permit-all, it must never be reachable
    for a fast-ingest attachment a non-owner explicitly names, because the
    ownership check ahead of it is what actually decides access, not this."""

    async def lookup_user_resources(self, user, permission):
        del user, permission
        return RebacDisabledResult()

    async def has_user_permission(self, user, permission, resource_id):
        del user, permission, resource_id
        return True


class _FakeTagService:
    """
    Minimal tag service stub used to emulate team/personal tabular scope.

    Why this exists:
    - Tabular tests need deterministic scope resolution without booting full tag
      ReBAC fixtures.

    How to use:
    - Configure readable tags globally and optional team-specific subsets.
    - Assign the instance to `service.tag_service`.
    """

    def __init__(
        self,
        *,
        readable_tag_ids: set[str],
        team_scopes: dict[str, set[str]] | None = None,
        personal_scope: set[str] | None = None,
    ) -> None:
        self.readable_tag_ids = readable_tag_ids
        self.team_scopes = team_scopes or {}
        self.personal_scope = personal_scope or set()

    async def list_authorized_tags_ids(self, user, owner_filter, team_id):
        """Like `TagService`: scope folders are narrowed to readable ones, except
        for the evaluation worker, which reads its team's folders."""
        if owner_filter is None:
            return set(self.readable_tag_ids)
        if owner_filter == OwnerFilter.TEAM:
            if not team_id:
                raise MissingTeamIdError("team_id is required when owner_filter is 'team'")
            scope = set(self.team_scopes.get(team_id, set()))
        else:
            scope = set(self.personal_scope)
        if is_service_agent(user) and not holds_caller_role(user):
            return scope if owner_filter == OwnerFilter.TEAM else set()
        return scope & self.readable_tag_ids


class _TrackingMetadataStore(BaseMetadataStore):
    """
    Delegate wrapper that records targeted vs full metadata reads.

    Why this exists:
    - Tabular authorization should read the documents of the authorized
      folders in one targeted query, never the whole metadata table.

    How to use:
    - Wrap the real metadata store, assign it to `service.metadata_store`, then
      inspect the recorded calls after one request.

    Example:
    - `service.metadata_store = _TrackingMetadataStore(metadata_store)`
    """

    def __init__(self, delegate) -> None:
        self._delegate = delegate
        self.get_all_metadata_calls = 0
        self.metadata_in_tags_calls: list[list[str]] = []
        self.get_metadata_by_uids_calls: list[list[str]] = []
        self.get_metadata_by_uid_calls: list[str] = []

    async def get_all_metadata(self, filters: dict, session=None):
        self.get_all_metadata_calls += 1
        return await self._delegate.get_all_metadata(filters, session=session)

    async def metadata_in_tags(self, tag_ids: list[str], session=None):
        self.metadata_in_tags_calls.append(sorted(tag_ids))
        return await self._delegate.metadata_in_tags(tag_ids, session=session)

    async def get_metadata_by_uids(self, document_uids: list[str], session=None):
        self.get_metadata_by_uids_calls.append(list(document_uids))
        return await self._delegate.get_metadata_by_uids(document_uids, session=session)

    async def get_metadata_by_uid(self, document_uid: str, session=None) -> DocumentMetadata | None:
        self.get_metadata_by_uid_calls.append(document_uid)
        return await self._delegate.get_metadata_by_uid(document_uid, session=session)

    async def get_metadata_in_tag(self, tag_id: str, session=None) -> list[DocumentMetadata]:
        return await self._delegate.get_metadata_in_tag(tag_id, session=session)

    async def list_by_source_library(self, source_library_id: str, *, limit: int, session=None) -> list[DocumentMetadata]:
        return await self._delegate.list_by_source_library(source_library_id, limit=limit, session=session)

    async def save_metadata(self, metadata: DocumentMetadata, session=None) -> None:
        await self._delegate.save_metadata(metadata, session=session)

    async def delete_metadata(self, document_uid: str, session=None) -> bool:
        return await self._delegate.delete_metadata(document_uid, session=session)

    async def clear(self, session=None) -> None:
        await self._delegate.clear(session=session)

    def __getattr__(self, name):
        return getattr(self._delegate, name)


class _PresignedLocalContentStore:
    """
    Local content store wrapper that advertises presigned URLs.

    Why this exists:
    - Tests need a remote-style dataset location without requiring a live S3
      service.

    How to use:
    - Wrap the test local content store and override `get_presigned_url(...)`.
    """

    def __init__(self, delegate) -> None:
        self._delegate = delegate
        self.public_presigned_calls = 0
        self.internal_presigned_calls = 0

    def get_presigned_url(self, key, expires=None) -> str:
        del expires
        self.public_presigned_calls += 1
        return f"https://signed.example.invalid/{key}"

    def get_presigned_url_internal(self, key, expires=None) -> str:
        del expires
        self.internal_presigned_calls += 1
        return f"https://internal-signed.example.invalid/{key}"

    def __getattr__(self, name):
        return getattr(self._delegate, name)


class _UnsupportedRemoteContentStore:
    """
    Remote-style content store wrapper with no DuckDB-readable location support.

    Why this exists:
    - GCS can stream objects through the Python client while still lacking
      backend-internal signed URLs for DuckDB Parquet reads.

    How to use:
    - Wrap the local test content store to exercise the unsupported remote
      access path without a live object-storage service.
    """

    def __init__(self, delegate) -> None:
        self._delegate = delegate

    def get_presigned_url_internal(self, key, expires=None) -> str:
        del key, expires
        raise NotImplementedError("backend-internal signed URLs are unavailable")

    def __getattr__(self, name):
        return getattr(self._delegate, name)


@pytest.mark.asyncio
async def test_tabular_processor_stores_one_parquet_artifact_and_replaces_previous_revision(tmp_path, metadata_store):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    metadata = await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-1",
        file_name="sales.csv",
        content="city,amount,created_at\nParis,10,2024-01-01\nLyon,20,2024-01-02\n",
    )
    artifact = read_tabular_artifact(metadata)

    assert artifact is not None
    assert artifact.dataset_uid == "doc-1"
    assert artifact.row_count == 2
    assert [column.name for column in artifact.columns] == ["city", "amount", "created_at"]
    assert metadata.extensions is not None
    assert TABULAR_EXTENSION_KEY in metadata.extensions

    tabular_config = ApplicationContext.get_instance().get_config().storage.tabular_store
    object_prefix = document_artifact_prefix(
        artifacts_prefix=tabular_config.artifacts_prefix,
        document_uid="doc-1",
    )
    stored_objects = content_store.list_objects(object_prefix)
    assert len(stored_objects) == 1
    assert stored_objects[0].key == artifact.object_key

    updated_csv = tmp_path / "sales.csv"
    updated_csv.write_text("city,amount,created_at\nParis,30,2024-02-01\n", encoding="utf-8")

    processor = TabularProcessor()
    updated_metadata = processor.process(str(updated_csv), metadata)
    updated_artifact = read_tabular_artifact(updated_metadata)
    assert updated_artifact is not None
    assert updated_artifact.object_key != artifact.object_key

    stored_objects = content_store.list_objects(object_prefix)
    assert {stored_object.key for stored_object in stored_objects} == {
        artifact.object_key,
        updated_artifact.object_key,
    }

    await MetadataService().save_document_metadata(_user(), updated_metadata)

    stored_objects = content_store.list_objects(object_prefix)
    assert len(stored_objects) == 1
    assert stored_objects[0].key == updated_artifact.object_key


@pytest.mark.asyncio
async def test_tabular_processor_converts_csv_without_pandas_read_csv(tmp_path, monkeypatch):
    import pandas as pd

    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    csv_path = tmp_path / "sales.csv"
    csv_path.write_text("city,amount\nParis,10\nLyon,20\n", encoding="utf-8")

    monkeypatch.setattr(pd, "read_csv", lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("pandas path should not be used")))

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-no-pandas", file_name="sales.csv")

    processed_metadata = processor.process(str(csv_path), metadata)
    artifact = read_tabular_artifact(processed_metadata)

    assert artifact is not None
    assert artifact.row_count == 2
    assert [column.name for column in artifact.columns] == ["city", "amount"]
    assert [column.dtype for column in artifact.columns] == ["string", "integer"]
    assert artifact.columns[0].is_categorical is True
    assert artifact.columns[0].sample_values is None
    assert artifact.columns[1].min_value is None
    assert artifact.columns[1].max_value is None
    assert processed_metadata.processing.stages[ProcessingStage.PREVIEW_READY] == ProcessingStatus.DONE
    assert processed_metadata.processing.stages[ProcessingStage.SQL_INDEXED] == ProcessingStatus.DONE


@pytest.mark.asyncio
async def test_tabular_processor_keeps_mixed_numeric_and_text_column_as_string(tmp_path):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    csv_path = tmp_path / "mixed-values.csv"
    with csv_path.open("w", encoding="utf-8") as file_handle:
        file_handle.write("id,label,value\n")
        for index in range(30_000):
            file_handle.write(f"{index},row,{index / 10}\n")
        file_handle.write("30000,tail,xxxxxxxxxxxxxxx\n")

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-mixed-types", file_name="mixed-values.csv")

    processed_metadata = processor.process(str(csv_path), metadata)
    artifact = read_tabular_artifact(processed_metadata)

    assert artifact is not None
    assert artifact.row_count == 30_001
    assert [column.name for column in artifact.columns] == ["id", "label", "value"]
    assert [column.dtype for column in artifact.columns] == ["integer", "string", "string"]


@pytest.mark.asyncio
async def test_tabular_processor_types_float_without_storing_bounds(tmp_path):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    csv_path = tmp_path / "scores.csv"
    csv_path.write_text("name,score\nfirst,-2.25\nsecond,1.5\nthird,\n", encoding="utf-8")
    metadata = _metadata(document_uid="doc-scores", file_name="scores.csv")
    artifact = read_tabular_artifact(TabularProcessor().process(str(csv_path), metadata))

    assert artifact is not None
    score = next(column for column in artifact.columns if column.name == "score")
    assert score.dtype == "float"
    assert score.min_value is None
    assert score.max_value is None


@pytest.mark.parametrize(
    ("row_count", "expected"),
    [(0, 2), (10, 2), (11, 2), (20, 3), (30, 4), (100, 10), (100_000, 256)],
)
def test_max_categories_uses_sublinear_growth_and_cap(row_count, expected):
    assert max_categories(row_count) == expected


def test_decimal_parquet_schema_is_reported_as_float():
    assert duckdb_dtype_to_literal("DECIMAL(10,2)") == "float"


@pytest.mark.asyncio
async def test_tabular_processor_classifies_strings_without_storing_category_values(tmp_path):
    """
    Ingestion classifies a categorical string column; the description tool
    reads its exact distinct values from Parquet later.
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    rows = "\n".join(f"{i},{'CRITICAL' if i % 2 == 0 else 'LOW'}" for i in range(10))
    csv_path = tmp_path / "scan.csv"
    csv_path.write_text(f"id,severity\n{rows}\n", encoding="utf-8")

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-severity", file_name="scan.csv")
    processed_metadata = processor.process(str(csv_path), metadata)
    artifact = read_tabular_artifact(processed_metadata)

    assert artifact is not None
    severity_column = next(column for column in artifact.columns if column.name == "severity")
    assert severity_column.is_categorical is True
    assert "has_two_values" not in severity_column.model_dump()
    assert severity_column.sample_values is None

    # Non-string columns are never sampled, regardless of cardinality.
    id_column = next(column for column in artifact.columns if column.name == "id")
    assert id_column.is_categorical is None
    assert "has_two_values" not in id_column.model_dump()
    assert id_column.sample_values is None


@pytest.mark.asyncio
async def test_tabular_processor_excludes_high_cardinality_string_columns(tmp_path):
    """
    A string column above the category limit gets no sample_values
    — there is nothing useful to ground an agent's query with once every row
    is (close to) unique, and listing them all would bloat the schema payload.
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    rows = "\n".join(f"{i},unique-label-{i}" for i in range(30))
    csv_path = tmp_path / "wide.csv"
    csv_path.write_text(f"row,label\n{rows}\n", encoding="utf-8")

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-high-cardinality", file_name="wide.csv")
    processed_metadata = processor.process(str(csv_path), metadata)
    artifact = read_tabular_artifact(processed_metadata)

    assert artifact is not None
    label_column = next(column for column in artifact.columns if column.name == "label")
    assert label_column.is_categorical is False
    assert "has_two_values" not in label_column.model_dump()
    assert label_column.sample_values is None


@pytest.mark.asyncio
async def test_tabular_processor_counts_null_rows_for_category_limit(tmp_path):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    values = ["RED", "GREEN", "BLUE"] * 3 + ["RED"] + [""] * 10
    csv_path = tmp_path / "nullable-status.csv"
    rows = "\n".join(f"{index},{value}," for index, value in enumerate(values))
    csv_path.write_text(f"id,status,blank\n{rows}\n", encoding="utf-8")

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-nullable-status", file_name="nullable-status.csv")
    artifact = read_tabular_artifact(processor.process(str(csv_path), metadata))

    assert artifact is not None
    assert artifact.row_count == 20
    status_column = next(column for column in artifact.columns if column.name == "status")
    assert status_column.is_categorical is True
    assert "has_two_values" not in status_column.model_dump()
    assert status_column.sample_values is None
    blank_column = next(column for column in artifact.columns if column.name == "blank")
    assert blank_column.dtype == "string"
    assert blank_column.is_categorical is False
    assert "has_two_values" not in blank_column.model_dump()
    assert blank_column.sample_values is None


@pytest.mark.asyncio
async def test_tabular_processor_preserves_duckdb_boolean_columns(tmp_path):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    csv_path = tmp_path / "flags.csv"
    csv_path.write_text("id,active,available,french\n1,true,yes,oui\n2,false,no,non\n3,,,\n", encoding="utf-8")

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-flags", file_name="flags.csv")
    artifact = read_tabular_artifact(processor.process(str(csv_path), metadata))

    assert artifact is not None
    assert artifact.row_count == 3
    columns = {column.name: column for column in artifact.columns}
    assert columns["active"].dtype == "boolean"
    assert columns["available"].dtype == "boolean"
    assert columns["active"].is_categorical is None
    assert columns["available"].is_categorical is None
    assert "has_two_values" not in columns["active"].model_dump()
    assert "has_two_values" not in columns["available"].model_dump()
    assert columns["french"].dtype == "string"
    assert "has_two_values" not in columns["french"].model_dump()
    assert columns["french"].sample_values is None


@pytest.mark.asyncio
async def test_tabular_processor_excludes_one_value_above_category_limit(tmp_path):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    rows = "\n".join(f"{index},status-{index % 4}" for index in range(20))
    csv_path = tmp_path / "four-statuses.csv"
    csv_path.write_text(f"id,status\n{rows}\n", encoding="utf-8")

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-four-statuses", file_name="four-statuses.csv")
    artifact = read_tabular_artifact(processor.process(str(csv_path), metadata))

    assert artifact is not None
    assert artifact.row_count == 20
    status_column = next(column for column in artifact.columns if column.name == "status")
    assert status_column.is_categorical is False
    assert "has_two_values" not in status_column.model_dump()
    assert status_column.sample_values is None


@pytest.mark.asyncio
async def test_tabular_processor_cleans_temporary_parquet_after_upload(tmp_path, monkeypatch):
    """
    Ensure the DuckDB-generated Parquet temp file is deleted after content-store upload.

    Why this exists:
    - Tabular ingestion briefly materializes a Parquet artifact on local disk
      before uploading it to shared content storage.
    - The temporary file should not remain on disk once processing completes.

    How to use:
    - Patch the generated Parquet path to a known location, run
      `TabularProcessor.process(...)`, and assert the file existed during
      upload but not afterwards.
    """
    csv_path = tmp_path / "sales.csv"
    csv_path.write_text("city,amount\nParis,10\nLyon,20\n", encoding="utf-8")

    tracked_parquet_path = tmp_path / "tracked-temp.parquet"
    observed: dict[str, object] = {"seen_during_upload": False}

    class _TrackedNamedTemporaryFile:
        def __enter__(self):
            self._handle = tracked_parquet_path.open("w+b")
            return self._handle

        def __exit__(self, exc_type, exc, tb):
            self._handle.close()

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-temp-cleanup", file_name="sales.csv")
    original_put_file = processor.content_store.put_file

    def _tracked_put_file(key: str, file_path: Path, *, content_type: str):
        observed["seen_during_upload"] = tracked_parquet_path.exists()
        assert file_path == tracked_parquet_path
        return original_put_file(key, file_path, content_type=content_type)

    monkeypatch.setattr(
        "knowledge_flow_backend.core.processors.output.tabular_processor.tabular_processor.tempfile.NamedTemporaryFile",
        lambda *args, **kwargs: _TrackedNamedTemporaryFile(),
    )
    monkeypatch.setattr(processor.content_store, "put_file", _tracked_put_file)

    processed_metadata = processor.process(str(csv_path), metadata)

    assert processed_metadata.file.row_count == 2
    assert observed["seen_during_upload"] is True
    assert not tracked_parquet_path.exists()


@pytest.mark.asyncio
async def test_tabular_processor_logs_parquet_artifact_write(tmp_path, caplog):
    """
    Ensure a successful Parquet upload leaves a durable, gathersable log line.

    Why this exists:
    - Before this fix, `_persist_parquet_artifact` uploaded the artifact to
      content storage without logging anything on success, so operators had
      no positive confirmation in stdout/OpenSearch that ingestion actually
      produced a queryable dataset.
    """
    csv_path = tmp_path / "sales.csv"
    csv_path.write_text("city,amount\nParis,10\nLyon,20\n", encoding="utf-8")

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-log-check", file_name="sales.csv")

    with caplog.at_level("INFO"):
        processed_metadata = processor.process(str(csv_path), metadata)

    artifact = read_tabular_artifact(processed_metadata)
    assert artifact is not None

    tabular_log_records = [record.message for record in caplog.records if "[TABULAR]" in record.message]
    assert any("document_uid=doc-log-check" in message and f"object_key={artifact.object_key}" in message and "rows=2" in message for message in tabular_log_records)


@pytest.mark.integration
def test_tabular_processor_limits_python_rss_growth_for_large_csv(tmp_path):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    row_count = 400_000
    csv_path = tmp_path / "large.csv"
    with csv_path.open("w", encoding="utf-8") as file_handle:
        file_handle.write("city,amount,created_at\n")
        for index in range(row_count):
            file_handle.write(f"city_{index % 100},{index},2024-01-{(index % 28) + 1:02d}\n")

    assert csv_path.stat().st_size > 9 * 1024 * 1024

    processor = TabularProcessor()
    metadata = _metadata(document_uid="doc-large", file_name="large.csv")
    rss_before_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss

    processed_metadata = processor.process(str(csv_path), metadata)

    rss_after_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    rss_growth_bytes = max(0, rss_after_kb - rss_before_kb) * 1024

    assert processed_metadata.file.row_count == row_count
    assert rss_growth_bytes < 128 * 1024 * 1024


@pytest.mark.asyncio
async def test_tabular_service_lists_context_and_queries_datasets(tmp_path):
    app_context = ApplicationContext.get_instance()
    content_store = app_context.get_content_store()
    metadata_store = app_context.get_metadata_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-targets",
        file_name="targets.csv",
        content="city,target\nParis,15\nLyon,25\n",
    )

    service = TabularService()
    datasets = await service.list_datasets(_user())
    assert {dataset.document_uid for dataset in datasets} == {"doc-sales", "doc-targets"}

    dataset_by_uid = {dataset.document_uid: dataset for dataset in datasets}
    sales_alias = dataset_by_uid["doc-sales"].query_alias
    targets_alias = dataset_by_uid["doc-targets"].query_alias

    sales_frame = await service.read_dataset_frame(_user(), "doc-sales")
    assert sales_frame.to_dict(orient="records") == [
        {"city": "Paris", "amount": 10},
        {"city": "Lyon", "amount": 20},
    ]

    query_response = await service.query_read(
        _user(),
        request=TabularQueryRequest(
            sql=(f"SELECT s.city, s.amount, t.target FROM {sales_alias} AS s JOIN {targets_alias} AS t ON s.city = t.city ORDER BY s.amount DESC"),
        ),
    )
    assert query_response.rows == [
        {"city": "Lyon", "amount": 20, "target": 25},
        {"city": "Paris", "amount": 10, "target": 15},
    ]

    count_query = await service.query_read(_user(), request=TabularQueryRequest(sql=f"SELECT COUNT(*) AS total_rows FROM {sales_alias}"))
    assert count_query.rows == [{"total_rows": 2}]
    assert query_response.message is None
    assert count_query.message is None

    empty_sql = f"SELECT * FROM {sales_alias} WHERE 1 = 0"
    empty = await service.query_read(_user(), request=TabularQueryRequest(sql=empty_sql))
    assert empty.rows == []
    assert empty.error is None
    assert empty.sql_query == empty_sql
    assert empty.message == "Query executed successfully: 0 rows matched the conditions."

    for expression, expected in [("COUNT(*)", 0), ("SUM(amount)", None)]:
        aggregate = await service.query_read(_user(), request=TabularQueryRequest(sql=f"SELECT {expression} AS value FROM {sales_alias} WHERE 1 = 0"))
        assert aggregate.rows == [{"value": expected}]
        assert aggregate.message is None

    with pytest.raises(ValueError, match="Only SELECT or WITH statements are allowed"):
        await service.query_read(
            _user(),
            request=TabularQueryRequest(sql=f"DROP TABLE {sales_alias}"),
        )


@pytest.mark.asyncio
async def test_tabular_service_rejects_duckdb_table_functions_outside_authorized_datasets(tmp_path):
    """
    Verify read-only tabular queries cannot bypass dataset scoping with DuckDB functions.

    Why this exists:
    - Bare table functions such as `read_parquet(...)` are not mounted Fred
      datasets and must be blocked by the dataset allowlist before execution.

    How to use:
    - Ingest one valid dataset, then assert that a query using
      `read_parquet(...)` is rejected.
    """

    app_context = ApplicationContext.get_instance()
    content_store = app_context.get_content_store()
    metadata_store = app_context.get_metadata_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )

    service = TabularService()

    with pytest.raises(ValueError, match=r"unauthorized datasets: read_parquet\(\)"):
        await service.query_read(
            _user(),
            request=TabularQueryRequest(
                sql="SELECT * FROM read_parquet('/tmp/forbidden.parquet')",
            ),
        )


@pytest.mark.asyncio
async def test_tabular_service_rejects_explicit_dataset_requests_without_rebac_access(tmp_path, metadata_store):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    visible_metadata = await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-visible",
        file_name="visible.csv",
        content="city,amount\nParis,10\n",
    )
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-hidden",
        file_name="hidden.csv",
        content="city,amount\nLyon,20\n",
    )

    service = TabularService()
    service.rebac = _FakeRebac({"doc-visible"})

    datasets = await service.list_datasets(_user())
    assert [dataset.document_uid for dataset in datasets] == [visible_metadata.document_uid]

    with pytest.raises(PermissionError, match="doc-hidden"):
        await service.query_read(
            _user(),
            request=TabularQueryRequest(
                sql="SELECT 1",
                dataset_uids=["doc-hidden"],
            ),
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("denied_uid", ["sales.csv", "sales_alias", "doc-hidden"])
async def test_tabular_service_denial_points_a_wrong_identifier_at_the_listing_tool(tmp_path, metadata_store, denied_uid):
    """Wrong identifiers must point agents to real UIDs without leaking existence."""
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\n",
    )

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-hidden",
        file_name="hidden.csv",
        content="city,amount\nLyon,20\n",
    )

    service = TabularService()
    service.rebac = _FakeRebac({"doc-sales"})

    with pytest.raises(TabularDatasetPermissionError) as query_error:
        await service.query_read(
            _user(),
            request=TabularQueryRequest(
                sql="SELECT 1",
                dataset_uids=[denied_uid],
            ),
        )
    assert denied_uid in str(query_error.value)
    assert "not valid document uids" in str(query_error.value)
    assert "not a file name and not a SQL table alias" in str(query_error.value)
    assert "list_tabular_documents" in str(query_error.value)

    with pytest.raises(TabularDatasetPermissionError, match="list_tabular_documents"):
        await service.describe_documents(_user(), [denied_uid])

    with pytest.raises(PermissionError, match="list_tabular_documents"):
        await service._get_dataset_or_raise(user=_user(), document_uid=denied_uid)


@pytest.mark.asyncio
async def test_resolve_owned_attachment_dataset_authorizes_the_uploader_without_rebac(tmp_path, metadata_store):
    """
    ATTACH-TAB-01: a fast-ingested attachment carries no ReBAC tuple by
    design, so its uploader must still be authorized via ownership metadata
    — the same equality check `is_own_session_chunk` already applies to its
    vector chunks (DESIGN.md, "Session-Scoped Attachment Datasets").
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_attachment_csv(
        tmp_path=tmp_path,
        document_uid="doc-attachment",
        file_name="sales.csv",
        content="city,amount\nParis,10\n",
        uploaded_by="u-1",
    )

    service = TabularService()
    service.rebac = _FakeRebac(set())  # no ReBAC access to anything

    dataset = await service._resolve_owned_attachment_dataset(_user(), "doc-attachment")
    assert dataset is not None
    assert dataset.metadata.document_uid == "doc-attachment"


@pytest.mark.asyncio
async def test_excel_attachment_uses_corpus_tables_and_roadmap(tmp_path, metadata_store, monkeypatch):
    from openpyxl import Workbook

    from knowledge_flow_backend.core.processors.input.excel_processor.excel_processor import ExcelProcessor
    from knowledge_flow_backend.features.ingestion.ingestion_controller import IngestionController
    from knowledge_flow_backend.features.tabular.artifacts import read_tabular_multi_artifact

    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    monkeypatch.setattr(ExcelProcessor, "recalc", False)

    workbook = Workbook()
    first = workbook.active
    assert first is not None
    first.title = "Ventes"
    first.append(["city", "amount"])
    for index in range(30):
        first.append([f"city-{index}", index])
    second = workbook.create_sheet("Cibles")
    second.append(["city", "target"])
    second.append(["Paris", 42])
    path = tmp_path / "attachment.xlsx"
    workbook.save(path)

    controller = IngestionController.__new__(IngestionController)
    controller.service = SimpleNamespace(metadata_service=MetadataService())
    roadmap = await controller._build_attachment_excel_dataset(user=_user(), document_uid="excel-attachment", filename=path.name, raw_path=path)
    metadata = await metadata_store.get_metadata_by_uid("excel-attachment")
    assert metadata is not None
    multi = read_tabular_multi_artifact(metadata)
    assert multi is not None and len(multi.tables) == 2
    assert "Ventes" in roadmap and "Cibles" in roadmap
    assert content_store.get_output_artifact("excel-attachment/output/output.md").decode() == roadmap

    service = TabularService()
    service.rebac = _FakeRebac(set())
    inventory = await service.list_documents(_user(), attachment_uids=["excel-attachment"])
    assert len(inventory) == 1 and inventory[0].source_kind == "conversation_attachment"
    assert [table.query_alias for table in inventory[0].tables] == [table.query_alias for table in multi.tables]
    schemas = await service.describe_documents(_user(), ["excel-attachment"])
    assert len(schemas[0].tables) == 2
    assert schemas[0].markdown == roadmap
    response = await service.query_read(
        _user(),
        request=TabularQueryRequest(
            sql=f"SELECT COUNT(*) AS n FROM {multi.tables[0].query_alias}",
            dataset_uids=["excel-attachment"],
        ),
    )
    assert response.rows == [{"n": 30}]
    search = await service.search_values(_user(), request=TabularSearchRequest(keyword="city-29", dataset_uids=["excel-attachment"]))
    assert len(search.matches) == 1
    assert search.matches[0].document_uid == "excel-attachment"
    with pytest.raises(PermissionError):
        await service.describe_documents(_user("different-user"), ["excel-attachment"])

    service.rebac = _FakeRebacDisabled()
    assert "excel-attachment" not in {item.document_uid for item in await service.list_datasets(_user("different-user"))}
    with pytest.raises(FileNotFoundError):
        await service.query_read(
            _user("different-user"),
            request=TabularQueryRequest(sql=f"SELECT * FROM {multi.tables[0].query_alias}", dataset_uids=["excel-attachment"]),
        )


@pytest.mark.asyncio
async def test_resolve_owned_attachment_dataset_denies_a_different_user(tmp_path, metadata_store):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_attachment_csv(
        tmp_path=tmp_path,
        document_uid="doc-attachment",
        file_name="sales.csv",
        content="city,amount\nParis,10\n",
        uploaded_by="someone-else",
    )

    service = TabularService()
    service.rebac = _FakeRebac(set())

    dataset = await service._resolve_owned_attachment_dataset(_user(), "doc-attachment")
    assert dataset is None


@pytest.mark.asyncio
async def test_resolve_owned_attachment_dataset_ignores_a_tagged_document_even_with_the_fast_ingest_source_tag(tmp_path, metadata_store):
    """
    Hardening: `source_tag` is an operator-configured, client-suppliable
    string with nothing reserving "fast_ingest" against an operator naming a
    real corpus source the same way. A genuine attachment is always tagless
    by construction, so a same-named but tagged document — even one owned by
    the caller — must never be authorized through this fallback.
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    csv_path = tmp_path / "sales.csv"
    csv_path.write_text("city,amount\nParis,10\n", encoding="utf-8")
    metadata = DocumentMetadata(
        identity=Identity(document_name="sales.csv", document_uid="doc-collision", title="sales.csv"),
        source=SourceInfo(source_type=SourceType.PUSH, source_tag=FAST_INGEST_SOURCE_TAG),
        file=FileInfo(file_type=FileType.CSV, mime_type="text/csv"),
        tags=Tagging(tag_ids=["team-tag"]),
    )
    metadata.identity.uploaded_by = "u-1"
    processed = TabularProcessor().process(str(csv_path), metadata, emit_pointer_chunk=False)
    await MetadataService().save_document_metadata(_user(), processed)

    service = TabularService()
    dataset = await service._resolve_owned_attachment_dataset(_user(), "doc-collision")
    assert dataset is None


@pytest.mark.asyncio
async def test_resolve_owned_attachment_dataset_ignores_corpus_documents(tmp_path, metadata_store):
    # A tagged corpus document is never authorized through this fallback,
    # even for its own uploader — it must go through ReBAC like any other
    # corpus document.
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-corpus",
        file_name="sales.csv",
        content="city,amount\nParis,10\n",
    )

    service = TabularService()
    dataset = await service._resolve_owned_attachment_dataset(_user(), "doc-corpus")
    assert dataset is None


@pytest.mark.asyncio
async def test_query_read_authorizes_an_owned_attachment_dataset_with_no_rebac_tuple(tmp_path, metadata_store):
    """
    End-to-end: `query_read` on an explicitly requested attachment dataset
    succeeds via ownership metadata alone — the exact case a fail-closed
    ReBAC check could never resolve for an untagged document, now handled
    without minting any ReBAC tuple.
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    metadata = await _ingest_attachment_csv(
        tmp_path=tmp_path,
        document_uid="doc-attachment",
        file_name="sales.csv",
        content="city,amount\nParis,10\nLyon,20\n",
        uploaded_by="u-1",
    )

    service = TabularService()
    service.rebac = _FakeRebac(set())
    dataset = await service._resolve_owned_attachment_dataset(_user(), metadata.document_uid)
    assert dataset is not None

    response = await service.query_read(
        _user(),
        request=TabularQueryRequest(
            sql=f"SELECT COUNT(*) AS n FROM {dataset.query_alias}",
            dataset_uids=[metadata.document_uid],
        ),
    )
    assert response.rows == [{"n": 2}]


@pytest.mark.asyncio
async def test_removed_attachment_fails_only_in_the_session_that_lost_it(tmp_path, metadata_store):
    metadata = await _ingest_attachment_csv(
        tmp_path=tmp_path,
        document_uid="doc-attachment",
        file_name="sales.csv",
        content="city,amount\nParis,10\nLyon,20\n",
        uploaded_by="u-1",
    )
    service = TabularService()
    service.rebac = _FakeRebac(set())
    dataset = await service._resolve_owned_attachment_dataset(_user(), metadata.document_uid)
    assert dataset is not None
    attached = TabularQueryRequest(
        sql=f"SELECT AVG(amount) AS average_amount FROM {dataset.query_alias}",
        dataset_uids=[metadata.document_uid],
        attachment_uids=[metadata.document_uid],
        include_corpus_scope=False,
    )
    detached = attached.model_copy(update={"attachment_uids": [], "include_session_scope": False})

    assert (await service.query_read(_user(), request=attached)).rows == [{"average_amount": 15.0}]
    with pytest.raises(TabularDatasetPermissionError):
        await service.query_read(_user(), request=detached)
    assert (await service.query_read(_user(), request=attached)).rows == [{"average_amount": 15.0}]

    service.rebac = _FakeRebac({metadata.document_uid})
    with pytest.raises(TabularDatasetNotFoundError):
        await service.query_read(_user(), request=detached)


@pytest.mark.asyncio
async def test_rebac_disabled_listing_excludes_fast_ingest_attachments(tmp_path, metadata_store):
    """
    P1 (codex review): the ReBAC-disabled branch of `_resolve_authorized_datasets`
    lists every metadata record unconditionally (`get_all_metadata({})`) —
    a deliberate "no authorization enforced" mode for corpus documents, predating
    ATTACH-TAB-01. Fast-ingest attachments are session-scoped by design and were
    never meant to depend on ReBAC being enabled for that isolation (they carry
    no ReBAC tuple at all, ever); without excluding them here, a ReBAC-disabled
    deployment would enumerate every user's session-scoped attachment to every
    other user via `list_documents`/`list_datasets`.
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    corpus_metadata = await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-corpus",
        file_name="quarterly.csv",
        content="city,amount\nParis,10\n",
    )
    await _ingest_attachment_csv(
        tmp_path=tmp_path,
        document_uid="doc-alice-attachment",
        file_name="sales.csv",
        content="city,amount\nLyon,20\n",
        uploaded_by="alice",
    )

    service = TabularService()
    service.rebac = _FakeRebacDisabled()

    # A completely different user, in a ReBAC-disabled deployment: the corpus
    # document is visible (that mode's whole point), Alice's attachment must not be.
    datasets = await service.list_datasets(_user("bob"))
    visible_uids = {dataset.document_uid for dataset in datasets}
    assert corpus_metadata.document_uid in visible_uids
    assert "doc-alice-attachment" not in visible_uids


@pytest.mark.asyncio
async def test_rebac_disabled_listing_keeps_a_tagged_corpus_document_with_a_colliding_source_tag(tmp_path, metadata_store):
    """
    `source_tag` alone was checked here, not tags -- but `source_tag` is an
    operator-configured, client-suppliable string (`document_sources`) with
    nothing reserving "fast_ingest" against a real corpus source named the
    same way (the same collision every other attachment-classification check
    in this module already guards against). Excluding on source_tag alone
    would have hidden a genuine tagged corpus document from a ReBAC-disabled
    deployment's listing, contradicting that mode's whole point.
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    csv_path = tmp_path / "quarterly.csv"
    csv_path.write_text("city,amount\nParis,10\n", encoding="utf-8")
    metadata = DocumentMetadata(
        identity=Identity(document_name="quarterly.csv", document_uid="doc-tagged-colliding", title="quarterly.csv"),
        source=SourceInfo(source_type=SourceType.PUSH, source_tag=FAST_INGEST_SOURCE_TAG),
        file=FileInfo(file_type=FileType.CSV, mime_type="text/csv"),
        tags=Tagging(tag_ids=["team-tag"]),
    )
    processed = TabularProcessor().process(str(csv_path), metadata)
    await MetadataService().save_document_metadata(_user(), processed)

    service = TabularService()
    service.rebac = _FakeRebacDisabled()

    datasets = await service.list_datasets(_user("bob"))
    visible_uids = {dataset.document_uid for dataset in datasets}
    assert "doc-tagged-colliding" in visible_uids


@pytest.mark.asyncio
async def test_rebac_disabled_still_denies_non_owner_explicit_attachment_query(tmp_path, metadata_store):
    """
    Closes the loop on the fix above: even with ReBAC fully disabled AND
    `has_user_permission` answering `True` unconditionally (the worst case,
    see `_FakeRebacDisabled`), a non-owner explicitly naming another user's
    attachment uid in `query_read` must still be refused — the ownership
    check (`_resolve_owned_attachment_dataset`), not ReBAC, is what actually
    decides access for this document class, and that check never depends on
    whether ReBAC itself is enabled.
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    metadata = await _ingest_attachment_csv(
        tmp_path=tmp_path,
        document_uid="doc-alice-attachment",
        file_name="sales.csv",
        content="city,amount\nLyon,20\n",
        uploaded_by="alice",
    )

    service = TabularService()
    service.rebac = _FakeRebacDisabled()

    # `has_user_permission` answers True unconditionally in this fake (see its
    # docstring), so the caller is never flagged "forbidden" — it falls
    # through to "not found" instead. Either way, the point under test is
    # that mallory never gets alice's data back.
    with pytest.raises(FileNotFoundError, match="doc-alice-attachment"):
        await service.query_read(
            _user("mallory"),
            request=TabularQueryRequest(
                sql="SELECT 1",
                dataset_uids=[metadata.document_uid],
            ),
        )


@pytest.mark.asyncio
async def test_rebac_disabled_owner_can_still_query_their_own_attachment(tmp_path, metadata_store):
    """The ownership fallback still works for the real owner even when ReBAC
    is disabled — the fix above only removes attachments from blind
    enumeration, it does not break explicit-uid access to one's own data."""
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    metadata = await _ingest_attachment_csv(
        tmp_path=tmp_path,
        document_uid="doc-alice-attachment",
        file_name="sales.csv",
        content="city,amount\nLyon,20\n",
        uploaded_by="alice",
    )

    service = TabularService()
    service.rebac = _FakeRebacDisabled()
    dataset = await service._resolve_owned_attachment_dataset(_user("alice"), metadata.document_uid)
    assert dataset is not None

    response = await service.query_read(
        _user("alice"),
        request=TabularQueryRequest(
            sql=f"SELECT COUNT(*) AS n FROM {dataset.query_alias}",
            dataset_uids=[metadata.document_uid],
        ),
    )
    assert response.rows == [{"n": 1}]


@pytest.mark.asyncio
async def test_tabular_service_lists_authorized_datasets_with_targeted_metadata_lookup(tmp_path, metadata_store):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-visible",
        file_name="visible.csv",
        content="city,amount\nParis,10\n",
    )
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-hidden",
        file_name="hidden.csv",
        content="city,amount\nLyon,20\n",
    )

    service = TabularService()
    tracking_store = _TrackingMetadataStore(metadata_store)
    service.metadata_store = tracking_store
    service.rebac = _FakeRebac({"doc-visible"})

    datasets = await service.list_datasets(_user())

    assert [dataset.document_uid for dataset in datasets] == ["doc-visible"]
    assert tracking_store.get_all_metadata_calls == 0
    assert tracking_store.metadata_in_tags_calls == [["lib-doc-visible"]]


@pytest.mark.asyncio
async def test_describe_documents_resolves_owned_attachments_with_one_batch_lookup(tmp_path, metadata_store):
    """
    The ownership fallback used to run one concurrent
    `get_metadata_by_uid` per requested uid — an unbounded caller-supplied
    list (`dataset_uids`/`document_uids`) fanned out that many concurrent
    metadata-store round trips at once. It must resolve through a single
    batch `get_metadata_by_uids` call instead (chunked internally by the
    store, so it stays bounded regardless of how many uids are requested).
    """
    await _ingest_attachment_csv(
        tmp_path=tmp_path,
        document_uid="doc-attachment-a",
        file_name="a.csv",
        content="city,amount\nParis,10\n",
        uploaded_by="alice",
    )
    await _ingest_attachment_csv(
        tmp_path=tmp_path,
        document_uid="doc-attachment-b",
        file_name="b.csv",
        content="city,amount\nLyon,20\n",
        uploaded_by="alice",
    )

    service = TabularService()
    tracking_store = _TrackingMetadataStore(metadata_store)
    service.metadata_store = tracking_store
    # Attachments carry no ReBAC tuple by design, so an empty readable set
    # still forces every uid through the ownership fallback being tested.
    service.rebac = _FakeRebac(set())

    schemas = await service.describe_documents(_user("alice"), ["doc-attachment-a", "doc-attachment-b"])

    assert {schema.document_uid for schema in schemas} == {"doc-attachment-a", "doc-attachment-b"}
    assert tracking_store.get_metadata_by_uid_calls == []
    assert tracking_store.get_metadata_by_uids_calls == [["doc-attachment-a", "doc-attachment-b"]]


@pytest.mark.asyncio
async def test_tabular_service_requires_httpfs_for_remote_locations(tmp_path, metadata_store):
    """
    Verify remote tabular access fails clearly when `httpfs` cannot be loaded.

    Why this exists:
    - Remote S3-compatible access must stay `httpfs`-only with no hidden local
      copy fallback.

    How to use:
    - Wrap the local content store with presigned URLs and force
      `_ensure_httpfs_ready(...)` to fail.
    """

    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )

    service = TabularService()
    service.content_store = _PresignedLocalContentStore(content_store)
    service._ensure_httpfs_ready = lambda connection: (_ for _ in ()).throw(  # type: ignore[method-assign]
        RuntimeError("DuckDB httpfs is required for remote tabular dataset access.")
    )

    dataset = (await service.list_datasets(_user()))[0]
    with pytest.raises(RuntimeError, match="DuckDB httpfs is required"):
        await service.query_read(
            _user(),
            request=TabularQueryRequest(
                sql=f"SELECT city, amount FROM {dataset.query_alias} ORDER BY amount DESC",
            ),
        )

    with pytest.raises(RuntimeError, match="DuckDB httpfs is required"):
        await service.read_dataset_frame(_user(), "doc-sales")

    assert service.content_store.internal_presigned_calls >= 2
    assert service.content_store.public_presigned_calls == 0


@pytest.mark.asyncio
async def test_tabular_service_fails_cleanly_without_signed_url_or_local_path(tmp_path, metadata_store):
    """
    Verify unsupported content stores fail as an explicit tabular capability error.

    Why this exists:
    - GCS Workload Identity deployments can write Parquet artifacts before GCS
      V4 signed URLs are implemented, but DuckDB cannot read those artifacts
      through `get_object_stream(...)`.

    How to use:
    - The API layer maps this service exception to an unsupported-operation
      response instead of a generic 500.
    """

    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )

    service = TabularService()
    service.content_store = _UnsupportedRemoteContentStore(content_store)

    with pytest.raises(TabularDatasetAccessUnsupportedError, match="Unsupported operation"):
        await service.read_dataset_frame(_user(), "doc-sales")


@pytest.mark.asyncio
async def test_tabular_service_scopes_datasets_to_active_team_and_libraries(tmp_path, metadata_store):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-team-a",
        file_name="sales-team-a.csv",
        content="city,amount\nParis,10\n",
        tag_ids=["tag-team-a"],
        tag_names=["Team A"],
    )
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-team-b",
        file_name="sales-team-b.csv",
        content="city,amount\nLyon,20\n",
        tag_ids=["tag-team-b"],
        tag_names=["Team B"],
    )

    service = TabularService()
    service.tag_service = _FakeTagService(
        readable_tag_ids={"tag-team-a", "tag-team-b"},
        team_scopes={"team-a": {"tag-team-a"}, "team-b": {"tag-team-b"}},
    )

    team_a_datasets = await service.list_datasets(
        _user(),
        owner_filter=OwnerFilter.TEAM,
        team_id="team-a",
    )
    assert [dataset.document_uid for dataset in team_a_datasets] == ["doc-team-a"]

    [scoped_schema] = await service.describe_documents(
        _user(),
        ["doc-team-a"],
        owner_filter=OwnerFilter.TEAM,
        team_id="team-a",
    )
    assert scoped_schema.document_uid == "doc-team-a"
    assert scoped_schema.kind == "csv"

    assert (
        await service.list_datasets(
            _user(),
            owner_filter=OwnerFilter.TEAM,
            team_id="team-a",
            document_library_tags_ids=["tag-team-b"],
        )
    ) == []

    all_datasets = await service.list_datasets(_user())
    alias_by_uid = {dataset.document_uid: dataset.query_alias for dataset in all_datasets}

    scoped_rows = await service.query_read(
        _user(),
        request=TabularQueryRequest(
            sql=f"SELECT city, amount FROM {alias_by_uid['doc-team-a']}",
            owner_filter=OwnerFilter.TEAM,
            team_id="team-a",
        ),
    )
    assert scoped_rows.rows == [{"city": "Paris", "amount": 10}]

    with pytest.raises(ValueError, match="unauthorized datasets"):
        await service.query_read(
            _user(),
            request=TabularQueryRequest(
                sql=f"SELECT city, amount FROM {alias_by_uid['doc-team-b']}",
                owner_filter=OwnerFilter.TEAM,
                team_id="team-a",
            ),
        )


@pytest.mark.asyncio
async def test_tabular_service_expands_excel_workbook_into_multiple_datasets(tmp_path):
    """
    Vérifie la chaîne spreadsheet complète : input Excel (upload Parquet en clés
    canoniques + sidecar), output (promotion en `tabular_multi_v1`), puis
    éclatement 1 document → N datasets interrogeables en SQL avec les alias
    déterministes publiés dans le catalogue.
    """
    from knowledge_flow_backend.features.tabular.artifacts import build_table_query_alias, read_tabular_multi_artifact

    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    document_uid = "doc-excel"
    # Input stage (output.md + tables.json + Parquet en clés canoniques) puis
    # output stage (promotion du sidecar dans metadata.extensions)
    metadata, output_dir = await _ingest_excel_workbook(tmp_path=tmp_path, document_uid=document_uid)
    assert (output_dir / "output.md").is_file()
    multi = read_tabular_multi_artifact(metadata)
    assert multi is not None and len(multi.tables) == 2
    assert metadata.processing.stages[ProcessingStage.SQL_INDEXED] == ProcessingStatus.DONE

    # La sauvegarde (pruning des révisions) ne doit pas supprimer les tables courantes
    prefix = document_artifact_prefix(
        artifacts_prefix=ApplicationContext.get_instance().get_config().storage.tabular_store.artifacts_prefix,
        document_uid=document_uid,
    )
    assert {stored.key for stored in content_store.list_objects(prefix)} == {table.object_key for table in multi.tables}

    # Le service éclate le document en un dataset par table, alias stockés
    service = TabularService()
    datasets = await service.list_datasets(_user())
    ventes_alias = build_table_query_alias(document_uid, "Ventes", 1)
    cibles_alias = build_table_query_alias(document_uid, "Cibles", 1)
    assert {dataset.query_alias for dataset in datasets} == {ventes_alias, cibles_alias}
    assert {dataset.document_uid for dataset in datasets} == {document_uid}

    # Les deux tables se montent et se joignent en SQL
    joined = await service.query_read(
        _user(),
        request=TabularQueryRequest(
            sql=f"SELECT v.city, v.amount, c.target FROM {ventes_alias} AS v JOIN {cibles_alias} AS c ON v.city = c.city ORDER BY v.city",
        ),
    )
    assert [row["city"] for row in joined.rows] == ["Lyon", "Paris"]

    # Scoper la requête sur l'uid du document monte bien TOUTES ses tables
    scoped = await service.query_read(
        _user(),
        request=TabularQueryRequest(
            sql=f"SELECT COUNT(*) AS n FROM {cibles_alias}",
            dataset_uids=[document_uid],
        ),
    )
    assert scoped.rows == [{"n": 2}]


@pytest.mark.asyncio
async def test_tabular_service_lists_documents_mixing_csv_and_spreadsheet(tmp_path, metadata_store):
    """
    Vérifie la surface document-centrique : un document par entrée (CSV comme
    classeur), kind correct, tables imbriquées avec alias, et liste allégée
    (pas de colonnes — elles relèvent de l'endpoint schemas).
    """
    from knowledge_flow_backend.features.tabular.artifacts import build_table_query_alias

    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )
    await _ingest_excel_workbook(tmp_path=tmp_path, document_uid="doc-excel")

    service = TabularService()
    documents = await service.list_documents(_user())
    documents_by_uid = {document.document_uid: document for document in documents}
    assert set(documents_by_uid) == {"doc-sales", "doc-excel"}

    csv_document = documents_by_uid["doc-sales"]
    assert csv_document.kind == "csv"
    assert len(csv_document.tables) == 1
    assert csv_document.tables[0].sheet is None
    assert csv_document.tables[0].row_count == 2

    excel_document = documents_by_uid["doc-excel"]
    assert excel_document.kind == "spreadsheet"
    assert {table.sheet for table in excel_document.tables} == {"Ventes", "Cibles"}
    assert {table.query_alias for table in excel_document.tables} == {
        build_table_query_alias("doc-excel", "Ventes", 1),
        build_table_query_alias("doc-excel", "Cibles", 1),
    }

    # La liste reste légère : le résumé de table n'expose pas les colonnes.
    assert "columns" not in csv_document.tables[0].model_dump()


@pytest.mark.asyncio
async def test_tabular_service_describes_documents_in_batch_with_all_tables(tmp_path, metadata_store):
    """
    Verify one mixed batch includes CSV types and the complete Excel catalog
    before every typed table, while denied and missing uids fail closed.
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )
    metadata, output_dir = await _ingest_excel_workbook(tmp_path=tmp_path, document_uid="doc-excel")
    content_store.save_output("doc-excel", output_dir)
    metadata.mark_stage_done(ProcessingStage.PREVIEW_READY)
    await MetadataService().save_document_metadata(_user(), metadata)

    service = TabularService()
    schemas = await service.describe_documents(_user(), ["doc-sales", "doc-excel"])
    assert [schema.document_uid for schema in schemas] == ["doc-sales", "doc-excel"]

    csv_schema, excel_schema = schemas
    assert csv_schema.kind == "csv"
    assert csv_schema.markdown is None
    assert [column.name for column in csv_schema.tables[0].columns] == ["city", "amount"]
    assert "is_categorical" not in csv_schema.tables[0].columns[0].model_dump()
    assert csv_schema.tables[0].columns[0].categorical_values == ["Lyon", "Paris"]
    assert csv_schema.tables[0].columns[1].min_value == 10
    assert csv_schema.tables[0].columns[1].max_value == 20

    assert excel_schema.kind == "spreadsheet"
    assert excel_schema.markdown is not None
    assert "# Extraction summary" in excel_schema.markdown
    assert excel_schema.model_dump_json().index('"markdown"') < excel_schema.model_dump_json().index('"tables"')
    assert len(excel_schema.tables) == 2
    columns_by_sheet = {table.sheet: [column.name for column in table.columns] for table in excel_schema.tables}
    assert columns_by_sheet == {"Ventes": ["city", "amount"], "Cibles": ["city", "target"]}
    ventes_columns = next(table.columns for table in excel_schema.tables if table.sheet == "Ventes")
    assert "is_categorical" not in ventes_columns[0].model_dump()
    assert ventes_columns[0].categorical_values == ["Lyon", "Paris"]
    assert ventes_columns[1].min_value == 10
    assert ventes_columns[1].max_value == 20
    assert all(table.query_alias in excel_schema.markdown for table in excel_schema.tables)

    with pytest.raises(ValueError, match="At least one document uid"):
        await service.describe_documents(_user(), [])

    service.rebac = _FakeRebac({"doc-sales", "doc-excel", "doc-unknown"})
    with pytest.raises(FileNotFoundError, match="doc-unknown"):
        await service.describe_documents(_user(), ["doc-sales", "doc-unknown"])

    service.rebac = _FakeRebac({"doc-sales"})
    with pytest.raises(PermissionError, match="doc-hidden"):
        await service.describe_documents(_user(), ["doc-sales", "doc-hidden"])


@pytest.mark.asyncio
async def test_describe_documents_reads_values_instead_of_legacy_metadata(tmp_path, metadata_store):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    csv_metadata = await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount,rate\nParis,10,-1.5\nLyon,20,2.25\n",
    )
    for column in csv_metadata.extensions[TABULAR_EXTENSION_KEY]["columns"]:
        if column["name"] == "city":
            column["sample_values"] = ["stale city"]
        elif column["name"] == "amount":
            column["min_value"] = 999
            column["max_value"] = 999
        else:
            column.pop("min_value", None)
            column.pop("max_value", None)
    await MetadataService().save_document_metadata(_user(), csv_metadata)

    excel_metadata, output_dir = await _ingest_excel_workbook(tmp_path=tmp_path, document_uid="doc-excel")
    content_store.save_output("doc-excel", output_dir)
    excel_metadata.mark_stage_done(ProcessingStage.PREVIEW_READY)
    for table in excel_metadata.extensions[TABULAR_MULTI_EXTENSION_KEY]["tables"]:
        for column in table["columns"]:
            if column["name"] == "city":
                column["sample_values"] = ["stale city"]
            else:
                column.pop("min_value", None)
                column.pop("max_value", None)
    await MetadataService().save_document_metadata(_user(), excel_metadata)

    service = TabularService()
    descriptions = await service.describe_documents(_user(), ["doc-sales", "doc-excel"])
    csv_columns = {column.name: column for column in descriptions[0].tables[0].columns}
    assert csv_columns["city"].categorical_values == ["Lyon", "Paris"]
    assert (csv_columns["amount"].min_value, csv_columns["amount"].max_value) == (10, 20)
    assert (csv_columns["rate"].min_value, csv_columns["rate"].max_value) == (-1.5, 2.25)
    excel_bounds = {table.sheet: (table.columns[1].min_value, table.columns[1].max_value) for table in descriptions[1].tables}
    assert excel_bounds == {"Ventes": (10, 20), "Cibles": (15, 25)}
    assert all(table.columns[0].categorical_values == ["Lyon", "Paris"] for table in descriptions[1].tables)
    assert descriptions[1].markdown is not None


@pytest.mark.asyncio
async def test_describe_documents_reads_current_values_on_every_call(tmp_path, metadata_store):
    import pandas as pd

    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    metadata = await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-current",
        file_name="current.csv",
        content="city,score\nParis,-1.5\nLyon,2.25\n",
    )
    artifact = read_tabular_artifact(metadata)
    assert artifact is not None

    service = TabularService()
    first = (await service.describe_documents(_user(), ["doc-current"]))[0].tables[0].columns
    assert first[0].categorical_values == ["Lyon", "Paris"]
    assert (first[1].min_value, first[1].max_value) == (-1.5, 2.25)

    replacement = tmp_path / "replacement.parquet"
    pd.DataFrame({"city": ["Milan", "Rome", "Turin"], "score": [-5.0, 30.0, 15.0]}).to_parquet(replacement, index=False)
    content_store.put_file(artifact.object_key, replacement, content_type="application/vnd.apache.parquet")
    second = (await service.describe_documents(_user(), ["doc-current"]))[0].tables[0].columns
    assert second[0].categorical_values == ["Milan", "Rome", "Turin"]
    assert (second[1].min_value, second[1].max_value) == (-5.0, 30.0)

    pd.DataFrame({"city": [None, None], "score": [float("inf"), float("nan")]}).to_parquet(replacement, index=False)
    content_store.put_file(artifact.object_key, replacement, content_type="application/vnd.apache.parquet")
    third = (await service.describe_documents(_user(), ["doc-current"]))[0].tables[0].columns
    assert third[0].categorical_values == []
    assert (third[1].min_value, third[1].max_value) == (None, None)

    stored = read_tabular_artifact(await metadata_store.get_metadata_by_uid("doc-current"))
    assert stored is not None
    assert stored.columns[0].sample_values is None
    assert (stored.columns[1].min_value, stored.columns[1].max_value) == (None, None)


@pytest.mark.asyncio
async def test_describe_documents_reads_all_twenty_workbook_tables(tmp_path, metadata_store, monkeypatch):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    metadata, output_dir = await _ingest_excel_workbook(tmp_path=tmp_path, document_uid="doc-twenty", extra_tables=18)
    content_store.save_output("doc-twenty", output_dir)
    metadata.mark_stage_done(ProcessingStage.PREVIEW_READY)
    await MetadataService().save_document_metadata(_user(), metadata)

    tables = (await TabularService().describe_documents(_user(), ["doc-twenty"]))[0].tables
    assert len(tables) == 20
    assert all(table.columns[0].categorical_values == ["Lyon", "Paris"] for table in tables)
    assert [(table.columns[1].min_value, table.columns[1].max_value) for table in tables[:2]] == [(10, 20), (15, 25)]
    assert [(table.columns[1].min_value, table.columns[1].max_value) for table in tables[2:]] == [(index, index + 10) for index in range(18)]

    limited_service = TabularService()
    limited_service.tabular_config = limited_service.tabular_config.model_copy(update={"query": limited_service.tabular_config.query.model_copy(update={"max_selected_datasets": 19})})
    monkeypatch.setattr(limited_service, "_resolve_dataset_location", lambda *_: pytest.fail("No table scan above the configured limit"))
    with pytest.raises(ValueError, match="above the limit of 19"):
        await limited_service.describe_documents(_user(), ["doc-twenty"])


@pytest.mark.asyncio
async def test_describe_documents_checks_all_uids_before_reading_tables(tmp_path, metadata_store, monkeypatch):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-allowed",
        file_name="allowed.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-denied",
        file_name="denied.csv",
        content="city,amount\nParis,30\nLyon,40\n",
    )
    service = TabularService()
    monkeypatch.setattr(service, "rebac", _FakeRebac({"doc-allowed"}))
    monkeypatch.setattr(service, "_resolve_dataset_location", lambda *_: pytest.fail("No Parquet read before all UIDs are authorized"))
    with pytest.raises(PermissionError):
        await service.describe_documents(_user(), ["doc-allowed", "doc-denied"])


@pytest.mark.asyncio
async def test_describe_documents_fails_when_a_table_artifact_is_missing(tmp_path, metadata_store):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    metadata = await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-missing-artifact",
        file_name="missing.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )
    artifact = read_tabular_artifact(metadata)
    assert artifact is not None
    assert isinstance(content_store, FileSystemContentStore)
    (content_store.object_root / artifact.object_key).unlink()

    with pytest.raises(FileNotFoundError, match="Tabular artifact"):
        await TabularService().describe_documents(_user(), ["doc-missing-artifact"])


@pytest.mark.asyncio
async def test_describe_documents_checks_artifacts_without_value_columns(tmp_path, metadata_store):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    metadata = await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-plain-strings",
        file_name="plain-strings.csv",
        content="name\nAlice\nBob\nCarla\n",
    )
    artifact = read_tabular_artifact(metadata)
    assert artifact is not None
    assert artifact.columns[0].is_categorical is False
    assert isinstance(content_store, FileSystemContentStore)
    (content_store.object_root / artifact.object_key).unlink()

    with pytest.raises(FileNotFoundError, match="Tabular artifact"):
        await TabularService().describe_documents(_user(), ["doc-plain-strings"])


@pytest.mark.asyncio
async def test_describe_documents_redacts_signed_url_from_parquet_errors(tmp_path, metadata_store, monkeypatch):
    import duckdb

    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-signed",
        file_name="signed.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )

    signed_url = "https://signed.example.invalid/data.parquet?X-Amz-Signature=secret"

    class FailingConnection:
        def from_parquet(self, _location):
            raise duckdb.IOException(f"Could not read {signed_url}")

    service = TabularService()
    monkeypatch.setattr(service, "_resolve_dataset_location", lambda *_: signed_url)
    monkeypatch.setattr(service, "_ensure_httpfs_ready", lambda *_: None)
    monkeypatch.setattr("knowledge_flow_backend.features.tabular.service.open_duckdb_connection", lambda *_args, **_kwargs: FailingConnection())
    monkeypatch.setattr("knowledge_flow_backend.features.tabular.service.close_duckdb_connection", lambda *_args: None)

    with pytest.raises(TabularDatasetReadError) as exc_info:
        await service.describe_documents(_user(), ["doc-signed"])
    assert "secret" not in str(exc_info.value)
    assert "<redacted-signed-url>" in str(exc_info.value)


@pytest.mark.asyncio
async def test_tabular_service_requires_ready_excel_catalog(tmp_path, metadata_store):
    """
    A workbook description fails when its catalog is not ready or stored;
    CSV descriptions never need a markdown artifact.
    """
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\nLyon,20\n",
    )
    metadata, output_dir = await _ingest_excel_workbook(tmp_path=tmp_path, document_uid="doc-excel")

    service = TabularService()
    [csv_description] = await service.describe_documents(_user(), ["doc-sales"])
    assert csv_description.markdown is None

    with pytest.raises(FileNotFoundError, match="Preview not ready") as error:
        await service.describe_documents(_user(), ["doc-excel"])
    assert error.value.reason == "preview_not_ready"

    metadata.mark_stage_done(ProcessingStage.PREVIEW_READY)
    await MetadataService().save_document_metadata(_user(), metadata)
    with pytest.raises(FileNotFoundError, match="output.md") as error:
        await service.describe_documents(_user(), ["doc-excel"])
    assert error.value.reason == "preview_artifact_unavailable"

    content_store.save_output("doc-excel", output_dir)
    [description] = await service.describe_documents(_user(), ["doc-excel"])
    assert description.markdown is not None
    assert "# Extraction summary" in description.markdown

    service.rebac = _FakeRebac(set())
    with pytest.raises(PermissionError, match="doc-excel"):
        await service.describe_documents(_user(), ["doc-excel"])


def test_tabular_service_httpfs_install_is_attempted_after_load_failure():
    """
    Verify the tabular runtime tries `INSTALL httpfs` after a failed load.

    Why this exists:
    - Connected environments may start without the extension preloaded even
      though remote tabular access is still expected to work.

    How to use:
    - Call `_ensure_httpfs_ready(...)` with a fake DuckDB connection whose
      first `LOAD httpfs` fails and whose subsequent install+load succeeds.

    Example:
    - `service._ensure_httpfs_ready(fake_connection)`
    """

    class _ConnectionProbe:
        def __init__(self) -> None:
            self.commands: list[str] = []
            self._first_load = True

        def execute(self, sql: str) -> None:
            self.commands.append(sql)
            if sql == "LOAD httpfs" and self._first_load:
                self._first_load = False
                raise RuntimeError("missing extension")

    service = TabularService()
    connection = _ConnectionProbe()

    service._ensure_httpfs_ready(connection)  # type: ignore[arg-type]

    assert connection.commands == ["LOAD httpfs", "INSTALL httpfs", "LOAD httpfs"]


class _FakeVectorStore:
    """Records `add_documents` calls without touching a real vector backend."""

    def __init__(self, *, raise_on_add: bool = False):
        self.raise_on_add = raise_on_add
        self.added_documents: list = []

    def add_documents(self, documents):
        if self.raise_on_add:
            raise RuntimeError("simulated vector store failure")
        self.added_documents.extend(documents)
        return [doc.metadata.get("chunk_uid") for doc in documents]


def test_tabular_processor_pointer_chunks_disabled_by_default(tmp_path):
    """
    Verify the disabled-by-default path is untouched (RAG-DATASET-DISCOVERY-RFC.md §8:
    measured activation — no embedder/vector-store dependency paid unless enabled).
    """
    csv_path = tmp_path / "sales.csv"
    csv_path.write_text("city,amount\nParis,10\nLyon,20\n", encoding="utf-8")

    processor = TabularProcessor()
    assert processor.tabular_config.pointer_chunks_enabled is False
    assert processor.vector_store is None
    assert processor.embedder is None

    metadata = _metadata(document_uid="doc-no-pointer", file_name="sales.csv")
    processed_metadata = processor.process(str(csv_path), metadata)

    artifact = read_tabular_artifact(processed_metadata)
    assert artifact is not None
    assert processed_metadata.processing.stages[ProcessingStage.SQL_INDEXED] == ProcessingStatus.DONE


def test_tabular_processor_emits_dataset_pointer_chunk_when_enabled(tmp_path):
    """
    Verify the pointer-chunk content, id, and kind match RAG-DATASET-DISCOVERY-RFC.md
    §2.1/§2.2/§2.4: one deterministic chunk, injection-resistant fixed template, no
    sample values in this increment.
    """
    csv_path = tmp_path / "sales.csv"
    csv_path.write_text("city,amount\nParis,10\nLyon,20\n", encoding="utf-8")

    processor = TabularProcessor()
    processor.tabular_config.pointer_chunks_enabled = True
    fake_vector_store = _FakeVectorStore()
    processor.vector_store = fake_vector_store

    metadata = _metadata(document_uid="doc-pointer", file_name="sales.csv")
    processed_metadata = processor.process(str(csv_path), metadata)

    assert len(fake_vector_store.added_documents) == 1
    pointer_document = fake_vector_store.added_documents[0]

    assert pointer_document.metadata["chunk_uid"] == "doc-pointer::pointer"
    assert pointer_document.metadata["chunk_kind"] == "dataset_pointer"
    assert pointer_document.metadata["document_uid"] == "doc-pointer"
    # VectorSearchService unconditionally filters on metadata.retrievable=true
    # (vector_search_service.py:335,439,518) — without this the pointer chunk
    # is written but invisible to every search call. Caught live (2026-07-19)
    # by inspecting the actual OpenSearch document after a real ingestion.
    assert pointer_document.metadata["retrievable"] is True
    # Every deletion/consistency path in metadata/service.py gates its vector
    # cleanup on ProcessingStage.VECTORIZED being marked — without this, a
    # deleted tabular dataset leaves its pointer chunk permanently orphaned.
    # Caught live (2026-07-19): tabular artifacts/content were deleted but the
    # vector chunk was left behind because this guard never saw VECTORIZED.
    assert processed_metadata.processing.stages[ProcessingStage.VECTORIZED] == ProcessingStatus.DONE

    text = pointer_document.page_content
    assert "[DATASET POINTER" in text
    assert "[END DATASET POINTER]" in text
    assert "city" in text and "amount" in text
    assert "read_query" in text
    assert "dataset_uid=doc-pointer" in text
    # Increment 1 explicitly excludes sample values (§2.4) — guard against
    # accidentally reintroducing real cell values into the pointer text.
    assert "Paris" not in text
    assert "Lyon" not in text
    assert "Sample values" not in text


def test_tabular_processor_skips_pointer_chunk_when_disabled_per_call(tmp_path):
    """
    Verify `emit_pointer_chunk=False` overrides an enabled deployment config.

    Why this exists:
    - `flat_metadata_from` (used by `_emit_pointer_chunk`) carries no
      `scope`/`user_id` fields, so a pointer chunk for a session-scoped chat
      attachment would be visible to every user's search regardless of the
      deployment's `pointer_chunks_enabled` setting (DESIGN.md,
      "Session-Scoped Attachment Datasets"). The per-call override is what
      the attachment ingestion path relies on to prevent that leak.
    """
    csv_path = tmp_path / "sales.csv"
    csv_path.write_text("city,amount\nParis,10\nLyon,20\n", encoding="utf-8")

    processor = TabularProcessor()
    processor.tabular_config.pointer_chunks_enabled = True
    fake_vector_store = _FakeVectorStore()
    processor.vector_store = fake_vector_store

    metadata = _metadata(document_uid="doc-attachment", file_name="sales.csv")
    processed_metadata = processor.process(str(csv_path), metadata, emit_pointer_chunk=False)

    assert fake_vector_store.added_documents == []
    artifact = read_tabular_artifact(processed_metadata)
    assert artifact is not None
    assert processed_metadata.processing.stages[ProcessingStage.SQL_INDEXED] == ProcessingStatus.DONE
    assert ProcessingStage.VECTORIZED not in processed_metadata.processing.stages


def test_tabular_processor_pointer_chunk_failure_is_non_fatal(tmp_path, caplog):
    """
    Verify a pointer-chunk write failure never breaks Parquet ingestion — the
    processor's primary contract (RAG-DATASET-DISCOVERY-RFC.md §2.1: best-effort).
    """
    csv_path = tmp_path / "sales.csv"
    csv_path.write_text("city,amount\nParis,10\nLyon,20\n", encoding="utf-8")

    processor = TabularProcessor()
    processor.tabular_config.pointer_chunks_enabled = True
    processor.vector_store = _FakeVectorStore(raise_on_add=True)

    metadata = _metadata(document_uid="doc-pointer-fail", file_name="sales.csv")
    with caplog.at_level("WARNING"):
        processed_metadata = processor.process(str(csv_path), metadata)

    artifact = read_tabular_artifact(processed_metadata)
    assert artifact is not None
    assert processed_metadata.processing.stages[ProcessingStage.SQL_INDEXED] == ProcessingStatus.DONE
    assert any("failed to write dataset pointer chunk" in record.message for record in caplog.records)


def test_tabular_store_config_pointer_chunks_disabled_by_default():
    """Guard the measured-activation default (RAG-DATASET-DISCOVERY-RFC.md §8)."""
    from knowledge_flow_backend.common.structures import TabularStoreConfig

    assert TabularStoreConfig().pointer_chunks_enabled is False


def test_allowed_chunk_keys_includes_chunk_kind():
    """chunk_kind must survive `sanitize_chunk_metadata`'s whitelist or pointer chunks silently lose it."""
    from knowledge_flow_backend.core.processors.output.vectorization_processor.vectorization_utils import sanitize_chunk_metadata

    clean, dropped = sanitize_chunk_metadata({"chunk_uid": "x::pointer", "chunk_kind": "dataset_pointer"})
    assert clean["chunk_kind"] == "dataset_pointer"
    assert "chunk_kind" not in dropped


@pytest.mark.asyncio
async def test_query_mounts_only_the_datasets_the_sql_references(tmp_path):
    """
    Verify an unscoped query pays only for the datasets it actually reads.

    Why this exists:
    - Leaving `dataset_uids` empty selects every readable dataset, and every
      selected dataset used to be mounted regardless of the SQL. On a remote
      content store that is one Parquet metadata fetch per dataset before any
      query runs, so an unscoped query on a large tenant was the cheapest way to
      overload the pod (issue #2182 finding D).
    """
    app_context = ApplicationContext.get_instance()
    content_store = app_context.get_content_store()
    metadata_store = app_context.get_metadata_store()
    content_store.clear()

    for index in range(4):
        await _ingest_csv(
            tmp_path=tmp_path,
            metadata_store=metadata_store,
            document_uid=f"doc-{index}",
            file_name=f"table-{index}.csv",
            content=f"city,amount\nParis,{index}\n",
        )

    service = TabularService()
    datasets = await service.list_datasets(_user())
    assert len(datasets) == 4
    target_alias = {dataset.document_uid: dataset.query_alias for dataset in datasets}["doc-2"]

    mounted: list[list[str]] = []
    original_mount = service._mount_datasets

    def _record(*, connection, datasets, handle):
        mounted.append([dataset.query_alias for dataset in datasets])
        return original_mount(connection=connection, datasets=datasets, handle=handle)

    service._mount_datasets = _record

    # No dataset_uids at all: every dataset is authorized and selected, but only
    # the one named in the SQL may be mounted.
    response = await service.query_read(_user(), request=TabularQueryRequest(sql=f"SELECT amount FROM {target_alias}"))

    assert response.rows == [{"amount": 2}]
    assert mounted == [[target_alias]]
    assert response.query_aliases == [target_alias]
    assert response.dataset_uids == ["doc-2"]


@pytest.mark.asyncio
async def test_query_referencing_no_dataset_is_rejected(tmp_path):
    """
    Verify a query that reads no dataset is refused rather than executed.

    Why this exists:
    - A relation-free query is pointless on a tabular API, and it is also the
      cheapest shape for a pure scalar-allocation attack, which DuckDB's
      `memory_limit` does not bound (issue #2182). Rejecting it closes that
      shape; it does not close the same expression with a FROM clause attached.
    """
    app_context = ApplicationContext.get_instance()
    app_context.get_content_store().clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=app_context.get_metadata_store(),
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\n",
    )

    service = TabularService()
    with pytest.raises(ValueError, match="references no authorized dataset"):
        await service.query_read(_user(), request=TabularQueryRequest(sql="SELECT 1"))


@pytest.mark.asyncio
async def test_query_referencing_more_datasets_than_the_cap_is_rejected(tmp_path):
    """
    Verify the dataset cap is a hard error, never a silent truncation.

    Why this exists:
    - Silently dropping an alias would resurface as a confusing "unauthorized
      dataset" error from `validate_read_query` instead of a clear message the
      caller can act on.
    """
    app_context = ApplicationContext.get_instance()
    content_store = app_context.get_content_store()
    metadata_store = app_context.get_metadata_store()
    content_store.clear()

    for index in range(3):
        await _ingest_csv(
            tmp_path=tmp_path,
            metadata_store=metadata_store,
            document_uid=f"doc-wide-{index}",
            file_name=f"wide-{index}.csv",
            content="city\nParis\n",
        )

    service = TabularService()
    service.tabular_config = service.tabular_config.model_copy(update={"query": service.tabular_config.query.model_copy(update={"max_selected_datasets": 2})})
    aliases = [dataset.query_alias for dataset in await service.list_datasets(_user())]
    union_sql = " UNION ALL ".join(f"SELECT city FROM {alias}" for alias in aliases)

    with pytest.raises(ValueError, match="above the limit of 2"):
        await service.query_read(_user(), request=TabularQueryRequest(sql=union_sql))


@pytest.mark.asyncio
async def test_duckdb_resource_limits_are_applied_on_the_query_path(tmp_path, monkeypatch):
    """Every online connection must carry explicit threads/memory/spill settings."""
    observed_settings: list[tuple[int, str]] = []

    def record_connection(handle, *, config):
        connection = open_duckdb_connection(handle, config=config)
        observed_settings.append(connection.execute("SELECT current_setting('threads'), current_setting('temp_directory')").fetchone())
        return connection

    monkeypatch.setattr("knowledge_flow_backend.features.tabular.service.open_duckdb_connection", record_connection)
    app_context = ApplicationContext.get_instance()
    app_context.get_content_store().clear()

    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=app_context.get_metadata_store(),
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\n",
    )

    service = TabularService()
    alias = (await service.list_datasets(_user()))[0].query_alias
    response = await service.query_read(
        _user(),
        request=TabularQueryRequest(sql=f"SELECT amount FROM {alias} LIMIT 1"),
    )

    assert response.rows == [{"amount": 10}]
    assert observed_settings == [(service.tabular_config.query.duckdb_threads, "")]


@pytest.mark.asyncio
async def test_query_cannot_read_outside_its_local_dataset(tmp_path, monkeypatch):
    app_context = ApplicationContext.get_instance()
    app_context.get_content_store().clear()
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=app_context.get_metadata_store(),
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\n",
    )

    service = TabularService()
    original_mount = service._mount_datasets

    def inspect_mount(*, connection, datasets, handle):
        original_mount(connection=connection, datasets=datasets, handle=handle)
        assert connection.execute("SELECT current_setting('enable_external_access')").fetchone() == (False,)
        with pytest.raises(duckdb.PermissionException):
            connection.execute("SELECT * FROM read_parquet('/etc/passwd')")

    monkeypatch.setattr(service, "_mount_datasets", inspect_mount)
    alias = (await service.list_datasets(_user()))[0].query_alias
    analytical_query = f"SELECT regexp_replace(lower(city), 'a', '_') AS city, quantile_cont(amount, 0.5) AS median_amount FROM {alias} GROUP BY city"
    response = await service.query_read(_user(), request=TabularQueryRequest(sql=analytical_query))
    assert response.rows == [{"city": "p_ris", "median_amount": 10.0}]

    with pytest.raises(ValueError, match="restricted SQL function"):
        await service.query_read(_user(), request=TabularQueryRequest(sql=f"SELECT current_setting('allowed_paths') FROM {alias}"))
    with pytest.raises(ValueError, match=r"unauthorized datasets: read_parquet\(\)"):
        await service.query_read(_user(), request=TabularQueryRequest(sql="SELECT * FROM read_parquet('/etc/passwd')"))
    with pytest.raises(ValueError, match=r"unauthorized datasets: duckdb_settings\(\)"):
        await service.query_read(_user(), request=TabularQueryRequest(sql=f"SELECT (SELECT value FROM duckdb_settings() LIMIT 1) FROM {alias}"))

    response = await service.query_read(_user(), request=TabularQueryRequest(sql=analytical_query))
    assert response.rows == [{"city": "p_ris", "median_amount": 10.0}]


@pytest.mark.asyncio
async def test_query_cleans_audit_text_in_a_large_restricted_dataset(tmp_path, monkeypatch):
    app_context = ApplicationContext.get_instance()
    app_context.get_content_store().clear()
    content = "id,Libelle Affaire,Numero Affaire\n" + "".join(f'{index}," {"à trouver" if index == 8073 else "Projet Alpha"} "," 40A123456 "\n' for index in range(1, 8074))
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=app_context.get_metadata_store(),
        document_uid="doc-audit",
        file_name="audit.csv",
        content=content,
    )
    service = TabularService()
    original_mount = service._mount_datasets

    def inspect_mount(*, connection, datasets, handle):
        original_mount(connection=connection, datasets=datasets, handle=handle)
        assert connection.execute("SELECT current_setting('enable_external_access')").fetchone() == (False,)
        with pytest.raises(duckdb.PermissionException):
            connection.execute("SELECT * FROM read_parquet('/etc/passwd')")

    monkeypatch.setattr(service, "_mount_datasets", inspect_mount)
    alias = (await service.list_datasets(_user()))[0].query_alias
    query = f'SELECT id, TRIM("Libelle Affaire") AS label, SUBSTRING(TRIM("Numero Affaire") FROM 4) AS suffix FROM {alias} WHERE LOWER(TRIM("Libelle Affaire")) LIKE \'%à trouver%\''
    response = await service.query_read(_user(), request=TabularQueryRequest(sql=query, dataset_uids=["doc-audit"]))
    assert response.rows == [{"id": 8073, "label": "à trouver", "suffix": "123456"}]

    bounded = await service.query_read(_user(), request=TabularQueryRequest(sql=f'SELECT id, main.trim("Libelle Affaire") AS label FROM {alias} ORDER BY id', dataset_uids=["doc-audit"], max_rows=2))
    assert bounded.rows == [{"id": 1, "label": "Projet Alpha"}, {"id": 2, "label": "Projet Alpha"}]

    for expression in ["main.current_setting('allowed_paths')", "pg_catalog.pg_get_viewdef(1)"]:
        with pytest.raises(ValueError, match="restricted SQL function"):
            await service.query_read(_user(), request=TabularQueryRequest(sql=f"SELECT {expression} FROM {alias}", dataset_uids=["doc-audit"]))


@pytest.mark.integration
@pytest.mark.asyncio
async def test_query_reads_only_its_signed_parquet_url(tmp_path, monkeypatch):
    app_context = ApplicationContext.get_instance()
    content_store = app_context.get_content_store()
    content_store.clear()
    metadata = await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=app_context.get_metadata_store(),
        document_uid="doc-sales",
        file_name="sales.csv",
        content="city,amount\nParis,10\n",
    )
    artifact = read_tabular_artifact(metadata)
    assert artifact is not None
    parquet_bytes = (content_store.object_root / artifact.object_key).read_bytes()

    class ParquetHandler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_HEAD(self):
            self._respond(include_body=False)

        def do_GET(self):
            self._respond(include_body=True)

        def _respond(self, *, include_body: bool):
            range_header = self.headers.get("Range")
            start, end = 0, len(parquet_bytes) - 1
            if range_header:
                first, last = range_header.removeprefix("bytes=").split("-")
                start = int(first) if first else 0
                end = min(int(last), end) if last else end
            self.send_response(206 if range_header else 200)
            self.send_header("Content-Length", str(end - start + 1))
            self.send_header("Accept-Ranges", "bytes")
            if range_header:
                self.send_header("Content-Range", f"bytes {start}-{end}/{len(parquet_bytes)}")
            self.end_headers()
            if include_body:
                self.wfile.write(parquet_bytes[start : end + 1])

    server = ThreadingHTTPServer(("127.0.0.1", 0), ParquetHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    signed_url = f"http://127.0.0.1:{server.server_port}/data.parquet?signature=test"
    try:
        service = TabularService()
        monkeypatch.setattr(service, "_resolve_dataset_location", lambda _key: signed_url)
        original_mount = service._mount_datasets

        def inspect_mount(*, connection, datasets, handle):
            original_mount(connection=connection, datasets=datasets, handle=handle)
            assert connection.execute("SELECT current_setting('allowed_paths')").fetchone()[0] == [signed_url]
            with pytest.raises(duckdb.PermissionException):
                connection.execute("SELECT * FROM read_parquet('/etc/passwd')")

        monkeypatch.setattr(service, "_mount_datasets", inspect_mount)
        alias = (await service.list_datasets(_user()))[0].query_alias
        response = await service.query_read(_user(), request=TabularQueryRequest(sql=f"SELECT amount FROM {alias}"))
        assert response.rows == [{"amount": 10}]
        for inspection_query in (
            f"SELECT current_setting('allowed_paths') FROM {alias}",
            f"SELECT pg_get_viewdef(1) FROM {alias}",
        ):
            with pytest.raises(ValueError, match="restricted SQL function") as error:
                await service.query_read(_user(), request=TabularQueryRequest(sql=inspection_query))
            assert signed_url not in str(error.value)
    finally:
        server.shutdown()
        server.server_close()


@pytest.mark.asyncio
@pytest.mark.parametrize("rebac_disabled", [False, True])
@pytest.mark.parametrize(("session", "corpus"), [(True, True), (True, False), (False, True), (False, False)])
async def test_document_discovery_unions_scoped_sources(tmp_path, metadata_store, monkeypatch, rebac_disabled, session, corpus):
    async def persist(_service, _user, metadata):
        await metadata_store.save_metadata(metadata)

    monkeypatch.setattr(MetadataService, "save_document_metadata", persist)
    await _ingest_csv(tmp_path=tmp_path, metadata_store=metadata_store, document_uid="corpus", file_name="sales.csv", content="city,amount\nParis,10\n", tag_ids=["finance"], tag_names=["Finance"])
    await _ingest_attachment_csv(tmp_path=tmp_path, document_uid="attached", file_name="sales.csv", content="city,amount\nLyon,20\n", uploaded_by="u-1")
    await _ingest_attachment_csv(tmp_path=tmp_path, document_uid="other-session", file_name="private.csv", content="city,amount\nRome,30\n", uploaded_by="u-1")
    await _ingest_attachment_csv(tmp_path=tmp_path, document_uid="other-user", file_name="foreign.csv", content="city,amount\nBerlin,40\n", uploaded_by="u-2")
    service = TabularService()
    service.rebac = _FakeRebacDisabled() if rebac_disabled else _FakeRebac({"corpus"}, readable_tag_ids={"finance"})
    scope = dict(attachment_uids=["attached", "attached", "other-user", "missing"], include_session_scope=session, include_corpus_scope=corpus)
    documents = await service.list_documents(_user(), **scope)
    expected = ({"attached"} if session else set()) | ({"corpus"} if corpus else set())
    assert {document.document_uid for document in documents} == expected
    assert len(documents) == len(expected)
    for document in documents:
        assert document.source_kind == ("conversation_attachment" if document.document_uid == "attached" else "corpus")
    if session:
        descriptions = await service.describe_documents(_user(), ["attached"], **scope)
        alias = descriptions[0].tables[0].query_alias
        result = await service.query_read(_user(), request=TabularQueryRequest(sql=f'SELECT SUM(amount) AS total FROM "{alias}"', dataset_uids=["attached"], **scope))
        assert result.rows == [{"total": 20}]
    with pytest.raises((PermissionError, FileNotFoundError)):
        await service.describe_documents(_user(), ["other-session"], **scope)
    with pytest.raises((PermissionError, FileNotFoundError)):
        await service.query_read(_user(), request=TabularQueryRequest(sql="SELECT 1", dataset_uids=["other-session"], **scope))
    with pytest.raises((PermissionError, FileNotFoundError)):
        await service.search_values(_user(), request=TabularSearchRequest(keyword="Rome", dataset_uids=["other-session"], **scope))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("libraries", "documents", "expected"),
    [
        (["lib-A"], ["doc-B"], {"doc-A", "doc-B"}),
        (["lib-A"], ["outside-owner"], {"doc-A"}),
        ([], ["doc-B"], {"doc-B"}),
        (["lib-A"], [], {"doc-A"}),
        (None, ["doc-B"], {"doc-B"}),
    ],
)
async def test_corpus_selection_union_remains_inside_owner_scope(monkeypatch, libraries, documents, expected):
    from unittest.mock import AsyncMock

    service = object.__new__(TabularService)
    service.rebac = _FakeRebac({"doc-A", "doc-B", "outside-owner"})
    rows = [_metadata(document_uid=uid, file_name=uid + ".csv", tag_ids=[tag]) for uid, tag in [("doc-A", "lib-A"), ("doc-B", "lib-B"), ("outside-owner", "lib-foreign")]]
    service.metadata_store = _rows_store(rows)
    service._resolve_scope_tag_ids = AsyncMock(return_value={"lib-A", "lib-B"})
    monkeypatch.setattr("knowledge_flow_backend.features.tabular.service.read_tabular_artifact", lambda metadata: object())
    datasets = await service._resolve_authorized_datasets(
        _user(), include_session_scope=False, owner_filter=OwnerFilter.TEAM, team_id="team-1", document_library_tags_ids=libraries, corpus_document_uids=documents
    )
    assert {dataset.metadata.document_uid for dataset in datasets} == expected


@pytest.mark.asyncio
async def test_scoped_inventory_excludes_unready_legacy_and_removed_attachments(monkeypatch):
    from unittest.mock import AsyncMock

    service = object.__new__(TabularService)
    rows = [_attachment_metadata(document_uid=uid, file_name=uid + ".csv", uploaded_by=owner) for uid, owner in [("ready", "u-1"), ("unready", "u-1"), ("legacy", "u-1"), ("foreign", "u-2")]]
    rows[0].mark_stage_done(ProcessingStage.SQL_INDEXED)
    rows[3].mark_stage_done(ProcessingStage.SQL_INDEXED)
    service.metadata_store = SimpleNamespace(get_metadata_by_uids=AsyncMock(return_value=rows))
    monkeypatch.setattr("knowledge_flow_backend.features.tabular.service.read_tabular_artifact", lambda metadata: None if metadata.document_uid == "legacy" else object())
    requested = [row.document_uid for row in rows]
    datasets = await service._resolve_authorized_datasets(_user(), include_corpus_scope=False, attachment_uids=requested)
    assert [dataset.metadata.document_uid for dataset in datasets] == ["ready"]
    assert service.metadata_store.get_metadata_by_uids.await_count == 1
    service.metadata_store.get_metadata_by_uids.return_value = []
    assert await service._resolve_authorized_datasets(_user(), include_corpus_scope=False, attachment_uids=requested) == []


@pytest.mark.asyncio
async def test_corpus_grant_does_not_replace_attachment_ownership(monkeypatch):
    from unittest.mock import AsyncMock

    service = object.__new__(TabularService)
    service.rebac = _FakeRebac({"foreign"})
    foreign = _attachment_metadata(document_uid="foreign", file_name="private.csv", uploaded_by="u-2")
    service.metadata_store = _rows_store([foreign])
    service._resolve_scope_tag_ids = AsyncMock(return_value=None)
    monkeypatch.setattr("knowledge_flow_backend.features.tabular.service.read_tabular_artifact", lambda metadata: object())
    assert await service._resolve_authorized_datasets(_user(), attachment_uids=["foreign"]) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("readable_documents", [1500, 3000])
async def test_workbook_past_the_first_thousand_readable_documents_stays_usable(tmp_path, metadata_store, readable_documents):
    """OpenFGA's plain document inventory stops at 1,000 objects; the target sorts
    after them and must stay listable, describable, queryable and searchable."""
    ApplicationContext.get_instance().get_content_store().clear()
    for index in range(readable_documents - 1):
        await metadata_store.save_metadata(_metadata(document_uid=f"doc-{index:05}", file_name=f"note-{index}.txt", tag_ids=["team-lib"]))
    await _ingest_csv(tmp_path=tmp_path, metadata_store=metadata_store, document_uid="zz-target", file_name="sales.csv", content="city,amount\nParis,10\n", tag_ids=["team-lib"])

    service = TabularService()
    service.rebac = _FakeRebac({"zz-target"}, readable_tag_ids={"team-lib"})
    service.tag_service = _FakeTagService(readable_tag_ids={"team-lib"}, team_scopes={"team-a": {"team-lib"}})

    for scope in ({"owner_filter": OwnerFilter.TEAM, "team_id": "team-a"}, {}):
        assert [document.document_uid for document in await service.list_documents(_user(), **scope)] == ["zz-target"]
        [description] = await service.describe_documents(_user(), ["zz-target"], **scope)
        alias = description.tables[0].query_alias
        result = await service.query_read(_user(), request=TabularQueryRequest(sql=f'SELECT SUM(amount) AS total FROM "{alias}"', dataset_uids=["zz-target"], **scope))
        assert result.rows == [{"total": 10}]
        search = await service.search_values(_user(), request=TabularSearchRequest(keyword="Paris", **scope))
        assert [match.document_uid for match in search.matches] == ["zz-target"]
    assert service.rebac.checked_document_uids == ["zz-target"] * 8


_CANDIDATE_SCOPES = [
    pytest.param({}, id="unscoped"),
    pytest.param({"owner_filter": OwnerFilter.TEAM, "team_id": "team-a"}, id="team"),
    pytest.param({"owner_filter": OwnerFilter.PERSONAL}, id="personal"),
    pytest.param({"document_library_tags_ids": ["shared-library"]}, id="library"),
    pytest.param({"corpus_document_uids": ["denied"]}, id="selected-document"),
    pytest.param({"corpus_document_uids": [], "document_library_tags_ids": ["shared-library"]}, id="selected-library-union"),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", _CANDIDATE_SCOPES)
async def test_tabular_stored_membership_does_not_override_document_denial(tmp_path, metadata_store, scope):
    """A failed parent write can leave readable-folder membership in SQL only."""
    ApplicationContext.get_instance().get_content_store().clear()
    await _ingest_csv(
        tmp_path=tmp_path,
        metadata_store=metadata_store,
        document_uid="denied",
        file_name="confidential.csv",
        content="secret,amount\nPRIVATE,10\n",
        tag_ids=["shared-library"],
    )
    service = TabularService()
    service.rebac = _FakeRebac(set(), readable_tag_ids={"shared-library"})
    service.tag_service = _FakeTagService(readable_tag_ids={"shared-library"}, team_scopes={"team-a": {"shared-library"}}, personal_scope={"shared-library"})

    assert await service.list_documents(_user(), **scope) == []
    with pytest.raises(PermissionError, match="denied"):
        await service.describe_documents(_user(), ["denied"], **scope)
    with pytest.raises(PermissionError, match="denied"):
        await service.query_read(_user(), request=TabularQueryRequest(sql="SELECT * FROM confidential", dataset_uids=["denied"], **scope))
    with pytest.raises(PermissionError, match="denied"):
        await service.search_values(_user(), request=TabularSearchRequest(keyword="PRIVATE", dataset_uids=["denied"], **scope))


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", _CANDIDATE_SCOPES)
async def test_tabular_candidate_authorization_failure_propagates(monkeypatch, scope):
    from unittest.mock import AsyncMock

    service = object.__new__(TabularService)
    service.metadata_store = _rows_store([_metadata(document_uid="denied", file_name="confidential.csv", tag_ids=["shared-library"])])
    service.rebac = _FakeRebac(set(), readable_tag_ids={"shared-library"})
    service.rebac.has_user_permission = AsyncMock(side_effect=RuntimeError("authorization unavailable"))
    service.tag_service = _FakeTagService(readable_tag_ids={"shared-library"}, team_scopes={"team-a": {"shared-library"}}, personal_scope={"shared-library"})
    monkeypatch.setattr("knowledge_flow_backend.features.tabular.service.read_tabular_artifact", lambda metadata: object())

    with pytest.raises(RuntimeError, match="authorization unavailable"):
        await service._resolve_authorized_datasets(_user(), include_session_scope=False, **scope)


@pytest.mark.asyncio
async def test_tabular_checks_each_workbook_once_with_bounded_concurrency(monkeypatch):
    rows = [_metadata(document_uid=f"workbook-{index}", file_name=f"workbook-{index}.xlsx", tag_ids=["shared-library"]) for index in range(23)]
    non_tabular = _metadata(document_uid="plain-document", file_name="note.txt", tag_ids=["shared-library"])
    service = object.__new__(TabularService)
    service.metadata_store = _rows_store([*rows, non_tabular])
    rebac = _FakeRebac({row.document_uid for row in rows}, readable_tag_ids={"shared-library"})
    service.rebac = rebac
    active = peak = 0
    check = rebac.has_user_permission

    async def slow_check(user, permission, resource_id):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        try:
            await asyncio.sleep(0)
            return await check(user, permission, resource_id)
        finally:
            active -= 1

    rebac.has_user_permission = slow_check
    monkeypatch.setattr("knowledge_flow_backend.features.tabular.service.read_tabular_artifact", lambda metadata: None)
    monkeypatch.setattr(
        "knowledge_flow_backend.features.tabular.service.read_tabular_multi_artifact",
        lambda metadata: None if metadata.document_uid == "plain-document" else SimpleNamespace(tables=[SimpleNamespace(query_alias=f"{metadata.document_uid}_{index}") for index in range(2)]),
    )

    datasets = await service._resolve_authorized_datasets(_user(), include_session_scope=False)

    assert len(datasets) == 46
    assert sorted(rebac.checked_document_uids) == sorted(row.document_uid for row in rows)
    assert 1 < peak <= 10


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("row_tags", "scope", "reason", "readable", "scoped"),
    [
        (None, None, "no_readable_documents", 0, 0),
        (["library"], set(), "empty_authorized_scope", 0, 0),
        (["outside"], {"library"}, "no_documents_in_scope", 0, 0),
        (["library"], None, "no_registered_tables", 1, 1),
    ],
)
async def test_discovery_empty_explains_observed_stages_without_extra_io(monkeypatch, caplog, row_tags, scope, reason, readable, scoped):
    import logging
    from unittest.mock import AsyncMock

    service = object.__new__(TabularService)
    rows = [] if row_tags is None else [_metadata(document_uid="UID-CANARY", file_name="CONTENT-CANARY.csv", tag_ids=row_tags)]
    service.metadata_store = _rows_store(rows)
    service.metadata_store.metadata_in_tags = AsyncMock(wraps=service.metadata_store.metadata_in_tags)
    service.metadata_store.get_all_metadata = AsyncMock(return_value=[])
    service.rebac = _FakeRebac({"UID-CANARY"}, readable_tag_ids={"library"})
    service.rebac.has_user_permission = AsyncMock(wraps=service.rebac.has_user_permission)
    service._resolve_scope_tag_ids = AsyncMock(return_value=scope)
    with caplog.at_level(logging.INFO):
        assert await service.list_documents(_user(), include_session_scope=False) == []
    [event] = [r for r in caplog.records if r.getMessage() == "tabular.discovery_empty"]
    assert event.reason == reason
    assert event.readable_metadata_count == readable and event.scoped_metadata_count == scoped and event.resolved_table_count == 0
    assert event.levelno == logging.INFO
    assert "CANARY" not in repr(event.__dict__)
    service.metadata_store.metadata_in_tags.assert_awaited_once()
    service.metadata_store.get_all_metadata.assert_not_awaited()
    service.rebac.has_user_permission.assert_not_awaited()
    service._resolve_scope_tag_ids.assert_awaited_once()


@pytest.mark.asyncio
async def test_nonempty_discovery_has_no_empty_diagnostic(tmp_path, metadata_store, caplog):
    import logging

    await _ingest_csv(tmp_path=tmp_path, metadata_store=metadata_store, document_uid="available", file_name="sales.csv", content="amount\n10\n")
    service = TabularService()
    service.rebac = _FakeRebac({"available"})
    with caplog.at_level(logging.INFO):
        assert len(await service.list_documents(_user())) == 1
    assert not [r for r in caplog.records if r.getMessage() == "tabular.discovery_empty"]


@pytest.mark.asyncio
async def test_description_unresolved_classification_preserves_permission_boundary(monkeypatch):
    from unittest.mock import AsyncMock

    from knowledge_flow_backend.features.tabular.diagnostics import TabularDescriptionNotFound

    service = object.__new__(TabularService)
    service.tabular_config = ApplicationContext.get_instance().get_config().storage.tabular_store
    service.metadata_store = _rows_store([])
    service.rebac = _FakeRebac({"missing"})
    service._resolve_scope_tag_ids = AsyncMock(return_value=None)
    with pytest.raises(TabularDescriptionNotFound) as error:
        await service.describe_documents(_user(), ["missing"], include_session_scope=False)
    assert error.value.reason == "datasets_not_resolved"
    assert str(error.value) == "Requested tabular datasets were not found: missing"
    assert service.rebac.checked_document_uids == ["missing"]
    service.rebac = _FakeRebac(set())
    with pytest.raises(PermissionError):
        await service.describe_documents(_user(), ["missing"], include_session_scope=False)
    assert service.rebac.checked_document_uids == ["missing"]


@pytest.mark.asyncio
async def test_description_selects_tables_before_scans_and_limits(tmp_path, metadata_store, monkeypatch):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    metadata, output_dir = await _ingest_excel_workbook(tmp_path=tmp_path, document_uid="doc-filtered")
    content_store.save_output(metadata.document_uid, output_dir)
    metadata.mark_stage_done(ProcessingStage.PREVIEW_READY)
    await MetadataService().save_document_metadata(_user(), metadata)
    service = TabularService()
    full = (await service.describe_documents(_user(), [metadata.document_uid]))[0]
    assert len((await service.describe_documents(_user(), [metadata.document_uid], table_names=[]))[0].tables) == 2
    service.tabular_config = service.tabular_config.model_copy(update={"query": service.tabular_config.query.model_copy(update={"max_selected_datasets": 1})})
    locations = []
    resolve = service._resolve_dataset_location

    def record_location(key):
        locations.append(key)
        return resolve(key)

    monkeypatch.setattr(service, "_resolve_dataset_location", record_location)
    selected = (await service.describe_documents(_user(), [metadata.document_uid], table_names=["Cibles", "Cibles"]))[0]
    assert [table.sheet for table in selected.tables] == ["Cibles"]
    assert selected.markdown == full.markdown
    assert len(locations) == 1
    assert selected.tables[0].columns[1].min_value == 15
    locations.clear()
    alias = selected.tables[0].query_alias
    assert (await service.describe_documents(_user(), [metadata.document_uid], table_names=[alias]))[0].tables[0].query_alias == alias
    assert len(locations) == 1
    locations.clear()
    with pytest.raises(ValueError, match="above the limit"):
        await service.describe_documents(_user(), [metadata.document_uid])
    assert not locations
    with pytest.raises(ValueError, match="Unknown table name"):
        await service.describe_documents(_user(), [metadata.document_uid], table_names=["cibles"])
    assert not locations


@pytest.mark.asyncio
async def test_description_rejects_ambiguous_labels_and_preserves_document_order(tmp_path, metadata_store, monkeypatch):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    uids = ["doc-filter-first", "doc-filter-second"]
    for uid in uids:
        metadata, output_dir = await _ingest_excel_workbook(tmp_path=tmp_path, document_uid=uid)
        content_store.save_output(uid, output_dir)
        metadata.mark_stage_done(ProcessingStage.PREVIEW_READY)
        await MetadataService().save_document_metadata(_user(), metadata)
    service = TabularService()
    full = await service.describe_documents(_user(), uids)
    alias = full[1].tables[0].query_alias
    selected = await service.describe_documents(_user(), uids, table_names=[alias])
    assert [doc.document_uid for doc in selected] == uids
    assert selected[0].tables == []
    assert [table.query_alias for table in selected[1].tables] == [alias]
    monkeypatch.setattr(service, "_resolve_dataset_location", lambda *_: pytest.fail("Invalid labels must not read table data"))
    with pytest.raises(ValueError, match="Ambiguous table name"):
        await service.describe_documents(_user(), uids, table_names=["Ventes"])


@pytest.mark.asyncio
@pytest.mark.parametrize("join_clients", [False, True])
async def test_query_column_diagnostic_uses_only_already_mounted_tables(tmp_path, metadata_store, monkeypatch, join_clients):
    """A binder failure cannot load another table just to suggest its columns."""
    from knowledge_flow_backend.features.tabular.service import TabularQueryError

    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    await _ingest_csv(tmp_path=tmp_path, metadata_store=metadata_store, document_uid="diag-orders", file_name="Commandes.csv", content="commande_id,client_id,devise\no1,c1,EUR\n")
    await _ingest_csv(tmp_path=tmp_path, metadata_store=metadata_store, document_uid="diag-clients", file_name="Clients.csv", content="client_id,region,secret_internal_label\nc1,France,private\n")
    service = TabularService()
    aliases = {dataset.document_uid: dataset.query_alias for dataset in await service.list_datasets(_user())}
    orders, clients = aliases["diag-orders"], aliases["diag-clients"]
    mounted = []
    locations = []
    mount, resolve_location = service._mount_datasets, service._resolve_dataset_location

    def record_mount(*, connection, datasets, handle):
        mounted.extend(dataset.query_alias for dataset in datasets)
        return mount(connection=connection, datasets=datasets, handle=handle)

    def record_location(key):
        locations.append(key)
        return resolve_location(key)

    monkeypatch.setattr(service, "_mount_datasets", record_mount)
    monkeypatch.setattr(service, "_resolve_dataset_location", record_location)
    sql = f"SELECT c.region FROM {orders} c"
    if join_clients:
        sql += f" JOIN {clients} cl ON c.client_id=cl.client_id"
    with pytest.raises(TabularQueryError) as failure:
        await service.query_read(_user(), request=TabularQueryRequest(sql=sql))

    message = str(failure.value)
    assert f'Column "region" does not exist in "{orders}"' in message
    assert len(locations) == (2 if join_clients else 1)
    assert set(mounted) == ({orders, clients} if join_clients else {orders})
    assert "secret_internal_label" not in message
    if join_clients:
        assert '"cl"."region"' in message
    else:
        assert clients not in message
        assert '"c"."commande_id"' in message
    assert failure.value.__cause__ is None
    assert failure.value.__suppress_context__ is True


@pytest.mark.asyncio
async def test_filtered_description_keeps_document_catalog_admission_bound(monkeypatch):
    service = TabularService()
    service.tabular_config = service.tabular_config.model_copy(update={"query": service.tabular_config.query.model_copy(update={"max_selected_datasets": 2})})
    monkeypatch.setattr(service, "_resolve_authorized_datasets", lambda *_args, **_kwargs: pytest.fail("Reject excess catalogs before resolving or reading them"))
    with pytest.raises(ValueError, match="3 documents, above the limit of 2"):
        await service.describe_documents(_user(), ["doc-a", "doc-b", "doc-c"], table_names=["selected-table"])


@pytest.mark.asyncio
async def test_compact_descriptions_and_queries_share_concurrent_execution_budget(tmp_path, metadata_store):
    content_store = ApplicationContext.get_instance().get_content_store()
    content_store.clear()
    await _ingest_csv(tmp_path=tmp_path, metadata_store=metadata_store, document_uid="doc-concurrent", file_name="concurrent.csv", content="city,amount\nParis,10\nLyon,20\n")
    service = TabularService()
    alias = (await service.list_datasets(_user()))[0].query_alias
    jobs = []
    for _ in range(3):
        jobs.append(service.describe_documents(_user(), ["doc-concurrent"], table_names=[alias]))
        jobs.append(service.query_read(_user(), request=TabularQueryRequest(sql=f"SELECT COUNT(*) AS n FROM {alias}", dataset_uids=["doc-concurrent"])))
    results = await asyncio.gather(*jobs)
    for index, result in enumerate(results):
        if index % 2:
            assert result.rows == [{"n": 2}]
        else:
            assert result[0].tables[0].columns[0].categorical_values == ["Lyon", "Paris"]
            assert result[0].tables[0].columns[1].max_value == 20
