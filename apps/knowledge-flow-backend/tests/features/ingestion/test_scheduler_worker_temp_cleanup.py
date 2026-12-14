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

import logging
import pathlib
import shutil
from types import SimpleNamespace

import pytest
from fred_core import KeycloakUser
from fred_core.documents.document_structures import ProcessingStage

from knowledge_flow_backend.common.structures import IngestionProcessingProfile
from knowledge_flow_backend.core.stores.content.filesystem_content_store import FileSystemContentStore
from knowledge_flow_backend.features.ingestion.ingestion_service import IngestionService
from knowledge_flow_backend.features.scheduler.activities import output_process
from knowledge_flow_backend.features.scheduler.push_files_activities import push_input_process
from knowledge_flow_backend.features.scheduler.scheduler_structures import FileToProcess


class _TrackedTemporaryDirectory:
    """
    Track that a worker tempdir is removed when the context manager exits.

    Why this exists:
    - Worker cleanup relies on `tempfile.TemporaryDirectory(...)`.
    - These tests need an observable directory under `tmp_path` so they can
      assert the workdir really disappears after the activity completes.

    How to use:
    - Instantiate with a target path.
    - Patch the module-local `tempfile.TemporaryDirectory` factory to return it.
    """

    def __init__(self, path: pathlib.Path) -> None:
        self.path = path
        self.exited = False

    def __enter__(self) -> str:
        self.path.mkdir(parents=True, exist_ok=True)
        return str(self.path)

    def __exit__(self, exc_type, exc, tb) -> None:
        self.exited = True
        shutil.rmtree(self.path, ignore_errors=True)


class _FakeMetadata:
    def __init__(self, *, document_uid: str, document_name: str) -> None:
        self.document_uid = document_uid
        self.document_name = document_name
        self.processing = SimpleNamespace(stages={})
        self.errors: list[tuple[object, str]] = []

    def set_stage_status(self, stage, status) -> None:
        self.processing.stages[stage] = status

    def mark_stage_done(self, stage) -> None:
        self.processing.stages[stage] = "DONE"

    def mark_stage_error(self, stage, error_message: str) -> None:
        self.errors.append((stage, error_message))


def _user() -> KeycloakUser:
    return KeycloakUser(
        uid="test-user",
        username="testuser",
        email="testuser@localhost",
        roles=["admin"],
    )


@pytest.mark.asyncio
async def test_push_input_process_cleans_worker_tempdir(tmp_path, monkeypatch):
    """
    Ensure push-input workers remove their temporary workdir after processing.

    Why this exists:
    - Push ingestion workers materialize input/output directories under a
      temporary worker folder.
    - Once output persistence completes, that folder should not remain on disk.

    How to use:
    - Patch the worker tempdir factory, run `push_input_process(...)`, then
      assert the tracked folder no longer exists.
    """
    tracked_dir = _TrackedTemporaryDirectory(tmp_path / "worker-push-temp")
    input_file = tmp_path / "sample.csv"
    input_file.write_text("city,amount\nParis,10\n", encoding="utf-8")
    metadata = _FakeMetadata(document_uid="doc-push", document_name="sample.csv")

    class _FakeService:
        def __init__(self) -> None:
            self.context = SimpleNamespace(is_tabular_file=lambda _: True, is_spreadsheet_file=lambda _: False)

        async def persist_progress(self, user, metadata) -> bool:
            return True

        def process_input(self, user, input_path, output_dir, metadata, profile) -> None:
            output_dir.mkdir(parents=True, exist_ok=True)

        def save_output(self, user, metadata, output_dir) -> None:
            return None

    async def _fake_to_thread_with_heartbeat(func, *args, **kwargs):
        return func(*args)

    monkeypatch.setattr(
        "knowledge_flow_backend.features.ingestion.ingestion_service.get_ingestion_service",
        lambda: _FakeService(),
    )
    monkeypatch.setattr(
        "knowledge_flow_backend.features.scheduler.push_files_activities.to_thread_with_heartbeat",
        _fake_to_thread_with_heartbeat,
    )
    monkeypatch.setattr(
        "knowledge_flow_backend.features.scheduler.push_files_activities.emit_temporal_activity_result_kpis",
        lambda **kwargs: None,
    )
    monkeypatch.setattr(
        "knowledge_flow_backend.features.scheduler.push_files_activities.activity.logger",
        logging.getLogger("test-push-input-process"),
    )
    monkeypatch.setattr(
        "knowledge_flow_backend.features.scheduler.push_files_activities.tempfile.TemporaryDirectory",
        lambda prefix="": tracked_dir,
    )
    # Extraction now runs in a child process. The contract under test is that the
    # worker's temporary directory is removed once the activity finishes, which
    # holds whatever extraction does — so it is intercepted rather than spawned.
    extracted: dict[str, object] = {}

    async def _fake_extract_document(*, input_path, output_dir, metadata, profile, stage, started_at, in_process_fallback) -> None:
        extracted.update({"input_path": input_path, "output_dir": output_dir, "stage": stage})

    monkeypatch.setattr(
        "knowledge_flow_backend.features.scheduler.push_files_activities.extract_document",
        _fake_extract_document,
    )

    result = await push_input_process(
        user=_user(),
        metadata=metadata,
        input_file=str(input_file),
        profile=IngestionProcessingProfile.medium,
    )

    assert result is metadata
    assert tracked_dir.exited is True
    # The directory is removed only after extraction returned — the ordering that
    # keeps a still-running extraction from writing into a deleted directory.
    assert extracted["stage"] == "push_input_process"
    assert not pathlib.Path(str(extracted["output_dir"])).exists()
    assert not tracked_dir.path.exists()


@pytest.mark.parametrize(
    ("document_name", "stored_files", "expected_files", "processing_name"),
    [
        ("report.pdf", {"input/report.pdf", "output/output.md"}, {"output/output.md"}, "output.md"),
        ("report.pdf", {"output/output.md"}, {"output/output.md"}, "output.md"),
        ("renamed.csv", {"input/sample.csv", "output/table.csv"}, {"input/sample.csv"}, "renamed.csv"),
        ("sample.csv", {"input/sample.csv", "input/older.csv"}, {"input/sample.csv"}, "sample.csv"),
        ("missing.csv", {"output/table.csv"}, None, "missing.csv"),
        (
            "workbook.xlsx",
            {"input/workbook.xlsx", "output/output.md", "output/tables.json"},
            {"output/output.md", "output/tables.json"},
            "workbook.xlsx",
        ),
        (
            "deck.pptx",
            {"input/deck.pptx", "output/output.md", "output/pptx_slide_assets.json"},
            {"output/output.md", "output/pptx_slide_assets.json"},
            "output.md",
        ),
    ],
)
@pytest.mark.asyncio
async def test_output_process_restores_only_indexing_files_and_cleans_worker_tempdir(tmp_path, monkeypatch, document_name, stored_files, expected_files, processing_name):
    """Run indexing with a fresh workdir against content written before the activity."""
    tracked_dir = _TrackedTemporaryDirectory(tmp_path / "worker-output-temp")
    metadata = _FakeMetadata(document_uid="doc-output", document_name=document_name)
    store = FileSystemContentStore(tmp_path / "documents", tmp_path / "objects")
    persisted_dir = store.document_root / metadata.document_uid
    for filename in stored_files | {"output/media/image.png", "output/preview.pdf"}:
        persisted_file = persisted_dir / filename
        persisted_file.parent.mkdir(parents=True, exist_ok=True)
        persisted_file.write_text(filename, encoding="utf-8")

    class _Service:
        content_store = store
        restore_indexing_files = IngestionService.restore_indexing_files
        get_preview_file = IngestionService.get_preview_file

        async def persist_progress(self, user, metadata) -> bool:
            return True

        def process_output(self, user, file_name_for_processing, output_dir, metadata, profile):
            assert file_name_for_processing == processing_name
            restored_dir = output_dir.parent
            restored_files = {file.relative_to(restored_dir).as_posix(): file.read_text(encoding="utf-8") for file in restored_dir.rglob("*") if file.is_file()}
            assert restored_files == {filename: filename for filename in expected_files}
            return metadata

    fake_app_context = SimpleNamespace(
        is_tabular_file=lambda name: name.endswith(".csv"),
        is_spreadsheet_file=lambda name: name.endswith(".xlsx"),
        get_config=lambda: SimpleNamespace(storage=SimpleNamespace(vector_store=None)),
    )
    monkeypatch.setattr("knowledge_flow_backend.features.ingestion.ingestion_service.get_ingestion_service", _Service)
    monkeypatch.setattr("knowledge_flow_backend.application_context.ApplicationContext.get_instance", lambda: fake_app_context)
    monkeypatch.setattr("knowledge_flow_backend.features.scheduler.activities.emit_temporal_activity_result_kpis", lambda **kwargs: None)
    monkeypatch.setattr("knowledge_flow_backend.features.scheduler.activities.activity.logger", logging.getLogger("test-output-process"))
    monkeypatch.setattr("knowledge_flow_backend.features.scheduler.activities.tempfile.TemporaryDirectory", lambda prefix="": tracked_dir)

    file = FileToProcess(
        source_tag="fred",
        tags=[],
        display_name=document_name,
        document_uid=metadata.document_uid,
        profile=IngestionProcessingProfile.medium,
        processed_by=_user(),
    )
    if expected_files is None:
        with pytest.raises(FileNotFoundError, match="Tabular output requires the original source file"):
            await output_process(file=file, metadata=metadata, accept_memory_storage=True)
        assert [stage for stage, _ in metadata.errors] == [ProcessingStage.SQL_INDEXED]
    else:
        result = await output_process(file=file, metadata=metadata, accept_memory_storage=True)
        assert result is metadata

    assert tracked_dir.exited
    assert not tracked_dir.path.exists()


@pytest.mark.asyncio
async def test_output_process_uses_permission_checked_metadata_writer(tmp_path, monkeypatch):
    """Normal ingestion persists through the permission-checked writer."""
    metadata = _FakeMetadata(document_uid="doc-output", document_name="sample.csv")
    user = _user()
    file = FileToProcess(
        source_tag="fred",
        tags=[],
        display_name="sample.csv",
        document_uid="doc-output",
        profile=IngestionProcessingProfile.medium,
        processed_by=user,
    )

    class _FakeService:
        def __init__(self) -> None:
            self.checked_calls = 0

        async def persist_progress(self, user, metadata) -> bool:
            self.checked_calls += 1
            return True

        def restore_indexing_files(self, metadata, working_dir, *, is_tabular, is_spreadsheet) -> None:
            input_dir = working_dir / "input"
            input_dir.mkdir(parents=True, exist_ok=True)
            (input_dir / metadata.document_name).write_text("city,amount\nParis,10\n", encoding="utf-8")

        def process_output(self, user, file_name_for_processing, output_dir, metadata, profile):
            return metadata

    fake_app_context = SimpleNamespace(is_tabular_file=lambda _: True, is_spreadsheet_file=lambda _: False)
    checked_service = _FakeService()

    monkeypatch.setattr(
        "knowledge_flow_backend.application_context.ApplicationContext.get_instance",
        lambda: fake_app_context,
    )
    monkeypatch.setattr(
        "knowledge_flow_backend.features.scheduler.activities.emit_temporal_activity_result_kpis",
        lambda **kwargs: None,
    )
    monkeypatch.setattr(
        "knowledge_flow_backend.features.scheduler.activities.activity.logger",
        logging.getLogger("test-output-process"),
    )
    monkeypatch.setattr(
        "knowledge_flow_backend.features.scheduler.activities.tempfile.TemporaryDirectory",
        lambda prefix="": _TrackedTemporaryDirectory(tmp_path / "worker-output-checked"),
    )

    monkeypatch.setattr(
        "knowledge_flow_backend.features.ingestion.ingestion_service.get_ingestion_service",
        lambda: checked_service,
    )
    await output_process(file=file, metadata=metadata, accept_memory_storage=True)
    assert checked_service.checked_calls > 0
