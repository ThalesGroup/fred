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

"""`SpreadsheetCapability`: one tool that turns tabular data into a downloadable `.xlsx`.

Tool-only (`tools()`), so it runs on ReAct, Deep and Graph agents. The file and a
JSON preview go through `RuntimeServices.workspace_fs`; the chat shows a card that
opens the preview pane, or a plain download chip when the preview is missing.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import wraps
from pathlib import Path
from typing import Any, Literal, cast

from fred_core.common.utils import user_display_name
from fred_sdk.contracts.capability import (
    AgentCapability,
    CapabilityContext,
    CapabilityManifest,
    EmptyModel,
    SidePanelSpec,
)
from fred_sdk.contracts.context import (
    LinkKind,
    LinkPart,
    PublishedArtifact,
    ToolInvocationResult,
    UiPart,
)
from fred_sdk.contracts.runtime import WorkspaceFsPort
from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, ValidationError
from sqlalchemy.ext.asyncio import AsyncConnection
from sqlalchemy.sql import Select

from fred_capability_spreadsheet.revisions import (
    NO_BASE,
    ChangeError,
    apply_changes,
    describe,
    normalize_spec,
)
from fred_capability_spreadsheet.store import (
    StoredWorkbook,
    WorkbookRow,
    WorkbookSpecRow,
    copy_workbook_specs,
    get_workbook_spec_store,
    retain_workbook_specs,
)
from fred_capability_spreadsheet.workbook import (
    CreateSpreadsheetInput,
    SheetSpec,
    SpreadsheetInputError,
    build_preview,
    build_workbook,
    derived_column_hints,
    manual_total_hints,
    prepare,
    sanitize_file_name,
    total_notes,
)

logger = logging.getLogger(__name__)

SPREADSHEET_CAPABILITY_ID = "spreadsheet"
TOOL_NAME = "create_spreadsheet"
XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PREVIEW_CONTENT_TYPE = "application/json"
PANE_WIDGET = "spreadsheet_pane"

# Per-pod bound on concurrent workbook builds so a burst cannot exhaust the
# shared to_thread pool; over the bound we fail fast, never queue (as PPT Filler).
MAX_CONCURRENT_BUILDS = 4
# A larger request is delivered but not kept as a base for changes.
MAX_STORED_SPEC_BYTES = 4 * 1024 * 1024
_active_builds = 0

_TOOL_DESCRIPTION = (
    "Create an Excel file (.xlsx) the user can download. Call this tool whenever "
    "the user asks, in any wording or language, for an Excel file, a spreadsheet, "
    "an .xlsx, or a table to download; never paste a Markdown table instead. "
    "Preserve the full cell grid and use native merge ranges for visual layouts.\n\n"
    "Choose the structure that fits each sheet. In a standard table, the columns "
    "field defines the header and filter, and data rows start at row 2. Use one "
    "position per column and null for empty cells. For placement anywhere on the sheet, omit "
    "columns for a free-form grid and start rows at A1. "
    "Add layout for formatting, dimensions or merges. Use [] for a blank row. "
    "Include titles and headers only where the requested layout calls for them.\n"
    "Build a merged layout in this order. First, reserve non-overlapping "
    "rectangles of at least two cells in layout.merges, including empty merged "
    "fields. Second, fill rows from left to right. In each merge, put its value "
    "or formula in the top-left cell and null in every other covered cell. If a "
    "range would cover another value, move that value to its own cell or adjust "
    "the range. Omit layout.merges for an unmerged grid. Finally, apply "
    "layout.formats and set dimensions. For a merged cell, apply its style to "
    "the top-left cell.\n"
    'With {"name":"Sheet1","rows":[[],[null,"Note",null,42],'
    '[null,null,null,43]],"layout":{"merges":["B2:C3"]}}, B2 holds the note, '
    "B3, C2 and C3 are empty, and D2 and D3 hold separate values. When filtering "
    "data on a free-form sheet, set layout.autofilter to the header and data "
    "range. Keep merges and totals outside it.\n"
    "For an image, count base columns from the finest visible grid (often a "
    "spacer row), include each column in layout.column_widths, and keep blank "
    "rows. Use the horizontal and vertical dividers to place each merge. If a "
    "new visual reference corrects a previous file, rebuild the grid and send "
    "complete sheets with the original file name. Say which boundaries you had "
    "to estimate.\n"
    "Charts are not supported yet: if the user asks for a chart, still create the "
    "workbook with its data, and tell the user plainly that charts are not "
    "available yet (they can insert one in Excel from the data).\n"
    "Choose a clear layout even if the user gives no visual reference. Use "
    "layout.formats for fills, text, alignment, borders and number formats; "
    "layout.column_widths and row_heights set dimensions. Use readable foreground "
    "and fill colors. Copy readable values and apply visible highlights as static "
    "fills. Standard tables have typed columns (text, number, integer, percent, "
    "currency, date).\n"
    "Never compute derived columns yourself. In tables, when a column is derived from other "
    "columns (difference, ratio, rate, share of total, VAT...), set formula on the "
    "column so the file keeps a live formula: the formula of row 2, filled down "
    '(null for it in rows; $ on a cell every row reads). Use IFERROR(...,"") when a '
    "divisor may be 0. Example: columns [{header: 'HT', type: 'currency'}, {header: "
    "'TTC', type: 'currency', formula: '=A2*1.2'}, {header: 'Part', type: 'percent', "
    "formula: '=A2/SUM($A$2:$A$4)'}], rows [[100, null, null], [250, null, null], "
    "[50, null, null]].\n"
    "Lookups, conditions, text, statistics, finance (PMT, IRR...), dates or a "
    "summary sheet reading other sheets work the same way, or as a cell "
    "{formula: '=...'}. Use English Excel function names such as SUMIF and IF, "
    "with commas between arguments in every language. Reference the actual rows "
    "of the referenced sheet, such as 'Rates'!B2:B3 for two data rows. On a free-form sheet use "
    "cell formulas with the actual worksheet coordinates, including in totals. Never "
    "send a formula as a plain string. Not available: RAND, INDIRECT, OFFSET, "
    "HYPERLINK, LAMBDA, links to other files.\n"
    "Send numbers and amounts as JSON "
    "numbers (1234.5), never as text with thousands separators or currency "
    "symbols. Percents go in a percent column as fractions (0.15) or '15%'. "
    "Dates are 'YYYY-MM-DD'. A currency column may set currency (EUR, USD, GBP, "
    "CHF, JPY, CNY, CAD, AUD).\n"
    "In a standard table, when the user asks for a total, average, min or max of a column, set total "
    "(sum, average, min, max, count) on that column; never add a column or a row "
    "for it: Excel adds the totals row. A total no column aggregate gives (e.g. "
    "the overall evolution %) is a {formula: '=...'} cell. Set language ('fr' or "
    "'en') next to file_name and sheets in the call for the totals label.\n"
    "Limits: 10 sheets, 50 columns, 5000 rows per sheet, 50000 cells. If the data "
    "exceeds a limit, tell the user plainly what the limit is and suggest "
    "splitting the data; never drop rows silently. If the tool returns an error, "
    "fix the input it names and call it again.\n"
    "Call this tool once per file. After a successful creation, do not call it "
    "again for the same file unless its result notes something to fix: answer "
    "the user. For a change the user asks to a "
    "file you created (add a column or rows, edit values, split a sheet...), send "
    "only changes. For cell edits on a free-form sheet, use edit_cell with the "
    "actual address. For structural or formatting changes on a sheet with a layout, "
    "send the complete sheets and reuse the original file name.\n"
    "If you are a sub-agent working for another agent, do not call this tool: "
    "return the data (as a compact table or JSON) to the agent that delegated to "
    "you; that agent creates one workbook for the user.\n"
    "A download button is shown to the user automatically: do not write a link or "
    "URL in your reply, just say briefly what the file contains."
)


class SpreadsheetPreviewPart(BaseModel):
    """`spreadsheet_preview` chat part: the card that opens the preview pane.

    Both hrefs are the durable bearer-protected `/fs/download` ones, since the part
    is persisted with the conversation; the frontend fetches them at open time.
    """

    type: Literal["spreadsheet_preview"] = "spreadsheet_preview"
    preview_id: str
    file_name: str
    xlsx_download_url: str
    preview_url: str
    # Versions of one workbook share an id; the chat marks the highest as latest.
    workbook_id: str | None = None
    version: int | None = None


@dataclass(frozen=True)
class _Outputs:
    content: bytes
    preview: bytes | None
    hints: list[str]
    totals: list[str]
    notes: list[str]
    summary: str
    computed_at: str | None = None
    merge_summary: str = ""
    repaired_spec_json: str | None = None


def _build_finished(task: asyncio.Task[_Outputs]) -> None:
    global _active_builds
    _active_builds -= 1
    # A cancelled caller no longer awaits the worker's eventual exception.
    if not task.cancelled():
        task.exception()


def _build_outputs(
    request: CreateSpreadsheetInput, author: str, *, repair_merges: bool
) -> _Outputs:
    prepared = prepare(request, repair_merges=repair_merges)
    content = build_workbook(prepared, author=author)
    summary = describe(
        [
            (s.name, s.headers, len(s.rows), s.totals is not None)
            for s in prepared.sheets
        ]
    )
    try:
        hints = derived_column_hints(prepared)
    except Exception:
        logger.exception("[SPREADSHEET] derived-column check failed")
        hints = []
    try:
        totals = manual_total_hints(prepared)
        notes = total_notes(prepared)
    except Exception:
        logger.exception("[SPREADSHEET] manual-total check failed")
        totals, notes = [], []
    try:
        preview = build_preview(prepared)
    except Exception:
        # The preview is a convenience: never lose the file over it.
        logger.exception("[SPREADSHEET] preview build failed")
        preview = None
    computed_at = (
        prepared.computed_at.date().isoformat() if prepared.computed_at else None
    )
    merges = []
    repaired_spec = None
    for index, sheet in enumerate(prepared.sheets):
        if sheet.layout is None:
            continue
        ranges = sheet.layout.merges
        merge_notes = sheet.layout.merge_notes
        if merge_notes:
            if repaired_spec is None:
                repaired_spec = request_spec(request)
            layout = repaired_spec["sheets"][index]["layout"]
            if ranges:
                layout["merges"] = [rect.a1() for rect in ranges]
            else:
                layout.pop("merges", None)
            details = " ".join(merge_notes[:8])
            if len(merge_notes) > 8:
                details += f" {len(merge_notes) - 8} more merges were skipped."
            notes.append(f"Sheet '{sheet.name}': {details}")
        sample = ", ".join(rect.a1() for rect in ranges[:8])
        if len(ranges) > 8:
            sample += ", ..."
        detail = f" ({sample})" if sample else ""
        row_count = (
            len(sheet.rows) + int(bool(sheet.headers)) + int(sheet.totals is not None)
        )
        merges.append(
            f"Sheet '{sheet.name}' is {row_count} rows by {len(sheet.columns)} "
            f"columns and has {len(ranges)} merged ranges{detail}."
        )
    if repaired_spec is not None:
        notes.append(
            "If you keep this version, tell the user which cells were left separate."
        )
    return _Outputs(
        content=content,
        preview=preview,
        hints=hints,
        totals=totals,
        notes=notes,
        summary=summary,
        computed_at=computed_at,
        merge_summary=" ".join(merges),
        repaired_spec_json=(
            _serialize_spec(repaired_spec) if repaired_spec is not None else None
        ),
    )


async def _preview_part(
    workspace: WorkspaceFsPort,
    preview: bytes | None,
    path: str,
    published: PublishedArtifact,
    visible_name: str,
    workbook_id: str,
    version: int,
) -> UiPart | None:
    """Store the preview beside the file; None falls back to the download chip."""

    if preview is None or not published.href:
        return None
    try:
        stored = await workspace.write(
            path.removesuffix(".xlsx") + ".preview.json",
            preview,
            content_type=PREVIEW_CONTENT_TYPE,
            title=f"{visible_name}.preview.json",
        )
    except Exception:
        logger.warning(
            "[SPREADSHEET] preview upload failed (file still returned)", exc_info=True
        )
        return None
    if not stored.href:
        return None
    part = SpreadsheetPreviewPart(
        preview_id=published.key,
        file_name=f"{visible_name}.xlsx",
        xlsx_download_url=published.href,
        preview_url=stored.href,
        workbook_id=workbook_id,
        version=version,
    )
    # Capability parts join the runtime UiPart union at registry boot.
    return cast(UiPart, part)


def _error(message: str) -> tuple[str, ToolInvocationResult]:
    return message, ToolInvocationResult(tool_ref=TOOL_NAME, is_error=True)


def _created_text(
    output_file_name: str,
    hints: Sequence[str] = (),
    totals: Sequence[str] = (),
    charts_ignored: bool = False,
    summary: str = "",
    revisable: bool = True,
    computed_at: str | None = None,
    notes: Sequence[str] = (),
    merge_summary: str = "",
    base_file_name: str | None = None,
) -> str:
    note = (
        " Note: these columns hold values you computed, so the file has no formula "
        f"for them: {'; '.join(hints)}. Next time, set formula on such columns "
        "instead of computing the values yourself."
        if hints
        else ""
    )
    if totals:
        note += (
            f" Note: {'; '.join(totals)} looks like a manual total next to the "
            "automatic totals row; next time, leave totals to total."
        )
    note += "".join(f" Note: {text}" for text in notes)
    if charts_ignored:
        note += (
            " Note: charts are not supported yet; the workbook was created without "
            "the chart. Tell the user."
        )
    if computed_at:
        note += (
            f" Note: TODAY/NOW values were computed at build time ({computed_at}); "
            "Excel updates them when the file opens."
        )
    later = (
        " To change it later, call create_spreadsheet with changes (names and row "
        f"numbers as in this file). {summary}."
        if revisable
        else " This file is too large to keep for later changes: to change it, send "
        "the whole workbook in sheets."
    )
    # With a note the model may send a fix (as changes) or just reply.
    ending = (
        " If a note applies, you may send the fix as changes; otherwise reply now."
        if note
        else " Do not create it again; reply now."
    )
    if merge_summary:
        later += f" {merge_summary}"
        name = (
            f"file_name {json.dumps(base_file_name, ensure_ascii=False)}"
            if base_file_name is not None
            else "the original file name"
        )
        ending = (
            " Check the grid size and merge ranges against any visual reference or "
            "requested layout. If its geometry differs, resend the complete sheets "
            f"with corrected layout and {name}. Otherwise apply any relevant "
            "correction above or reply now."
        )
    return (
        f"The Excel file '{output_file_name}' has a download button in the chat; "
        f"do not write a download link.{note}{later} File created and shown to the "
        f"user.{ending}"
    )


class _TurnState:
    """Per-turn memory of the tool instance (tools are built per execution request)."""

    def __init__(self) -> None:
        # Request hashes to the first success text: no second copy of a repeat.
        self.created: dict[str, str] = {}
        self.base: StoredWorkbook | None = None
        self.loaded = False
        self.too_large = False


def _build_tool(ctx: CapabilityContext[EmptyModel, EmptyModel]) -> BaseTool:
    session_id = ctx.identity.session_id
    instance_id = ctx.identity.agent_instance_id
    services = ctx.services
    turn = _TurnState()
    call_lock = asyncio.Lock()
    durable = bool(session_id and instance_id)

    async def load_base() -> StoredWorkbook | None:
        if not turn.loaded:
            if durable:
                turn.base = await get_workbook_spec_store().get(
                    cast(str, session_id), cast(str, instance_id)
                )
            turn.loaded = True
        return turn.base

    async def create_spreadsheet(
        file_name: str | None = None,
        sheets: list[SheetSpec] | None = None,
        language: str | None = None,
        changes: list[dict[str, Any]] | None = None,
        charts_ignored: bool = False,
    ) -> tuple[str, ToolInvocationResult]:
        if sheets and changes:
            return _error(
                "No file was written: send either sheets (the whole workbook) or "
                "changes (to the last file), not both. To fix the last file, send "
                "only changes, e.g. {changes: [{op: 'edit_cell', sheet: 'Ventes', "
                "cell: 'B8', value: {formula: '=SUM(B2:B7)'}}]}."
            )
        if not sheets and not changes:
            return _error(
                "No file was written: send sheets (the whole workbook), or changes "
                "to change the last file you created in this conversation."
            )
        # A repeated `changes` call in a turn is the same request, never a second
        # application on top of the first result.
        change_key = (
            hashlib.sha256(
                json.dumps(
                    {"changes": changes, "file_name": file_name, "language": language},
                    sort_keys=True,
                    ensure_ascii=False,
                    default=str,
                ).encode()
            ).hexdigest()
            if changes
            else None
        )
        if change_key in turn.created:
            logger.info("[SPREADSHEET] identical repeat changes skipped")
            return turn.created[change_key], ToolInvocationResult(tool_ref=TOOL_NAME)
        try:
            base = await load_base()
        except Exception as exc:
            logger.warning("[SPREADSHEET] base load failed", exc_info=True)
            if changes:
                return _error(
                    f"No file was written: the previous workbook could not be loaded "
                    f"[{type(exc).__name__}]. Send the whole workbook in sheets."
                )
            base = None
        if changes and base is None:
            return _error(
                "No file was written: the last file is too large to keep for "
                "changes. Send the whole workbook in sheets."
                if turn.too_large
                else NO_BASE
            )
        # Applying changes and serializing a request are CPU work proportional to
        # the workbook (~0.2 s at the cell limit): off the event loop.
        try:
            request, request_key, spec_json, row_report = await asyncio.to_thread(
                _resolve_request,
                base.spec_json if changes and base else None,
                changes,
                file_name,
                sheets,
                language,
            )
        except ChangeError as exc:
            logger.info("[SPREADSHEET] rejected changes: %s", exc)
            return _error(str(exc))
        base_name = sanitize_file_name(request.file_name or "")
        same_workbook = base is not None and (
            bool(changes) or base_name == base.file_name
        )
        if request_key in turn.created:
            logger.info("[SPREADSHEET] identical repeat call skipped")
            return turn.created[request_key], ToolInvocationResult(tool_ref=TOOL_NAME)
        workspace = services.workspace_fs
        if workspace is None:
            logger.error("[SPREADSHEET] workspace_fs is not available on this runtime")
            return _error(
                "The Excel file could not be created: file output is not available "
                "on this platform. Tell the user; do not retry."
            )
        global _active_builds
        if _active_builds >= MAX_CONCURRENT_BUILDS:
            return _error(
                "The server is busy creating other Excel files right now. "
                "Please try again in a moment."
            )
        _active_builds += 1
        author = user_display_name(ctx.author, ctx.identity.user_id)
        build = asyncio.create_task(
            asyncio.to_thread(
                _build_outputs, request, author, repair_merges=not changes
            )
        )
        build.add_done_callback(_build_finished)
        try:
            # Cancellation cannot stop a running thread: keep its slot until done.
            outputs = await asyncio.shield(build)
        except SpreadsheetInputError as exc:
            logger.info("[SPREADSHEET] rejected input: %s", exc)
            return _error(f"No file was written. {exc}")

        lineage = base if same_workbook else None
        workbook_id = lineage.workbook_id if lineage else uuid.uuid4().hex[:12]
        version = lineage.version + 1 if lineage else 1
        visible_name = base_name if version == 1 else f"{base_name}-v{version}"
        output_file_name = f"{visible_name}.xlsx"
        folder = f"spreadsheets/{session_id}" if session_id else "spreadsheets"
        path = f"{folder}/{visible_name}-{uuid.uuid4().hex[:8]}.xlsx"
        spec_json = outputs.repaired_spec_json or spec_json
        stored = StoredWorkbook(workbook_id, version, base_name, spec_json)
        too_large = len(spec_json.encode()) > MAX_STORED_SPEC_BYTES
        kept = None if too_large else stored

        async def restore_base() -> None:
            if durable:
                try:
                    await _save_base(session_id, instance_id, base)
                except Exception:
                    logger.warning("[SPREADSHEET] base restore failed", exc_info=True)
                    # Reload the durable outcome before another call in this turn.
                    turn.loaded = False

        # The stored base is the commit point: saved before the file is published,
        # so a later turn never edits a workbook older than the last one delivered.
        if durable:
            try:
                await _save_base(session_id, instance_id, kept)
            except asyncio.CancelledError:
                await restore_base()
                raise
            except Exception as exc:
                logger.warning("[SPREADSHEET] base store failed", exc_info=True)
                return _error(
                    f"No file was written: the workbook state could not be saved "
                    f"[{type(exc).__name__}]. Tell the user to try again later."
                )
        try:
            published = await workspace.write(
                path,
                outputs.content,
                content_type=XLSX_CONTENT_TYPE,
                title=output_file_name,
            )
        except (Exception, asyncio.CancelledError) as exc:
            logger.exception("[SPREADSHEET] upload failed path=%s", path)
            await restore_base()
            if isinstance(exc, asyncio.CancelledError):
                raise
            return _error(
                f"The Excel file was built but could not be stored "
                f"[{type(exc).__name__}]. Tell the user to try again later."
            )

        turn.base, turn.too_large, turn.loaded = kept, too_large, True
        part = await _preview_part(
            workspace,
            outputs.preview,
            path,
            published,
            visible_name,
            workbook_id,
            version,
        )
        if part is None:
            part = LinkPart(
                href=published.href,
                title=output_file_name,
                kind=LinkKind.download,
                mime=XLSX_CONTENT_TYPE,
                document_uid=published.document_uid,
                file_name=output_file_name,
            )
        revisable = not too_large
        logger.info(
            "[SPREADSHEET] created session=%s key=%s sheets=%d bytes=%d revision=%s",
            session_id,
            published.key,
            len(request.sheets),
            len(outputs.content),
            bool(changes),
        )
        if outputs.hints:
            logger.info("[SPREADSHEET] literal derived columns=%d", len(outputs.hints))
        if outputs.totals:
            logger.info("[SPREADSHEET] manual total rows=%d", len(outputs.totals))
        if charts_ignored:
            logger.info("[SPREADSHEET] chart arguments ignored")
        text = _created_text(
            output_file_name,
            outputs.hints,
            outputs.totals,
            charts_ignored,
            outputs.summary,
            revisable,
            outputs.computed_at,
            [*outputs.notes, *row_report],
            merge_summary=outputs.merge_summary,
            base_file_name=base_name,
        )
        turn.created[request_key] = text
        if change_key is not None:
            turn.created[change_key] = text
        return text, ToolInvocationResult(tool_ref=TOOL_NAME, ui_parts=(part,))

    @wraps(create_spreadsheet)
    async def guarded_create_spreadsheet(
        **kwargs: Any,
    ) -> tuple[str, ToolInvocationResult]:
        # This guard covers calls sharing this turn-local tool instance.
        if call_lock.locked():
            return _error(
                "No file was written: another spreadsheet call is still running "
                "in this turn. Retry this call after it finishes; send changes "
                "for the same workbook in one call."
            )
        async with call_lock:
            return await create_spreadsheet(**kwargs)

    return StructuredTool.from_function(
        coroutine=guarded_create_spreadsheet,
        name=TOOL_NAME,
        description=_TOOL_DESCRIPTION,
        args_schema=CreateSpreadsheetInput,
        response_format="content_and_artifact",
    )


async def _save_base(
    session_id: str | None, instance_id: str | None, workbook: StoredWorkbook | None
) -> None:
    """Make `workbook` the next base; None clears it (too large to keep)."""

    store = get_workbook_spec_store()
    if workbook is None:
        await store.clear(cast(str, session_id), cast(str, instance_id))
    else:
        await store.put(cast(str, session_id), cast(str, instance_id), workbook)


def _resolve_request(
    base_json: str | None,
    changes: list[dict[str, Any]] | None,
    file_name: str | None,
    sheets: list[SheetSpec] | None,
    language: str | None,
) -> tuple[CreateSpreadsheetInput, str, str, list[str]]:
    """The request to build, its per-turn dedupe key, its stored JSON and the
    rows the changes touched."""

    row_report: list[str] = []
    if base_json is not None and changes:
        stored = json.loads(base_json)
        base = stored["workbook"] if stored.get("version") == 2 else stored
        spec = apply_changes(base, changes, row_report)
        if file_name:
            spec["file_name"] = file_name
        if language:
            spec["language"] = language
        try:
            request = CreateSpreadsheetInput.model_validate(spec)
        except ValidationError as exc:
            raise ChangeError(
                "No file was written: the changed workbook is not valid: "
                + "; ".join(
                    f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}"
                    for e in exc.errors()[:5]
                )
            ) from None
    else:
        request = CreateSpreadsheetInput.model_validate(
            {"file_name": file_name, "sheets": sheets, "language": language}
        )
    spec = request_spec(request)
    key_spec = {**spec, "file_name": sanitize_file_name(request.file_name or "")}
    key = hashlib.sha256(
        json.dumps(key_spec, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()
    return request, key, _serialize_spec(spec), row_report


def _serialize_spec(spec: dict[str, Any]) -> str:
    # Older replicas must fail closed instead of rebuilding a styled workbook without its layout.
    stored_spec = (
        {"version": 2, "workbook": spec}
        if any("layout" in sheet for sheet in spec["sheets"])
        else spec
    )
    return json.dumps(stored_spec, ensure_ascii=False)


def request_spec(request: CreateSpreadsheetInput) -> dict[str, Any]:
    return normalize_spec(request.model_dump(mode="json"))


class SpreadsheetCapability(AgentCapability[EmptyModel, EmptyModel, EmptyModel]):
    """Create downloadable Excel workbooks with a read-only preview pane."""

    conversation_state_tables = ("cap_spreadsheet_workbook",)
    conversation_cleanup_tables = ("cap_spreadsheet_workbook_specs",)

    manifest = CapabilityManifest(
        id=SPREADSHEET_CAPABILITY_ID,
        supports_default_activation=True,
        version="0.1.3",
        name="capability.spreadsheet.name",
        description="capability.spreadsheet.description",
        icon="table_chart",
        available_to_subagents=False,
        chat_parts=[SpreadsheetPreviewPart],
        side_panels=[SidePanelSpec(widget=PANE_WIDGET)],
        tables=[WorkbookRow, WorkbookSpecRow],
    )
    ConfigModel = EmptyModel

    async def conversation_state_keys(
        self, connection: AsyncConnection, session_id: str
    ) -> Mapping[tuple[str, str], Sequence[str]] | None:
        """Retain the specs referenced by the live rows being captured."""
        digests = await retain_workbook_specs(connection, session_id)
        return (
            {(WorkbookRow.__tablename__, "spec_sha256"): digests} if digests else None
        )

    async def copy_conversation_version_assets(
        self,
        connection: AsyncConnection,
        source_session_id: str,
        target_session_id: str,
        versions: Select[tuple[Any]],
        max_bytes: int,
    ) -> int:
        """Give a fork independent copies of its retained workbook specs."""
        return await copy_workbook_specs(
            connection, source_session_id, target_session_id, versions, max_bytes
        )

    @classmethod
    def migrations_location(cls) -> str:
        """The capability's own Alembic tree, applied under
        `cap_spreadsheet_alembic_version` by `python -m fred_runtime migrate`."""

        return str(Path(__file__).resolve().parent / "spreadsheet_migrations")

    def tools(
        self, ctx: CapabilityContext[EmptyModel, EmptyModel]
    ) -> Sequence[BaseTool]:
        return [_build_tool(ctx)]
