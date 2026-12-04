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

import re
from typing import Annotated, Literal
from uuid import UUID

from fred_core import BaseUserStore
from fred_core.sql import make_session_factory, use_session
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import delete, exists, or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from control_plane_backend.models.announcement_models import AnnouncementSeenRow
from control_plane_backend.models.base import utcnow
from control_plane_backend.models.session_metadata_models import SessionMetadataRow
from control_plane_backend.models.users_preferences_models import UserPreferencesRow
from control_plane_backend.platform_ui_settings.schemas import UiThemeId

ThemeMode = Literal["light", "dark", "system"]
Language = Literal["en", "fr"]
TeamSortMode = Literal["recent", "alpha"]
AgentSort = Literal["name", "created_at:desc", "updated_at:desc"]
_TOUR_ID = re.compile(r"^[a-z][a-z0-9-]{0,39}$")
MAX_COMPLETED_TOURS = 50
MAX_DISCOVER_ANNOUNCEMENTS = 50
# Internal announcement key outside the public tour id namespace.
_TUTORIAL_MENU_ANNOUNCEMENT = "@tutorial-menu"
OnboardingOffer = Literal["starter", "discover", "tutorial-menu", "none"]


class OnboardingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    automatic: bool
    tutorial_menu_hint: bool = False
    discover_tour_ids: list[Annotated[str, Field(pattern=_TOUR_ID.pattern)]] = Field(
        default_factory=list, max_length=MAX_DISCOVER_ANNOUNCEMENTS
    )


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


def _merge_tour_progress(
    progress: CompletedTours, updates: CompletedTours
) -> CompletedTours:
    merged = dict(progress)
    for tour_id, version in updates.items():
        if tour_id in merged or len(merged) < MAX_COMPLETED_TOURS:
            merged[tour_id] = max(version, merged.get(tour_id, 0))
    return merged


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
    # Merge completions from other tabs. An empty map or null resets progress.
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
                row.completed_tours = (
                    _merge_tour_progress(row.completed_tours, patch.completed_tours)
                    if patch.completed_tours
                    else {}
                )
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
            # A sign-in before accepting terms also updates the identity's last-seen timestamp.
            if await active.scalar(
                select(
                    or_(
                        exists().where(SessionMetadataRow.user_id == user_id),
                        exists().where(AnnouncementSeenRow.user_id == user_id),
                    )
                )
            ):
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

    async def begin_onboarding(
        self,
        user_id: str,
        *,
        automatic: bool,
        tutorial_menu_hint: bool = False,
        discover_tour_ids: list[str] | None = None,
    ) -> OnboardingOffer:
        offered_ids = dict.fromkeys(discover_tour_ids or ()) if automatic else {}
        async with use_session(self._sessions) as session:
            current = (
                await session.execute(
                    select(
                        UserPreferencesRow.onboarding_state,
                        UserPreferencesRow.announced_discover_tours,
                    ).where(UserPreferencesRow.user_id == user_id)
                )
            ).one_or_none()
            if current is not None and current.onboarding_state is not None:
                if not automatic:
                    return "none"
                announced = set(current.announced_discover_tours)
                hint_due = (
                    tutorial_menu_hint
                    and current.onboarding_state == "seen"
                    and _TUTORIAL_MENU_ANNOUNCEMENT not in announced
                )
                discover_due = len(
                    announced - {_TUTORIAL_MENU_ANNOUNCEMENT}
                ) < MAX_DISCOVER_ANNOUNCEMENTS and not announced.issuperset(offered_ids)
                if not hint_due and not discover_due:
                    return (
                        "starter" if current.onboarding_state == "starter" else "none"
                    )

            row = await self._lock_or_create_preferences(session, user_id)
            if row.onboarding_state is None:
                row.onboarding_state = "seen"
            if not automatic:
                return "none"
            announced = set(row.announced_discover_tours)
            remaining = MAX_DISCOVER_ANNOUNCEMENTS - len(
                announced - {_TUTORIAL_MENU_ANNOUNCEMENT}
            )
            additions = [
                tour_id for tour_id in offered_ids if tour_id not in announced
            ][:remaining]
            hint_due = (
                tutorial_menu_hint
                and row.onboarding_state == "seen"
                and _TUTORIAL_MENU_ANNOUNCEMENT not in announced
            )
            if additions or hint_due:
                row.announced_discover_tours = [
                    *row.announced_discover_tours,
                    *additions,
                    *([_TUTORIAL_MENU_ANNOUNCEMENT] if hint_due else []),
                ]
            if row.onboarding_state == "starter":
                return "starter"
            if hint_due:
                return "tutorial-menu"
            if any(tour_id not in row.completed_tours for tour_id in additions):
                return "discover"
            return "none"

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
                row.completed_tours = _merge_tour_progress(
                    row.completed_tours, completed_tours
                )
            return "none" if skipped else "discover"

    async def delete(self, user_id: str) -> None:
        async with use_session(self._sessions) as session:
            await session.execute(
                delete(UserPreferencesRow).where(UserPreferencesRow.user_id == user_id)
            )
