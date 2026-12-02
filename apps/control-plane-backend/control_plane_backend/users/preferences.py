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

from __future__ import annotations

import asyncio
import logging
import re
from datetime import timezone
from typing import Annotated, Literal
from uuid import UUID

from fred_core import BaseUserStore, KeycloackDisabled
from fred_core.sql import make_session_factory, use_session
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import delete, or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from control_plane_backend.models.base import utcnow
from control_plane_backend.models.platform_ui_settings_models import (
    PLATFORM_UI_SETTINGS_SINGLETON_ID,
    PlatformUiSettingsRow,
)
from control_plane_backend.models.users_preferences_models import UserPreferencesRow
from control_plane_backend.platform_ui_settings.schemas import UiThemeId
from control_plane_backend.users.dependencies import KeycloakAdminFactory

ThemeMode = Literal["light", "dark", "system"]
Language = Literal["en", "fr"]
TeamSortMode = Literal["recent", "alpha"]
AgentSort = Literal["name", "created_at:desc", "updated_at:desc"]
_TOUR_ID = re.compile(r"^[a-z][a-z0-9-]{0,39}$")
MAX_COMPLETED_TOURS = 50
logger = logging.getLogger(__name__)
OnboardingOffer = Literal["starter", "discover", "none"]


class OnboardingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    automatic: bool


class OnboardingResponse(BaseModel):
    offer: OnboardingOffer


def _check_tour_ids(value: dict[str, int]) -> dict[str, int]:
    # Tour ids are owned by the frontend; the backend only bounds their shape.
    # Checked here, not as a key pattern, so the OpenAPI client stays a typed map.
    bad = [key for key in value if not _TOUR_ID.match(key)]
    if bad:
        raise ValueError(f"invalid tour id: {bad[0]!r}")
    return value


CompletedTours = Annotated[
    dict[str, Annotated[int, Field(ge=1)]],
    Field(max_length=MAX_COMPLETED_TOURS),
    AfterValidator(_check_tour_ids),
]


class CompleteOnboardingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    skipped: bool
    completed_tours: CompletedTours | None = None


class UserPreferences(BaseModel):
    """Typed display choices returned by the self-service API."""

    model_config = ConfigDict(extra="forbid")

    initialized: bool = False
    ui_theme_id: str | None = None
    theme_mode: ThemeMode = "system"
    language: Language | None = None
    sidebar_collapsed: bool = False
    team_sort_mode: TeamSortMode = "recent"
    agent_sort: AgentSort = "name"
    resources_tree_open: bool = False
    completed_tours: CompletedTours = Field(default_factory=dict)


class PatchUserPreferences(BaseModel):
    """Omitted fields keep their saved value; null resets a field to its default."""

    model_config = ConfigDict(extra="forbid")

    ui_theme_id: UiThemeId | None = None
    theme_mode: ThemeMode | None = None
    language: Language | None = None
    sidebar_collapsed: bool | None = None
    team_sort_mode: TeamSortMode | None = None
    agent_sort: AgentSort | None = None
    resources_tree_open: bool | None = None
    # Replaces the whole map, like every other field; null clears it.
    completed_tours: CompletedTours | None = None

    @model_validator(mode="after")
    def _nonempty(self) -> PatchUserPreferences:
        if not self.model_fields_set:
            raise ValueError("at least one preference is required")
        return self


def _to_preferences(row: UserPreferencesRow | None) -> UserPreferences:
    if row is None:
        return UserPreferences()
    return UserPreferences.model_validate(
        {
            "initialized": True,
            "ui_theme_id": row.ui_theme_id,
            "theme_mode": row.theme_mode,
            "language": row.language,
            "sidebar_collapsed": row.sidebar_collapsed,
            "team_sort_mode": row.team_sort_mode,
            "agent_sort": row.agent_sort,
            "resources_tree_open": row.resources_tree_open,
            "completed_tours": row.completed_tours or {},
        }
    )


class UserPreferencesStore:
    """Read and patch only the authenticated subject's preference row."""

    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine
        self._sessions = make_session_factory(engine)

    def _insert_preferences(self, user_id: str):
        if self._engine.dialect.name == "postgresql":
            return pg_insert(UserPreferencesRow).values(user_id=user_id)
        if self._engine.dialect.name == "sqlite":
            return sqlite_insert(UserPreferencesRow).values(user_id=user_id)
        raise RuntimeError("Unsupported preferences database")

    async def _lock_or_create_preferences(
        self, session: AsyncSession, user_id: str
    ) -> UserPreferencesRow:
        await session.execute(
            self._insert_preferences(user_id).on_conflict_do_nothing(
                index_elements=["user_id"]
            )
        )
        row = await session.scalar(
            select(UserPreferencesRow)
            .where(UserPreferencesRow.user_id == user_id)
            .with_for_update()
        )
        assert row is not None
        return row

    async def get(self, user_id: str) -> UserPreferences:
        async with use_session(self._sessions) as session:
            row = await session.scalar(
                select(UserPreferencesRow).where(UserPreferencesRow.user_id == user_id)
            )
            return _to_preferences(row)

    async def patch(self, user_id: str, patch: PatchUserPreferences) -> UserPreferences:
        async with use_session(self._sessions) as session:
            row = await self._lock_or_create_preferences(session, user_id)
            fields = patch.model_fields_set
            if "ui_theme_id" in fields:
                row.ui_theme_id = patch.ui_theme_id
            if "theme_mode" in fields:
                row.theme_mode = patch.theme_mode or "system"
            if "language" in fields:
                row.language = patch.language
            if "sidebar_collapsed" in fields:
                row.sidebar_collapsed = patch.sidebar_collapsed or False
            if "team_sort_mode" in fields:
                row.team_sort_mode = patch.team_sort_mode or "recent"
            if "agent_sort" in fields:
                row.agent_sort = patch.agent_sort or "name"
            if "resources_tree_open" in fields:
                row.resources_tree_open = patch.resources_tree_open or False
            if "completed_tours" in fields:
                row.completed_tours = dict(patch.completed_tours or {})
            row.updated_at = utcnow()
            await session.flush()
            return _to_preferences(row)

    async def accept_new_account_gcu(
        self,
        user_id: str,
        user_uuid: UUID,
        version: str,
        user_store: BaseUserStore,
        session: AsyncSession | None = None,
    ) -> None:
        async with use_session(self._sessions, session) as active:
            if not await user_store.update_gcu_version(user_uuid, version, active):
                return
            await active.execute(
                self._insert_preferences(user_id)
                .values(onboarding_state="starter")
                .on_conflict_do_update(
                    index_elements=["user_id"],
                    set_={"onboarding_state": "starter"},
                    where=UserPreferencesRow.onboarding_state.is_(None),
                )
            )

    async def account_created_after_cutover(
        self, user_id: str, admin_factory: KeycloakAdminFactory
    ) -> bool:
        async with use_session(self._sessions) as session:
            cutover = await session.scalar(
                select(PlatformUiSettingsRow.onboarding_cutover_at).where(
                    PlatformUiSettingsRow.id == PLATFORM_UI_SETTINGS_SINGLETON_ID
                )
            )
        if cutover is None:
            return False
        try:
            admin = admin_factory()
            if isinstance(admin, KeycloackDisabled):
                return False
            async with asyncio.timeout(2):
                profile = await admin.a_get_user(user_id)
            timestamp = profile.get("createdTimestamp")
        except Exception as error:
            logger.warning(
                "Onboarding account age unavailable: %s", type(error).__name__
            )
            return False
        if type(timestamp) is not int:
            return False
        if cutover.tzinfo is None:
            cutover = cutover.replace(tzinfo=timezone.utc)
        return timestamp >= cutover.timestamp() * 1_000

    async def begin_onboarding(
        self, user_id: str, *, automatic: bool
    ) -> OnboardingOffer:
        state_column = UserPreferencesRow.onboarding_state
        current_state = select(state_column).where(
            UserPreferencesRow.user_id == user_id
        )
        async with use_session(self._sessions) as session:
            state = await session.scalar(current_state)
            if state == "done" or (state is not None and not automatic):
                return "none"
            if state == "starter":
                return "starter"

            next_state = "done" if automatic else "seen"
            eligible = state_column.is_(None)
            changed = await session.scalar(
                self._insert_preferences(user_id)
                .values(onboarding_state=next_state)
                .on_conflict_do_update(
                    index_elements=["user_id"],
                    set_={"onboarding_state": next_state},
                    where=or_(eligible, state_column == "seen")
                    if automatic
                    else eligible,
                )
                .returning(state_column)
            )
            if not automatic:
                return "none"
            if changed is not None:
                return "discover"
            return (
                "starter"
                if await session.scalar(current_state) == "starter"
                else "none"
            )

    async def complete_onboarding(
        self,
        user_id: str,
        *,
        skipped: bool,
        completed_tours: CompletedTours | None = None,
    ) -> OnboardingOffer:
        async with use_session(self._sessions) as session:
            if skipped and completed_tours:
                row = await self._lock_or_create_preferences(session, user_id)
                if row.onboarding_state == "starter":
                    row.onboarding_state = "done"
            else:
                row = await session.scalar(
                    update(UserPreferencesRow)
                    .where(
                        UserPreferencesRow.user_id == user_id,
                        UserPreferencesRow.onboarding_state == "starter",
                    )
                    .values(onboarding_state="done")
                    .returning(UserPreferencesRow)
                )
            if row is None:
                return "none"
            if completed_tours:
                progress = dict(row.completed_tours)
                for tour_id, version in completed_tours.items():
                    if tour_id in progress or len(progress) < MAX_COMPLETED_TOURS:
                        progress[tour_id] = max(version, progress.get(tour_id, 0))
                row.completed_tours = progress
            return "none" if skipped else "discover"

    async def delete(self, user_id: str) -> None:
        async with use_session(self._sessions) as session:
            await session.execute(
                delete(UserPreferencesRow).where(UserPreferencesRow.user_id == user_id)
            )
