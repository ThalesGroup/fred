# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Selective staging retains complete, independent generation publications."""

import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fred_core.documents.document_structures import DocumentMetadata, FileInfo, Identity, SourceInfo, SourceType
from minio import Minio
from minio.error import S3Error
from minio.helpers import ObjectWriteResult
from urllib3 import HTTPResponse
from urllib3._collections import HTTPHeaderDict

from knowledge_flow_worker.core.processing_pipeline import ProcessingPipeline
from knowledge_flow_worker.features.manager_processing import artifacts, service
from knowledge_flow_worker.features.manager_processing.client import ManagerError
from knowledge_flow_worker.features.manager_processing.contracts import Artifact, Manifest, Predecessor


@pytest.fixture
def storage(monkeypatch, descriptor):
    objects, reads, copies, receipts, commits, originals = {}, [], [], [], [], []

    class Client:
        def __init__(self, *_):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def original(self, d, destination):
            originals.append(d.name)
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(b"city,amount\nParis,10\nLyon,20\n")

        def post(self, path, body):
            if path.endswith("/writes"):
                receipts.append(body)
            elif path.endswith("/commit"):
                # Mirror the existing CP boundary: all sizes and hashes must
                # match before a manifest is visible, including copied objects.
                for item in body.manifest.artifacts:
                    payload = objects[descriptor.output_prefix + item.path]
                    if len(payload) != item.size or hashlib.sha256(payload).hexdigest() != item.sha256:
                        raise ManagerError("integrity_failure")
                commits.append(body.manifest)

    monkeypatch.setattr(artifacts, "ManagerClient", Client)
    monkeypatch.setattr(service, "ManagerClient", Client)

    def get(bucket, key):
        reads.append(key)
        payload = objects[key]
        return SimpleNamespace(stream=lambda _: [payload], close=lambda: None, release_conn=lambda: None)

    def copy(bucket, key, source):
        copies.append((source.object_name, key))
        objects[key] = objects[source.object_name]
        return ObjectWriteResult(bucket, key, None, "copied-etag", HTTPHeaderDict())

    def new_worker():
        writer = artifacts.Artifacts.__new__(artifacts.Artifacts)
        writer.settings = object()
        writer.bucket = "derived"
        writer._access_key_setting = "TEST_ACCESS"
        writer._secret_key_setting = "TEST_SECRET"  # pragma: allowlist secret
        writer.client = SimpleNamespace(get_object=get, copy_object=copy)

        def put(d, path, item):
            key = d.output_prefix + item.path
            # Existing conditional PUT semantics: a retry cannot overwrite.
            objects.setdefault(key, path.read_bytes())
            writer.read(d.output_prefix, item)

        writer.put = put
        worker = service.ManagedIngestionService.__new__(service.ManagedIngestionService)
        worker.descriptor = descriptor
        worker.settings = SimpleNamespace(temporary_bytes=descriptor.size + descriptor.max_output_bytes)
        worker.artifacts, worker.vectors, worker.context = writer, None, None
        return worker

    def seed(payloads):
        manifest = []
        for path, body in payloads.items():
            objects["predecessor/" + path] = body
            manifest.append(Artifact(path=path, size=len(body), sha256=hashlib.sha256(body).hexdigest()))
        descriptor.predecessor = Predecessor(prefix="predecessor/", manifest=Manifest(generation=uuid4(), artifacts=manifest, chunks=0, vectors=0))

    return SimpleNamespace(objects=objects, reads=reads, copies=copies, receipts=receipts, commits=commits, originals=originals, seed=seed, worker=new_worker)


def metadata(d):
    return DocumentMetadata(identity=Identity(document_uid=str(d.work.document_id), document_name=d.name), source=SourceInfo(source_type=SourceType.PUSH, source_tag="manager"), file=FileInfo())


@pytest.mark.parametrize("suffix", [".pdf", ".docx", ".pptx", ".eml", ".msg"])
def test_only_consumed_files_are_local_and_retry_keeps_every_published_byte(storage, descriptor, tmp_path, suffix):
    descriptor.name = "original" + suffix
    payloads = {
        "policy.json": b"{}",
        "output.md": b"# Preview",
        "a.csv": b"actual,index,input\n1,2,3\n",
        "media/image.png": b"image",
        "native.pdf": b"pdf",
        "nested/earlier.md": b"nested",
        "chunks.jsonl": b"obsolete chunks",
        "pptx_slide_assets.json": b'{"slides": []}',
        "metadata.json": json.dumps({"identity": {"title": "Subject", "author": "Sender"}, "extensions": {"email": {"to": ["recipient"]}}}).encode(),
    }
    storage.seed(payloads)
    initial = metadata(descriptor)
    for attempt in range(2):
        worker = storage.worker()  # another worker has no process-local state
        md = initial.model_copy(deep=True)
        directory = tmp_path / str(attempt)
        worker.get_local_copy(SimpleNamespace(uid="writer"), md, directory)
        output = directory / "output"
        expected = {"policy.json", "output.md", "a.csv", "pptx_slide_assets.json"}
        if suffix in {".eml", ".msg"}:
            expected.add("metadata.json")
            assert md.title == "Subject" and md.extensions["email"]["to"] == ["recipient"]
        assert {p.relative_to(output).as_posix() for p in output.rglob("*") if p.is_file()} == expected
        assert not (directory / "input").exists()
        # Preview priority differs from actual lexicographic pipeline input.
        assert worker.get_preview_file(None, md, output).name == "output.md"
        consumed = []
        pipeline = ProcessingPipeline(name="test", output_processors={".md": [SimpleNamespace(process=lambda file_path, metadata: consumed.append(Path(file_path).read_bytes()) or metadata)]})
        pipeline.process_output("output.md", output, md)
        assert consumed == [payloads["a.csv"]]
        worker._commit(output, md)
    assert not storage.originals
    assert len(storage.commits) == 2
    retained = {"media/image.png", "native.pdf", "nested/earlier.md"}
    assert {source.removeprefix("predecessor/") for source, _ in storage.copies} == retained
    assert all("predecessor/" + name not in storage.reads for name in retained)
    for key in list(storage.objects):
        if key.startswith("predecessor/"):
            del storage.objects[key]  # predecessor purge cannot break this publication
    for item in storage.commits[-1].artifacts:
        storage.worker().artifacts.read(descriptor.output_prefix, item)


def test_workbook_registers_sidecar_without_original_or_parquet_download(storage, descriptor, tmp_path):
    from knowledge_flow_worker.core.processors.output.excel_processor.excel_table_registration_processor import ExcelTableRegistrationProcessor
    from tests.processors.output.excel_processor.test_excel_table_registration_processor import _registered_entry

    descriptor.name = "book.xlsx"
    entry = _registered_entry()
    entry["object_key"] = "datasets/table.parquet"
    storage.seed({"policy.json": b"{}", "output.md": b"summary", "tables.json": json.dumps([entry]).encode(), "datasets/table.parquet": b"parquet"})
    worker, md = storage.worker(), metadata(descriptor)
    worker.get_local_copy(SimpleNamespace(uid="writer"), md, tmp_path)
    output = tmp_path / "output"
    pipeline = ProcessingPipeline(name="test", output_processors={".xlsx": [ExcelTableRegistrationProcessor()]})
    pipeline.process_output(descriptor.name, output, md)
    worker._commit(output, md)
    assert md.extensions["tabular_multi_v1"]["tables"][0]["object_key"] == "datasets/table.parquet"
    assert not storage.originals and "predecessor/datasets/table.parquet" not in storage.reads
    assert storage.objects[descriptor.output_prefix + "datasets/table.parquet"] == b"parquet"


def test_csv_reads_original_and_replaces_the_preview(storage, descriptor, tmp_path, monkeypatch):
    import duckdb

    from knowledge_flow_worker.common.structures import TabularStoreConfig
    from knowledge_flow_worker.core.processors.output.tabular_processor.tabular_processor import TabularProcessor
    from knowledge_flow_worker.features.manager_processing.persistence import LocalTabularArtifacts

    descriptor.name = "sales.csv"
    storage.seed({"policy.json": b"{}", "output.md": b"obsolete preview"})
    worker, md = storage.worker(), metadata(descriptor)
    worker.get_local_copy(SimpleNamespace(uid="writer"), md, tmp_path)
    output = tmp_path / "output"
    config = TabularStoreConfig(pointer_chunks_enabled=False)
    context = SimpleNamespace(get_config=lambda: SimpleNamespace(storage=SimpleNamespace(tabular_store=config)))
    processor = TabularProcessor(context=context, content_store=LocalTabularArtifacts(output, descriptor, worker.settings.temporary_bytes))
    pipeline = ProcessingPipeline(name="test", output_processors={".csv": [processor]})
    monkeypatch.setattr(service, "scoped_pipeline", lambda *a, **k: (SimpleNamespace(get_pipeline_for_profile=lambda _: pipeline), None))
    worker.process_output(None, descriptor.name, output, md, "fast")
    worker._commit(output, md)
    assert storage.originals == ["sales.csv"]
    assert "predecessor/output.md" not in storage.reads
    assert "Paris" in (output / "output.md").read_text()
    with duckdb.connect() as conn:
        assert conn.read_parquet(str(output / md.extensions["tabular_v1"]["object_key"])).fetchall() == [("Paris", 10), ("Lyon", 20)]
    assert not storage.copies


@pytest.mark.parametrize("fault", ["collision", "count", "bytes", "unknown"])
def test_union_is_validated_before_any_remote_write(storage, descriptor, tmp_path, fault):
    storage.seed({"native.pdf": b"preserved"})
    (tmp_path / "metadata.json").write_bytes(b"{}")
    retained = {"native.pdf"}
    if fault == "collision":
        (tmp_path / "native.pdf").write_bytes(b"changed")
    elif fault == "count":
        descriptor.max_artifacts = 1
    elif fault == "bytes":
        descriptor.max_output_bytes = 9
    else:
        retained.add("missing")
    with pytest.raises(ManagerError):
        storage.worker().artifacts.publish(descriptor, tmp_path, retained=retained)
    assert not storage.copies and not storage.receipts and not storage.commits
    assert not any(key.startswith(descriptor.output_prefix) for key in storage.objects)


@pytest.mark.parametrize("fault", ["missing", "corrupt", "timeout", "abort-denied"])
def test_copy_failure_never_commits_or_acknowledges_uncertainty(storage, descriptor, tmp_path, fault):
    descriptor.name = "test.pdf"
    storage.seed({"policy.json": b"{}", "output.md": b"preview", "native.pdf": b"pdf"})
    worker, md = storage.worker(), metadata(descriptor)
    worker.get_local_copy(SimpleNamespace(uid="writer"), md, tmp_path)
    if fault == "missing":
        del storage.objects["predecessor/native.pdf"]
    elif fault == "corrupt":
        storage.objects["predecessor/native.pdf"] = b"bad"
    else:

        def fail(*args):
            if fault == "abort-denied":
                raise S3Error("AccessDenied", "multipart abort failed", "resource", "request", "host", None)
            raise TimeoutError("copy outcome unknown")

        worker.artifacts.client.copy_object = fail
    with pytest.raises((KeyError, ManagerError, TimeoutError, S3Error)):
        worker._commit(tmp_path / "output", md)
    assert not storage.commits
    assert [r.completed for r in storage.receipts] == ([False, True] if fault == "corrupt" else [False])


@pytest.mark.parametrize("outcome", ["complete", "embedded-error", "empty-etag"])
def test_minio_multipart_parser_requires_positive_completion_before_ack(storage, descriptor, tmp_path, monkeypatch, outcome):
    size = 6 * 1024**3
    descriptor.max_output_bytes = 10 * 1024**3
    item = Artifact(path="native.pdf", size=size, sha256="a" * 64)
    descriptor.predecessor = Predecessor(prefix="predecessor/", manifest=Manifest(generation=uuid4(), artifacts=[item], chunks=0, vectors=0))
    writer = storage.worker().artifacts
    client = Minio("localhost:9000", access_key="fixture", secret_key="fixture", secure=False)
    monkeypatch.setattr(client, "stat_object", lambda *a, **k: SimpleNamespace(size=size, etag="source-etag"))
    requests = []

    def execute(method, bucket, object_name=None, **kwargs):
        query = kwargs["query_params"]
        requests.append((method, query))
        if query == {"uploads": ""}:
            body = b"<InitiateMultipartUploadResult><UploadId>upload</UploadId></InitiateMultipartUploadResult>"
        elif method == "PUT":
            body = b'<CopyPartResult><ETag>"part-etag"</ETag></CopyPartResult>'
        elif outcome == "embedded-error":
            body = b"<Error><Code>InternalError</Code><Message>Completion failed</Message></Error>"
        else:
            etag = '"copied-etag-2"' if outcome == "complete" else ""
            body = f"<CompleteMultipartUploadResult><Bucket>{bucket}</Bucket><Key>{object_name}</Key><ETag>{etag}</ETag></CompleteMultipartUploadResult>".encode()
        return HTTPResponse(body=body, status=200)

    # Keep copy/compose and their XML parsers real; replace only remote IO.
    monkeypatch.setattr(client, "_execute", execute)
    writer.client = client
    if outcome == "complete":
        assert writer.publish(descriptor, tmp_path, retained={"native.pdf"}).artifacts == [item]
    else:
        with pytest.raises(ManagerError, match="write_outcome_unknown"):
            writer.publish(descriptor, tmp_path, retained={"native.pdf"})
    assert [method for method, _ in requests] == ["POST", "PUT", "PUT", "POST"]
    assert requests[-1][1] == {"uploadId": "upload"}
    assert [r.completed for r in storage.receipts] == ([False, True] if outcome == "complete" else [False])
    assert not storage.commits


def test_concurrent_duplicate_copies_only_write_the_same_immutable_bytes(storage, descriptor, tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    storage.seed({"native.pdf": b"immutable preview"})
    barrier = Barrier(2)

    def publish(attempt):
        writer = storage.worker().artifacts
        copy = writer.client.copy_object

        def overlap(*args):
            barrier.wait(timeout=5)
            return copy(*args)

        writer.client.copy_object = overlap
        directory = tmp_path / str(attempt)
        directory.mkdir()
        return writer.publish(descriptor, directory, retained={"native.pdf"})

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(publish, (1, 2))
    assert first == second
    assert storage.objects[descriptor.output_prefix + "native.pdf"] == b"immutable preview"
    assert len({receipt.write_id for receipt in storage.receipts}) == 2
    assert sum(receipt.completed for receipt in storage.receipts) == 2


def test_partial_copy_keeps_its_pending_receipt_and_never_submits_a_manifest(storage, descriptor, tmp_path):
    descriptor.name = "original.pdf"
    storage.seed({"policy.json": b"{}", "output.md": b"preview", "media/first.png": b"first", "native.pdf": b"pdf"})
    worker, md = storage.worker(), metadata(descriptor)
    worker.get_local_copy(SimpleNamespace(uid="writer"), md, tmp_path)
    copy = worker.artifacts.client.copy_object

    def partial(bucket, key, source):
        result = copy(bucket, key, source)
        if key.endswith("native.pdf"):
            raise TimeoutError("response lost after server copied bytes")
        return result

    worker.artifacts.client.copy_object = partial
    with pytest.raises(TimeoutError):
        worker._commit(tmp_path / "output", md)
    assert [r.completed for r in storage.receipts] == [False, True, False]
    assert not storage.commits
    assert storage.objects[descriptor.output_prefix + "native.pdf"] == b"pdf"
    # Seeing the requested bytes cannot acknowledge the uncertain remote writer.
    worker.artifacts.read(descriptor.output_prefix, descriptor.predecessor.manifest.artifacts[-1])
    assert [r.completed for r in storage.receipts] == [False, True, False]


@pytest.mark.parametrize("fault", ["missing-policy", "corrupt-input"])
def test_required_inputs_fail_before_publication(storage, descriptor, tmp_path, fault):
    descriptor.name = "original.pdf"
    storage.seed({"policy.json": b"{}", "output.md": b"preview"})
    if fault == "missing-policy":
        descriptor.predecessor.manifest.artifacts = [a for a in descriptor.predecessor.manifest.artifacts if a.path != "policy.json"]
    else:
        storage.objects["predecessor/output.md"] = b"damaged"
    with pytest.raises(ManagerError, match="integrity_failure"):
        storage.worker().get_local_copy(SimpleNamespace(uid="writer"), metadata(descriptor), tmp_path)
    assert not storage.copies and not storage.commits and not storage.originals


def test_extraction_still_restores_original_and_every_predecessor_file(storage, descriptor, tmp_path):
    descriptor.stage = "extraction"
    storage.seed({"policy.json": b"{}", "media/image.png": b"image"})
    storage.worker().get_local_copy(SimpleNamespace(uid="writer"), metadata(descriptor), tmp_path)
    assert storage.originals == [descriptor.name]
    assert (tmp_path / "output/media/image.png").read_bytes() == b"image"


@pytest.mark.parametrize("suffix", [".pptx", ".docx", ".doc", ".ppt", ".odt"])
def test_original_workspace_path_does_not_contain_document_name(storage, descriptor, tmp_path, suffix):
    descriptor.name = "private-customer-deal" + suffix
    descriptor.stage = "extraction"
    storage.seed({"policy.json": b"{}"})
    worker = storage.worker()
    worker.get_local_copy(SimpleNamespace(uid="writer"), metadata(descriptor), tmp_path)
    files = list((tmp_path / "input").iterdir())
    assert [file.name for file in files] == ["source" + suffix]


@pytest.mark.parametrize("name", ["network-topology.png", "customer-call.mp3", "demo-session.mp4", "sales.csv", "Budget.XLSX", "notes.pdf"])
def test_non_office_converter_inputs_keep_their_display_name(storage, descriptor, tmp_path, name):
    descriptor.name = name
    descriptor.stage = "extraction"
    storage.seed({"policy.json": b"{}"})
    storage.worker().get_local_copy(SimpleNamespace(uid="writer"), metadata(descriptor), tmp_path)
    files = list((tmp_path / "input").iterdir())
    assert [file.name for file in files] == [name]


def test_restored_image_keeps_its_searchable_title_and_preview_filename(storage, descriptor, tmp_path, monkeypatch):
    from knowledge_flow_worker.core.processors.input.image_processor.image_processor import ImageProcessor

    descriptor.name = "network-topology.png"
    descriptor.stage = "extraction"
    storage.seed({"policy.json": b"{}"})
    storage.worker().get_local_copy(SimpleNamespace(uid="writer"), metadata(descriptor), tmp_path)
    source = next((tmp_path / "input").iterdir())
    processor = ImageProcessor()
    monkeypatch.setattr(processor._image_description, "describe", lambda *_args, **_kwargs: None)
    result = processor.convert_file_to_markdown(source, tmp_path / "output", str(descriptor.work.document_id))
    assert result["image_title"] == "network-topology"
    assert processor.extract_file_metadata(source)["document_name"] == descriptor.name
    markdown = (tmp_path / "output/output.md").read_text()
    assert markdown.startswith("# network-topology\n")
    assert "**Filename**: network-topology.png" in markdown
