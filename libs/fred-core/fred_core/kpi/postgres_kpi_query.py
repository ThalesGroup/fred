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

"""`KPIQuery` to one SQL statement over `kpi_events`, and its rows back.

Built with SQLAlchemy expressions: values are bound parameters and a field
path is a JSON path argument, never SQL text. Unlike OpenSearch, `distinct`
and `p95` are exact.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Unpack
from zoneinfo import ZoneInfo

from sqlalchemy import (
    ColumnElement,
    Date,
    Float,
    Select,
    Text,
    and_,
    distinct,
    func,
    not_,
    or_,
    select,
    true,
    tuple_,
    type_coerce,
)
from sqlalchemy.dialects.postgresql import ARRAY, aggregate_order_by

from fred_core.kpi.kpi_event_models import KpiEventRow
from fred_core.kpi.kpi_reader_structures import (
    TIMESTAMP,
    AggValue,
    KeyValue,
    KPIAgg,
    KPIFilter,
    KPIOrder,
    KPIQuery,
    KPIRow,
)

_T = KpiEventRow.__table__.c
_COLUMNS: dict[str, ColumnElement[Any]] = {
    TIMESTAMP: _T.occurred_at,
    "metric.name": _T.metric_name,
    "dims.user_id": _T.user_id,
    "dims.team_id": _T.team_id,
    "dims.session_id": _T.session_id,
}


def field(path: str) -> ColumnElement[Any]:
    """The column of a promoted field, else the event's JSON value as text."""
    column = _COLUMNS.get(path)
    if column is not None:
        return column
    return _T.event[tuple(path.split("."))].astext


def _number(path: str) -> ColumnElement[Any]:
    return field(path).cast(Float)


def to_where(f: KPIFilter) -> ColumnElement[bool]:
    if f.field is None:
        clauses = [to_where(child) for child in f.all]
        if f.any:
            clauses.append(or_(*(to_where(child) for child in f.any)))
        if f.none:
            clauses.append(not_(or_(*(to_where(child) for child in f.none))))
        return and_(true(), *clauses)
    column = field(f.field)
    if f.values is not None:
        return column.in_(f.values)
    if f.exists:
        return column.is_not(None)
    if f.prefix is not None:
        return column.startswith(f.prefix, autoescape=True)
    bounds = [
        column >= f.gte if f.gte is not None else None,
        column < f.lt if f.lt is not None else None,
        column <= f.lte if f.lte is not None else None,
    ]
    return and_(*(bound for bound in bounds if bound is not None))


def _aggregate(agg: KPIAgg) -> ColumnElement[Any]:
    path = agg.field or ""
    if agg.op == "count":
        expression: Any = func.count()
    elif agg.op == "sum":
        expression = func.sum(_number(path))
    elif agg.op in ("min", "max"):
        column = field(path) if path == TIMESTAMP else _number(path)
        expression = getattr(func, agg.op)(column)
    elif agg.op == "distinct":
        column = field(path)
        if agg.local_day_tz is not None:
            column = func.timezone(agg.local_day_tz, column).cast(Date)
        expression = func.count(distinct(column))
    elif agg.op == "sum_daily_distinct":
        column = field(path)
        day = func.timezone(agg.local_day_tz, _T.occurred_at).cast(Date)
        expression = func.count(distinct(tuple_(column, day))).filter(
            column.is_not(None)
        )
    elif agg.op == "p95":
        expression = func.percentile_cont(0.95).within_group(_number(path))
    else:  # latest: the value on the most recent event, absent or not
        expression = func.array_agg(
            aggregate_order_by(field(path), _T.occurred_at.desc())
        )
    if agg.where is not None:
        expression = expression.filter(to_where(agg.where))
    if agg.op == "sum":
        return func.coalesce(expression, 0.0)
    if agg.op == "latest":
        return type_coerce(expression, ARRAY(Text))[1]
    return expression


def _keys(q: KPIQuery) -> list[ColumnElement[Any]]:
    keys: list[ColumnElement[Any]] = []
    for key in q.group_by:
        if key.bucket is not None:
            unit, tz = key.bucket.unit, key.bucket.tz
            start = func.date_trunc(unit, _T.occurred_at, tz)
            # At a fractional offset change, re-align to the previous valid hour.
            keys.append(func.date_trunc(unit, start, tz) if unit == "hour" else start)
        elif key.missing is not None:
            keys.append(func.coalesce(field(key.name), key.missing))
        else:
            keys.append(field(key.name))
    return keys


def statement(q: KPIQuery) -> Select[Unpack[tuple[Any, ...]]]:
    # Group and order by the selected expressions themselves: each parameter
    # (zone, JSON path) is then bound once, so PostgreSQL sees one expression.
    keys = [k.label(f"k{i}") for i, k in enumerate(_keys(q))]
    count = func.count().label("n")
    values = {a.alias: _aggregate(a).label(f"v_{a.alias}") for a in q.select}
    stmt = select(*keys, count, *values.values()).where(to_where(q.where))
    # A group key without `missing` leaves out the events lacking it.
    stmt = stmt.where(
        *(
            field(k.name).is_not(None)
            for k in q.group_by
            if k.field is not None and k.missing is None
        )
    )
    if not keys:
        return stmt
    stmt = stmt.group_by(*keys)
    if q.limit is None:
        return stmt.order_by(*keys)
    targets: dict[str, Any] = {"count": count, "key": keys[0], **values}
    order = [
        targets[o.by].desc() if o.desc else targets[o.by].asc()
        for o in q.order_by or [KPIOrder()]
    ]
    return stmt.order_by(*order, keys[0].asc()).limit(q.limit)


def _key(value: Any, tz: str | None) -> KeyValue:
    if isinstance(value, datetime):
        return value.astimezone(ZoneInfo(tz or "UTC"))
    return None if value is None else str(value)


def _value(agg: KPIAgg, value: Any) -> AggValue:
    if value is None or agg.op == "latest":
        return value
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc)
    return float(value)


def to_row(q: KPIQuery, record: Any) -> KPIRow:
    mapping = record._mapping
    return KPIRow(
        key={
            k.name: _key(mapping[f"k{i}"], k.bucket.tz if k.bucket else None)
            for i, k in enumerate(q.group_by)
        },
        count=int(mapping["n"]),
        values={a.alias: _value(a, mapping[f"v_{a.alias}"]) for a in q.select},
    )
