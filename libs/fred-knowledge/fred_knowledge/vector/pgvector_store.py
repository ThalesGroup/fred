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

from __future__ import annotations

import json
import logging
import uuid
from contextlib import nullcontext
from datetime import date, datetime, timezone
from typing import Any, Dict, List, Mapping, Optional, Sequence, Union

from fred_core.common import PostgresStoreConfig
from fred_core.sql.base_sql import create_engine_from_config
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_postgres.vectorstores import PGVector
from sqlalchemy import bindparam, select, text
from sqlalchemy.dialects.postgresql import insert

from fred_knowledge.vector.base_vector_store import CHUNK_ID_FIELD, AnnHit, BaseVectorStore, SearchFilter

logger = logging.getLogger(__name__)


def _json_safe(value: Any) -> Any:
    """
    Recursively convert metadata values to JSON-safe types.
    - datetime/date -> ISO string
    - set/tuple -> list
    - objects -> string fallback
    """
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (list, tuple, set)):
        return [_json_safe(v) for v in value]
    if isinstance(value, dict):
        return {k: _json_safe(v) for k, v in value.items()}
    try:
        json.dumps(value)  # type: ignore[arg-type]
        return value
    except Exception:
        return str(value)


def _normalize_metadata(md: Dict[str, Any]) -> Dict[str, Any]:
    """
    Ensure metadata is JSON-serializable and contains stable ids.
    """
    md = dict(md or {})
    tag_ids = md.get("tag_ids")
    if tag_ids is None:
        md["tag_ids"] = []
    elif isinstance(tag_ids, str):
        md["tag_ids"] = [tag_ids]
    else:
        md["tag_ids"] = [str(x) for x in list(tag_ids)]
    return _json_safe(md)  # recursively make JSON-safe


def _ensure_chunk_uid(md: Dict[str, Any]) -> str:
    cid = md.get(CHUNK_ID_FIELD)
    if isinstance(cid, str) and cid:
        return cid
    doc_uid = md.get("document_uid")
    cidx = md.get("chunk_index")
    if isinstance(doc_uid, str) and doc_uid and isinstance(cidx, int):
        cid = f"{doc_uid}::chunk::{cidx}"
    else:
        cid = str(uuid.uuid4())
    md[CHUNK_ID_FIELD] = cid
    return cid


def _as_list(values: Any) -> List[Any]:
    if values is None:
        return []
    try:
        return list(values)
    except TypeError:
        return [values]


def _split_metadata_values(values: Any) -> tuple[List[Any], List[Any]]:
    include_values: List[Any] = []
    exclude_values: List[Any] = []
    for v in _as_list(values):
        if isinstance(v, str) and v.startswith("!"):
            if v[1:]:
                exclude_values.append(v[1:])
        else:
            include_values.append(v)
    return include_values, exclude_values


def _value_matches(meta_value: Any, values: List[Any]) -> bool:
    if isinstance(meta_value, list):
        return any(v in meta_value for v in values)
    return meta_value in values


def _matches_tag_ids(md: Dict[str, Any], tag_ids: Optional[List[str]]) -> bool:
    if not tag_ids:
        return True
    doc_tags = md.get("tag_ids") or []
    if isinstance(doc_tags, str):
        doc_tags = [doc_tags]
    return any(tag in doc_tags for tag in tag_ids)


def _matches_metadata_terms(
    md: Dict[str, Any],
    metadata_terms: Optional[Mapping[str, Sequence[Union[str, int, float, bool]]]],
) -> bool:
    if not metadata_terms:
        return True
    for key, values in metadata_terms.items():
        values_list = _as_list(values)
        if not values_list:
            continue
        include_values, exclude_values = _split_metadata_values(values_list)
        meta_value = md.get(key)

        if key == "retrievable" and meta_value is None:
            # Keep legacy docs without retrievable field searchable.
            continue

        if exclude_values and meta_value is not None and _value_matches(meta_value, exclude_values):
            return False
        if include_values:
            if meta_value is None or not _value_matches(meta_value, include_values):
                return False
    return True


def _as_vector_list(vec: Any) -> Optional[List[float]]:
    """
    Best-effort conversion of a vector to a list[float], handling:
    - plain lists/tuples
    - numpy arrays
    - JSON-stringified lists (common when stored as text)
    """
    if vec is None:
        return None

    # Already a numeric iterable
    if isinstance(vec, (list, tuple)):
        try:
            return [float(v) for v in vec]
        except Exception:
            return None

    # Numpy array without importing globally
    try:
        import numpy as np  # type: ignore
    except Exception:
        np = None
    if np is not None and isinstance(vec, np.ndarray):
        try:
            return [float(v) for v in vec.tolist()]
        except Exception:
            return None

    # JSON string representation
    if isinstance(vec, str):
        try:
            parsed = json.loads(vec)
            if isinstance(parsed, (list, tuple)):
                return [float(v) for v in parsed]
        except Exception:
            return None

    return None


class PgVectorStoreAdapter(BaseVectorStore):
    """
    PostgreSQL/pgvector-backed vector store via LangChain's PGVector.
    """

    def __init__(
        self,
        embedding_model: Embeddings | None,
        embedding_model_name: str,
        postgres_config: PostgresStoreConfig,
        collection_name: str,
    ) -> None:
        self.embedding_model = embedding_model
        self.embedding_model_name = embedding_model_name
        self.collection_name = collection_name
        # lightweight engine for optional helper queries
        self._engine = create_engine_from_config(postgres_config)
        # Without an embedding model the store only maintains existing vectors in SQL:
        # it neither embeds nor creates the collection.
        self._vs = (
            PGVector(
                embeddings=embedding_model,
                connection=self._engine,
                collection_name=collection_name,
                use_jsonb=True,
                create_extension=False,  # Administrator-owned bootstrap, never application DDL.
            )
            if embedding_model is not None
            else None
        )

    def _search(self) -> PGVector:
        """The LangChain store, for operations that embed."""
        if self._vs is None:
            raise RuntimeError("This corpus store only maintains existing vectors")
        return self._vs

    def index_exists(self) -> bool:
        """Whether this organization's collection exists; a maintenance store creates none."""
        with self._engine.connect() as conn:
            if not conn.scalar(text("SELECT to_regclass('langchain_pg_collection') IS NOT NULL")):
                return False
            return bool(conn.scalar(text("SELECT EXISTS (SELECT 1 FROM langchain_pg_collection WHERE name = :collection)"), {"collection": self.collection_name}))

    # ---------- BaseVectorStore: ingestion ----------

    def add_documents(self, documents: List[Document], *, ids: Optional[List[str]] = None, overwrite: bool = True) -> List[str]:
        assigned: List[str] = []
        now_iso = datetime.now(timezone.utc).isoformat()

        for d, forced_id in zip(documents, ids or [None] * len(documents)):
            d.metadata = _normalize_metadata(d.metadata or {})
            if isinstance(forced_id, str) and forced_id:
                d.metadata[CHUNK_ID_FIELD] = forced_id
            cid = _ensure_chunk_uid(d.metadata)
            assigned.append(cid)

            d.metadata.setdefault("embedding_model", self.embedding_model_name)
            d.metadata.setdefault("vector_index", self.collection_name)
            d.metadata.setdefault("ingested_at", now_iso)

        from fred_knowledge.vector.base_vector_store import vector_write_observer

        store = self._search()
        observer = vector_write_observer.get()
        # LangChain's row ID is globally unique across collections. Keep the
        # published chunk UID in metadata, and namespace the physical row ID so
        # rebuilding another corpus cannot update a vector in the old one.
        physical_ids = [str(uuid.uuid5(uuid.NAMESPACE_URL, f"{self.collection_name}:{identifier}")) for identifier in assigned]
        if not overwrite:
            # Rebuilding an immutable generation may finish after a newer projection.
            # Existing chunks must keep both their content and their projection revision.
            embeddings = self.embedding_model.embed_documents([document.page_content for document in documents])  # type: ignore[union-attr]
            with observer.writing() if observer is not None else nullcontext(), self._engine.begin() as conn:
                collection = conn.scalar(select(store.CollectionStore.uuid).where(store.CollectionStore.name == self.collection_name))
                if collection is None:
                    raise RuntimeError("Vector collection is missing.")
                rows = [
                    {"id": identifier, "collection_id": collection, "embedding": embedding, "document": document.page_content, "cmetadata": document.metadata}
                    for document, embedding, identifier in zip(documents, embeddings, physical_ids, strict=True)
                ]
                if rows:
                    conn.execute(insert(store.EmbeddingStore).values(rows).on_conflict_do_nothing(index_elements=["id"]))
            returned = physical_ids
        elif observer is None:
            returned = store.add_documents(documents, ids=physical_ids)
        else:
            texts = [document.page_content for document in documents]
            embeddings = self.embedding_model.embed_documents(texts)  # type: ignore[union-attr]  # set with the store
            with observer.writing():
                returned = store.add_embeddings(texts, embeddings, metadatas=[document.metadata for document in documents], ids=physical_ids)

        logger.info(
            "upserted %d chunk(s) into collection=%s",
            len(returned),
            self.collection_name,
        )
        logical = dict(zip(physical_ids, assigned))
        return [logical[identifier] for identifier in returned]

    def drop_corpus(self) -> bool:
        # Bound each maintenance sweep; the retained retirement fact is retried.
        with self._engine.begin() as conn:
            conn.execute(
                text(
                    "DELETE FROM langchain_pg_embedding WHERE id IN (SELECT e.id FROM langchain_pg_embedding e JOIN langchain_pg_collection c ON c.uuid=e.collection_id WHERE c.name=:name LIMIT 2000)"
                ),
                {"name": self.collection_name},
            )
            conn.execute(
                text("DELETE FROM langchain_pg_collection c WHERE c.name=:name AND NOT EXISTS(SELECT 1 FROM langchain_pg_embedding e WHERE e.collection_id=c.uuid)"), {"name": self.collection_name}
            )
        return not self.index_exists()

    def delete_vectors_for_document(self, *, document_uid: str) -> None:
        """
        Remove all vectors for a logical document in this collection.
        Uses explicit SQL for observability and correctness.
        """
        try:
            with self._engine.begin() as conn:
                res = conn.execute(
                    text(
                        """
                        DELETE FROM langchain_pg_embedding e
                        USING langchain_pg_collection c
                        WHERE e.collection_id = c.uuid
                          AND c.name = :collection
                          AND e.cmetadata ? 'document_uid'
                          AND e.cmetadata ->> 'document_uid' = :doc_uid
                        """
                    ),
                    {"collection": self.collection_name, "doc_uid": document_uid},
                )
                deleted = res.rowcount or 0
                logger.info(
                    "deleted vectors for document_uid=%s collection=%s deleted=%d",
                    document_uid,
                    self.collection_name,
                    deleted,
                )
        except Exception as error:
            # Callers decide whether this is retried or fatal and log it once.
            raise RuntimeError(f"Failed to delete vectors from PGVector: {error}") from error

    def set_document_retrievable(self, *, document_uid: str, value: bool) -> None:
        """Set 'retrievable' on every chunk of a document; `ann_search` post-filters on it."""
        try:
            with self._engine.begin() as conn:
                res = conn.execute(
                    text(
                        """
                        UPDATE langchain_pg_embedding e
                        SET cmetadata = jsonb_set(e.cmetadata, '{retrievable}', to_jsonb(CAST(:value AS boolean)))
                        FROM langchain_pg_collection c
                        WHERE e.collection_id = c.uuid
                          AND c.name = :collection
                          AND e.cmetadata ->> 'document_uid' = :doc_uid
                        """
                    ),
                    {"collection": self.collection_name, "doc_uid": document_uid, "value": bool(value)},
                )
                logger.info(
                    "updated retrievable=%s on %d chunk(s) for document_uid=%s collection=%s",
                    value,
                    res.rowcount or 0,
                    document_uid,
                    self.collection_name,
                )
        except Exception:
            logger.exception("failed to update retrievable flag for document_uid=%s", document_uid)
            raise RuntimeError("Failed to update retrievable flag in PGVector.")

    def set_chunk_facts(self, *, document_uid: str, chunk_ids: List[str], facts: Mapping[str, Any]) -> None:
        """Fence abandoned writers while applying exact published chunks in one transaction."""
        revision = facts["retrieval_revision"]
        if type(revision) is not int or revision < 1:
            raise ValueError("A positive retrieval revision is required.")
        with self._engine.begin() as conn:
            updated = conn.execute(
                text(
                    """
                    UPDATE langchain_pg_embedding e
                    SET cmetadata = e.cmetadata || CAST(:facts AS jsonb)
                    FROM langchain_pg_collection c
                    WHERE e.collection_id = c.uuid AND c.name = :collection
                      AND e.cmetadata ->> 'document_uid' = :doc_uid AND e.cmetadata ->> 'chunk_uid' = ANY(:ids)
                      AND coalesce((e.cmetadata ->> 'retrieval_revision')::bigint, 0) <= :revision
                    """
                ),
                {"collection": self.collection_name, "doc_uid": document_uid, "ids": list(chunk_ids), "facts": json.dumps(dict(facts)), "revision": revision},
            ).rowcount
            if updated != len(set(chunk_ids)):
                raise RuntimeError("Published chunk inclusion was not fully applied.")

    def verify_chunk_facts(self, *, document_uid: str, chunk_ids: List[str], facts: Mapping[str, Any]) -> None:
        """Verify exact published IDs carry the facts, without loading text."""
        with self._engine.connect() as conn:
            matching = conn.scalar(
                text(
                    """
                    SELECT count(*) FROM langchain_pg_embedding e JOIN langchain_pg_collection c ON c.uuid = e.collection_id
                    WHERE c.name = :collection AND e.cmetadata ->> 'document_uid' = :doc_uid
                      AND e.cmetadata ->> 'chunk_uid' = ANY(:ids) AND e.cmetadata @> CAST(:facts AS jsonb)
                    """
                ),
                {"collection": self.collection_name, "doc_uid": document_uid, "ids": list(chunk_ids), "facts": json.dumps(dict(facts))},
            )
        if matching != len(set(chunk_ids)):
            raise RuntimeError("Published chunk inclusion does not match.")

    def set_document_name(self, *, document_uid: str, document_name: str) -> None:
        """
        Update the 'document_name' metadata field for all chunks of a document without
        deleting vectors or re-embedding. Used after a document rename.
        """
        try:
            with self._engine.begin() as conn:
                res = conn.execute(
                    text(
                        """
                        UPDATE langchain_pg_embedding e
                        -- CAST(... AS text), not `:new_name::text`: SQLAlchemy's
                        -- text() bind parser stops a parameter name before a
                        -- trailing `:`, so the `::` form binds a truncated
                        -- `:new_nam` and the statement can never execute.
                        SET cmetadata = jsonb_set(e.cmetadata, '{document_name}', to_jsonb(CAST(:new_name AS text)))
                        FROM langchain_pg_collection c
                        WHERE e.collection_id = c.uuid
                          AND c.name = :collection
                          AND e.cmetadata ->> 'document_uid' = :doc_uid
                        """
                    ),
                    {"collection": self.collection_name, "doc_uid": document_uid, "new_name": document_name},
                )
                updated = res.rowcount or 0
                logger.info(
                    "updated document_name on %d chunk(s) for document_uid=%s collection=%s",
                    updated,
                    document_uid,
                    self.collection_name,
                )
        except Exception:
            logger.exception(
                "failed to update document_name for document_uid=%s",
                document_uid,
            )

    def get_document_chunk_count(self, *, document_uid: str) -> int:
        """
        Optional helper for admin UI: count chunks for a document in pgvector.
        """
        try:
            with self._engine.connect() as conn:
                res = conn.execute(
                    text(
                        """
                        SELECT COUNT(*)
                        FROM langchain_pg_embedding e
                        JOIN langchain_pg_collection c ON e.collection_id = c.uuid
                        WHERE c.name = :collection
                          AND e.cmetadata ? 'document_uid'
                          AND e.cmetadata ->> 'document_uid' = :doc_uid
                        """
                    ),
                    {"doc_uid": document_uid, "collection": self.collection_name},
                ).scalar_one()
                return int(res)
        except Exception:
            if getattr(self, "strict_operations", False):
                raise
            logger.exception("Failed to count chunks for %s", document_uid)
            return 0

    def list_document_uids(self) -> list[str]:
        """
        Optional helper for admin UI: list distinct document_uids.
        """
        try:
            with self._engine.connect() as conn:
                rows = conn.execute(
                    text(
                        """
                        SELECT DISTINCT e.cmetadata ->> 'document_uid' AS doc_uid
                        FROM langchain_pg_embedding e
                        JOIN langchain_pg_collection c ON e.collection_id = c.uuid
                        WHERE c.name = :collection
                          AND e.cmetadata ? 'document_uid'
                        """
                    ),
                    {"collection": self.collection_name},
                ).fetchall()
                return [r[0] for r in rows if r[0]]
        except Exception:
            logger.exception("Failed to list document_uids")
            return []

    def get_vectors_for_document(self, document_uid: str, with_document: bool = True) -> List[Dict[str, Any]]:
        """
        Return all vectors for a given document from langchain_pg_embedding.
        """
        try:
            sql = text(
                """
                SELECT e.cmetadata->>'chunk_uid', e.embedding, e.document, e.cmetadata
                FROM langchain_pg_embedding e
                JOIN langchain_pg_collection c ON e.collection_id = c.uuid
                WHERE c.name = :collection
                  AND e.cmetadata ? 'document_uid'
                  AND e.cmetadata ->> 'document_uid' = :doc_uid
                """
            )
            with self._engine.connect() as conn:
                rows = conn.execute(sql, {"collection": self.collection_name, "doc_uid": document_uid}).fetchall()
            out: List[Dict[str, Any]] = []
            for cid, vec, doc, meta in rows:
                vec_list = _as_vector_list(vec)
                if vec_list is None:
                    logger.warning("skipped vector for chunk_uid=%s (could not parse vector payload)", cid)
                    continue
                entry: Dict[str, Any] = {"chunk_uid": cid, "vector": vec_list}
                if with_document:
                    entry["text"] = doc or ""
                # Preserve normalized metadata when available
                if isinstance(meta, dict):
                    entry["metadata"] = meta
                out.append(entry)
            logger.info(
                "fetched %d vectors for document_uid=%s collection=%s",
                len(out),
                document_uid,
                self.collection_name,
            )
            return out
        except Exception:
            logger.exception("failed to fetch vectors for document_uid=%s", document_uid)
            return []

    def get_chunks_for_document(self, document_uid: str, *, chunk_ids: Optional[Sequence[str]] = None, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        if chunk_ids is not None and not chunk_ids or limit is not None and limit <= 0:
            return []
        try:
            sql = """
                SELECT e.cmetadata->>'chunk_uid', e.document, e.cmetadata
                FROM langchain_pg_embedding e
                JOIN langchain_pg_collection c ON e.collection_id = c.uuid
                WHERE c.name = :collection
                  AND e.cmetadata ->> 'document_uid' = :doc_uid
                """
            params: Dict[str, Any] = {"collection": self.collection_name, "doc_uid": document_uid}
            if chunk_ids is not None:
                sql += " AND e.id IN :chunk_ids"
                params["chunk_ids"] = [str(uuid.uuid5(uuid.NAMESPACE_URL, f"{self.collection_name}:{identifier}")) for identifier in chunk_ids]
            if limit is not None:
                sql += """ ORDER BY CASE WHEN jsonb_typeof(e.cmetadata->'chunk_index') = 'number'
                    OR e.cmetadata->>'chunk_index' ~ '^-?[0-9]+$'
                    THEN trunc((e.cmetadata->>'chunk_index')::numeric) END NULLS LAST,
                    e.cmetadata->>'chunk_uid' LIMIT :limit"""
                params["limit"] = limit
            statement = text(sql)
            if chunk_ids is not None:
                statement = statement.bindparams(bindparam("chunk_ids", expanding=True))
            with self._engine.connect() as conn:
                rows = conn.execute(statement, params).fetchall()
            return [{"chunk_uid": cid, "text": doc or "", "metadata": meta or {}} for cid, doc, meta in rows]
        except Exception:
            logger.exception("failed to fetch chunks for document_uid=%s", document_uid)
            raise RuntimeError("Failed to fetch chunks from PGVector.")

    def get_chunk(self, document_uid: str, chunk_uid: str) -> Dict[str, Any]:
        with self._engine.connect() as connection:
            row = connection.execute(
                text(
                    "SELECT e.cmetadata->>'chunk_uid',e.document,e.cmetadata FROM langchain_pg_embedding e JOIN langchain_pg_collection c ON c.uuid=e.collection_id WHERE c.name=:collection AND e.cmetadata->>'chunk_uid'=:chunk AND e.cmetadata->>'document_uid'=:document"
                ),
                {"collection": self.collection_name, "chunk": chunk_uid, "document": document_uid},
            ).first()
        if row is None:
            return {"chunk_uid": chunk_uid}
        return {"chunk_uid": row[0], "text": row[1], "metadata": row[2]}

    def delete_chunk(self, document_uid: str, chunk_uid: str) -> None:
        with self._engine.begin() as connection:
            connection.execute(
                text(
                    "DELETE FROM langchain_pg_embedding e USING langchain_pg_collection c WHERE c.uuid=e.collection_id AND c.name=:collection AND e.cmetadata->>'chunk_uid'=:chunk AND e.cmetadata->>'document_uid'=:document"
                ),
                {"collection": self.collection_name, "chunk": chunk_uid, "document": document_uid},
            )

    def set_document_tag_ids(self, *, document_uid: str, tag_ids: Sequence[str]) -> None:
        with self._engine.begin() as conn:
            res = conn.execute(
                text(
                    """
                    UPDATE langchain_pg_embedding e
                    SET cmetadata = jsonb_set(e.cmetadata, '{tag_ids}', CAST(:tag_ids AS jsonb))
                    FROM langchain_pg_collection c
                    WHERE e.collection_id = c.uuid
                      AND c.name = :collection
                      AND e.cmetadata ->> 'document_uid' = :doc_uid
                    """
                ),
                {"collection": self.collection_name, "doc_uid": document_uid, "tag_ids": json.dumps([str(t) for t in tag_ids])},
            )
        logger.info("updated tag_ids on %d chunk(s) for document_uid=%s", res.rowcount or 0, document_uid)

    # ---------- BaseVectorStore: ANN search ----------

    def ann_search(
        self,
        query: str,
        *,
        k: int,
        search_filter: Optional[SearchFilter] = None,
    ) -> List[AnnHit]:
        filt: Dict[str, Any] = {}
        if search_filter:
            if search_filter.metadata_terms:
                for key, values in search_filter.metadata_terms.items():
                    include_values, _ = _split_metadata_values(values)
                    if not include_values or key == "retrievable":
                        continue
                    # PGVector's $in compares metadata as text, so only string lists are pushed down;
                    # other multi-value terms are left to the Python post-filter below.
                    if len(include_values) == 1:
                        filt[key] = include_values[0]
                    elif all(isinstance(v, str) for v in include_values):
                        filt[key] = {"$in": include_values}
            if search_filter.tag_ids:
                # Equality filter; best-effort match on the list
                filt["tag_ids"] = list(search_filter.tag_ids)

        selection_clauses = []
        for clause in search_filter.metadata_any if search_filter else ():
            alternatives = [{key: {"$in": list(values)}} for key, values in clause.items() if values]
            selection_clauses.append({"$or": alternatives} if len(alternatives) > 1 else alternatives[0] if alternatives else {"document_uid": "__empty_selection__"})
        if selection_clauses:
            filt = {"$and": ([filt] if filt else []) + selection_clauses}
        filter_arg = filt or None
        candidate_k = min(max(k * 4, k), 200)
        logger.info(
            "query_len=%d k=%d candidate_k=%d collection=%s filter=%s",
            len(query),
            k,
            candidate_k,
            self.collection_name,
            filter_arg,
        )
        # Outside the search failure handling: a maintenance store must never answer empty.
        store = self._search()
        try:
            hits = store.similarity_search_with_relevance_scores(query, k=candidate_k, filter=filter_arg)
        except Exception:
            logger.exception(
                "similarity search failed (k=%s, filter=%s)",
                candidate_k,
                filter_arg,
            )
            return []

        results: List[AnnHit] = []
        filtered_out = 0
        for doc, score in hits:
            if not doc or doc.metadata.get(CHUNK_ID_FIELD) is None:
                continue
            md = doc.metadata or {}
            if search_filter:
                if not _matches_tag_ids(md, list(search_filter.tag_ids) if search_filter.tag_ids else None):
                    filtered_out += 1
                    continue
                if not search_filter.matches_selection(md) or not _matches_metadata_terms(md, search_filter.metadata_terms):
                    filtered_out += 1
                    continue
            results.append(AnnHit(document=doc, score=score))
            if len(results) >= k:
                break
        if filtered_out:
            logger.info(
                "filtered_out=%d kept=%d",
                filtered_out,
                len(results),
            )
        logger.info(
            "returned=%d top_score=%.4f",
            len(results),
            float(results[0].score) if results else 0.0,
        )
        return results
