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

"""The engine-neutral KPI read contract: filter, group, aggregate.

Every KPI store answers the same `KPIQuery`, so the dashboards never see a
store's own query language. Field names are KPI document paths
(`dims.user_id`, `quantities.input_tokens`, `@timestamp`), checked by pattern
because a SQL store interpolates them; values are always bound parameters.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    Field,
    StringConstraints,
    model_validator,
)

TIMESTAMP = "@timestamp"

KPIField = Annotated[
    str,
    StringConstraints(
        pattern=r"^(@timestamp|(metric|dims|quantities|cost)\.[a-z][a-z0-9_]*)$"
    ),
]
Alias = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]*$")]
TimeUnit = Literal["second", "minute", "hour", "day", "week", "month"]
AggOp = Literal[
    "count", "sum", "min", "max", "distinct", "sum_daily_distinct", "p95", "latest"
]
KeyValue = str | datetime | None
AggValue = float | str | datetime | None


class KPIFilter(BaseModel):
    """A condition on one field, or a boolean group of filters.

    A leaf names `field` and exactly one test: `values` (equals one of them; an
    empty list matches nothing), `exists`, `prefix`, or a `gte`/`lt`/`lte` range
    on `@timestamp`. A group names no field: every filter of `all`, at least
    one of `any`, none of `none`. An empty group matches every event.
    """

    field: KPIField | None = None
    values: list[str] | None = None
    exists: Literal[True] | None = None
    prefix: str | None = None
    gte: AwareDatetime | None = None
    lt: AwareDatetime | None = None
    lte: AwareDatetime | None = None
    all: list[KPIFilter] = Field(default_factory=list)
    any: list[KPIFilter] = Field(default_factory=list)
    none: list[KPIFilter] = Field(default_factory=list)

    @property
    def is_range(self) -> bool:
        return any(bound is not None for bound in (self.gte, self.lt, self.lte))

    @model_validator(mode="after")
    def _one_test(self) -> KPIFilter:
        tests = [self.values is not None, bool(self.exists), self.prefix is not None]
        tests.append(self.is_range)
        group = bool(self.all or self.any or self.none)
        if self.field is None:
            if any(tests):
                raise ValueError("a filter test needs a field")
            return self
        if group or sum(tests) != 1:
            raise ValueError("a field filter needs exactly one test, and no group")
        if self.is_range and self.field != TIMESTAMP:
            raise ValueError("ranges apply to @timestamp only")
        return self


class TimeBucket(BaseModel):
    """Calendar buckets of `@timestamp` in `tz`; weeks start on Monday."""

    unit: TimeUnit
    tz: str = "UTC"


class GroupKey(BaseModel):
    """Group by a field (events without it are left out unless `missing` names
    their group) or by a time bucket, keyed `@timestamp` in the row."""

    field: KPIField | None = None
    bucket: TimeBucket | None = None
    missing: str | None = None

    @model_validator(mode="after")
    def _field_or_bucket(self) -> GroupKey:
        if (self.field is None) == (self.bucket is None):
            raise ValueError("group by a field or by a time bucket")
        if self.bucket is not None and self.missing is not None:
            raise ValueError("a time bucket has no missing group")
        return self

    @property
    def name(self) -> str:
        return self.field or TIMESTAMP


class KPIAgg(BaseModel):
    """One value per group: `count` of events, `sum`/`min`/`max`, `distinct`
    values, `p95`, or the `latest` value of `field`, over the events matching
    `where` when given. `min`/`max` of `@timestamp` are datetimes.
    With `local_day_tz`, distinct timestamps count local dates.
    `sum_daily_distinct` sums distinct field values counted per local date."""

    alias: Alias
    op: AggOp
    field: KPIField | None = None
    where: KPIFilter | None = None
    local_day_tz: str | None = None

    @model_validator(mode="after")
    def _field_matches_op(self) -> KPIAgg:
        if (self.op == "count") != (self.field is None):
            raise ValueError("count takes no field; every other op needs one")
        if self.op == "sum_daily_distinct":
            if self.local_day_tz is None:
                raise ValueError("sum_daily_distinct needs local_day_tz")
        elif self.local_day_tz is not None and (
            self.op != "distinct" or self.field != TIMESTAMP
        ):
            raise ValueError("local_day_tz applies to distinct @timestamp only")
        return self


class KPIOrder(BaseModel):
    """`count`, `key` (the group value) or an aggregate alias."""

    by: str = "count"
    desc: bool = True


class KPIQuery(BaseModel):
    """Events matching `where`, grouped by `group_by`, aggregated by `select`.

    With `limit`, the query keeps the first `limit` groups of a single field key
    in `order_by` order (by count when empty). Without it, it returns every group.
    Empty time buckets are not returned.
    """

    where: KPIFilter = Field(default_factory=KPIFilter)
    group_by: list[GroupKey] = Field(default_factory=list)
    select: list[KPIAgg] = Field(default_factory=list)
    order_by: list[KPIOrder] = Field(default_factory=list)
    limit: int | None = Field(default=None, ge=1, le=10000)

    @model_validator(mode="after")
    def _consistent(self) -> KPIQuery:
        aliases = [agg.alias for agg in self.select]
        if len(set(aliases)) != len(aliases):
            raise ValueError("aggregate aliases must be unique")
        if self.limit is not None:
            if len(self.group_by) != 1 or self.group_by[0].field is None:
                raise ValueError("limit needs exactly one field group key")
        elif self.order_by:
            raise ValueError("order_by needs a limit")
        ordered = {o.by for o in self.order_by}
        unknown = ordered - {"count", "key", *aliases}
        if unknown:
            raise ValueError(f"cannot order by {sorted(unknown)}")
        if any(
            a.op in ("latest", "p95", "sum_daily_distinct")
            for a in self.select
            if a.alias in ordered
        ):
            raise ValueError("cannot order by latest, p95 or sum_daily_distinct")
        return self


class KPIRow(BaseModel):
    """One group: its key values by field name, its event count, its aggregates."""

    key: dict[str, KeyValue] = Field(default_factory=dict)
    count: int
    values: dict[str, AggValue] = Field(default_factory=dict)

    def number(self, alias: str) -> float:
        """A count, sum or distinct aggregate; 0 when it holds no number."""
        value = self.values.get(alias)
        return float(value) if isinstance(value, int | float) else 0.0

    def text(self, name: str) -> str | None:
        """A key or `latest` value as text, None when absent."""
        value = self.key[name] if name in self.key else self.values.get(name)
        return None if value is None else str(value)


class KPIQueryResult(BaseModel):
    rows: list[KPIRow] = Field(default_factory=list)


# Short builders, so a query reads as the filter it expresses.


def all_of(*filters: KPIFilter) -> KPIFilter:
    return KPIFilter(all=list(filters))


def any_of(*filters: KPIFilter) -> KPIFilter:
    return KPIFilter(any=list(filters))


def none_of(*filters: KPIFilter) -> KPIFilter:
    return KPIFilter(none=list(filters))


def eq(field: str, *values: str) -> KPIFilter:
    return KPIFilter(field=field, values=list(values))


def exists(field: str) -> KPIFilter:
    return KPIFilter(field=field, exists=True)


def prefix(field: str, value: str) -> KPIFilter:
    return KPIFilter(field=field, prefix=value)


def between(
    gte: datetime | None = None,
    *,
    lt: datetime | None = None,
    lte: datetime | None = None,
) -> KPIFilter:
    return KPIFilter(field=TIMESTAMP, gte=gte, lt=lt, lte=lte)
