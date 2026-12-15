# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Write the two compliance workbooks without retaining their cells in memory."""

from collections import defaultdict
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
from openpyxl.styles import Alignment, Font
from openpyxl.utils import get_column_letter

from control_plane_backend.agent_instances.store import AgentInstanceRecord
from control_plane_backend.kpi.export_texts import AgentLabels
from control_plane_backend.product.service import _RuntimeTemplatePayload
from control_plane_backend.users.schemas import UserSummary

REPORT_ZONE = ZoneInfo("Europe/Paris")
EXCEL_CELL_LENGTH = 32_767
EXCEL_CELL_LINE_BREAKS = 253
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
    notes: tuple[tuple[str, str | None], ...] = (),
) -> None:
    """Write a filterable sheet and preserve user-supplied strings as text."""
    sheet = workbook.create_sheet(name)
    sheet.freeze_panes = "A2"
    wrapped = Alignment(wrap_text=True, vertical="top")

    def text_safe_cell(value: CellValue):
        if not isinstance(value, str):
            return WriteOnlyCell(sheet, value=value)
        cell = WriteOnlyCell(sheet, value=ILLEGAL_CHARACTERS_RE.sub("", value))
        cell.data_type = "s"
        if "\n" in value:
            cell.alignment = wrapped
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
        lines = max(
            (value.count("\n") for value in row if isinstance(value, str)), default=0
        )
        if lines:
            sheet.row_dimensions[last_row].height = min(409, 15 * (lines + 1))
        sheet.append(text_safe_cell(value) for value in row)
        if lines:
            del sheet.row_dimensions[
                last_row
            ]  # The XML row already carries its height.
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{last_row}"
    if notes:
        sheet.append(())
        for note in notes:
            sheet.append(text_safe_cell(value) for value in note)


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
    """Render one administrator's name and directory email together."""
    name = _person_name(person)
    return f"{name} <{person.email}>" if person.email else name


def _listed(values: list[str] | None, empty: str) -> str | None:
    """Keep unknown declarations distinct from an explicitly empty list."""
    if values is None:
        return None
    return ", ".join(sorted(set(values))) or empty


def _split_list(entries: Iterable[tuple[str, str]]) -> list[tuple[str, str]]:
    """Keep names and IDs together across as many Excel cells as needed."""
    parts = []
    current = ("", "")
    for label, uid in entries:
        if not current[1]:
            current = (label, uid)
            continue
        combined = (f"{current[0]}\n{label}", f"{current[1]}\n{uid}")
        if any(
            len(value) > EXCEL_CELL_LENGTH or value.count("\n") > EXCEL_CELL_LINE_BREAKS
            for value in combined
        ):
            parts.append(current)
            current = (label, uid)
        else:
            current = combined
    return [*parts, current]


def _list_headers(labels: tuple[str, ...], count: int) -> Iterable[str]:
    yield from labels
    for index in range(2, count + 1):
        yield from (f"{label} ({index})" for label in labels)


def _list_cells(parts: list[tuple[str, str]], count: int) -> Iterable[CellValue]:
    for part in parts:
        yield from part
    yield from (None,) * (2 * (count - len(parts)))


def build_archive(
    teams: list[TeamMetadata],
    agents: list[AgentInstanceRecord],
    memberships: dict[TeamId, tuple[set[str], int | None]],
    users: dict[str, UserSummary],
    templates: dict[tuple[str, str], _RuntimeTemplatePayload],
    assigned: dict[str, list[str] | None],
    usage: dict[tuple[str, str], tuple[int, int, int | None]] | None,
    period: list[datetime],
    since: datetime,
    until: datetime,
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
    agents_by_team: dict[TeamId, list[AgentInstanceRecord]] = defaultdict(list)
    for item in agents:
        agents_by_team[item.team_id].append(item)
    admins_by_team = {
        team.id: _split_list(
            (_contact(admin), admin.id)
            for admin in sorted(
                map(person, memberships[team.id][0]),
                key=lambda user: (_person_name(user).casefold(), user.id),
            )
        )
        for team in teams
    }
    agent_lists = {
        team.id: _split_list(
            (agent.display_name, agent.agent_instance_id)
            for agent in agents_by_team[team.id]
        )
        for team in teams
    }
    admin_columns = max(map(len, admins_by_team.values()), default=1)
    agent_columns = max(map(len, agent_lists.values()), default=1)
    contacts_by_team = {
        team_id: [contacts for contacts, _ in parts]
        + [None] * (admin_columns - len(parts))
        for team_id, parts in admins_by_team.items()
    }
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
            *_list_headers(
                (
                    admins,
                    t("Administrator account IDs", "Identifiants des administrateurs"),
                ),
                admin_columns,
            ),
            *_list_headers(
                (labels.plural, t(f"{agent} IDs", f"Identifiants - {labels.plural}")),
                agent_columns,
            ),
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
                *_list_cells(admins_by_team[item.id], admin_columns),
                *_list_cells(agent_lists[item.id], agent_columns),
            )
            for item in teams
        ),
    )

    month_labels = [month.date().isoformat()[:7] for month in period]
    usage_rows = usage or {}

    def agent_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in agents:
            template = templates.get((item.source_runtime_id, item.source_agent_id))
            creator = person(item.created_by) if item.created_by else None
            status = t("Disabled", "Désactivé")
            if item.is_suspended:
                status = t("Suspended", "Suspendu")
            elif item.enabled:
                status = t("Active", "Actif")
            details = (
                *contacts_by_team[item.team_id],
                memberships[item.team_id][1],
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
                # Reserved for the lifecycle dates once they are recorded.
                None,
                None,
            )
            for month in month_labels:
                yield (
                    team_by_id[item.team_id].name,
                    item.team_id,
                    item.display_name,
                    item.agent_instance_id,
                    month,
                    *usage_rows.get(
                        (item.agent_instance_id, month), (None, None, None)
                    ),
                    *details,
                )

    agents_book = Workbook(write_only=True)
    _append_sheet(
        agents_book,
        t("Inventory", "Inventaire"),
        (
            team,
            team_id,
            agent,
            agent_id,
            t("Month", "Mois"),
            t("Observed turns", "Tours observés"),
            t("Distinct observed accounts", "Comptes distincts observés"),
            t("Recorded tokens", "Jetons enregistrés"),
            *_list_headers((admins,), admin_columns),
            members,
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
            t("Decommissioned at", "Date de décommissionnement"),
        ),
        agent_rows(),
        notes=(
            (t("Generated at", "Généré le"), _stamp(generated_at)),
            (
                t("Reporting months", "Mois couverts par la demande"),
                f"{month_labels[0]} - {month_labels[-1]} ({REPORT_ZONE.key})",
            ),
            (
                t("Usage start (inclusive)", "Début de l'usage (inclus)"),
                since.isoformat(),
            ),
            (t("Usage end (exclusive)", "Fin de l'usage (exclue)"), until.isoformat()),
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
                t(
                    "Attestation and decommissioning",
                    "Attestation et décommissionnement",
                ),
                t(
                    "The agent registry does not record either date.",
                    "Ces deux dates ne sont pas renseignées dans le registre.",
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
