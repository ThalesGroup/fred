# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import asyncio
from csv import reader as csv_reader
from datetime import date, datetime, timedelta
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from zipfile import ZipFile

import anyio
import pytest
from control_plane_backend.agent_instances.store import AgentInstanceRecord
from control_plane_backend.app.dependencies import get_application_container
from control_plane_backend.compliance import agent_tools, api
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
from fred_core.kpi.kpi_reader_structures import (
    TIMESTAMP,
    AggValue,
    KPIQueryResult,
    KPIRow,
)
from fred_core.teams.metadata_store import TeamMetadata
from httpx import ASGITransport, AsyncClient
from openpyxl import load_workbook
from openpyxl.utils.cell import get_column_letter, range_boundaries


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
            selected_capability_ids=["team_wiki", "retired-tool"]
            if agent_id == "a"
            else None,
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
            (RelationType.TEAM_MEMBER, "admin"),
            (RelationType.TEAM_EDITOR, "editor"),
            (RelationType.TEAM_MEMBER, "editor"),
            (RelationType.TEAM_ANALYST, "analyst"),
            (RelationType.PENDING_TEAM_ADMIN, "pending"),
            (RelationType.TEAM_MEMBER, "member"),
        ],
    }
    directory = AsyncMock(
        return_value={
            "admin": UserSummary(
                id="admin", first_name="Alice", email="alice@example.test"
            ),
            "editor": UserSummary(id="editor", first_name="Eric"),
            "analyst": UserSummary(id="analyst", first_name="Ana"),
            "pending": UserSummary(id="pending", first_name="Paula"),
            "member": UserSummary(id="member", first_name="Morgan"),
            "creator": UserSummary(
                id="creator", username="fred-creator", email="creator@example.test"
            ),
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
        instance_key = "dims.agent_instance_id"
        selected_ids = next(
            node.values for node in query.where.all if node.field == instance_key
        )
        assert selected_ids is not None
        groups = [group.name for group in query.group_by]
        assert groups in ([instance_key], [instance_key, TIMESTAMP])
        metrics = {agg.alias: (agg.op, agg.field) for agg in query.select}
        assert metrics["conversations"] == ("distinct", "dims.session_id")
        assert metrics["accounts"] == ("distinct", "dims.user_id")
        assert metrics["duration_ms"] == ("sum", "metric.value")
        first_month = date_range.gte.replace(day=1)
        next_month = (first_month + timedelta(days=32)).replace(day=1)
        has_next_month = next_month < date_range.lt
        first_values: dict[str, AggValue] = {
            "accounts": 2,
            "conversations": 2,
            "input": 7,
            "output": 5,
            "turns_with_tokens": 2,
            "duration_ms": 15_000,
            "turns_with_duration": 3,
        }
        if groups == [instance_key]:
            totals = first_values.copy()
            if has_next_month:
                totals.update(
                    accounts=3,
                    conversations=3,
                    input=15,
                    output=13,
                    turns_with_tokens=4,
                    duration_ms=30_000,
                    turns_with_duration=7,
                )
            totals_rows = [
                KPIRow(
                    key={instance_key: "a"},
                    count=7 if has_next_month else 3,
                    values=totals,
                ),
                KPIRow(key={instance_key: "b"}, count=1, values={"accounts": 1}),
            ]
            return KPIQueryResult(
                rows=[
                    row for row in totals_rows if row.text(instance_key) in selected_ids
                ]
            )
        rows = [
            KPIRow(
                key={TIMESTAMP: first_month, instance_key: "a"},
                count=3,
                values=first_values,
            ),
            KPIRow(
                key={TIMESTAMP: first_month, instance_key: "b"},
                count=1,
                values={"accounts": 1},
            ),
        ]
        if has_next_month:
            rows.append(
                KPIRow(
                    key={TIMESTAMP: next_month, instance_key: "a"},
                    count=4,
                    values=first_values
                    | {"input": 8, "output": 8, "turns_with_duration": 4},
                )
            )
        return KPIQueryResult(
            rows=[row for row in rows if row.text(instance_key) in selected_ids]
        )

    async def authorize(user, permission, resource, *, consistency_token):
        assert permission is OrganizationPermission.CAN_EXPORT_COMPLIANCE
        assert resource == ORGANIZATION_ID
        assert consistency_token == RebacEngine.HIGHER_CONSISTENCY
        if user.uid not in {"platform-admin", "compliance-officer"}:
            raise HTTPException(403)

    async def has_permission(_team, _permission, capability, **_kwargs):
        return capability.id != "retired-tool"

    rebac = Mock(
        enabled=True,
        list_direct_relations=AsyncMock(side_effect=relations),
        check_user_permission_or_raise=AsyncMock(side_effect=authorize),
        lookup_resources=AsyncMock(return_value=[]),
        has_permission=AsyncMock(side_effect=has_permission),
    )
    kpi_store = Mock(query=Mock(side_effect=kpi_rows))
    container = SimpleNamespace(
        get_rebac_engine=lambda: rebac,
        get_team_metadata_store=lambda: team_store,
        get_agent_instance_store=lambda: agents,
        get_kpi_store=lambda: kpi_store,
    )
    monkeypatch.setattr(api, "build_user_service_dependencies", lambda _: None)
    monkeypatch.setattr(api, "get_users_by_ids", directory)
    product_deps = SimpleNamespace(
        team_dependencies=SimpleNamespace(rebac=rebac),
        configuration=SimpleNamespace(
            platform=SimpleNamespace(
                runtime_catalog_sources=[
                    RuntimeCatalogSourceConfig(
                        runtime_id="pod", base_url="http://runtime"
                    )
                ]
            )
        ),
    )
    monkeypatch.setattr(
        api, "build_product_service_dependencies", lambda _: product_deps
    )
    monkeypatch.setattr(
        agent_tools, "list_agent_defaults", AsyncMock(return_value={"web_research"})
    )

    def capability(capability_id, name, **settings):
        return {
            "id": capability_id,
            "name": name,
            "description": "Catalog description",
            "version": "1",
            "icon": "handyman",
            **settings,
        }

    document_access = capability("document_access", "capability.document_access.name")
    catalog = [
        {
            "template_agent_id": "template",
            "kind": "react",
            "default_capability_ids": [],
            "available_capabilities": [
                capability("team_wiki", "capability.team_wiki.name"),
                capability("retired-tool", "Legacy document reader"),
                capability(
                    "web_research",
                    "capability.web_research.name",
                    supports_default_activation=True,
                ),
                document_access,
            ],
        },
        {
            "template_agent_id": "fixed",
            "kind": "graph",
            "supports_capabilities": False,
            "default_capability_ids": ["document_access"],
            "available_capabilities": [document_access],
        },
    ]
    monkeypatch.setattr(
        agent_tools, "fetch_runtime_template_catalog", AsyncMock(return_value=catalog)
    )
    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[get_application_container] = lambda: container
    app.dependency_overrides[get_current_user] = lambda: KeycloakUser(
        uid="platform-admin", username="admin", roles=[]
    )
    return app, rebac, team_store, agents, directory, kpi_store


@pytest.mark.parametrize(
    ("uid", "lang"), [("platform-admin", "en"), ("compliance-officer", "fr")]
)
@pytest.mark.asyncio
async def test_compliance_exports_inventories_period_totals_and_monthly_usage(
    export_app,
    uid: str,
    lang: str,
) -> None:
    app, rebac, _, agents, directory, kpi_store = export_app
    app.dependency_overrides[get_current_user] = lambda: KeycloakUser(
        uid=uid, username=uid, roles=[]
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/admin/compliance/export",
            params={
                "lang": lang,
                "agents_nickname_singular": "Lumi",
                "agents_nickname_plural": "Lumis",
            },
        )

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-type"] == "application/zip"
    agents.list_all.assert_awaited_once_with(
        team_ids=["north", "south"], limit=api.MAX_AGENT_MONTHS // 12 + 1
    )
    directory.assert_awaited_once_with(
        {"admin", "editor", "analyst", "pending", "member", "creator", "last-editor"},
        None,
    )
    catalog_fetch = agent_tools.fetch_runtime_template_catalog
    assert isinstance(catalog_fetch, AsyncMock)
    catalog_fetch.assert_awaited_once_with("http://runtime", include_non_public=True)
    rebac.lookup_resources.assert_not_awaited()
    assert {
        (call.args[0].id, call.args[2].id)
        for call in rebac.has_permission.await_args_list
    } == {
        ("north", "team_wiki"),
        ("north", "retired-tool"),
        ("north", "web_research"),
    }
    teams_filename = "teams.xlsx" if lang == "en" else "equipes.xlsx"
    teams_sheet = "Teams" if lang == "en" else "Équipes"
    inventory_sheet = "Inventory" if lang == "en" else "Inventaire"
    period_sheet = "Period" if lang == "en" else "Période"
    monthly_sheet = "By month" if lang == "en" else "Par mois"
    about_sheet = "About" if lang == "en" else "À propos"
    with ZipFile(BytesIO(response.content)) as archive:
        assert archive.namelist() == [teams_filename, "lumis.xlsx", "usage.xlsx"]
        teams_book = load_workbook(BytesIO(archive.read(teams_filename)))
        agents_book = load_workbook(BytesIO(archive.read("lumis.xlsx")))
        usage_book = load_workbook(BytesIO(archive.read("usage.xlsx")))
    assert teams_book.sheetnames == [teams_sheet]
    teams = teams_book[teams_sheet]
    assert teams.auto_filter.ref == "A1:M3"
    assert teams.freeze_panes == "B2"
    assert [row[0].value for row in teams] == ["Team name", "North", "South"]
    headers, north, south = teams.values
    team_columns = tuple(str(header) for header in headers)
    assert team_columns == (
        "Team name",
        "Team description",
        "Team visibility",
        "Team joining mode",
        "Team administrator names",
        "Team administrator email addresses",
        "Team editor names",
        "Other team member names",
        "Number of agents",
        "Team creation timestamp",
        "Workspace type",
        "Number of team members",
        "Agent names",
    )
    team = dict(zip(team_columns, north, strict=True))
    assert team["Number of agents"] == 1 and team["Number of team members"] == 5
    assert team["Team creation timestamp"] == "2026-01-01T00:00:00+00:00"
    assert team["Team administrator names"] == "Alice"
    assert team["Team administrator email addresses"] == "alice@example.test"
    assert team["Team editor names"] == "Alice\nEric"
    assert team["Other team member names"] == "Ana\nMorgan\nPaula"
    assert team["Agent names"] == "=1+1" and teams["M2"].data_type == "s"
    assert south[team_columns.index("Team administrator names")] is None
    assert south[team_columns.index("Agent names")] == "Météo France"
    assert agents_book.sheetnames == [inventory_sheet]
    inventory = agents_book[inventory_sheet]
    assert inventory.auto_filter.ref is not None
    assert inventory.freeze_panes == "B2"
    rows = list(inventory.values)
    columns = tuple(str(header) for header in rows[0])
    assert range_boundaries(inventory.auto_filter.ref) == (1, 1, len(columns), 3)
    assert columns == (
        "Agent name",
        "Owning team",
        "Workspace type",
        "Agent description",
        "Agent status",
        "Creator name",
        "Agent creation timestamp",
        "Last editor name",
        "Last modification timestamp",
        "Agent enabled",
        "Number of team members",
        "Creator email address",
        "Team administrator names",
        "Team administrator email addresses",
        "Assigned capabilities",
        "Active tools",
        "Total conversations",
        "Total conversation turns",
        "Total tokens used",
        "Total compute time (minutes)",
    )
    active = dict(zip(columns, rows[1], strict=True))
    suspended = dict(zip(columns, rows[2], strict=True))
    assert active["Agent name"] == "=1+1" and inventory["A2"].data_type == "s"
    assert active["Agent status"] == "actif" and active["Agent enabled"] is True
    assert suspended["Agent status"] == "suspendu"
    assert suspended["Agent name"] == "Météo\nFrance"
    assert suspended["Agent enabled"] is False
    assert active["Creator name"] == "fred-creator"
    assert active["Creator email address"] == "creator@example.test"
    assert active["Last editor name"] == "Camille"
    assert active["Last modification timestamp"] == "2026-01-03T10:00:00+00:00"
    assert suspended["Last editor name"] is None
    assert (
        active["Team administrator names"] == "Alice"
        and active["Team administrator email addresses"] == "alice@example.test"
    )
    wiki = "Wiki d'équipe" if lang == "fr" else "Team wiki"
    web = "Rechercher sur le Web" if lang == "fr" else "Search the web"
    assert active["Assigned capabilities"] == f"Legacy document reader\n{wiki}"
    assert active["Active tools"] == f"{web}\n{wiki}"
    assert suspended["Assigned capabilities"] == "Documents"
    assert suspended["Active tools"] == ("Aucun" if lang == "fr" else "None")
    assert rows[1][16:] == (3, 7, 28, 0.5)
    assert rows[2][16:] == (None, 1, None, None)
    assert len(rows) == 3
    assert kpi_store.query.call_count == 2
    date_range = next(
        node for node in kpi_store.query.call_args.args[0].where.all if node.is_range
    )
    assert date_range.lt is not None and date_range.lt.day == 1
    assert date_range.gte is not None
    first_month = date_range.gte.strftime("%Y-%m")
    assert usage_book.sheetnames == [period_sheet, monthly_sheet, about_sheet]
    period = usage_book[period_sheet]
    assert period.auto_filter.ref == "A1:G3"
    period_headers, north_totals, south_totals = period.values
    assert period_headers == (
        "Agent name",
        "Owning team",
        "Total conversations",
        "Total conversation turns",
        "Total tokens used",
        "Total compute time (minutes)",
        "Unique users over the period",
    )
    assert north_totals == ("=1+1", "North", 3, 7, 28, 0.5, 3)
    assert south_totals == ("Météo\nFrance", "South", None, 1, None, None, 1)

    usage_sheet = usage_book[monthly_sheet]
    assert usage_sheet.auto_filter.ref is not None
    assert range_boundaries(usage_sheet.auto_filter.ref) == (1, 1, 2 + 5 * 12, 3)
    headers, north_usage, south_usage = usage_sheet.values
    assert headers[:2] == ("Agent name", "Owning team")
    assert north_usage[:2] == ("=1+1", "North")
    assert south_usage[:2] == ("Météo\nFrance", "South")
    assert headers[2:7] == tuple(
        f"{first_month} {metric}"
        for metric in (
            "Conversations",
            "Conversation turns",
            "Unique users",
            "Tokens used",
            "Compute time (minutes)",
        )
    )
    assert north_usage[2:7] == (2, 3, 2, 12, 0.3)
    assert north_usage[7:12] == (2, 4, 2, 16, 0.3)
    assert south_usage[2:7] == (None, 1, 1, None, None)
    assert all(value is None for value in north_usage[12:])
    assert usage_book[about_sheet]["A1"].value == (
        "Generated at" if lang == "en" else "Généré le"
    )
    assert usage_book[about_sheet]["B1"].value


@pytest.mark.asyncio
async def test_compliance_batches_kpi_reads_by_exported_agent(export_app, monkeypatch):
    app, *_, kpi_store = export_app
    monkeypatch.setattr(api, "AGENT_IDS_PER_USAGE_QUERY", 1)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export", params={"lang": "en"})

    assert response.status_code == 200
    queries = [call.args[0] for call in kpi_store.query.call_args_list]
    scopes = {
        (
            len(query.group_by),
            tuple(
                next(
                    node.values
                    for node in query.where.all
                    if node.field == "dims.agent_instance_id"
                )
            ),
        )
        for query in queries
    }
    assert len(queries) == 4
    assert scopes == {(1, ("a",)), (2, ("a",)), (1, ("b",)), (2, ("b",))}
    with ZipFile(BytesIO(response.content)) as archive:
        usage = load_workbook(BytesIO(archive.read("usage.xlsx")))
    assert usage["Period"]["G2"].value == 3
    assert usage["Period"]["G3"].value == 1


@pytest.mark.parametrize("failure", ["runtime outage", "malformed catalog"])
@pytest.mark.asyncio
async def test_compliance_preserves_known_assignments_during_catalog_outage(
    export_app, monkeypatch, failure: str
) -> None:
    app, rebac, *_ = export_app
    if failure == "malformed catalog":
        http_response = Mock()
        http_response.json.return_value = None
        http_client = AsyncMock()
        http_client.__aenter__.return_value.get.return_value = http_response
        monkeypatch.setattr(
            product_service.httpx, "AsyncClient", lambda **_: http_client
        )
        monkeypatch.setattr(
            agent_tools,
            "fetch_runtime_template_catalog",
            product_service.fetch_runtime_template_catalog,
        )
    else:
        monkeypatch.setattr(
            agent_tools,
            "fetch_runtime_template_catalog",
            AsyncMock(side_effect=RuntimeError("Simulated runtime outage")),
        )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export", params={"lang": "en"})

    assert response.status_code == 200
    rebac.has_permission.assert_not_awaited()
    with ZipFile(BytesIO(response.content)) as archive:
        inventory = load_workbook(BytesIO(archive.read("agents.xlsx")))["Inventory"]
    headers, active, suspended = inventory.values
    assert (
        active[headers.index("Assigned capabilities")] == "Name unavailable\nTeam wiki"
    )
    assert active[headers.index("Active tools")] == "Unavailable"
    assert suspended[headers.index("Assigned capabilities")] == "Unavailable"
    assert suspended[headers.index("Active tools")] == "None"


@pytest.mark.asyncio
async def test_compliance_keeps_other_teams_when_a_tool_grant_lookup_fails(
    export_app,
) -> None:
    app, rebac, _, agent_store, *_ = export_app
    south_agent = agent_store.list_all.return_value[1]
    south_agent.enabled = True
    south_agent.suspension_reason = None

    async def check_team(team, *_args, **_kwargs):
        if team.id == "north":
            raise TimeoutError
        return True

    rebac.has_permission.side_effect = check_team
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export", params={"lang": "en"})

    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as archive:
        assert archive.namelist() == ["teams.xlsx", "agents.xlsx", "usage.xlsx"]
        inventory = load_workbook(BytesIO(archive.read("agents.xlsx")))["Inventory"]
    headers, north, south = inventory.values
    assert (
        north[headers.index("Assigned capabilities")]
        == "Legacy document reader\nTeam wiki"
    )
    assert north[headers.index("Active tools")] == "Unavailable"
    assert south[headers.index("Active tools")] == "Documents"


@pytest.mark.asyncio
async def test_defaults_failure_does_not_start_catalog_work(export_app, monkeypatch):
    app, *_ = export_app
    monkeypatch.setattr(
        agent_tools,
        "list_agent_defaults",
        AsyncMock(side_effect=RuntimeError("Defaults unavailable")),
    )
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        response = await client.get("/admin/compliance/export")

    assert response.status_code == 500
    catalog_fetch = agent_tools.fetch_runtime_template_catalog
    assert isinstance(catalog_fetch, AsyncMock)
    catalog_fetch.assert_not_awaited()


@pytest.mark.parametrize("failed_grain", ["period", "month"])
@pytest.mark.asyncio
async def test_compliance_keeps_usage_when_one_aggregation_fails(
    export_app, failed_grain: str
) -> None:
    app, *_, kpi_store = export_app
    available_query = kpi_store.query.side_effect

    def query(rows_query):
        grain = "month" if len(rows_query.group_by) == 2 else "period"
        if grain == failed_grain:
            raise RuntimeError("Simulated analytics outage")
        return available_query(rows_query)

    kpi_store.query.side_effect = query
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export", params={"lang": "en"})

    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as archive:
        workbook = load_workbook(BytesIO(archive.read("usage.xlsx")))
    assert workbook["Period"]["D2"].value == (None if failed_grain == "period" else 7)
    assert workbook["Period"]["G2"].value == (None if failed_grain == "period" else 3)
    assert workbook["By month"]["D2"].value == (None if failed_grain == "month" else 3)
    notes = {
        label: value
        for label, value in workbook["About"].values
        if isinstance(label, str)
    }
    source = (
        "Monthly usage source" if failed_grain == "month" else "Period totals source"
    )
    assert notes[source] == "Unavailable"
    blank_usage = notes["Blank usage cells"]
    usage_reads = notes["Usage reads"]
    assert isinstance(blank_usage, str) and "unavailable" in blank_usage
    assert isinstance(usage_reads, str) and "separately" in usage_reads


@pytest.mark.parametrize(
    ("nickname", "filename"),
    [
        ("../Éclaireurs\\ IA", "éclaireurs ia.xlsx"),
        ("Assistants\u00a0IA", "assistants\u00a0ia.xlsx"),
        ("Equipe\u017f", "agents.xlsx"),
        ("CON", "agents.xlsx"),
        ("Usage", "agents.xlsx"),
    ],
)
@pytest.mark.asyncio
async def test_compliance_zip_uses_a_safe_workbook_filename(
    export_app, nickname: str, filename: str
) -> None:
    app, *_ = export_app
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/admin/compliance/export",
            params={"agents_nickname_plural": nickname},
        )

    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as archive:
        assert archive.namelist() == ["equipes.xlsx", filename, "usage.xlsx"]


@pytest.mark.parametrize(
    "limit",
    [None, "lines", "width", "characters"],
    ids=["wide-contact", "line-limit", "column-limit", "text-limit"],
)
@pytest.mark.asyncio
async def test_compliance_keeps_admin_contacts_paired_at_the_excel_cell_limit(
    export_app, monkeypatch, limit
):
    app, rebac, _, _, directory, _ = export_app
    original_relations = rebac.list_direct_relations.side_effect

    long_name = "Madeleine Anne-Marie de Hauteclocque-Desmarais"
    domain = (
        "example.test" if limit != "width" else ("w" * 40 + ".") * 2 + "example.test"
    )
    long_email = f"{'W' * 50}@{domain}"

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
                id="admin-long", first_name=long_name, email=long_email
            ),
            "admin-b": UserSummary(id="admin-b", first_name="Bernard"),
            "admin-c": UserSummary(
                id="admin-c", first_name="Céline", email="celine@example.test"
            ),
        }
    )
    if limit == "lines":
        monkeypatch.setattr(
            "control_plane_backend.compliance.workbook.EXCEL_CELL_LINE_BREAKS", 1
        )
    if limit == "characters":
        monkeypatch.setattr(
            "control_plane_backend.compliance.workbook.EXCEL_CELL_LENGTH", 72
        )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export", params={"months": 1})

    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as archive:
        teams = load_workbook(BytesIO(archive.read("equipes.xlsx")))
        inventory = load_workbook(BytesIO(archive.read("agents.xlsx")))["Inventaire"]

    admin_headers = (
        "Team administrator names",
        "Team administrator email addresses",
    )
    names = ("Alice", "Bernard", "Céline", long_name)
    emails = ("alice@example.test", "", "celine@example.test", long_email)
    headers, north, *_ = teams["Équipes"].values
    start = headers.index(admin_headers[0])
    assert headers[start : start + 2] == admin_headers
    assert len(headers) == 13
    assert all(" (2)" not in str(header) for header in headers)
    if limit is not None:
        assert north[start : start + 2] == ("Voir Détail des listes",) * 2
        details = teams["Détail des listes"]
        assert list(details.values) == [
            ("Team name", "List", "Name", "Email address"),
            *(
                ("North", admin_headers[0], name, email or None)
                for name, email in zip(names, emails, strict=True)
            ),
        ]
    else:
        assert north[start : start + 2] == (
            "\n".join(names),
            "\n".join(emails),
        )
        assert teams.sheetnames == ["Équipes"]

    headers, north, *_ = inventory.values
    start = headers.index(admin_headers[0])
    if limit is None:
        expected_headers = admin_headers
        contacts = ("\n".join(names), "\n".join(emails))
    else:
        expected_headers = (*admin_headers, *(f"{name} (2)" for name in admin_headers))
        split_at = 2 if limit == "lines" else 3
        contacts = (
            "\n".join(names[:split_at]),
            "\n".join(emails[:split_at]),
            "\n".join(names[split_at:]),
            "\n".join(emails[split_at:]),
        )
    assert (
        tuple(
            header
            for header in headers
            if str(header).startswith("Team administrator ")
        )
        == expected_headers
    )
    assert north[start : start + len(expected_headers)] == contacts
    email_column = start + len(expected_headers)
    email_cell = inventory.cell(row=2, column=email_column)
    assert email_cell.alignment.wrap_text is True
    assert email_cell.alignment.vertical == "top"
    width = inventory.column_dimensions[get_column_letter(email_column)].width
    assert width == 255 if limit == "width" else width > 100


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
    assert team["Team administrator names"] == "Nom indisponible"
    assert team["Agent names"] == "Shared name\nShared name"
    assert inventory.auto_filter.ref is not None
    assert range_boundaries(inventory.auto_filter.ref)[3] == 3
    headers, first_row, second_row, *_ = inventory.values
    first = dict(zip(headers, first_row, strict=True))
    second = dict(zip(headers, second_row, strict=True))
    assert first["Agent name"] == second["Agent name"] == "Shared name"
    assert first["Owning team"] == second["Owning team"] == "North"
    assert first["Creator name"] is None and second["Creator name"] is None
    assert first["Last editor name"] is None
    assert (first["Total conversation turns"], second["Total conversation turns"]) == (
        3,
        1,
    )


@pytest.mark.parametrize("admin_count", [60, 260])
@pytest.mark.asyncio
async def test_team_workbook_keeps_long_rosters_in_fixed_columns(
    export_app, admin_count
):
    app, rebac, _, _, directory, _ = export_app
    expected: dict[str, list[str]] = {"Team administrator email addresses": []}
    roles: list[tuple[str, RelationType]] = []
    for relation, header in (
        (RelationType.TEAM_ADMIN, "Team administrator names"),
        (RelationType.TEAM_EDITOR, "Team editor names"),
        (RelationType.TEAM_MEMBER, "Other team member names"),
    ):
        names = expected.setdefault(header, [])
        role = relation.value.removeprefix("team_")
        count = admin_count if relation == RelationType.TEAM_ADMIN else 260
        for index in range(count):
            user_id = f"{role}-{index:03d}"
            name = f"Collaborative inventory {role} {index:03d}"
            if index == 97:
                name = f'{name} | "Operations"'
            email = f"{user_id}@example.test"
            directory.return_value[user_id] = UserSummary(
                id=user_id, first_name=name, email=email
            )
            roles.append((user_id, relation))
            names.append(name)
            if relation == RelationType.TEAM_ADMIN:
                expected["Team administrator email addresses"].append(email)

    async def relations(team, **_kwargs):
        if team.id != "north":
            return []
        return [
            Relation(RebacReference(Resource.USER, user_id), relation, team)
            for user_id, relation in roles
        ]

    rebac.list_direct_relations.side_effect = relations
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/admin/compliance/export", params={"months": 1, "lang": "en"}
        )

    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as archive:
        workbook = load_workbook(BytesIO(archive.read("teams.xlsx")))
    assert workbook.sheetnames == ["Teams", "List details"]
    headers, north, _ = workbook["Teams"].values
    assert len(headers) == 13
    fields = dict(zip(headers, north, strict=True))
    admin_names = "Team administrator names"
    admin_emails = "Team administrator email addresses"
    assert fields[admin_names] == fields[admin_emails] == "See List details"
    assert list(workbook["List details"].values) == [
        ("Team name", "List", "Name", "Email address"),
        *(
            ("North", admin_names, name, email)
            for name, email in zip(
                expected[admin_names], expected[admin_emails], strict=True
            )
        ),
    ]
    for header in ("Team editor names", "Other team member names"):
        assert (
            next(csv_reader([str(fields[header])], delimiter="|")) == expected[header]
        )
    assert fields["Number of team members"] == admin_count + 520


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
    assert "Agent names (2)" not in fields
    assert fields["Agent names"] == "See List details"
    assert fields["Number of agents"] == 260
    details = workbook["List details"]
    assert details.auto_filter.ref == "A1:C261"
    assert list(details.values) == [
        ("Team name", "List", "Name"),
        *(("North", "Agent names", agent.display_name) for agent in agents),
    ]


@pytest.mark.asyncio
async def test_team_workbook_preserves_a_single_oversized_address(export_app):
    app, _, _, _, directory, _ = export_app
    address = f"{'W' * 50}@{'w' * 50}.{'w' * 50}.example.test"
    directory.return_value["admin"].email = address

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export", params={"lang": "en"})

    assert response.status_code == 200
    with ZipFile(BytesIO(response.content)) as archive:
        workbook = load_workbook(BytesIO(archive.read("teams.xlsx")))
    headers, north, _ = workbook["Teams"].values
    start = headers.index("Team administrator names")
    assert north[start : start + 2] == ("See List details",) * 2
    assert list(workbook["List details"].values)[1] == (
        "North",
        "Team administrator names",
        "Alice",
        address,
    )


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
    ranges = [
        next(node for node in call.args[0].where.all if node.is_range)
        for call in kpi_store.query.call_args_list
    ]
    assert len(ranges) == 2 and ranges[0] == ranges[1]
    period = ranges[0]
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
        workbook = load_workbook(BytesIO(archive.read("usage.xlsx")))
    worksheet = workbook["Par mois"]
    assert worksheet.auto_filter.ref is not None
    last_data_row = range_boundaries(worksheet.auto_filter.ref)[3]
    rows = list(worksheet.values)
    assert workbook.sheetnames == ["Période", "Par mois", "À propos"]
    assert len(rows) == last_data_row == 3
    notes = {
        row[0]: row[1] for row in workbook["À propos"].values if isinstance(row[0], str)
    }
    assert notes["Début de l'usage (inclus)"] == period.gte.isoformat()
    assert notes["Fin de l'usage (exclue)"] == period.lt.isoformat()
    observed_months = {
        str(header).split()[0]
        for header in rows[0]
        if str(header).endswith(" Tokens used")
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
    app, rebac, _, agents, _, kpi_store = export_app
    monkeypatch.setattr(api, limit, 1)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/admin/compliance/export")
    assert response.status_code == 413
    if limit == "MAX_AGENT_MONTHS":
        agents.list_all.assert_awaited_once_with(team_ids=["north", "south"], limit=1)
    else:
        agents.list_all.assert_not_awaited()
    rebac.list_direct_relations.assert_not_awaited()
    kpi_store.query.assert_not_called()


@pytest.mark.asyncio
async def test_export_slot_follows_delivery_and_releases_on_cancel(
    export_app, monkeypatch
):
    app, *_ = export_app

    @app.middleware("http")
    async def pass_through_middleware(request, call_next):
        return await call_next(request)

    slots = anyio.CapacityLimiter(1)
    monkeypatch.setattr(api, "_exports", slots)
    content = b"x" * (api._EXPORT_CHUNK_BYTES + 1)
    monkeypatch.setattr(api, "build_archive", Mock(return_value=content))
    delivery = asyncio.Event()

    async def hold_delivery(scope, receive, send):
        async def send_body(message):
            if (
                b"x-test-hold" in dict(scope["headers"])
                and message["type"] == "http.response.body"
                and message.get("body")
            ):
                assert len(message["body"]) == api._EXPORT_CHUNK_BYTES
                delivery.set()
                await asyncio.Future()
            await send(message)

        await app(scope, receive, send_body)

    path = "/admin/compliance/export"
    async with AsyncClient(
        transport=ASGITransport(app=hold_delivery), base_url="http://test"
    ) as client:
        held = asyncio.create_task(client.get(path, headers={"x-test-hold": "true"}))
        try:
            await asyncio.wait_for(delivery.wait(), 5)
            busy = await client.get(path)
            assert busy.status_code == 429
            assert busy.json()["detail"] == "compliance_export_busy"
        finally:
            held.cancel()
            await asyncio.gather(held, return_exceptions=True)

        recovered = await client.get(path)
        assert recovered.content == content
        assert recovered.headers["content-length"] == str(len(content))
    assert slots.borrowed_tokens == 0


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
