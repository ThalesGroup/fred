# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Write the two compliance workbooks without retaining their cells in memory."""

from collections import defaultdict
from collections.abc import Iterable
from datetime import datetime, timezone
from io import BytesIO
from typing import Literal, NamedTuple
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
type CellValue = str | int | float | None
type Lang = Literal["en", "fr"]


class MonthlyUsage(NamedTuple):
    conversations: int | None = None
    turns: int | None = None
    accounts: int | None = None
    tokens: int | None = None
    minutes: float | None = None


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


def _listed(values: list[str] | None, empty: str) -> str | None:
    """Keep unknown declarations distinct from an explicitly empty list."""
    if values is None:
        return None
    return ", ".join(sorted(set(values))) or empty


def _split_list(
    entries: Iterable[tuple[str, ...]], empty: tuple[str, ...]
) -> list[tuple[str, ...]]:
    """Keep related fields aligned when a list spans multiple Excel cells."""
    parts = []
    current = empty
    for entry in entries:
        # A newline in a label must not look like a second list entry.
        entry = tuple(" ".join(value.splitlines()) for value in entry)
        if current == empty:
            current = entry
            continue
        combined = tuple(
            f"{previous}\n{value}"
            for previous, value in zip(current, entry, strict=True)
        )
        if any(
            len(value) > EXCEL_CELL_LENGTH or value.count("\n") > EXCEL_CELL_LINE_BREAKS
            for value in combined
        ):
            parts.append(current)
            current = entry
        else:
            current = combined
    return [*parts, current]


def _list_headers(labels: tuple[str, ...], count: int) -> Iterable[str]:
    yield from labels
    for index in range(2, count + 1):
        yield from (f"{label} ({index})" for label in labels)


def _list_cells(parts: list[tuple[str, ...]], count: int) -> Iterable[CellValue]:
    for part in parts:
        yield from part
    yield from (None,) * (len(parts[0]) * (count - len(parts)))


def build_archive(
    teams: list[TeamMetadata],
    agents: list[AgentInstanceRecord],
    memberships: dict[TeamId, tuple[set[str], int | None]],
    users: dict[str, UserSummary],
    templates: dict[tuple[str, str], _RuntimeTemplatePayload],
    assigned: dict[str, list[str] | None],
    usage: dict[tuple[str, str], MonthlyUsage] | None,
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
            (
                (_person_name(admin), admin.email or "", admin.id)
                for admin in sorted(
                    map(person, memberships[team.id][0]),
                    key=lambda user: (_person_name(user).casefold(), user.id),
                )
            ),
            ("", "", ""),
        )
        for team in teams
    }
    agent_lists = {
        team.id: _split_list(
            (
                (agent.display_name, agent.agent_instance_id)
                for agent in agents_by_team[team.id]
            ),
            ("", ""),
        )
        for team in teams
    }
    admin_columns = max(map(len, admins_by_team.values()), default=1)
    agent_columns = max(map(len, agent_lists.values()), default=1)
    agent_contacts = {
        team_id: tuple(_list_cells([part[:2] for part in parts], admin_columns))
        for team_id, parts in admins_by_team.items()
    }
    none = t("None", "Aucun")
    admin_headers = tuple(
        _list_headers(("admins", "admins_mail", "admins_ids"), admin_columns)
    )

    def team_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in teams:
            names, emails, ids, *continuation = _list_cells(
                admins_by_team[item.id], admin_columns
            )
            yield (
                item.name,
                item.id,
                item.description,
                item.visibility.value,
                item.joining_mode.value,
                names,
                len(agents_by_team[item.id]),
                _stamp(item.created_at),
                "equipe",
                "inscrite",
                memberships[item.id][1],
                emails,
                ids,
                *_list_cells(agent_lists[item.id], agent_columns),
                *continuation,
            )

    teams_book = Workbook(write_only=True)
    _append_sheet(
        teams_book,
        t("Teams", "Équipes"),
        (
            "equipe",
            "equipe_id",
            "description",
            "visibilite",
            "mode_adhesion",
            "admins",
            "nb_lumis",
            "creee_le",
            "type_espace",
            "etat",
            "nb_membres",
            "admins_mail",
            "admins_ids",
            *_list_headers(("lumis", "lumis_ids"), agent_columns),
            *admin_headers[3:],
        ),
        team_rows(),
    )

    month_labels = [month.date().isoformat()[:7] for month in period]
    usage_rows = usage or {}
    missing_usage = MonthlyUsage()

    def agent_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in agents:
            template = templates.get((item.source_runtime_id, item.source_agent_id))
            creator = person(item.created_by) if item.created_by else None
            editor = person(item.updated_by) if item.updated_by else None
            status = "desactive"
            if item.is_suspended:
                status = f"suspendu: {item.suspension_reason}"
            elif item.enabled:
                status = "actif"
            inventory = (
                team_by_id[item.team_id].name,
                item.team_id,
                "equipe",
                item.display_name,
                item.description,
                status,
                item.template_id,
                item.source_runtime_id,
                item.source_agent_id,
                _person_name(creator) if creator else None,
                _stamp(item.created_at),
                _person_name(editor) if editor else None,
                _stamp(item.updated_at),
                item.agent_instance_id,
            )
            details = (
                item.enabled,
                memberships[item.team_id][1],
                item.suspension_reason,
                template.title if template else None,
                _listed(assigned[item.agent_instance_id], none),
                _listed(template.declared_tool_refs if template else None, none),
                creator.email if creator else None,
                *agent_contacts[item.team_id],
            )
            for month in month_labels:
                yield (
                    *inventory,
                    month,
                    *usage_rows.get((item.agent_instance_id, month), missing_usage),
                    *details,
                )

    agents_book = Workbook(write_only=True)
    _append_sheet(
        agents_book,
        t("Inventory", "Inventaire"),
        (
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
            "agent_actif",
            "nb_membres",
            "motif_suspension",
            "nom_modele",
            "capacites_attribuees",
            "outils_declares",
            "cree_par_mail",
            *_list_headers(("team_admins", "team_admins_mail"), admin_columns),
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
                t("Distinct counts", "Comptages distincts"),
                t(
                    "OpenSearch estimates distinct accounts and conversations. PostgreSQL counts known identifiers exactly.",
                    "OpenSearch estime les comptes et conversations distincts. PostgreSQL compte exactement les identifiants connus.",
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
                t("Usage metrics", "Mesures d'usage"),
                t(
                    "Usage comes from retained turn KPIs. A resumed exchange can contribute multiple turns. minutes_calcul sums their recorded durations in minutes.",
                    "L'usage provient des KPI de tour conservés. Un échange repris peut compter plusieurs tours. minutes_calcul cumule la durée enregistrée de ces tours, en minutes.",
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
