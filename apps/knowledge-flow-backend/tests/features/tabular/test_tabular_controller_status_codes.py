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

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient
from fred_core import KeycloakUser, get_current_user
from fred_core.common.fastapi_handlers import DENIAL_CAUSE_HEADER
from fred_core.documents.tabular_mcp import TABULAR_DATASET_UNAVAILABLE_CAUSE

from knowledge_flow_backend.application_context import ApplicationContext
from knowledge_flow_backend.features.tabular.controller import TabularController
from knowledge_flow_backend.features.tabular.diagnostics import TabularDatasetPermissionError
from knowledge_flow_backend.features.tabular.execution import (
    TabularCapacityExceededError,
    TabularExecutionTimeoutError,
    register_tabular_exception_handlers,
)
from knowledge_flow_backend.features.tabular.service import TabularQueryError, forbidden_datasets_message
from knowledge_flow_backend.features.tabular.structures import (
    TabularColumnDescription,
    TabularDocumentDescriptionResponse,
    TabularDocumentResponse,
    TabularTableSchema,
    TabularTableSummary,
)


def _user() -> KeycloakUser:
    return KeycloakUser(uid="u-1", username="tester", email="tester@example.com", roles=["admin"])


@pytest.fixture
def tabular_client(app_context: ApplicationContext):
    app = FastAPI()
    register_tabular_exception_handlers(app)
    router = APIRouter()
    controller = TabularController(router)
    app.include_router(router)
    app.dependency_overrides[get_current_user] = _user
    with TestClient(app) as client:
        yield client, controller


@pytest.mark.parametrize(
    ("raised", "expected_status"),
    [
        (TabularCapacityExceededError("saturated"), 503),
        (TabularExecutionTimeoutError("too slow"), 504),
        (TabularQueryError("no such column"), 400),
        (ValueError("references no authorized dataset"), 400),
        (PermissionError("nope"), 403),
        (FileNotFoundError("gone"), 404),
    ],
)
def test_read_query_maps_each_failure_to_its_own_status(tabular_client, raised, expected_status):
    client, controller = tabular_client

    async def _raise(*_args, **_kwargs):
        raise raised

    controller.service.query_read = _raise

    response = client.post("/tabular/query", json={"sql": "SELECT 1"})

    assert response.status_code == expected_status
    assert DENIAL_CAUSE_HEADER not in response.headers


def test_read_query_403_body_names_the_document_listing_tool(tabular_client):
    """The HTTP denial preserves the recovery hint for an LLM caller."""
    client, controller = tabular_client

    async def _raise(*_args, **_kwargs):
        raise TabularDatasetPermissionError(forbidden_datasets_message(["exigences.xlsx"]))

    controller.service.query_read = _raise

    response = client.post("/tabular/query", json={"sql": "SELECT 1"})

    assert response.status_code == 403
    assert response.headers[DENIAL_CAUSE_HEADER] == TABULAR_DATASET_UNAVAILABLE_CAUSE
    assert "list_tabular_documents" in response.json()["detail"]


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
        {"document_uid": "csv-uid", "document_name": "Sales.csv", "source_kind": "corpus", "tag_names": ["Finance"]},
        {
            "document_uid": "excel-uid",
            "document_name": "Budget.xlsx",
            "source_kind": "corpus",
            "tag_names": ["Finance"],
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


@pytest.fixture
def content_client(app_context: ApplicationContext):
    """The CSV preview route renders from the Parquet artifact, so it shares the
    tabular execution budget and must surface the same 503/504 split."""
    from knowledge_flow_backend.features.content.content_controller import ContentController

    app = FastAPI()
    register_tabular_exception_handlers(app)
    router = APIRouter()
    controller = ContentController(router)
    app.include_router(router)
    app.dependency_overrides[get_current_user] = _user
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, controller


@pytest.mark.parametrize(
    ("raised", "expected_status"),
    [
        (TabularCapacityExceededError("saturated"), 503),
        (TabularExecutionTimeoutError("too slow"), 504),
    ],
)
def test_markdown_preview_maps_tabular_execution_errors(content_client, raised, expected_status):
    client, controller = content_client

    async def _raise(*_args, **_kwargs):
        raise raised

    controller.service.get_markdown_preview = _raise

    response = client.get("/markdown/doc-1")

    assert response.status_code == expected_status, "a saturated pod must not turn a document preview into a 500"


@pytest.mark.parametrize("reason", ["datasets_not_resolved", "preview_not_ready", "preview_artifact_unavailable"])
def test_description_failure_logs_closed_reason_before_unchanged_404(tabular_client, caplog, reason):
    from knowledge_flow_backend.features.tabular.diagnostics import TabularDescriptionNotFound

    client, controller = tabular_client

    async def fail(*_args, **_kwargs):
        raise TabularDescriptionNotFound("BODY-CANARY", reason=reason)

    controller.service.describe_documents = fail
    response = client.get("/tabular/documents/schemas", params={"document_uids": "UID-CANARY"})
    assert response.status_code == 404 and response.json() == {"detail": "BODY-CANARY"}
    expected_cause = TABULAR_DATASET_UNAVAILABLE_CAUSE if reason == "datasets_not_resolved" else None
    assert response.headers.get(DENIAL_CAUSE_HEADER) == expected_cause
    [event] = [r for r in caplog.records if r.getMessage() == "tabular.description_failure"]
    assert event.reason == reason
    assert "CANARY" not in repr(event.__dict__)


def test_description_permission_denial_emits_no_resolution_hint(tabular_client, caplog):
    client, controller = tabular_client

    async def fail(*_args, **_kwargs):
        raise PermissionError("BODY-CANARY")

    controller.service.describe_documents = fail
    response = client.get("/tabular/documents/schemas", params={"document_uids": "UID-CANARY"})
    assert response.status_code == 403 and response.json() == {"detail": "BODY-CANARY"}
    assert DENIAL_CAUSE_HEADER not in response.headers
    assert not [r for r in caplog.records if r.getMessage() == "tabular.description_failure"]
