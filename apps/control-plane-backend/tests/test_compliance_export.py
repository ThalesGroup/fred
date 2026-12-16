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
from control_plane_backend.config.models import (
    ManagedAgentTuning,
    RuntimeCatalogSourceConfig,
)
from control_plane_backend.product import service as product_service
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
        tuning=ManagedAgentTuning(role="assistant", description="assistant"),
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
        configuration=SimpleNamespace(
            platform=SimpleNamespace(
                runtime_catalog_sources=[
                    RuntimeCatalogSourceConfig(runtime_id="pod", base_url="http://pod")
                ]
            )
        ),
        get_rebac_engine=lambda: rebac,
        get_team_metadata_store=lambda: team_store,
        get_agent_instance_store=lambda: agents,
        get_kpi_store=lambda: kpi_store,
    )
    monkeypatch.setattr(api, "build_user_service_dependencies", lambda _: None)
    monkeypatch.setattr(api, "get_users_by_ids", directory)
    monkeypatch.setattr(
        product_service,
        "_fetch_runtime_template_catalog",
        AsyncMock(
            return_value=[
                {
                    "template_agent_id": "template",
                    "title": "Sample template",
                    "available_capabilities": [{"id": "partial-capability"}],
                },
                {"template_agent_id": "fixed", "title": "Fixed template"},
            ]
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
    assert teams.auto_filter.ref == "A1:L3"
    assert teams.freeze_panes == "B2"
    assert [row[0].value for row in teams] == ["equipe", "North", "South"]
    headers, north, south = teams.values
    team_columns = tuple(str(header) for header in headers)
    assert team_columns[:9] == (
        "equipe",
        "description",
        "visibilite",
        "mode_adhesion",
        "admins",
        "admins_mail",
        "nb_lumis",
        "creee_le",
        "type_espace",
    )
    assert {
        "equipe_id",
        "admins_ids",
        "lumis_ids",
        "editeurs",
        "analystes",
        "membres",
    }.isdisjoint(team_columns)
    team = dict(zip(team_columns, north, strict=True))
    assert team["nb_lumis"] == 1 and team["nb_membres"] == 3
    assert team["creee_le"] == "2026-01-01T00:00:00+00:00"
    assert team["admins"] == "Alice"
    assert team["admins_mail"] == "alice@example.test"
    assert team["lumis"] == "=1+1" and teams["L2"].data_type == "s"
    assert south[team_columns.index("admins")] is None
    assert south[team_columns.index("lumis")] == "Météo France"
    assert agents_book.sheetnames == ["Inventory", "About"]
    inventory = agents_book["Inventory"]
    assert inventory.auto_filter.ref is not None
    assert inventory.freeze_panes == "B2"
    rows = list(inventory.values)
    columns = tuple(str(header) for header in rows[0])
    assert range_boundaries(inventory.auto_filter.ref) == (1, 1, len(columns), 3)
    assert columns[:16] == (
        "lumi",
        "equipe",
        "type_espace",
        "description",
        "etat",
        "cree_par",
        "cree_le",
        "maj_par",
        "maj_le",
        "agent_actif",
        "nb_membres",
        "motif_suspension",
        "nom_modele",
        "cree_par_mail",
        "team_admins",
        "team_admins_mail",
    )
    assert all("attestation" not in col and "commission" not in col for col in columns)
    assert {"capacites_attribuees", "outils_declares"}.isdisjoint(columns)
    active = dict(zip(columns, rows[1], strict=True))
    suspended = dict(zip(columns, rows[2], strict=True))
    assert active["lumi"] == "=1+1" and inventory["A2"].data_type == "s"
    assert active["etat"] == "actif" and active["agent_actif"] is True
    assert suspended["etat"] == "suspendu"
    assert suspended["motif_suspension"] == "Capability unavailable"
    assert suspended["lumi"] == "Météo\nFrance"
    assert suspended["agent_actif"] is False
    assert active["nom_modele"] == "Sample template"
    assert suspended["nom_modele"] == "Fixed template"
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
    assert date_range.gte is not None
    first_month = date_range.gte.strftime("%Y-%m")
    assert columns[16:21] == tuple(
        f"{first_month} {metric}"
        for metric in (
            "conversations",
            "tours",
            "utilisateurs",
            "tokens",
            "minutes_calcul",
        )
    )
    assert len(columns) == 16 + 5 * 12
    assert len(rows) == 3
    assert rows[1][16:21] == (2, 3, 2, 12, 0.3)
    assert rows[2][16:21] == (None, 1, 1, None, None)
    assert all(value is None for value in rows[1][21:])
    assert agents_book["About"]["A1"].value == "Generated at"
    assert agents_book["About"]["B1"].value


@pytest.mark.asyncio
async def test_compliance_keeps_admin_names_and_emails_paired_when_lists_wrap(
    export_app, monkeypatch
):
    app, rebac, _, _, directory, _ = export_app
    original_relations = rebac.list_direct_relations.side_effect

    long_name = "Madeleine Anne-Marie de Hauteclocque-Desmarais"

    async def relations(team, **kwargs):
        existing = await original_relations(team, **kwargs)
        if team.id == "north":
            existing.extend(
                Relation(
                    RebacReference(Resource.USER, uid), RelationType.TEAM_ADMIN, team
                )
                for uid in ("admin-long", "admin-b", "admin-c")
            )
        return existing

    rebac.list_direct_relations.side_effect = relations
    directory.return_value.update(
        {
            "admin-long": UserSummary(
                id="admin-long", first_name=long_name, email="madeleine@example.test"
            ),
            "admin-b": UserSummary(id="admin-b", first_name="Bernard"),
            "admin-c": UserSummary(
                id="admin-c", first_name="Céline", email="celine@example.test"
            ),
        }
    )
    monkeypatch.setattr(
        "control_plane_backend.compliance.workbook.EXCEL_CELL_LINE_BREAKS", 1
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export", params={"months": 1})

    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as archive:
        for filename, prefix in (("equipes.xlsx", ""), ("agents.xlsx", "team_")):
            sheet = load_workbook(BytesIO(archive.read(filename))).active
            assert sheet is not None
            headers, north, *_ = sheet.values
            start = headers.index(f"{prefix}admins")
            assert headers[start : start + 6] == (
                f"{prefix}admins",
                f"{prefix}admins_mail",
                f"{prefix}admins (2)",
                f"{prefix}admins_mail (2)",
                f"{prefix}admins (3)",
                f"{prefix}admins_mail (3)",
            )
            assert north[start : start + 6] == (
                "Alice\nBernard",
                "alice@example.test\n",
                "Céline",
                "celine@example.test",
                long_name,
                "madeleine@example.test",
            )
            assert f"{prefix}admins (4)" not in headers
            assert sheet.cell(row=2, column=start + 5).alignment.wrap_text is True
            assert sheet.cell(row=2, column=start + 6).alignment.vertical == "top"


@pytest.mark.asyncio
async def test_compliance_keeps_same_name_agents_and_omits_unresolved_account_ids(
    export_app,
):
    app, _, _, store, directory, _ = export_app
    agents = store.list_all.return_value
    for agent in agents:
        agent.display_name = "Shared name"
        agent.team_id = TeamId("north")
    directory.return_value = {
        "admin": UserSummary(id="admin", username="admin"),
        "creator": UserSummary(id="creator"),
    }
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export", params={"months": 1})

    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as archive:
        teams = load_workbook(BytesIO(archive.read("equipes.xlsx")))["Équipes"]
        inventory = load_workbook(BytesIO(archive.read("agents.xlsx")))["Inventaire"]
    headers, north, _ = teams.values
    team = dict(zip(headers, north, strict=True))
    assert team["admins"] == "Nom indisponible"
    assert team["lumis"] == "Shared name\nShared name"
    assert inventory.auto_filter.ref is not None
    assert range_boundaries(inventory.auto_filter.ref)[3] == 3
    headers, first_row, second_row, *_ = inventory.values
    first = dict(zip(headers, first_row, strict=True))
    second = dict(zip(headers, second_row, strict=True))
    assert first["lumi"] == second["lumi"] == "Shared name"
    assert first["equipe"] == second["equipe"] == "North"
    assert first["cree_par"] is None and second["cree_par"] is None
    assert first["maj_par"] is None
    turns = next(header for header in headers if str(header).endswith(" tours"))
    assert (first[turns], second[turns]) == (3, 1)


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
    assert not any("lumis_ids" in str(header) for header in headers)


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
    assert workbook.sheetnames == ["Inventaire", "À propos"]
    assert len(rows) == last_data_row == 3
    notes = {
        row[0]: row[1] for row in workbook["À propos"].values if isinstance(row[0], str)
    }
    assert notes["Début de l'usage (inclus)"] == period.gte.isoformat()
    assert notes["Fin de l'usage (exclue)"] == period.lt.isoformat()
    observed_months = {
        str(header).split()[0] for header in rows[0] if str(header).endswith(" tokens")
    }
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


@pytest.mark.parametrize("limit", ["MAX_AGENT_MONTHS", "EXCEL_MAX_COLUMNS"])
@pytest.mark.asyncio
async def test_oversized_compliance_period_stops_before_reading_usage(
    export_app, monkeypatch, limit
):
    app, *_, kpi_store = export_app
    monkeypatch.setattr(api, limit, 1)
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
