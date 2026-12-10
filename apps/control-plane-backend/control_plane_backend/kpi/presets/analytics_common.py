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

"""Query pieces shared by the analytics section presets.

Each section answers for the selected period and the previous one of the same
length: `read_periods` runs one neutral KPI query per period, concurrently.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from fred_core.kpi import estimate_green_cost, usd_to_eur
from fred_core.kpi.base_kpi_store import BaseKPIStore
from fred_core.kpi.kpi_reader_structures import (
    KPIAgg,
    KPIFilter,
    KPIQuery,
    KPIRow,
    all_of,
    between,
    eq,
    exists,
    none_of,
    prefix,
)
from pydantic import BaseModel

from control_plane_backend.kpi.counted_days import ALL_DAYS, CountedDays
from control_plane_backend.kpi.presets.common import (
    BY_MODEL,
    TOKEN_SUMS,
    UNMODELED,
    read,
)

TURN_ERROR_METRIC = "agent.turn_error_total"
SESSION_CREATED_METRIC = "session.created_total"
API_REQUEST_METRIC = "api.request_latency_ms"
AGENT_CREATED_METRIC = "agent.created_total"
DOCUMENT_CREATED_METRIC = "document.created_total"
RAG_SEARCH_METRIC = "rag.search_latency_ms"

SESSION_EVENTS = eq("metric.name", SESSION_CREATED_METRIC)
VISIT_EVENTS = all_of(
    eq("metric.name", API_REQUEST_METRIC), eq("dims.actor_type", "human")
)
# Events of a shared team: a personal space is no team.
TEAM_SPACE_EVENTS = all_of(
    exists("dims.team_id"),
    none_of(prefix("dims.team_id", "personal-"), eq("dims.team_id", "")),
)
Period = Literal["current", "previous"]
PERIODS: tuple[Period, Period] = ("current", "previous")


class PeriodValue(BaseModel):
    """One indicator for the period and for the previous one. None = no data."""

    current: float | None = None
    previous: float | None = None


class BucketPoint(BaseModel):
    """One calendar bucket: its ISO start in the request time zone, and a value per series."""

    start: str
    values: dict[str, float]


@dataclass(frozen=True)
class Windows:
    since: datetime
    until: datetime
    previous_since: datetime
    # Local days left out of every search and per-day denominator.
    days: CountedDays = ALL_DAYS

    @classmethod
    def of(
        cls, since: datetime, until: datetime, days: CountedDays = ALL_DAYS
    ) -> "Windows":
        return cls(
            since=since,
            until=until,
            previous_since=since - (until - since),
            days=days,
        )

    def bounds(self, period: Period) -> tuple[datetime, datetime]:
        if period == "current":
            return self.since, self.until
        return self.previous_since, self.since


def window(windows: Windows, period: Period) -> KPIFilter:
    """The events of one period, [start, end), excluded days left out."""
    start, end = windows.bounds(period)
    return all_of(between(start, lt=end), *windows.days.where(start, end))


async def read_periods(
    store: BaseKPIStore, windows: Windows, query: KPIQuery
) -> tuple[list[KPIRow], list[KPIRow]]:
    """The rows of `query` over the current and the previous period."""
    current, previous = await asyncio.gather(
        *(
            read(
                store,
                query.model_copy(
                    update={"where": all_of(window(windows, p), query.where)}
                ),
            )
            for p in PERIODS
        )
    )
    return current.rows, previous.rows


def total(rows: Sequence[KPIRow]) -> KPIRow:
    """The single row of an ungrouped query (a fake store may return none)."""
    return rows[0] if rows else KPIRow(count=0)


def both(
    rows: tuple[list[KPIRow], list[KPIRow]],
    value: Callable[[list[KPIRow]], float | None],
) -> PeriodValue:
    return PeriodValue(current=value(rows[0]), previous=value(rows[1]))


def ratio(numerator: PeriodValue, denominator: PeriodValue) -> PeriodValue:
    def one(n: float | None, d: float | None) -> float | None:
        return n / d if n is not None and d else None

    return PeriodValue(
        current=one(numerator.current, denominator.current),
        previous=one(numerator.previous, denominator.previous),
    )


# --- Token cost --------------------------------------------------------------


@dataclass
class TokenTotals:
    input_tokens: float = 0.0
    output_tokens: float = 0.0
    cached_input_tokens: float = 0.0
    cost_eur: float = 0.0
    co2e_grams: float = 0.0
    kwh: float = 0.0

    def add(self, other: "TokenTotals") -> None:
        self.input_tokens += other.input_tokens
        self.output_tokens += other.output_tokens
        self.cached_input_tokens += other.cached_input_tokens
        self.cost_eur += other.cost_eur
        self.co2e_grams += other.co2e_grams
        self.kwh += other.kwh


def _priced(
    model: str | None, input_tokens: float, output_tokens: float, cached: float
) -> TokenTotals:
    estimate = estimate_green_cost(
        model,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cache_read_tokens=cached,
    )
    return TokenTotals(
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cached_input_tokens=cached,
        cost_eur=usd_to_eur(estimate.cost_usd),
        co2e_grams=estimate.co2e_grams,
        kwh=estimate.kwh,
    )


# Token sums per model: group a `TOKEN_USAGE` query by `BY_MODEL`.
ANALYTICS_TOKEN_SUMS = [
    *TOKEN_SUMS,
    KPIAgg(alias="cached", op="sum", field="quantities.cache_read_tokens"),
]


def rows_totals(rows: Sequence[KPIRow]) -> TokenTotals:
    """Sum of `ANALYTICS_TOKEN_SUMS` rows, each priced with its model's factors."""
    result = TokenTotals()
    for row in rows:
        model = row.text(BY_MODEL.name)
        result.add(
            _priced(
                None if model in (UNMODELED, "") else model,
                row.number("input"),
                row.number("output"),
                row.number("cached"),
            )
        )
    return result
