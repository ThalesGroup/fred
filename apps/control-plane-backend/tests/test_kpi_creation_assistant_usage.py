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

"""Creation assistant tokens count in every token-usage preset, never in turn counts."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import pytest
from _kpi_test_doubles import QueryStore, filters
from control_plane_backend.kpi.presets.common import (
    BY_AGENT_SCOPE,
    CREATION_ASSISTANT_ANSWERED,
    CREATION_ASSISTANT_LABEL,
    CREATION_ASSISTANT_METRIC,
    TOKEN_USAGE,
    TURN_COMPLETED_METRIC,
)
from control_plane_backend.kpi.presets.creation_assistant_usage import (
    query_creation_assistant_usage,
)
from control_plane_backend.kpi.presets.user_token_usage_by_agent import (
    query_user_token_usage_by_agent,
)
from control_plane_backend.kpi.presets.user_token_usage_by_model import (
    query_user_token_usage_by_model,
)
from control_plane_backend.kpi.presets.user_token_usage_over_time import (
    query_user_token_usage_over_time,
)
from fred_core import KeycloakUser
from fred_core.kpi.kpi_reader_structures import KPIFilter, KPIRow, between, eq

_USER = KeycloakUser(uid="alice", username="alice", roles=[], email=None)
_WINDOW = {
    "since": datetime(2026, 10, 1, tzinfo=timezone.utc),
    "until": datetime(2026, 10, 8, tzinfo=timezone.utc),
    "request": None,
}


_TOKEN_PRESETS = [
    query_user_token_usage_over_time,
    query_user_token_usage_by_model,
    query_user_token_usage_by_agent,
]


@pytest.mark.asyncio
@pytest.mark.parametrize("handler", _TOKEN_PRESETS)
async def test_token_presets_read_turns_and_creation_assistant_drafts(
    handler: Any,
) -> None:
    store = QueryStore([])
    await handler(store, user=_USER, **_WINDOW)
    (q,) = store.queries
    assert TOKEN_USAGE in q.where.all
    assert eq("metric.name", TURN_COMPLETED_METRIC) not in q.where.all


@pytest.mark.asyncio
async def test_by_agent_buckets_creation_assistant_drafts_under_their_label() -> None:
    row = KPIRow(
        key={"dims.agent_instance_name": CREATION_ASSISTANT_LABEL},
        count=1,
        values={"input": 120.0, "output": 80.0},
    )
    store = QueryStore([row])

    result = await query_user_token_usage_by_agent(store, user=_USER, **_WINDOW)  # type: ignore[arg-type]

    (q,) = store.queries
    assert BY_AGENT_SCOPE in q.where.all
    assert q.group_by[0].missing == CREATION_ASSISTANT_LABEL
    assert [(r.label, r.value) for r in result.rows] == [
        (CREATION_ASSISTANT_LABEL, 200)
    ]


@pytest.mark.asyncio
async def test_creation_assistant_usage_sums_tokens_of_assistant_calls_only() -> None:
    store = QueryStore([KPIRow(count=3, values={"input": 900.0, "output": 300.0})])

    result = await query_creation_assistant_usage(store, user=_USER, **_WINDOW)  # type: ignore[arg-type]

    (q,) = store.queries
    where = list(filters(q.where))
    assert CREATION_ASSISTANT_ANSWERED in where
    assert eq("metric.name", TURN_COMPLETED_METRIC) not in where
    assert between(_WINDOW["since"], lt=_WINDOW["until"]) in where
    assert (result.total_tokens, result.input_tokens, result.output_tokens) == (
        1200,
        900,
        300,
    )
    assert result.drafts == 3


@pytest.mark.asyncio
async def test_creation_assistant_usage_is_zero_without_events() -> None:
    result = await query_creation_assistant_usage(QueryStore([]), user=_USER, **_WINDOW)  # type: ignore[arg-type]
    assert (result.total_tokens, result.drafts) == (0, 0)


def _matches(f: KPIFilter, doc: dict[str, Any]) -> bool:
    """The few filter tests these presets use, on a flat doc."""
    if f.field is not None:
        if f.values is not None:
            return doc.get(f.field) in f.values
        assert f.exists, f"unsupported test on {f.field}"
        return f.field in doc
    return (
        all(_matches(c, doc) for c in f.all)
        and (not f.any or any(_matches(c, doc) for c in f.any))
        and not any(_matches(c, doc) for c in f.none)
    )


_ANSWERED = {
    "metric.name": CREATION_ASSISTANT_METRIC,
    "dims.status": "error",
    "quantities.input_tokens": 120,
}
_TIMED_OUT = {"metric.name": CREATION_ASSISTANT_METRIC, "dims.status": "timeout"}
_TURN = {"metric.name": TURN_COMPLETED_METRIC}


def test_token_usage_skips_creation_assistant_events_without_tokens() -> None:
    # A timeout or provider error is emitted without tokens: no empty bucket.
    assert _matches(TOKEN_USAGE, _ANSWERED)
    assert _matches(TOKEN_USAGE, _TURN)
    assert not _matches(TOKEN_USAGE, _TIMED_OUT)
    assert not _matches(TOKEN_USAGE, {"metric.name": "agent.other"})


def test_creation_assistant_drafts_count_answered_calls_only() -> None:
    assert _matches(CREATION_ASSISTANT_ANSWERED, _ANSWERED)
    assert not _matches(CREATION_ASSISTANT_ANSWERED, _TIMED_OUT)
    assert not _matches(CREATION_ASSISTANT_ANSWERED, _TURN)
