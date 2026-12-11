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

"""
Admin capability-enablement service (CAPAB-01 / #1980, RFC §8.5).

The request-scoped layer over `enablement.py`: aggregates the pod catalog,
enforces the `capability#can_manage` gate, and delegates the writes. Kept out of
`product/service.py` so this whole feature is one merge-isolated package.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Mapping

from fred_core import CapabilityPermission, KeycloakUser, RebacDisabledResult
from fred_core.common import TeamId, is_personal_team_id
from fred_core.security.rebac.application_authz import (
    APPLICATION_CATALOG_NAMESPACE_PREFIX,
)
from fred_core.security.rebac.capability_authz import CapabilityEnablementFacts
from fred_core.security.rebac.knowledge_base_authz import (
    KNOWLEDGE_BASE_CATALOG_NAMESPACE_PREFIX,
    knowledge_base_name_from_catalog_id,
)
from fred_core.security.rebac.rebac_engine import (
    RebacEngine,
    Relation,
    RelationType,
)
from fred_sdk.contracts.capability import CapabilityCatalogEntry
from fred_sdk.contracts.capability.manifest import (
    MODEL_CAPABILITY_NAMESPACE_PREFIX,
    TeamScopePolicy,
)

from control_plane_backend.app.feature_flags import is_feature_enabled
from control_plane_backend.capabilities.agent_defaults import (
    list_agent_defaults,
    save_agent_default,
)
from control_plane_backend.capabilities.catalog import (
    aggregate_capability_catalog,
    model_display_name_overrides,
    universally_available_chat_model_profile_ids,
)
from control_plane_backend.capabilities.enablement import (
    ORG_REF,
    CapabilityNotFound,
    CapabilitySettingsInvalid,
    ReasoningNotSupported,
    cap_ref,
    disable_capability_for_team,
    enable_capability_for_team,
    enablement_ref,
    ensure_capability_anchor,
    get_enablement_relations_cached,
    has_enablement_org_relation,
    has_org_relation,
    is_projected_product_object,
    is_template_capability_instance,
    reset_capability_for_team,
    revive_dependent_instances,
    set_capability_default_on,
    set_capability_personal_scope,
)
from control_plane_backend.capabilities.impact import (
    CapabilityImpact,
    compute_capability_impact,
    preview_revoke_impact,
    resolve_availability_for_team,
)
from control_plane_backend.capabilities.schemas import (
    CapabilityAgentDefaultResult,
    CapabilityDefaultOnResult,
    CapabilityEnablementItem,
    CapabilityEnablementList,
    CapabilityImpactPreview,
    CapabilityPersonalScopeResult,
    ImpactedInstanceSummary,
    ModelDisplayNameResult,
    ModelReasoningResult,
    PersonalScope,
    SetModelDisplayNameRequest,
    TeamCapabilityEnablementResult,
)
from control_plane_backend.organization_authz import require_manage_capabilities
from control_plane_backend.product.dependencies import ProductServiceDependencies
from control_plane_backend.teams.service import (
    count_all_collaborative_teams,
    count_all_personal_spaces,
)
from control_plane_backend.teams.system import resolve_system_team_id

logger = logging.getLogger(__name__)


def _rebac(deps: ProductServiceDependencies) -> RebacEngine:
    return deps.team_dependencies.rebac


async def _require_can_manage(
    rebac: RebacEngine,
    user: KeycloakUser,
    capability_id: str,
    *,
    deps: ProductServiceDependencies,
) -> None:
    """Gate a feature-governance mutation on the org's `can_manage_capabilities`.

    Capabilities are checked through ``capability#can_manage``, which the
    schema resolves through that relation. Applications and Knowledge Base
    definitions first pass the equivalent organization gate, then resolve an
    exact ``app__`` / ``kb__`` entry. Their typed anchor is left to the mutation
    itself, after any team-scope guard has run, so a rejected request cannot
    write a tuple of either type.
    """

    if capability_id.startswith(APPLICATION_CATALOG_NAMESPACE_PREFIX):
        # Validate reserved application ids without first anchoring an
        # arbitrary path parameter. The org-level gate runs before loading
        # application metadata, preserving the admin boundary. The deployment
        # kill switch is then checked before reading registered applications or
        # creating any structural tuple, so disabled applications are both
        # undiscoverable and immutable through the generic capability API.
        await require_manage_capabilities(rebac, user)
        if not is_feature_enabled(deps.configuration, "enableApplications"):
            raise CapabilityNotFound(
                f"Application catalog entry {capability_id!r} is not installed."
            )
        # Catalog-hidden (`enabled: false`) entries stay manageable: their
        # grants keep living, so gating here would strand them. Granting is
        # still refused by the strict catalog read.
        application = next(
            (
                item
                for item in deps.configuration.platform.application_sources
                if item.catalog_id == capability_id
            ),
            None,
        )
        if application is None:
            raise CapabilityNotFound(
                f"Application catalog entry {capability_id!r} is not installed."
            )
        return

    if capability_id.startswith(KNOWLEDGE_BASE_CATALOG_NAMESPACE_PREFIX):
        # Same shape, same reason as the application branch above: gate on the
        # organization relation BEFORE touching the id, so an unauthorized
        # caller can never anchor an arbitrary path parameter — and never on
        # the `capability` type, which is not this id's authorization object.
        await require_manage_capabilities(rebac, user)
        try:
            name = knowledge_base_name_from_catalog_id(capability_id)
        except ValueError as exc:
            # A malformed reserved id is a 404, never an unhandled ValueError:
            # this runs on every capability mutation route.
            raise CapabilityNotFound(
                f"Knowledge Base catalog id {capability_id!r} is malformed."
            ) from exc
        definition = await deps.get_knowledge_base_definition_store().get(name)
        if definition is None:
            raise CapabilityNotFound(
                f"Knowledge Base definition {capability_id!r} is not published."
            )
        return

    await ensure_capability_anchor(rebac, capability_id)
    await rebac.check_user_permission_or_raise(
        user, CapabilityPermission.CAN_MANAGE, capability_id
    )


def _catalog_entry(
    catalog: Mapping[str, CapabilityCatalogEntry], capability_id: str
) -> CapabilityCatalogEntry:
    entry = catalog.get(capability_id)
    if entry is None:
        raise CapabilityNotFound(
            f"Capability {capability_id!r} is not advertised by any runtime pod."
        )
    return entry


def _catalog_entry_for_revoke(
    catalog: Mapping[str, CapabilityCatalogEntry], capability_id: str
) -> CapabilityCatalogEntry:
    """Like `_catalog_entry`, but for a REVOKE-direction write only (disable,
    reset, or default-on turned OFF) — never for granting access.

    `disable_capability_for_team` / `reset_capability_for_team` /
    `set_capability_default_on(on=False)` only ever read `catalog_entry.id`
    off the entry they're given (they delete tuples and suspend dependents by
    id — they don't consult settings/team-scope). So for a `kind="model"` id
    a fresh catalog fetch failed to re-advertise, a full entry isn't actually
    needed to carry out the revoke; requiring one anyway means an admin
    cannot revoke a live model grant for exactly as long as the model pod's
    `/agents/models-catalog` endpoint is having trouble (2026-08-01, GitHub
    #2191) — fail-OPEN on an authorization-management surface. A catalog-hidden
    application (`enabled: false`) leaves the catalog the same way while its
    gateway routes and its grants keep living, so `kind="app"` ids get the
    same fallback for the same reason. `kind="tool"`/`"agent"` ids are NOT
    given this fallback: their entries carry `team_settings_fields` other
    write paths (e.g. a subsequent enable) rely on, and their catalog absence
    already has other handling (health-unknown suspension) this stub would
    bypass silently.
    """

    entry = catalog.get(capability_id)
    if entry is not None:
        return entry
    if capability_id.startswith(MODEL_CAPABILITY_NAMESPACE_PREFIX):
        return CapabilityCatalogEntry(
            id=capability_id,
            source_id=capability_id,
            # No public_version: this is a placeholder for an id the catalog
            # does not know, not a described capability.
            version="0",
            name=capability_id,
            description=capability_id,
            icon="neurology",
            kind="model",
            team_scope=TeamScopePolicy.ADMIN_GATED,
        )
    if capability_id.startswith(APPLICATION_CATALOG_NAMESPACE_PREFIX):
        return CapabilityCatalogEntry(
            id=capability_id,
            source_id=capability_id,
            # No public_version: this is a placeholder for an id the catalog
            # does not know, not a described capability.
            version="0",
            name=capability_id,
            description=capability_id,
            icon="extension",
            kind="app",
            team_scope=TeamScopePolicy.ADMIN_GATED,
        )
    raise CapabilityNotFound(
        f"Capability {capability_id!r} is not advertised by any runtime pod."
    )


def _canonical_team_id_for_entry(
    user: KeycloakUser,
    entry: CapabilityCatalogEntry,
    team_id: TeamId,
) -> TeamId:
    """Canonicalize reserved team aliases before a projected tuple write.

    The alias is a route placeholder for the caller's own space; written
    verbatim it would produce a tuple matching no team and reading back
    enabled forever.
    """

    if not is_projected_product_object(entry):
        return team_id
    return resolve_system_team_id(user, team_id) or team_id


def _fold_personal_scope(facts: CapabilityEnablementFacts) -> PersonalScope:
    """Derive the personal-space class tri-state (RFC §8.4) from the shared
    fold. `enabled` wins if both markers are somehow present (matches the FGA
    setter, which never leaves both)."""

    if facts.personal_on:
        return "enabled"
    if facts.personal_disabled:
        return "disabled"
    return "default"


def _enablement_facts(
    relations: list[Relation] | RebacDisabledResult,
) -> CapabilityEnablementFacts:
    """The five `can_use` facts for one capability. ReBAC disabled folds to the
    all-empty shape, which every caller already renders as "nothing granted"."""

    if isinstance(relations, RebacDisabledResult):
        return CapabilityEnablementFacts(
            enabled=frozenset(),
            disabled=frozenset(),
            default_on=False,
            personal_on=False,
            personal_disabled=False,
        )
    return CapabilityEnablementFacts.from_relations(relations)


async def _read_personal_scope(rebac: RebacEngine, capability_id: str) -> PersonalScope:
    """Derive the personal-space class tri-state for one capability (RFC §8.4).

    #2181: its only caller left is `set_personal_scope`'s peek-before-mutate
    (`scope_before`, used to detect the access-transition that decides
    whether to revive suspended dependents) — a write-path decision, so this
    deliberately does NOT go through `get_capability_relations_cached` (see
    `has_org_relation`'s docstring for why: caching here would risk acting on
    up to 45s-stale state from another replica's write, for no benefit to the
    read-only listing path, which never calls this). Still `list_direct_
    relations` (a `Read`), not `lookup_subjects` (`ListUsers`) — cheaper per
    call even uncached.

    Codex review (#2181 PR): narrowed to `subject=ORG_REF`, same reasoning as
    `has_org_relation` — this only ever needs the org-subject tuples, not
    every team's grant on the capability.
    """

    relations = await rebac.list_direct_relations(
        cap_ref(capability_id), subject=ORG_REF
    )
    return _fold_personal_scope(_enablement_facts(relations))


async def _build_enablement_item(
    entry: CapabilityCatalogEntry,
    *,
    rebac: RebacEngine,
    total_team_count: int,
    total_personal_space_count: int,
    impact: Mapping[str, CapabilityImpact],
    reasoning_enabled_ids: frozenset[str],
    agent_defaults: frozenset[str] = frozenset(),
    universal_chat_profile_ids: frozenset[str] = frozenset(),
    display_name_overrides: Mapping[str, str] | None = None,
) -> CapabilityEnablementItem:
    """Build one row's ReBAC-derived fields.

    #2089: originally 4 concurrent `lookup_subjects` reads per row. #2181
    follow-up: every field below lives on the SAME literal tuple set, so one
    cached `list_direct_relations` Read is fetched ONCE here and folded
    locally - the same "fetch once, derive many" shape
    `_fold_team_role_relations` uses for teams, and through the same
    `CapabilityEnablementFacts` the health column derives `can_use` from, so
    the two cannot drift.
    """

    relations = await get_enablement_relations_cached(rebac, enablement_ref(entry))
    facts = _enablement_facts(relations)
    default_on = facts.default_on
    enabled_team_ids = sorted(facts.enabled)
    disabled_team_ids = sorted(facts.disabled)
    personal_scope = _fold_personal_scope(facts)
    if is_projected_product_object(entry):
        enabled_team_ids = [
            team_id
            for team_id in enabled_team_ids
            if team_id != "personal" and not is_personal_team_id(team_id)
        ]
        disabled_team_ids = [
            team_id
            for team_id in disabled_team_ids
            if team_id != "personal" and not is_personal_team_id(team_id)
        ]
        personal_scope = "default"
    # A projected product object does not participate in agent health. Even
    # malformed/stale agent tuning that happens to mention an ``app__``/``kb__``
    # id must not leak into their admin health counters or impact details.
    entry_impact = None if is_projected_product_object(entry) else impact.get(entry.id)
    return CapabilityEnablementItem(
        id=entry.id,
        runtime_id=entry.runtime_id,
        source_id=entry.source_id,
        name=entry.name,
        version=entry.version,
        public_version=entry.public_version,
        icon=entry.icon,
        team_scope=entry.team_scope,
        default_on=default_on,
        agent_default=True
        if entry.id in agent_defaults
        else (False if entry.supports_default_activation else None),
        enabled_team_ids=enabled_team_ids,
        disabled_team_ids=disabled_team_ids,
        total_team_count=total_team_count,
        total_personal_space_count=(
            0 if is_projected_product_object(entry) else total_personal_space_count
        ),
        personal_scope=personal_scope,
        team_settings_fields=list(entry.team_settings_fields),
        platform_settings_fields=list(entry.platform_settings_fields),
        kind=entry.kind,
        default_capability_ids=list(entry.default_capability_ids),
        suspended_instances=entry_impact.suspended_instances if entry_impact else 0,
        health_unknown_instances=(
            entry_impact.skipped_unreachable if entry_impact else 0
        ),
        suspended_instance_details=(
            [
                ImpactedInstanceSummary(
                    agent_instance_id=item.agent_instance_id,
                    team_id=item.team_id,
                    display_name=item.display_name,
                )
                for item in entry_impact.instances
            ]
            if entry_impact
            else []
        ),
        # REASON-01 §5.3: derived pod-side, carried verbatim. Empty for every
        # kind but "model", and for models with no thinking-capable profile —
        # which is exactly when the admin row shows no reasoning control.
        thinking_profile_ids=(
            []
            if is_projected_product_object(entry)
            else list(entry.model_thinking_profile_ids)
        ),
        # §5.6 — no stored row means off. One pre-fetched set for the whole
        # list, not a per-row query.
        reasoning_enabled=(
            not is_projected_product_object(entry) and entry.id in reasoning_enabled_ids
        ),
        model_display_name=entry.model_display_name,
        model_display_name_override=(display_name_overrides or {}).get(entry.id),
        model_discovery_source_id=entry.model_discovery_source_id,
        model_runtime_ids=list(entry.model_runtime_ids),
        model_chat_profile_ids=list(entry.model_chat_profile_ids),
        model_platform_binding=(
            entry.model_platform_binding
            if any(
                profile_id in universal_chat_profile_ids
                for profile_id in entry.model_chat_profile_ids
            )
            else None
        ),
        model_fallback_profile_ids=(
            [
                profile_id
                for profile_id in entry.model_chat_profile_ids
                if profile_id in universal_chat_profile_ids
            ]
            if entry.model_discovery_source_id is None
            else []
        ),
        model_capabilities=list(entry.model_capabilities),
        model_chat_capability_verified=entry.model_chat_capability_verified,
        model_reasoning_efforts={
            profile_id: list(levels)
            for profile_id, levels in entry.model_reasoning_efforts.items()
        },
        model_context_window_tokens=entry.model_context_window_tokens,
        model_max_input_tokens=entry.model_max_input_tokens,
        model_max_output_tokens=entry.model_max_output_tokens,
        route_base_url=entry.route_base_url,
    )


async def list_capability_enablement(
    *, user: KeycloakUser, deps: ProductServiceDependencies
) -> CapabilityEnablementList:
    """List every advertised capability with its scope + enablement state (§8.5)."""

    rebac = _rebac(deps)
    # Aggregate-list read gate: no single capability object to check, so probe
    # the org relation `capability#can_manage` itself resolves through. Kept
    # before every other step — authorization resolves before any work runs.
    await require_manage_capabilities(rebac, user)

    # Lazy import breaks the product.service ↔ capabilities import cycle, same
    # reason `catalog.py`/`impact.py` defer their own product.service imports.
    from control_plane_backend.product.service import _pod_catalog_fetch_scope

    # These steps are mutually independent (none consumes another's result),
    # so run them concurrently instead of one after another (#2089). Platform-
    # wide denominators (collaborative teams for default-on inheritance §8.5,
    # personal spaces for personal-class access §8.4) and resting health
    # (`collect_instances` names the broken agents inline, so the health-column
    # drill-down needs no second endpoint) all fold into the same gather as the
    # catalog fetch.
    # `_pod_catalog_fetch_scope()` de-dupes the pod `/agents/templates` fetch
    # that `aggregate_capability_catalog` and `compute_capability_impact`
    # would otherwise each make independently (#2089).
    with _pod_catalog_fetch_scope():
        (
            catalog,
            total_team_count,
            total_personal_space_count,
            impact,
            reasoning_enabled_ids,
            (display_name_overrides, agent_defaults),
        ) = await asyncio.gather(
            aggregate_capability_catalog(deps),
            count_all_collaborative_teams(deps.team_dependencies),
            count_all_personal_spaces(deps.team_dependencies),
            compute_capability_impact(deps, collect_instances=True),
            # REASON-01 §5: one table read for the whole list, joined per row
            # below — never a query per model.
            deps.get_model_reasoning_store().list_enabled_model_ids(),
            asyncio.gather(
                model_display_name_overrides(deps), list_agent_defaults(deps)
            ),
        )
        universal_chat_profile_ids = (
            await universally_available_chat_model_profile_ids(deps)
            if any(entry.kind == "model" for entry in catalog.values())
            else frozenset()
        )
    reasoning_enabled_ids = frozenset(reasoning_enabled_ids)
    inherited_ids = frozenset(agent_defaults)
    # Per-row ReBAC reads are independent across rows too (#2089) — gather
    # every row's build instead of awaiting them one at a time. #2181: each
    # row's build is now also a single cached `list_direct_relations` Read
    # (see `_build_enablement_item`) instead of several `lookup_subjects`
    # calls, so this outer gather now bounds ~87 concurrent Reads on a cold
    # cache (0 on a warm one) rather than ~175 concurrent ListUsers calls.
    items = list(
        await asyncio.gather(
            *(
                _build_enablement_item(
                    entry,
                    rebac=rebac,
                    total_team_count=total_team_count,
                    total_personal_space_count=total_personal_space_count,
                    impact=impact,
                    reasoning_enabled_ids=reasoning_enabled_ids,
                    agent_defaults=inherited_ids,
                    universal_chat_profile_ids=universal_chat_profile_ids,
                    display_name_overrides=display_name_overrides,
                )
                for entry in catalog.values()
            )
        )
    )
    items.sort(key=lambda item: item.id)
    return CapabilityEnablementList(items=items)


async def _clean_up_revoked_model(
    deps: ProductServiceDependencies,
    entry: CapabilityCatalogEntry,
    *,
    team_ids: set[TeamId] | None,
) -> None:
    """Clear agent recommendations and team exceptions naming a model the
    platform just withdrew, for teams that lost it (`None`: every team)."""

    # Lazy import: routing_policy depends on this package's catalog module.
    from control_plane_backend.routing_policy.service import apply_model_revocation

    # A catalog-less revoke stub has no profiles: turn-time checks still
    # ignore its recommendations, and its team exceptions are pruned here.
    cleared = await apply_model_revocation(
        deps,
        capability_id=entry.id,
        profile_ids=frozenset(entry.model_chat_profile_ids),
        team_ids=team_ids,
    )
    if cleared:
        logger.info(
            "[capability-model] model=%s revoked: cleared %d agent recommendation(s)",
            entry.id,
            cleared,
        )


async def _revive_after_grant(
    *,
    capability_id: str,
    team_id: TeamId,
    deps: ProductServiceDependencies,
) -> int:
    """Clear the suspensions a fresh grant resolves (the #1980 → #1975 seam).

    Runs AFTER the enabling tuple write so the `can_use` lookup observes the new
    grant. Every grant path funnels through here: without it a revoked-then-
    re-enabled capability leaves its agents suspended forever, because the only
    other clear path is the reconciliation sweep — which has no scheduled host
    yet (#1975 names the Temporal lifecycle queue as the intended one).
    """

    agent_instance_store = deps.get_agent_instance_store()
    instances = await agent_instance_store.list_by_team(team_id)
    source_runtime_ids = {instance.source_runtime_id for instance in instances}
    if not source_runtime_ids:
        return 0
    usable_ids, available_by_source = await resolve_availability_for_team(
        deps, team_id=team_id, source_runtime_ids=source_runtime_ids
    )
    return await revive_dependent_instances(
        agent_instance_store=agent_instance_store,
        capability_id=capability_id,
        usable_capability_ids=usable_ids,
        available_by_source=available_by_source,
        team_id=team_id,
        kpi_writer=deps.get_kpi_writer(),
    )


async def enable_team_capability(
    *,
    user: KeycloakUser,
    capability_id: str,
    team_id: TeamId,
    settings: Mapping[str, Any],
    deps: ProductServiceDependencies,
) -> TeamCapabilityEnablementResult:
    rebac = _rebac(deps)
    await _require_can_manage(rebac, user, capability_id, deps=deps)
    catalog = await aggregate_capability_catalog(deps)
    entry = _catalog_entry(catalog, capability_id)
    team_id = _canonical_team_id_for_entry(user, entry, team_id)
    validated = await enable_capability_for_team(
        rebac=rebac,
        settings_store=(
            None
            if is_projected_product_object(entry)
            else deps.get_team_capability_settings_store()
        ),
        catalog_entry=entry,
        team_id=team_id,
        settings=settings,
        updated_by=user.uid,
    )
    revived = (
        0
        if is_projected_product_object(entry)
        else await _revive_after_grant(
            capability_id=capability_id, team_id=team_id, deps=deps
        )
    )
    return TeamCapabilityEnablementResult(
        capability_id=capability_id,
        team_id=str(team_id),
        enabled=True,
        settings=validated,
        revived_instances=revived,
    )


async def disable_team_capability(
    *,
    user: KeycloakUser,
    capability_id: str,
    team_id: TeamId,
    deps: ProductServiceDependencies,
) -> TeamCapabilityEnablementResult:
    rebac = _rebac(deps)
    await _require_can_manage(rebac, user, capability_id, deps=deps)
    catalog = await aggregate_capability_catalog(deps)
    entry = _catalog_entry_for_revoke(catalog, capability_id)
    team_id = _canonical_team_id_for_entry(user, entry, team_id)
    suspended = await disable_capability_for_team(
        rebac=rebac,
        settings_store=(
            None
            if is_projected_product_object(entry)
            else deps.get_team_capability_settings_store()
        ),
        agent_instance_store=(
            None
            if is_projected_product_object(entry)
            else deps.get_agent_instance_store()
        ),
        catalog_entry=entry,
        team_id=team_id,
        kpi_writer=deps.get_kpi_writer(),
        updated_by=user.uid,
    )
    if entry.kind == "model":
        await _clean_up_revoked_model(deps, entry, team_ids={team_id})
    return TeamCapabilityEnablementResult(
        capability_id=capability_id,
        team_id=str(team_id),
        enabled=False,
        suspended_instances=suspended,
    )


async def reset_team_capability(
    *,
    user: KeycloakUser,
    capability_id: str,
    team_id: TeamId,
    deps: ProductServiceDependencies,
) -> TeamCapabilityEnablementResult:
    """Drop the team's explicit grant/opt-out so the platform default applies
    (the "default" segment of the admin tri-state matrix, RFC §8.5)."""

    rebac = _rebac(deps)
    await _require_can_manage(rebac, user, capability_id, deps=deps)
    catalog = await aggregate_capability_catalog(deps)
    entry = _catalog_entry_for_revoke(catalog, capability_id)
    team_id = _canonical_team_id_for_entry(user, entry, team_id)
    default_on = await has_enablement_org_relation(
        rebac, enablement_ref(entry), RelationType.DEFAULT_ON
    )
    suspended = await reset_capability_for_team(
        rebac=rebac,
        agent_instance_store=(
            None
            if is_projected_product_object(entry)
            else deps.get_agent_instance_store()
        ),
        catalog_entry=entry,
        team_id=team_id,
        default_on=default_on,
        kpi_writer=deps.get_kpi_writer(),
    )
    # Reset onto a default-ON platform is a GRANT (the team keeps access by
    # inheritance), so it must revive exactly like an explicit enable — the
    # reset path previously bare-returned 0 here and stranded its dependents.
    revived = (
        await _revive_after_grant(
            capability_id=capability_id, team_id=team_id, deps=deps
        )
        if default_on and not is_projected_product_object(entry)
        else 0
    )
    if not default_on and entry.kind == "model":
        await _clean_up_revoked_model(deps, entry, team_ids={team_id})
    return TeamCapabilityEnablementResult(
        capability_id=capability_id,
        team_id=str(team_id),
        enabled=default_on,
        suspended_instances=suspended,
        revived_instances=revived,
    )


async def set_default_on(
    *,
    user: KeycloakUser,
    capability_id: str,
    default_on: bool,
    deps: ProductServiceDependencies,
) -> CapabilityDefaultOnResult:
    rebac = _rebac(deps)
    await _require_can_manage(rebac, user, capability_id, deps=deps)
    catalog = await aggregate_capability_catalog(deps)
    # Granting (on=True) needs the REAL entry — it reads `team_settings_fields`
    # to enforce `DefaultOnNotAllowed`, which a stub can't safely fake. Turning
    # default-on OFF is a revoke and only needs `.id` (see
    # `_catalog_entry_for_revoke`).
    entry = (
        _catalog_entry(catalog, capability_id)
        if default_on
        else _catalog_entry_for_revoke(catalog, capability_id)
    )
    suspended = await set_capability_default_on(
        rebac=rebac,
        agent_instance_store=(
            None
            if is_projected_product_object(entry)
            else deps.get_agent_instance_store()
        ),
        catalog_entry=entry,
        on=default_on,
        kpi_writer=deps.get_kpi_writer(),
        updated_by=user.uid,
    )
    # Turning default-on ON grants inherited access platform-wide, so it revives
    # across EVERY team holding dependents — not one team like the enable path.
    # Teams with an explicit `disabled` opt-out keep their suspension: the
    # per-team `can_use` lookup below still answers False for them, so the
    # reconcile re-suspends rather than clears. That is the tri-state working,
    # not a special case.
    revived = 0
    if default_on and not is_projected_product_object(entry):
        agent_instance_store = deps.get_agent_instance_store()
        # A team is a revive candidate whether its dependent selected
        # `capability_id` as a TOOL, or IS an instance of it as a
        # `kind="agent"` template (2026-07-19, GitHub #2004 item 2) — the
        # gathering must match `_suspend_instance_for_revoked_capability`'s
        # two suspension conditions, or a team suspended only via the
        # template condition is never revived.
        team_ids = {
            instance.team_id
            for instance in await agent_instance_store.list_all()
            if capability_id in (instance.tuning.selected_capability_ids or [])
            or is_template_capability_instance(instance, capability_id)
        }
        for team_id in team_ids:
            revived += await _revive_after_grant(
                capability_id=capability_id, team_id=team_id, deps=deps
            )
    # Switching a model OFF switches its reasoning off with it (REASON-01 §5.7).
    # The two axes are independent by design — access has a subject, reasoning
    # does not — but they are not independent in THIS direction: leaving a
    # stored `reasoning_enabled` behind on a model the admin just withdrew means
    # re-enabling the model later silently brings reasoning back, which nobody
    # asked for. Fail-closed, and one-directional on purpose: turning a model on
    # still does not turn its reasoning on.
    reasoning_disabled = False
    if not default_on and entry.kind == "model":
        store = deps.get_model_reasoning_store()
        # Read first so a model nobody ever toggled keeps NO row: an absent row
        # and a stored `false` mean the same thing (§5.6), and writing one here
        # would put a row on every model an admin ever switched off.
        if capability_id in await store.list_enabled_model_ids():
            await store.set_enabled(
                model_capability_id=capability_id,
                reasoning_enabled=False,
                updated_by=user.uid,
            )
            reasoning_disabled = True
            logger.info(
                "[capability-reasoning] model=%s reasoning switched off with the "
                "model itself by=%s",
                capability_id,
                user.uid,
            )
    if not default_on and entry.kind == "model":
        await _clean_up_revoked_model(deps, entry, team_ids=None)
    return CapabilityDefaultOnResult(
        capability_id=capability_id,
        default_on=default_on,
        suspended_instances=suspended,
        revived_instances=revived,
        reasoning_disabled=reasoning_disabled,
    )


async def set_agent_default(
    *,
    user: KeycloakUser,
    capability_id: str,
    enabled: bool,
    deps: ProductServiceDependencies,
) -> CapabilityAgentDefaultResult:
    await _require_can_manage(_rebac(deps), user, capability_id, deps=deps)
    if enabled:
        entry = _catalog_entry(await aggregate_capability_catalog(deps), capability_id)
        if not entry.supports_default_activation or entry.kind != "tool":
            raise CapabilitySettingsInvalid(
                f"Capability {capability_id!r} cannot be inherited by agents."
            )
    await save_agent_default(deps, capability_id, enabled)
    logger.info(
        "[capability-default] capability=%s enabled=%s by=%s",
        capability_id,
        enabled,
        user.uid,
    )
    return CapabilityAgentDefaultResult(capability_id=capability_id, enabled=enabled)


async def set_model_display_name(
    *,
    user: KeycloakUser,
    capability_id: str,
    display_name: str | None,
    deps: ProductServiceDependencies,
) -> ModelDisplayNameResult:
    await _require_can_manage(_rebac(deps), user, capability_id, deps=deps)
    entry = _catalog_entry(await aggregate_capability_catalog(deps), capability_id)
    if entry.kind != "model":
        raise CapabilityNotFound(f"Capability {capability_id!r} is not a model.")
    name = SetModelDisplayNameRequest(display_name=display_name).display_name
    await deps.get_model_display_name_override_store().set(
        model_capability_id=capability_id,
        display_name=name,
        updated_by=user.uid,
    )
    return ModelDisplayNameResult(capability_id=capability_id, display_name=name)


async def set_model_reasoning(
    *,
    user: KeycloakUser,
    capability_id: str,
    reasoning_enabled: bool,
    deps: ProductServiceDependencies,
) -> ModelReasoningResult:
    """Switch one model's reasoning on or off, platform-wide (REASON-01,
    `MODEL-REASONING-ENABLEMENT-RFC.md` §5).

    Sits in this service and behind the same `can_manage` gate as `default_on`
    because it is the same admin surface — but it writes a plain table row, not
    a ReBAC tuple, and that difference is the design (§5.1): reasoning has no
    subject. It is not "who may use this model" (that stays on `can_use`,
    untouched), it is "how the model runs" for whoever already may.

    Rejects a capability with no thinking-capable profile: aptitude is declared
    in `models_catalog.yaml` and no admin action can grant it (§5.3).

    Takes effect at the next session preparation — the flag rides the
    `ExecutionPreparation` snapshot (§5.5), so sessions already open keep the
    setting they started with. That is the intended lifecycle, the same one the
    team routing policy uses, and it is why this is a live *operational* lever
    (§9): switching a model's reasoning off stops the next session from
    reasoning without a redeploy.
    """

    rebac = _rebac(deps)
    await _require_can_manage(rebac, user, capability_id, deps=deps)
    catalog = await aggregate_capability_catalog(deps)
    entry = _catalog_entry(catalog, capability_id)
    if entry.kind != "model" or not entry.model_thinking_profile_ids:
        raise ReasoningNotSupported(
            f"Capability {capability_id!r} has no reasoning-capable model profile "
            "— its reasoning cannot be switched on. Aptitude is declared per "
            "profile in models_catalog.yaml (`supports_thinking`), not granted "
            "by an administrator."
        )
    await deps.get_model_reasoning_store().set_enabled(
        model_capability_id=capability_id,
        reasoning_enabled=reasoning_enabled,
        updated_by=user.uid,
        # No display snapshot is taken here any more (#2387): the composer
        # names the ROUTED model from its own read, and the reasoning menu is a
        # plain on/off, so there is no level or label left to copy.
    )
    logger.info(
        "[capability-reasoning] model=%s reasoning_enabled=%s by=%s",
        capability_id,
        reasoning_enabled,
        user.uid,
    )
    return ModelReasoningResult(
        capability_id=capability_id, reasoning_enabled=reasoning_enabled
    )


async def preview_capability_revoke(
    *,
    user: KeycloakUser,
    capability_id: str,
    team_id: TeamId | None,
    deps: ProductServiceDependencies,
) -> CapabilityImpactPreview:
    """Preview what revoking a capability would break (the confirm dialog).

    `team_id=None` previews a platform-wide default-off; a team id previews that
    one team's disable. Read-only — same `can_manage` gate as the mutation it
    precedes, so the preview never reveals more than the admin may already do.
    """

    rebac = _rebac(deps)
    await _require_can_manage(rebac, user, capability_id, deps=deps)
    entry = _catalog_entry_for_revoke(
        await aggregate_capability_catalog(deps), capability_id
    )
    if is_projected_product_object(entry):
        return CapabilityImpactPreview(capability_id=capability_id)
    impact = await preview_revoke_impact(
        deps, capability_id=capability_id, team_id=team_id
    )
    published = (
        await deps.get_agent_marketplace_store().published_agent_ids(
            [item.agent_instance_id for item in impact.instances]
        )
        if impact.instances
        else set()
    )
    return CapabilityImpactPreview(
        capability_id=capability_id,
        suspended_instances=impact.suspended_instances,
        health_unknown_instances=impact.skipped_unreachable,
        published_instances=len(published),
        instances=[
            ImpactedInstanceSummary(
                agent_instance_id=item.agent_instance_id,
                team_id=item.team_id,
                display_name=item.display_name,
            )
            for item in impact.instances
        ],
    )


async def _revive_personal_after_grant(
    *, capability_id: str, deps: ProductServiceDependencies
) -> int:
    """Clear the personal-space suspensions a personal-scope GRANT resolves —
    the personal-class counterpart of `_revive_after_grant` above (#1975 seam).

    Runs AFTER the class tuple write. Scoped to PERSONAL-space teams that hold
    a suspended dependent selecting the capability, revived one team at a time
    through `_revive_after_grant` so the real per-team availability facts
    (ReBAC `can_use` + pod manifest) decide each instance, never a synthetic
    set — the same guarantee that leaves a `capability_config_invalid`
    suspension or an unreachable-pod instance untouched.
    """

    agent_instance_store = deps.get_agent_instance_store()
    # Same broadened match as `set_default_on` above: a suspended personal-space
    # dependent qualifies whether it selected `capability_id` as a TOOL or IS an
    # instance of it as a `kind="agent"` template (GitHub #2004 item 2).
    personal_team_ids = {
        instance.team_id
        for instance in await agent_instance_store.list_all()
        if instance.is_suspended
        and is_personal_team_id(str(instance.team_id))
        and (
            capability_id in (instance.tuning.selected_capability_ids or [])
            or is_template_capability_instance(instance, capability_id)
        )
    }
    revived = 0
    for team_id in personal_team_ids:
        revived += await _revive_after_grant(
            capability_id=capability_id, team_id=team_id, deps=deps
        )
    return revived


async def set_personal_scope(
    *,
    user: KeycloakUser,
    capability_id: str,
    scope: PersonalScope,
    deps: ProductServiceDependencies,
) -> CapabilityPersonalScopeResult:
    """Set the personal-space class tri-state for a capability (RFC §8.4)."""

    rebac = _rebac(deps)
    await _require_can_manage(rebac, user, capability_id, deps=deps)
    catalog = await aggregate_capability_catalog(deps)
    entry = _catalog_entry(catalog, capability_id)
    if is_projected_product_object(entry):
        from control_plane_backend.capabilities.enablement import (
            PersonalScopeNotAllowed,
        )

        raise PersonalScopeNotAllowed(
            f"{entry.id!r} has no personal-space scope: its type carries no "
            "personal class, so there is nothing to set."
        )

    # Peeked BEFORE the write (same "peek, mutate, decide" shape as
    # `reset_team_capability`'s `default_on` read above) so the grant/revoke
    # transition can be told apart afterward. `default_on` does not move
    # during this call — only the two personal-class tuples do — so one read
    # covers both the before and after side of the access formula.
    scope_before = await _read_personal_scope(rebac, capability_id)
    default_on = await has_org_relation(rebac, capability_id, RelationType.DEFAULT_ON)
    had_access = scope_before == "enabled" or (scope_before == "default" and default_on)

    suspended = await set_capability_personal_scope(
        rebac=rebac,
        agent_instance_store=deps.get_agent_instance_store(),
        catalog_entry=entry,
        scope=scope,
        kpi_writer=deps.get_kpi_writer(),
        updated_by=user.uid,
    )

    # Mirrors the team/default-on grant paths above: a transition that GRANTS
    # personal-space access must revive the suspensions it resolves, or an
    # agent suspended by an earlier scope loss stays suspended until an
    # unrelated reconciliation or manual save.
    has_access = scope == "enabled" or (scope == "default" and default_on)
    revived = (
        await _revive_personal_after_grant(capability_id=capability_id, deps=deps)
        if not had_access and has_access
        else 0
    )
    # A revoke cleans the personal spaces that lost the model; the scan keeps
    # every team still able to use it.
    if had_access and not has_access and entry.kind == "model":
        await _clean_up_revoked_model(deps, entry, team_ids=None)

    return CapabilityPersonalScopeResult(
        capability_id=capability_id,
        scope=scope,
        suspended_instances=suspended,
        revived_instances=revived,
    )


# `TeamScopePolicy` re-exported for callers that build items without importing
# from fred_sdk directly.
__all__ = [
    "TeamScopePolicy",
    "list_capability_enablement",
    "enable_team_capability",
    "disable_team_capability",
    "reset_team_capability",
    "preview_capability_revoke",
    "set_default_on",
    "set_personal_scope",
    "set_model_display_name",
]
