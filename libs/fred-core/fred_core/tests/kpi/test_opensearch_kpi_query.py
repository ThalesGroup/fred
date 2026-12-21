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

"""`KPIQuery` → OpenSearch body, response → rows, and the store's paging."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIOrder,
    KPIQuery,
    TimeBucket,
    all_of,
    any_of,
    between,
    eq,
    exists,
    none_of,
    prefix,
)
from fred_core.kpi.opensearch_kpi_query import (
    COMPOSITE_PAGE,
    parse,
    search_body,
    to_filter,
)
from fred_core.kpi.opensearch_kpi_store import OpenSearchKPIStore
from opensearchpy import OpenSearchException

SINCE = datetime(2026, 10, 1, tzinfo=timezone.utc)
UNTIL = datetime(2026, 10, 8, tzinfo=timezone.utc)
TURNS = eq("metric.name", "agent.turn_completed")


def test_filter_tree_translates_to_bool_clauses() -> None:
    tree = all_of(
        between(SINCE, lt=UNTIL),
        any_of(TURNS, exists("dims.agent_instance_name")),
        none_of(prefix("dims.team_id", "personal-")),
    )
    assert to_filter(tree) == {
        "bool": {
            "filter": [
                {
                    "range": {
                        "@timestamp": {
                            "gte": SINCE.isoformat(),
                            "lt": UNTIL.isoformat(),
                        }
                    }
                },
                {
                    "bool": {
                        "should": [
                            {"terms": {"metric.name": ["agent.turn_completed"]}},
                            {"exists": {"field": "dims.agent_instance_name"}},
                        ],
                        "minimum_should_match": 1,
                    }
                },
                {"bool": {"must_not": [{"prefix": {"dims.team_id": "personal-"}}]}},
            ]
        }
    }


def test_empty_values_stay_an_empty_terms_clause_matching_nothing() -> None:
    assert to_filter(eq("dims.user_id")) == {"terms": {"dims.user_id": []}}


def test_ungrouped_query_reads_total_hits_and_metrics() -> None:
    q = KPIQuery(
        where=TURNS,
        select=[
            KPIAgg(alias="input", op="sum", field="quantities.input_tokens"),
            KPIAgg(alias="users", op="distinct", field="dims.user_id"),
            KPIAgg(alias="errors", op="count", where=eq("dims.status", "error")),
            KPIAgg(alias="p95_ms", op="p95", field="metric.value"),
            KPIAgg(alias="first", op="min", field="@timestamp"),
            KPIAgg(alias="worst", op="max", field="metric.value"),
        ],
    )
    body = search_body(q)
    assert body["size"] == 0 and body["track_total_hits"] is True
    assert body["aggs"]["users"]["cardinality"]["field"] == "dims.user_id"
    assert body["aggs"]["errors"] == {"filter": {"terms": {"dims.status": ["error"]}}}
    assert body["aggs"]["p95_ms"] == {
        "percentiles": {"field": "metric.value", "percents": [95]}
    }

    rows, after = parse(
        q,
        {
            "hits": {"total": {"value": 12}},
            "aggregations": {
                "input": {"value": 300.0},
                "users": {"value": 4},
                "errors": {"doc_count": 2},
                "p95_ms": {"values": {"95.0": 870.5}},
                "first": {"value": SINCE.timestamp() * 1000},
                "worst": {"value": None},
            },
        },
    )
    assert after is None
    assert rows[0].count == 12
    assert rows[0].values == {
        "input": 300.0,
        "users": 4.0,
        "errors": 2.0,
        "p95_ms": 870.5,
        "first": SINCE,
        "worst": None,
    }


def test_empty_sum_and_distinct_read_as_zero() -> None:
    q = KPIQuery(
        select=[
            KPIAgg(alias="input", op="sum", field="quantities.input_tokens"),
            KPIAgg(alias="users", op="distinct", field="dims.user_id"),
        ]
    )
    rows, _ = parse(q, {"hits": {"total": {"value": 0}}, "aggregations": {}})
    assert rows[0].values == {"input": 0.0, "users": 0.0}


def test_limited_query_is_an_ordered_terms_agg_with_conditional_metrics() -> None:
    q = KPIQuery(
        where=TURNS,
        group_by=[GroupKey(field="dims.agent_instance_id", missing="__none__")],
        select=[
            KPIAgg(alias="users", op="distinct", field="dims.user_id"),
            KPIAgg(
                alias="cost",
                op="sum",
                field="cost.usd",
                where=exists("cost.usd"),
            ),
            KPIAgg(alias="name", op="latest", field="dims.agent_instance_name"),
        ],
        order_by=[
            KPIOrder(by="cost"),
            KPIOrder(by="users"),
            KPIOrder(by="key", desc=False),
        ],
        limit=10,
    )
    group = search_body(q)["aggs"]["groups"]
    assert group["terms"] == {
        "field": "dims.agent_instance_id",
        "size": 10,
        "order": [{"cost>v": "desc"}, {"users": "desc"}, {"_key": "asc"}],
        "missing": "__none__",
    }
    assert group["aggs"]["cost"]["aggs"] == {"v": {"sum": {"field": "cost.usd"}}}
    assert group["aggs"]["name"]["top_hits"]["_source"] == {
        "includes": ["dims.agent_instance_name"]
    }

    rows, after = parse(
        q,
        {
            "aggregations": {
                "groups": {
                    "buckets": [
                        {
                            "key": "a1",
                            "doc_count": 5,
                            "users": {"value": 2},
                            "cost": {"doc_count": 1, "v": {"value": 0.5}},
                            "name": {
                                "hits": {
                                    "hits": [
                                        {
                                            "_source": {
                                                "dims": {"agent_instance_name": "Bob"}
                                            }
                                        }
                                    ]
                                }
                            },
                        },
                        {"key": "a2", "doc_count": 1},
                    ]
                }
            }
        },
    )
    assert after is None
    assert rows[0].key == {"dims.agent_instance_id": "a1"}
    assert rows[0].values == {"users": 2.0, "cost": 0.5, "name": "Bob"}
    assert rows[1].values == {"users": 0.0, "cost": 0.0, "name": None}


def test_default_order_is_by_count_and_count_where_orders_by_its_doc_count() -> None:
    by_user = [GroupKey(field="dims.user_id")]
    assert search_body(KPIQuery(group_by=by_user, limit=3))["aggs"]["groups"]["terms"][
        "order"
    ] == [{"_count": "desc"}]
    q = KPIQuery(
        group_by=by_user,
        select=[KPIAgg(alias="turns", op="count", where=TURNS)],
        order_by=[KPIOrder(by="turns")],
        limit=3,
    )
    assert search_body(q)["aggs"]["groups"]["terms"]["order"] == [
        {"turns>_count": "desc"}
    ]


def test_unlimited_query_is_a_composite_over_fields_and_buckets() -> None:
    q = KPIQuery(
        group_by=[
            GroupKey(bucket=TimeBucket(unit="month", tz="Europe/Paris")),
            GroupKey(field="dims.model_name", missing=""),
            GroupKey(field="dims.user_id"),
        ]
    )
    composite = search_body(q, after={"k0": 1})["aggs"]["groups"]["composite"]
    assert composite == {
        "size": COMPOSITE_PAGE,
        "sources": [
            {
                "k0": {
                    "date_histogram": {
                        "field": "@timestamp",
                        "calendar_interval": "1M",
                        "time_zone": "Europe/Paris",
                    }
                }
            },
            {"k1": {"terms": {"field": "dims.model_name", "missing_bucket": True}}},
            {"k2": {"terms": {"field": "dims.user_id", "missing_bucket": False}}},
        ],
        "after": {"k0": 1},
    }

    paris_october = datetime(2026, 10, 1, tzinfo=ZoneInfo("Europe/Paris"))
    rows, after = parse(
        q,
        {
            "aggregations": {
                "groups": {
                    "after_key": {"k0": 2},
                    "buckets": [
                        {
                            "key": {
                                "k0": paris_october.timestamp() * 1000,
                                "k1": None,
                                "k2": "alice",
                            },
                            "doc_count": 3,
                        }
                    ],
                }
            }
        },
    )
    assert after is None  # a short page is the last one
    assert rows[0].key == {
        "@timestamp": paris_october,
        "dims.model_name": "",
        "dims.user_id": "alice",
    }
    bucket = rows[0].key["@timestamp"]
    assert isinstance(bucket, datetime)
    assert bucket.utcoffset() == paris_october.utcoffset()
    assert rows[0].count == 3


class _PagingClient:
    """Serves composite pages in order and records each request's `after`."""

    def __init__(self, pages: list[list[str]]) -> None:
        self.pages = pages
        self.afters: list[Any] = []

    def search(self, *, index: str, body: dict[str, Any]) -> dict[str, Any]:
        assert index == "kpi"
        composite = body["aggs"]["groups"]["composite"]
        self.afters.append(composite.get("after"))
        users = self.pages[len(self.afters) - 1]
        return {
            "aggregations": {
                "groups": {
                    "after_key": {"k0": users[-1]} if users else None,
                    "buckets": [{"key": {"k0": u}, "doc_count": 1} for u in users],
                }
            }
        }


def test_store_pages_a_composite_query_until_the_last_page() -> None:
    full = [f"u{i}" for i in range(COMPOSITE_PAGE)]
    client = _PagingClient([full, ["last"]])
    store = cast(OpenSearchKPIStore, object.__new__(OpenSearchKPIStore))
    store.client = cast(Any, client)
    store.index = "kpi"

    result = store.query(KPIQuery(group_by=[GroupKey(field="dims.user_id")]))

    assert client.afters == [None, {"k0": full[-1]}]
    assert len(result.rows) == COMPOSITE_PAGE + 1
    assert result.rows[-1].key == {"dims.user_id": "last"}


@pytest.mark.parametrize("partial", [{"timed_out": True}, {"_shards": {"failed": 1}}])
def test_store_rejects_an_incomplete_search_page(partial) -> None:
    class IncompletePage(_PagingClient):
        def search(self, **kwargs):
            return {**super().search(**kwargs), **partial}

    client = IncompletePage([[f"u{i}" for i in range(COMPOSITE_PAGE)]])
    store = cast(OpenSearchKPIStore, object.__new__(OpenSearchKPIStore))
    store.client = cast(Any, client)
    store.index = "kpi"

    with pytest.raises(OpenSearchException, match="incomplete results"):
        store.query(KPIQuery(group_by=[GroupKey(field="dims.user_id")]))
