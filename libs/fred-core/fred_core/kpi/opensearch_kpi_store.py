# fred_core/kpi/opensearch_kpi_store.py
# Copyright Thales 2025
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from opensearchpy import (
    NotFoundError,
    OpenSearch,
    OpenSearchException,
    RequestsHttpConnection,
)

from fred_core.common.structures import OpenSearchStoreConfig
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import KPIQuery, KPIQueryResult, KPIRow
from fred_core.kpi.kpi_writer_structures import KPIEvent
from fred_core.kpi.opensearch_kpi_query import parse, search_body
from fred_core.store import ensure_index_mapping

logger = logging.getLogger(__name__)

# ==============================================================================
# Index mapping (OpenSearch-compatible) — single KPI index
# ==============================================================================
KPI_INDEX_MAPPING: Dict[str, Any] = {
    "settings": {
        "index.number_of_shards": 1,
        "index.number_of_replicas": 1,
        "index.refresh_interval": "5s",
        "index.mapping.total_fields.limit": 2000,
    },
    "mappings": {
        "dynamic": "false",
        "properties": {
            "@timestamp": {"type": "date"},
            "metric": {
                "properties": {
                    "name": {"type": "keyword"},
                    "type": {"type": "keyword"},  # counter | gauge | timer
                    "unit": {"type": "keyword"},
                    "value": {"type": "double"},
                    "count": {"type": "long"},
                    "sum": {"type": "double"},
                    "min": {"type": "double"},
                    "max": {"type": "double"},
                    # Elasticsearch-only type "histogram" is NOT supported by OpenSearch.
                    # Keep a store-only object for forward compatibility without indexing.
                    "histogram": {"type": "object", "enabled": False},
                }
            },
            "dims": {
                "properties": {
                    "env": {"type": "keyword"},
                    "cluster": {"type": "keyword"},
                    "user_id": {"type": "keyword"},
                    # Conversation id carried by every session-scoped KPI row
                    # (react/graph phase, tool). Explicit keyword so the RGPD
                    # erasure `update_by_query` can `term`-match it (CTRLP-12 A3).
                    "session_id": {"type": "keyword"},
                    "exchange_id": {"type": "keyword"},
                    "agent_id": {"type": "keyword"},
                    "agent_step": {"type": "keyword"},
                    "tool_name": {"type": "keyword"},
                    # Capability that provided the tool (tool KPIs; analytics only).
                    "capability_id": {"type": "keyword"},
                    "skill_name": {"type": "keyword"},
                    "skill_origin": {"type": "keyword"},
                    "model": {"type": "keyword"},
                    "doc_uid": {"type": "keyword"},
                    "doc_source": {"type": "keyword"},
                    "index": {"type": "keyword"},
                    "file_type": {"type": "keyword"},
                    "actor_type": {"type": "keyword"},  # "human" | "system"
                    "service": {"type": "keyword"},  # e.g., agentic | knowledge-flow
                    "scope_type": {
                        "type": "keyword"
                    },  # "session" | "project" | "library"
                    "scope_id": {
                        "type": "keyword"
                    },  # session_id | project_id | library tag
                    "status": {
                        "type": "keyword"
                    },  # ok | error | timeout | filtered | cancelled
                    "http_status": {"type": "keyword"},  # "200".."599"
                    "error_code": {"type": "keyword"},  # e.g., rate_limit, jwt_invalid
                    "exception_type": {"type": "keyword"},  # e.g., TimeoutError
                    "route": {"type": "keyword"},
                    "method": {"type": "keyword"},
                    "team_id": {"type": "keyword"},
                    "agent_instance_id": {"type": "keyword"},
                    "template_agent_id": {"type": "keyword"},
                    "agent_instance_name": {"type": "keyword"},
                    "runtime_id": {"type": "keyword"},
                    "model_name": {"type": "keyword"},
                    "finish_reason": {"type": "keyword"},
                    "system_prompt_chars": {"type": "keyword"},
                    "template_id": {"type": "keyword"},
                    "source_runtime_id": {"type": "keyword"},
                }
            },
            "cost": {
                "properties": {
                    "tokens_prompt": {"type": "long"},
                    "tokens_completion": {"type": "long"},
                    "tokens_total": {"type": "long"},
                    "usd": {"type": "scaled_float", "scaling_factor": 10000},
                }
            },
            "quantities": {
                "properties": {
                    "bytes_in": {"type": "long"},
                    "bytes_out": {"type": "long"},
                    "chunks": {"type": "integer"},
                    "vectors": {"type": "integer"},
                    "input_tokens": {"type": "long"},
                    "output_tokens": {"type": "long"},
                    "cache_read_tokens": {"type": "long"},
                    "tool_count": {"type": "integer"},
                }
            },
            "labels": {"type": "keyword"},
            "source": {"type": "keyword"},
            "trace": {
                "properties": {
                    "trace_id": {"type": "keyword"},
                    "span_id": {"type": "keyword"},
                    "parent_span_id": {"type": "keyword"},
                }
            },
        },
    },
}


# ==============================================================================
# Store
# ==============================================================================
class OpenSearchKPIStore(BaseKPIStore):
    """
    OpenSearch-backed KPI store (writes + generic aggregated reads).
    - Auto-creates index with KPI_INDEX_MAPPING if missing.
    - Exposes `index_event`, `bulk_index`, and `query` (see `opensearch_kpi_query`).
    """

    def __init__(
        self,
        host: str,
        index: str,
        username: Optional[str] = None,
        password: Optional[str] = None,
        secure: bool = False,
        verify_certs: bool = False,
        *,
        provision_index: bool = True,
    ):
        self.index = index
        self.client = OpenSearch(
            host,
            http_auth=(username, password) if username else None,
            use_ssl=secure,
            verify_certs=verify_certs,
            ssl_show_warn=verify_certs,
            connection_class=RequestsHttpConnection,
        )
        if provision_index:
            self.ensure_ready()

    @classmethod
    def from_config(
        cls, config: OpenSearchStoreConfig, index: str, *, provision_index: bool = True
    ) -> OpenSearchKPIStore:
        return cls(
            host=config.host,
            username=config.username,
            password=config.password,
            secure=config.secure,
            verify_certs=config.verify_certs,
            index=index,
            provision_index=provision_index,
        )

    # -- setup -----------------------------------------------------------------
    def ensure_ready(self) -> None:
        try:
            if not self.client.indices.exists(index=self.index):
                self.client.indices.create(index=self.index, body=KPI_INDEX_MAPPING)
                logger.info("[OPENSEARCH][KPI] created index '%s'", self.index)
            else:
                logger.info("[OPENSEARCH][KPI] index '%s' already exists.", self.index)
                # Repair, then validate. An index created by an older version is
                # missing whatever KPI_INDEX_MAPPING gained since (CTRLP-12's
                # `dims.session_id`, OBSERV-02's `quantities.*_tokens`, and
                # whatever the next dim turns out to be) — all of them fields
                # `put_mapping` can add in place, none of them worth taking
                # startup down for. What remains fatal is the drift it cannot
                # repair. See `ensure_index_mapping`.
                ensure_index_mapping(self.client, self.index, KPI_INDEX_MAPPING)
        except OpenSearchException as e:
            logger.error("[OPENSEARCH][KPI] ensure_ready failed: %s", e)
            raise

    # -- writes ----------------------------------------------------------------
    def index_event(self, event: KPIEvent) -> None:
        try:
            self.client.index(index=self.index, body=event.to_doc())
        except OpenSearchException as e:
            logger.error("[OPENSEARCH][KPI] index_event failed: %s", e)
            raise

    def bulk_index(self, events: List[KPIEvent]) -> None:
        if not events:
            return
        actions: List[Dict[str, Any]] = []
        for ev in events:
            actions.append({"index": {"_index": self.index}})
            actions.append(ev.to_doc())
        try:
            resp = self.client.bulk(body=actions)
            if resp.get("errors"):
                logger.warning(
                    "[OPENSEARCH][KPI] bulk_index completed with partial errors."
                )
        except OpenSearchException as e:
            logger.error("[OPENSEARCH][KPI] bulk_index failed: %s", e)
            raise

    # -- erasure (RGPD) --------------------------------------------------------
    def anonymise_for_session(self, session_id: str) -> int:
        """Anonymise — not delete — every KPI row of one conversation (CTRLP-12 A3).

        RGPD default per RFC §3.3: KPI events are an analytics *aggregate*, not
        conversation content, so erasure severs the link to a person rather than
        dropping the rows. An OpenSearch `update_by_query` (the same primitive the
        vector store uses for `delete_by_query`) nulls the direct identifiers on
        the session's rows: `dims.session_id`, `dims.user_id`, `dims.exchange_id`
        and — for any generic session-scoped analytics row — `dims.scope_id`.
        Aggregate counts are untouched — the rows survive, now anonymous. Returns
        the number of rows anonymised.

        A session's rows are matched by `dims.session_id == session_id`, the dim
        every session-scoped KPI row actually carries (react/graph `phase_latency`
        and `tool_*` all set `dims.session_id`; see the runtime KPI emitters). A
        pure aggregate with no `session_id` (e.g. `llm.call_latency_ms` emitted
        under a system actor) carries no personal identifier and is correctly out
        of per-conversation scope. Idempotent: once `session_id` is nulled the row
        no longer matches, so a second erase updates zero.
        """
        body: Dict[str, Any] = {
            "query": {"bool": {"filter": [{"term": {"dims.session_id": session_id}}]}},
            "script": {
                "lang": "painless",
                "source": (
                    "if (ctx._source.dims != null) "
                    "{ for (f in params.fields) { ctx._source.dims.remove(f); } }"
                ),
                "params": {
                    "fields": ["session_id", "scope_id", "user_id", "exchange_id"]
                },
            },
        }
        try:
            resp = self.client.update_by_query(
                index=self.index,
                body=body,
                params={"conflicts": "proceed", "refresh": "true"},
            )
            if (
                resp.get("version_conflicts")
                or resp.get("timed_out")
                or resp.get("failures")
            ):
                raise RuntimeError("OpenSearch KPI erasure incomplete")
            updated = int(resp.get("updated", 0))
            logger.info(
                "[OPENSEARCH][KPI] anonymised %s row(s) for session_id=%s",
                updated,
                session_id,
            )
            return updated
        except NotFoundError as e:
            if e.error == "index_not_found_exception":
                return 0
            raise
        except OpenSearchException as e:
            logger.error("[OPENSEARCH][KPI] anonymise_for_session failed: %s", e)
            raise

    # -- reads -----------------------------------------------------------------
    def query(self, q: KPIQuery) -> KPIQueryResult:
        rows: list[KPIRow] = []
        after = None
        while True:
            response = self.client.search(index=self.index, body=search_body(q, after))
            if response.get("timed_out") or response.get("_shards", {}).get("failed"):
                raise OpenSearchException("KPI search returned incomplete results")
            page, after = parse(q, response)
            rows.extend(page)
            if after is None:
                return KPIQueryResult(rows=rows)
