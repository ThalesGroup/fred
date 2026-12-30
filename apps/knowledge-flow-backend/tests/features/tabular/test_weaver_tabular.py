# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Published SQL data uses the common Weaver boundary, including direct reads."""

import hashlib
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import Mock, call
from uuid import UUID, uuid4

import duckdb
import pytest
from fred_core.documents import access
from fred_core.documents.document_structures import DocumentMetadata, FileInfo, Identity, ProcessingStage, SourceInfo, SourceType
from fred_core.documents.selection import DocumentScope
from fred_core.documents.transport import DocumentAccessContext
from fred_core.security.delegation import AssertedUser
from fred_knowledge.tabular.artifacts import TabularArtifactV1, build_default_query_alias

from knowledge_flow_backend.common.structures import TabularStoreConfig
from knowledge_flow_backend.features.tabular import service as module
from knowledge_flow_backend.features.tabular.structures import TabularColumnSchema, TabularQueryRequest, TabularSearchRequest

SPACE, OTHER_SPACE, A, B, D1, D2, D3, CONVERSATION = [UUID(int=i) for i in range(1, 9)]
PERSON = AssertedUser(uid="alice", client_id="fred-agents", run_id="turn", agent_id="agent")


class Rows:
    def __init__(self, rows):
        self.rows = rows

    def mappings(self):
        return self

    def all(self):
        return self.rows

    def first(self):
        return self.rows[0] if self.rows else None


@pytest.fixture
def published(tmp_path, monkeypatch):
    facts, objects = [], {}
    session = dict(session_id=CONVERSATION, space_id=SPACE, user_id=PERSON.uid, deletion_id=None)
    for uid, folder in [(D1, A), (D2, A), (D3, B)]:
        path = f"datasets/{uid}.parquet"
        local = tmp_path / str(uid)
        with duckdb.connect() as conn:
            conn.sql("select 'Paris' as city, 12 as amount union all select 'Lyon', 8").write_parquet(str(local))
        table = TabularArtifactV1(
            dataset_uid=str(uid),
            object_key=path,
            source_revision="a" * 64,
            row_count=2,
            columns=[TabularColumnSchema(name="city", dtype="string", is_categorical=True), TabularColumnSchema(name="amount", dtype="integer")],
            generated_at="2026-01-01T00:00:00Z",
            file_size_bytes=local.stat().st_size,
        )
        metadata = DocumentMetadata(
            identity=Identity(document_uid=str(uid), document_name=f"{uid}.csv"),
            source=SourceInfo(source_type=SourceType.PUSH, retrievable=True),
            file=FileInfo(sha256="a" * 64, row_count=2),
            extensions={"tabular_v1": table.model_dump()},
        )
        metadata.mark_stage_done(ProcessingStage.SQL_INDEXED)
        prefix = f"generation/{uid}/"
        payloads = {"metadata.json": metadata.model_dump_json().encode(), path: local.read_bytes(), "output.md": b"preview"}
        for name, data in payloads.items():
            objects[prefix + name] = data
            facts.append(
                dict(
                    id=uid,
                    name=f"{uid}.csv",
                    sha256="a" * 64,
                    folder_id=folder,
                    space_id=SPACE,
                    session_id=None,
                    visible=True,
                    rejection_reasons=[],
                    generation_id=uid,
                    vector_ordinals=[],
                    session_user_id=PERSON.uid,
                    prefix=prefix,
                    path=name,
                    size=len(data),
                    artifact_sha256=hashlib.sha256(data).hexdigest(),
                )
            )

    class Engine:
        @asynccontextmanager
        async def connect(self):
            yield self

        async def execute(self, statement, params):
            if statement is access._SPACE:
                return Rows([dict(id=SPACE, retired=False)])
            if statement is access._FOLDERS:
                return Rows([dict(id=id, path=f"/{id}/") for id in params["folder_ids"] if id in (A, B)])
            if statement is access._CONVERSATION:
                visible = (
                    session["session_id"] == params["conversation_id"] and session["space_id"] == params["space_id"] and session["user_id"] == params["user_id"] and session["deletion_id"] is None
                )
                return Rows([session] if visible else [])
            if statement is access._DOCUMENTS:
                return Rows(list({row["id"]: row for row in facts if row["id"] in params["document_ids"]}.values()))
            assert statement is access._TABULAR_DOCUMENTS
            # Model the SQL publication/space/page predicate, not the visibility filter.
            return Rows(
                [
                    row
                    for row in facts
                    if row["generation_id"] is not None and row["space_id"] in params["space_ids"] and row["id"] > params["after"] and (params["all_documents"] or row["id"] in params["document_ids"])
                ]
            )

    reads = []

    def read_bytes(prefix, artifact):
        reads.append(prefix + artifact.path)
        data = objects[prefix + artifact.path]
        assert len(data) == artifact.size and hashlib.sha256(data).hexdigest() == artifact.sha256
        return data

    def location(bucket, key, **kwargs):
        assert key in objects
        return str(tmp_path / key.split("/")[-1].removesuffix(".parquet"))

    context = SimpleNamespace(
        get_pg_async_engine=lambda: Engine(),
        get_config=lambda: SimpleNamespace(storage=SimpleNamespace(tabular_store=TabularStoreConfig())),
        get_published_artifact_reader=lambda: SimpleNamespace(read_bytes=read_bytes, bucket="derived", client=SimpleNamespace(presigned_get_object=location)),
    )
    monkeypatch.setattr(module.ApplicationContext, "get_instance", lambda: context)

    def service(scope=DocumentScope(), *, attachments=(), conversation_id=None):
        return module.TabularService(context=DocumentAccessContext(space_id=SPACE, authorized_space_ids=(SPACE,), document_scope=scope, conversation_id=conversation_id, attachment_ids=attachments))

    def attach(uid):
        for row in facts:
            if row["id"] == uid:
                row.update(session_id=CONVERSATION, folder_id=None)

    return SimpleNamespace(service=service, facts=facts, reads=reads, objects=objects, attach=attach, session=session)


@pytest.mark.asyncio
@pytest.mark.parametrize("is_attachment", [False, True])
async def test_published_csv_supports_sql_schema_search_and_direct_reads(published, is_attachment):
    if is_attachment:
        published.attach(D1)
    service = published.service(
        DocumentScope.from_ids([], []) if is_attachment else DocumentScope.from_ids(document_ids=[str(D1)]),
        conversation_id=CONVERSATION if is_attachment else None,
        attachments=(D1,) if is_attachment else (),
    )
    [document] = await service.list_documents(PERSON)
    assert document.source_kind == ("conversation_attachment" if is_attachment else "corpus")
    alias = document.tables[0].query_alias
    result = await service.query_read(PERSON, request=TabularQueryRequest(sql=f"select sum(amount) as total from {alias}", dataset_uids=[str(D1)]))
    assert result.rows == [{"total": 20}]
    [description] = await service.describe_documents(PERSON, [str(D1)])
    assert description.tables[0].columns[1].min_value == 8
    assert description.tables[0].columns[1].max_value == 12
    matches = await service.search_values(PERSON, request=TabularSearchRequest(keyword="PARIS"))
    assert matches.searched_dataset_uids == [str(D1)]
    assert len(await service.read_dataset_frame(PERSON, str(D1))) == 2
    assert len(await service.read_dataset_preview_frame(PERSON, str(D1), max_rows=1)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "selection,expected",
    [
        (DocumentScope.from_ids([str(A)]), {D1, D2}),
        (DocumentScope.from_ids([str(A)]).intersect(DocumentScope.from_ids(document_ids=[str(D1)])), {D1}),
        (DocumentScope.from_ids([str(A)]).intersect(DocumentScope.from_ids([], [])), set()),
        (DocumentScope.from_ids([str(A)]).intersect(DocumentScope.from_ids()), {D1, D2}),
        (DocumentScope.from_ids([str(A)], [str(D3)]), {D1, D2, D3}),
        (DocumentScope.from_ids([str(A)]).intersect(DocumentScope.from_ids(document_ids=[str(D3)])), set()),
    ],
)
async def test_discovery_preserves_union_intersection_empty_and_reset(published, selection, expected):
    docs = await published.service(selection).list_documents(PERSON)
    assert {UUID(doc.document_uid) for doc in docs} == expected
    assert all(any(f"/{uid}/" in key for uid in expected) for key in published.reads)


@pytest.mark.asyncio
async def test_conversation_library_limits_list_and_implicit_sql_datasets(published):
    service = published.service(DocumentScope.from_ids([str(A)]))
    docs = await service.list_documents(PERSON)
    assert {UUID(doc.document_uid) for doc in docs} == {D1, D2}
    alias = next(doc.tables[0].query_alias for doc in docs if doc.document_uid == str(D1))
    result = await service.query_read(PERSON, request=TabularQueryRequest(sql=f"select sum(amount) as total from {alias}"))
    assert result.rows == [{"total": 20}]
    assert not any(f"/{D3}/" in key for key in published.reads)
    outside = build_default_query_alias(str(D3), f"{D3}.csv")
    with pytest.raises(ValueError, match="unauthorized datasets"):
        await service.query_read(PERSON, request=TabularQueryRequest(sql=f"select * from {outside}"))
    assert not any(f"/{D3}/" in key for key in published.reads)


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["describe", "frame", "preview", "query", "search"])
async def test_known_uuid_and_multi_dataset_cannot_escape_selection(published, operation):
    service = published.service(DocumentScope.from_ids([str(A)]))
    with pytest.raises(PermissionError):
        if operation == "describe":
            await service.describe_documents(PERSON, [str(D1), str(D3)])
        elif operation == "frame":
            await service.read_dataset_frame(PERSON, str(D3))
        elif operation == "preview":
            await service.read_dataset_preview_frame(PERSON, str(D3))
        elif operation == "query":
            await service.query_read(PERSON, request=TabularQueryRequest(sql=f"select * from {build_default_query_alias(str(D1), f'{D1}.csv')}", dataset_uids=[str(D1), str(D3)]))
        else:
            await service.search_values(PERSON, request=TabularSearchRequest(keyword="Paris", dataset_uids=[str(D1), str(D3)]))
    assert not any(f"/{D3}/" in key for key in published.reads)


@pytest.mark.asyncio
async def test_out_of_scope_and_unknown_uids_are_refused_alike(published):
    """The refusal is a correctable argument error that discloses nothing:
    an existing out-of-scope uid and an unknown uid look the same."""
    service = published.service(DocumentScope.from_ids([str(A)]))
    refusals = []
    for uid in (D3, uuid4()):
        with pytest.raises(module.UnreadableDatasetsError) as raised:
            await service.describe_documents(PERSON, [str(uid)])
        refusals.append(str(raised.value).replace(str(uid), "<uid>"))
    assert refusals[0] == refusals[1]
    assert "list_tabular_documents" in refusals[0]


@pytest.mark.asyncio
@pytest.mark.parametrize("inventory", ["list_documents", "list_datasets"])
@pytest.mark.parametrize("field,value", [("visible", False), ("space_id", OTHER_SPACE), ("session_id", D3)])
async def test_each_read_rechecks_publication_lifecycle_and_space(published, field, value, inventory):
    service = published.service(DocumentScope.from_ids(document_ids=[str(D1)]))
    list_inventory = getattr(service, inventory)
    assert len(await list_inventory(PERSON)) == 1
    for row in published.facts:
        if row["id"] == D1:
            row[field] = value
    published.reads.clear()
    assert await list_inventory(PERSON) == []
    assert published.reads == []
    with pytest.raises(PermissionError):
        await service.read_dataset_frame(PERSON, str(D1))


@pytest.mark.asyncio
@pytest.mark.parametrize("inventory", ["list_documents", "list_datasets"])
async def test_empty_admitted_corpus_never_falls_back_to_anchor(published, inventory):
    service = published.service()
    service.context = service.context.model_copy(update={"authorized_space_ids": ()})
    assert await getattr(service, inventory)(PERSON) == []
    assert not published.reads


@pytest.mark.parametrize("key", ["document_scope", "space_id", "authorized_space_ids", "owner_filter", "attachment_uids", "corpus_document_uids", "conversation_id", "attachment_ids"])
def test_tool_arguments_cannot_supply_authority(key):
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        TabularQueryRequest.model_validate({"sql": "select 1", key: []})


@pytest.mark.asyncio
async def test_table_must_belong_to_the_same_published_manifest(published):
    # A descriptor in valid metadata cannot point at another document's object.

    key = f"generation/{D1}/metadata.json"
    metadata = json.loads(published.objects[key])
    metadata["extensions"]["tabular_v1"]["object_key"] = f"datasets/{D3}.parquet"
    data = json.dumps(metadata).encode()
    published.objects[key] = data
    for row in published.facts:
        if row["id"] == D1 and row["path"] == "metadata.json":
            row.update(size=len(data), artifact_sha256=hashlib.sha256(data).hexdigest())
    with pytest.raises(module.PublishedTabularIntegrityError):
        await published.service(DocumentScope.from_ids(document_ids=[str(D1)])).list_documents(PERSON)


@pytest.mark.asyncio
async def test_unreadable_published_metadata_is_a_server_fault_quoting_no_stored_value(published, caplog):
    """Broken stored metadata is not the caller's argument to fix: a generic error,
    the pydantic detail (which can quote stored values) only in the server log."""

    key = f"generation/{D1}/metadata.json"
    data = json.dumps({"document_uid": "secret-stored-value"}).encode()
    published.objects[key] = data
    for row in published.facts:
        if row["id"] == D1 and row["path"] == "metadata.json":
            row.update(size=len(data), artifact_sha256=hashlib.sha256(data).hexdigest())
    with pytest.raises(module.PublishedTabularIntegrityError) as raised:
        await published.service(DocumentScope.from_ids(document_ids=[str(D1)])).list_documents(PERSON)
    assert str(raised.value) == "published_dataset_unreadable"
    assert "secret-stored-value" not in str(raised.value)
    assert any(record.message == "tabular.published_dataset_unreadable" for record in caplog.records)


@pytest.mark.parametrize(
    "scheme, configured, system, expected",
    [
        ("https", "/mounted/ca.pem", "/system.pem", ["/mounted/ca.pem"]),
        ("https", None, "/system.pem", ["/system.pem"]),
        ("https", None, None, ["/etc/ssl/certs/ca-certificates.crt"]),
        ("http", "/mounted/ca.pem", "/system.pem", []),
    ],
)
def test_mount_allows_only_the_dataset_and_its_https_bundle(published, monkeypatch, scheme, configured, system, expected):
    service = published.service()
    service.tabular_config.query.duckdb_ca_cert_file = configured
    monkeypatch.setattr(module.ssl, "get_default_verify_paths", lambda: SimpleNamespace(cafile=system))
    url = f"{scheme}://storage.invalid/test.parquet"
    monkeypatch.setattr(service, "_resolve_dataset_location", lambda key: url)
    dataset = SimpleNamespace(artifact=SimpleNamespace(object_key="test.parquet"), query_alias="stock")
    connection = Mock()
    service._mount_datasets(connection=connection, datasets=[dataset], handle=module.DuckDBAbortHandle())
    connection.execute.assert_has_calls([call("SET allowed_paths = ?", [[url, *expected]]), call("SET enable_external_access = false")])
    if scheme == "https":
        connection.execute.assert_any_call("SET enable_server_cert_verification = true")
    if scheme == "https" and configured is None:
        connection.execute.assert_any_call("SET ca_cert_file = ?", expected)


@pytest.mark.asyncio
async def test_weaver_resolution_preserves_sql_sandbox_and_explicit_empty_query(published):
    service = published.service(DocumentScope.from_ids([str(A)]))
    [document] = await service.describe_documents(PERSON, [str(D1)])
    alias = document.tables[0].query_alias
    for sql in [f"DROP TABLE {alias}", "SELECT * FROM read_parquet('/etc/passwd')", f"SELECT current_setting('allowed_paths') FROM {alias}", "SELECT 1"]:
        with pytest.raises(ValueError):
            await service.query_read(PERSON, request=TabularQueryRequest(sql=sql))
    with pytest.raises(ValueError):
        await service.query_read(PERSON, request=TabularQueryRequest(sql=f"SELECT * FROM {alias}", dataset_uids=[]))
    result = await service.query_read(PERSON, request=TabularQueryRequest(sql=f"SELECT sum(amount) AS total FROM {alias}", dataset_uids=[str(D1)]))
    assert result.rows == [{"total": 20}]


def _publish_workbook(published):
    """Turn D1 into a workbook: identical sheets share one Parquet object, with distinct aliases."""
    key = f"generation/{D1}/metadata.json"
    metadata = json.loads(published.objects[key])
    single = metadata["extensions"].pop("tabular_v1")
    metadata["extensions"]["tabular_multi_v1"] = {"tables": [{**single, "query_alias": alias, "sheet": alias, "table_id": alias} for alias in ("sales_a", "sales_b")]}
    metadata["file"]["row_count"] = 4
    data = json.dumps(metadata).encode()
    published.objects[key] = data
    for row in published.facts:
        if row["id"] == D1 and row["path"] == "metadata.json":
            row.update(size=len(data), artifact_sha256=hashlib.sha256(data).hexdigest())


@pytest.mark.asyncio
@pytest.mark.parametrize("is_attachment", [False, True])
async def test_workbook_reads_every_published_table_and_its_catalog(published, is_attachment):
    _publish_workbook(published)
    if is_attachment:
        published.attach(D1)
    service = published.service(
        DocumentScope.from_ids([], []) if is_attachment else DocumentScope.from_ids(document_ids=[str(D1)]),
        conversation_id=CONVERSATION if is_attachment else None,
        attachments=(D1,) if is_attachment else (),
    )
    [document] = await service.describe_documents(PERSON, [str(D1)])
    [discovered] = await service.list_documents(PERSON)
    assert discovered.source_kind == ("conversation_attachment" if is_attachment else "corpus")
    assert document.kind == "spreadsheet"
    assert document.markdown == "preview"
    assert {table.query_alias for table in document.tables} == {"sales_a", "sales_b"}
    result = await service.query_read(
        PERSON,
        request=TabularQueryRequest(
            sql="select sum(a.amount + b.amount) as total from sales_a a join sales_b b on a.city=b.city",
            dataset_uids=[str(D1)],
        ),
    )
    assert result.rows == [{"total": 40}]
    # The same published object is no longer visible when the document is excluded.
    for row in published.facts:
        if row["id"] == D1:
            row["visible"] = False
    with pytest.raises(PermissionError):
        await service.describe_documents(PERSON, [str(D1)])


@pytest.mark.asyncio
async def test_tabular_union_queries_corpus_and_attachment_but_never_mounts_outside(published):
    published.attach(D3)
    service = published.service(DocumentScope.from_ids(document_ids=[str(D1)]), conversation_id=CONVERSATION, attachments=(D1, D3))
    docs = await service.list_documents(PERSON)
    assert {d.document_uid for d in docs} == {str(D1), str(D3)}
    assert {d.document_uid: d.source_kind for d in docs} == {str(D1): "corpus", str(D3): "conversation_attachment"}
    aliases = {d.document_uid: d.tables[0].query_alias for d in docs}
    result = await service.query_read(
        PERSON,
        request=TabularQueryRequest(
            sql=f"select sum(a.amount + b.amount) as total from {aliases[str(D1)]} a join {aliases[str(D3)]} b on a.city=b.city",
            dataset_uids=[str(D1), str(D3)],
        ),
    )
    assert result.rows == [{"total": 40}]
    matches = await service.search_values(PERSON, request=TabularSearchRequest(keyword="Paris", dataset_uids=[str(D3)]))
    assert matches.searched_dataset_uids == [str(D3)]
    with pytest.raises(PermissionError):
        await service.query_read(PERSON, request=TabularQueryRequest(sql=f"select * from {aliases[str(D1)]}", dataset_uids=[str(D1), str(D2)]))
    assert not any(f"/{D2}/" in key for key in published.reads)


@pytest.mark.asyncio
@pytest.mark.parametrize("field,value", [("user_id", "bob"), ("space_id", OTHER_SPACE), ("session_id", D2), ("deletion_id", D2)])
async def test_conversation_owner_exact_space_identity_and_retirement_are_required(published, field, value):
    published.attach(D1)
    service = published.service(DocumentScope.from_ids([], []), conversation_id=CONVERSATION, attachments=(D1,))
    assert len(await service.list_documents(PERSON)) == 1
    published.session[field] = value
    published.reads.clear()
    assert await service.list_documents(PERSON) == []
    assert published.reads == []
    with pytest.raises(PermissionError):
        await service.describe_documents(PERSON, [str(D1)])


@pytest.mark.asyncio
@pytest.mark.parametrize("field,value", [("session_user_id", "bob"), ("visible", False), ("session_id", D2), ("space_id", OTHER_SPACE)])
async def test_attachment_document_facts_rechecked_on_every_tabular_read(published, field, value):
    published.attach(D1)
    service = published.service(DocumentScope.from_ids([], []), conversation_id=CONVERSATION, attachments=(D1,))
    assert len(await service.list_documents(PERSON)) == 1
    for row in published.facts:
        if row["id"] == D1:
            row[field] = value
    published.reads.clear()
    assert await service.list_documents(PERSON) == []
    assert published.reads == []


@pytest.mark.asyncio
async def test_attachment_list_does_not_admit_another_document_or_all_conversation(published):
    published.attach(D1)
    published.attach(D2)
    # D3 is injected into the list but is a corpus document outside the empty selection.
    service = published.service(DocumentScope.from_ids([], []), conversation_id=CONVERSATION, attachments=(D1, D3))
    assert [doc.document_uid for doc in await service.list_documents(PERSON)] == [str(D1)]
    with pytest.raises(PermissionError):
        await service.describe_documents(PERSON, [str(D2)])
    assert await published.service(DocumentScope.from_ids([], []), conversation_id=CONVERSATION).list_documents(PERSON) == []


@pytest.mark.asyncio
async def test_attachment_metadata_cannot_mount_an_artifact_from_an_old_revision(published):
    published.attach(D1)
    key = f"generation/{D1}/metadata.json"
    metadata = json.loads(published.objects[key])
    metadata["extensions"]["tabular_v1"]["source_revision"] = "b" * 64
    data = json.dumps(metadata).encode()
    published.objects[key] = data
    for row in published.facts:
        if row["id"] == D1 and row["path"] == "metadata.json":
            row.update(size=len(data), artifact_sha256=hashlib.sha256(data).hexdigest())
    service = published.service(DocumentScope.from_ids([], []), conversation_id=CONVERSATION, attachments=(D1,))
    with pytest.raises(module.PublishedTabularIntegrityError):
        await service.list_documents(PERSON)
    assert all(not path.endswith(".parquet") for path in published.reads)


@pytest.mark.asyncio
async def test_description_selects_tables_without_reading_the_others(published):
    _publish_workbook(published)
    service = published.service(DocumentScope.from_ids(document_ids=[str(D1)]))
    [full] = await service.describe_documents(PERSON, [str(D1)], table_names=[])
    assert len(full.tables) == 2
    [selected] = await service.describe_documents(PERSON, [str(D1)], table_names=["sales_b", "sales_b"])
    assert [table.query_alias for table in selected.tables] == ["sales_b"]
    assert selected.markdown == full.markdown
    with pytest.raises(ValueError, match="Unknown table name"):
        await service.describe_documents(PERSON, [str(D1)], table_names=["SALES_B"])


@pytest.mark.asyncio
@pytest.mark.parametrize("categorical", [True, False])
async def test_description_reads_every_table_on_one_connection(published, categorical):
    """A single-row fetch left unfinished used to make the next table's mount
    fail with DuckDB "Resource In Use" (non-categorical last query)."""
    _publish_workbook(published)
    key = f"generation/{D1}/metadata.json"
    metadata = json.loads(published.objects[key])
    for table in metadata["extensions"]["tabular_multi_v1"]["tables"]:
        for column in table["columns"]:
            if column["name"] == "city":
                column["is_categorical"] = categorical
    data = json.dumps(metadata).encode()
    published.objects[key] = data
    for row in published.facts:
        if row["id"] == D1 and row["path"] == "metadata.json":
            row.update(size=len(data), artifact_sha256=hashlib.sha256(data).hexdigest())
    service = published.service(DocumentScope.from_ids(document_ids=[str(D1)]))
    [description] = await service.describe_documents(PERSON, [str(D1)])
    assert [table.query_alias for table in description.tables] == ["sales_a", "sales_b"]
    for table in description.tables:
        amount = next(column for column in table.columns if column.name == "amount")
        assert (amount.min_value, amount.max_value) == (8, 12)


@pytest.mark.asyncio
async def test_description_columns_are_compact_for_the_model(published):
    service = published.service(DocumentScope.from_ids(document_ids=[str(D1)]))
    [description] = await service.describe_documents(PERSON, [str(D1)])
    city, amount = [column.model_dump() for column in description.tables[0].columns]
    assert city == {"name": "city", "dtype": "string", "categorical_values": ["Lyon", "Paris"]}
    assert amount == {"name": "amount", "dtype": "integer", "min_value": 8, "max_value": 12}


@pytest.mark.asyncio
@pytest.mark.parametrize(("max_rows", "truncated"), [(3, True), (4, False)])
async def test_a_result_cut_at_the_row_limit_says_it_is_partial(published, max_rows, truncated):
    """Four rows (a 2x2 self join): above the limit the response is flagged, at exactly the limit it is not."""
    service = published.service()
    alias = {document.document_uid: document.tables[0].query_alias for document in await service.list_documents(PERSON)}[str(D1)]
    result = await service.query_read(PERSON, request=TabularQueryRequest(sql=f"select a.amount from {alias} a, {alias} b", max_rows=max_rows))
    assert len(result.rows) == min(4, max_rows)
    assert result.truncated is truncated and result.row_limit == max_rows
    assert (result.message is not None) is truncated
    if truncated:
        assert "aggregate" in result.message


@pytest.mark.asyncio
async def test_zero_rows_and_column_errors_explain_themselves_from_mounted_tables_only(published):
    service = published.service()
    documents = {document.document_uid: document.tables[0].query_alias for document in await service.list_documents(PERSON)}
    used, other = documents[str(D1)], documents[str(D2)]
    empty = await service.query_read(PERSON, request=TabularQueryRequest(sql=f"select * from {used} where amount < 0"))
    assert empty.rows == [] and empty.error is None and empty.message
    count = await service.query_read(PERSON, request=TabularQueryRequest(sql=f"select count(*) as total from {used} where amount < 0"))
    assert count.rows == [{"total": 0}] and count.message is None
    with pytest.raises(module.TabularQueryError) as failure:
        await service.query_read(PERSON, request=TabularQueryRequest(sql=f"select c.region from {used} c"))
    assert f'Column "region" does not exist in "{used}"' in str(failure.value)
    assert other not in str(failure.value)
