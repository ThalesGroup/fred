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

"""`KPIQuery` to an OpenSearch search body, and its response back to rows.

A `limit` query is a `terms` aggregation; any other grouped query is a
`composite` aggregation the store pages through, so every group comes back.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from fred_core.kpi.kpi_reader_structures import (
    TIMESTAMP,
    AggValue,
    GroupKey,
    KeyValue,
    KPIAgg,
    KPIFilter,
    KPIOrder,
    KPIQuery,
    KPIRow,
)

GROUPS = "groups"
COMPOSITE_PAGE = 1000
# Precision up to which OpenSearch counts distinct values exactly.
CARDINALITY_PRECISION = 40000
_LOCAL_DAY_SCRIPT = (
    "doc['@timestamp'].value.withZoneSameInstant(ZoneId.of(params.tz))"
    ".toLocalDate().toString()"
)
_CALENDAR_INTERVALS = {
    "second": "1s",
    "minute": "1m",
    "hour": "1h",
    "day": "1d",
    "week": "1w",
    "month": "1M",
}


def to_filter(f: KPIFilter) -> dict[str, Any]:
    if f.field is None:
        clause: dict[str, Any] = {}
        if f.all:
            clause["filter"] = [to_filter(child) for child in f.all]
        if f.any:
            clause["should"] = [to_filter(child) for child in f.any]
            clause["minimum_should_match"] = 1
        if f.none:
            clause["must_not"] = [to_filter(child) for child in f.none]
        return {"bool": clause}
    if f.values is not None:
        return {"terms": {f.field: f.values}}
    if f.exists:
        return {"exists": {"field": f.field}}
    if f.prefix is not None:
        return {"prefix": {f.field: f.prefix}}
    bounds = {"gte": f.gte, "lt": f.lt, "lte": f.lte}
    return {
        "range": {
            f.field: {op: at.isoformat() for op, at in bounds.items() if at is not None}
        }
    }


def _metric(agg: KPIAgg) -> dict[str, Any] | None:
    field = agg.field
    if agg.op in ("sum", "min", "max"):
        return {agg.op: {"field": field}}
    if agg.op in ("distinct", "sum_daily_distinct"):
        cardinality: dict[str, Any] = {
            "field": field,
            "precision_threshold": CARDINALITY_PRECISION,
        }
        if agg.op == "sum_daily_distinct":
            return {
                "date_histogram": {
                    "field": TIMESTAMP,
                    "calendar_interval": "1d",
                    "time_zone": agg.local_day_tz,
                    "min_doc_count": 1,
                },
                "aggs": {"distinct_values": {"cardinality": cardinality}},
            }
        if agg.local_day_tz is not None:
            return {
                "cardinality": {
                    "script": {
                        "source": _LOCAL_DAY_SCRIPT,
                        "lang": "painless",
                        "params": {"tz": agg.local_day_tz},
                    },
                }
            }
        return {"cardinality": cardinality}
    if agg.op == "p95":
        return {"percentiles": {"field": field, "percents": [95]}}
    if agg.op == "latest":
        return {
            "top_hits": {
                "size": 1,
                "sort": [{TIMESTAMP: {"order": "desc"}}],
                "_source": {"includes": [field]},
            }
        }
    return None  # count: the bucket's own doc_count


def _aggs(select: list[KPIAgg]) -> dict[str, Any]:
    aggs: dict[str, Any] = {}
    for agg in select:
        metric = _metric(agg)
        if agg.where is not None:
            aggs[agg.alias] = {"filter": to_filter(agg.where)}
            if metric is not None:
                aggs[agg.alias]["aggs"] = {"v": metric}
        elif metric is not None:
            aggs[agg.alias] = metric
    return aggs


def _order(order: KPIOrder, select: list[KPIAgg]) -> dict[str, str]:
    direction = "desc" if order.desc else "asc"
    if order.by in ("count", "key"):
        return {f"_{order.by}": direction}
    agg = next(a for a in select if a.alias == order.by)
    if agg.where is None:
        return {agg.alias: direction}
    return {f"{agg.alias}>{'_count' if agg.op == 'count' else 'v'}": direction}


def _source(key: GroupKey) -> dict[str, Any]:
    if key.bucket is not None:
        return {
            "date_histogram": {
                "field": TIMESTAMP,
                "calendar_interval": _CALENDAR_INTERVALS[key.bucket.unit],
                "time_zone": key.bucket.tz,
            }
        }
    return {"terms": {"field": key.field, "missing_bucket": key.missing is not None}}


def search_body(q: KPIQuery, after: dict[str, Any] | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {
        "size": 0,
        "track_total_hits": not q.group_by,
        "query": to_filter(q.where),
    }
    aggs = _aggs(q.select)
    if not q.group_by:
        if aggs:
            body["aggs"] = aggs
        return body
    if q.limit is not None:
        key = q.group_by[0]
        terms: dict[str, Any] = {
            "field": key.field,
            "size": q.limit,
            "order": [_order(o, q.select) for o in q.order_by] or [{"_count": "desc"}],
        }
        if key.missing is not None:
            terms["missing"] = key.missing
        group: dict[str, Any] = {"terms": terms}
    else:
        composite: dict[str, Any] = {
            "size": COMPOSITE_PAGE,
            "sources": [{f"k{i}": _source(k)} for i, k in enumerate(q.group_by)],
        }
        if after is not None:
            composite["after"] = after
        group = {"composite": composite}
    if aggs:
        group["aggs"] = aggs
    body["aggs"] = {GROUPS: group}
    return body


def _instant(millis: Any, tz: str = "UTC") -> datetime | None:
    if millis is None:
        return None
    return datetime.fromtimestamp(float(millis) / 1000, tz=timezone.utc).astimezone(
        ZoneInfo(tz)
    )


def _dig(source: dict[str, Any], path: str) -> Any:
    value: Any = source
    for part in path.split("."):
        value = value.get(part) if isinstance(value, dict) else None
    return value


def _value(agg: KPIAgg, node: dict[str, Any]) -> AggValue:
    if agg.where is not None:
        node = node.get(agg.alias, {})
        if agg.op == "count":
            return float(node.get("doc_count", 0))
        result = node.get("v", {})
    else:
        result = node.get(agg.alias, {})
    if agg.op == "p95":
        return result.get("values", {}).get("95.0")
    if agg.op == "sum_daily_distinct":
        return sum(
            (
                float(bucket["distinct_values"]["value"])
                for bucket in result.get("buckets", [])
            ),
            0.0,
        )
    if agg.op == "latest":
        hits = result.get("hits", {}).get("hits", [])
        found = _dig(hits[0].get("_source", {}), agg.field or "") if hits else None
        return None if found is None else str(found)
    value = result.get("value")
    if agg.field == TIMESTAMP and agg.op in ("min", "max"):
        return _instant(value)
    if value is None:
        return 0.0 if agg.op in ("sum", "distinct") else None
    return float(value)


def _row(
    q: KPIQuery, key: dict[str, KeyValue], node: dict[str, Any], count: int
) -> KPIRow:
    return KPIRow(
        key=key, count=count, values={a.alias: _value(a, node) for a in q.select}
    )


def _composite_key(q: KPIQuery, raw: dict[str, Any]) -> dict[str, KeyValue]:
    key: dict[str, KeyValue] = {}
    for i, group in enumerate(q.group_by):
        value = raw.get(f"k{i}")
        if group.bucket is not None:
            key[group.name] = _instant(value, group.bucket.tz)
        else:
            key[group.name] = group.missing if value is None else str(value)
    return key


def parse(q: KPIQuery, response: dict[str, Any]) -> tuple[list[KPIRow], Any]:
    """Rows of one response, and the composite `after_key` to fetch the next page."""
    aggregations = response.get("aggregations", {})
    if not q.group_by:
        total = int(response.get("hits", {}).get("total", {}).get("value", 0))
        return [_row(q, {}, aggregations, total)], None
    groups = aggregations.get(GROUPS, {})
    buckets = groups.get("buckets", [])
    if q.limit is not None:
        name = q.group_by[0].name
        rows = [_row(q, {name: str(b["key"])}, b, int(b["doc_count"])) for b in buckets]
        return rows, None
    rows = [
        _row(q, _composite_key(q, b["key"]), b, int(b["doc_count"])) for b in buckets
    ]
    more = len(buckets) == COMPOSITE_PAGE
    return rows, groups.get("after_key") if more else None
