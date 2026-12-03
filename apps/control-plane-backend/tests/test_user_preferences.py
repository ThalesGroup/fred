"""Display preferences stay typed, account-scoped and merge partial updates."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from control_plane_backend.models.announcement_models import AnnouncementSeenRow
from control_plane_backend.models.session_metadata_models import SessionMetadataRow
from control_plane_backend.users import api as users_api
from control_plane_backend.users.preferences import (
    PatchUserPreferences,
    UserPreferencesStore,
)
from fastapi import FastAPI
from fred_core import KeycloakUser, get_current_user
from fred_core.common import get_config
from fred_core.security import oidc
from fred_core.security.delegation import AssertedUser
from fred_core.security.oidc import get_current_user_before_gcu
from fred_core.sql import make_session_factory, use_session
from fred_core.users.store.postgres_user_store import PostgresUserStore, get_user_store
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncEngine


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("switch_at_acceptance", "prior_use", "offer"),
    [
        (True, None, "starter"),
        (True, "visit", "none"),
        (True, "conversation", "none"),
        (True, "announcement", "none"),
        (False, None, "none"),
    ],
)
async def test_standard_terms_onboarding(
    control_plane_sql_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    switch_at_acceptance: bool,
    prior_use: str | None,
    offer: str,
) -> None:
    preferences = UserPreferencesStore(control_plane_sql_engine)
    users = PostgresUserStore(control_plane_sql_engine)
    user_id = uuid4()
    user = KeycloakUser(uid=str(user_id), username="alice", roles=[])
    await users.upsert_identity(user_id, user.username, None, None, None)
    if prior_use == "visit":
        assert await preferences.begin_onboarding(user.uid, automatic=False) == "none"
    elif prior_use == "conversation":
        async with use_session(
            make_session_factory(control_plane_sql_engine)
        ) as session:
            session.add(
                SessionMetadataRow(
                    session_id="previous", team_id="demo", user_id=user.uid
                )
            )
    elif prior_use == "announcement":
        async with use_session(
            make_session_factory(control_plane_sql_engine)
        ) as session:
            session.add(
                AnnouncementSeenRow(user_id=user.uid, announcement_id="previous")
            )
    config = SimpleNamespace(
        app=SimpleNamespace(gcu_version="v1"),
        security=SimpleNamespace(user=SimpleNamespace(enabled=True)),
    )
    user_deps = SimpleNamespace(configuration=config)
    monkeypatch.setattr(users_api, "join_default_teams_for_new_user", AsyncMock())
    app = FastAPI()
    app.include_router(users_api.router)
    app.dependency_overrides.update(
        {
            get_current_user_before_gcu: lambda: user,
            get_current_user: lambda: user,
            get_user_store: lambda: users,
            users_api._get_user_preferences_store: lambda: preferences,
            users_api.get_user_service_dependencies: lambda: user_deps,
            users_api.get_team_service_dependencies: lambda: None,
        }
    )

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        body = {"onboarding_enabled": True} if switch_at_acceptance else None
        assert (await client.post("/gcu", json=body)).status_code == 200
        assert (
            await client.post("/users/me/onboarding", json={"automatic": False})
        ).json() == {"offer": "none"}
        assert (
            await client.post("/users/me/onboarding", json={"automatic": True})
        ).json() == {"offer": offer}
        if offer == "starter":
            assert (
                await client.post("/users/me/onboarding", json={"automatic": True})
            ).json() == {"offer": "starter"}
            assert (
                await client.post(
                    "/users/me/onboarding/complete", json={"skipped": False}
                )
            ).json() == {"offer": "discover"}
        config.app.gcu_version = "v2"
        assert (
            await client.post("/gcu", json={"onboarding_enabled": True})
        ).status_code == 200
        assert (
            await client.post("/users/me/onboarding", json={"automatic": True})
        ).json() == {"offer": "none"}
        request = {"automatic": True, "tutorial_menu_hint": True}
        assert (await client.post("/users/me/onboarding", json=request)).json() == {
            "offer": "none" if offer == "starter" else "tutorial-menu"
        }
        assert (await client.post("/users/me/onboarding", json=request)).json() == {
            "offer": "none"
        }


@pytest.mark.asyncio
async def test_existing_account_claims_tutorial_menu_hint_once(
    control_plane_sql_engine: AsyncEngine,
) -> None:
    first = UserPreferencesStore(control_plane_sql_engine)
    second = UserPreferencesStore(control_plane_sql_engine)
    assert (
        await first.begin_onboarding(
            "existing", automatic=False, tutorial_menu_hint=True
        )
        == "none"
    )
    assert await first.begin_onboarding("existing", automatic=True) == "none"
    await first.patch("existing", PatchUserPreferences(completed_tours={"chat": 1}))
    claims = await asyncio.gather(
        first.begin_onboarding("existing", automatic=True, tutorial_menu_hint=True),
        second.begin_onboarding("existing", automatic=True, tutorial_menu_hint=True),
    )
    assert sorted(claims) == ["none", "tutorial-menu"]
    assert (await first.get("existing")).completed_tours == {"chat": 1}
    await first.patch("existing", PatchUserPreferences(completed_tours={}))
    assert (
        await first.begin_onboarding(
            "existing", automatic=True, tutorial_menu_hint=True
        )
        == "none"
    )
    assert (
        await first.begin_onboarding(
            "existing",
            automatic=True,
            tutorial_menu_hint=True,
            discover_tour_ids=["new-tour"],
        )
        == "discover"
    )


@pytest.mark.asyncio
async def test_starter_and_new_discover_tour_take_priority_over_menu_hint(
    control_plane_sql_engine: AsyncEngine,
) -> None:
    store = UserPreferencesStore(control_plane_sql_engine)
    users = PostgresUserStore(control_plane_sql_engine)
    newcomer = uuid4()
    await store.accept_new_account_gcu(str(newcomer), newcomer, "v1", users)
    assert (
        await store.begin_onboarding(
            str(newcomer), automatic=True, tutorial_menu_hint=True
        )
        == "starter"
    )
    assert await store.complete_onboarding(str(newcomer), skipped=False) == "discover"
    assert (
        await store.begin_onboarding(
            str(newcomer), automatic=True, tutorial_menu_hint=True
        )
        == "none"
    )

    assert (
        await store.begin_onboarding(
            "existing",
            automatic=True,
            tutorial_menu_hint=True,
            discover_tour_ids=["new-tour"],
        )
        == "discover"
    )
    assert (
        await store.begin_onboarding(
            "existing", automatic=True, tutorial_menu_hint=True
        )
        == "none"
    )


@pytest.mark.asyncio
async def test_onboarding_discover_and_skip_are_terminal_across_writers(
    control_plane_sql_engine: AsyncEngine,
) -> None:
    first = UserPreferencesStore(control_plane_sql_engine)
    second = UserPreferencesStore(control_plane_sql_engine)
    assert await first.begin_onboarding("existing", automatic=True) == "none"
    await first.patch("existing", PatchUserPreferences(completed_tours={"wiki": 1}))
    release = {"automatic": True, "discover_tour_ids": ["new-tour", "wiki"]}
    claims = await asyncio.gather(
        first.begin_onboarding("existing", **release),
        second.begin_onboarding("existing", **release),
    )
    assert sorted(claims) == ["discover", "none"]
    assert (await first.get("existing")).completed_tours == {"wiki": 1}
    await second.patch("existing", PatchUserPreferences(completed_tours={}))
    assert await first.begin_onboarding("existing", **release) == "none"
    assert (
        await second.begin_onboarding(
            "existing", automatic=True, discover_tour_ids=["new-tour", "another-tour"]
        )
        == "discover"
    )

    users = PostgresUserStore(control_plane_sql_engine)
    newcomer = uuid4()
    await first.accept_new_account_gcu(str(newcomer), newcomer, "v1", users)
    assert await first.begin_onboarding(str(newcomer), **release) == "starter"
    race = await asyncio.gather(
        first.complete_onboarding(
            str(newcomer), skipped=True, completed_tours={"welcome": 1}
        ),
        second.complete_onboarding(str(newcomer), skipped=False),
    )
    assert race in (["none", "none"], ["none", "discover"])
    assert (await first.get(str(newcomer))).completed_tours == {"welcome": 1}
    assert await second.complete_onboarding(str(newcomer), skipped=False) == "none"
    assert await first.begin_onboarding(str(newcomer), **release) == "none"


@pytest.mark.asyncio
async def test_manual_skip_preserves_discover_and_bounds_progress(
    control_plane_sql_engine: AsyncEngine,
) -> None:
    store = UserPreferencesStore(control_plane_sql_engine)
    assert (
        await store.complete_onboarding(
            "alice",
            skipped=True,
            completed_tours={"welcome": 2},
        )
        == "none"
    )
    assert (await store.get("alice")).completed_tours == {"welcome": 2}
    progress = {"welcome": 2, **{f"tour-{i}": 1 for i in range(49)}}
    await store.patch("alice", PatchUserPreferences(completed_tours=progress))
    assert (
        await store.complete_onboarding(
            "alice",
            skipped=True,
            completed_tours={"welcome": 3, "chat": 1},
        )
        == "none"
    )
    assert (await store.get("alice")).completed_tours == {**progress, "welcome": 3}
    assert await store.begin_onboarding("alice", automatic=True) == "none"


@pytest.mark.asyncio
async def test_completed_tour_and_disabled_offer_do_not_open_discover(
    control_plane_sql_engine: AsyncEngine,
) -> None:
    store = UserPreferencesStore(control_plane_sql_engine)
    await store.patch("alice", PatchUserPreferences(completed_tours={"wiki": 1}))
    ids = ["wiki", "new-tour"]
    assert (
        await store.begin_onboarding("alice", automatic=False, discover_tour_ids=ids)
        == "none"
    )
    assert (
        await store.begin_onboarding(
            "alice", automatic=True, discover_tour_ids=["wiki"]
        )
        == "none"
    )
    assert (
        await store.begin_onboarding("alice", automatic=True, discover_tour_ids=ids)
        == "discover"
    )


@pytest.mark.asyncio
async def test_onboarding_requires_an_own_user_credential(
    control_plane_sql_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = UserPreferencesStore(control_plane_sql_engine)
    app = FastAPI()
    app.include_router(users_api.router)
    app.dependency_overrides[users_api._get_user_preferences_store] = lambda: store
    app.dependency_overrides[get_user_store] = lambda: PostgresUserStore(
        control_plane_sql_engine
    )

    def mock_config() -> SimpleNamespace:
        return SimpleNamespace()

    app.dependency_overrides[get_config] = mock_config
    monkeypatch.setattr(oidc, "KEYCLOAK_ENABLED", True)
    cases = (
        ("/users/me/onboarding", {"automatic": True}),
        ("/users/me/onboarding/complete", {"skipped": False}),
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        for path, body in cases:
            assert (await client.post(path, json=body)).status_code == 401
        app.dependency_overrides[get_current_user] = lambda: AssertedUser(
            uid="alice",
            client_id="runtime",
            run_id="run",
            agent_id="agent",
        )
        for path, body in cases:
            assert (await client.post(path, json=body)).status_code == 403
    assert (await store.get("alice")).initialized is False


@pytest.mark.asyncio
async def test_preferences_round_trip_and_account_isolation(
    control_plane_sql_engine: AsyncEngine,
) -> None:
    store = UserPreferencesStore(control_plane_sql_engine)
    assert (await store.get("alice")).initialized is False
    assert (await store.get("alice")).resources_tree_open is False

    saved = await store.patch(
        "alice",
        PatchUserPreferences(
            ui_theme_id="acme",
            theme_mode="dark",
            language="fr",
            sidebar_collapsed=True,
            team_sort_mode="alpha",
            agent_sort="updated_at:desc",
            resources_tree_open=True,
        ),
    )
    assert saved.initialized is True
    assert saved.ui_theme_id == "acme"
    assert saved.resources_tree_open is True
    assert (await store.get("bob")).initialized is False
    assert (await store.get("bob")).resources_tree_open is False

    await store.patch(
        "alice",
        PatchUserPreferences(agent_sort="created_at:desc"),
    )
    reloaded = await store.get("alice")
    assert reloaded.theme_mode == "dark"
    assert reloaded.language == "fr"
    assert reloaded.team_sort_mode == "alpha"
    assert reloaded.agent_sort == "created_at:desc"
    assert reloaded.resources_tree_open is True

    await store.patch("alice", PatchUserPreferences(resources_tree_open=None))
    assert (await store.get("alice")).resources_tree_open is False

    await store.delete("alice")
    assert (await store.get("alice")).initialized is False
    assert (await store.get("alice")).resources_tree_open is False


@pytest.mark.asyncio
async def test_completed_tours_merge_and_reset(
    control_plane_sql_engine: AsyncEngine,
) -> None:
    store = UserPreferencesStore(control_plane_sql_engine)
    assert (await store.get("alice")).completed_tours == {}

    await store.patch(
        "alice", PatchUserPreferences(completed_tours={"welcome": 1, "chat": 2})
    )
    await store.patch("alice", PatchUserPreferences(language="fr"))
    assert (await store.get("alice")).completed_tours == {"welcome": 1, "chat": 2}

    other_tab = UserPreferencesStore(control_plane_sql_engine)
    await asyncio.gather(
        store.patch("alice", PatchUserPreferences(completed_tours={"welcome": 2})),
        other_tab.patch(
            "alice", PatchUserPreferences(completed_tours={"chat": 1, "wiki": 1})
        ),
    )
    assert (await store.get("alice")).completed_tours == {
        "welcome": 2,
        "chat": 2,
        "wiki": 1,
    }

    await store.patch("alice", PatchUserPreferences(completed_tours={}))
    assert (await store.get("alice")).completed_tours == {}


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"ui_theme_id": "Cloud"},
        {"theme_mode": "midnight"},
        {"language": "de"},
        {"team_sort_mode": "random"},
        {"agent_sort": "rating"},
        {"pane_widths": {"import-panel:width": 400}},
        {"trace_expanded": True},
        {"unrecognized": True},
        {"completed_tours": {"Welcome": 1}},
        {"completed_tours": {"welcome": 0}},
        {"completed_tours": {f"tour-{i}": 1 for i in range(51)}},
    ],
)
def test_preference_patch_rejects_invalid_fields(payload: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        PatchUserPreferences.model_validate(payload)


@pytest.mark.asyncio
async def test_self_service_api_uses_authenticated_subject(
    control_plane_sql_engine: AsyncEngine,
) -> None:
    store = UserPreferencesStore(control_plane_sql_engine)
    app = FastAPI()
    app.include_router(users_api.router)
    caller = "alice"
    app.dependency_overrides[get_current_user_before_gcu] = lambda: KeycloakUser(
        uid=caller, username=caller, roles=[]
    )
    app.dependency_overrides[users_api._get_user_preferences_store] = lambda: store

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        empty = await client.get("/users/me/preferences")
        assert empty.json()["initialized"] is False

        saved = await client.patch(
            "/users/me/preferences", json={"ui_theme_id": "acme", "language": "fr"}
        )
        assert saved.status_code == 200
        assert saved.json()["ui_theme_id"] == "acme"

        caller = "bob"
        other = await client.get("/users/me/preferences")
        assert other.json()["initialized"] is False
        invalid = await client.patch(
            "/users/me/preferences", json={"ui_theme_id": "Not Valid"}
        )
        assert invalid.status_code == 422
        assert (await store.get("alice")).ui_theme_id == "acme"
