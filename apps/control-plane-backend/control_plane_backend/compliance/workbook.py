# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Write the compliance workbooks without retaining their cells in memory."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Iterable
from datetime import datetime, timezone
from io import BytesIO
from math import ceil
from pathlib import PureWindowsPath
from textwrap import wrap
from typing import TYPE_CHECKING, NamedTuple
from unicodedata import category, east_asian_width
from zipfile import ZipFile
from zoneinfo import ZoneInfo

from fred_core.common import TeamId
from fred_core.teams.metadata_store import TeamMetadata
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font
from openpyxl.utils import get_column_letter
from openpyxl.worksheet._write_only import WriteOnlyWorksheet

from control_plane_backend.agent_instances.store import AgentInstanceRecord
from control_plane_backend.kpi.export_texts import AgentLabels, Lang
from control_plane_backend.users.schemas import UserSummary

if TYPE_CHECKING:
    from control_plane_backend.compliance.agent_tools import AgentToolInventory
    from control_plane_backend.teams.service import TeamInventoryMembership

REPORT_ZONE = ZoneInfo("Europe/Paris")
EXCEL_CELL_LENGTH = 32_767
EXCEL_CELL_LINE_BREAKS = 253
EXCEL_MAX_COLUMNS = 16_384
EXCEL_MAX_COLUMN_WIDTH = 255
EXCEL_MAX_ROW_HEIGHT = 409
LIST_LINE_HEIGHT = 15
MAX_CONTACT_LINES = 25
USAGE_FILENAME = "usage.xlsx"
AGENT_IDENTITY_HEADERS = ("Agent name", "Owning team")
ADMIN_CONTACT_HEADERS = (
    "Team administrator names",
    "Team administrator email addresses",
)
EDITOR_NAMES = "Team editor names"
OTHER_MEMBER_NAMES = "Other team member names"
ASSIGNED_CAPABILITIES = "Assigned capabilities"
ACTIVE_TOOLS = "Active tools"
LIST_COLUMN_LAYOUT = {
    ADMIN_CONTACT_HEADERS[0]: (44, 32),
    ADMIN_CONTACT_HEADERS[1]: (56, 42),
    EDITOR_NAMES: (44, 32),
    OTHER_MEMBER_NAMES: (44, 32),
    ASSIGNED_CAPABILITIES: (52, 40),
    ACTIVE_TOOLS: (52, 40),
}
MONTHLY_USAGE_COLUMNS = (
    "Conversations",
    "Conversation turns",
    "Unique users",
    "Tokens used",
    "Compute time (minutes)",
)
PERIOD_USAGE_COLUMNS = (
    "Total conversations",
    "Total conversation turns",
    "Total tokens used",
    "Total compute time (minutes)",
)
type CellValue = str | int | float | None


class WorkbookTooWideError(ValueError):
    """The selected months and inventory exceed the Excel column limit."""


class AgentUsage(NamedTuple):
    conversations: int | None = None
    turns: int | None = None
    accounts: int | None = None
    tokens: int | None = None
    minutes: float | None = None


def _text(lang: Lang, english: str, french: str) -> str:
    """Select the language requested for the workbook."""
    return french if lang == "fr" else english


def _agent_workbook_filename(plural: str, teams_filename: str) -> str:
    stem = "".join(
        char
        for char in plural.strip().lower()
        if char not in '<>:"/\\|?*' and category(char) not in {"Cc", "Cs"}
    ).strip(" .")
    # Leave room for the extension within a 255-byte filename.
    stem = stem.encode("utf-8")[:250].decode("utf-8", errors="ignore").rstrip(" .")
    filename = f"{stem}.xlsx"
    if (
        not stem
        or filename.casefold() in (teams_filename.casefold(), USAGE_FILENAME)
        or PureWindowsPath(filename).is_reserved()
    ):
        return "agents.xlsx"
    return filename


def _text_cell(sheet: WriteOnlyWorksheet, value: str):
    cell = WriteOnlyCell(sheet, value=ILLEGAL_CHARACTERS_RE.sub("", value))
    cell.data_type = "s"
    return cell


def _contact_width(value: str) -> int:
    # Excel's digit-based units understate the width of wide glyphs.
    units = sum(
        2
        if char in "MWmw@%&" or east_asian_width(char) in {"W", "F"}
        else 1.5
        if char.isupper()
        else 1.25
        for char in value
    )
    return ceil(units) + 2


def _append_sheet(
    workbook: Workbook,
    name: str,
    headers: tuple[str, ...],
    rows: Iterable[tuple[CellValue, ...]],
    *,
    contact_widths: dict[str, int] | None = None,
) -> None:
    """Write a filterable sheet and preserve user-supplied strings as text."""
    sheet = workbook.create_sheet(name)
    sheet.freeze_panes = "B2"
    wrapped = Alignment(wrap_text=True, vertical="top")
    top_aligned = Alignment(vertical="top")
    contact_line_limits: dict[int, int] = {}
    fitted_contacts: set[int] = set()
    capped_contacts: set[int] = set()

    def data_cell(index: int, value: CellValue):
        if not isinstance(value, str):
            return value
        cell = _text_cell(sheet, value)
        limit = contact_line_limits.get(index)
        if (
            index in fitted_contacts
            or "\n" in value
            or (limit is not None and len(value) > limit)
        ):
            cell.alignment = wrapped
        elif limit is not None:
            cell.alignment = top_aligned
        return cell

    headings = []
    for index, value in enumerate(headers, 1):
        layout = LIST_COLUMN_LAYOUT.get(value.partition(" (")[0])
        width = max(20, min(42, len(value) + 4))
        if layout is not None:
            width, line_limit = layout
            if contact_widths is not None and value in contact_widths:
                required = contact_widths[value]
                width = max(width, min(EXCEL_MAX_COLUMN_WIDTH, required))
                fitted_contacts.add(index - 1)
                if required > EXCEL_MAX_COLUMN_WIDTH:
                    capped_contacts.add(index - 1)
            else:
                contact_line_limits[index - 1] = line_limit
        sheet.column_dimensions[get_column_letter(index)].width = width
        cell = _text_cell(sheet, value)
        cell.font = Font(bold=True)
        headings.append(cell)
    sheet.append(headings)
    last_row = 1
    for last_row, row in enumerate(rows, 2):
        lines = max(
            (value.count("\n") for value in row if isinstance(value, str)), default=0
        )
        for index, limit in contact_line_limits.items():
            value = row[index]
            if isinstance(value, str) and len(value) > limit and "\n" not in value:
                lines = max(lines, len(wrap(value, limit)) - 1)
        for index in capped_contacts:
            value = row[index]
            if isinstance(value, str):
                wrapped_lines = sum(
                    ceil(_contact_width(line) / EXCEL_MAX_COLUMN_WIDTH)
                    for line in value.split("\n")
                )
                lines = max(lines, wrapped_lines - 1)
        if lines:
            sheet.row_dimensions[last_row].height = min(
                EXCEL_MAX_ROW_HEIGHT, LIST_LINE_HEIGHT * (lines + 1)
            )
        sheet.append(data_cell(index, value) for index, value in enumerate(row))
        if lines:
            del sheet.row_dimensions[
                last_row
            ]  # The XML row already carries its height.
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{last_row}"


def _append_about(
    workbook: Workbook, name: str, notes: Iterable[tuple[str, str | None]]
) -> None:
    sheet = workbook.create_sheet(name)
    sheet.column_dimensions["A"].width = 38
    sheet.column_dimensions["B"].width = 92
    bold = Font(bold=True)
    wrapped = Alignment(wrap_text=True, vertical="top")
    for row, (label, value) in enumerate(notes, 1):
        heading = _text_cell(sheet, label)
        heading.font = bold
        heading.alignment = wrapped
        description = _text_cell(sheet, value or "")
        description.alignment = wrapped
        sheet.row_dimensions[row].height = 15 * max(1, len(wrap(value or "", 85)))
        sheet.append((heading, description))


def _stamp(value: datetime | None) -> str | None:
    """Write timezone-explicit, sortable timestamps, including SQLite's naive UTC values."""
    if value is None:
        return None
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat(
        timespec="seconds"
    )


def _person_name(person: UserSummary) -> str | None:
    full_name = " ".join(part for part in (person.first_name, person.last_name) if part)
    for candidate in (full_name, person.username, person.email):
        if candidate and (name := candidate.strip()) and name != person.id:
            return name
    return None


def _split_list(
    entries: Iterable[tuple[str, ...]],
    empty: tuple[str, ...],
    *,
    contact_limits: tuple[int, ...] | None = None,
    measure: Callable[[str], int] = len,
) -> list[tuple[str, ...]]:
    """Keep related fields aligned when a list spans multiple Excel cells."""
    parts = []
    current: tuple[str, ...] | None = None
    line_break_limit = EXCEL_CELL_LINE_BREAKS
    if contact_limits is not None:
        line_break_limit = min(line_break_limit, MAX_CONTACT_LINES - 1)
    for entry in entries:
        # A newline in a label must not look like a second list entry.
        entry = tuple(" ".join(value.splitlines()) for value in entry)
        # Isolate contacts that need to wrap so they cannot shift the next pair of fields.
        if contact_limits is not None and any(
            measure(value) > limit
            for value, limit in zip(entry, contact_limits, strict=True)
        ):
            if current is not None:
                parts.append(current)
            parts.append(entry)
            current = None
            continue
        if current is None:
            current = entry
            continue
        combined = tuple(
            f"{previous}\n{value}"
            for previous, value in zip(current, entry, strict=True)
        )
        if any(
            len(value) > EXCEL_CELL_LENGTH or value.count("\n") > line_break_limit
            for value in combined
        ):
            parts.append(current)
            current = entry
        else:
            current = combined
    if current is None:
        return parts or [empty]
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
    memberships: dict[TeamId, TeamInventoryMembership],
    users: dict[str, UserSummary],
    agent_tools: dict[str, AgentToolInventory],
    period_usage: dict[str, AgentUsage] | None,
    monthly_usage: dict[tuple[str, str], AgentUsage] | None,
    period: list[datetime],
    since: datetime,
    until: datetime,
    lang: Lang,
    generated_at: datetime,
    labels: AgentLabels,
) -> bytes:
    """Write the team inventory, agent inventory with period totals, and monthly usage."""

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
    unknown_name = t("Name unavailable", "Nom indisponible")
    admins_by_team = {
        team.id: _split_list(
            sorted(
                (
                    (_person_name(admin) or unknown_name, admin.email or "")
                    for admin in map(person, memberships[team.id].admin_ids)
                ),
                key=lambda contact: (
                    contact[0].casefold(),
                    contact[1].casefold(),
                    contact,
                ),
            ),
            ("", ""),
            contact_limits=(EXCEL_MAX_COLUMN_WIDTH,) * len(ADMIN_CONTACT_HEADERS),
            measure=_contact_width,
        )
        for team in teams
    }

    def role_name_parts(ids: set[str], header: str) -> list[tuple[str, ...]]:
        names = sorted(
            (_person_name(person(uid)) or unknown_name for uid in ids),
            key=lambda name: (name.casefold(), name),
        )
        return _split_list(
            ((name,) for name in names),
            ("",),
            contact_limits=(LIST_COLUMN_LAYOUT[header][1],),
        )

    editors_by_team = {
        team.id: role_name_parts(memberships[team.id].editor_ids, EDITOR_NAMES)
        for team in teams
    }
    other_members_by_team = {
        team.id: role_name_parts(
            memberships[team.id].other_member_ids, OTHER_MEMBER_NAMES
        )
        for team in teams
    }
    agent_lists = {
        team.id: _split_list(
            ((agent.display_name,) for agent in agents_by_team[team.id]),
            ("",),
        )
        for team in teams
    }
    admin_columns = max(map(len, admins_by_team.values()), default=1)
    editor_columns = max(map(len, editors_by_team.values()), default=1)
    other_member_columns = max(map(len, other_members_by_team.values()), default=1)
    agent_columns = max(map(len, agent_lists.values()), default=1)
    team_admin_contacts = {
        team_id: tuple(_list_cells(parts, admin_columns))
        for team_id, parts in admins_by_team.items()
    }
    admin_headers = tuple(_list_headers(ADMIN_CONTACT_HEADERS, admin_columns))
    contact_widths = {
        header: max(
            (
                _contact_width(line)
                for cells in team_admin_contacts.values()
                if isinstance(value := cells[index], str)
                for line in value.splitlines()
            ),
            default=0,
        )
        for index, header in enumerate(admin_headers)
    }

    def team_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in teams:
            yield (
                item.name,
                item.description,
                item.visibility.value,
                item.joining_mode.value,
                *team_admin_contacts[item.id],
                *_list_cells(editors_by_team[item.id], editor_columns),
                *_list_cells(other_members_by_team[item.id], other_member_columns),
                len(agents_by_team[item.id]),
                _stamp(item.created_at),
                "equipe",
                memberships[item.id].member_count,
                *_list_cells(agent_lists[item.id], agent_columns),
            )

    team_headers = (
        "Team name",
        "Team description",
        "Team visibility",
        "Team joining mode",
        *admin_headers,
        *_list_headers((EDITOR_NAMES,), editor_columns),
        *_list_headers((OTHER_MEMBER_NAMES,), other_member_columns),
        "Number of agents",
        "Team creation timestamp",
        "Workspace type",
        "Number of team members",
        *_list_headers(("Agent names",), agent_columns),
    )

    month_labels = [month.date().isoformat()[:7] for month in period]
    totals = period_usage or {}
    monthly = monthly_usage or {}
    missing_usage = AgentUsage()
    unavailable = t("Unavailable", "Indisponible")
    none = t("None", "Aucun")

    def tool_name_parts(
        names: tuple[str, ...] | None, header: str
    ) -> list[tuple[str, ...]]:
        return _split_list(
            ((name,) for name in names or ()),
            (unavailable if names is None else none,),
            contact_limits=(LIST_COLUMN_LAYOUT[header][1],),
        )

    capabilities_by_agent = {
        agent_id: tool_name_parts(tools.assigned, ASSIGNED_CAPABILITIES)
        for agent_id, tools in agent_tools.items()
    }
    active_tools_by_agent = {
        agent_id: tool_name_parts(tools.active, ACTIVE_TOOLS)
        for agent_id, tools in agent_tools.items()
    }
    capability_columns = max(map(len, capabilities_by_agent.values()), default=1)
    active_tool_columns = max(map(len, active_tools_by_agent.values()), default=1)

    def agent_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in agents:
            creator = person(item.created_by) if item.created_by else None
            editor = person(item.updated_by) if item.updated_by else None
            total = totals.get(item.agent_instance_id, missing_usage)
            status = "desactive"
            if item.is_suspended:
                status = "suspendu"
            elif item.enabled:
                status = "actif"
            yield (
                item.display_name,
                team_by_id[item.team_id].name,
                "equipe",
                item.description,
                status,
                _person_name(creator) if creator else None,
                _stamp(item.created_at),
                _person_name(editor) if editor else None,
                _stamp(item.updated_at),
                item.enabled,
                memberships[item.team_id].member_count,
                creator.email if creator else None,
                *team_admin_contacts[item.team_id],
                *_list_cells(
                    capabilities_by_agent[item.agent_instance_id], capability_columns
                ),
                *_list_cells(
                    active_tools_by_agent[item.agent_instance_id], active_tool_columns
                ),
                total.conversations,
                total.turns,
                total.tokens,
                total.minutes,
            )

    def period_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in agents:
            total = totals.get(item.agent_instance_id, missing_usage)
            yield (
                item.display_name,
                team_by_id[item.team_id].name,
                total.conversations,
                total.turns,
                total.tokens,
                total.minutes,
                total.accounts,
            )

    def monthly_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in agents:
            yield (
                item.display_name,
                team_by_id[item.team_id].name,
                *(
                    value
                    for month in month_labels
                    for value in monthly.get(
                        (item.agent_instance_id, month), missing_usage
                    )
                ),
            )

    agent_headers = (
        *AGENT_IDENTITY_HEADERS,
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
        *admin_headers,
        *_list_headers((ASSIGNED_CAPABILITIES,), capability_columns),
        *_list_headers((ACTIVE_TOOLS,), active_tool_columns),
        *PERIOD_USAGE_COLUMNS,
    )
    monthly_headers = (
        *AGENT_IDENTITY_HEADERS,
        *(
            f"{month} {column}"
            for month in month_labels
            for column in MONTHLY_USAGE_COLUMNS
        ),
    )
    if (
        max(len(team_headers), len(agent_headers), len(monthly_headers))
        > EXCEL_MAX_COLUMNS
    ):
        raise WorkbookTooWideError

    teams_book = Workbook(write_only=True)
    _append_sheet(
        teams_book,
        t("Teams", "Équipes"),
        team_headers,
        team_rows(),
        contact_widths=contact_widths,
    )
    agents_book = Workbook(write_only=True)
    _append_sheet(
        agents_book,
        t("Inventory", "Inventaire"),
        agent_headers,
        agent_rows(),
        contact_widths=contact_widths,
    )
    usage_book = Workbook(write_only=True)
    _append_sheet(
        usage_book,
        t("Period", "Période"),
        (
            *AGENT_IDENTITY_HEADERS,
            *PERIOD_USAGE_COLUMNS,
            "Unique users over the period",
        ),
        period_rows(),
    )
    _append_sheet(
        usage_book, t("By month", "Par mois"), monthly_headers, monthly_rows()
    )
    kpi_source = t("Configured analytics store", "Stockage Analytics configuré")
    _append_about(
        usage_book,
        t("About", "À propos"),
        (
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
                t("Monthly usage source", "Source de l'usage mensuel"),
                kpi_source if monthly_usage is not None else unavailable,
            ),
            (
                t("Period totals source", "Source des totaux de la période"),
                kpi_source if period_usage is not None else unavailable,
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
                    "Each account counts once per agent over the selected period in Period, and once per agent in each month in By month. OpenSearch estimates distinct counts. PostgreSQL counts known identifiers exactly.",
                    "Chaque compte est compté une fois par agent sur toute la période choisie dans Période, et une fois par agent et par mois dans Par mois. OpenSearch estime les comptages distincts. PostgreSQL compte exactement les identifiants connus.",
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
                t("Active tools", "Outils actifs"),
                t(
                    "Catalog tools activated by the agent's configuration or platform defaults and permitted for its team at export time.",
                    "Outils du catalogue activés par la configuration de l'agent ou par défaut sur la plateforme, et autorisés pour son équipe au moment de l'export.",
                ),
            ),
            (
                t("Usage metrics", "Mesures d'usage"),
                t(
                    "Usage comes from retained turn KPIs. A resumed exchange can contribute multiple turns. Compute time (minutes) sums their recorded durations in minutes.",
                    "L'usage provient des KPI de tour conservés. Un échange repris peut compter plusieurs tours. Compute time (minutes) cumule la durée enregistrée de ces tours, en minutes.",
                ),
            ),
        ),
    )

    output = BytesIO()
    teams_filename = _text(lang, "teams.xlsx", "equipes.xlsx")
    with ZipFile(output, "w") as archive:
        for name, book in (
            (teams_filename, teams_book),
            (_agent_workbook_filename(labels.plural, teams_filename), agents_book),
            (USAGE_FILENAME, usage_book),
        ):
            with archive.open(name, "w", force_zip64=True) as entry:
                book.save(entry)
    return output.getvalue()
