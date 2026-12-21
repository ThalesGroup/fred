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

"""Search the user-visible text in a bounded batch of owned conversations."""

import re
from datetime import datetime, timezone
from typing import Annotated, Literal, cast

import aiosqlite
from pydantic import AwareDatetime, BaseModel, Field, StringConstraints, field_validator
from sqlalchemy import case, column, func, literal, or_, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from fred_core.history.history_models import SessionHistoryRow
from fred_core.history.history_schema import Channel, Role

# Reserved model-native planning title from the runtime wire contract.
ASSISTANT_PROGRESS_THOUGHT_TITLE = "Assistant progress"

CONVERSATION_SEARCH_BATCH = 50
CONVERSATION_SEARCH_GROUP_SIZE = 5
SearchText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=2, max_length=200)
]
SearchSessionIds = Annotated[
    list[str], Field(min_length=1, max_length=CONVERSATION_SEARCH_BATCH)
]
SearchResultLimit = Annotated[int, Field(ge=1, le=CONVERSATION_SEARCH_GROUP_SIZE)]


class RuntimeConversationSearch(BaseModel):
    query: SearchText
    session_ids: SearchSessionIds


class AuthorizedConversationSearch(RuntimeConversationSearch):
    owner_user_id: str = Field(min_length=1)
    limit: SearchResultLimit


class ConversationSearchMatch(BaseModel):
    session_id: str
    role: Literal[Role.user, Role.assistant]
    excerpt: str = Field(max_length=286)
    message_rank: int | None = None
    message_timestamp: AwareDatetime | None = None
    matching_messages: int | None = Field(default=None, ge=1)

    @field_validator("message_timestamp", mode="before")
    @classmethod
    def restore_sqlite_timezone(cls, value: object) -> object:
        if isinstance(value, datetime) and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value


def _sqlite_text_position(content: str | None, query: str) -> int:
    # SQLite's lower() only handles ASCII. Match on the original text to keep
    # snippet offsets correct even when a Unicode case mapping changes length.
    match = (
        re.search(re.escape(query), content, flags=re.IGNORECASE) if content else None
    )
    return match.start() + 1 if match else 0


async def select_message_matches(
    session: AsyncSession,
    *,
    session_ids: list[str],
    user_id: str,
    team_id: str,
    query: str,
    limit: int | None = None,
) -> list[ConversationSearchMatch]:
    row = SessionHistoryRow
    postgres = session.get_bind().dialect.name == "postgresql"
    if postgres:
        await session.execute(
            text(
                "SELECT set_config('statement_timeout', '1500ms', true), "
                "set_config('jit', 'off', true)"
            )
        )
        parts = func.jsonb_array_elements(
            case(
                (func.jsonb_typeof(row.parts_json) == "array", row.parts_json),
                else_=func.jsonb_build_array(),
            )
        ).table_valued(
            column("value", JSONB), with_ordinality="ordinality", joins_implicitly=True
        )
        kind = parts.c.value["type"].astext
        skipped = parts.c.value["skipped"].astext == "true"
        message_text = case(
            (
                func.jsonb_typeof(parts.c.value["text"]) == "string",
                parts.c.value["text"].astext,
            )
        )
        code = case(
            (
                func.jsonb_typeof(parts.c.value["code"]) == "string",
                parts.c.value["code"].astext,
            )
        )
        command = row.metadata_json["command"]
        has_command = func.jsonb_typeof(command) == "object"
        command_name, command_draft, command_suffix = (
            case(
                (
                    func.jsonb_typeof(command[field]) == "string",
                    command[field].as_string(),
                )
            )
            for field in ("command", "draft_text", "appended_text")
        )
        progress_metadata = row.metadata_json["extras"]
        progress_title, progress_source, progress_phase = (
            progress_metadata[field].as_string()
            for field in ("title", "source", "phase")
        )
        part_order = parts.c.ordinality
    else:
        connection = await session.connection()
        raw_connection = await connection.get_raw_connection()
        driver = cast(aiosqlite.Connection, raw_connection.driver_connection)
        await driver.create_function(
            "fred_search_position", 2, _sqlite_text_position, deterministic=True
        )
        parts = func.json_each(
            case((func.json_type(row.parts_json) == "array", row.parts_json))
        ).table_valued("key", "value", "type", joins_implicitly=True)
        obj = case((parts.c.type == "object", parts.c.value))
        kind = func.json_extract(obj, "$.type")
        skipped = func.json_extract(obj, "$.skipped") == 1
        message_text = case(
            (func.json_type(obj, "$.text") == "text", func.json_extract(obj, "$.text"))
        )
        code = case(
            (func.json_type(obj, "$.code") == "text", func.json_extract(obj, "$.code"))
        )
        has_command = func.json_type(row.metadata_json, "$.command") == "object"
        command_name, command_draft, command_suffix = (
            case(
                (
                    func.json_type(row.metadata_json, path) == "text",
                    func.json_extract(row.metadata_json, path),
                )
            )
            for path in (
                "$.command.command",
                "$.command.draft_text",
                "$.command.appended_text",
            )
        )
        progress_title, progress_source, progress_phase = (
            func.json_extract(row.metadata_json, f"$.extras.{field}")
            for field in ("title", "source", "phase")
        )
        part_order = parts.c.key

    final = row.channel == Channel.final.value
    progress = (
        (row.channel == Channel.thought.value)
        & (row.role == Role.assistant.value)
        & (progress_title == ASSISTANT_PROGRESS_THOUGHT_TITLE)
        & (progress_source == "model_native")
        & (progress_phase == "planning")
    )
    user_reply = (row.channel == Channel.hitl_response.value) & (
        row.role == Role.user.value
    )
    # Prompt-command history stores the expanded prompt for replay. Search the
    # saved draft seen in the chat or reconstruct the label of a legacy turn.
    suffix = func.nullif(func.trim(command_suffix, " \t\r\n\f\v"), "")
    command_text = func.coalesce(
        func.nullif(command_draft, ""),
        literal("/") + command_name + func.coalesce(literal(" ") + suffix, ""),
    )
    content = case(
        (
            final & (row.role == Role.user.value) & has_command,
            case((kind == "text", command_text)),
        ),
        ((final | progress) & (kind == "text"), message_text),
        (final & (kind == "code"), code),
        (user_reply & (kind == "hitl_response") & skipped.is_not(True), message_text),
    )
    position = (
        func.strpos(func.lower(content), func.lower(query))
        if postgres
        else func.fred_search_position(content, query)
    )
    start = case((position > 41, position - 40), else_=1)
    excerpt_size = 280
    excerpt = (
        case((start > 1, "..."), else_="")
        + func.substr(content, start, excerpt_size)
        + case((func.length(content) >= start + excerpt_size, "..."), else_="")
    )
    matches = (
        select(
            row.session_id,
            row.role,
            row.rank.label("message_rank"),
            row.timestamp.label("message_timestamp"),
            excerpt.label("excerpt"),
            # The newest matching rank has the highest ascending dense rank.
            func.dense_rank()
            .over(partition_by=row.session_id, order_by=row.rank)
            .label("matching_messages"),
            func.row_number()
            .over(partition_by=row.session_id, order_by=(row.rank.desc(), part_order))
            .label("choice"),
        )
        .where(
            row.session_id.in_(session_ids),
            row.user_id == user_id,
            # The control plane authorizes these IDs, including legacy rows without a team.
            or_(row.team_id == team_id, row.team_id.is_(None)),
            or_(final, user_reply, progress),
            row.role.in_((Role.user.value, Role.assistant.value)),
            row.delivery_state.is_distinct_from("pending"),
            position > 0,
        )
        .subquery()
    )
    statement = select(
        matches.c.session_id,
        matches.c.role,
        matches.c.message_rank,
        matches.c.message_timestamp,
        matches.c.excerpt,
        matches.c.matching_messages,
    ).where(matches.c.choice == 1)
    if limit is not None:
        # The control plane sends IDs in conversation order. Apply the limit
        # after selecting one message and counting matches per conversation.
        order = {session_id: index for index, session_id in enumerate(session_ids)}
        statement = statement.order_by(case(order, value=matches.c.session_id)).limit(
            limit
        )
    result = await session.execute(statement)
    return [ConversationSearchMatch.model_validate(row._mapping) for row in result]
