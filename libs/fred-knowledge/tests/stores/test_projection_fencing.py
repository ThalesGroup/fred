# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Projection ordering on disposable real stores, with writes resumed after B completes.

FRED_PGVECTOR_DSN uses the existing bootstrapped consumer fixture.
FRED_OPENSEARCH_TEST_URL must identify a disposable test instance.
"""

import os
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from uuid import uuid4

import pytest
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from fred_knowledge.vector.opensearch_vector_store import OpenSearchVectorStoreAdapter
from fred_knowledge.vector.pgvector_store import PgVectorStoreAdapter
from tests.stores.test_pgvector_store_postgres import _config


@pytest.fixture(params=["pgvector", "opensearch"])
def store(request):
    name = f"projection-fencing-{uuid4().hex}"
    embedding = DeterministicFakeEmbedding(size=16)
    if request.param == "pgvector":
        value = PgVectorStoreAdapter(embedding_model=embedding, embedding_model_name="fake", postgres_config=_config(), collection_name=name)
    else:
        host = os.environ.get("FRED_OPENSEARCH_TEST_URL")
        if not host:
            pytest.skip("Set FRED_OPENSEARCH_TEST_URL to a disposable OpenSearch")
        value = OpenSearchVectorStoreAdapter(embedding, "fake", None, host, name, "", "", None)
    try:
        yield value
    finally:
        if request.param == "pgvector":
            value._vs.delete_collection()
        else:
            value._client.indices.delete(index=name)
            value._client.close()


def chunks():
    return [
        Document(
            page_content=f"published chunk {i}", metadata={"document_uid": "doc", "chunk_uid": f"chunk-{i}", "retrievable": True, "space_id": "space", "folder_path": "/old/", "retrieval_revision": 0}
        )
        for i in range(3)
    ]


@pytest.mark.parametrize("late_write", ["projection", "rebuild"])
def test_confirmed_projection_survives_abandoned_writer(store, late_write):
    original = chunks()
    ids = [document.metadata["chunk_uid"] for document in original]
    store.add_documents(original, ids=ids, overwrite=False)
    entered, release = Event(), Event()
    old = {"retrievable": False, "space_id": "space", "folder_path": "/old/", "retrieval_revision": 1}
    # Projection B returns to the original facts (ABA): comparing facts alone
    # would let A overwrite it. A rebuild also must preserve a changed placement.
    current = {"retrievable": True, "space_id": "space", "folder_path": "/old/" if late_write == "projection" else "/new/", "retrieval_revision": 2}

    def writer():
        entered.set()
        assert release.wait(20)
        if late_write == "projection":
            with pytest.raises(RuntimeError, match="not fully applied"):
                store.set_chunk_facts(document_uid="doc", chunk_ids=ids, facts=old)
        else:
            assert store.add_documents(chunks(), ids=ids, overwrite=False) == ids

    with ThreadPoolExecutor(max_workers=1) as executor:
        pending = executor.submit(writer)
        try:
            assert entered.wait(10)
            store.set_chunk_facts(document_uid="doc", chunk_ids=ids, facts=current)
            store.verify_chunk_facts(document_uid="doc", chunk_ids=ids, facts=current)
        finally:
            release.set()
        pending.result(timeout=30)
    store.verify_chunk_facts(document_uid="doc", chunk_ids=ids, facts=current)
    # Equal facts from another command must not hide a wrong revision.
    with pytest.raises(RuntimeError, match="does not match"):
        store.verify_chunk_facts(document_uid="doc", chunk_ids=ids, facts={**current, "retrieval_revision": 1})


def test_partial_rebuild_fills_missing_ids_without_replacing_projected_chunks(store):
    documents = chunks()
    ids = [document.metadata["chunk_uid"] for document in documents]
    store.add_documents(documents[:1], ids=ids[:1], overwrite=False)
    current = {"retrievable": False, "space_id": "space", "folder_path": "/new/", "retrieval_revision": 2}
    store.set_chunk_facts(document_uid="doc", chunk_ids=ids[:1], facts=current)
    assert store.add_documents(documents, ids=ids, overwrite=False) == ids
    store.verify_chunk_facts(document_uid="doc", chunk_ids=ids[:1], facts=current)
    store.verify_chunk_facts(document_uid="doc", chunk_ids=ids[1:], facts={"retrieval_revision": 0, "retrievable": True})
    assert store.add_documents(chunks(), ids=ids, overwrite=False) == ids
    store.verify_chunk_facts(document_uid="doc", chunk_ids=ids[:1], facts=current)


def test_default_upsert_still_replaces_mutable_chunks(store):
    documents = chunks()
    ids = [document.metadata["chunk_uid"] for document in documents]
    store.add_documents(documents, ids=ids)
    for document in documents:
        document.page_content = "replacement"
    store.add_documents(documents, ids=ids)
    assert {chunk["text"] for chunk in store.get_chunks_for_document("doc", chunk_ids=ids)} == {"replacement"}
