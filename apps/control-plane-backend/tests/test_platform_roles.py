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

"""PLATFORM-ADMIN-DELEGATION-RFC.md: root-managed admins, every other role
delegated to any admin.

The load-bearing guarantees these tests lock in:
- `platform_admin` is granted and revoked by the bootstrap root only — the
  uid in `platformbootstrap.completed_by`, never a live tuple count;
- the root itself is unrevocable, for every caller including itself;
- every other role (`platform_observer` and the four delegated ones)
  carries none of those restrictions — any admin grants and revokes them;
- with no bootstrap marker there is no root, so `platform_admin` management
  refuses (409-mapped) instead of falling open;
- every read is a *direct-tuple* read: schema.fga defines every non-admin
  role as `[user] or platform_admin`, so an expanded read (`lookup_subjects`,
  OpenFGA ListUsers) would report every admin as a phantom holder of all of
  them, with revocations that silently no-op — the fake's `lookup_subjects`
  raises to make any regression to expanded reads fail loudly.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from control_plane_backend.config.models import Configuration
from control_plane_backend.users import service as users_service
from control_plane_backend.users.dependencies import UserServiceDependencies
from control_plane_backend.users.platform_roles import (
    grant_platform_role,
    list_platform_roles,
    revoke_platform_role,
)
from control_plane_backend.users.schemas import (
    PlatformAdminRootOnlyError,
    PlatformBootstrapNotCompletedError,
    PlatformRoleNotHeldError,
    PlatformRoleRelation,
    PlatformRoleRootProtectedError,
    PlatformRolesRebacDisabledError,
    UserNotFoundError,
)
from fred_core import (
    ORGANIZATION_ID,
    KeycloackDisabled,
    KeycloakUser,
    RebacDisabledResult,
    RebacReference,
    Relation,
    RelationType,
    Resource,
)

ROOT_UID = "root-sub"
ADMIN_UID = "admin-sub"
OTHER_UID = "other-sub"

_ORG_REF = RebacReference(Resource.ORGANIZATION, ORGANIZATION_ID)


def _org_tuple(uid: str, relation: RelationType) -> Relation:
    return Relation(
        subject=RebacReference(Resource.USER, uid),
        relation=relation,
        resource=_ORG_REF,
    )


class _FakeRebac:
    """Direct-tuple semantics only: `holders` are the literally persisted
    tuples per role, never the computed union the real schema adds on top."""

    def __init__(
        self,
        *,
        enabled: bool = True,
        admins: set[str] | None = None,
        observers: set[str] | None = None,
        holders: dict[PlatformRoleRelation, set[str]] | None = None,
        disabled_reads: bool = False,
    ) -> None:
        self.enabled = enabled
        self._holders: dict[PlatformRoleRelation, set[str]] = {
            role: set() for role in list(PlatformRoleRelation)
        }
        self._holders[PlatformRoleRelation.PLATFORM_ADMIN] = set(admins or ())
        self._holders[PlatformRoleRelation.PLATFORM_OBSERVER] = set(observers or ())
        for role, uids in (holders or {}).items():
            self._holders[role] = set(uids)
        self._disabled_reads = disabled_reads
        self.added: list[tuple[Relation, str | None]] = []
        self.deleted: list[Relation] = []
        self.permission_checks: list[tuple[str, object]] = []

    async def check_user_permission_or_raise(self, user, permission, resource_id):
        self.permission_checks.append((user.uid, permission))

    async def lookup_subjects(self, *args, **kwargs):
        raise AssertionError(
            "platform-role code must never use expanded reads (ListUsers): "
            "every non-admin role is `[user] or platform_admin` in schema.fga, "
            "so an expanded read would report every admin as a phantom holder"
        )

    async def list_direct_relations(self, resource, **kwargs):
        if self._disabled_reads:
            return RebacDisabledResult()
        assert resource == _ORG_REF
        return [
            _org_tuple(uid, role.to_relation())
            for role, uids in self._holders.items()
            for uid in sorted(uids)
        ]

    async def has_direct_relation(self, subject, relation, resource, **kwargs):
        assert resource == _ORG_REF
        return subject.id in self._holders[PlatformRoleRelation(relation.value)]

    async def add_relation(self, relation: Relation, *, actor_uid=None):
        self.added.append((relation, actor_uid))
        return None

    async def delete_relation(self, relation: Relation):
        self.deleted.append(relation)
        return None


class _FakeBootstrapStore:
    def __init__(self, completed_by: str | None = ROOT_UID) -> None:
        self._completed_by = completed_by

    async def get_completed_by(self) -> str | None:
        return self._completed_by


class _FakeUserDeps:
    """Keycloak M2M disabled: `get_users_by_ids` degrades to `{}` (id-only
    holder summaries) and `user_exists_in_keycloak` returns None (existence
    unverifiable, check skipped) — the dev-mode behaviour both helpers
    document."""

    def create_keycloak_admin_client(self):
        return KeycloackDisabled()


def _user(uid: str) -> KeycloakUser:
    return KeycloakUser(uid=uid, username=uid, roles=[], email=f"{uid}@example.com")


def _args(rebac: _FakeRebac, store: _FakeBootstrapStore):
    return cast(Any, rebac), cast(Any, store)


_USER_DEPS = cast(Any, _FakeUserDeps())


# ---------------------------------------------------------------------------
# list
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_flags_the_bootstrap_root_and_the_calling_root():
    rebac = _FakeRebac(admins={ROOT_UID, ADMIN_UID}, observers={OTHER_UID})
    response = await list_platform_roles(
        _user(ROOT_UID), *_args(rebac, _FakeBootstrapStore()), _USER_DEPS
    )

    assert response.caller_is_bootstrap_root is True
    by_uid = {h.user.id: h for h in response.holders}
    assert set(by_uid) == {ROOT_UID, ADMIN_UID, OTHER_UID}
    assert by_uid[ROOT_UID].is_bootstrap_root is True
    assert by_uid[ADMIN_UID].is_bootstrap_root is False
    assert by_uid[ADMIN_UID].relations == [PlatformRoleRelation.PLATFORM_ADMIN]
    assert by_uid[OTHER_UID].relations == [PlatformRoleRelation.PLATFORM_OBSERVER]


@pytest.mark.asyncio
async def test_list_reports_direct_tuples_only_never_the_computed_union():
    """The regression the first review caught: an admin with no direct
    observer tuple must NOT be listed as an observer, even though the schema's
    `platform_observer: [user] or platform_admin` union makes them one for
    permission checks — a computed chip would offer a revoke that can never
    delete anything."""
    rebac = _FakeRebac(admins={ADMIN_UID}, observers=set())
    response = await list_platform_roles(
        _user(ROOT_UID), *_args(rebac, _FakeBootstrapStore()), _USER_DEPS
    )
    by_uid = {h.user.id: h for h in response.holders}
    assert by_uid[ADMIN_UID].relations == [PlatformRoleRelation.PLATFORM_ADMIN]


@pytest.mark.asyncio
async def test_list_pins_the_bootstrap_root_first():
    """The root row anchors the whole model — pinned at the top regardless of
    alphabetical order ('admin-sub' < 'root-sub' would otherwise lead)."""
    rebac = _FakeRebac(admins={ROOT_UID, ADMIN_UID}, observers={OTHER_UID})
    response = await list_platform_roles(
        _user(ROOT_UID), *_args(rebac, _FakeBootstrapStore()), _USER_DEPS
    )
    assert response.holders[0].user.id == ROOT_UID
    assert response.holders[0].is_bootstrap_root is True


@pytest.mark.asyncio
async def test_list_caller_flag_false_for_appointed_admin():
    rebac = _FakeRebac(admins={ROOT_UID, ADMIN_UID})
    response = await list_platform_roles(
        _user(ADMIN_UID), *_args(rebac, _FakeBootstrapStore()), _USER_DEPS
    )
    assert response.caller_is_bootstrap_root is False


@pytest.mark.asyncio
async def test_list_refuses_when_rebac_disabled():
    rebac = _FakeRebac(enabled=False)
    with pytest.raises(PlatformRolesRebacDisabledError):
        await list_platform_roles(
            _user(ROOT_UID), *_args(rebac, _FakeBootstrapStore()), _USER_DEPS
        )


# ---------------------------------------------------------------------------
# grant
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_any_admin_grants_platform_observer():
    rebac = _FakeRebac()
    await grant_platform_role(
        _user(ADMIN_UID),
        OTHER_UID,
        PlatformRoleRelation.PLATFORM_OBSERVER,
        *_args(rebac, _FakeBootstrapStore()),
        _USER_DEPS,
    )

    assert len(rebac.added) == 1
    relation, actor_uid = rebac.added[0]
    assert relation.subject == RebacReference(Resource.USER, OTHER_UID)
    assert relation.relation == RelationType.PLATFORM_OBSERVER
    assert relation.resource == _ORG_REF
    assert actor_uid == ADMIN_UID


@pytest.mark.asyncio
async def test_root_grants_platform_admin():
    rebac = _FakeRebac()
    await grant_platform_role(
        _user(ROOT_UID),
        OTHER_UID,
        PlatformRoleRelation.PLATFORM_ADMIN,
        *_args(rebac, _FakeBootstrapStore()),
        _USER_DEPS,
    )

    assert len(rebac.added) == 1
    relation, actor_uid = rebac.added[0]
    assert relation.relation == RelationType.PLATFORM_ADMIN
    assert actor_uid == ROOT_UID


@pytest.mark.asyncio
async def test_appointed_admin_cannot_grant_platform_admin():
    """RFC §3: appointed admins cannot grow the admin population."""
    rebac = _FakeRebac()
    with pytest.raises(PlatformAdminRootOnlyError):
        await grant_platform_role(
            _user(ADMIN_UID),
            OTHER_UID,
            PlatformRoleRelation.PLATFORM_ADMIN,
            *_args(rebac, _FakeBootstrapStore()),
            _USER_DEPS,
        )
    assert rebac.added == []


@pytest.mark.asyncio
async def test_grant_platform_admin_refuses_when_bootstrap_never_ran():
    """RFC §3: with no marker there is no root — refuse rather than fall open,
    and point the operator at the still-open bootstrap endpoint."""
    rebac = _FakeRebac()
    with pytest.raises(PlatformBootstrapNotCompletedError):
        await grant_platform_role(
            _user(ADMIN_UID),
            OTHER_UID,
            PlatformRoleRelation.PLATFORM_ADMIN,
            *_args(rebac, _FakeBootstrapStore(completed_by=None)),
            _USER_DEPS,
        )
    assert rebac.added == []


@pytest.mark.asyncio
async def test_grant_refuses_when_rebac_disabled():
    """With ReBAC disabled `add_relation` is a silent no-op — refuse instead
    of returning 204 while granting nothing."""
    rebac = _FakeRebac(enabled=False)
    with pytest.raises(PlatformRolesRebacDisabledError):
        await grant_platform_role(
            _user(ADMIN_UID),
            OTHER_UID,
            PlatformRoleRelation.PLATFORM_OBSERVER,
            *_args(rebac, _FakeBootstrapStore()),
            _USER_DEPS,
        )
    assert rebac.added == []


@pytest.mark.asyncio
async def test_grant_refuses_a_target_keycloak_does_not_know(monkeypatch):
    """A typo'd or deleted uid must 404, not become a live org-level tuple for
    whoever ever authenticates with that sub."""

    async def _not_found(user_id, deps):
        return False

    monkeypatch.setattr(
        "control_plane_backend.users.platform_roles.user_exists_in_keycloak",
        _not_found,
    )
    rebac = _FakeRebac()
    with pytest.raises(UserNotFoundError):
        await grant_platform_role(
            _user(ADMIN_UID),
            "no-such-uid",
            PlatformRoleRelation.PLATFORM_OBSERVER,
            *_args(rebac, _FakeBootstrapStore()),
            _USER_DEPS,
        )
    assert rebac.added == []


@pytest.mark.asyncio
async def test_local_grant_refuses_unknown_identity_without_writing(monkeypatch):
    store = SimpleNamespace(identity_exists=AsyncMock(return_value=False))
    monkeypatch.setattr(users_service, "get_user_store", lambda: store)
    deps = UserServiceDependencies(
        configuration=cast(
            Configuration,
            SimpleNamespace(security=SimpleNamespace(user_directory="local")),
        ),
        create_keycloak_admin_client=lambda: (_ for _ in ()).throw(
            AssertionError("Keycloak Admin API must not be constructed")
        ),
        get_content_store=MagicMock,
    )
    rebac = _FakeRebac()

    with pytest.raises(UserNotFoundError):
        await grant_platform_role(
            _user(ADMIN_UID),
            str(uuid4()),
            PlatformRoleRelation.PLATFORM_OBSERVER,
            *_args(rebac, _FakeBootstrapStore()),
            deps,
        )

    assert rebac.added == []
    store.identity_exists.assert_awaited_once()


# ---------------------------------------------------------------------------
# revoke
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_root_revokes_an_appointed_admin():
    rebac = _FakeRebac(admins={ROOT_UID, ADMIN_UID})
    await revoke_platform_role(
        _user(ROOT_UID),
        ADMIN_UID,
        PlatformRoleRelation.PLATFORM_ADMIN,
        *_args(rebac, _FakeBootstrapStore()),
    )

    assert len(rebac.deleted) == 1
    assert rebac.deleted[0].subject == RebacReference(Resource.USER, ADMIN_UID)
    assert rebac.deleted[0].relation == RelationType.PLATFORM_ADMIN


@pytest.mark.asyncio
async def test_appointed_admins_cannot_revoke_each_other():
    """RFC §3: revoking `platform_admin` is reserved to the bootstrap root —
    an appointed admin revoking another must 403, not depend on tuple state."""
    rebac = _FakeRebac(admins={ROOT_UID, ADMIN_UID, OTHER_UID})
    with pytest.raises(PlatformAdminRootOnlyError):
        await revoke_platform_role(
            _user(ADMIN_UID),
            OTHER_UID,
            PlatformRoleRelation.PLATFORM_ADMIN,
            *_args(rebac, _FakeBootstrapStore()),
        )
    assert rebac.deleted == []


@pytest.mark.asyncio
async def test_appointed_admin_cannot_drop_their_own_admin_role():
    """RFC §3: no self-service exit either — stepping down goes through the
    root."""
    rebac = _FakeRebac(admins={ROOT_UID, ADMIN_UID})
    with pytest.raises(PlatformAdminRootOnlyError):
        await revoke_platform_role(
            _user(ADMIN_UID),
            ADMIN_UID,
            PlatformRoleRelation.PLATFORM_ADMIN,
            *_args(rebac, _FakeBootstrapStore()),
        )
    assert rebac.deleted == []


@pytest.mark.asyncio
async def test_root_cannot_revoke_itself():
    """The load-bearing rule: root self-demotion is irreversible because
    bootstrap never reopens — refused outright."""
    rebac = _FakeRebac(admins={ROOT_UID})
    with pytest.raises(PlatformRoleRootProtectedError):
        await revoke_platform_role(
            _user(ROOT_UID),
            ROOT_UID,
            PlatformRoleRelation.PLATFORM_ADMIN,
            *_args(rebac, _FakeBootstrapStore()),
        )
    assert rebac.deleted == []


@pytest.mark.asyncio
async def test_revoke_platform_admin_refuses_when_bootstrap_never_ran():
    rebac = _FakeRebac(admins={ADMIN_UID})
    with pytest.raises(PlatformBootstrapNotCompletedError):
        await revoke_platform_role(
            _user(ADMIN_UID),
            ADMIN_UID,
            PlatformRoleRelation.PLATFORM_ADMIN,
            *_args(rebac, _FakeBootstrapStore(completed_by=None)),
        )
    assert rebac.deleted == []


@pytest.mark.asyncio
async def test_any_admin_revokes_platform_observer():
    """Observer tuples carry no root protection — even the root's own
    *direct* observer tuple is revocable by any admin (RFC §3: the
    restriction set is scoped to the `platform_admin` relation)."""
    rebac = _FakeRebac(observers={ROOT_UID})
    await revoke_platform_role(
        _user(ADMIN_UID),
        ROOT_UID,
        PlatformRoleRelation.PLATFORM_OBSERVER,
        *_args(rebac, _FakeBootstrapStore()),
    )
    assert len(rebac.deleted) == 1
    assert rebac.deleted[0].relation == RelationType.PLATFORM_OBSERVER


@pytest.mark.asyncio
async def test_revoke_computed_only_observer_is_a_404():
    """An admin holds `platform_observer` only through the schema union — no
    direct tuple exists, so there is nothing to delete: 404, never a 204 that
    silently changed nothing (`on_missing_deletes=IGNORE` in the engine)."""
    rebac = _FakeRebac(admins={ADMIN_UID}, observers=set())
    with pytest.raises(PlatformRoleNotHeldError):
        await revoke_platform_role(
            _user(ROOT_UID),
            ADMIN_UID,
            PlatformRoleRelation.PLATFORM_OBSERVER,
            *_args(rebac, _FakeBootstrapStore()),
        )
    assert rebac.deleted == []


@pytest.mark.asyncio
async def test_revoke_unheld_role_is_a_404_shaped_error():
    rebac = _FakeRebac(observers=set())
    with pytest.raises(PlatformRoleNotHeldError):
        await revoke_platform_role(
            _user(ADMIN_UID),
            OTHER_UID,
            PlatformRoleRelation.PLATFORM_OBSERVER,
            *_args(rebac, _FakeBootstrapStore()),
        )
    assert rebac.deleted == []


@pytest.mark.asyncio
async def test_revoke_refuses_when_rebac_disabled_before_root_guards():
    """Uniform 503 for a disabled deployment — never a root-guard 403/409 for
    a feature that cannot work at all (the inconsistency the first review
    caught between the grant and revoke paths)."""
    rebac = _FakeRebac(enabled=False)
    with pytest.raises(PlatformRolesRebacDisabledError):
        await revoke_platform_role(
            _user(ADMIN_UID),
            OTHER_UID,
            PlatformRoleRelation.PLATFORM_ADMIN,
            *_args(rebac, _FakeBootstrapStore(completed_by=None)),
        )
    assert rebac.deleted == []


# ---------------------------------------------------------------------------
# delegated roles (including team_manager and platform_access_manager)
# ---------------------------------------------------------------------------

# Every role but `platform_admin`: the root guards are scoped to that one
# relation, so all of these behave exactly like `platform_observer`.
_DELEGATED_ROLES = [
    role
    for role in list(PlatformRoleRelation)
    if role is not PlatformRoleRelation.PLATFORM_ADMIN
]


@pytest.mark.parametrize("role", _DELEGATED_ROLES)
@pytest.mark.asyncio
async def test_any_admin_grants_a_delegated_role(role: PlatformRoleRelation):
    """No root guard outside `platform_admin` — an appointed admin may appoint
    a team manager, a feature manager or a prompt editor."""
    rebac = _FakeRebac()
    await grant_platform_role(
        _user(ADMIN_UID),
        OTHER_UID,
        role,
        *_args(rebac, _FakeBootstrapStore()),
        _USER_DEPS,
    )

    assert len(rebac.added) == 1
    relation, actor_uid = rebac.added[0]
    assert relation.relation == role.to_relation()
    assert relation.resource == _ORG_REF
    assert actor_uid == ADMIN_UID


@pytest.mark.parametrize("role", _DELEGATED_ROLES)
@pytest.mark.asyncio
async def test_any_admin_revokes_a_delegated_role(role: PlatformRoleRelation):
    rebac = _FakeRebac(holders={role: {OTHER_UID}})
    await revoke_platform_role(
        _user(ADMIN_UID),
        OTHER_UID,
        role,
        *_args(rebac, _FakeBootstrapStore()),
    )

    assert len(rebac.deleted) == 1
    assert rebac.deleted[0].relation == role.to_relation()


@pytest.mark.parametrize("role", _DELEGATED_ROLES)
@pytest.mark.asyncio
async def test_delegated_roles_need_no_bootstrap_root(role: PlatformRoleRelation):
    """The 409 for a platform without a bootstrap marker is a `platform_admin`
    rule only: a delegated grant must still work on such a platform."""
    rebac = _FakeRebac()
    await grant_platform_role(
        _user(ADMIN_UID),
        OTHER_UID,
        role,
        *_args(rebac, _FakeBootstrapStore(completed_by=None)),
        _USER_DEPS,
    )
    assert len(rebac.added) == 1


@pytest.mark.asyncio
async def test_list_reports_every_role_from_its_own_direct_tuples():
    rebac = _FakeRebac(
        holders={
            PlatformRoleRelation.TEAM_MANAGER: {OTHER_UID},
            PlatformRoleRelation.PROMPT_EDITOR: {OTHER_UID},
            PlatformRoleRelation.COMPLIANCE_OFFICER: {OTHER_UID},
        }
    )
    response = await list_platform_roles(
        _user(ROOT_UID), *_args(rebac, _FakeBootstrapStore()), _USER_DEPS
    )
    by_uid = {h.user.id: h for h in response.holders}
    assert set(by_uid[OTHER_UID].relations) == {
        PlatformRoleRelation.TEAM_MANAGER,
        PlatformRoleRelation.PROMPT_EDITOR,
        PlatformRoleRelation.COMPLIANCE_OFFICER,
    }


@pytest.mark.asyncio
async def test_list_never_reports_the_roles_an_admin_holds_by_union():
    """The phantom-holder trap, now five relations wide: every delegated role
    is `[user] or platform_admin` in schema.fga, so an expanded read would
    show an admin holding all five and offer four revokes that delete
    nothing."""
    rebac = _FakeRebac(admins={ADMIN_UID})
    response = await list_platform_roles(
        _user(ROOT_UID), *_args(rebac, _FakeBootstrapStore()), _USER_DEPS
    )
    by_uid = {h.user.id: h for h in response.holders}
    assert by_uid[ADMIN_UID].relations == [PlatformRoleRelation.PLATFORM_ADMIN]


@pytest.mark.parametrize("role", _DELEGATED_ROLES)
@pytest.mark.asyncio
async def test_revoking_a_union_only_delegated_role_is_a_404(
    role: PlatformRoleRelation,
):
    """An admin reaches every delegated role through the union but holds no
    tuple for it — 404, never a 204 that changed nothing."""
    rebac = _FakeRebac(admins={ADMIN_UID})
    with pytest.raises(PlatformRoleNotHeldError):
        await revoke_platform_role(
            _user(ROOT_UID),
            ADMIN_UID,
            role,
            *_args(rebac, _FakeBootstrapStore()),
        )
    assert rebac.deleted == []
