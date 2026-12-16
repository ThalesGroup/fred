# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Resolve the catalog tools enabled by a managed agent's configuration."""

from __future__ import annotations

import asyncio
import logging
from collections import defaultdict
from collections.abc import Iterable
from typing import TYPE_CHECKING, NamedTuple

from fred_core.common import TeamId
from fred_sdk.contracts.capability import CapabilityCatalogEntry
from pydantic import BaseModel, ValidationError

from control_plane_backend.capabilities.agent_defaults import (
    advertised_agent_defaults,
    allowed_capability_candidates_by_team,
    list_agent_defaults,
)
from control_plane_backend.kpi.export_texts import SHARED, Lang
from control_plane_backend.product.service import fetch_runtime_template_catalog

if TYPE_CHECKING:
    from control_plane_backend.agent_instances.store import AgentInstanceRecord
    from control_plane_backend.config.models import RuntimeCatalogSourceConfig
    from control_plane_backend.product.dependencies import ProductServiceDependencies

logger = logging.getLogger(__name__)


class AgentToolInventory(NamedTuple):
    assigned: tuple[str, ...] | None = None
    active: tuple[str, ...] | None = None


class _TemplateTools(BaseModel):
    template_agent_id: str
    kind: str
    available_capabilities: list[CapabilityCatalogEntry]
    default_capability_ids: list[str] | None = None
    supports_capabilities: bool = True


async def _load_templates(
    sources: Iterable[RuntimeCatalogSourceConfig], runtime_ids: set[str]
) -> dict[tuple[str, str], _TemplateTools]:
    slots = asyncio.Semaphore(12)

    async def read(
        source: RuntimeCatalogSourceConfig,
    ) -> dict[tuple[str, str], _TemplateTools]:
        async with slots:
            try:
                catalog = await fetch_runtime_template_catalog(
                    source.base_url, include_non_public=True
                )
            except Exception:
                logger.warning(
                    "Compliance tool catalog unavailable for runtime %s",
                    source.runtime_id,
                )
                return {}
        templates = {}
        for item in catalog:
            try:
                template = _TemplateTools.model_validate(item)
            except ValidationError:
                logger.warning(
                    "Compliance tool catalog has an invalid template on runtime %s",
                    source.runtime_id,
                )
                continue
            templates[source.runtime_id, template.template_agent_id] = template
        return templates

    catalogs = await asyncio.gather(
        *(
            read(source)
            for source in sources
            if source.enabled and source.runtime_id in runtime_ids
        )
    )
    return {key: template for catalog in catalogs for key, template in catalog.items()}


async def agent_tools_for_inventory(
    agents: list[AgentInstanceRecord], deps: ProductServiceDependencies, lang: Lang
) -> dict[str, AgentToolInventory]:
    if not agents:
        return {}
    templates, defaults = await asyncio.gather(
        _load_templates(
            deps.configuration.platform.runtime_catalog_sources,
            {agent.source_runtime_id for agent in agents},
        ),
        list_agent_defaults(deps),
    )
    catalog_tools = {
        key: {
            entry.id: entry
            for entry in template.available_capabilities
            if entry.kind == "tool"
        }
        for key, template in templates.items()
    }
    inherited = {
        key: advertised_agent_defaults(
            catalog_tools[key].values(), defaults, execution_model=template.kind
        )
        for key, template in templates.items()
        if template.supports_capabilities
    }

    translations = SHARED[lang]
    unknown_name = "Nom indisponible" if lang == "fr" else "Name unavailable"

    def labels(
        ids: Iterable[str], catalog: dict[str, CapabilityCatalogEntry]
    ) -> tuple[str, ...]:
        names = []
        for cap_id in dict.fromkeys(ids):
            entry = catalog.get(cap_id)
            label = translations.get(f"capability.{cap_id}.name")
            if entry is not None:
                label = translations.get(entry.name, label)
                if (
                    label is None
                    and entry.name != cap_id
                    and not entry.name.startswith("capability.")
                ):
                    label = entry.name
            names.append(label or unknown_name)
        return tuple(sorted(names, key=lambda name: (name.casefold(), name)))

    assigned: dict[str, tuple[str, ...] | None] = {}
    active_candidates: dict[str, set[str] | None] = {}
    team_candidates: dict[TeamId, set[str]] = defaultdict(set)
    for agent in agents:
        key = (agent.source_runtime_id, agent.source_agent_id)
        template = templates.get(key)
        tools = catalog_tools.get(key, {})
        selected = agent.tuning.selected_capability_ids
        if template is not None and (
            selected is None or not template.supports_capabilities
        ):
            selected = template.default_capability_ids
        agent_id = agent.agent_instance_id
        assigned[agent_id] = labels(selected, tools) if selected is not None else None
        if not agent.enabled or agent.is_suspended:
            active_candidates[agent_id] = set()
        elif template is None or selected is None:
            active_candidates[agent_id] = None
        else:
            candidates = tools.keys() & set(selected).union(inherited.get(key, ()))
            active_candidates[agent_id] = candidates
            team_candidates[agent.team_id].update(candidates)

    allowed = await allowed_capability_candidates_by_team(deps, team_candidates)
    result = {}
    for agent in agents:
        agent_id = agent.agent_instance_id
        candidates = active_candidates[agent_id]
        team_grants = allowed.get(agent.team_id) if candidates else set()
        active = (
            labels(
                candidates & team_grants,
                catalog_tools.get((agent.source_runtime_id, agent.source_agent_id), {}),
            )
            if candidates is not None and team_grants is not None
            else None
        )
        result[agent_id] = AgentToolInventory(assigned[agent_id], active)
    return result
