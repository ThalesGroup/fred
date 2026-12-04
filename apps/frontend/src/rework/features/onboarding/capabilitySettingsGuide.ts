// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {
  CAP_DOCUMENT_ACCESS,
  CAP_DOCUMENT_EXTRACT,
  CAP_DOCUMENT_SIMILARITY,
  CAP_DOCUMENT_SUMMARIZE,
  CAP_DOCUMENT_VERBATIM,
  CAP_PPT_BUILDER,
  TOOL_PACK_SECTIONS,
} from "@components/pages/TeamAgentsPage/AgentFormModal/toolPacks";
import { isPackSelectable } from "@components/pages/TeamAgentsPage/AgentFormModal/toolPackLogic";
import type { AgentTemplateSummary, CapabilityCatalogEntry } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { TOUR_ANCHORS, type TourAnchor } from "./tourAnchors";
import type { TourStep } from "./tours";

export const CAPABILITY_SETTINGS_FEATURE = "capability-settings";

const documentedSettings = [
  CAP_DOCUMENT_ACCESS,
  CAP_DOCUMENT_SIMILARITY,
  CAP_DOCUMENT_VERBATIM,
  CAP_DOCUMENT_SUMMARIZE,
  CAP_DOCUMENT_EXTRACT,
  CAP_PPT_BUILDER,
] as const;
const documentedCapabilities = [
  "document_label_search",
  "web_research",
  "open_writable_document",
  "platform_postgres",
  "mcp-knowledge-flow-opensearch-ops",
  "mcp-knowledge-flow-prometheus-ops",
] as const;
const packs = TOOL_PACK_SECTIONS.flatMap(({ packs }) => packs);

export function hasCapabilitySettings(capability: CapabilityCatalogEntry): boolean {
  return capability.config_fields?.some((field) => !field.ui?.hide) ?? false;
}

export function capabilitySettingsEntries(template: AgentTemplateSummary | undefined): CapabilityCatalogEntry[] {
  if (!template || template.status === "unavailable" || template.supports_capabilities === false) return [];
  const entries = template.available_capabilities ?? [];
  const availableIds = new Set(entries.map(({ id }) => id));
  const bundledIds = new Set(
    packs
      .filter((pack) => isPackSelectable(pack, availableIds))
      .flatMap((pack) => pack.includes.map(({ capabilityId }) => capabilityId)),
  );
  return entries.filter(
    (entry) =>
      !bundledIds.has(entry.id) ||
      (hasCapabilitySettings(entry) && documentedSettings.some((id) => id === entry.id)) ||
      entry.config_fields?.some((field) => !field.ui?.hide && field.ui?.advanced),
  );
}

export function capabilitySettingsTemplates(templates: readonly AgentTemplateSummary[]): AgentTemplateSummary[] {
  return templates
    .map((template) => {
      const entries = capabilitySettingsEntries(template);
      return {
        template,
        count: entries.reduce((count, entry) => count + Math.max(1, visibleFields(entry)), 0),
      };
    })
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count)
    .map(({ template }) => template);
}

const visibleFields = (entry: CapabilityCatalogEntry) => entry.config_fields?.filter(({ ui }) => !ui?.hide).length ?? 0;

export function capabilitySettingsSteps(templates: readonly AgentTemplateSummary[]): TourStep[] {
  const entries = new Map<string, CapabilityCatalogEntry>();
  for (const entry of templates.flatMap(capabilitySettingsEntries)) {
    const earlier = entries.get(entry.id);
    // Keep an entry with settings if only some templates expose them. DOM anchors
    // skip controls missing from the template the user actually opens.
    if (!earlier || visibleFields(entry) > visibleFields(earlier)) entries.set(entry.id, entry);
  }
  const order: readonly string[] = [...documentedSettings, ...documentedCapabilities];
  return [...new Set([...order, ...entries.keys()])].flatMap((id) => {
    const entry = entries.get(id);
    return entry ? stepsForCapability(entry) : [];
  });
}

function stepsForCapability(entry: CapabilityCatalogEntry): TourStep[] {
  const { id } = entry;
  const card = `${TOUR_ANCHORS.agentCapabilityCard}:${id}` as const;
  const open = `${TOUR_ANCHORS.agentCapabilityOpen}:${id}` as const;
  const config = `${TOUR_ANCHORS.agentCapabilityConfig}:${id}` as const;
  const disclosure = `${TOUR_ANCHORS.agentCapabilityDisclosure}:${id}` as const;
  const advanced = `${TOUR_ANCHORS.agentCapabilityAdvanced}:${id}` as const;
  const field = (key: string) => `${TOUR_ANCHORS.agentCapabilityField}:${id}:${key}` as const;
  const group = (key: string) => `${TOUR_ANCHORS.agentCapabilityGroup}:${id}:${key}` as const;

  const on = (key: string, anchor: TourAnchor, allowedAnchors?: TourAnchor[]): TourStep => ({
    key,
    anchor,
    side: "left",
    lazy: true,
    onlyWhenShown: card,
    allowedAnchors,
  });
  const reveal = (key: string, anchor: TourAnchor, shown: TourAnchor): TourStep => ({
    ...on(key, anchor),
    titleKey: entry.name,
    continueWhenShown: shown,
    nextClick: anchor,
    showPrevious: true,
    focusAnchor: true,
  });
  const openCard = () => reveal("openCard", open, config);
  const openAdvanced = () => reveal("openAdvanced", disclosure, advanced);

  switch (id) {
    case CAP_DOCUMENT_ACCESS:
      return [
        openCard(),
        on("documentSources", config),
        openAdvanced(),
        on("topK", field("default_top_k")),
        on("rerank", field("rerank")),
        on("sourceRatio", field("min_source_score_ratio")),
        on("searchPolicy", group("search_policy"), [TOUR_ANCHORS.agentCapabilityOptions]),
        on("ragScope", group("rag_scope"), [TOUR_ANCHORS.agentCapabilityOptions]),
      ];
    case CAP_DOCUMENT_SIMILARITY:
      return [openCard(), on("compare", field("default_top_k")), openAdvanced(), on("compareAdvanced", advanced)];
    case CAP_DOCUMENT_VERBATIM:
      return [openCard(), openAdvanced(), on("readLength", field("page_max_chars"))];
    case CAP_DOCUMENT_SUMMARIZE:
      return [
        openCard(),
        on("summaryConfirmation", field("require_confirmation")),
        openAdvanced(),
        on("summaryLength", field("summarize_max_chars")),
      ];
    case CAP_DOCUMENT_EXTRACT:
      return [openCard(), on("extractConfirmation", field("require_confirmation"))];
    case CAP_PPT_BUILDER:
      return [openCard(), on("presentationPlan", config), openAdvanced(), on("presentationAdvanced", advanced)];
    default: {
      const known = documentedCapabilities.some((knownId) => knownId === id);
      const overview: TourStep = {
        ...on(known ? `capabilities.${id}` : "catalogueCapability", card),
        titleKey: entry.name,
        ...(known || !entry.description.trim() ? {} : { bodyKey: entry.description }),
        lookOnly: true,
      };
      if (!hasCapabilitySettings(entry)) return [overview];
      return [
        overview,
        openCard(),
        id === "platform_postgres"
          ? on("sqlTimeout", field("statement_timeout_s"))
          : on("catalogueSettings", config, [TOUR_ANCHORS.agentCapabilityOptions]),
        ...(entry.config_fields?.some(({ ui }) => !ui?.hide && ui?.advanced)
          ? [openAdvanced(), on("catalogueSettings", advanced, [TOUR_ANCHORS.agentCapabilityOptions])]
          : []),
      ];
    }
  }
}
