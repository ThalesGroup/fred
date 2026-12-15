# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from datetime import datetime
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from zipfile import ZipFile

import pytest
from control_plane_backend.agent_instances.store import AgentInstanceRecord
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.compliance import api
from control_plane_backend.config.models import ManagedAgentTuning
from control_plane_backend.product import service as product_service
from control_plane_backend.product.service import _RuntimeTemplatePayload
from control_plane_backend.users.schemas import UserSummary
from fastapi import FastAPI, HTTPException
from fred_core import (
    ORGANIZATION_ID,
    AssertedUser,
    KeycloakUser,
    OrganizationPermission,
    RebacEngine,
    RebacReference,
    Relation,
    RelationType,
    Resource,
    get_current_user,
)
from fred_core.common import TeamId
from fred_core.kpi.kpi_reader_structures import TIMESTAMP, KPIQueryResult, KPIRow
from fred_core.teams.metadata_store import TeamMetadata
from httpx import ASGITransport, AsyncClient
from openpyxl import load_workbook


def _agent(team_id: TeamId, agent_id: str) -> AgentInstanceRecord:
    return AgentInstanceRecord(
        agent_instance_id=agent_id,
        team_id=team_id,
        template_id="template",
        source_runtime_id="pod",
        source_agent_id="template" if agent_id == "a" else "fixed",
        display_name="=1+1",
        description="A managed assistant.",
        enabled=agent_id == "a",
        suspension_reason="capability_unavailable" if agent_id == "b" else None,
        created_by="creator",
        tuning=ManagedAgentTuning(
            role="assistant",
            description="assistant",
            selected_capability_ids=["documents"],
        ),
    )


@pytest.fixture
def export_app(monkeypatch):
    north, south = TeamId("north"), TeamId("south")
    teams = [
        TeamMetadata(id=north, name="North", created_at=datetime(2026, 1, 1)),
        TeamMetadata(id=south, name="South"),
        TeamMetadata(id=TeamId("personal-abc"), name="Personal space"),
    ]
    agents = Mock(
        list_all=AsyncMock(return_value=[_agent(north, "a"), _agent(south, "b")])
    )
    team_store = Mock(list_all=AsyncMock(return_value=teams))
    references = {
        north: [
            (RelationType.TEAM_ADMIN, "admin"),
            (RelationType.TEAM_EDITOR, "admin"),
            (RelationType.PENDING_TEAM_ADMIN, "pending"),
            (RelationType.TEAM_MEMBER, "member"),
        ],
    }
    directory = AsyncMock(
        return_value={
            "admin": UserSummary(
                id="admin", first_name="Alice", email="alice@example.test"
            ),
            "creator": UserSummary(id="creator", username="fred-creator"),
        }
    )

    async def relations(team, **_):
        return [
            Relation(RebacReference(Resource.USER, uid), role, team)
            for role, uid in references.get(team.id, [])
        ]

    def kpi_rows(query):
        date_range = next(node for node in query.where.all if node.is_range)
        assert date_range.gte is not None
        assert date_range.lt is not None and date_range.lt.day == 1
        assert any(node.values == ["north", "south"] for node in query.where.all)
        assert [group.name for group in query.group_by] == [
            "dims.agent_instance_id",
            TIMESTAMP,
        ]
        return KPIQueryResult(
            rows=[
                KPIRow(
                    key={TIMESTAMP: date_range.gte, "dims.agent_instance_id": "a"},
                    count=3,
                    values={
                        "accounts": 2,
                        "input": 7,
                        "output": 5,
                        "turns_with_tokens": 2,
                    },
                ),
                KPIRow(
                    key={TIMESTAMP: date_range.gte, "dims.agent_instance_id": "b"},
                    count=1,
                    values={"accounts": 1},
                ),
            ]
        )

    async def authorize(user, permission, resource, *, consistency_token):
        assert permission is OrganizationPermission.CAN_EXPORT_COMPLIANCE
        assert resource == ORGANIZATION_ID
        assert consistency_token == RebacEngine.HIGHER_CONSISTENCY
        if user.uid not in {"platform-admin", "compliance-officer"}:
            raise HTTPException(403)

    rebac = Mock(
        enabled=True,
        list_direct_relations=AsyncMock(side_effect=relations),
        check_user_permission_or_raise=AsyncMock(side_effect=authorize),
    )
    container = SimpleNamespace(
        get_rebac_engine=lambda: rebac,
        get_team_metadata_store=lambda: team_store,
        get_agent_instance_store=lambda: agents,
        get_kpi_store=lambda: Mock(query=kpi_rows),
    )
    monkeypatch.setattr(api, "build_user_service_dependencies", lambda _: None)
    monkeypatch.setattr(api, "build_product_service_dependencies", lambda _: None)
    monkeypatch.setattr(api, "get_users_by_ids", directory)
    monkeypatch.setattr(
        product_service,
        "list_agent_defaults",
        AsyncMock(return_value={"platform-default"}),
    )
    monkeypatch.setattr(
        product_service,
        "allowed_capability_candidates_by_team",
        AsyncMock(return_value={north: {"platform-default"}, south: {"included"}}),
    )
    monkeypatch.setattr(
        api,
        "runtime_templates_for_inventory",
        AsyncMock(
            return_value={
                ("pod", "template"): _RuntimeTemplatePayload.model_validate(
                    {
                        "template_agent_id": "template",
                        "title": "Sample template",
                        "description": "Sample",
                        "kind": "react",
                        "declared_tool_refs": ["knowledge_search"],
                        "available_capabilities": [
                            {
                                "id": "platform-default",
                                "version": "1",
                                "name": "default",
                                "description": "default",
                                "icon": "build",
                                "supports_default_activation": True,
                            }
                        ],
                    }
                ),
                ("pod", "fixed"): _RuntimeTemplatePayload.model_validate(
                    {
                        "template_agent_id": "fixed",
                        "title": "Fixed template",
                        "description": "Sample",
                        "kind": "react",
                        "supports_capabilities": False,
                        "default_capability_ids": ["included"],
                        "available_capabilities": [
                            {
                                "id": "included",
                                "version": "1",
                                "name": "included",
                                "description": "included",
                                "icon": "build",
                            }
                        ],
                    }
                ),
            }
        ),
    )
    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[get_application_container] = lambda: container
    app.dependency_overrides[get_current_user] = lambda: KeycloakUser(
        uid="platform-admin", username="admin", roles=[]
    )
    return app, rebac, team_store, agents, directory


@pytest.mark.parametrize("uid", ["platform-admin", "compliance-officer"])
@pytest.mark.asyncio
async def test_compliance_inventory_exports_only_admin_contacts_and_monthly_usage(
    export_app,
    uid: str,
) -> None:
    app, _, _, agents, directory = export_app
    app.dependency_overrides[get_current_user] = lambda: KeycloakUser(
        uid=uid, username=uid, roles=[]
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/admin/compliance/export?lang=en&agents_nickname_singular=Lumi"
        )

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-type"] == "application/zip"
    agents.list_all.assert_awaited_once_with(team_ids=["north", "south"])
    directory.assert_awaited_once_with({"admin", "creator"}, None)
    with ZipFile(BytesIO(response.content)) as archive:
        assert archive.namelist() == ["teams.xlsx", "agents.xlsx"]
        teams_book = load_workbook(BytesIO(archive.read("teams.xlsx")))
        agents_book = load_workbook(BytesIO(archive.read("agents.xlsx")))
    assert [row[0].value for row in teams_book["Teams"]] == ["Team", "North", "South"]
    assert teams_book["Teams"]["H2"].value == 3
    assert teams_book["Teams"]["I2"].value == "2026-01-01T00:00:00+00:00"
    assert list(teams_book["Administrators"].values)[1:] == [
        ("North", "north", "Alice", "alice@example.test", "admin")
    ]
    inventory = agents_book["Inventory"]
    assert inventory["E1"].value == "Lumi"
    assert inventory["E2"].value == "=1+1"
    assert inventory["E2"].data_type == "s"
    assert inventory["H2"].value == "Active"
    assert inventory["H3"].value == "Suspended"
    assert inventory["L2"].value == "documents, platform-default"
    assert inventory["L3"].value == "included"
    assert inventory["M2"].value == "knowledge_search"
    assert inventory["O2"].value == "fred-creator"
    assert inventory["R2"].value is None
    usage = list(agents_book["Monthly usage"].values)[1:]
    assert len(usage) == 24
    assert usage[0][3:] == ("a", usage[0][4], 3, 2, 12)
    assert usage[1][3:] == ("b", usage[0][4], 1, 1, None)
    assert usage[2][5:] == (None, None, None)


@pytest.mark.parametrize(
    "caller",
    [
        KeycloakUser(uid="observer", username="observer", roles=[]),
        KeycloakUser(
            uid="ungranted", username="ungranted", roles=["compliance_officer"]
        ),
        AssertedUser(
            uid="compliance-officer", client_id="pod", run_id="run", agent_id="a"
        ),
    ],
)
@pytest.mark.asyncio
async def test_ungranted_and_asserted_callers_cannot_read_the_inventory(
    export_app, caller
) -> None:
    app, _, team_store, _, _ = export_app
    app.dependency_overrides[get_current_user] = lambda: caller
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get("/admin/compliance/export")).status_code == 403
    team_store.list_all.assert_not_awaited()


@pytest.mark.asyncio
async def test_compliance_requires_enforced_rebac(export_app) -> None:
    app, rebac, team_store, _, _ = export_app
    rebac.enabled = False
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get("/admin/compliance/export")).status_code == 403
    rebac.check_user_permission_or_raise.assert_not_awaited()
    team_store.list_all.assert_not_awaited()
