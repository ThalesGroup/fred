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

"""The neutral KPI read contract rejects what a store could not answer safely."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest
from fred_core.kpi.kpi_reader_structures import (
    GroupKey,
    KPIAgg,
    KPIFilter,
    KPIOrder,
    KPIQuery,
    KPIRow,
    TimeBucket,
    all_of,
    between,
    eq,
    exists,
)
from pydantic import ValidationError

AT = datetime(2026, 10, 1, tzinfo=timezone.utc)


@pytest.mark.parametrize(
    "field",
    ["dims.user_id; DROP TABLE x", "dims.User", "other.user_id", "dims.", "dims"],
)
def test_field_names_outside_kpi_paths_are_rejected(field: str) -> None:
    with pytest.raises(ValidationError):
        eq(field, "x")


def test_a_leaf_takes_exactly_one_test() -> None:
    with pytest.raises(ValidationError):
        KPIFilter(field="dims.user_id")
    with pytest.raises(ValidationError):
        KPIFilter(field="dims.user_id", values=["a"], prefix="b")
    with pytest.raises(ValidationError):
        KPIFilter(field="dims.user_id", values=["a"], all=[exists("dims.team_id")])


def test_a_test_needs_a_field_and_ranges_apply_to_timestamp_only() -> None:
    with pytest.raises(ValidationError):
        KPIFilter(values=["a"])
    with pytest.raises(ValidationError):
        KPIFilter(field="dims.user_id", gte=AT)
    assert between(AT, lt=AT).is_range


def test_an_empty_value_list_stays_a_filter_that_matches_nothing() -> None:
    assert eq("dims.user_id").values == []


def test_naive_range_bounds_are_rejected() -> None:
    with pytest.raises(ValidationError):
        between(datetime(2026, 10, 1))


def test_group_key_is_a_field_or_a_bucket() -> None:
    with pytest.raises(ValidationError):
        GroupKey()
    with pytest.raises(ValidationError):
        GroupKey(field="dims.user_id", bucket=TimeBucket(unit="day"))
    with pytest.raises(ValidationError):
        GroupKey(bucket=TimeBucket(unit="day"), missing="none")
    assert GroupKey(bucket=TimeBucket(unit="day")).name == "@timestamp"


def test_count_takes_no_field_and_other_ops_need_one() -> None:
    with pytest.raises(ValidationError):
        KPIAgg(alias="n", op="count", field="dims.user_id")
    with pytest.raises(ValidationError):
        KPIAgg(alias="n", op="sum")
    with pytest.raises(ValidationError):
        KPIAgg(alias="Bad-Alias", op="count")


def test_limit_needs_one_field_key_and_order_needs_a_limit() -> None:
    by_user = GroupKey(field="dims.user_id")
    by_day = GroupKey(bucket=TimeBucket(unit="day"))
    with pytest.raises(ValidationError):
        KPIQuery(limit=5)
    with pytest.raises(ValidationError):
        KPIQuery(group_by=[by_day], limit=5)
    with pytest.raises(ValidationError):
        KPIQuery(group_by=[by_user, by_day], limit=5)
    with pytest.raises(ValidationError):
        KPIQuery(group_by=[by_user], order_by=[KPIOrder()])
    KPIQuery(group_by=[by_user], order_by=[KPIOrder(by="key", desc=False)], limit=5)


def test_order_names_a_known_orderable_aggregate() -> None:
    by_user = [GroupKey(field="dims.user_id")]
    latest = KPIAgg(alias="name", op="latest", field="dims.agent_instance_name")
    with pytest.raises(ValidationError):
        KPIQuery(group_by=by_user, order_by=[KPIOrder(by="missing")], limit=5)
    with pytest.raises(ValidationError):
        KPIQuery(
            group_by=by_user, select=[latest], order_by=[KPIOrder(by="name")], limit=5
        )
    with pytest.raises(ValidationError):
        KPIQuery(select=[latest, latest])


def test_builders_nest_into_one_filter_tree() -> None:
    tree = all_of(eq("metric.name", "a"), exists("dims.team_id"))
    assert tree.field is None
    assert [child.field for child in tree.all] == ["metric.name", "dims.team_id"]


def test_row_reads_numbers_and_texts() -> None:
    row = KPIRow(
        key={"dims.user_id": "alice"},
        count=3,
        values={"input": 12.0, "name": "Bob", "p95": None},
    )
    assert row.number("input") == 12.0
    assert row.number("p95") == 0.0 and row.number("absent") == 0.0
    assert row.text("dims.user_id") == "alice" and row.text("name") == "Bob"
    assert row.text("p95") is None and row.text("absent") is None
