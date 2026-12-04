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

// What these pin: every tour is translated in both languages, its ids are ones the
// backend accepts, and every anchor it points at is actually placed in the UI code -
// a refactor that drops an anchor fails here instead of silently shortening the tour.

import { describe, expect, it } from "vitest";
import en from "../../../locales/en/translation.json";
import fr from "../../../locales/fr/translation.json";
import { TOOL_PACK_SECTIONS } from "@components/pages/TeamAgentsPage/AgentFormModal/toolPacks";
import type { AgentTemplateSummary, CapabilityCatalogEntry } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { capabilitySettingsEntries, capabilitySettingsTemplates } from "./capabilitySettingsGuide";
import { TOUR_ANCHORS } from "./tourAnchors";
import {
  CAPABILITY_PACKS_TOUR,
  CAPABILITY_SETTINGS_TOUR,
  LISTED_TOURS,
  REPLAY_HINT,
  TUTORIAL_MENU_HINT,
  prepareCapabilitySettingsTour,
} from "./tours";

function capability(id: string, fields: string[] = [], name = `capability.${id}.name`): CapabilityCatalogEntry {
  return {
    id,
    version: "1",
    name,
    description: `capability.${id}.description`,
    icon: "extension",
    config_fields: fields.map((key) => ({ key, type: "string", title: key })),
  };
}

const documents = capability("document_access", [
  "attachments",
  "team_documents",
  "show_library_selection",
  "bind_libraries",
  "library_tag_ids",
  "show_document_selection",
  "default_top_k",
  "rerank",
  "min_source_score_ratio",
  "search_policy",
  "show_search_policy_control",
  "default_rag_scope",
  "show_rag_scope_control",
]);
const template: AgentTemplateSummary = {
  template_id: "runtime:assistant",
  source_runtime_id: "runtime",
  source_agent_id: "assistant",
  display_name: "Assistant",
  description: "Configurable",
  category: "Assistant",
  supports_capabilities: true,
  available_capabilities: [
    documents,
    capability("document_similarity", ["default_top_k"]),
    capability("document_verbatim", ["page_max_chars"]),
    capability("document_summarize", ["require_confirmation", "summarize_max_chars"]),
    capability("document_extract", ["require_confirmation"]),
    capability("ppt_builder", ["validate_plan"]),
    capability("document_label_search"),
    capability("web_research"),
    capability("open_writable_document"),
    capability("platform_postgres", ["statement_timeout_s"]),
    capability("mcp-knowledge-flow-opensearch-ops", [], "mcp.servers.search_opensearch.name"),
    capability("mcp-knowledge-flow-prometheus-ops", [], "mcp.servers.prometheus.name"),
  ],
};
const configuredSettingsTour = prepareCapabilitySettingsTour([template]);
const ALL_TOURS = [
  ...LISTED_TOURS.map((tour) => (tour.id === CAPABILITY_SETTINGS_TOUR.id ? configuredSettingsTour : tour)),
  REPLAY_HINT,
  TUTORIAL_MENU_HINT,
];

const sources = import.meta.glob(["../../**/*.tsx", "!../../**/*.test.tsx", "!./**"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const lookup = (bundle: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], bundle);

describe("tutorial tours", () => {
  it("use unique ids the preference API accepts", () => {
    const ids = ALL_TOURS.map((tour) => tour.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(LISTED_TOURS.length).toBeLessThanOrEqual(50);
    for (const tour of ALL_TOURS) {
      expect(tour.id).toMatch(/^[a-z][a-z0-9-]{0,39}$/);
      expect(tour.version).toBeGreaterThanOrEqual(1);
    }
  });

  it.each([
    ["en", en],
    ["fr", fr],
  ])("have every text in %s", (_lang, bundle) => {
    const keys = [
      "next",
      "nextUnavailable",
      "previous",
      "done",
      "skip",
      "close",
      "learnMore",
      "gotIt",
      "pending.title",
      "copy",
      "copied",
      "copyFailed",
    ].map((key) => `rework.onboarding.${key}`);
    for (const key of [
      "title",
      "close",
      "restart",
      "tabsAria",
      "tabs.starter",
      "tabs.discover",
      "progress",
      "done",
      "todo",
    ]) {
      keys.push(`rework.onboarding.dialog.${key}`);
    }
    for (const tour of LISTED_TOURS) {
      keys.push(`rework.onboarding.${tour.id}.label`, `rework.onboarding.${tour.id}.summary`);
      if (tour.whereKey) keys.push(tour.whereKey);
      if (tour.doneKey) keys.push(tour.doneKey);
    }
    keys.push(
      "rework.onboarding.prompts.commandHelp",
      "rework.onboarding.rag.capabilities.requiredToCreate",
      "rework.onboarding.tutorial-menu.profile.title_newTours",
      "rework.onboarding.tutorial-menu.profile.body_newTours",
      "rework.onboarding.tutorial-menu.tutorial.title_newTours",
    );
    for (const tour of ALL_TOURS) {
      for (const step of tour.steps) {
        const texts = `rework.onboarding.${step.textFrom ?? tour.id}.${step.key}`;
        keys.push(step.titleKey ?? `${texts}.title`, step.bodyKey ?? `${texts}.body`);
        for (const detail of step.details ?? []) keys.push(detail.labelKey, detail.bodyKey);
        if (step.showNext === true) keys.push(`${texts}.nextUnavailable`);
        for (const field of step.suggestions ?? []) {
          const suggest = `${texts}.suggest.${field}`;
          keys.push(`${suggest}.label`, `${suggest}.value`);
        }
      }
    }
    expect(keys.filter((key) => typeof lookup(bundle, key) !== "string")).toEqual([]);
  });

  // Every anchor, not only steps' targets: a tour's page, what a step waits for and its
  // start conditions use them too, and a missing one leaves a step waiting forever.
  it("only declare anchors the UI code places", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    const code = Object.values(sources).join("\n");
    const missing = Object.keys(TOUR_ANCHORS).filter((key) => !code.includes(`TOUR_ANCHORS.${key}`));
    expect(missing).toEqual([]);
  });

  it("point every tour at declared anchors only", () => {
    const declared = new Set<string>([
      ...Object.values(TOUR_ANCHORS),
      ...TOOL_PACK_SECTIONS.flatMap(({ packs }) => packs.map(({ id }) => `${TOUR_ANCHORS.agentCapabilityPack}:${id}`)),
      ...(template.available_capabilities ?? []).flatMap(({ id, config_fields }) => [
        ...[
          TOUR_ANCHORS.agentCapabilityCard,
          TOUR_ANCHORS.agentCapabilityOpen,
          TOUR_ANCHORS.agentCapabilityConfig,
          TOUR_ANCHORS.agentCapabilityDisclosure,
          TOUR_ANCHORS.agentCapabilityAdvanced,
        ].map((anchor) => `${anchor}:${id}`),
        ...(config_fields ?? []).map(({ key }) => `${TOUR_ANCHORS.agentCapabilityField}:${id}:${key}`),
      ]),
      `${TOUR_ANCHORS.agentCapabilityGroup}:document_access:search_policy`,
      `${TOUR_ANCHORS.agentCapabilityGroup}:document_access:rag_scope`,
    ]);
    const referenced = ALL_TOURS.flatMap((tour) => [
      ...(tour.page ? [tour.page] : []),
      ...tour.steps.flatMap((step) => [
        ...(step.anchor ? [step.anchor] : []),
        ...(step.section ? [step.section] : []),
        ...(step.onlyWhenShown ? [step.onlyWhenShown] : []),
        ...(step.nextBlockedBy ? [step.nextBlockedBy] : []),
        ...[step.nextClick ?? []].flat(),
        ...(step.allowedAnchors ?? []),
        ...[step.continueWhenShown ?? []].flat(),
      ]),
    ]);
    expect(referenced.filter((anchor) => !declared.has(anchor))).toEqual([]);
    expect(ALL_TOURS.flatMap((tour) => tour.steps).filter((step) => step.showNext && !step.continueWhenShown)).toEqual(
      [],
    );
  });

  it("frames both document packs and describes each source before the shared tools", () => {
    const steps = CAPABILITY_PACKS_TOUR.steps.filter((step) => step.anchor === TOUR_ANCHORS.agentDocumentPacks);
    expect(steps.map(({ key }) => key)).toEqual(["packs.attachments", "packs.team_documents", "documentTools"]);
    expect(steps.map(({ allowedAnchors }) => allowedAnchors)).toEqual([
      [`${TOUR_ANCHORS.agentCapabilityPack}:attachments`],
      [`${TOUR_ANCHORS.agentCapabilityPack}:team_documents`],
      undefined,
    ]);
    expect(steps.map(({ details }) => details?.map(({ id }) => id))).toEqual([
      undefined,
      undefined,
      [
        "document_access",
        "mcp-knowledge-flow-mcp-tabular",
        "document_summarize",
        "document_verbatim",
        "document_extract",
        "document_similarity",
      ],
    ]);
  });

  it("offers the broadest configurable template first and follows the selected template's grants", () => {
    const connector = capability("mcp-example", ["query"]);
    const narrow = {
      ...template,
      template_id: "runtime:limited",
      available_capabilities: [documents, connector, capability("spreadsheet")],
    };
    const fixed = { ...template, template_id: "runtime:fixed", supports_capabilities: false };
    expect(capabilitySettingsEntries(fixed)).toEqual([]);
    expect(capabilitySettingsEntries(narrow).map(({ id }) => id)).toEqual([documents.id, connector.id]);
    expect(capabilitySettingsTemplates([narrow, fixed, template])).toEqual([template, narrow]);
    const { steps } = prepareCapabilitySettingsTour([narrow, fixed, template]);
    expect(steps.filter((step) => step.key === "topK")).toHaveLength(1);
    expect(steps.find((step) => step.key === "catalogueCapability")).toMatchObject({
      bodyKey: connector.description,
      onlyWhenShown: `${TOUR_ANCHORS.agentCapabilityCard}:${connector.id}`,
    });
  });
});
