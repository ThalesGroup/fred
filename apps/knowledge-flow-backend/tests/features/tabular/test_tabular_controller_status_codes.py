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

"""
Issue #2182: overload, timeout and invalid SQL must stay distinguishable.

An operator paging on tabular failures needs to tell "the pod is saturated,
retry" (503) from "this query ran too long" (504) from "the caller wrote bad
SQL" (400). Collapsing any of those into a 500 hides real outages behind caller
errors, which is exactly what the existing `TabularQueryError` -> 400 branch was
introduced to prevent.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient
from fred_core import KeycloakUser

from knowledge_flow_backend.application_context import ApplicationContext
from knowledge_flow_backend.features.tabular.controller import TabularController, tabular_service
from knowledge_flow_backend.features.tabular.execution import (
    TabularCapacityExceededError,
    TabularExecutionTimeoutError,
    register_tabular_exception_handlers,
)
from knowledge_flow_backend.features.tabular.service import PublishedTabularIntegrityError, TabularQueryError, UnreadableDatasetsError
from knowledge_flow_backend.features.tabular.structures import (
    TabularColumnDescription,
    TabularDocumentDescriptionResponse,
    TabularDocumentResponse,
    TabularTableSchema,
    TabularTableSummary,
)
from knowledge_flow_backend.security.weaver_admission import delegated_person


def _user() -> KeycloakUser:
    return KeycloakUser(uid="u-1", username="tester", email="tester@example.com", roles=["admin"])


@pytest.fixture
def tabular_client(app_context: ApplicationContext):
    app = FastAPI()
    register_tabular_exception_handlers(app)
    router = APIRouter()
    TabularController(router)
    controller = SimpleNamespace(service=SimpleNamespace())
    app.include_router(router)
    app.dependency_overrides[delegated_person] = _user
    app.dependency_overrides[tabular_service] = lambda: controller.service
    with TestClient(app) as client:
        yield client, controller


@pytest.mark.parametrize(
    ("raised", "expected_status"),
    [
        (TabularCapacityExceededError("saturated"), 503),
        (TabularExecutionTimeoutError("too slow"), 504),
        (TabularQueryError("no such column"), 400),
        (ValueError("references no authorized dataset"), 400),
        (PublishedTabularIntegrityError(), 500),
        (UnreadableDatasetsError(["d-1"]), 400),
        (FileNotFoundError("gone"), 404),
    ],
)
def test_query_tabular_documents_maps_each_failure_to_its_own_status(tabular_client, raised, expected_status):
    client, controller = tabular_client

    async def _raise(*_args, **_kwargs):
        raise raised

    controller.service.query_read = _raise

    response = client.post("/tabular/query", json={"sql": "SELECT 1"})

    assert response.status_code == expected_status


@pytest.mark.parametrize(
    ("method", "path", "operation", "payload"),
    [
        ("post", "/tabular/query", "query_read", {"json": {"sql": "SELECT 1"}}),
        ("get", "/tabular/documents/schemas", "describe_documents", {"params": {"document_uids": ["exigences.xlsx"]}}),
        ("post", "/tabular/search", "search_values", {"json": {"keyword": "Paris"}}),
    ],
)
def test_unreadable_dataset_uid_is_a_correctable_400_naming_the_listing_tool(tabular_client, method, path, operation, payload):
    """A wrong uid is an argument to correct, not a refusal of the caller's
    authority (a 403 ends a delegated run): the 400 keeps the recovery hint."""
    client, controller = tabular_client

    async def _raise(*_args, **_kwargs):
        raise UnreadableDatasetsError(["exigences.xlsx"])

    setattr(controller.service, operation, _raise)

    response = getattr(client, method)(path, **payload)

    assert response.status_code == 400
    assert "list_tabular_documents" in response.json()["detail"]


@pytest.mark.parametrize(
    ("method", "path", "operation", "payload"),
    [
        ("get", "/tabular/documents/schemas", "describe_documents", {"params": {"document_uids": ["d-1"]}}),
        ("post", "/tabular/search", "search_values", {"json": {"keyword": "Paris"}}),
    ],
)
def test_inconsistent_published_data_is_a_generic_server_error(tabular_client, method, path, operation, payload):
    """Not an argument the caller can fix: a 500 with a fixed code, no stored value."""
    client, controller = tabular_client

    async def _raise(*_args, **_kwargs):
        raise PublishedTabularIntegrityError()

    setattr(controller.service, operation, _raise)

    response = getattr(client, method)(path, **payload)

    assert (response.status_code, response.json()) == (500, {"detail": "published_dataset_unreadable"})


def test_document_list_returns_only_names_identifiers_and_excel_tables(tabular_client):
    client, controller = tabular_client

    async def _list(*_args, **_kwargs):
        return [
            TabularDocumentResponse(
                document_uid="csv-uid",
                document_name="Sales.csv",
                kind="csv",
                tables=[TabularTableSummary(query_alias="csv-alias", row_count=12)],
                tag_names=["Finance"],
            ),
            TabularDocumentResponse(
                document_uid="excel-uid",
                document_name="Budget.xlsx",
                kind="spreadsheet",
                tables=[TabularTableSummary(query_alias="q1-alias", sheet="Q1", title="Revenue", row_count=8)],
                tag_names=["Finance"],
            ),
        ]

    controller.service.list_documents = _list

    response = client.get("/tabular/documents")
    assert response.status_code == 200
    assert response.json() == [
        {"document_uid": "csv-uid", "document_name": "Sales.csv", "source_kind": "corpus"},
        {
            "document_uid": "excel-uid",
            "document_name": "Budget.xlsx",
            "source_kind": "corpus",
            "tables": [{"query_alias": "q1-alias", "sheet": "Q1", "title": "Revenue"}],
        },
    ]

    paths = client.get("/openapi.json").json()["paths"]
    assert paths["/tabular/documents"]["get"]["operationId"] == "list_tabular_documents"
    assert paths["/tabular/documents/schemas"]["get"]["operationId"] == "describe_tabular_documents"
    assert "/tabular/documents/{document_uid}/markdown" not in paths
    assert "/tabular/mcp/documents" not in paths


def test_document_description_exposes_categories_and_numeric_bounds(tabular_client):
    client, controller = tabular_client

    async def _describe(*_args, **_kwargs):
        return [
            TabularDocumentDescriptionResponse(
                document_uid="doc-sales",
                document_name="sales.csv",
                kind="csv",
                markdown=None,
                tables=[
                    TabularTableSchema(
                        query_alias="d_sales",
                        columns=[
                            TabularColumnDescription(name="city", dtype="string", categorical_values=["Lyon", "Paris"]),
                            TabularColumnDescription(name="amount", dtype="integer", min_value=10, max_value=20),
                        ],
                    )
                ],
            )
        ]

    controller.service.describe_documents = _describe

    response = client.get("/tabular/documents/schemas", params={"document_uids": "doc-sales"})
    assert response.status_code == 200
    columns = response.json()[0]["tables"][0]["columns"]
    assert "is_categorical" not in columns[0]
    assert columns[0]["categorical_values"] == ["Lyon", "Paris"]
    assert columns[1]["min_value"] == 10
    assert columns[1]["max_value"] == 20


@pytest.mark.parametrize(
    ("raised", "expected_status"),
    [
        (TabularCapacityExceededError("saturated"), 503),
        (TabularExecutionTimeoutError("too slow"), 504),
    ],
)
def test_document_description_preserves_bound_scan_failure_status(tabular_client, raised, expected_status):
    client, controller = tabular_client

    async def _raise(*_args, **_kwargs):
        raise raised

    controller.service.describe_documents = _raise

    response = client.get("/tabular/documents/schemas", params={"document_uids": "doc-sales"})
    assert response.status_code == expected_status


@pytest.mark.parametrize(
    ("raised", "expected_status"),
    [
        (TabularCapacityExceededError("saturated"), 503),
        (TabularExecutionTimeoutError("too slow"), 504),
        (ValueError("keyword too short"), 400),
    ],
)
def test_search_maps_each_failure_to_its_own_status(tabular_client, raised, expected_status):
    client, controller = tabular_client

    async def _raise(*_args, **_kwargs):
        raise raised

    controller.service.search_values = _raise

    response = client.post("/tabular/search", json={"keyword": "abc"})

    assert response.status_code == expected_status
