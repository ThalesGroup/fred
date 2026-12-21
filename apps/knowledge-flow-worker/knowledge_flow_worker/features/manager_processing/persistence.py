# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Child-process execution using the existing extractors, splitter and output processors."""

from contextlib import contextmanager
from itertools import batched
from pathlib import Path
from threading import Event, Thread
from uuid import uuid5

from langchain_core.documents import Document
from pydantic_core import to_json

from knowledge_flow_worker.features.manager_processing.artifacts import Artifacts, adopt_output
from knowledge_flow_worker.features.manager_processing.client import ManagerError
from knowledge_flow_worker.features.manager_processing.contracts import Descriptor


def _placement(descriptor: Descriptor) -> dict[str, str | int]:
    """Initialize manager-owned placement and revision; processing excludes concurrent moves."""
    placement: dict[str, str | int] = {
        "organization_id": str(descriptor.organization_id),
        "space_id": str(descriptor.space_id),
        "session_id": str(descriptor.session_id) if descriptor.session_id is not None else "",
        "retrieval_revision": 0,
    }
    if descriptor.folder_path is not None:
        placement["folder_path"] = descriptor.folder_path
    return placement


class ScopedVectors:
    """Journal bounded deterministic IDs before writes, including adaptive retry splits."""

    def __init__(self, underlying, descriptor: Descriptor, artifacts: Artifacts, directory: Path, splitter):
        self.underlying = underlying
        self.descriptor = descriptor
        self.artifacts = artifacts
        self.directory = directory
        self.splitter = splitter
        self.count = 0
        self.ordinals = []
        self.aliases = {}
        self.documents = {}
        self.bytes = 0
        self.started = False

    def writing(self):
        return self.artifacts.writing(self.descriptor)

    def before_write(self, documents, ids):
        from knowledge_flow_worker.application_context import ApplicationContext
        from knowledge_flow_worker.features.manager_processing.client import ManagerClient
        from knowledge_flow_worker.features.manager_processing.contracts import VectorPlan

        d = self.descriptor
        placement = _placement(d)
        previous = len(self.documents)
        identifiers = []
        for document, logical_id in zip(documents, ids, strict=True):
            # Descriptor placement wins over extractor metadata of the same name.
            if d.session_id is not None:
                document.metadata.pop("folder_path", None)
            document.metadata.update(placement)
            if logical_id not in self.aliases:
                ordinal = len(self.documents)
                if ordinal >= d.max_chunks:
                    raise ManagerError("capacity_exceeded", permanent=True)
                identifier = str(uuid5(d.generation, str(ordinal)))
                self.aliases[logical_id] = ordinal
                self.aliases[identifier] = ordinal
                document.metadata.update(
                    document_uid=str(d.work.document_id),
                    chunk_uid=identifier,
                )
                self.bytes += len(to_json({"text": document.page_content, "metadata": document.metadata}))
                if self.bytes > d.max_output_bytes:
                    raise ManagerError("capacity_exceeded", permanent=True)
                self.documents[ordinal] = document
            ordinal = self.aliases[logical_id]
            identifier = str(uuid5(d.generation, str(ordinal)))
            document.metadata["chunk_uid"] = identifier
            identifiers.append(identifier)
        if len(self.documents) != previous:
            settings = ApplicationContext.get_instance().configuration.manager_processing
            if settings is None:
                raise ManagerError("worker_failed", permanent=True)
            with ManagerClient(settings) as client:
                client.post(f"/document-processing/{d.work.processing_id}/vectors", VectorPlan(work=d.work, generation=d.generation, count=len(self.documents)))
        return identifiers

    def add_documents(self, documents: list[Document], ids=None):
        from fred_knowledge.vector.base_vector_store import vector_write_observer

        if self.started or not documents:
            raise ManagerError("capacity_exceeded", permanent=True)
        self.started = True
        identifiers = self.before_write(documents, [str(i) for i in range(len(documents))])
        token = vector_write_observer.set(self)
        try:
            written = self.underlying.add_documents(documents, ids=identifiers)
        finally:
            vector_write_observer.reset(token)
        d = self.descriptor
        placement = _placement(d)
        records = []
        ordinals = []
        for batch in batched(written, 500):
            stored_chunks = self.underlying.get_chunks_for_document(str(d.work.document_id), chunk_ids=batch)
            stored_by_id = {chunk.get("chunk_uid"): chunk for chunk in stored_chunks}
            if len(stored_chunks) != len(batch) or set(stored_by_id) != set(batch):
                raise ManagerError("indexing_failed")
            for identifier in batch:
                ordinal = self.aliases[identifier]
                document = self.documents[ordinal]
                stored = stored_by_id[identifier]
                metadata = stored.get("metadata", {})
                if (
                    metadata.get("retrievable") is not True
                    or stored.get("text") != document.page_content
                    or metadata.get("document_uid") != str(d.work.document_id)
                    or metadata.get("chunk_uid") != identifier
                    or any(metadata.get(key) != value for key, value in placement.items())
                    or (d.session_id is not None and "folder_path" in metadata)
                ):
                    raise ManagerError("indexing_failed")
                records.append(to_json({"id": identifier, "text": document.page_content, "metadata": document.metadata}).decode("utf-8"))
                ordinals.append(ordinal)
        (self.directory / "chunks.jsonl").write_text("\n".join(records) + "\n")
        self.ordinals = sorted(set(ordinals))
        self.count = len(self.ordinals)
        return written

    def delete_vectors_for_document(self, *, document_uid: str):
        for ordinal in self.documents:
            self.underlying.delete_chunk(document_uid, str(uuid5(self.descriptor.generation, str(ordinal))))


class LocalTabularArtifacts:
    """TabularProcessor writes only inside this attempt; publication owns remote persistence."""

    def __init__(self, directory: Path, descriptor: Descriptor, temporary_bytes: int):
        self.temporary_bytes = temporary_bytes
        self.directory = directory
        self.descriptor = descriptor
        self.temporary_directory = directory.parent / "scratch"
        self.temporary_directory.mkdir(exist_ok=True)

    def check_workspace(self):
        total = count = 0
        for path in self.directory.parent.rglob("*"):
            count += 1
            try:
                total += path.stat().st_size if path.is_file() else 0
            except FileNotFoundError:
                continue
            if total > self.temporary_bytes or count > self.descriptor.max_artifacts * 2:
                raise ManagerError("capacity_exceeded", permanent=True)

    @contextmanager
    def watch_conversion(self, connection):
        # DuckDB owns this connection; interrupt its COPY before runaway scratch exhausts the pod.
        self.check_workspace()
        stopped = Event()
        errors = []

        def watch():
            while not stopped.wait(0.05):
                try:
                    self.check_workspace()
                except Exception as error:
                    errors.append(error)
                    connection.interrupt()
                    return

        monitor = Thread(target=watch, name="manager-parquet-capacity", daemon=True)
        monitor.start()
        try:
            yield
        finally:
            stopped.set()
            monitor.join()
            if errors:
                raise errors[0]
            self.check_workspace()

    def put_file(self, key: str, file_path: Path, *, content_type: str):
        import hashlib

        from knowledge_flow_worker.core.processors.input.common.base_input_processor import StoredObjectInfo

        name = "datasets/" + hashlib.sha256(key.encode()).hexdigest() + ".parquet"
        target = adopt_output(self.descriptor, self.directory, file_path, name)
        return StoredObjectInfo(key=name, size=target.stat().st_size, file_name=target.name, content_type=content_type)


def scoped_pipeline(context, descriptor: Descriptor, output: Path, artifacts: Artifacts, *, include_output: bool):
    """Instance-local dependencies; configured processor selection remains in the shared pipeline."""
    import copy

    from knowledge_flow_worker.application_context import EXTENSION_CATEGORY
    from knowledge_flow_worker.common.structures import IngestionProcessingProfile, ProcessingConfig
    from knowledge_flow_worker.core.processing_pipeline_manager import ProcessingPipelineManager
    from knowledge_flow_worker.core.processors.input.excel_processor.excel_processor import ExcelProcessor

    scoped = copy.copy(context)
    scoped.configuration = context.configuration.model_copy(deep=True)
    profile = ProcessingConfig.ProfileConfig.model_validate_json((output / "policy.json").read_text())
    setattr(scoped.configuration.processing.profiles, descriptor.work.profile, profile)
    scoped.configuration.processing.default_profile = IngestionProcessingProfile(descriptor.work.profile)
    scoped.input_processor_registry = scoped._load_input_processor_registry()
    scoped._input_processor_instances = {}
    scoped._output_processor_instances = {}
    scoped._inject_processor_context = True
    # Only the Control Plane's admission for this stage decides its models.
    scoped.admit_models(descriptor.models)
    if descriptor.session_id is not None:
        scoped.configuration.storage.tabular_store.pointer_chunks_enabled = False
    settings = scoped.configuration.manager_processing
    if settings is None:
        raise ManagerError("worker_failed", permanent=True)
    scoped._content_store_instance = LocalTabularArtifacts(output, descriptor, settings.temporary_bytes)
    vectors = None
    suffix = Path(descriptor.name).suffix.lower()
    category = EXTENSION_CATEGORY.get(suffix)
    if include_output and category != "spreadsheet" and (category != "tabular" or scoped.configuration.storage.tabular_store.pointer_chunks_enabled):
        underlying = scoped.get_corpus_store(descriptor.organization_id)
        vectors = ScopedVectors(underlying, descriptor, artifacts, output, scoped.get_text_splitter())
        scoped._vector_store_instance = vectors
    # Construct only this document's output processor; tabular work needs no embedder.
    pipeline = ProcessingPipelineManager.create_with_default(scoped, include_output=False)
    if include_output:
        selected = pipeline.get_pipeline_for_profile(descriptor.work.profile)
        output_suffix = suffix if category in {"tabular", "spreadsheet"} else ".md"
        selected.output_processors[output_suffix] = [scoped.get_output_processor_instance(output_suffix)]
    for item in pipeline.pipelines.values():
        for processor in item.input_processors.values():
            if isinstance(processor, ExcelProcessor):
                processor.put_file_override = scoped._content_store_instance.put_file
    return pipeline, vectors
