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

"""Chat-time tools of ``ppt_builder``: ``build_presentation`` and the image folder listing.
Arguments are coerced, never refused; a slide that fits nothing returns ``needs_revision``
(not an error), and every error result carries its text for the user."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import re
import time
import zipfile
from collections import Counter
from functools import lru_cache
from typing import (
    TYPE_CHECKING,
    Any,
    Callable,
    Dict,
    List,
    Mapping,
    Optional,
    Sequence,
    Tuple,
    cast,
)

from fred_core import convert_office_bytes_to_pdf
from fred_pod.security.structure import KeycloakUser
from fred_sdk.contracts.capability import CapabilityContext, EmptyModel
from fred_sdk.contracts.context import (
    LinkKind,
    LinkPart,
    ToolContentBlock,
    ToolContentKind,
    ToolInvocationResult,
)
from fred_sdk.contracts.runtime import RuntimeServices
from langchain_core.messages import AIMessage, BaseMessage, ToolMessage
from langchain_core.tools import BaseTool, StructuredTool
from pydantic import (
    AliasChoices,
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    ValidationInfo,
    create_model,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

from fred_capability_ppt_filler.builder import notes as speaker
from fred_capability_ppt_filler.builder import story
from fred_capability_ppt_filler.builder.assign import (
    SECTION_RULE,
    SHAPE_HINTS,
    Assignment,
    Repeat,
    SlideProblem,
    VarietyCheck,
    assign,
    assignable,
    ends_on_closing,
    renumber_parts,
    unplaced,
)
from fred_capability_ppt_filler.builder.changes import (
    CLEARABLE,
    ChangeError,
    Origin,
    SlideChange,
    apply_changes,
    cover_dropped,
    deck_delta,
    repinned,
    unchanged,
)
from fred_capability_ppt_filler.builder.charts import left_out_series, over_cap
from fred_capability_ppt_filler.builder.checks import SlideReport
from fred_capability_ppt_filler.builder.deck_plans import get_deck_plan_store
from fred_capability_ppt_filler.builder.image_library import (
    IMAGE_ID_PREFIX,
    IMAGES_SLOT,
    MAX_IMAGE_BYTES,
    ImageLibrary,
    ImageLibraryUnavailable,
    LibraryImage,
    image_library,
    unmatched_words,
)
from fred_capability_ppt_filler.builder.image_library import (
    search as search_library,
)
from fred_capability_ppt_filler.builder.models import (
    SLIDE_KINDS,
    Pattern,
    SlideKind,
    TemplateInventory,
)
from fred_capability_ppt_filler.builder.plan import (
    DECK_FIELDS,
    REPEAT_LAYOUT_HINT,
    DeckPlan,
    PlanChart,
    PlanColumn,
    PlanItem,
    PlanTable,
    SlidePlan,
    Trend,
    as_flag,
    field_hints,
    has_content,
    shown_charts,
    without_hidden,
    zone_summary,
)
from fred_capability_ppt_filler.builder.render import RenderError, render_deck
from fred_capability_ppt_filler.concurrency import HeavyJobSlot
from fred_capability_ppt_filler.fill import (
    _BYTES_OVER,
    MAX_PREFETCHED_IMAGE_BYTES,
    MAX_PREFETCHED_IMAGES,
    BuildNote,
    BuiltSlide,
    ImageBudgetError,
    PptPreviewPart,
    _pdf_key_for,
    _prefetch_image_bytes,
    _preview_version,
    _sanitize_output_file_name,
    cast_ui_part,
)
from fred_capability_ppt_filler.images import (
    NotAnImageError,
    PictureTooLargeError,
    open_picture,
    prepare_picture,
)
from fred_capability_ppt_filler.pptx_archive import slide_fingerprints

if TYPE_CHECKING:  # pragma: no cover - typing only
    from fred_capability_ppt_filler.builder.capability import PptBuilderConfig

logger = logging.getLogger(__name__)

PPT_BUILDER_CAPABILITY_ID = "ppt_builder"
BUILD_TOOL_NAME = "build_presentation"
LIST_IMAGES_TOOL_NAME = "list_presentation_images"
SEARCH_IMAGES_TOOL_NAME = "search_presentation_images"
PLATFORM_IMAGES_KEY = f"{PPT_BUILDER_CAPABILITY_ID}:platform:{IMAGES_SLOT}"
_TOOL_REF = "ppt_builder_build"
_PPTX_CONTENT_TYPE = (
    "application/vnd.openxmlformats-officedocument.presentationml.presentation"
)
_PDF_CONTENT_TYPE = "application/pdf"
_DEFAULT_FILE_NAME = "presentation.pptx"
_IMAGE_SUFFIXES = (
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".bmp",
    ".tif",
    ".tiff",
    ".webp",
    ".svg",
)

_BUSY_MESSAGE = (
    "No deck was built: the server is busy building other presentations. Tell the user and "
    "offer to try again in a moment; then make ONE call, never several calls at once."
)

# The turn waits this long for its preview, queue included; past it the deck is
# delivered as a download only.
PREVIEW_WAIT_SECONDS = 75.0

_INTERNAL_ERROR = (
    "No deck was built because of an internal problem. Tell the user and suggest "
    "trying again; if it persists, simplify the plan."
)


# --- catalogue --------------------------------------------------------------------------


def _parallel(first: Mapping[str, Any], count: int, position: int) -> str:
    slides = first.get("slides")
    head = slides[0] if isinstance(slides, list) and slides else None
    title = head.get("title") if isinstance(head, dict) else None
    which = f" (the one whose first slide is '{title}')" if title else ""
    return (
        f"No deck was built: build_presentation was called {count} times at once in this "
        f"answer; only the first call{which} is processed and this one (call {position} of "
        f"{count}) was ignored. A deck is never split across calls: send ONE call with every "
        "slide in `slides`, the cover first. To add or change slides of a delivered deck, send "
        'only `changes` ({"op": "insert", "after": N, "slides": [...]}, {"op": "replace", '
        '"slide": N, "slides": [...]}, {"op": "edit", ...}). Read the first call\'s result '
        "before calling again, and do not describe this call to the user as a deck."
    )


def round_refusal(
    messages: Sequence[BaseMessage], call_id: Optional[str]
) -> Optional[str]:
    """The refusal for a build call that is not the first of its model round:
    calls sent together are fragments or copies of one deck, so the first in
    the assistant message's order is the one built, whatever finishes first."""
    if not call_id:
        return None
    for message in reversed(messages):
        if not isinstance(message, AIMessage):
            continue
        builds = [c for c in message.tool_calls if c.get("name") == BUILD_TOOL_NAME]
        ids = [c.get("id") for c in builds]
        if call_id in ids:
            position = ids.index(call_id) + 1
            if position == 1:
                return None
            return _parallel(builds[0].get("args") or {}, len(builds), position)
    return None


def _already_delivered(file_name: str, slide_count: int) -> str:
    return (
        f"No deck was built: unchanged, deck already delivered as '{file_name}' "
        f"({slide_count} slides). This plan is exactly that deck, so nothing was rebuilt and "
        "the user's file is the same. Do not tell the user it was changed or rebuilt; to "
        "change it, send only `changes`."
    )


# Ends every revision: models planned the fix, then ended the turn without the call.
_NEXT_CALL = (
    " Your very next message MUST be a new build_presentation call with these fixes applied, "
    "never a final answer, unless the user must decide something first. Make it as a real tool call: "
    "never write the call, its JSON or the planned fixes in your reply text."
)


def _same_call(problems: str, from_changes: bool) -> str:
    """A call identical to one refused this turn gets the same answer: say so,
    and offer what breaks the loop rather than evaluate it again."""
    other = (
        "drop the change that causes it, resending every other change: this one changed nothing"
        if from_changes
        else "leave that slide out"
    )
    return (
        "No deck was built: this call is identical to one already refused in this answer, so "
        f"it is refused again ({problems}). Do not resend it: apply one of the options given "
        'then, or send each listed slide whole with {"op": "replace", "slide": N, "slides": '
        f"[...]}} in `changes` (numbers as listed), or {other}." + _NEXT_CALL
    )


def _jsonable(value: Any) -> Any:
    return value.model_dump() if isinstance(value, BaseModel) else str(value)


def _error(message: str) -> tuple[str, ToolInvocationResult]:
    """A failure (bad call, storage, render): Fred-owned text, so the runtime shows it."""
    return message, ToolInvocationResult(
        tool_ref=_TOOL_REF,
        is_error=True,
        blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=message),),
    )


def _answer(message: str) -> tuple[str, ToolInvocationResult]:
    """An expected outcome that built nothing (a revision, nothing to rebuild):
    never an error, or the runtime would end the turn on its text."""
    return message, ToolInvocationResult(
        tool_ref=_TOOL_REF,
        blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=message),),
    )


def offered_kinds(inventory: TemplateInventory) -> List[SlideKind]:
    kinds = {p.kind for p in assignable(inventory)}
    return [k for k in SLIDE_KINDS if k in kinds]


def chart_hosts(inventory: TemplateInventory) -> str:
    """Where a chart can go: ``chart`` slides, else content areas, else nowhere."""
    zones = [z for p in assignable(inventory) for z in p.zones]
    if any(z.role == "chart" for z in zones):
        return "chart"
    return "content" if any(z.chart_capable for z in zones) else ""


def multi_chart(inventory: TemplateInventory) -> bool:
    """Whether a template slide holds several charts (`charts` is offered)."""
    return any(
        sum(z.role == "chart" for z in p.zones) > 1 for p in assignable(inventory)
    )


def trend_figures(inventory: TemplateInventory) -> bool:
    """Whether items show a figure an arrow can lead (`trend` is offered)."""
    return any(
        "number" in g.item_zones for p in assignable(inventory) for g in p.groups
    )


def image_hosts(inventory: TemplateInventory) -> Tuple[List[str], List[str]]:
    """The kinds with a picture zone, then those whose items take a picture."""
    patterns = assignable(inventory)
    slides = {p.kind for p in patterns if any(z.role == "image" for z in p.zones)}
    items = {p.kind for p in patterns for g in p.groups if "image" in g.item_zones}
    return [k for k in SLIDE_KINDS if k in slides], [
        k for k in SLIDE_KINDS if k in items
    ]


def _image_rule(inventory: TemplateInventory) -> str:
    slides, items = image_hosts(inventory)
    places = []
    if slides:
        places.append(f"`image`/`images` on {', '.join(slides)} slides")
    if items:
        places.append(f"an item `image` on {', '.join(items)} slides")
    if not places:
        return " This template has no picture zone: send no image."
    return (
        f" Pictures go only where the template has a zone for them: {'; '.join(places)}"
        " (only the variants listing images). Any other slide with a picture is refused."
    )


def takeaway_zones(inventory: TemplateInventory) -> bool:
    """Whether a slide can show its takeaway (`show_takeaways` is offered)."""
    return any(z.takeaway for p in assignable(inventory) for z in p.zones)


def catalogue(inventory: TemplateInventory) -> str:
    """One line per kind the template offers, with every distinct variant: its
    label and what it holds. A hidden variant is one the model never writes for."""
    variants: Dict[str, Dict[str, str]] = {}
    designs: Dict[str, set[str]] = {}
    in_content = chart_hosts(inventory) == "content"
    for pattern in assignable(inventory):
        designs.setdefault(pattern.kind, set()).add(pattern.design_key)
        summary = zone_summary(pattern)
        if in_content and any(z.chart_capable for z in pattern.zones):
            # No chart slide: say which content area takes one instead of bullets.
            summary += "; or a chart in place of the bullets"
        variants.setdefault(pattern.kind, {}).setdefault(summary, pattern.label)

    def hint(kind: str) -> str:
        """What the kind is for and, with one design, that it always looks the same."""
        if kind not in SHAPE_HINTS:
            return ""
        return f" ({SHAPE_HINTS[kind]}{'; 1 look' if len(designs[kind]) == 1 else ''})"

    return "\n".join(
        f"- {kind}{hint(kind)}: "
        + " | ".join(f"{label}: {summary}" for summary, label in variants[kind].items())
        for kind in offered_kinds(inventory)
    )


def _args_schema(
    inventory: TemplateInventory, plan_gate: bool = False
) -> type[BaseModel]:
    """The deck plan, with the kinds this template offers as the `kind` enum
    and each text field's room in its description (JSON schema only:
    validation accepts anything and coerces it); `skip_plan` only with the gate."""
    return _schema_for(
        tuple(offered_kinds(inventory)),
        field_hints(assignable(inventory)),
        bool(chart_hosts(inventory)),
        multi_chart(inventory),
        trend_figures(inventory),
        takeaway_zones(inventory),
        plan_gate,
    )


def _kind_enum(kinds: Tuple[SlideKind, ...]) -> Any:
    """Replace the full `SlideKind` enum the type generates: models read the
    nested `anyOf` and asked for kinds this template does not offer."""

    def extra(schema: Dict[str, Any]) -> None:
        schema.pop("enum", None)
        schema["anyOf"] = [{"type": "string", "enum": list(kinds)}, {"type": "null"}]

    return extra


def _hinted(
    name: str, base: type[BaseModel], hints: Dict[str, str], prefix: str = ""
) -> Dict[str, Any]:
    """`base`'s fields that have a room hint, redeclared with it appended to
    their description (never `maxLength`: the provider would reject the call)."""
    fields: Dict[str, Any] = {}
    for field, info in base.model_fields.items():
        hint = hints.get(prefix + field)
        if hint:
            described = f"{info.description or name + ' ' + field + '.'} {hint}"
            default: Dict[str, Any] = (
                {"default_factory": info.default_factory}
                if info.default_factory
                else {"default": info.default}
            )
            fields[field] = (info.annotation, Field(description=described, **default))
    return fields


# Built per turn otherwise: pydantic model creation costs milliseconds of CPU
# on the event loop; keyed by what the schema shows, so equal templates share it.
@lru_cache(maxsize=64)
def _schema_for(
    kinds: Tuple[SlideKind, ...],
    hints: Tuple[Tuple[str, str], ...],
    charts: bool = False,
    several: bool = False,
    trends: bool = False,
    takeaways: bool = False,
    plan_gate: bool = False,
) -> type[BaseModel]:
    rooms = dict(hints)
    # Offered only where an item shows a figure: the arrow leads it.
    trend: Any = (
        (Optional[Trend], PlanItem.model_fields["trend"])
        if trends
        else (SkipJsonSchema[Optional[Trend]], None)
    )
    item = create_model(
        "BuildItem",
        __base__=PlanItem,
        **_hinted("Item", PlanItem, rooms, "items."),
        trend=trend,
    )
    column = create_model(
        "BuildColumn",
        __base__=PlanColumn,
        **_hinted("Column", PlanColumn, rooms, "columns."),
    )
    # Offered only when the template holds a table: the field is noise otherwise.
    table: Any = (
        (Optional[PlanTable], SlidePlan.model_fields["table"])
        if "table" in kinds
        else (SkipJsonSchema[Optional[PlanTable]], None)
    )
    chart: Any = (
        (Optional[PlanChart], SlidePlan.model_fields["chart"])
        if charts
        else (SkipJsonSchema[Optional[PlanChart]], None)
    )
    charts_field: Any = (
        (List[PlanChart], SlidePlan.model_fields["charts"])
        if several
        else (SkipJsonSchema[List[PlanChart]], Field(default_factory=list))
    )
    slide_model = create_model(
        "BuildSlide",
        __base__=SlidePlan,
        **_hinted("Slide", SlidePlan, rooms),
        columns=(List[column], Field(default_factory=list)),  # type: ignore[valid-type]
        items=(List[item], Field(default_factory=list)),  # type: ignore[valid-type]
        table=table,
        chart=chart,
        charts=charts_field,
        # pydantic 2.14 types create_model fields as TypeForm, which pyright cannot
        # infer for an Optional[...] value: the definitions themselves are valid.
        kind=(  # pyright: ignore[reportArgumentType]
            Optional[SlideKind],
            Field(
                default=None,
                description=(
                    "Optional, after the content: the kind of slide. Left out, the tool "
                    "infers it from the content."
                ),
                json_schema_extra=_kind_enum(kinds),
            ),
        ),
    )
    # Plain objects here: the slide schema repeated under `changes` doubled the
    # tool schema every model call pays for; they are validated as slides below.
    change = create_model(
        "BuildChange",
        __base__=SlideChange,
        slides=(
            List[Dict[str, Any]],
            Field(
                default_factory=list,
                description=(
                    "replace, insert: the new slides, each written as an entry of `slides`, "
                    "with the same fields and rooms: title, subtitle, bullets [...], columns "
                    "[{heading, bullets}], items [{number, heading, text, label, image}], "
                    "takeaway, source, image, images, "
                    + ("table {header, rows}, " if "table" in kinds else "")
                    + ("chart, " if charts else "")
                    + ("charts, " if several else "")
                    + "notes, kind."
                ),
            ),
        ),
    )
    model = create_model(
        "BuildPresentationArgs",
        __base__=BaseModel,
        __config__=ConfigDict(extra="ignore"),
        __validators__={
            "_lists": field_validator("slides", "changes", mode="before")(_listed),
            "_show": field_validator("show_takeaways", "no_closing", mode="before")(
                _flag_or_none
            ),
            "_deck": cast(Any, model_validator(mode="before")(_deck_fields_lifted)),
        },
        slides=(
            List[slide_model],
            Field(
                default_factory=list,
                description=(
                    "A new deck, or a rewrite of most slides: every slide, in order. Leave "
                    "empty when sending `changes`."
                ),
            ),
        ),  # type: ignore[valid-type]
        changes=(
            Optional[List[change]],  # type: ignore[valid-type]
            Field(
                default=None,
                description=(
                    "Instead of `slides`: changes to the last deck of this conversation, "
                    "numbered on its slides; the other slides stay as they are."
                ),
            ),
        ),
        file_name=(  # pyright: ignore[reportArgumentType]
            Optional[str],
            Field(
                default=None,
                description="Short, relevant file name for the deck; '.pptx' is added.",
            ),
        ),
        audience=(  # pyright: ignore[reportArgumentType]
            Optional[str],
            Field(default=None, description="Optional: who the deck is for."),
        ),
        main_message=(  # pyright: ignore[reportArgumentType]
            Optional[str],
            Field(
                default=None,
                validation_alias=AliasChoices("main_message", "message"),
                description="Optional: the one idea the whole deck leaves, as a sentence.",
            ),
        ),
        skip_plan=(  # pyright: ignore[reportArgumentType]
            (
                Optional[str],
                Field(
                    default=None,
                    description="Only when the user's latest message explicitly asks to "
                    "build without a plan first: quote their words.",
                ),
            )
            if plan_gate
            else (SkipJsonSchema[Optional[str]], None)
        ),
        show_takeaways=(  # pyright: ignore[reportArgumentType]
            (Optional[bool], Field(default=None, description=_SHOW_TAKEAWAYS))
            if takeaways
            else (SkipJsonSchema[Optional[bool]], None)
        ),
        no_closing=(  # pyright: ignore[reportArgumentType]
            (Optional[bool], Field(default=None, description=_NO_CLOSING))
            if "closing" in kinds
            else (SkipJsonSchema[Optional[bool]], None)
        ),
        deck_conflict=(SkipJsonSchema[Optional[str]], None),
    )
    return model


_NO_CLOSING = (
    "true only when the user explicitly asked for no closing or final slide; a slide "
    "count is never a reason."
)
_SHOW_TAKEAWAYS = (
    "true only when the user explicitly asks to show the key messages (takeaways) on "
    "the slides; otherwise leave it out: they stay in the speaker notes."
)


def _flag_or_none(value: Any) -> Optional[bool]:
    """Left out keeps the delivered deck's choice; any spelling of yes is true."""
    return None if value is None else as_flag(value)


def _listed(value: Any, info: ValidationInfo) -> Any:
    """`slides: null` beside `changes`, or one change sent as an object: a
    validation error here would reach the user as an opaque tool failure."""
    if value is None:
        return [] if info.field_name == "slides" else None
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return value
    return [value] if isinstance(value, dict) else value


# `file_name': 'Deck` as a list entry: a deck field whose JSON quoting broke.
_STRAY_FIELD = re.compile(
    r"""\s*["']?(file_name|audience|main_message)["']?\s*:\s*["']?(.*?)["']?\s*""", re.S
)
# What is left of a broken JSON object or code fence: no content at all.
_DEBRIS = re.compile(r"[\s{}\[\]`'\",:]*(json)?[\s{}\[\]`'\",:]*")


def _deck_pairs(entry: Any) -> Tuple[List[Tuple[str, str]], Any]:
    """A `slides` or `changes` entry's deck fields, and what is left of it
    (None when nothing is)."""
    if isinstance(entry, dict):
        pairs = [
            (k, v) for k, v in entry.items() if k in DECK_FIELDS and isinstance(v, str)
        ]
        rest = {k: v for k, v in entry.items() if k not in dict(pairs)}
        return pairs, (rest if rest or not pairs else None)
    if isinstance(entry, str) and (match := _STRAY_FIELD.fullmatch(entry)):
        return [(match[1], match[2])], None
    if isinstance(entry, str) and _DEBRIS.fullmatch(entry):
        return [], None
    return [], entry


def _hoisted(kwargs: Dict[str, Any]) -> Tuple[Dict[str, Any], Optional[str]]:
    """Deck fields written inside `slides` or `changes` taken to the top level,
    and debris of broken JSON dropped; a field given twice with two values is
    refused."""
    out = dict(kwargs)
    found: Dict[str, Tuple[str, str]] = {}
    for where in ("slides", "changes"):
        entries = kwargs.get(where)
        if not isinstance(entries, list):
            continue
        kept: List[Any] = []
        for entry in entries:
            pairs, rest = _deck_pairs(entry)
            if rest is not None:
                kept.append(rest)
            found.update((k, (v.strip(), where)) for k, v in pairs if v.strip())
        out[where] = kept
    for key, (value, where) in found.items():
        given = kwargs.get(key)
        if isinstance(given, str) and given.strip() and given.strip() != value:
            return kwargs, (
                f"No deck was built: `{key}` is given twice, '{given.strip()}' and "
                f"'{value}' inside `{where}`; send it once, next to `{where}`."
            )
        out[key] = value
    return out, None


def _deck_fields_lifted(cls: Any, data: Any) -> Any:
    """Before the slides are parsed: the tool runtime validates the call
    against the schema, so a lift done later sees slide objects, not dicts."""
    if not isinstance(data, dict):
        return data
    lifted, twice = _hoisted(data)
    return {**data, "deck_conflict": twice} if twice else lifted


def _sent(slide: Any) -> SlidePlan:
    """A slide as the model wrote it: a design pin it sent would bypass the
    fit and variety checks, so the fields only the tool sets are dropped."""
    plain = slide.model_dump() if isinstance(slide, BaseModel) else slide
    sent = without_hidden(SlidePlan.model_validate(plain))
    # The units written beside the values, and a table's ragged rows, are not
    # dumped: kept from the call itself so the checks see them.
    chart = getattr(slide, "chart", None)
    if isinstance(chart, PlanChart) and sent.chart is not None:
        sent = sent.model_copy(update={"chart": _with_units(sent.chart, chart)})
    table = getattr(slide, "table", None)
    if isinstance(table, PlanTable) and table.unshaped and sent.table is not None:
        update = {"unshaped": table.unshaped}
        sent = sent.model_copy(update={"table": sent.table.model_copy(update=update)})
    written = getattr(slide, "charts", None) or []
    if sent.charts and len(written) == len(sent.charts):
        update = [_with_units(mine, w) for mine, w in zip(sent.charts, written)]
        sent = sent.model_copy(update={"charts": update})
    return sent


def _with_units(mine: PlanChart, written: Any) -> PlanChart:
    if not isinstance(written, PlanChart):
        return mine
    series = [
        ours.model_copy(
            update={
                "units": theirs.units,
                "points": [
                    p.model_copy(update={"units": w.units})
                    for p, w in zip(ours.points, theirs.points)
                ],
            }
        )
        for ours, theirs in zip(mine.series, written.series)
    ]
    return mine.model_copy(update={"series": series})


def _to_plan(validated: Any) -> DeckPlan:
    return DeckPlan(
        slides=[_sent(slide) for slide in validated.slides],
        file_name=validated.file_name,
        audience=validated.audience,
        main_message=validated.main_message,
        show_takeaways=bool(getattr(validated, "show_takeaways", None)),
        no_closing=bool(getattr(validated, "no_closing", None)),
    )


_THANKS = {"fr": "Merci", "en": "Thank you"}
_CLOSING_ADDED = (
    "The last slide, a thank-you closing, was added after the slides sent: it is "
    "outside any slide count asked."
)


def _closed(plan: DeckPlan, kinds: Sequence[str]) -> Tuple[DeckPlan, bool]:
    """The built deck ends on the template's closing slide, outside the slide
    count asked, unless the user opted out: a thank-you one appended when the
    last slide is not a closing. True when one was appended."""
    slides = [s for s in plan.slides if s.invalid_entry is None]
    if (
        plan.no_closing
        or "closing" not in kinds
        or not any(has_content(s) for s in slides)
        or ends_on_closing(slides[-1])
    ):
        return plan, False
    thanks = SlidePlan(
        title=_THANKS[speaker.plan_language(plan)], kind="closing", added_closing=True
    )
    return plan.model_copy(update={"slides": [*plan.slides, thanks]}), True


def _opted_out(plan: DeckPlan) -> DeckPlan:
    """An opted-out deck without the thank-you closing the build appended;
    a closing the model wrote or edited (a contact, a new title) stays."""
    last = plan.slides[-1] if plan.slides else None
    if (
        not plan.no_closing
        or last is None
        or not last.added_closing
        or last.email
        or last.phone
        or last.title not in _THANKS.values()
    ):
        return plan
    return plan.model_copy(update={"slides": plan.slides[:-1]})


def _shown_takeaways(plan: DeckPlan) -> DeckPlan:
    """Each slide told whether its takeaway may go on the slide."""
    shown = plan.show_takeaways
    slides = [
        s
        if s.takeaway_shown == shown
        else s.model_copy(update={"takeaway_shown": shown})
        for s in plan.slides
    ]
    return plan.model_copy(update={"slides": slides})


def _to_changes(validated: Any) -> List[SlideChange]:
    return [
        change.model_copy(update={"slides": [_sent(s) for s in change.slides]})
        for change in validated.changes or []
    ]


def _unusable(raw: object) -> Optional[str]:
    """Why fetched bytes are no picture to place, None when they are one
    (header only: cheap)."""
    if isinstance(raw, ImageBudgetError):
        return f"was left out: {raw}"
    if isinstance(raw, Exception) and not _names_no_document(raw):
        return _NOT_LOADED
    if not isinstance(raw, bytes):
        return _NOT_AN_IMAGE
    try:
        open_picture(raw).close()
    except PictureTooLargeError as exc:
        return f"was left out: {exc}"
    except NotAnImageError:
        return _NOT_AN_IMAGE
    return None


_NOT_AN_IMAGE = (
    "is not a usable image and was left out: use an id from search_presentation_images or a "
    "document_id from list_presentation_images"
)


_NOT_LOADED = (
    "could not be loaded right now and was left out: build again later to add it"
)

# Knowledge Flow checks access first: an unknown or malformed uid answers 403.
_NOT_A_DOCUMENT_STATUSES = frozenset({403, 404})


def _names_no_document(error: object) -> bool:
    """A refused id, not a picture that failed to load (timeout, 5xx, quota)."""
    if isinstance(error, ImageLibraryUnavailable):
        return False
    if isinstance(error, LookupError):
        return True
    status = getattr(getattr(error, "response", None), "status_code", None)
    return status in _NOT_A_DOCUMENT_STATUSES


def _unknown_images(prefetched: Mapping[str, object]) -> set[str]:
    """Values found neither in the library nor as a document: words written in
    place of an id, not a picture that failed to load."""
    return {value for value, raw in prefetched.items() if _names_no_document(raw)}


def _search_first(unknown: set[str]) -> str:
    names = ", ".join(f"'{value}'" for value in sorted(unknown))
    verb = "is not an image id" if len(unknown) == 1 else "are not image ids"
    return (
        f"No deck was built: {names} {verb}. For each, call "
        "search_presentation_images with a few English words, then call "
        "build_presentation again with an id it returned (only `changes` for these "
        "slides, or the whole deck in `slides`). If no result fits, send the slide "
        "without that image and tell the user the image library has none. Make it a "
        "real tool call, never a final answer."
    )


def _assign_loadable(
    inventory: TemplateInventory,
    plan: DeckPlan,
    prefetched: Mapping[str, object],
    variety: VarietyCheck,
    max_uses: int,
) -> Tuple[Assignment, DeckPlan, List[str]]:
    """Assign with the pictures that load only: an id that does not must not
    count as filling a framed picture zone, which would then show its frame."""
    bad = sorted(uid for uid, raw in prefetched.items() if _unusable(raw))
    if bad:
        plan = plan.model_copy(
            update={"slides": [_without(slide, set(bad)) for slide in plan.slides]}
        )
    return assign(inventory, plan, variety, max_uses), plan, bad


def _without(slide: SlidePlan, bad: set[str]) -> SlidePlan:
    items = [
        item.model_copy(update={"image": None}) if item.image in bad else item
        for item in slide.items
    ]
    return slide.model_copy(
        update={
            "image": None if slide.image in bad else slide.image,
            "images": [i for i in slide.images if i not in bad],
            "items": items,
        }
    )


def _summary(
    built: List[BuiltSlide],
    sent: DeckPlan,
    bad: List[str],
    numbers: List[int],
    repeated: Optional[Dict[int, bool]] = None,
) -> List[BuiltSlide]:
    """The render's per-slide record, with the pictures that did not load
    before the assignment, and a layout kept (or not) as the user asked,
    noted on the first part of the slide concerned."""
    unusable = set(bad)
    noted: set[int] = set()
    for slide in built:
        number = numbers[slide.number - 1]
        if number in noted:
            continue
        noted.add(number)
        kept = (repeated or {}).get(number)
        if kept is not None:
            code = "layout_repeated" if kept else "layout_not_repeated"
            slide.notes.append(BuildNote(code=code))
        if not unusable:
            continue
        source = sent.slides[number - 1]
        named = [source.image, *source.images, *(i.image for i in source.items)]
        count = len({uid for uid in named if uid in unusable})
        same = next((n for n in slide.notes if n.code == "image_unusable"), None)
        if same is not None:
            same.count = (same.count or 0) + count
        elif count:
            slide.notes.append(BuildNote(code="image_unusable", count=count))
    return built


_DESIGN_NAME_CHARS = 28


def _design_names(inventory: TemplateInventory) -> Dict[str, str]:
    """Each design's name as the user sees it (its first template slide's),
    numbered when several share one shown (cut) label: the model must never
    read two designs as one, nor two look-alike template slides as two."""
    shown: Dict[str, str] = {}
    for p in inventory.patterns:
        if p.included:
            shown.setdefault(
                p.design_key,
                p.label
                if len(p.label) <= _DESIGN_NAME_CHARS
                else p.label[: _DESIGN_NAME_CHARS - 1].rstrip() + "…",
            )
    seen: Counter = Counter()
    names: Dict[str, str] = {}
    for pid, label in shown.items():
        seen[label] += 1
        names[pid] = label + (f" #{seen[label]}" if seen[label] > 1 else "")
    return names


def _redrawn(slide: SlidePlan, pattern: Any) -> str:
    """ ", built as a pie chart" when a chart replaced the template slide's own
    type: its name ("Grouped bar chart") no longer says what the slide shows."""
    own = {z.chart_type for z in pattern.zones if z.chart_type}
    built = [c.type for _, c in shown_charts(slide) if own and c.type not in own]
    return f", built as a {' and a '.join(built)} chart" if built else ""


def _designs_line(
    inventory: TemplateInventory, slides: Sequence[SlidePlan], patterns: Sequence[Any]
) -> str:
    """One line naming each file slide's template slide, so a request like
    "same layout as slide M" is answered with `like`, not by comparing kinds."""
    names = _design_names(inventory)
    listed = " · ".join(
        f"{number} '{names.get(p.design_key) or p.label}'{_redrawn(slide, p)}"
        for number, (slide, p) in enumerate(zip(slides, patterns), start=1)
        if p is not None
    )
    return (
        f"\nDesigns: {listed}. Slides with different names look different; to give slide N "
        'the design of slide M, send {"op": "edit", "slide": N, "field": "like", "value": M}. '
        "This line is for your next changes: do not list designs to the user."
    )


def _kinds(inventory: TemplateInventory) -> Dict[str, str]:
    return {p.id: p.kind for p in inventory.patterns}


def _image_ids(plan: DeckPlan) -> set[str]:
    ids: set[str] = set()
    for slide in plan.slides:
        if slide.image:
            ids.add(slide.image)
        ids.update(i for i in slide.images if i)
        ids.update(item.image for item in slide.items if item.image)
    return ids


# Per slide index: (problem, the slide as sent) of the previous needs_revision.
_Previous = Dict[int, Tuple[str, str]]
_LIST_FIELDS = ("bullets", "columns", "items", "images")


def _drop_op(option: str, number: int) -> str:
    """A "drop X" option for a whole slide field, with the exact `changes` op
    that does it: models never guessed how to clear a field."""
    name = option.removeprefix("drop ")
    if not option.startswith("drop ") or name not in CLEARABLE:
        return option
    value = "[]" if name in _LIST_FIELDS else "null"
    return f'{option}: {{"op": "edit", "slide": {number}, "field": "{name}", "value": {value}}}'


def _cleared_lines(
    cleared: Mapping[int, List[str]],
    plan: DeckPlan,
    numbers: Optional[List[int]] = None,
) -> List[str]:
    """What a kind edit cleared, numbered on the file when it was built."""
    return [
        f"Slide {numbers.index(n) + 1 if numbers else n}: {', '.join(fields)} cleared, "
        f"as kind '{plan.slides[n - 1].kind}' has no place for "
        f"{'them' if len(fields) > 1 else 'it'} beside the rest (to keep "
        "that text, put it in a field this kind shows)."
        for n, fields in sorted(cleared.items())
    ]


def _after_cover_lines(
    placed: List[int], numbers: Optional[List[int]] = None
) -> List[str]:
    """The slides sent before the cover, placed after it, numbered on the file."""
    return [
        f"Slide {numbers.index(n) + 1 if numbers else n} was placed after the cover, "
        "which stays the first slide."
        for n in placed
    ]


def _numbered(index: int, origins: Optional[Mapping[int, Origin]]) -> Any:
    """A refused slide as the corrected call numbers it: on the deck `changes`
    apply to, or the change that sent it."""
    origin = (origins or {}).get(index)
    if origin is None:
        return index
    if origin[0] == "new":
        return f"new, sent in changes[{origin[1]}]: fix it there"
    return origin[1]


def _needs_revision(
    assignment: Assignment,
    plan: DeckPlan,
    previous: _Previous,
    repeats: List[Repeat],
    lead: List[str],
    origins: Optional[Mapping[int, Origin]] = None,
) -> tuple[str, ToolInvocationResult]:
    """The problems, each flagged when the previous call already had it, plus a first
    call's variety ask (never a round of its own). With ``origins`` (a `changes` call),
    slides are numbered on the deck the changes apply to."""
    from_changes = origins is not None
    current: _Previous = {}
    slides = []
    # A slide renumbered by `changes` is still the one refused before.
    by_sent = {sent: (problem, sent) for problem, sent in previous.values()}
    for problem in assignment.problems:
        sent = plan.slides[problem.index - 1].model_dump_json()
        entry = problem.as_dict()
        origin = (origins or {}).get(problem.index)
        if origin is not None:
            entry["slide"] = _numbered(problem.index, origins)
        if origin is not None and origin[0] == "base":
            entry["options"] = [_drop_op(o, origin[1]) for o in problem.options]
        before = previous.get(problem.index) or by_sent.get(sent)
        if before is not None and before[0] == problem.problem:
            entry["repeated"] = (
                "you resent this slide unchanged: apply one of the options"
                if before[1] == sent
                else "the slide changed but this problem is still there: apply one of the options"
            )
        current[problem.index] = (problem.problem, sent)
        slides.append(entry)
    previous.clear()
    previous.update(current)
    payload: Dict[str, Any] = {"status": "needs_revision", "slides": slides}
    text = " ".join(
        lead
        + [
            "No deck was built: some slides cannot be built as sent (see each `problem`). Fix "
            "each slide listed under `slides` with one of its options."
        ]
    )
    if repeats:
        payload["variety"] = _variety(repeats)
        text += " Also, several slides would look the same: " + _VARIETY_ASK.format(
            restated=""
        )
    text += (
        " Then call build_presentation again with the same `changes`, corrected (all of them: "
        "they apply to the deck before them)."
        if from_changes
        else " Then call build_presentation again with only `changes` for these slides "
        "(numbers as listed), or the whole deck in `slides`."
    )
    if repeats:
        text += (
            " If the slides under `variety` must stay alike, keep them: the next deck that "
            "fits is built as is."
        )
    return _answer(text + _NEXT_CALL + "\n" + json.dumps(payload, ensure_ascii=False))


_VARIETY_ASK = (
    "recast some of the slides under `variety` as `suggested` says (the kind each slide's "
    "content already suits and what that slide holds), rewriting the content in that shape "
    "and to those sizes{restated}. " + SECTION_RULE
)


def _variety(repeats: List[Repeat]) -> List[Dict[str, Any]]:
    return [
        {
            "slides": r.slides,
            "kind": r.kind,
            "at_most": r.at_most,
            **({"in_a_row": True} if r.in_a_row else {}),
            "suggested": r.suggestions(),
        }
        for r in repeats
    ]


def _variety_revision(
    repeats: List[Repeat], assignment: Assignment
) -> tuple[str, ToolInvocationResult]:
    """Asked on the first call of a turn, on the first deck of a conversation:
    the repeated slides and what each alternative suits; a resend is built."""
    kinds = [p.kind if p else None for p in assignment.patterns]
    restated = any(
        kinds[i] in ("two_columns", "comparison") and kinds[i + 1] == "table"
        for r in repeats
        for i in (n - 1 for n in r.slides)
        if i + 1 < len(kinds)
    )
    payload = {"status": "needs_revision", "variety": _variety(repeats)}
    return _answer(
        "No deck was built yet: several slides would look the same: "
        + _VARIETY_ASK.format(
            restated=", and do not restate a table's content as columns on the slide "
            "before it"
            if restated
            else "",
        )
        + " Then call build_presentation again with `changes` replacing those slides, or the "
        "whole deck in `slides`. If these slides must stay alike, send the same call again: it "
        "will be built as is."
        + _NEXT_CALL
        + "\n"
        + json.dumps(payload, ensure_ascii=False)
    )


# The two success texts below start so; a needs_revision or an error never does.
_DELIVERED = ("Delivered: '", "The presentation '")


def _text_of(content: Any) -> str:
    if isinstance(content, str):
        return content
    blocks = content if isinstance(content, list) else []
    return "".join(
        b if isinstance(b, str) else str(b.get("text") or "")
        for b in blocks
        if isinstance(b, (str, dict))
    )


def deck_delivered(history: Sequence[BaseMessage]) -> bool:
    """Whether this conversation already holds a deck: an earlier
    build_presentation result in the messages the model was sent delivered one.
    Matched by its call id: the platform strips message names before the model call."""
    calls = {
        call.get("id")
        for m in history
        if isinstance(m, AIMessage)
        for call in m.tool_calls
        if call.get("name") == BUILD_TOOL_NAME
    }
    return any(
        isinstance(m, ToolMessage)
        and (m.name == BUILD_TOOL_NAME or m.tool_call_id in calls)
        and _text_of(m.content).startswith(_DELIVERED)
        for m in history
    )


def _no_history() -> Sequence[BaseMessage]:
    return ()


# A plan proposal starts so; a delivery, a revision or an error never does.
_PROPOSED = "Plan proposed: nothing was built yet."


# The platform question tool the plan approval goes through, and its one button.
ASK_USER = "ask_user"
APPROVE_CHOICE = "approve"
_APPROVE_LABEL = {"fr": "Approuver", "en": "Approve"}


def _tool_results(history: Sequence[BaseMessage], name: str) -> Dict[int, ToolMessage]:
    """Position → result of each call of tool `name` (matched by call id too:
    the platform strips message names before the model call)."""
    calls = {
        call.get("id")
        for m in history
        if isinstance(m, AIMessage)
        for call in m.tool_calls
        if call.get("name") == name
    }
    return {
        position: m
        for position, m in enumerate(history)
        if isinstance(m, ToolMessage) and (m.name == name or m.tool_call_id in calls)
    }


def _payload(message: ToolMessage) -> Dict[str, Any]:
    """The JSON a tool result ends with, or {}."""
    last = _text_of(message.content).strip().rsplit("\n", 1)[-1]
    try:
        value = json.loads(last)
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def _approval(history: Sequence[BaseMessage], after: int) -> Optional[str]:
    """How the user answered the approval question asked after position
    `after`: "approved", "skipped" or "revise"; None when none was answered."""
    answers = [
        m
        for position, m in _tool_results(history, ASK_USER).items()
        if position > after
    ]
    if not answers:
        return None
    payload = _payload(answers[-1])
    if payload.get("status") == "skipped":
        return "skipped"
    return "approved" if payload.get("choice_id") == APPROVE_CHOICE else "revise"


def _last_proposal(history: Sequence[BaseMessage]) -> int:
    proposals = [
        position
        for position, m in _tool_results(history, BUILD_TOOL_NAME).items()
        if _text_of(m.content).startswith(_PROPOSED)
    ]
    return proposals[-1] if proposals else -1


def plan_approved(history: Sequence[BaseMessage]) -> bool:
    """Whether the user approved the last plan the tool proposed: its Approve
    button only. Where no question was asked (no ask_user), any reply counts."""
    at = _last_proposal(history)
    if at < 0:
        return False
    asked = any(
        call.get("name") == ASK_USER
        for m in history[at + 1 :]
        if isinstance(m, AIMessage)
        for call in m.tool_calls
    )
    if asked:
        return _approval(history, at) == "approved"
    return any(m.type == "human" for m in history[at + 1 :])


def answer_stage(history: Sequence[BaseMessage]) -> Optional[str]:
    """Where the answer stands since the user's last message: "delivered",
    "proposed" (approval not asked yet), the approval's answer, or None."""
    last_human = max(
        (i for i, m in enumerate(history) if m.type == "human"), default=-1
    )
    builds = {
        i: m
        for i, m in _tool_results(history, BUILD_TOOL_NAME).items()
        if i > last_human
    }
    if not builds:
        return None
    at = max(builds)
    text = _text_of(builds[at].content)
    if text.startswith(_DELIVERED):
        return "delivered"
    if not text.startswith(_PROPOSED):
        return None
    return _approval(history, at) or "proposed"


def approval_question(
    history: Sequence[BaseMessage], args: Mapping[str, Any]
) -> Dict[str, Any]:
    """The model's approval question with the fixed choice: Approve, and a free
    answer for changes."""
    builds = _tool_results(history, BUILD_TOOL_NAME)
    at = _last_proposal(history)
    language = _payload(builds[at]).get("language") if at >= 0 else None
    label = _APPROVE_LABEL.get(str(language), _APPROVE_LABEL["en"])
    return {
        **args,
        "choices": [{"id": APPROVE_CHOICE, "label": label}],
        "allow_free_text": True,
    }


def _words(text: str) -> str:
    """Lower-case words only: quote marks, punctuation and spacing differ freely."""
    return " ".join(re.sub(r"[\W_]+", " ", text.casefold()).split())


def quoted_by_user(quote: str, history: Sequence[BaseMessage]) -> bool:
    """Whether `quote` is in the user's last message, word for word: `skip_plan`
    must quote the user, never words the model wrote itself."""
    wanted = _words(quote)
    last = next((m for m in reversed(history) if m.type == "human"), None)
    return (
        bool(wanted)
        and last is not None
        and (f" {wanted} " in f" {_words(_text_of(last.content))} ")
    )


def _merged(
    first: List[SlideProblem], second: List[SlideProblem]
) -> List[SlideProblem]:
    """One problem per slide: a slide is revised once, whatever found it."""
    by_index: Dict[int, SlideProblem] = {}
    for problem in first + second:
        same = by_index.get(problem.index)
        if same is None:
            by_index[problem.index] = problem
        else:
            same.problem += "; " + problem.problem
            same.options = list(dict.fromkeys(same.options + problem.options))
    return [by_index[i] for i in sorted(by_index)]


def _shape_of(exc: Exception) -> str:
    """Where a plan failed, never its values: they are the user's text."""
    if isinstance(exc, ValidationError):
        return "; ".join(
            f"{'.'.join(map(str, e['loc']))}: {e['type']}" for e in exc.errors()
        )
    return type(exc).__name__


def _evaluate(
    inventory: TemplateInventory,
    plan: DeckPlan,
    prefetched: Mapping[str, object],
    variety: VarietyCheck,
    max_uses: int,
    checked: Sequence[int],
) -> Tuple[Assignment, DeckPlan, List[str]]:
    """The chart-unit check, then the assignment: one revision for both."""
    plan = story.rescaled(plan)
    told = story.check(plan, checked)
    assignment, plan, bad = _assign_loadable(
        inventory, plan, prefetched, variety, max_uses
    )
    assignment.problems = _merged(assignment.problems, told)
    return assignment, plan, bad


def _proposal(
    plan: DeckPlan, patterns: Sequence[Optional[Pattern]], can_ask: bool = False
) -> tuple[str, ToolInvocationResult]:
    """The bare outline for the user to validate: no notes, so the model has
    nothing to relay but the outline; the delivery tells what was adapted."""
    kinds = [p.kind if p else None for p in patterns]
    payload = {
        "status": "plan_proposed",
        "slides": len(plan.slides),
        "language": speaker.plan_language(plan),
    }
    ask = (
        "Now call ask_user: its `question` shows this outline in the user's language and "
        "asks whether to build it; the approval button and a free answer for changes are "
        "added for you. If they approve, build it: the whole deck in `slides`, or `changes` "
        "to this plan. Any other answer is the changes they want: send them in `changes`, "
        "and the tool proposes the revised plan."
        if can_ask
        else "Show this outline to the user in their language and ask them to validate or "
        "correct it; end your answer; do not call build_presentation again in this answer. "
        "Once they answer, build it: the whole deck in `slides`, or `changes` to this plan."
    )
    return _answer(
        f"{_PROPOSED} {ask}\n{story.outline(plan, kinds)}\n"
        + json.dumps(payload, ensure_ascii=False)
    )


def _issue_line(report: SlideReport) -> Optional[str]:
    """What the user should know of one built slide; template example text
    removed or a font shrunk is not worth telling."""
    parts = []
    if report.truncated:
        parts.append(f"text cut to fit in {', '.join(report.truncated)}")
    if report.lost:
        parts.append(f"not placed: {', '.join(report.lost)} (no room on this slide)")
    return f"Slide {report.position}: " + "; ".join(parts) + "." if parts else None


def _build_notes(plan: DeckPlan, issues: List[SlideReport], notes: List[str]) -> str:
    """Facts about the delivered deck: the answer is closed then, so the model
    relays them and the user asks for a fix in their next message."""
    lines = [
        f"Entry {index} of the outline was not a slide and was left out."
        for index, slide in enumerate(plan.slides, start=1)
        if slide.invalid_entry is not None
    ]
    lines += [line for line in map(_issue_line, issues) if line] + notes
    if not lines:
        return ""
    return (
        "\nTell the user (they can ask for a fix in their next message):\n"
        + "\n".join(lines)
    )


def _prepare_and_render(
    template_bytes: bytes,
    inventory: TemplateInventory,
    plan: DeckPlan,
    patterns: List[Any],
    prefetched: Dict[str, object],
    numbers: Optional[List[int]] = None,
    starts: Optional[List[int]] = None,
    author: KeycloakUser | str | None = None,
):
    """Picture validation/transcoding and the render, together in one worker
    thread: Pillow decoding a large WEBP is hundreds of milliseconds of CPU.
    An unusable picture is left out (the renderer reports it), never fatal."""
    images = {}
    for document_id, raw in prefetched.items():
        if not isinstance(raw, bytes):
            continue
        try:
            images[document_id] = prepare_picture(raw)
        except NotAnImageError:
            continue
    result = render_deck(
        template_bytes,
        inventory,
        plan,
        patterns,
        images,
        numbers,
        starts,
        author=author,
    )
    result.fingerprints = slide_fingerprints(result.pptx)
    return result


# --- the base of a `changes` call ----------------------------------------------------------

# Both sent: which one to keep, by whether the user already has a deck.
_BOTH_MODES = (
    "No deck was built: the call sent both `slides` and `changes`, which never go together. ",
    "There is no delivered deck yet: send only `slides`, with every slide of the deck in "
    "order (the slides `changes` added included).",
    "The user has a deck: send only `changes`, numbered on its slides (`slides` only to "
    "rewrite most of the deck).",
)
_NO_CHANGE = (
    "No deck was built: `changes` is empty. List at least one change, or send the whole deck "
    "in `slides`."
)
_UNCHANGED = (
    "No deck was built: nothing changed. These changes leave the deck as it is (each "
    "value sent equals the current one and every slide keeps its template slide), so the "
    "user's file is the same as before. Do not tell the user it was changed. To change text, "
    'send `edit` with the new text; for the design of another slide ("same layout as slide '
    'M"), send {"op": "edit", "slide": N, "field": "like", "value": M}; resending the kind a '
    "slide already has never moves it to another design. If the deck already shows what the user asked, "
    "tell them so."
)
# A resend that keeps the deck but loses its cover is an edit gone wrong (an
# added first slide written over it), never a new deck.
_COVER_DROPPED = (
    "No deck was built: this resends the user's deck with most of its slides but without "
    "its cover. Keep the cover: to add a slide at the start, send only `changes` with an "
    "insert `after: 1` (right after the cover); never replace a slide to keep the slide "
    "count. To remove the cover because the user asked, send `changes` with a remove of "
    "slide 1."
    + _NEXT_CALL
    + "\n"
    + json.dumps({"status": "needs_revision", "cover": "dropped"})
)
_NO_BASE = (
    "No deck was built: there is no previous deck in this conversation to change. Send the "
    "whole deck in `slides`."
)
_BASE_UNREADABLE = (
    "No deck was built: the previous deck could not be read right now. Send the whole deck "
    "in `slides`."
)


class _BasePlans:
    """The last delivered deck of this conversation and agent, in the shared
    store; without a session (eval, tests) there is nothing to share."""

    def __init__(self, session_id: Optional[str], instance_id: Optional[str]) -> None:
        self._key = (session_id, instance_id or "") if session_id else None
        self._written: Optional[str] = None

    async def read(self) -> Optional[DeckPlan]:
        if self._key is None:
            return None
        stored = await get_deck_plan_store().get(*self._key)
        if stored is None:
            return None
        try:
            return DeckPlan.model_validate_json(stored)
        except ValueError:
            logger.warning("[PPTBUILD][TOOL] stored base plan no longer validates")
            return None

    async def write(self, plan: DeckPlan) -> None:
        if self._key is None:
            return
        data = plan.model_dump_json()
        if data == self._written:
            return
        try:
            await get_deck_plan_store().put(*self._key, data)
            self._written = data
        except Exception:  # noqa: BLE001 - the deck itself is unaffected
            logger.warning("[PPTBUILD][TOOL] base plan not stored", exc_info=True)


# --- tools ------------------------------------------------------------------------------------


def capability_image_library(
    ctx: "CapabilityContext[PptBuilderConfig, EmptyModel]",
) -> Optional[ImageLibrary]:
    """The agent's own library, else the platform's unless it has its own template."""
    artifacts = ctx.services.preparation_artifacts
    if ctx.config.images_sha256:
        return image_library(artifacts, PPT_BUILDER_CAPABILITY_ID)
    if ctx.config.template_sha256 is not None:
        return None
    return image_library(artifacts, PLATFORM_IMAGES_KEY)


def build_search_images_tool(library: ImageLibrary) -> BaseTool:
    """Search the capability's image library by meaning, from the descriptions
    written at preparation: no model call in the turn."""

    async def _search_images(query: str) -> str:
        try:
            images = (await library.catalog()).images
        except Exception:  # noqa: BLE001 - the turn goes on without the library
            logger.warning("[PPTBUILD][TOOL] image library unreadable", exc_info=True)
            return (
                "The image library is unavailable: build the deck without its images."
            )
        # Up to 2,000 entries are tokenised: about 0.1 s of CPU kept off the event loop.
        found = await asyncio.to_thread(search_library, images, query)
        if not found:
            return (
                f"No image matches '{query}'. Try other English words, or "
                "build without this image; never make up an image id. In your final "
                f"answer, tell the user the image library has no image of '{query}'."
            )
        listed = json.dumps(
            [
                {
                    "id": image.id,
                    "name": image.path,
                    **({"description": image.description} if image.description else {}),
                }
                for image in found
            ],
            ensure_ascii=False,
        )
        # A partial match must not pass for the image asked for.
        missing = unmatched_words(found[0], query)
        if missing:
            words = ", ".join(repr(w) for w in missing)
            return (
                f"No image matches {words}: these only match the other words. Use one "
                "only if it fits, else build without it or ask the user; never pass "
                "another image off as the one asked for. If you build without it, tell "
                f"the user in your final answer that the image library has no {words}."
                "\n" + listed
            )
        return listed

    return StructuredTool.from_function(
        coroutine=_search_images,
        name=SEARCH_IMAGES_TOOL_NAME,
        description=(
            "Search the image library of the presentation (pictograms, logos, pictures). "
            "Before building, call it whenever a slide would be clearer with a picture, "
            "describing what you need in a few English words, whatever the language of "
            "the conversation (e.g. 'belgian flag', 'security padlock'). Returns the best matches as a JSON list of {id, name, "
            "description}; pass an id as an image value in build_presentation. Use only "
            "ids it returned: when none fits, build without that image or ask the user."
        ),
    )


def build_list_images_tool(
    ctx: "CapabilityContext[PptBuilderConfig, EmptyModel]",
) -> BaseTool:
    """List the image documents of one team folder, resolved at call time."""
    services = ctx.services

    async def _list_images(folder: str) -> str:
        port = services.document_folders
        if port is None:
            raise RuntimeError(
                "ppt_builder: RuntimeServices.document_folders is not available on this execution path."
            )
        normalized = folder.strip().strip("/")
        tag_id = await port.resolve_folder(normalized)
        if tag_id is None:
            return f"No folder named '{normalized}' in the team's resources. Ask the user for the folder path, or use list_document_tree to browse."
        entries = await port.list_folder_documents(tag_id)
        images = [
            e for e in entries if e.document_name.lower().endswith(_IMAGE_SUFFIXES)
        ]
        if not images:
            return (
                f"The folder '{normalized}' holds no image. Build the deck without images, "
                "or ask the user for another folder."
            )
        return json.dumps(
            [{"document_id": e.document_uid, "name": e.document_name} for e in images]
        )

    return StructuredTool.from_function(
        coroutine=_list_images,
        name=LIST_IMAGES_TOOL_NAME,
        description=(
            "List the image documents in one folder of the team's resources (pass the folder path, "
            "e.g. 'Images/Sites'). Returns a JSON list of {document_id, name}; pass a document_id as an "
            "image value in build_presentation. Only needed when the plan uses images."
        ),
    )


def build_image_tools(
    ctx: "CapabilityContext[PptBuilderConfig, EmptyModel]",
    library: Optional[ImageLibrary] = None,
) -> List[BaseTool]:
    """The team folder listing, plus the library search when a library applies."""
    library = library if library is not None else capability_image_library(ctx)
    listing = build_list_images_tool(ctx)
    return (
        [listing] if library is None else [listing, build_search_images_tool(library)]
    )


class _PreviousImagesUnavailable(ValueError):
    """A targeted edit needs images from the existing deck."""


def _published_images(pptx: bytes, digests: set[str]) -> dict[str, bytes]:
    remaining = set(digests)
    found: dict[str, bytes] = {}
    with zipfile.ZipFile(io.BytesIO(pptx)) as archive:
        for info in archive.infolist():
            if not remaining:
                break
            if (
                not info.filename.startswith("ppt/media/")
                or info.file_size > MAX_IMAGE_BYTES
            ):
                continue
            content = archive.read(info)
            digest = hashlib.sha256(content).hexdigest()
            if digest in remaining:
                found[digest] = content
                remaining.remove(digest)
    if remaining:
        raise _PreviousImagesUnavailable(
            "The previous deck is missing a library picture"
        )
    return found


async def _prefetch_deck_images(
    services: RuntimeServices,
    library: Optional[ImageLibrary],
    image_ids: set[str],
    base: Optional[DeckPlan],
    session_id: Optional[str],
    slot: HeavyJobSlot,
) -> tuple[Dict[str, object], dict[str, str]]:
    previous = base.library_image_hashes if base is not None and base.delivered else {}
    retained = image_ids & previous.keys()
    ordered = sorted(retained) + sorted(image_ids - retained)
    allowed = set(ordered[:MAX_PREFETCHED_IMAGES])
    found: dict[str, LibraryImage] = {}
    pictures: Dict[str, object] = {}
    if library is not None and allowed:
        try:
            found = await library.lookup(allowed)
        except Exception as exc:  # noqa: BLE001 - a previous deck can still supply its images
            logger.warning("[PPTBUILD][TOOL] image library unreadable", exc_info=True)
            # Library ids are not document ids: never send them to Knowledge Flow.
            unreadable = ImageLibraryUnavailable("the image library is unavailable")
            unreadable.__cause__ = exc
            pictures = {
                value: unreadable
                for value in allowed
                if value.strip().lower().startswith(IMAGE_ID_PREFIX)
            }
    wanted = {
        value: image
        for value, image in found.items()
        if value not in retained or previous[value] == image.sha256
    }
    if library is not None:
        pictures.update(await library.read(wanted, slot=slot))
    missing = {
        value: previous[value]
        for value in retained & allowed
        if not isinstance(pictures.get(value), bytes)
    }
    if missing:
        workspace = services.workspace_fs
        if (
            workspace is None
            or session_id is None
            or base is None
            or base.office_version_path is None
        ):
            raise _PreviousImagesUnavailable("The previous deck is unavailable")
        try:
            pptx = await workspace.read(
                f"outputs/{session_id}/{base.office_version_path}"
            )
            originals = await slot.run(_published_images, pptx, set(missing.values()))
        except Exception as exc:
            raise _PreviousImagesUnavailable(
                "The previous deck images are unavailable"
            ) from exc
        pictures.update({value: originals[digest] for value, digest in missing.items()})

    image_hashes = {}
    remaining_bytes = MAX_PREFETCHED_IMAGE_BYTES
    for value in ordered[:MAX_PREFETCHED_IMAGES]:
        picture = pictures.get(value)
        if isinstance(picture, bytes):
            if len(picture) > remaining_bytes:
                pictures[value] = ImageBudgetError(_BYTES_OVER)
                continue
            remaining_bytes -= len(picture)
            digest = previous.get(value) or found[value].sha256
            image_hashes[value] = digest or await slot.run(
                lambda content: hashlib.sha256(content).hexdigest(), picture
            )
    document_ids = allowed - pictures.keys()
    if document_ids:
        if services.document_content is None:
            raise RuntimeError(
                "ppt_builder: RuntimeServices.document_content is not available on this execution path."
            )
        pictures.update(
            await _prefetch_image_bytes(
                document_ids, services, byte_budget=remaining_bytes
            )
        )
    for value in ordered[MAX_PREFETCHED_IMAGES:]:
        pictures[value] = ImageBudgetError(
            f"a deck holds at most {MAX_PREFETCHED_IMAGES} pictures"
        )
    return pictures, image_hashes


def _guide(
    variety: VarietyCheck,
    max_uses: int,
    charts: str = "",
    several: bool = False,
) -> str:
    """Choosing kinds by what they are for, the chart forms, and the author's max."""
    pairs = []
    if charts:
        pairs.append("two measures per item → chart scatter (bubble for a third)")
        pairs.append("items scored on several criteria → chart radar")
    if several:
        pairs.append(
            "two to four related measures side by side, one per chart → a slide with "
            "`charts` (only the counts the catalogue lists)"
        )
    lead = (
        " Choose each slide's kind by its content's shape, as each kind below says"
        + (f"; {'; '.join(pairs)}." if pairs else ".")
    )
    if variety == "off":
        return lead
    if max_uses == 1:
        return lead + f" Each slide must look different. {SECTION_RULE}"
    if variety == "kind":
        return lead + (
            f" Use any kind below on at most {max_uses} slides, cover, agenda, "
            f"section and closing aside. {SECTION_RULE}"
        )
    return lead + f" Use any variant below at most {max_uses} times. {SECTION_RULE}"


def _description(
    inventory: TemplateInventory, variety: VarietyCheck, max_uses: int
) -> str:
    kinds = offered_kinds(inventory)
    charts = chart_hosts(inventory)
    several = multi_chart(inventory)
    trends = trend_figures(inventory)
    rules = ""
    if "cover" in kinds:
        rules += " A first slide of only a title and subtitle is the cover."
    if "closing" in kinds:
        rules += (
            " A closing slide can only be the last one. The tool adds a thank-you closing"
            " after your slides, outside any slide count asked: write one only to give"
            " the user's contact details."
        )
    rules += _image_rule(inventory)
    if takeaway_zones(inventory):
        rules += (
            " Takeaways stay in the speaker notes; set show_takeaways: true only when the "
            "user explicitly asks to show the key messages on the slides: a slide listing a "
            "takeaway zone then shows its takeaway there, in place of bullets."
        )
    return (
        "Build a PowerPoint presentation from a plan of slides, on the agent's template. "
        "A NEW deck: write out every slide in `slides`, in order, in ONE call - an eight-slide deck means "
        "eight entries, and the deck holds exactly what you send, not what you planned. Never split a deck "
        "across several calls and never call this tool twice at once. "
        "To CHANGE the last deck of this conversation (a fix after needs_revision, or a change the user asks "
        "for, even on several slides), send only `changes`, numbered on that deck's slides: "
        '{"op": "replace", "slide": N, "slides": [...]}, {"op": "insert", "after": N '
        + "(1 = right after the cover; 0 only for a new first slide placed before the cover)"
        + ', "slides": [...]}, {"op": "remove", "slide": N}, {"op": "move", "slide": N, '
        '"after": M}, {"op": "edit", "slide": N, "field": "title" | "bullets[1]" | "items[2].label"'
        + (
            ' | "chart.series[0].values[2]" | "chart.series[0].points[2].y" | '
            '"chart.x_title" | "chart.show" | "chart.highlight"'
            if charts
            else ""
        )
        + (' | "charts[1].series[0].values[2]"' if several else "")
        + ' (indexes from 0), "value": ...}. The other slides stay exactly as they were and the whole deck is rebuilt. '
        "To change text inside a slide, use `edit`: the slide keeps its design; `replace` is for "
        "a different slide (one of the same kind keeps the replaced slide's design when it fits). "
        'When the user wants a slide to look like another ("same layout/design as slide M"), send '
        '{"op": "edit", "slide": N, "field": "like", "value": M}: slide N takes slide M\'s template slide; '
        "resending a slide's current kind or text never changes its design. "
        'Identical consecutive slides the user asked for: {"op": "edit", "slide": N, "field": '
        '"repeat_layout", "value": true}. '
        "For each slide write first its `takeaway` (what the audience concludes, as a sentence; "
        "not on cover, agenda, section, closing and quote slides), then its content: title "
        "(that conclusion as a short sentence: a claim, not a topic), subtitle, bullets (telegraphic, "
        "'- ' prefix for a sub-bullet, **bold** allowed), columns [{heading, bullets}], items [{number, "
        "heading, text, label, image"
        + (", trend (up, down or flat: an arrow before the number)" if trends else "")
        + "}], image/images (ids from search_presentation_images or document_ids from list_presentation_images), "
        + (
            "table {header, rows} for tabular data (total_row: true when the last row "
            "is a total; highlight_row, highlight_column: the first cell or header of "
            "the one row or column that matters), "
            if "table" in kinds
            else ""
        )
        + (
            "chart {type, categories, series [{name, values}], title, unit, show} for numbers "
            "(data only: the template sets its colours, fonts and place; a pie or doughnut "
            "labels its slices with their values when `unit` is set, else with percentages "
            "of the total: set show 'share', 'value' or 'both' to choose; to make one category or "
            "series stand out, set highlight to its name, never a colour; sort: 'desc' "
            "puts the largest first; stacked_as: 'percent' shows a stacked_column as "
            "shares of 100 %, stacked_bar too; scatter and bubble take series [{name, "
            "points [{x, y, size, label}]}] with x_title, x_unit, y_title, unit (bubble: "
            "size_title, size_unit) instead of categories and values), "
            if charts
            else ""
        )
        + (
            "charts [chart, …] for several charts on one slide, each with its title "
            "(only on a slide listed with charts×N, exactly N), "
            if several
            else ""
        )
        + "notes, `source` for content from the user's documents or data (document name, 'user', "
        "or 'illustrative' only when the user asked for made-up data; left out for general "
        "knowledge); then, "
        "optionally, its `kind` from the list below (left out, it is inferred from the content; a kind "
        "the template cannot use there is replaced by a close kind that holds the content, never an "
        "unrelated one). The tool picks the "
        "template slide for each entry. `repeat_layout`: "
        + REPEAT_LAYOUT_HINT
        + rules
        + " A slide holds only the fields its kind lists below (no subtitle on a kind that lists "
        "none, item numbers only where listed). A variant marked `images×N` needs exactly N images. "
        "Use `image` for a single picture and spread extra pictures across slides with matching "
        "image zones. Respect the limits below: a slide is not "
        "a document. If a slide fits no slide of the template, nothing is built and the result lists, per "
        "slide, what to change: apply it with `changes`. The result is shown to the user automatically; "
        "never write a download link. Each call's deck replaces the previous one.\n"
        + _guide(variety, max_uses, charts, several)
        + "\n"
        "Slide kinds of this template, with each variant's name and what each zone holds at full "
        "size (words, then ≈chars per line × lines; items max N; variants separated by |). Write to "
        "these sizes, counting words:\n" + catalogue(inventory)
    )


def build_builder_tools(
    ctx: "CapabilityContext[PptBuilderConfig, EmptyModel]",
    template_bytes_loader,
    inventory: TemplateInventory,
    history: Callable[[], Sequence[BaseMessage]] = _no_history,
    can_ask: Callable[[], bool] = lambda: False,
) -> list[BaseTool]:
    """The build tool bound to one turn's context and effective inventory. ``history``
    returns the messages of the model call that asked for the tool; ``can_ask``
    whether that call offered the ask_user tool."""
    services = ctx.services
    identity = ctx.identity
    validate_plan = ctx.config.validate_plan
    args_schema = _args_schema(inventory, validate_plan)
    offered = offered_kinds(inventory)
    previous_problems: _Previous = {}
    # Variety is asked on the turn's first evaluated plan (one tool instance)
    # only: a call refused before evaluation does not use the ask up.
    called = False
    variety = ctx.config.variety_check
    max_uses = ctx.config.variety_max_uses
    library = capability_image_library(ctx)

    # One build at a time: parallel calls of a round are refused by the
    # middleware, this guards the turn's state when the tool is called directly.
    build_lock = asyncio.Lock()
    # What this turn's `changes` apply to: the delivered deck, or a refused or
    # proposed `slides` plan. A refused `changes` call leaves it unchanged; a
    # refused plan is never stored for later turns.
    turn_base: List[DeckPlan] = []
    # Calls refused this turn, keyed with the plan they applied to: the same
    # call on the same base is refused again without a new evaluation.
    refused_calls: Dict[str, str] = {}
    # Image values sent back once for a search: a second time they are left out.
    searched: set[str] = set()
    # The deck delivered this turn and its file name: a `slides` resend of it is
    # answered without a rebuild (same turn only, so the template is the same).
    turn_delivered: List[Tuple[DeckPlan, str]] = []
    plans = _BasePlans(identity.session_id, identity.agent_instance_id)
    # Series of charts sent over their cap this turn: the delivery names those
    # the resend left out.
    capped: Dict[str, List[str]] = {}

    async def delivered_before(base: Optional[DeckPlan]) -> bool:
        if turn_delivered or (base is not None and base.delivered):
            return True
        if deck_delivered(history()):
            return True
        try:
            stored = await plans.read() if base is None else None
        except Exception:  # noqa: BLE001 - no proof of a deck: the plan is shown
            logger.warning("[PPTBUILD][TOOL] base plan unreadable", exc_info=True)
            return False
        return stored is not None and stored.delivered

    async def previous_deck(base: Optional[DeckPlan]) -> Optional[DeckPlan]:
        """The deck the user had before this build, if one was delivered."""
        if turn_delivered:
            return turn_delivered[0][0]
        if base is not None and base.delivered:
            return base
        try:
            stored = await plans.read()
        except Exception:  # noqa: BLE001 - the delta line is only a help
            logger.warning("[PPTBUILD][TOOL] base plan unreadable", exc_info=True)
            return None
        return stored if stored is not None and stored.delivered else None

    async def _build(**kwargs: object) -> tuple[str, ToolInvocationResult]:
        async with build_lock:
            slot = HeavyJobSlot(acquired=False)
            try:
                return await _build_plan(slot, **kwargs)
            finally:
                slot.close()

    async def _build_plan(
        slot: HeavyJobSlot, /, **kwargs: object
    ) -> tuple[str, ToolInvocationResult]:
        nonlocal called
        try:
            validated: Any = args_schema(**kwargs)
            if validated.deck_conflict:
                return _error(validated.deck_conflict)
            plan = _to_plan(validated)
            changes = None if validated.changes is None else _to_changes(validated)
        except Exception as exc:  # noqa: BLE001 - coercion makes this unexpected
            logger.warning("[PPTBUILD][TOOL] unreadable plan: %s", _shape_of(exc))
            return _error(
                "No deck was built: the slide plan could not be read. Call build_presentation "
                "again with 'slides' as a list of objects, each with its content (title, "
                "bullets, items…)."
            )
        base: Optional[DeckPlan] = None
        cleared: Dict[int, List[str]] = {}
        origins: Dict[int, Origin] = {}
        after_cover: List[int] = []
        if changes is not None and (changes or not plan.slides):
            if plan.slides:
                has_deck = await delivered_before(None)
                return _error(_BOTH_MODES[0] + _BOTH_MODES[2 if has_deck else 1])
            if not changes:
                return _error(_NO_CHANGE)
            try:
                base = turn_base[0] if turn_base else await plans.read()
            except Exception:  # noqa: BLE001 - the model can resend the whole deck
                logger.warning("[PPTBUILD][TOOL] base plan unreadable", exc_info=True)
                return _error(_BASE_UNREADABLE)
            if base is None:
                return _error(_NO_BASE)
            try:
                changed = apply_changes(
                    base,
                    changes,
                    lambda slide: unplaced(inventory, slide, slide.kind),
                    cleared,
                    origins,
                    _kinds(inventory),
                    after_cover,
                )
            except ChangeError as exc:
                return _error(
                    "No deck was built: some changes cannot be applied to the previous "
                    "deck (nothing was changed). Fix them and send all the changes again:\n"
                    + "\n".join(exc.problems)
                )
            show = getattr(validated, "show_takeaways", None)
            no_closing = getattr(validated, "no_closing", None)
            plan = changed.model_copy(
                update={
                    "file_name": validated.file_name or changed.file_name,
                    "audience": validated.audience or changed.audience,
                    "main_message": validated.main_message or changed.main_message,
                    "show_takeaways": changed.show_takeaways if show is None else show,
                    "no_closing": changed.no_closing
                    if no_closing is None
                    else no_closing,
                }
            )
            plan = _opted_out(plan)
            # Rebuilt, an identical deck would read as a change done.
            if (
                base.delivered
                and plan.file_name == base.file_name
                and plan.show_takeaways == base.show_takeaways
                and plan.no_closing == base.no_closing
                and unchanged(base, plan, _kinds(inventory))
            ):
                return _answer(_UNCHANGED)

        delivered = await previous_deck(None) if base is None else None
        if delivered is not None:
            if cover_dropped(delivered, plan, _kinds(inventory)):
                return _answer(_COVER_DROPPED)
            plan = repinned(delivered, plan, _kinds(inventory))
            # A resend that does not say keeps the delivered deck's opt-out.
            if getattr(validated, "no_closing", None) is None:
                plan = plan.model_copy(update={"no_closing": delivered.no_closing})

        call_key = json.dumps(kwargs, sort_keys=True, default=_jsonable) + (
            base.model_dump_json() if base is not None else ""
        )
        if call_key in refused_calls:
            return _answer(_same_call(refused_calls[call_key], base is not None))

        def refused(stored: DeckPlan) -> None:
            if base is None:
                turn_base[:] = [stored]

        if base is not None and not plan.slides:
            return _error(
                "No deck was built: these changes remove every slide of the deck "
                "(nothing was changed). Keep at least one slide, or to start a new "
                "deck send it whole in `slides`."
            )
        if not any(has_content(s) for s in plan.slides if s.invalid_entry is None):
            return _error(
                "No deck was built: every slide of the plan is empty. Write each slide's "
                "content (title, bullets, items…) and call build_presentation again."
            )
        if not slot.acquire():
            return _error(_BUSY_MESSAGE)
        try:
            prefetched, library_hashes = await _prefetch_deck_images(
                services, library, _image_ids(plan), base, identity.session_id, slot
            )
        except _PreviousImagesUnavailable:
            logger.warning(
                "[PPTBUILD][TOOL] previous deck images unavailable", exc_info=True
            )
            return _error(
                "The previous deck's pictures could not be read. The deck is unchanged. "
                "Ask the user whether to try again or build a new deck with the current library."
            )
        unknown = (
            _unknown_images(prefetched) - searched if library is not None else set()
        )
        if unknown:
            searched.update(unknown)
            refused(plan)
            return _answer(_search_first(unknown))
        # The user validated the plan: its slides stay as they agreed.
        answered = validate_plan and plan_approved(history())
        proposing = (
            validate_plan
            and not answered
            and not (
                validated.skip_plan and quoted_by_user(validated.skip_plan, history())
            )
            and not await delivered_before(base)
        )
        # Added only to a deck that is built: the outline the user reviews
        # shows the slides sent, so nothing in it reads as one too many.
        plan, closing_added = (plan, False) if proposing else _closed(plan, offered)
        sent = plan
        # Only the slides `changes` touch are checked: an edit is never refused
        # over a slide it leaves as it was.
        kept = {id(s) for s in base.slides} if base is not None else set()
        checked = [n for n, s in enumerate(plan.slides, start=1) if id(s) not in kept]
        # After `checked`: the copies it makes are not slides the call changed.
        plan = renumber_parts(_shown_takeaways(plan))
        capped.update(over_cap(plan.slides))
        try:
            assignment, plan, bad = await slot.run(
                _evaluate,
                inventory,
                plan,
                prefetched,
                variety,
                max_uses,
                checked,
            )
        except Exception:  # noqa: BLE001 - a checker bug must not escape the tool
            logger.exception("[PPTBUILD][TOOL] plan evaluation FAILED")
            return _error(_INTERNAL_ERROR)
        first, called = not called, True
        unloadable = [f"image '{uid}' {_unusable(prefetched[uid])}." for uid in bad]
        workspace = services.workspace_fs
        session_id = identity.session_id
        asking = first and variety != "off"
        repeats = [r for r in assignment.repeats if r.revisable] if asking else []
        # `changes` change a deck the conversation has, even when the history
        # sent to the model no longer shows it; read only when an ask would follow.
        if repeats and (base is not None or deck_delivered(history())):
            repeats = []
        if answered:
            repeats = []
        if assignment.problems:
            refused(plan)
            refused_calls[call_key] = "; ".join(
                f"slide {_numbered(p.index, origins)}: {p.problem}"
                for p in assignment.problems
            )
            return _needs_revision(
                assignment,
                plan,
                previous_problems,
                repeats,
                unloadable
                + _cleared_lines(cleared, plan)
                + _after_cover_lines(after_cover),
                origins if base is not None else None,
            )
        previous_problems.clear()
        if repeats:
            refused(plan)
            return _variety_revision(repeats, assignment)
        if proposing:
            proposal, patterns, _ = assignment.deck(plan, for_proposal=True)
            proposed = proposal.model_copy(
                update={"proposed": True, "delivered": False}
            )
            turn_base[:] = [proposed]
            await plans.write(proposed)
            return _proposal(proposed, patterns, can_ask())

        # A continuation is saved as a slide of its own, so `changes` use file numbering.
        deck, patterns, numbers = assignment.deck(plan)
        deck = deck.model_copy(
            update={
                "delivered": True,
                "slides": [
                    s.model_copy(
                        update={
                            "built_on": p.id if p else None,
                            "asked_design": None,
                            "asked_from": None,
                        }
                    )
                    for s, p in zip(deck.slides, patterns)
                ],
            }
        )
        if base is None and turn_delivered:
            delivered, delivered_name = turn_delivered[0]
            if (
                delivered.file_name == deck.file_name
                and delivered.show_takeaways == deck.show_takeaways
                and unchanged(delivered, deck, _kinds(inventory))
            ):
                return _answer(_already_delivered(delivered_name, len(deck.slides)))

        if workspace is None:
            raise RuntimeError(
                "ppt_builder: RuntimeServices.workspace_fs is not available on this execution path."
            )
        started = time.monotonic()
        try:
            template_bytes = await template_bytes_loader()
        except Exception:  # noqa: BLE001 - surfaced to the agent
            logger.exception("[PPTBUILD][TOOL] template load FAILED")
            return _error(
                "No deck was built: the presentation template could not be loaded right now. "
                "Tell the user and suggest trying again in a moment."
            )

        try:
            result = await slot.run(
                _prepare_and_render,
                template_bytes,
                inventory,
                deck,
                patterns,
                prefetched,
                numbers,
                assignment.starts,
                ctx.author or identity.user_id,
            )
        except RenderError as exc:
            return _error(f"No deck was built: {exc}")
        except Exception:  # noqa: BLE001 - wrapped uniformly for the agent
            elapsed = time.monotonic() - started
            logger.exception("[PPTBUILD][TOOL] render FAILED after %.0fs", elapsed)
            return _error(_INTERNAL_ERROR)
        finally:
            slot.close()

        file_name = (
            _sanitize_output_file_name(plan.file_name)
            if plan.file_name
            else _DEFAULT_FILE_NAME
        )
        version_path = (
            f"office-versions/{hashlib.sha256(result.pptx).hexdigest()}/{file_name}"
        )
        output_path = (
            f"outputs/{session_id}/{version_path}"
            if session_id
            else f"outputs/{file_name}"
        )
        try:
            pptx_artifact = await workspace.write(
                output_path,
                result.pptx,
                content_type=_PPTX_CONTENT_TYPE,
                title=file_name,
            )
        except Exception:  # noqa: BLE001 - surfaced to the agent
            logger.exception("[PPTBUILD][TOOL] upload FAILED")
            return _error(
                "The deck was built but could not be saved to the conversation files, so the "
                "user cannot get it. Tell the user and suggest trying again in a moment."
            )
        deck = deck.model_copy(
            update={
                "office_version_path": version_path if session_id else None,
                "library_image_hashes": {
                    value: library_hashes[value]
                    for value in _image_ids(deck) & library_hashes.keys()
                },
            }
        )
        prints = result.fingerprints
        if len(prints) == len(deck.slides):
            deck = deck.model_copy(
                update={
                    "slides": [
                        s.model_copy(update={"rendered": f})
                        for s, f in zip(deck.slides, prints)
                    ]
                }
            )
        previous = await previous_deck(base)
        delta = (
            ""
            if previous is None
            else deck_delta(previous, deck, _kinds(inventory), base is None, numbers)
        )
        # Delivered, the deck is the base: the same changes sent again are a
        # new change to it, not a corrected resend of a refused one.
        turn_base[:] = [deck]
        turn_delivered[:] = [(deck, file_name)]
        refused_calls.clear()
        await plans.write(deck)

        notes = _build_notes(
            plan,
            result.report.issues(),
            result.report.notes
            + unloadable
            + assignment.notes
            + _cleared_lines(cleared, plan, numbers)
            + _after_cover_lines(after_cover, numbers)
            + left_out_series(capped, deck.slides)
            + ([_CLOSING_ADDED] if closing_added else []),
        )
        capped.clear()
        notes = delta + _designs_line(inventory, deck.slides, patterns) + notes

        try:
            pdf_bytes = await asyncio.wait_for(
                convert_office_bytes_to_pdf(
                    result.preview_pptx or result.pptx, suffix=".pptx"
                ),
                PREVIEW_WAIT_SECONDS,
            )
        except asyncio.TimeoutError:  # the conversions are all busy: deliver the file
            logger.warning(
                "[PPTBUILD][TOOL] preview skipped after %.0fs", PREVIEW_WAIT_SECONDS
            )
            pdf_bytes = None
        pdf_url: Optional[str] = None
        if pdf_bytes is not None:
            try:
                pdf_artifact = await workspace.write(
                    _pdf_key_for(output_path),
                    pdf_bytes,
                    content_type=_PDF_CONTENT_TYPE,
                    title=_pdf_key_for(file_name),
                )
                pdf_url = pdf_artifact.href
            except Exception as exc:  # noqa: BLE001 - preview is best effort
                logger.warning(
                    "[PPTBUILD][TOOL] preview upload failed (deck still returned): %s",
                    exc,
                )

        if pdf_url and pdf_bytes is not None:
            part = PptPreviewPart(
                preview_id=f"outputs/{session_id}/{file_name}"
                if session_id
                else output_path,
                title=file_name,
                pdf_download_url=pdf_url,
                version=_preview_version(pdf_bytes),
                pptx_download_url=pptx_artifact.href,
                # The stored key is unique per deck; the user downloads the name
                # the model chose.
                file_name=file_name,
                capability_id=PPT_BUILDER_CAPABILITY_ID,
                summary=_summary(
                    result.report.built, sent, bad, numbers, assignment.repeated
                ),
            )
            return (
                f"Delivered: '{file_name}', {result.slide_count} slides. A preview opens beside the chat and a download button is shown "
                "automatically; do not write a download link. To change it, send only `changes` numbered "
                f"on the file's slides (1 to {result.slide_count}, a list continued on two slides counts "
                "two); every call rebuilds the whole deck. Describe to the user only what the deck "
                "actually holds: never a change, layout or source it does not show."
                + notes,
                ToolInvocationResult(
                    tool_ref=_TOOL_REF, ui_parts=(cast_ui_part(part),)
                ),
            )
        link = LinkPart(
            href=pptx_artifact.href,
            title=f"Download {pptx_artifact.file_name}",
            kind=LinkKind.download,
            mime=_PPTX_CONTENT_TYPE,
            document_uid=pptx_artifact.document_uid,
            file_name=pptx_artifact.file_name,
        )
        return (
            f"The presentation '{file_name}' ({result.slide_count} slides) is ready (no preview could be "
            "generated, only the download). A download button is shown automatically; do not write a link. "
            f"To change it, send only `changes` numbered on the file's slides (1 to {result.slide_count})."
            + notes,
            ToolInvocationResult(tool_ref=_TOOL_REF, ui_parts=(cast_ui_part(link),)),
        )

    description = _description(inventory, variety, max_uses)
    build_tool = StructuredTool.from_function(
        coroutine=_build,
        name=BUILD_TOOL_NAME,
        description=description,
        args_schema=args_schema,
        response_format="content_and_artifact",
    )
    return [build_tool, *build_image_tools(ctx, library)]
