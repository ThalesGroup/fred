# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Write the two compliance workbooks without retaining their cells in memory."""

from collections import defaultdict
from collections.abc import Iterable
from datetime import datetime, timezone
from io import BytesIO
from typing import NamedTuple
from zipfile import ZipFile
from zoneinfo import ZoneInfo

from fred_core.common import TeamId
from fred_core.teams.metadata_store import TeamMetadata
from fred_sdk.contracts.builtin_tool_refs import (
    TOOL_REF_CHART_RENDER,
    TOOL_REF_GEO_RENDER_POINTS,
    TOOL_REF_KNOWLEDGE_SEARCH,
    TOOL_REF_READ_IMAGE,
    TOOL_REF_SIMILARITY_SEARCH,
    TOOL_REF_TRACES_SUMMARIZE_CONVERSATION,
    canonical_builtin_tool_ref,
)
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font
from openpyxl.utils import get_column_letter

from control_plane_backend.agent_instances.store import AgentInstanceRecord
from control_plane_backend.agent_instances.suspension import SuspensionReason
from control_plane_backend.kpi.export_texts import SHARED, AgentLabels, Lang
from control_plane_backend.product.service import _RuntimeTemplatePayload
from control_plane_backend.users.schemas import UserSummary

REPORT_ZONE = ZoneInfo("Europe/Paris")
EXCEL_CELL_LENGTH = 32_767
EXCEL_CELL_LINE_BREAKS = 253
EXCEL_MAX_COLUMNS = 16_384
MONTHLY_USAGE_COLUMNS = (
    "conversations",
    "tours",
    "utilisateurs",
    "tokens",
    "minutes_calcul",
)
TOOL_LABEL_KEYS = {
    TOOL_REF_KNOWLEDGE_SEARCH: "mcp.text.knowledge_search",
    TOOL_REF_SIMILARITY_SEARCH: "mcp.text.knowledge_similarity_search",
    TOOL_REF_TRACES_SUMMARIZE_CONVERSATION: "capabilities.documents.traces_summarize_conversation",
    TOOL_REF_READ_IMAGE: "capabilities.documents.read_image",
    TOOL_REF_GEO_RENDER_POINTS: "capabilities.geo.geo_render_points",
    TOOL_REF_CHART_RENDER: "capabilities.chart.chart_render",
}
type CellValue = str | int | float | None


class WorkbookTooWideError(ValueError):
    """The selected months and inventory exceed the Excel column limit."""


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
    sheet.freeze_panes = "B2"
    wrapped = Alignment(wrap_text=True, vertical="top")

    def text_cell(value: str):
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
        cell = text_cell(value)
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
        sheet.append(
            text_cell(value) if isinstance(value, str) else value for value in row
        )
        if lines:
            del sheet.row_dimensions[
                last_row
            ]  # The XML row already carries its height.
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{last_row}"
    if notes:
        sheet.append(())
        for note in notes:
            sheet.append(
                text_cell(value) if isinstance(value, str) else value for value in note
            )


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


def _listed(
    values: list[str] | None, names: dict[str, str], empty: str, unavailable: str
) -> str | None:
    """Keep unknown labels distinct from an explicitly empty list."""
    if values is None:
        return None
    return (
        ", ".join(sorted({names.get(value, unavailable) for value in values})) or empty
    )


def _split_list(
    entries: Iterable[tuple[str, ...]], empty: tuple[str, ...]
) -> list[tuple[str, ...]]:
    """Keep related fields aligned when a list spans multiple Excel cells."""
    parts = []
    current: tuple[str, ...] | None = None
    for entry in entries:
        # A newline in a label must not look like a second list entry.
        entry = tuple(" ".join(value.splitlines()) for value in entry)
        if current is None:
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
    return [*parts, empty if current is None else current]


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
    unknown_name = t("Name unavailable", "Nom indisponible")
    admins_by_team = {
        team.id: _split_list(
            sorted(
                (
                    (_person_name(admin) or unknown_name, admin.email or "")
                    for admin in map(person, memberships[team.id][0])
                ),
                key=lambda contact: (
                    contact[0].casefold(),
                    contact[1].casefold(),
                    contact,
                ),
            ),
            ("", ""),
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
    agent_columns = max(map(len, agent_lists.values()), default=1)
    team_admin_contacts = {
        team_id: tuple(_list_cells(parts, admin_columns))
        for team_id, parts in admins_by_team.items()
    }
    none = t("None", "Aucun")
    unavailable = t("Label unavailable", "Libellé indisponible")
    admin_headers = tuple(_list_headers(("admins", "admins_mail"), admin_columns))

    def team_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in teams:
            names, emails, *continuation = team_admin_contacts[item.id]
            yield (
                item.name,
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
                *_list_cells(agent_lists[item.id], agent_columns),
                *continuation,
            )

    team_headers = (
        "equipe",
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
        *_list_headers(("lumis",), agent_columns),
        *admin_headers[2:],
    )

    month_labels = [month.date().isoformat()[:7] for month in period]
    usage_rows = usage or {}
    missing_usage = MonthlyUsage()
    translations = SHARED[lang]
    capability_names = {
        key.removeprefix("capability.").removesuffix(".name"): label
        for key, label in translations.items()
        if key.startswith("capability.") and key.endswith(".name")
    }
    for template in templates.values():
        for capability in template.available_capabilities:
            label = capability.model_display_name or translations.get(capability.name)
            if label and label != capability.id:
                capability_names[capability.id] = label
    tool_names = {
        ref: translations[f"rework.chatTrace.toolLabels.{key}"]
        for ref, key in TOOL_LABEL_KEYS.items()
    }
    suspension_names = {
        SuspensionReason.CAPABILITY_UNAVAILABLE.value: t(
            "Capability unavailable", "Capacité indisponible"
        ),
        SuspensionReason.CAPABILITY_ACCESS_REVOKED.value: t(
            "Capability access revoked", "Accès à une capacité révoqué"
        ),
        SuspensionReason.CAPABILITY_CONFIG_INVALID.value: t(
            "Invalid capability configuration", "Configuration de capacité invalide"
        ),
        SuspensionReason.CAPABILITY_PENDING.value: t(
            "Capability preparation pending", "Préparation d'une capacité en cours"
        ),
    }

    def agent_rows() -> Iterable[tuple[CellValue, ...]]:
        for item in agents:
            template = templates.get((item.source_runtime_id, item.source_agent_id))
            creator = person(item.created_by) if item.created_by else None
            editor = person(item.updated_by) if item.updated_by else None
            status = "desactive"
            suspension = None
            if item.is_suspended:
                status = "suspendu"
                suspension = suspension_names.get(
                    item.suspension_reason or "", unavailable
                )
            elif item.enabled:
                status = "actif"
            declared_tools = template.declared_tool_refs if template else None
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
                memberships[item.team_id][1],
                suspension,
                template.title if template else None,
                _listed(
                    assigned[item.agent_instance_id],
                    capability_names,
                    none,
                    unavailable,
                ),
                _listed(
                    [canonical_builtin_tool_ref(ref) for ref in declared_tools]
                    if declared_tools is not None
                    else None,
                    tool_names,
                    none,
                    unavailable,
                ),
                creator.email if creator else None,
                *team_admin_contacts[item.team_id],
                *(
                    value
                    for month in month_labels
                    for value in usage_rows.get(
                        (item.agent_instance_id, month), missing_usage
                    )
                ),
            )

    agent_headers = (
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
        "capacites_attribuees",
        "outils_declares",
        "cree_par_mail",
        *_list_headers(("team_admins", "team_admins_mail"), admin_columns),
        *(
            f"{month} {column}"
            for month in month_labels
            for column in MONTHLY_USAGE_COLUMNS
        ),
    )
    if max(len(team_headers), len(agent_headers)) > EXCEL_MAX_COLUMNS:
        raise WorkbookTooWideError

    teams_book = Workbook(write_only=True)
    _append_sheet(teams_book, t("Teams", "Équipes"), team_headers, team_rows())
    agents_book = Workbook(write_only=True)
    _append_sheet(
        agents_book,
        t("Inventory", "Inventaire"),
        agent_headers,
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
