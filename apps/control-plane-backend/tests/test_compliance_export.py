# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from datetime import date, datetime, timedelta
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
from openpyxl.utils.cell import range_boundaries


def _agent(team_id: TeamId, agent_id: str) -> AgentInstanceRecord:
    return AgentInstanceRecord(
        agent_instance_id=agent_id,
        team_id=team_id,
        template_id="template",
        source_runtime_id="pod",
        source_agent_id="template" if agent_id == "a" else "fixed",
        display_name="Météo\nFrance" if agent_id == "b" else "=1+1",
        description="A managed assistant.",
        enabled=agent_id == "a",
        suspension_reason="capability_unavailable" if agent_id == "b" else None,
        created_by="creator",
        created_at=datetime(2026, 1, 1, 9),
        updated_by="last-editor" if agent_id == "a" else None,
        updated_at=datetime(2026, 1, 3, 10) if agent_id == "a" else None,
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
            "last-editor": UserSummary(id="last-editor", first_name="Camille"),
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
        assert date_range.lt is not None
        assert any(node.values == ["north", "south"] for node in query.where.all)
        assert [group.name for group in query.group_by] == [
            "dims.agent_instance_id",
            TIMESTAMP,
        ]
        metrics = {agg.alias: (agg.op, agg.field) for agg in query.select}
        assert metrics["conversations"] == ("distinct", "dims.session_id")
        assert metrics["duration_ms"] == ("sum", "metric.value")
        return KPIQueryResult(
            rows=[
                KPIRow(
                    key={
                        TIMESTAMP: date_range.gte.replace(day=1),
                        "dims.agent_instance_id": "a",
                    },
                    count=3,
                    values={
                        "accounts": 2,
                        "conversations": 2,
                        "input": 7,
                        "output": 5,
                        "turns_with_tokens": 2,
                        "duration_ms": 15_000,
                        "turns_with_duration": 3,
                    },
                ),
                KPIRow(
                    key={
                        TIMESTAMP: date_range.gte.replace(day=1),
                        "dims.agent_instance_id": "b",
                    },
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
    kpi_store = Mock(query=Mock(side_effect=kpi_rows))
    container = SimpleNamespace(
        get_rebac_engine=lambda: rebac,
        get_team_metadata_store=lambda: team_store,
        get_agent_instance_store=lambda: agents,
        get_kpi_store=lambda: kpi_store,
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
    return app, rebac, team_store, agents, directory, kpi_store


@pytest.mark.parametrize("uid", ["platform-admin", "compliance-officer"])
@pytest.mark.asyncio
async def test_compliance_inventory_exports_only_admin_contacts_and_monthly_usage(
    export_app,
    uid: str,
) -> None:
    app, _, _, agents, directory, kpi_store = export_app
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
    directory.assert_awaited_once_with({"admin", "creator", "last-editor"}, None)
    with ZipFile(BytesIO(response.content)) as archive:
        assert archive.namelist() == ["teams.xlsx", "agents.xlsx"]
        teams_book = load_workbook(BytesIO(archive.read("teams.xlsx")))
        agents_book = load_workbook(BytesIO(archive.read("agents.xlsx")))
    assert teams_book.sheetnames == ["Teams"]
    teams = teams_book["Teams"]
    assert teams.auto_filter.ref == "A1:O3"
    assert [row[0].value for row in teams] == ["equipe", "North", "South"]
    headers, north, south = teams.values
    team_columns = tuple(str(header) for header in headers)
    assert team_columns[:8] == (
        "equipe",
        "equipe_id",
        "description",
        "visibilite",
        "mode_adhesion",
        "admins",
        "nb_lumis",
        "creee_le",
    )
    assert {"editeurs", "analystes", "membres"}.isdisjoint(team_columns)
    team = dict(zip(team_columns, north, strict=True))
    assert team["nb_lumis"] == 1 and team["nb_membres"] == 3
    assert team["creee_le"] == "2026-01-01T00:00:00+00:00"
    assert team["admins"] == "Alice"
    assert team["admins_mail"] == "alice@example.test"
    assert team["admins_ids"] == "admin"
    assert team["lumis"] == "=1+1" and teams["N2"].data_type == "s"
    assert team["lumis_ids"] == "a"
    assert south[team_columns.index("admins")] is None
    assert south[team_columns.index("lumis")] == "Météo France"
    assert agents_book.sheetnames == ["Inventory"]
    inventory = agents_book["Inventory"]
    assert inventory.auto_filter.ref == "A1:AC25"
    rows = list(inventory.values)
    columns = tuple(str(header) for header in rows[0])
    assert columns[:20] == (
        "equipe",
        "equipe_id",
        "type_espace",
        "lumi",
        "description",
        "etat",
        "template_id",
        "runtime",
        "agent_source",
        "cree_par",
        "cree_le",
        "maj_par",
        "maj_le",
        "id",
        "mois",
        "conversations",
        "tours",
        "utilisateurs",
        "tokens",
        "minutes_calcul",
    )
    assert all("attestation" not in col and "commission" not in col for col in columns)
    active = dict(zip(columns, rows[1], strict=True))
    suspended = dict(zip(columns, rows[13], strict=True))
    assert active["lumi"] == "=1+1" and inventory["D2"].data_type == "s"
    assert active["etat"] == "actif" and active["agent_actif"] is True
    assert suspended["etat"] == "suspendu: capability_unavailable"
    assert suspended["lumi"] == "Météo\nFrance"
    assert suspended["agent_actif"] is False
    assert active["runtime"] == "pod" and active["agent_source"] == "template"
    assert active["capacites_attribuees"] == "documents, platform-default"
    assert suspended["capacites_attribuees"] == "included"
    assert active["outils_declares"] == "knowledge_search"
    assert active["cree_par"] == "fred-creator"
    assert active["maj_par"] == "Camille"
    assert active["maj_le"] == "2026-01-03T10:00:00+00:00"
    assert suspended["maj_par"] is None
    assert (
        active["team_admins"] == "Alice"
        and active["team_admins_mail"] == "alice@example.test"
    )
    date_range = next(
        node for node in kpi_store.query.call_args.args[0].where.all if node.is_range
    )
    assert date_range.lt is not None and date_range.lt.day == 1
    assert rows[1][15:20] == (2, 3, 2, 12, 0.3)
    assert rows[13][15:20] == (None, 1, 1, None, None)
    assert rows[2][15:20] == (None, None, None, None, None)


@pytest.mark.asyncio
async def test_team_workbook_preserves_long_agent_lists(export_app):
    app, _, _, store, *_ = export_app
    agents = []
    for index in range(260):
        instance = _agent(TeamId("north"), f"agent-{index:03d}")
        instance.display_name = f"{index:03d} " + "x" * 250
        agents.append(instance)
    store.list_all.return_value = agents
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/admin/compliance/export", params={"months": 1, "lang": "en"}
        )
    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as archive:
        workbook = load_workbook(BytesIO(archive.read("teams.xlsx")))
    headers, north, _ = workbook["Teams"].values
    fields = dict(zip(headers, north, strict=True))
    assert "lumis (2)" in fields
    assert [
        name
        for header, cell in fields.items()
        if isinstance(header, str)
        and (header == "lumis" or header.startswith("lumis ("))
        and isinstance(cell, str)
        for name in cell.splitlines()
    ] == [agent.display_name for agent in agents]
    assert [
        agent_id
        for header, cell in fields.items()
        if isinstance(header, str)
        and header.startswith("lumis_ids")
        and isinstance(cell, str)
        for agent_id in cell.splitlines()
    ] == [agent.agent_instance_id for agent in agents]


@pytest.mark.parametrize("until", ["2025-03-30", "now"])
@pytest.mark.asyncio
async def test_custom_compliance_period_clips_months_and_records_exact_bounds(
    export_app, until
):
    app, *_, kpi_store = export_app
    before = datetime.now(api.REPORT_ZONE)
    first_day = (
        (before - timedelta(days=1)).date() if until == "now" else date(2025, 2, 27)
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/admin/compliance/export",
            params={"since": first_day.isoformat(), "until": until},
        )
    assert response.status_code == 200
    period = next(
        node for node in kpi_store.query.call_args.args[0].where.all if node.is_range
    )
    assert period.gte == datetime(
        first_day.year, first_day.month, first_day.day, tzinfo=api.REPORT_ZONE
    )
    assert period.lt is not None
    assert period.gte is not None
    if until == "now":
        assert before <= period.lt <= datetime.now(api.REPORT_ZONE)
    else:
        assert period.lt.isoformat() == "2025-03-31T00:00:00+02:00"
    with ZipFile(BytesIO(response.content)) as archive:
        workbook = load_workbook(BytesIO(archive.read("agents.xlsx")))
    worksheet = workbook["Inventaire"]
    assert worksheet.auto_filter.ref is not None
    last_data_row = range_boundaries(worksheet.auto_filter.ref)[3]
    rows = list(worksheet.values)
    notes = {row[0]: row[1] for row in rows[last_data_row:] if isinstance(row[0], str)}
    assert notes["Début de l'usage (inclus)"] == period.gte.isoformat()
    assert notes["Fin de l'usage (exclue)"] == period.lt.isoformat()
    month_column = rows[0].index("mois")
    observed_months = {str(row[month_column]) for row in rows[1:last_data_row]}
    assert observed_months == {
        first_day.strftime("%Y-%m"),
        (period.lt - timedelta(microseconds=1)).strftime("%Y-%m"),
    }


@pytest.mark.parametrize(
    "params",
    [
        {"since": "2025-03-01"},
        {"until": "now"},
        {"since": "2025-03-01", "until": "now", "months": 1},
        {"since": "2025-04-01", "until": "2025-03-30"},
        {"since": "2025-03-01", "until": "9999-12-31"},
    ],
)
@pytest.mark.asyncio
async def test_invalid_compliance_period_stops_before_reading_inventory(
    export_app, params
):
    app, _, team_store, *_ = export_app
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export", params=params)
    assert response.status_code == 422
    team_store.list_all.assert_not_called()


@pytest.mark.asyncio
async def test_oversized_compliance_period_stops_before_reading_usage(
    export_app, monkeypatch
):
    app, *_, kpi_store = export_app
    monkeypatch.setattr(api, "MAX_USAGE_ROWS", 1)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export")
    assert response.status_code == 413
    kpi_store.query.assert_not_called()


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
    app, _, team_store, *_ = export_app
    app.dependency_overrides[get_current_user] = lambda: caller
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get("/admin/compliance/export")).status_code == 403
    team_store.list_all.assert_not_awaited()


@pytest.mark.asyncio
async def test_compliance_requires_enforced_rebac(export_app) -> None:
    app, rebac, team_store, *_ = export_app
    rebac.enabled = False
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get("/admin/compliance/export")).status_code == 403
    rebac.check_user_permission_or_raise.assert_not_awaited()
    team_store.list_all.assert_not_awaited()
