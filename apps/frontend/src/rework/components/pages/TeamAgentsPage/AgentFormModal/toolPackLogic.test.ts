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

import { describe, expect, it } from "vitest";
import {
  applyPackToggle,
  derivePackChecked,
  applyDocumentAccessConfigChange,
  includedCapabilityStatus,
  isPackSelectable,
  normalizeDocumentAccessConfig,
  type CapabilitySelectionState,
} from "./toolPackLogic";
import {
  CAP_DOCUMENT_ACCESS,
  CAP_DOCUMENT_EXTRACT,
  CAP_DOCUMENT_ORGANIZATION,
  CAP_DOCUMENT_SIMILARITY,
  CAP_DOCUMENT_SUMMARIZE,
  CAP_DOCUMENT_VERBATIM,
  CAP_PPT_FILLER,
  CAP_SPREADSHEET,
  CAP_TABULAR,
  CAP_TEAM_WIKI,
  CAP_WORD_TEMPLATE,
  CAP_WRITABLE_DOCUMENT,
  TOOL_PACK_SECTIONS,
  type ToolPack,
} from "./toolPacks";

function packById(id: string): ToolPack {
  const pack = TOOL_PACK_SECTIONS.flatMap((section) => section.packs).find((item) => item.id === id);
  if (!pack) throw new Error(`unknown pack ${id}`);
  return pack;
}

const ATTACHMENTS = packById("attachments");
const TEAM_DOCUMENTS = packById("team_documents");
const WORD = packById("word_document");
const WORD_TEMPLATE = packById("word_template");
const PPT = packById("powerpoint_document");
const SPREADSHEET = packById("spreadsheet");
const SHARED_IDS = [CAP_DOCUMENT_ACCESS, CAP_DOCUMENT_SUMMARIZE, CAP_DOCUMENT_VERBATIM, CAP_DOCUMENT_EXTRACT];
const TEAM_DOCUMENT_IDS = [...SHARED_IDS, CAP_DOCUMENT_SIMILARITY, CAP_DOCUMENT_ORGANIZATION];
const ALL_IDS: ReadonlySet<string> = new Set([
  ...TEAM_DOCUMENT_IDS,
  CAP_TABULAR,
  CAP_TEAM_WIKI,
  CAP_WRITABLE_DOCUMENT,
  CAP_WORD_TEMPLATE,
  CAP_PPT_FILLER,
]);

function empty(): CapabilitySelectionState {
  return { selectedCapabilityIds: [], capabilityConfigValues: {} };
}

function sources(state: CapabilitySelectionState) {
  const config = state.capabilityConfigValues[CAP_DOCUMENT_ACCESS];
  return { attachments: config?.attachments, team_documents: config?.team_documents };
}

function sorted(ids: string[]): string[] {
  return [...ids].sort();
}

describe("document pack registry", () => {
  it("offers Attachments and Team documents instead of one resource card", () => {
    const section = TOOL_PACK_SECTIONS.find((item) => item.id === "data_knowledge");
    const ids = section?.packs.map((pack) => pack.id);
    expect(ids).toEqual([
      "attachments",
      "team_documents",
      "web_research",
      CAP_TABULAR,
      "team_wiki",
      "business_process",
      "project_process",
      "memory",
    ]);
    expect(ATTACHMENTS.documentSource).toBe("attachments");
    expect(TEAM_DOCUMENTS.documentSource).toBe("team_documents");
  });

  it("lists every granted capability, similarity under Team documents only", () => {
    expect(sorted(ATTACHMENTS.enablesCapabilityIds)).toEqual(sorted(SHARED_IDS));
    expect(sorted(ATTACHMENTS.includes.map((entry) => entry.capabilityId))).toEqual(sorted(SHARED_IDS));
    expect(sorted(TEAM_DOCUMENTS.enablesCapabilityIds)).toEqual(sorted(TEAM_DOCUMENT_IDS));
    expect(sorted(TEAM_DOCUMENTS.includes.map((entry) => entry.capabilityId))).toEqual(sorted(TEAM_DOCUMENT_IDS));
    // Only this pack organizes documents; a pack reusing its reading tools does not.
    expect(packById("business_process").enablesCapabilityIds).not.toContain(CAP_DOCUMENT_ORGANIZATION);
  });
});

describe("document packs", () => {
  it("turns on attachments alone, without similarity", () => {
    const state = applyPackToggle(ATTACHMENTS, true, empty(), ALL_IDS);
    expect(sorted(state.selectedCapabilityIds)).toEqual(sorted(SHARED_IDS));
    expect(sources(state)).toEqual({ attachments: true, team_documents: false });
    expect(derivePackChecked(ATTACHMENTS, state, ALL_IDS)).toBe(true);
    expect(derivePackChecked(TEAM_DOCUMENTS, state, ALL_IDS)).toBe(false);
  });

  it("turns on team documents alone, with similarity", () => {
    const state = applyPackToggle(TEAM_DOCUMENTS, true, empty(), ALL_IDS);
    expect(sorted(state.selectedCapabilityIds)).toEqual(sorted(TEAM_DOCUMENT_IDS));
    expect(sources(state)).toEqual({ attachments: false, team_documents: true });
    expect(derivePackChecked(ATTACHMENTS, state, ALL_IDS)).toBe(false);
    expect(derivePackChecked(TEAM_DOCUMENTS, state, ALL_IDS)).toBe(true);
  });

  it("turns on both sources when both packs are on", () => {
    let state = applyPackToggle(ATTACHMENTS, true, empty(), ALL_IDS);
    state = applyPackToggle(TEAM_DOCUMENTS, true, state, ALL_IDS);
    expect(sources(state)).toEqual({ attachments: true, team_documents: true });
    expect(sorted(state.selectedCapabilityIds)).toEqual(sorted(TEAM_DOCUMENT_IDS));
  });

  it("keeps the shared members when attachments goes off and team documents stays", () => {
    let state = applyPackToggle(ATTACHMENTS, true, empty(), ALL_IDS);
    state = applyPackToggle(TEAM_DOCUMENTS, true, state, ALL_IDS);
    state = applyPackToggle(ATTACHMENTS, false, state, ALL_IDS);
    expect(sorted(state.selectedCapabilityIds)).toEqual(sorted(TEAM_DOCUMENT_IDS));
    expect(sources(state)).toEqual({ attachments: false, team_documents: true });
  });

  it("withdraws only similarity and organization when team documents goes off and attachments stays", () => {
    let state = applyPackToggle(TEAM_DOCUMENTS, true, empty(), ALL_IDS);
    state = applyPackToggle(ATTACHMENTS, true, state, ALL_IDS);
    state = applyPackToggle(TEAM_DOCUMENTS, false, state, ALL_IDS);
    expect(sorted(state.selectedCapabilityIds)).toEqual(sorted(SHARED_IDS));
    expect(sources(state)).toEqual({ attachments: true, team_documents: false });
  });

  it("deselects document access and its members when the last pack goes off, keeping the config", () => {
    const seeded: CapabilitySelectionState = {
      ...empty(),
      selectedCapabilityIds: [CAP_TEAM_WIKI],
      capabilityConfigValues: { [CAP_TEAM_WIKI]: { mode: "read" } },
    };
    let state = applyPackToggle(TEAM_DOCUMENTS, true, seeded, ALL_IDS);
    state = {
      ...state,
      capabilityConfigValues: {
        ...state.capabilityConfigValues,
        [CAP_DOCUMENT_ACCESS]: { ...state.capabilityConfigValues[CAP_DOCUMENT_ACCESS], library_tag_ids: ["lib-1"] },
      },
    };
    state = applyPackToggle(TEAM_DOCUMENTS, false, state, ALL_IDS);

    expect(state.selectedCapabilityIds).toEqual([CAP_TEAM_WIKI]);
    expect(state.capabilityConfigValues[CAP_TEAM_WIKI]).toEqual({ mode: "read" });
    // No both-off config: the capability is deselected, both sources reset, library scope kept.
    expect(state.capabilityConfigValues[CAP_DOCUMENT_ACCESS]).toMatchObject({
      attachments: true,
      team_documents: true,
      library_tag_ids: ["lib-1"],
    });
    expect(derivePackChecked(TEAM_DOCUMENTS, state, ALL_IDS)).toBe(false);

    state = applyPackToggle(TEAM_DOCUMENTS, true, state, ALL_IDS);
    expect(state.capabilityConfigValues[CAP_DOCUMENT_ACCESS]).toMatchObject({ library_tag_ids: ["lib-1"] });
  });

  it("skips members the team cannot use", () => {
    const available = new Set([CAP_DOCUMENT_ACCESS, CAP_DOCUMENT_VERBATIM]);
    const state = applyPackToggle(TEAM_DOCUMENTS, true, empty(), available);
    expect(sorted(state.selectedCapabilityIds)).toEqual(sorted([CAP_DOCUMENT_ACCESS, CAP_DOCUMENT_VERBATIM]));
    expect(derivePackChecked(TEAM_DOCUMENTS, state, available)).toBe(true);
  });

  it("cannot be selected without document access", () => {
    const available = new Set([CAP_DOCUMENT_SUMMARIZE, CAP_DOCUMENT_VERBATIM]);
    expect(isPackSelectable(ATTACHMENTS, available)).toBe(false);
    expect(isPackSelectable(TEAM_DOCUMENTS, available)).toBe(false);
    expect(applyPackToggle(ATTACHMENTS, true, empty(), available)).toEqual(empty());
  });

  it("stays on when only a shared capability is cleared in Advanced", () => {
    let state = applyPackToggle(ATTACHMENTS, true, empty(), ALL_IDS);
    state = {
      ...state,
      selectedCapabilityIds: state.selectedCapabilityIds.filter((id) => id !== CAP_DOCUMENT_SUMMARIZE),
    };
    expect(derivePackChecked(ATTACHMENTS, state, ALL_IDS)).toBe(true);
    expect(includedCapabilityStatus(CAP_DOCUMENT_SUMMARIZE, ALL_IDS, new Set(state.selectedCapabilityIds))).toBe(
      "inactive",
    );
  });

  it("reads both packs off once document access is cleared in Advanced", () => {
    let state = applyPackToggle(ATTACHMENTS, true, empty(), ALL_IDS);
    state = applyPackToggle(TEAM_DOCUMENTS, true, state, ALL_IDS);
    state = { ...state, selectedCapabilityIds: state.selectedCapabilityIds.filter((id) => id !== CAP_DOCUMENT_ACCESS) };
    expect(derivePackChecked(ATTACHMENTS, state, ALL_IDS)).toBe(false);
    expect(derivePackChecked(TEAM_DOCUMENTS, state, ALL_IDS)).toBe(false);
  });

  it("reads an absent source as on, the backend default", () => {
    const state = { ...empty(), selectedCapabilityIds: [CAP_DOCUMENT_ACCESS] };
    expect(derivePackChecked(ATTACHMENTS, state, ALL_IDS)).toBe(true);
    expect(derivePackChecked(TEAM_DOCUMENTS, state, ALL_IDS)).toBe(true);
  });
});

describe("normalizeDocumentAccessConfig", () => {
  it.each([
    [{ show_attach_files_control: false }, { attachments: false, team_documents: true }],
    [
      { show_attach_files_control: false, search_attachments_only: true },
      { attachments: false, team_documents: true },
    ],
    [
      { show_attach_files_control: true, search_attachments_only: true },
      { attachments: true, team_documents: false },
    ],
    [
      { show_attach_files_control: true, search_attachments_only: false },
      { attachments: true, team_documents: true },
    ],
    [{ search_attachments_only: true }, { attachments: true, team_documents: false }],
  ])("maps legacy %o", (legacy, expected) => {
    expect(normalizeDocumentAccessConfig({ ...legacy, bind_libraries: true })).toEqual({
      ...expected,
      bind_libraries: true,
    });
  });

  it("lets the new keys win over leftover legacy keys", () => {
    expect(normalizeDocumentAccessConfig({ team_documents: false, search_attachments_only: false })).toEqual({
      team_documents: false,
    });
  });

  it("leaves a config without legacy keys untouched", () => {
    const config = { bind_libraries: false };
    expect(normalizeDocumentAccessConfig(config)).toBe(config);
  });

  it("shows a legacy attachments-only agent with Attachments on and Team documents off", () => {
    const state: CapabilitySelectionState = {
      ...empty(),
      selectedCapabilityIds: [CAP_DOCUMENT_ACCESS, CAP_DOCUMENT_SUMMARIZE],
      capabilityConfigValues: {
        [CAP_DOCUMENT_ACCESS]: normalizeDocumentAccessConfig({
          show_attach_files_control: true,
          search_attachments_only: true,
        }),
      },
    };
    expect(derivePackChecked(ATTACHMENTS, state, ALL_IDS)).toBe(true);
    expect(derivePackChecked(TEAM_DOCUMENTS, state, ALL_IDS)).toBe(false);
  });
});

describe("applyDocumentAccessConfigChange", () => {
  const selected = (config: Record<string, unknown>) => ({
    selectedCapabilityIds: [CAP_DOCUMENT_ACCESS, "other"],
    capabilityConfigValues: { [CAP_DOCUMENT_ACCESS]: config },
  });

  it("keeps the capability while a source stays on", () => {
    const next = applyDocumentAccessConfigChange(
      selected({ attachments: true, team_documents: true }),
      "attachments",
      false,
    );
    expect(next.selectedCapabilityIds).toContain(CAP_DOCUMENT_ACCESS);
    expect(next.capabilityConfigValues[CAP_DOCUMENT_ACCESS]).toMatchObject({
      attachments: false,
      team_documents: true,
    });
  });

  it("deselects the capability when the last source goes off, and resets both sources", () => {
    const next = applyDocumentAccessConfigChange(
      selected({ attachments: false, team_documents: true, bind_libraries: true }),
      "team_documents",
      false,
    );
    expect(next.selectedCapabilityIds).toEqual(["other"]);
    expect(next.capabilityConfigValues[CAP_DOCUMENT_ACCESS]).toEqual({
      attachments: true,
      team_documents: true,
      bind_libraries: true,
    });
  });
});

describe("plain packs and included capability status", () => {
  it("selects only web research when its pack is switched on", () => {
    const available = new Set(["web_research", CAP_TEAM_WIKI]);
    const state = applyPackToggle(packById("web_research"), true, empty(), available);
    expect(state.selectedCapabilityIds).toEqual(["web_research"]);
  });

  it("keeps word and PowerPoint independent", () => {
    let state = applyPackToggle(WORD, true, empty(), ALL_IDS);
    state = applyPackToggle(PPT, true, state, ALL_IDS);
    expect(state.selectedCapabilityIds).toEqual([CAP_WRITABLE_DOCUMENT, CAP_PPT_FILLER]);

    state = applyPackToggle(WORD, false, state, ALL_IDS);
    expect(state.selectedCapabilityIds).toEqual([CAP_PPT_FILLER]);
    expect(derivePackChecked(PPT, state, ALL_IDS)).toBe(true);
  });

  it("selects the spreadsheet capability only when the team can use it", () => {
    const state = applyPackToggle(SPREADSHEET, true, empty(), new Set([CAP_SPREADSHEET]));
    expect(state.selectedCapabilityIds).toEqual([CAP_SPREADSHEET]);
    expect(applyPackToggle(SPREADSHEET, true, empty(), ALL_IDS).selectedCapabilityIds).toEqual([]);
  });

  it("keeps the two Word engines on separate switches", () => {
    let state = applyPackToggle(WORD_TEMPLATE, true, empty(), ALL_IDS);
    expect(state.selectedCapabilityIds).toEqual([CAP_WORD_TEMPLATE]);
    expect(derivePackChecked(WORD, state, ALL_IDS)).toBe(false);

    state = applyPackToggle(WORD, true, state, ALL_IDS);
    state = applyPackToggle(WORD_TEMPLATE, false, state, ALL_IDS);
    expect(state.selectedCapabilityIds).toEqual([CAP_WRITABLE_DOCUMENT]);
  });

  it("reads active, inactive, and unavailable from live selection and availability", () => {
    expect(includedCapabilityStatus(CAP_DOCUMENT_ACCESS, ALL_IDS, new Set([CAP_DOCUMENT_ACCESS]))).toBe("active");
    expect(includedCapabilityStatus(CAP_DOCUMENT_ACCESS, ALL_IDS, new Set())).toBe("inactive");
    expect(includedCapabilityStatus(CAP_DOCUMENT_ACCESS, new Set(), new Set([CAP_DOCUMENT_ACCESS]))).toBe(
      "unavailable",
    );
  });
});

describe("combined document restriction", () => {
  it("disabling restriction clears folders and nulls documents; enabling an empty scope stays empty", () => {
    const state = {
      selectedCapabilityIds: [CAP_DOCUMENT_ACCESS],
      capabilityConfigValues: {
        [CAP_DOCUMENT_ACCESS]: {
          team_documents: true,
          bind_libraries: true,
          library_tag_ids: ["folder"],
          document_uids: ["doc"],
        },
      },
    };
    const disabled = applyDocumentAccessConfigChange(state, "bind_libraries", false);
    expect(disabled.capabilityConfigValues[CAP_DOCUMENT_ACCESS]).toMatchObject({
      bind_libraries: false,
      library_tag_ids: [],
      document_uids: null,
    });
    const enabled = applyDocumentAccessConfigChange(disabled, "bind_libraries", true);
    expect(enabled.capabilityConfigValues[CAP_DOCUMENT_ACCESS]).toMatchObject({
      bind_libraries: true,
      library_tag_ids: [],
      document_uids: [],
    });
  });
});

describe("native Tabular selection", () => {
  it("selects independently and survives all document source toggles", () => {
    const tabular = packById(CAP_TABULAR);
    const onlyTabular = new Set([CAP_TABULAR]);
    expect(isPackSelectable(tabular, onlyTabular)).toBe(true);
    let selected = applyPackToggle(tabular, true, empty(), onlyTabular);
    expect(derivePackChecked(tabular, selected, onlyTabular)).toBe(true);
    expect(selected.selectedCapabilityIds).toEqual([CAP_TABULAR]);
    selected = applyPackToggle(ATTACHMENTS, true, selected, ALL_IDS);
    selected = applyPackToggle(TEAM_DOCUMENTS, true, selected, ALL_IDS);
    selected = applyPackToggle(ATTACHMENTS, false, selected, ALL_IDS);
    selected = applyPackToggle(TEAM_DOCUMENTS, false, selected, ALL_IDS);
    expect(selected.selectedCapabilityIds).toEqual([CAP_TABULAR]);
    selected = applyPackToggle(tabular, false, selected, onlyTabular);
    expect(selected.selectedCapabilityIds).toEqual([]);
  });
});

describe("workspace framework pack", () => {
  const workspace = packById("business_process");
  const available = new Set([...ALL_IDS, "business_process", CAP_TEAM_WIKI, "memory"]);

  it("prepares both sources and Wiki proposals while preserving scoped libraries and optional memory", () => {
    const state = {
      selectedCapabilityIds: [CAP_DOCUMENT_ACCESS],
      capabilityConfigValues: {
        [CAP_DOCUMENT_ACCESS]: {
          attachments: false,
          team_documents: true,
          bind_libraries: true,
          library_tag_ids: ["source-library"],
        },
        [CAP_TEAM_WIKI]: { mode: "read" },
      },
    };
    const selected = applyPackToggle(workspace, true, state, available);
    expect(selected.capabilityConfigValues[CAP_DOCUMENT_ACCESS]).toEqual({
      attachments: true,
      team_documents: true,
      bind_libraries: true,
      library_tag_ids: ["source-library"],
    });
    expect(selected.capabilityConfigValues[CAP_TEAM_WIKI]).toEqual({ mode: "read_write" });
    expect(selected.selectedCapabilityIds).not.toContain("memory");
    expect(derivePackChecked(workspace, selected, available)).toBe(true);
    const without = applyPackToggle(workspace, false, selected, available);
    expect(without.selectedCapabilityIds).not.toContain("business_process");
    expect(without.selectedCapabilityIds).toContain(CAP_TEAM_WIKI);
    expect(without.selectedCapabilityIds).toContain(CAP_DOCUMENT_ACCESS);
  });

  it("keeps partial selection removable and never enables unavailable capabilities", () => {
    const selected = applyPackToggle(workspace, true, empty(), available);
    expect(
      derivePackChecked(
        workspace,
        {
          ...selected,
          capabilityConfigValues: { ...selected.capabilityConfigValues, [CAP_TEAM_WIKI]: { mode: "read" } },
        },
        available,
      ),
    ).toBe(true);
    const restricted = applyPackToggle(workspace, true, empty(), new Set(["business_process"]));
    expect(restricted.selectedCapabilityIds).toEqual(["business_process"]);
    expect(derivePackChecked(workspace, restricted, new Set(["business_process"]))).toBe(true);
    expect(applyPackToggle(workspace, false, restricted, new Set(["business_process"])).selectedCapabilityIds).toEqual(
      [],
    );
    expect(isPackSelectable(workspace, new Set([CAP_DOCUMENT_ACCESS, CAP_TEAM_WIKI]))).toBe(false);
  });
});
