# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Write the two compliance workbooks without retaining their cells in memory."""

from collections.abc import Iterable
from datetime import datetime, timezone
from io import BytesIO
from typing import Literal
from zipfile import ZipFile
from zoneinfo import ZoneInfo

from fred_core.common import TeamId
from fred_core.teams.metadata_store import TeamMetadata
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter

from control_plane_backend.agent_instances.store import AgentInstanceRecord
from control_plane_backend.kpi.export_texts import AgentLabels
from control_plane_backend.product.service import _RuntimeTemplatePayload
from control_plane_backend.users.schemas import UserSummary

REPORT_ZONE = ZoneInfo("Europe/Paris")
type CellValue = str | int | None
type Lang = Literal["en", "fr"]


def _text(lang: Lang, english: str, french: str) -> str:
    """Select the language requested for the workbook."""
    return french if lang == "fr" else english


def _append_sheet(
    workbook: Workbook,
    name: str,
    headers: tuple[str, ...],
    rows: Iterable[tuple[CellValue, ...]],
) -> None:
    """Write a filterable sheet and preserve user-supplied strings as text."""
    sheet = workbook.create_sheet(name)
    sheet.freeze_panes = "A2"

    def text_safe_cell(value: CellValue):
        if not isinstance(value, str):
            return WriteOnlyCell(sheet, value=value)
        cell = WriteOnlyCell(sheet, value=ILLEGAL_CHARACTERS_RE.sub("", value))
        cell.data_type = "s"
        return cell

    headings = []
    for index, value in enumerate(headers, 1):
        sheet.column_dimensions[get_column_letter(index)].width = max(
            20, min(42, len(value) + 4)
        )
        cell = text_safe_cell(value)
        cell.font = Font(bold=True)
        headings.append(cell)
    sheet.append(headings)
    last_row = 1
    for last_row, row in enumerate(rows, 2):
        sheet.append(text_safe_cell(value) for value in row)
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{last_row}"


def _stamp(value: datetime | None) -> str | None:
    """Write timezone-explicit, sortable timestamps, including SQLite's naive UTC values."""
    if value is None:
        return None
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat(
        timespec="seconds"
    )


def _person_name(person: UserSummary) -> str:
    """Use a stable account ID when the directory lacks a usable name."""
    return (
        " ".join(part for part in (person.first_name, person.last_name) if part)
        or person.username
        or person.id
    )


def _contact(person: UserSummary) -> str:
    """Render one administrator's name and directory email in the agent sheet."""
    name = _person_name(person)
    return f"{name} <{person.email}>" if person.email else name


def _listed(values: list[str] | None, empty: str) -> str | None:
    """Keep unknown declarations distinct from an explicitly empty list."""
    if values is None:
        return None
    return ", ".join(sorted(set(values))) or empty


def build_archive(
    teams: list[TeamMetadata],
    agents: list[AgentInstanceRecord],
    memberships: dict[TeamId, tuple[set[str], int | None]],
    users: dict[str, UserSummary],
    templates: dict[tuple[str, str], _RuntimeTemplatePayload],
    assigned: dict[str, list[str] | None],
    usage: dict[tuple[str, str], tuple[int, int, int | None]] | None,
    period: list[datetime],
    lang: Lang,
    generated_at: datetime,
    labels: AgentLabels,
) -> bytes:
    """Build two self-contained .xlsx files using current inventory and observed usage."""

    def t(english: str, french: str) -> str:
        return _text(lang, english, french)

    def person(uid: str) -> UserSummary:
        return users.get(uid) or UserSummary(id=uid)

    team_by_id = {team.id: team for team in teams}
    agents = sorted(
        agents,
        key=lambda agent: (
            team_by_id[agent.team_id].name.casefold(),
            agent.display_name.casefold(),
            agent.agent_instance_id,
        ),
    )
    team = t("Team", "Équipe")
    team_id = t("Team ID", "Identifiant de l'équipe")
    agent = labels.singular
    agent_id = t(f"{agent} ID", f"Identifiant - {agent}")
    admins = t("Team administrators", "Administrateurs de l'équipe")
    members = t("Team member count", "Effectif de l'équipe")
    created = t("Created at", "Date de création")
    description = t("Description", "Description")
    none = t("None", "Aucun")

    teams_book = Workbook(write_only=True)
    _append_sheet(
        teams_book,
        t("Teams", "Équipes"),
        (
            team,
            team_id,
            t("Space type", "Type d'espace"),
            description,
            t("Registry status", "État dans le registre"),
            t("Visibility", "Visibilité"),
            t("Joining mode", "Mode d'adhésion"),
            members,
            created,
        ),
        (
            (
                item.name,
                item.id,
                t("Collaborative", "Collaboratif"),
                item.description,
                t("Registered", "Inscrite"),
                item.visibility.value,
                item.joining_mode.value,
                memberships[item.id][1],
                _stamp(item.created_at),
            )
            for item in teams
        ),
    )
    _append_sheet(
        teams_book,
        t("Administrators", "Administrateurs"),
        (
            team,
            team_id,
            t("Name", "Nom"),
            t("Email", "E-mail"),
            t("Account ID", "Identifiant du compte"),
        ),
        (
            (item.name, item.id, _person_name(admin), admin.email, admin.id)
            for item in teams
            for admin in sorted(
                map(person, memberships[item.id][0]),
                key=lambda user: (_person_name(user).casefold(), user.id),
            )
        ),
    )
    _append_sheet(
        teams_book,
        t("Inventory by team", "Inventaire par équipe"),
        (team, team_id, agent, agent_id),
        (
            (
                team_by_id[item.team_id].name,
                item.team_id,
                item.display_name,
                item.agent_instance_id,
            )
            for item in agents
        ),
    )

    def agent_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in agents:
            template = templates.get((item.source_runtime_id, item.source_agent_id))
            creator = person(item.created_by) if item.created_by else None
            admin_ids, member_count = memberships[item.team_id]
            status = t("Disabled", "Désactivé")
            if item.is_suspended:
                status = t("Suspended", "Suspendu")
            elif item.enabled:
                status = t("Active", "Actif")
            yield (
                team_by_id[item.team_id].name,
                item.team_id,
                "\n".join(sorted(_contact(person(uid)) for uid in admin_ids)),
                member_count,
                item.display_name,
                item.agent_instance_id,
                item.description,
                status,
                item.suspension_reason,
                item.template_id,
                template.title if template else None,
                _listed(assigned[item.agent_instance_id], none),
                _listed(template.declared_tool_refs if template else None, none),
                _stamp(item.created_at),
                _person_name(creator) if creator else None,
                creator.email if creator else None,
                _stamp(item.updated_at),
                None,  # Attestation has no timestamp in the agent registry.
            )

    agents_book = Workbook(write_only=True)
    _append_sheet(
        agents_book,
        t("Inventory", "Inventaire"),
        (
            team,
            team_id,
            admins,
            members,
            agent,
            agent_id,
            description,
            t("Status", "État"),
            t("Suspension reason", "Motif de suspension"),
            t("Template ID", "Identifiant du modèle"),
            t("Template", "Modèle"),
            t("Assigned capabilities", "Capacités attribuées"),
            t("Declared tools", "Outils déclarés"),
            created,
            t("Creator", "Créateur"),
            t("Creator email", "E-mail du créateur"),
            t("Last modified", "Dernière modification"),
            t("Last attestation", "Dernière attestation"),
        ),
        agent_rows(),
    )
    month_labels = [month.strftime("%Y-%m") for month in period]
    usage_rows = usage or {}
    _append_sheet(
        agents_book,
        t("Monthly usage", "Usage mensuel"),
        (
            team,
            team_id,
            agent,
            agent_id,
            t("Month", "Mois"),
            t("Observed turns", "Tours observés"),
            t("Distinct observed accounts", "Comptes distincts observés"),
            t("Recorded tokens", "Jetons enregistrés"),
        ),
        (
            (
                team_by_id[item.team_id].name,
                item.team_id,
                item.display_name,
                item.agent_instance_id,
                month,
                *usage_rows.get((item.agent_instance_id, month), (None, None, None)),
            )
            for month in month_labels
            for item in agents
        ),
    )
    _append_sheet(
        agents_book,
        t("About", "À propos"),
        (t("Field", "Champ"), t("Value", "Valeur")),
        (
            (t("Generated at", "Généré le"), _stamp(generated_at)),
            (
                t("Reporting months", "Mois couverts par la demande"),
                f"{month_labels[0]} - {month_labels[-1]} ({REPORT_ZONE.key})",
            ),
            (
                t("KPI source", "Source KPI"),
                t("Unavailable", "Indisponible")
                if usage is None
                else t("Configured analytics store", "Stockage Analytics configuré"),
            ),
            (
                t("Blank usage cells", "Cellules d'usage vides"),
                t(
                    "No event or quantity recorded in the source. Full historical coverage is unverified.",
                    "Aucun événement ou volume enregistré dans la source. La couverture historique complète reste à vérifier.",
                ),
            ),
            (
                t("Account counts", "Comptage des comptes"),
                t(
                    "OpenSearch estimates distinct counts. PostgreSQL counts known account identifiers exactly.",
                    "OpenSearch estime le nombre de comptes distincts. PostgreSQL compte exactement les identifiants connus.",
                ),
            ),
            (
                t("Inventory scope", "Périmètre de l'inventaire"),
                t(
                    f"{labels.plural} registered in collaborative teams. Deletions remove their inventory records.",
                    f"{labels.plural} inscrits dans les équipes collaboratives. La suppression retire la fiche du registre.",
                ),
            ),
            (
                t("Attestation", "Attestation"),
                t(
                    "The agent registry has no attestation timestamp.",
                    "Le registre des agents ne contient aucune date d'attestation.",
                ),
            ),
        ),
    )

    output = BytesIO()
    with ZipFile(output, "w") as archive:
        for name, book in (
            ("equipes.xlsx" if lang == "fr" else "teams.xlsx", teams_book),
            ("agents.xlsx", agents_book),
        ):
            with archive.open(name, "w", force_zip64=True) as entry:
                book.save(entry)
    return output.getvalue()
