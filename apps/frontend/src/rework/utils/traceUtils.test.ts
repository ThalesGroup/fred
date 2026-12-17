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

import i18next, { type i18n as I18n } from "i18next";
import { beforeAll, describe, it, expect } from "vitest";
import type { ChatMessage, ToolFailure } from "../../slices/runtime/runtimeOpenApi";
import en from "../../locales/en/translation.json";
import { toolFailureDetail } from "./toolFailureTrace";
import { stripDocumentUids } from "./documentTreeTrace";
import fr from "../../locales/fr/translation.json";
import {
  skillLoadOf,
  skillFileReadOf,
  asFailedSqlQueryResult,
  asRagSearchResult,
  asSqlQueryResult,
  conversationFileFacts,
  formatLatencyMs,
  groupTraceEntries,
  humanizeToolName,
  isDocumentTreeTool,
  entryLabel,
  isCancelledByUser,
  isTraceChannel,
  isFinalChannel,
  uiPartsOf,
  isSummarizeDocumentTool,
  parseToolResultContent,
  primaryTextForEntry,
  processEditSummary,
  readDocumentTarget,
  resolveTraceDocument,
  secondaryTextForEntry,
  statusForEntry,
  textOf,
  toolDiscriminator,
  totalLatencyMs,
  traceRows,
  traceSummary,
} from "./traceUtils";

// ── Factory ───────────────────────────────────────────────────────────────────

function msg(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    session_id: "s1",
    exchange_id: "e1",
    rank: 0,
    timestamp: "2026-01-01T00:00:00.000Z",
    role: "assistant",
    channel: "final",
    parts: [],
    ...overrides,
  };
}

function textMsg(text: string, overrides: Partial<ChatMessage> = {}): ChatMessage {
  return msg({ parts: [{ type: "text", text }], ...overrides });
}

function toolCallMsg(callId: string, name: string, args: Record<string, unknown> = {}): ChatMessage {
  return msg({
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: callId, name, args }],
  });
}

function toolResultMsg(
  callId: string,
  content: string,
  ok = true,
  latencyMs?: number,
  failure: ToolFailure = { code: "unexpected" },
): ChatMessage {
  return msg({
    channel: "tool_result",
    role: "tool",
    parts: [
      { type: "tool_result", call_id: callId, failure: ok ? null : failure, content, latency_ms: latencyMs ?? null },
    ],
  });
}

function thoughtMsg(
  text: string,
  extras: {
    streaming_delta?: boolean;
    title?: string;
    conclusion?: string;
    phase?: string;
    duration_ms?: number;
    source?: string;
  } = {},
): ChatMessage {
  return msg({
    channel: "thought",
    parts: [{ type: "text", text }],
    metadata: { extras },
  });
}

// ── isTraceChannel / isFinalChannel ──────────────────────────────────────────

describe("isTraceChannel", () => {
  it("returns true for thought, tool_call, tool_result, plan, observation, error, system_note", () => {
    for (const ch of ["thought", "tool_call", "tool_result", "plan", "observation", "error", "system_note"] as const) {
      expect(isTraceChannel(ch), ch).toBe(true);
    }
  });

  it("returns false for final", () => {
    expect(isTraceChannel("final")).toBe(false);
  });
});

describe("isFinalChannel", () => {
  it("returns true for final only", () => {
    expect(isFinalChannel("final")).toBe(true);
    expect(isFinalChannel("thought")).toBe(false);
    expect(isFinalChannel("tool_call")).toBe(false);
  });
});

// ── textOf ───────────────────────────────────────────────────────────────────

describe("textOf", () => {
  it("returns text from text parts", () => {
    expect(textOf(textMsg("hello"))).toBe("hello");
  });

  it("concatenates multiple text parts", () => {
    const m = msg({
      parts: [
        { type: "text", text: "foo" },
        { type: "text", text: "bar" },
      ],
    });
    expect(textOf(m)).toBe("foobar");
  });

  it("ignores non-text parts", () => {
    const m = msg({ parts: [{ type: "tool_call", call_id: "c1", name: "search", args: {} }] });
    expect(textOf(m)).toBe("");
  });

  it("returns empty string for empty parts", () => {
    expect(textOf(msg({ parts: [] }))).toBe("");
  });
});

// ── formatLatencyMs ───────────────────────────────────────────────────────────

describe("uiPartsOf", () => {
  // A capability part: not a member of the closed `MessagePart` union, which is
  // the whole point - the renderer registry resolves it by `type` at render time.
  const deck = { type: "ppt_preview", preview_id: "p1", title: "Q3 review" } as unknown as ChatMessage["parts"][number];

  it("reads the parts a streamed message carries inline", () => {
    expect(uiPartsOf(msg({ parts: [{ type: "text", text: "hi" }, deck] }))).toEqual([deck]);
  });

  it("reads the parts a STORED message carries on its metadata", () => {
    // The whole reason a reloaded conversation kept its text and lost every
    // capability card: `MessagePart` is closed, so storage puts them here.
    expect(uiPartsOf(msg({ parts: [{ type: "text", text: "hi" }], metadata: { ui_parts: [deck] } }))).toEqual([deck]);
  });

  it("renders a part carried on both sides once, whatever its key order", () => {
    // The stored copy comes back from a JSON column, so its keys need not be in
    // the order the streamed one had.
    const reordered = { title: "Q3 review", preview_id: "p1", type: "ppt_preview" };
    expect(uiPartsOf(msg({ parts: [deck], metadata: { ui_parts: [reordered] } }))).toEqual([deck]);
  });

  it("drops a stored part whose kind collides with a message-body part", () => {
    // The inline branch filters those out; the stored one must agree, or the same
    // turn renders differently before and after a reload.
    expect(uiPartsOf(msg({ metadata: { ui_parts: [{ type: "code", code: "x" }] } }))).toEqual([]);
  });

  it("keeps a stored part of a kind this build does not know", () => {
    const future = { type: "kind_from_the_future", payload: 1 };
    expect(uiPartsOf(msg({ metadata: { ui_parts: [future] } }))).toEqual([future]);
  });

  it("is empty for a message with neither", () => {
    expect(uiPartsOf(msg({ parts: [{ type: "text", text: "hi" }] }))).toEqual([]);
  });
});

describe("formatLatencyMs", () => {
  it("returns empty string for null", () => {
    expect(formatLatencyMs(null)).toBe("");
  });

  it("formats sub-second as Xms", () => {
    expect(formatLatencyMs(0)).toBe("0ms");
    expect(formatLatencyMs(500)).toBe("500ms");
    expect(formatLatencyMs(999)).toBe("999ms");
  });

  it("formats >= 1000ms as X.Xs", () => {
    expect(formatLatencyMs(1000)).toBe("1.0s");
    expect(formatLatencyMs(1500)).toBe("1.5s");
    expect(formatLatencyMs(2750)).toBe("2.8s");
  });
});

// ── groupTraceEntries ─────────────────────────────────────────────────────────

describe("groupTraceEntries", () => {
  it("returns empty array for empty input", () => {
    expect(groupTraceEntries([])).toEqual([]);
  });

  it("returns empty array when messages contain no trace channels", () => {
    expect(groupTraceEntries([textMsg("hi", { channel: "final" })])).toEqual([]);
  });

  it("makes a solo entry for a thought message", () => {
    const t = thoughtMsg("thinking…");
    const entries = groupTraceEntries([t]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ kind: "solo", message: t });
  });

  it("pairs a tool_call with its matching tool_result by call_id", () => {
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", "found it");
    const entries = groupTraceEntries([call, result]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "combo", call, result });
  });

  it("omits a valid write_todos call and its matching result", () => {
    const call = toolCallMsg("todo-1", "write_todos", {
      todos: [{ content: "Inspect the change", status: "in_progress" }],
    });
    const result = toolResultMsg("todo-1", "Updated todo list");
    expect(groupTraceEntries([call, result])).toEqual([]);
  });

  it("keeps a failed write_todos call and result visible", () => {
    const call = toolCallMsg("todo-1", "write_todos", {
      todos: [{ content: "Inspect the change", status: "in_progress" }],
    });
    const result = toolResultMsg("todo-1", "Failed to update todo list", false);
    expect(groupTraceEntries([call, result])).toEqual([{ kind: "combo", call, result }]);
  });

  it("keeps malformed write_todos calls paired with their result", () => {
    const call = toolCallMsg("todo-1", "write_todos", {
      todos: [{ content: "Inspect the change", status: "unknown" }],
    });
    const result = toolResultMsg("todo-1", "Invalid todo list", false);
    expect(groupTraceEntries([call, result])).toEqual([{ kind: "combo", call, result }]);
  });

  it("keeps an orphan result when no valid write_todos call identifies it", () => {
    const result = toolResultMsg("todo-1", "Updated todo list");
    expect(groupTraceEntries([result])).toEqual([{ kind: "solo", message: result }]);
  });

  it("pairs tool_call+result even when result appears before call in array", () => {
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", "found it");
    const entries = groupTraceEntries([result, call]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "combo", call, result });
  });

  it("handles multiple distinct pairs correctly", () => {
    const call1 = toolCallMsg("c1", "search");
    const result1 = toolResultMsg("c1", "r1");
    const call2 = toolCallMsg("c2", "fetch");
    const result2 = toolResultMsg("c2", "r2");
    const entries = groupTraceEntries([call1, result1, call2, result2]);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ kind: "combo", call: call1, result: result1 });
    expect(entries[1]).toMatchObject({ kind: "combo", call: call2, result: result2 });
  });

  it("marks combo as pending when tool_call has no matching result", () => {
    const call = toolCallMsg("c1", "search");
    const entries = groupTraceEntries([call]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "combo", call, result: undefined });
  });

  it("makes orphan tool_result a solo entry", () => {
    const orphan = toolResultMsg("c99", "unexpected");
    const entries = groupTraceEntries([orphan]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ kind: "solo", message: orphan });
  });

  it("preserves thought solo entries alongside combos", () => {
    const thought = thoughtMsg("planning");
    const call = toolCallMsg("c1", "lookup");
    const result = toolResultMsg("c1", "data");
    const entries = groupTraceEntries([thought, call, result]);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({ kind: "solo", message: thought });
    expect(entries[1]).toMatchObject({ kind: "combo" });
  });

  it("filters out synthetic tool_use thought entries — redundant with the paired combo row", () => {
    const toolUseThought = thoughtMsg("", { phase: "tool_use", title: "Calling search", conclusion: "Done" });
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", "found it");
    const entries = groupTraceEntries([toolUseThought, call, result]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "combo", call, result });
  });

  it("keeps non-tool_use thought phases (planning, reflection, synthesis) alongside combos", () => {
    const planning = thoughtMsg("thinking it through", { phase: "planning" });
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", "found it");
    const entries = groupTraceEntries([planning, call, result]);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({ kind: "solo", message: planning });
    expect(entries[1]).toMatchObject({ kind: "combo", call, result });
  });
});

describe("entryLabel localization", () => {
  const entry = {
    kind: "combo" as const,
    call: toolCallMsg("c1", "mcp__knowledge_flow__query_tabular_documents"),
    result: toolResultMsg("c1", "result"),
  };

  it.each([
    ["Reading data", "Reading data"],
    ["Consultation des données", "Consultation des données"],
  ])("uses the active language label %s", (translation, expected) => {
    expect(entryLabel(entry, () => translation)).toBe(expected);
  });

  it("uses the localized label for ask_user", () => {
    const question = { kind: "combo" as const, call: toolCallMsg("c2", "ask_user") };
    expect(entryLabel(question, (key) => key)).toBe("rework.chatTrace.toolLabels.platform.askUser");
  });
});

describe("managed MCP display names", () => {
  const name = "mcp_b1322accb3dd44acbaf1dbdc2114db4f_cb162d4eff0f3b93";
  const label = "Parc Eolien · production_par_eolienne";
  const entry = (displayName?: string | null, toolName = name) => ({
    kind: "combo" as const,
    call: msg({
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "c1", name: toolName, args: {}, display_name: displayName }],
    }),
    result: toolResultMsg("c1", "result"),
  });

  it.each([label, "production_par_eolienne"])("uses %s for the row and detail action", (displayName) => {
    expect(entryLabel(entry(displayName))).toBe(displayName);
    expect(entry(displayName).call.parts[0]).toMatchObject({ name });
  });

  it.each([undefined, null, "", "   "])("keeps the legacy fallback for %s", (displayName) => {
    expect(entryLabel(entry(displayName))).toBe(humanizeToolName(name));
  });

  it.each(["query_tabular_documents", "search_documents", "web_search", "ask_user"])(
    "preserves the existing translated label for %s",
    (toolName) => {
      const translate = (key: string) => key;
      expect(entryLabel(entry(label, toolName), translate)).toBe(entryLabel(entry(undefined, toolName), translate));
    },
  );
});

describe("categorized tool labels", () => {
  const enLabels = en.rework.chatTrace.toolLabels;
  const frLabels = fr.rework.chatTrace.toolLabels;
  const keyPrefix = "rework.chatTrace.toolLabels.";
  const instances = {} as Record<"en" | "fr", I18n>;

  beforeAll(async () => {
    for (const language of ["en", "fr"] as const) {
      const instance = i18next.createInstance();
      await instance.init({ lng: language, resources: { en: { translation: en }, fr: { translation: fr } } });
      instances[language] = instance;
    }
  });

  const labelPaths = (node: unknown, path = ""): string[] =>
    typeof node === "string"
      ? [path]
      : Object.entries(node as Record<string, unknown>).flatMap(([name, value]) =>
          labelPaths(value, path ? `${path}.${name}` : name),
        );

  const translate = (key: string): string => instances.fr.t(key);

  it.each(["en", "fr"] as const)("keeps the runtime's failure sentence and localizes the labels in %s", (language) => {
    const [entry] = groupTraceEntries([
      toolCallMsg("failed", "describe_tabular_documents", { document_uids: ["invalid-id"] }),
      toolResultMsg("failed", "Authentication must be restored before retrying.", false, undefined, {
        code: "authentication_required",
        status: 401,
        message: "La demande d'authentification a été refusée.",
      }),
    ]);
    if (entry.kind !== "combo") throw new Error("Expected paired tool messages");
    const detail = toolFailureDetail(entry);
    expect(detail?.arguments).toEqual({ document_uids: "invalid-id" });
    expect(detail?.status).toBe(401);
    expect(detail?.message).toBe("La demande d'authentification a été refusée.");
    for (const field of Object.keys(en.rework.chatTrace.failure)) {
      const key = `rework.chatTrace.failure.${field}`;
      expect(instances[language].t(key)).not.toBe(key);
    }
    expect(instances[language].t("rework.chatTrace.emptyQuerySuccess")).toBe(
      (language === "fr" ? fr : en).rework.chatTrace.emptyQuerySuccess,
    );
    expect(instances.fr.t("rework.chatTrace.emptyQuerySuccess")).toBe(
      "Requête exécutée avec succès : 0 ligne correspondant aux conditions.",
    );
  });

  it.each([
    ["en", "Searching the wiki"],
    ["fr", "Recherche dans le wiki"],
  ] as const)("localizes wiki search in %s", (language, expected) => {
    const entry = { kind: "combo" as const, call: toolCallMsg("c1", "wiki_search") };
    const t = (key: string): string => instances[language].t(key);
    expect(entryLabel(entry, t)).toBe(expected);
  });

  it("names the process assistant's tools and says what an edit changed", () => {
    const t = (key: string, values?: Record<string, unknown>): string => instances.fr.t(key, values);
    const edit = (changes: unknown[], more = 0) => ({
      kind: "combo" as const,
      call: toolCallMsg("c1", "edit_process"),
      result: toolResultMsg("c1", JSON.stringify({ revision: 3, valid: true, changes: { changes, more } })),
    });
    expect(entryLabel({ kind: "combo", call: toolCallMsg("c0", "read_process") }, t)).toBe("Lecture du processus");
    expect(entryLabel(edit([]), t)).toBe("Modification du processus");
    expect(
      processEditSummary(
        edit([{ kind: "activity_renamed", target: "Analyser le dossier client", position: "1.1" }]),
        t,
      ),
    ).toBe("Activité 1.1 renommée en « Analyser le dossier client »");
    expect(
      processEditSummary(
        edit(
          [
            { kind: "phase_added", target: "Dépôt", position: "2" },
            { kind: "deliverable_removed", target: "Synthèse", position: "1.1" },
          ],
          1,
        ),
        t,
      ),
    ).toBe("3 modifications : phase ajoutée, livrable retiré");
    expect(processEditSummary(edit([]), t)).toBeNull();
    expect(processEditSummary({ kind: "combo", call: toolCallMsg("c2", "wiki_search") }, t)).toBeNull();
  });

  it("has matching French and English labels for each tool source", () => {
    expect(labelPaths(enLabels).sort()).toEqual(labelPaths(frLabels).sort());
    for (const path of labelPaths(frLabels)) {
      const key = `${keyPrefix}${path}`;
      expect(instances.en.t(key)).not.toBe(key);
      expect(instances.fr.t(key)).not.toBe(key);
    }
    const groups = [
      frLabels.mcp.text,
      frLabels.mcp.prometheusOps,
      frLabels.capabilities.documentAccess,
      frLabels.capabilities.documents,
      frLabels.capabilities.writableDocument,
      frLabels.capabilities.teamWiki,
      frLabels.capabilities.memory,
      frLabels.capabilities.htmlArtifact,
      frLabels.capabilities.geo,
      frLabels.capabilities.chart,
      frLabels.capabilities.pptFiller,
      frLabels.capabilities.wordTemplate,
      frLabels.capabilities.platformOps,
      frLabels.skills,
      frLabels.deep,
    ];
    for (const group of groups) {
      for (const [name, label] of Object.entries(group)) {
        const entry = { kind: "combo" as const, call: toolCallMsg("c1", name) };
        expect(entryLabel(entry, translate)).toBe(label);
      }
    }
  });

  it.each([
    ["list_document_tree", "Consultation de l'arborescence des documents"],
    ["write_document", "Rédaction dans l'éditeur"],
    ["fill_ppt_template", "Création d'une présentation PowerPoint"],
    ["build_presentation", "Création d'une présentation PowerPoint"],
    ["select_template", "Choix du modèle Word"],
    ["read_template", "Lecture du document Word"],
    ["edit_document", "Modification du document Word"],
    ["remove_unused_template_parts", "Suppression des éléments inutilisés du modèle"],
    ["undo_last_edit", "Annulation de la dernière modification"],
    ["wiki_read_page", "Lecture d'une page du wiki"],
    ["geo_render_points", "Affichage de la carte"],
    ["geo.render_points", "Affichage de la carte"],
    ["chart_render", "Génération de graphique"],
    ["chart.render", "Génération de graphique"],
    ["mcp__knowledge_flow__prometheus_query_range_2", "Exécution d'une requête Prometheus sur une période"],
  ])("renders the localized label for %s", (name, expected) => {
    const entry = { kind: "combo" as const, call: toolCallMsg("c1", name) };
    expect(entryLabel(entry, translate)).toBe(expected);
  });

  it.each([
    ["prometheus_targets", "mcp.prometheusOps.prometheus_targets"],
    ["list_document_tree", "capabilities.documentAccess.list_document_tree"],
    ["write_document", "capabilities.writableDocument.write_document"],
    ["build_presentation", "capabilities.pptFiller.build_presentation"],
    ["select_template", "capabilities.wordTemplate.select_template"],
    ["ls", "deep.ls"],
  ])("uses the source category for %s", (name, path) => {
    const entry = { kind: "combo" as const, call: toolCallMsg("c1", name) };
    expect(entryLabel(entry, (key) => key)).toBe(`${keyPrefix}${path}`);
  });

  it("keeps the fallback for a namespaced external MCP tool with the same slug", () => {
    const entry = { kind: "combo" as const, call: toolCallMsg("c1", "mcp__other__prometheus_query") };
    expect(entryLabel(entry, translate)).toBe("Querying prometheus");
  });
});

// ── statusForEntry ────────────────────────────────────────────────────────────

describe("statusForEntry", () => {
  it("returns 'streaming' for a streaming thought", () => {
    const m = thoughtMsg("partial…", { streaming_delta: true });
    expect(statusForEntry({ kind: "solo", message: m })).toBe("streaming");
  });

  it("returns 'error' for an error-channel message", () => {
    const m = msg({ channel: "error" });
    expect(statusForEntry({ kind: "solo", message: m })).toBe("error");
  });

  it("keeps a turn-crash error line short (DOCREAD-01)", () => {
    const raw = 'Error code: 429 - {"message":"Rate limit exceeded"}';
    const entry = { kind: "solo", message: textMsg(raw, { channel: "error" }) } as const;
    // The row renders a localized short indication rather than the raw dump.
    expect(primaryTextForEntry(entry)).toBe("");
    expect(entryLabel(entry)).toBe("Error");
  });
});

describe("isCancelledByUser", () => {
  it("flags a combo whose result reports not_approved, without any metadata flag", () => {
    const call = toolCallMsg("c1", "extract_from_document");
    const result = msg({
      channel: "tool_result",
      role: "tool",
      parts: [{ type: "tool_result", call_id: "c1", failure: { code: "not_approved" }, content: "", latency_ms: null }],
    });
    const entry = { kind: "combo", call, result } as const;
    expect(isCancelledByUser(entry)).toBe(true);
    // Still a red (error) dot, but distinguishable from a genuine tool failure.
    expect(statusForEntry(entry)).toBe("error");
  });

  it("is false for a normal failed tool result and for the crash line", () => {
    const call = toolCallMsg("c1", "x");
    expect(isCancelledByUser({ kind: "combo", call, result: toolResultMsg("c1", "boom", false) })).toBe(false);
    expect(isCancelledByUser({ kind: "solo", message: textMsg("err", { channel: "error" }) })).toBe(false);
  });

  it("returns 'ok' for a completed solo thought", () => {
    const m = thoughtMsg("done");
    expect(statusForEntry({ kind: "solo", message: m })).toBe("ok");
  });

  it("returns 'pending' for a combo with no result yet", () => {
    const call = toolCallMsg("c1", "search");
    expect(statusForEntry({ kind: "combo", call })).toBe("pending");
  });

  it("returns 'ok' for a combo with a successful result", () => {
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", "found", true);
    expect(statusForEntry({ kind: "combo", call, result })).toBe("ok");
  });

  it("returns 'error' for a combo with a failed result", () => {
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", "boom", false);
    expect(statusForEntry({ kind: "combo", call, result })).toBe("error");
  });

  it("returns 'awaiting_confirmation' for a combo whose call_id is in the pending HITL id list", () => {
    const call = toolCallMsg("c1", "summarize_document");
    expect(statusForEntry({ kind: "combo", call }, ["c1"])).toBe("awaiting_confirmation");
  });

  it("returns 'awaiting_confirmation' for EACH call batched into one HITL prompt (#2177)", () => {
    expect(statusForEntry({ kind: "combo", call: toolCallMsg("c1", "summarize_document") }, ["c1", "c2", "c3"])).toBe(
      "awaiting_confirmation",
    );
    expect(statusForEntry({ kind: "combo", call: toolCallMsg("c2", "summarize_document") }, ["c1", "c2", "c3"])).toBe(
      "awaiting_confirmation",
    );
  });

  it("returns 'pending' for a combo with no result yet when a DIFFERENT call is pending confirmation", () => {
    const call = toolCallMsg("c1", "search");
    expect(statusForEntry({ kind: "combo", call }, ["c-other"])).toBe("pending");
  });
});

// ── primaryTextForEntry ───────────────────────────────────────────────────────

describe("primaryTextForEntry", () => {
  it("returns thought title when set", () => {
    const m = thoughtMsg("long body", { title: "My Title" });
    expect(primaryTextForEntry({ kind: "solo", message: m })).toBe("My Title");
  });

  it("falls back to thought body when no title", () => {
    const m = thoughtMsg("body text");
    expect(primaryTextForEntry({ kind: "solo", message: m })).toBe("body text");
  });

  it("returns body text for non-thought solo entries", () => {
    const m = textMsg("some output", { channel: "plan" });
    expect(primaryTextForEntry({ kind: "solo", message: m })).toBe("some output");
  });

  it("returns empty string for combo with args — raw tool name and arguments are suppressed", () => {
    const call = toolCallMsg("c1", "search", { query: "vitest" });
    expect(primaryTextForEntry({ kind: "combo", call })).toBe("");
  });

  it("returns empty string for combo with no args", () => {
    const call = toolCallMsg("c1", "refresh", {});
    expect(primaryTextForEntry({ kind: "combo", call })).toBe("");
  });

  it("shows tool_use thought title (e.g. 'Calling tavily search')", () => {
    const m = thoughtMsg("", { title: "Calling tavily search", phase: "tool_use" });
    expect(primaryTextForEntry({ kind: "solo", message: m })).toBe("Calling tavily search");
  });

  it("shows title for non-tool_use thought phases", () => {
    const m = thoughtMsg("body", { title: "Planning step", phase: "planning" });
    expect(primaryTextForEntry({ kind: "solo", message: m })).toBe("Planning step");
  });
});

// ── secondaryTextForEntry ────────────────────────────────────────────────────

describe("secondaryTextForEntry", () => {
  it("returns conclusion for a completed thought", () => {
    const m = thoughtMsg("body", { conclusion: "All good" });
    expect(secondaryTextForEntry({ kind: "solo", message: m })).toBe("All good");
  });

  it("returns latency string for combo with result that has latency", () => {
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", "The answer is 42", true, 1500);
    expect(secondaryTextForEntry({ kind: "combo", call, result })).toBe("1.5s");
  });

  it("returns empty string when result has no latency", () => {
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", '{"raw":"json response"}');
    expect(secondaryTextForEntry({ kind: "combo", call, result })).toBe("");
  });

  it("does not expose raw result content", () => {
    const call = toolCallMsg("c1", "get_issue");
    const result = toolResultMsg("c1", '{"expand":"renderedFields,names,schema","summary":"Secret data"}');
    const text = secondaryTextForEntry({ kind: "combo", call, result });
    expect(text).not.toContain("renderedFields");
    expect(text).not.toContain("Secret");
    expect(text).not.toContain("{");
  });

  it("returns empty string for pending combo", () => {
    const call = toolCallMsg("c1", "search");
    expect(secondaryTextForEntry({ kind: "combo", call })).toBe("");
  });
});

// ── totalLatencyMs ────────────────────────────────────────────────────────────

describe("totalLatencyMs", () => {
  it("returns 0 for empty entries", () => {
    expect(totalLatencyMs([])).toBe(0);
  });

  it("sums latencies of all combo results", () => {
    const entries = [
      { kind: "combo" as const, call: toolCallMsg("c1", "a"), result: toolResultMsg("c1", "r1", true, 100) },
      { kind: "combo" as const, call: toolCallMsg("c2", "b"), result: toolResultMsg("c2", "r2", true, 250) },
    ];
    expect(totalLatencyMs(entries)).toBe(350);
  });

  it("ignores solo entries and pending combos", () => {
    const entries = [
      { kind: "solo" as const, message: thoughtMsg("thinking") },
      { kind: "combo" as const, call: toolCallMsg("c1", "search") },
    ];
    expect(totalLatencyMs(entries)).toBe(0);
  });
});

// ── restated reasoning ────────────────────────────────────────────────────────

/** The display text of each reasoning block of one turn, in order. */
function reasoningTexts(...blocks: (string | ChatMessage)[]) {
  const rows = traceRows(
    blocks.map((block) => ({ kind: "solo" as const, message: typeof block === "string" ? thoughtMsg(block) : block })),
  );
  return rows.map((row) => row.reasoningText);
}

describe("traceRows — restated reasoning", () => {
  it("leaves the first block untouched", () => {
    expect(reasoningTexts("Only block. Nothing before it.")).toEqual(["Only block. Nothing before it."]);
  });

  it("drops the sentences an earlier block already said", () => {
    const shared = "The user asked for a document. I identified it and summarised it.";
    expect(reasoningTexts(shared, `${shared} However, the tool is unavailable.`)).toEqual([
      shared,
      "However, the tool is unavailable.",
    ]);
  });

  // The shape seen in real conversations: the model restates its context at every
  // round, rephrased rather than verbatim, so a character-level match finds nothing.
  it("drops a rephrased restatement", () => {
    const first =
      "L'utilisateur demande de traduire deux pages du wiki en espagnol et en italien. Je dois les localiser.";
    const second =
      "L'utilisateur a demandé de traduire deux pages du wiki en espagnol et en italien. J'ai lu les deux pages.";
    expect(reasoningTexts(first, second)[1]).toBe("J'ai lu les deux pages.");
  });

  it("drops what any earlier block said, not only the previous one", () => {
    const texts = reasoningTexts(
      "The user wants a summary. I will list the files.",
      "Two PDF files were found.",
      "The user wants a summary. Two PDF files were found. Reading the first one now.",
    );
    expect(texts[2]).toBe("Reading the first one now.");
  });

  it("drops the list items an earlier block already listed", () => {
    const first = "I read both pages:\n- Activities / Spain\n- Activities / Italy";
    const second = "I read both pages:\n- Activities / Spain\n- Activities / Italy\n\nNow translating them.";
    expect(reasoningTexts(first, second)[1]).toBe("Now translating them.");
  });

  // The shape of a real session: the agent re-lists the user's instructions at
  // every round, verbatim, under an intro rephrased too far to match on its own.
  it("drops a repeated list together with its rephrased intro", () => {
    const tasks = "1. Lister les documents\n2. Résumer un document au hasard\n3. Générer un document Word";
    const first = `L'utilisateur me donne des instructions détaillées sur mon processus de travail :\n${tasks}\n\nJe commence.`;
    const second = `L'utilisateur m'a donné des instructions très précises sur la manière de procéder :\n${tasks}\n\nLe document est créé.`;
    expect(reasoningTexts(first, second)[1]).toBe("Le document est créé.");
  });

  // The real session: the rewording still shares two thirds of its words with the
  // first intro, and brings words of its own ("fourni", "suivre").
  it("drops a list whose intro was reworded with words of its own", () => {
    const tasks = "1. Lister les documents\n2. Résumer un document au hasard";
    const first = `L'utilisateur me donne des instructions détaillées sur mon processus de travail :\n${tasks}\n\nJe commence.`;
    const second = `L'utilisateur a fourni des instructions détaillées sur le processus à suivre :\n${tasks}\n\nJ'ai déjà listé.`;
    expect(reasoningTexts(first, second)[1]).toBe("J'ai déjà listé.");
  });

  it("keeps an intro whose list brings something new", () => {
    const first = "Voici le plan :\n1. Lister les documents";
    const second = "Voici ce qui reste à faire :\n1. Lister les documents\n2. Écrire le rapport";
    expect(reasoningTexts(first, second)[1]).toBe(
      "Voici ce qui reste à faire : 1. Lister les documents 2. Écrire le rapport",
    );
  });

  it("drops a repeated list even when one item was retouched", () => {
    const first =
      "L'utilisateur me demande de :\n1. Chercher dans les documents RAG (vector search)\n2. Lister les documents";
    const second =
      "L'utilisateur me demande de :\n1. Chercher dans les documents RAG\n2. Lister les documents\n\nJ'ai reçu la liste.";
    expect(reasoningTexts(first, second)[1]).toBe("J'ai reçu la liste.");
  });

  // One sentence reworded just below the threshold used to stop the trim, and
  // every verbatim sentence after it stayed on the row.
  it("does not let one reworded sentence shield the verbatim ones after it", () => {
    const tail =
      "Je dois localiser ces pages dans l'index du wiki. Je vais utiliser wiki_read_page pour les deux pages.";
    const first = `L'utilisateur demande de traduire en espagnol et en italien deux pages du wiki. ${tail}`;
    const second = `L'utilisateur demande de traduire deux pages du wiki en espagnol et en italien. ${tail} Les pages sont lues.`;
    expect(reasoningTexts(first, second)[1]).toBe("Les pages sont lues.");
  });

  // Near repeats are dropped only INSIDE a lead of real repeats: a trailing one
  // may be the only new fact of the block.
  it("keeps a near-repeated sentence that would end the lead", () => {
    const shared = "La page parente a été créée dans le wiki.";
    const texts = reasoningTexts(
      `${shared} Je dois maintenant publier la page Italie.`,
      `${shared} Je dois maintenant publier la page Espagne.`,
    );
    expect(texts[1]).toBe("Je dois maintenant publier la page Espagne.");
  });

  // Every recap item resembles an earlier one, but a lead of near repeats with
  // few real ones is progress told in new words, not a restatement.
  it("keeps a recap told in new words", () => {
    const first =
      "Je dois :\n- Lister les documents disponibles dans le chat\n- Résumer un document au hasard dans le corpus";
    const recap =
      "Bilan :\n- Documents disponibles dans le chat listés hier soir\n- Document au hasard dans le corpus résumé ce matin";
    const second = `- Lister les documents disponibles dans le chat\n\n${recap}\n\nSuite.`;
    expect(reasoningTexts(first, second)[1]).toBe(
      "Bilan : Documents disponibles dans le chat listés hier soir Document au hasard dans le corpus résumé ce matin Suite.",
    );
  });

  // Past eight meaningful words, a single swapped word stays above the overlap
  // threshold: only the word being new to the turn gives it away.
  it.each([
    [
      "The configuration file config.yaml sets the database url for the production environment here.",
      "The configuration file config.yaml sets the database url for the staging environment here.",
    ],
    [
      "Je dois maintenant publier dans le wiki de l'équipe la page consacrée à l'Italie.",
      "Je dois maintenant publier dans le wiki de l'équipe la page consacrée à l'Espagne.",
    ],
  ])("keeps a long sentence whose one swapped word is new to the turn", (first, second) => {
    expect(reasoningTexts(first, second)[1]).toBe(second);
  });

  it.each([
    [
      "a short word",
      "I will now send the quarterly report to the finance team in EU region.",
      "I will now send the quarterly report to the finance team in US region.",
    ],
    [
      "an intro close to an earlier one",
      "I need to check the staging deploy:\n- read the config\n- run the tests",
      "I need to check the production deploy:\n- read the config\n- run the tests",
    ],
  ])("keeps a block whose only change is %s", (_label, first, second) => {
    const rows = traceRows([first, second].map((text) => ({ kind: "solo" as const, message: thoughtMsg(text) })));
    expect(rows[1].restated).toBe(false);
    expect(rows[1].reasoningMarkdown).toBe(second);
  });

  // What a rephrasing changes without adding a fact must not count as a new word.
  it.each([
    [
      "an inflection",
      "L'utilisateur demande un document Word qui résume les bonnes pratiques de gestion de produit en entreprise.",
      "L'utilisateur demande un document Word résumant les bonnes pratiques de gestion de produit en entreprise.",
    ],
    [
      "a function word",
      "L'utilisateur demande une page d'accueil pour un site gouvernemental sur la santé et la protection civile.",
      "L'utilisateur a demandé une page d'accueil pour un site gouvernemental autour de la santé et de la protection civile.",
    ],
  ])("still drops a restatement that only changes %s", (_label, first, second) => {
    expect(reasoningTexts(first, `${second} Voici la suite.`)[1]).toBe("Voici la suite.");
  });

  it("keeps a near-repeated sentence between repeats", () => {
    const before = "La page parente a été créée dans le wiki.";
    const after = "Je vais utiliser wiki_propose_page pour cela.";
    const texts = reasoningTexts(
      `${before} Je dois maintenant publier la page Italie. ${after}`,
      `${before} Je dois maintenant publier la page Espagne. ${after}`,
    );
    expect(texts[1]).toBe(`Je dois maintenant publier la page Espagne. ${after}`);
  });

  it.each([
    ["before a repeated sentence", "Trois pages manquent encore :\nLa page parente a été créée dans le wiki."],
    ["before a repeated list", "Deux étapes restent bloquées :\n1. Lister les documents\n2. Résumer un document"],
  ])("keeps a new intro %s", (_label, second) => {
    const first =
      "Plan :\n1. Lister les documents\n2. Résumer un document\n\nLa page parente a été créée dans le wiki.";
    expect(reasoningTexts(first, second)[1]).not.toBe("");
    expect(reasoningTexts(first, second)[1]).toMatch(/^(Trois|Deux)/);
  });

  it("recognises a numbered item still streaming as a repeat", () => {
    const earlier = thoughtMsg("Plan :\n1. Lister les documents disponibles du corpus.");
    const streaming = thoughtMsg("Plan :\n2. Lister les documents disponibles du cor", { streaming_delta: true });
    const rows = traceRows([
      { kind: "solo", message: earlier },
      { kind: "solo", message: streaming },
    ]);
    expect(rows[1]).toMatchObject({ reasoningText: "", restated: false });
  });

  it("still drops a renumbered list item", () => {
    expect(
      reasoningTexts("1. Lister les documents disponibles", "2. Lister les documents disponibles\n\nEnsuite.")[1],
    ).toBe("Ensuite.");
  });

  it("only drops the leading run, never a sentence in the middle", () => {
    const texts = reasoningTexts("The user wants a summary.", "A new finding. The user wants a summary.");
    expect(texts[1]).toBe("A new finding. The user wants a summary.");
  });

  it("keeps a sentence that differs from an earlier one by a single noun", () => {
    const texts = reasoningTexts(
      "Je dois maintenant publier la page Italie.",
      "Je dois maintenant publier la page Espagne.",
    );
    expect(texts[1]).toBe("Je dois maintenant publier la page Espagne.");
  });

  it.each([
    ["a number", "Il reste 3 pages à traduire dans le wiki.", "Il reste 2 pages à traduire dans le wiki."],
    ["a negation", "The search returned relevant results.", "The search returned no relevant results."],
    ["a French negation", "La page parente existe dans le wiki.", "La page parente n'existe pas dans le wiki."],
  ])("keeps a sentence that changes %s", (_label, first, second) => {
    expect(reasoningTexts(first, second)[1]).toBe(second);
  });

  // Were a soft-wrapped line its own segment, its first half would match and
  // the row would open on "and then check the logs".
  it("does not treat a soft-wrapped line as a sentence end", () => {
    const text = "I will reread the configuration file\nand then check the logs.";
    expect(reasoningTexts("I will reread the configuration file", text)[1]).toBe(
      "I will reread the configuration file and then check the logs.",
    );
  });

  it("recomputes a block when an earlier block changes", () => {
    const later = thoughtMsg("The user wants a summary. Reading the files.");
    const rows = (first: string) =>
      traceRows([
        { kind: "solo", message: thoughtMsg(first) },
        { kind: "solo", message: later },
      ]);
    expect(rows("The user wants a summary.")[1].reasoningText).toBe("Reading the files.");
    expect(rows("Something unrelated.")[1].reasoningText).toBe("The user wants a summary. Reading the files.");
  });

  // A `.` is not a sentence end on its own. Were the block split after one of
  // these, the head alone would match the earlier block and the row would open
  // mid-sentence — so each case must come back untouched.
  it.each([
    ["an abbreviation before a capital", "See cf.", "See cf. Section 4 and the appendix."],
    ["a titled reference before a digit", "See Fig.", "See Fig. 2 and the appendix."],
    ["a numbered list marker", "1.", "1. Read the configuration file."],
    ["an ordinal before a digit", "Ranked No.", "Ranked No. 3 by score."],
    ["a person's title", "Escalated to Dr.", "Escalated to Dr. Martin and the on-call."],
  ])("does not cut inside %s", (_label, head, text) => {
    expect(reasoningTexts(head, text)[1]).toBe(text);
  });

  describe("reasoningMarkdown", () => {
    const markdownOf = (...blocks: string[]) =>
      traceRows(blocks.map((text) => ({ kind: "solo" as const, message: thoughtMsg(text) }))).map(
        (row) => row.reasoningMarkdown,
      );

    it("is the block's markdown untouched when nothing was dropped", () => {
      expect(markdownOf("**Plan** :\n- Lister les documents")).toEqual(["**Plan** :\n- Lister les documents"]);
    });

    // Cut between blocks, what follows keeps its markdown: the list stays a list.
    it("keeps the markdown of the blocks after the cut", () => {
      const first = "L'utilisateur veut un résumé.";
      const second = `${first}\n\nJe dois :\n- **Lister** les documents\n- Résumer le premier`;
      expect(markdownOf(first, second)[1]).toBe("Je dois :\n- **Lister** les documents\n- Résumer le premier");
    });

    it("flattens only the rest of a paragraph cut mid-way", () => {
      const first = "L'utilisateur veut un résumé.";
      const second = `${first} Je lis **le premier** fichier.\n\n- Ensuite, le second`;
      expect(markdownOf(first, second)[1]).toBe("Je lis le premier fichier.\n\n- Ensuite, le second");
    });

    it("keeps a code block that follows the cut", () => {
      const first = "L'utilisateur veut la requête.";
      const second = `${first}\n\n\`\`\`sql\nSELECT 1;\n\`\`\`\n\nJe l'exécute.`;
      expect(markdownOf(first, second)[1]).toBe("\`\`\`sql\nSELECT 1;\n\`\`\`\n\nJe l'exécute.");
    });

    // Code is compared like a sentence: new code stops the cut, repeated code goes.
    it("never drops a new code block, even between repeated sentences", () => {
      const first = "The user wants X. I will list files.";
      const second = "The user wants X.\n\n```sh\nls -la\n```\n\nI will list files.";
      expect(markdownOf(first, second)[1]).toBe("```sh\nls -la\n```\n\nI will list files.");
      expect(
        traceRows([first, second].map((text) => ({ kind: "solo" as const, message: thoughtMsg(text) })))[1].restated,
      ).toBe(false);
    });

    // The chain of thought flattens and never shows code, so a row whose only new
    // part is code would otherwise render empty.
    it("previews the first line of code when code is all a block adds", () => {
      const said = "I will read the config file.";
      const rows = traceRows(
        [said, `${said}\n\n\`\`\`yaml\nport: 8080\nhost: local\n\`\`\``].map((text) => ({
          kind: "solo" as const,
          message: thoughtMsg(text),
        })),
      );
      expect(rows[1]).toMatchObject({ reasoningText: "port: 8080", restated: false });
    });

    it("drops a code block the turn already showed", () => {
      const code = "```sh\nls -la\n```";
      expect(markdownOf(`Listing.\n\n${code}`, `Listing.\n\n${code}\n\nDone.`)[1]).toBe("Done.");
    });

    it("keeps a heading apart from the line below it", () => {
      const said = "The user wants the sales report for Q3.";
      // A heading the turn never showed stops the cut instead of vanishing with the line under it.
      expect(markdownOf(said, `## Plan\n${said}\n\nI will now query the database.`)[1]).toBe(
        `## Plan\n${said}\n\nI will now query the database.`,
      );
      // Glued to its heading, a repeated line fell under the overlap threshold and stayed.
      const heading = "Plan for the quarterly sales analysis.";
      expect(
        markdownOf(
          `${heading} ${said}`,
          `## Plan for the quarterly sales analysis\n${said}\n\nI will now query the database.`,
        )[1],
      ).toBe("I will now query the database.");
    });

    it("is empty for a block with nothing new", () => {
      expect(markdownOf("Même chose.", "Même chose.")[1]).toBe("");
    });
  });

  it("marks a block with nothing new as restated", () => {
    const rows = traceRows([
      { kind: "solo", message: thoughtMsg("The user wants a summary. I will list the files.") },
      { kind: "solo", message: thoughtMsg("The user wants a summary. I will list the files.") },
    ]);
    expect(rows.map((row) => row.restated)).toEqual([false, true]);
    expect(rows[1].reasoningText).toBe("");
  });

  // Still streaming, the block may yet add something: it shows nothing rather
  // than a restatement label, and its unfinished sentence does not flash in.
  it("does not call a streaming block restated, nor show its restated tail", () => {
    const earlier = thoughtMsg("The user asked for a translation of two pages.");
    const streaming = thoughtMsg("The user asked for a transl", { streaming_delta: true });
    const rows = traceRows([
      { kind: "solo", message: earlier },
      { kind: "solo", message: streaming },
    ]);
    expect(rows[1]).toMatchObject({ reasoningText: "", restated: false });
  });
});

// ── traceRows ─────────────────────────────────────────────────────────────────

describe("traceRows", () => {
  it("returns no rows for an empty trace", () => {
    expect(traceRows([])).toEqual([]);
  });

  // The flattened preview is cached on the message object. That is only sound
  // because a streaming block arrives as a NEW object each delta (`upsertOne`
  // rebuilds it rather than mutating in place) — if that ever changes, a live
  // reasoning row would freeze at its first token.
  it("reflects a growing block, which arrives as a new message object", () => {
    const first = thoughtMsg("I will search", { phase: "planning" });
    const grown = thoughtMsg("I will search the corpus", { phase: "planning" });
    expect(traceRows([{ kind: "solo", message: first }])[0].reasoningText).toBe("I will search");
    expect(traceRows([{ kind: "solo", message: grown }])[0].reasoningText).toBe("I will search the corpus");
  });

  it("tags reasoning channels as the reasoning lane", () => {
    const planning = thoughtMsg("thinking", { phase: "planning" });
    const plan = msg({ channel: "plan", parts: [{ type: "text", text: "step 1" }] });
    const observation = msg({ channel: "observation", parts: [{ type: "text", text: "noted" }] });
    const rows = traceRows([
      { kind: "solo", message: planning },
      { kind: "solo", message: plan },
      { kind: "solo", message: observation },
    ]);
    expect(rows.map((r) => r.lane)).toEqual(["reasoning", "reasoning", "reasoning"]);
    expect(rows.every((r) => r.index === null)).toBe(true);
  });

  it("numbers tool steps 1-based in arrival order", () => {
    const entries = [
      {
        kind: "combo" as const,
        call: toolCallMsg("c1", "query_tabular_documents"),
        result: toolResultMsg("c1", "{}", true, 100),
      },
      {
        kind: "combo" as const,
        call: toolCallMsg("c2", "query_tabular_documents"),
        result: toolResultMsg("c2", "{}", true, 200),
      },
    ];
    expect(traceRows(entries).map((r) => r.index)).toEqual([1, 2]);
  });

  it("keeps reasoning out of the step numbering", () => {
    const planning = thoughtMsg("thinking", { phase: "planning" });
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", "found", true, 50);
    const rows = traceRows(groupTraceEntries([planning, call, result]));
    expect(rows.map((r) => [r.lane, r.index])).toEqual([
      ["reasoning", null],
      ["step", 1],
    ]);
  });

  it("sequences notes and errors with the steps but leaves them unnumbered", () => {
    const call = toolCallMsg("c1", "search");
    const result = toolResultMsg("c1", "found", true, 50);
    const failure = msg({ channel: "error", parts: [{ type: "text", text: "boom" }] });
    const rows = traceRows(groupTraceEntries([call, result, failure]));
    expect(rows.map((r) => [r.lane, r.index])).toEqual([
      ["step", 1],
      ["step", null],
    ]);
  });

  // The whole point of the rewrite: a turn that reasoned, called a tool,
  // reasoned again and called another must render in that order — not as every
  // thought hoisted above every tool, which is an order that never happened.
  it("interleaves reasoning and tool steps in arrival order", () => {
    const rows = traceRows(
      groupTraceEntries([
        thoughtMsg("first", { phase: "planning" }),
        toolCallMsg("c1", "search"),
        toolResultMsg("c1", "found", true, 50),
        thoughtMsg("second", { phase: "reflection" }),
        toolCallMsg("c2", "query_tabular_documents"),
        toolResultMsg("c2", "rows", true, 20),
      ]),
    );
    expect(rows.map((r) => [r.lane, r.index])).toEqual([
      ["reasoning", null],
      ["step", 1],
      ["reasoning", null],
      ["step", 2],
    ]);
  });

  it("leaves step rows without reasoning text", () => {
    const rows = traceRows(groupTraceEntries([toolCallMsg("c1", "search"), toolResultMsg("c1", "ok", true, 10)]));
    expect(rows[0].reasoningText).toBeNull();
  });
});

// ── traceSummary ──────────────────────────────────────────────────────────────

describe("traceSummary", () => {
  it("reports nothing for an empty trace", () => {
    expect(traceSummary([])).toEqual({
      reasoningMs: null,
      toolCount: 0,
      toolMs: 0,
      running: false,
      awaitingConfirmation: false,
    });
  });

  // The runtime now closes the model-native block at every tool round, so the
  // blocks are disjoint stretches of thinking. A max would report only the
  // longest one and silently drop the rest.
  it("sums the reasoning durations across the turn's blocks", () => {
    const first = thoughtMsg("first", { phase: "planning", duration_ms: 16400 });
    const second = thoughtMsg("second", { phase: "reflection", duration_ms: 1200 });
    expect(
      traceSummary([
        { kind: "solo", message: first },
        { kind: "solo", message: second },
      ]).reasoningMs,
    ).toBe(17600);
  });

  it("ignores blocks that reported no duration rather than counting them as zero", () => {
    const timed = thoughtMsg("timed", { phase: "planning", duration_ms: 900 });
    const untimed = thoughtMsg("untimed", { phase: "reflection" });
    expect(
      traceSummary([
        { kind: "solo", message: timed },
        { kind: "solo", message: untimed },
      ]).reasoningMs,
    ).toBe(900);
    expect(traceSummary([{ kind: "solo", message: untimed }]).reasoningMs).toBeNull();
  });

  it("counts tools and sums their latency separately from the reasoning duration", () => {
    const reasoning = thoughtMsg("thinking", { phase: "planning", duration_ms: 16400 });
    const entries = [
      { kind: "solo" as const, message: reasoning },
      { kind: "combo" as const, call: toolCallMsg("c1", "a"), result: toolResultMsg("c1", "r", true, 148) },
      { kind: "combo" as const, call: toolCallMsg("c2", "b"), result: toolResultMsg("c2", "r", true, 140) },
    ];
    expect(traceSummary(entries)).toEqual({
      reasoningMs: 16400,
      toolCount: 2,
      toolMs: 288,
      running: false,
      awaitingConfirmation: false,
    });
  });

  it("is running while a thought still streams", () => {
    const streaming = thoughtMsg("partial…", { streaming_delta: true });
    expect(traceSummary([{ kind: "solo", message: streaming }]).running).toBe(true);
  });

  it("is running while a tool call awaits its result", () => {
    expect(traceSummary([{ kind: "combo", call: toolCallMsg("c1", "search") }]).running).toBe(true);
  });

  it("is running, and awaitingConfirmation, while a tool call is gated behind an unanswered HITL prompt", () => {
    const entries = [{ kind: "combo" as const, call: toolCallMsg("c1", "summarize_document") }];
    expect(traceSummary(entries, ["c1"])).toEqual({
      reasoningMs: null,
      toolCount: 1,
      toolMs: 0,
      running: true,
      awaitingConfirmation: true,
    });
  });

  it("is awaitingConfirmation for a batch of several calls gated by ONE combined HITL prompt (#2177)", () => {
    const entries = [
      { kind: "combo" as const, call: toolCallMsg("c1", "summarize_document") },
      { kind: "combo" as const, call: toolCallMsg("c2", "summarize_document") },
      { kind: "combo" as const, call: toolCallMsg("c3", "summarize_document") },
    ];
    const summary = traceSummary(entries, ["c1", "c2", "c3"]);
    expect(summary.awaitingConfirmation).toBe(true);
    expect(summary.running).toBe(true);
    expect(summary.toolCount).toBe(3);
  });

  it("does not mark awaitingConfirmation for an unrelated pending call_id", () => {
    const entries = [{ kind: "combo" as const, call: toolCallMsg("c1", "summarize_document") }];
    expect(traceSummary(entries, ["c-other"]).awaitingConfirmation).toBe(false);
  });
});

// ── toolDiscriminator ─────────────────────────────────────────────────────────

describe("toolDiscriminator", () => {
  it("summarizes only validated tabular results and flags partial searches", () => {
    const document = {
      document_uid: "uid-1",
      document_name: "Sales.csv",
      kind: "csv",
      tables: [{ query_alias: "d_private", row_count: 12 }],
    };
    const list = {
      kind: "combo" as const,
      call: toolCallMsg("c1", "mcp__knowledge_flow__list_tabular_documents"),
      result: toolResultMsg("c1", JSON.stringify([document])),
    };
    expect(toolDiscriminator(list)).toEqual({ kind: "documents", count: 1 });
    expect(entryLabel(list, (key) => key)).toBe("rework.chatTrace.toolLabels.mcp.tabular.documents");

    const schemas = {
      kind: "combo" as const,
      call: toolCallMsg("c2", "get_tabular_documents_schemas"),
      result: toolResultMsg("c2", JSON.stringify([{ ...document, tables: [{ ...document.tables[0], columns: [] }] }])),
    };
    expect(toolDiscriminator(schemas)).toEqual({ kind: "tables", count: 1 });

    const search = {
      kind: "combo" as const,
      call: toolCallMsg("c3", "search_tabular_values"),
      result: toolResultMsg(
        "c3",
        JSON.stringify({
          keyword: "Acme",
          normalized_keyword: "acme",
          matches: [],
          tables_truncated: true,
          searched_dataset_uids: ["uid-1"],
        }),
      ),
    };
    expect(toolDiscriminator(search)).toEqual({ kind: "matches", count: 0, partial: true });

    const malformed = {
      ...list,
      result: toolResultMsg("c1", JSON.stringify({ sql_query: "SELECT secret", rows: [{ secret: "private" }] })),
    };
    expect(toolDiscriminator(malformed)).toBeNull();
    expect(toolDiscriminator({ ...list, result: toolResultMsg("c1", JSON.stringify([document]), false) })).toBeNull();
  });

  it("reports the row count of a SQL result", () => {
    const result = toolResultMsg("c1", JSON.stringify({ sql_query: "SELECT 1", rows: [{ a: 1 }, { a: 2 }] }));
    expect(toolDiscriminator({ kind: "combo", call: toolCallMsg("c1", "query_tabular_documents"), result })).toEqual({
      kind: "rows",
      count: 2,
    });
  });

  it("reports the hit count of a RAG result", () => {
    const result = toolResultMsg("c1", JSON.stringify({ query: "cars", hits: [{}, {}, {}] }));
    expect(toolDiscriminator({ kind: "combo", call: toolCallMsg("c1", "search"), result })).toEqual({
      kind: "sources",
      count: 3,
    });
  });

  it("reports 0 rows for an empty SQL result instead of going bare", () => {
    const result = toolResultMsg("c1", JSON.stringify({ sql_query: "SELECT 1", rows: [] }));
    expect(toolDiscriminator({ kind: "combo", call: toolCallMsg("c1", "query_tabular_documents"), result })).toEqual({
      kind: "rows",
      count: 0,
    });
  });

  it("does not report a row count for a failed SQL result", () => {
    const result = toolResultMsg("c1", JSON.stringify({ sql_query: "SELECT 1", rows: [], error: "syntax error" }));
    expect(toolDiscriminator({ kind: "combo", call: toolCallMsg("c1", "query_tabular_documents"), result })).toBeNull();
  });

  it("does not claim 0 rows when a successful query result has an unreadable shape", () => {
    const opaque = toolResultMsg("c1", "Tool error: binder error on column CA");
    expect(
      toolDiscriminator({
        kind: "combo",
        call: toolCallMsg("c1", "mcp__knowledge_flow__query_tabular_documents"),
        result: opaque,
      }),
    ).toBeNull();
  });

  it("returns null for unrecognized, pending, failed and solo entries", () => {
    const opaque = toolResultMsg("c1", "plain text");
    expect(toolDiscriminator({ kind: "combo", call: toolCallMsg("c1", "x"), result: opaque })).toBeNull();
    expect(toolDiscriminator({ kind: "combo", call: toolCallMsg("c1", "x") })).toBeNull();
    const failed = toolResultMsg("c1", JSON.stringify({ sql_query: "SELECT 1", rows: [{ a: 1 }] }), false);
    expect(toolDiscriminator({ kind: "combo", call: toolCallMsg("c1", "x"), result: failed })).toBeNull();
    expect(toolDiscriminator({ kind: "solo", message: thoughtMsg("thinking") })).toBeNull();
  });
});

describe("asFailedSqlQueryResult", () => {
  it("pairs a failed query_tabular_documents with its submitted SQL and engine error", () => {
    const entry = {
      kind: "combo" as const,
      call: toolCallMsg("c1", "mcp__knowledge_flow__query_tabular_documents", {
        sql: "SELECT amount_typo FROM d_sales",
      }),
      result: toolResultMsg(
        "c1",
        'Binder Error: Referenced column "amount_typo" not found in FROM clause!\n' +
          'Candidate bindings: "amount"\n\n' +
          "LINE 1: SELECT amount_typo FROM d_sales\n" +
          "                       ^",
        false,
        undefined,
        { code: "invalid_arguments", status: 400 },
      ),
    };

    expect(asFailedSqlQueryResult(entry)).toEqual({
      sql_query: "SELECT amount_typo FROM d_sales",
      rows: [],
      error: 'Referenced column "amount_typo" not found in FROM clause!',
    });
  });

  it("never opens the curated SQL view for a successful or unrelated tool", () => {
    const successful = {
      kind: "combo" as const,
      call: toolCallMsg("c1", "query_tabular_documents", { sql: "SELECT 1" }),
      result: toolResultMsg("c1", "opaque", true),
    };
    const unrelated = {
      kind: "combo" as const,
      call: toolCallMsg("c2", "other_tool", { sql: "SELECT secret" }),
      result: toolResultMsg("c2", "provider error", false),
    };

    const otherCode = {
      kind: "combo" as const,
      call: toolCallMsg("c3", "query_tabular_documents", { sql: "SELECT 1" }),
      result: toolResultMsg("c3", "Binder Error: looks like SQL", false, undefined, {
        code: "service_error",
        status: 500,
      }),
    };

    expect(asFailedSqlQueryResult(successful)).toBeNull();
    expect(asFailedSqlQueryResult(unrelated)).toBeNull();
    // The SQL view follows the failure code, never an SQL-looking text.
    expect(asFailedSqlQueryResult(otherCode)).toBeNull();
  });
});

// ── humanizeToolName ──────────────────────────────────────────────────────────

describe("humanizeToolName", () => {
  it("handles MCP web_search → 'Searching the web'", () => {
    expect(humanizeToolName("mcp__tavily__web_search")).toBe("Searching the web");
  });

  it("handles bare web_search (no mcp prefix)", () => {
    expect(humanizeToolName("web_search")).toBe("Searching the web");
  });

  it("handles MCP verb-first with provider: search_issues → 'Searching GitHub issues'", () => {
    expect(humanizeToolName("mcp__github__search_issues")).toBe("Searching GitHub issues");
  });

  it("handles MCP create with provider: create_ticket → 'Creating Jira ticket'", () => {
    expect(humanizeToolName("mcp__jira__create_ticket")).toBe("Creating Jira ticket");
  });

  it("strips trailing numeric suffix before humanizing", () => {
    expect(humanizeToolName("mcp__jira__create_ticket_3")).toBe("Creating Jira ticket");
    expect(humanizeToolName("search_2")).toBe("Searching");
  });

  it("falls back to title-cased words for unknown tools without verbs", () => {
    expect(humanizeToolName("my_custom_tool")).toBe("My Custom Tool");
  });

  it("strips numeric suffix on unknown tools", () => {
    expect(humanizeToolName("my_custom_tool_3")).toBe("My Custom Tool");
  });

  it("handles single-word verb tools", () => {
    expect(humanizeToolName("search")).toBe("Searching");
    expect(humanizeToolName("create")).toBe("Creating");
  });

  it("handles tavily-search (raw name from tavily-mcp v0.2.x)", () => {
    expect(humanizeToolName("tavily-search")).toBe("Searching the web");
  });

  it("returns 'Tool' for empty string", () => {
    expect(humanizeToolName("")).toBe("Tool");
  });

  it("handles verb-at-end pattern (code_search)", () => {
    const result = humanizeToolName("code_search");
    expect(result).toContain("Searching");
    expect(result.toLowerCase()).toContain("code");
  });

  it("includes provider label for non-web MCP tools with no verb object", () => {
    expect(humanizeToolName("mcp__github__search")).toBe("Searching GitHub");
  });

  it("handles the ppt_filler capability tool (fill_ppt_template)", () => {
    expect(humanizeToolName("fill_ppt_template")).toBe("Generating the PowerPoint");
  });

  it("handles the writable_document capability tool (write_document)", () => {
    expect(humanizeToolName("write_document")).toBe("Writing document");
  });
});

// ── parseToolResultContent / asSqlQueryResult / asRagSearchResult ───────────

describe("parseToolResultContent", () => {
  it("parses valid JSON object content", () => {
    const result = toolResultMsg("c1", '{"foo":"bar"}');
    expect(parseToolResultContent(result)).toEqual({ foo: "bar" });
  });

  it("returns null for non-JSON content", () => {
    const result = toolResultMsg("c1", "plain text answer");
    expect(parseToolResultContent(result)).toBeNull();
  });

  it("returns null for JSON arrays (not an object)", () => {
    const result = toolResultMsg("c1", "[1,2,3]");
    expect(parseToolResultContent(result)).toBeNull();
  });
});

describe("asSqlQueryResult", () => {
  it("recognizes a RawSQLResponse-shaped object", () => {
    const data = { sql_query: "SELECT * FROM ships", rows: [{ id: 1 }], error: null };
    expect(asSqlQueryResult(data)).toEqual(data);
  });

  it("removes DuckDB diagnostic context from a legacy JSON error", () => {
    const data = {
      sql_query: "SELECT missing FROM d_sales",
      rows: [],
      error: 'Binder Error: Referenced column "missing" not found\nCandidate bindings: "amount"\n\nLINE 1: SELECT...',
    };

    expect(asSqlQueryResult(data)?.error).toBe('Referenced column "missing" not found');
  });

  it("returns null when sql_query is missing", () => {
    expect(asSqlQueryResult({ rows: [] })).toBeNull();
  });

  it("returns null when rows is not an array", () => {
    expect(asSqlQueryResult({ sql_query: "SELECT 1", rows: "not an array" })).toBeNull();
  });

  it("returns null for null input", () => {
    expect(asSqlQueryResult(null)).toBeNull();
  });
});

describe("asRagSearchResult", () => {
  it("recognizes a {query, hits} shaped object", () => {
    const data = { query: "how many ships", hits: [{ uid: "u1", title: "t", content: "c", score: 0.9 }] };
    expect(asRagSearchResult(data)).toEqual(data);
  });

  it("returns null when query is missing", () => {
    expect(asRagSearchResult({ hits: [] })).toBeNull();
  });

  it("returns null when hits is not an array", () => {
    expect(asRagSearchResult({ query: "q", hits: "not an array" })).toBeNull();
  });

  it("returns null for null input", () => {
    expect(asRagSearchResult(null)).toBeNull();
  });

  it("does not misclassify a SQL result as a RAG result", () => {
    const sqlData = { sql_query: "SELECT 1", rows: [] };
    expect(asRagSearchResult(sqlData)).toBeNull();
  });
});

describe("isSummarizeDocumentTool / isDocumentTreeTool", () => {
  it("recognizes the exact first-party tool names only", () => {
    expect(isSummarizeDocumentTool("summarize_document")).toBe(true);
    expect(isSummarizeDocumentTool("list_document_tree")).toBe(false);
    expect(isSummarizeDocumentTool("mcp__tavily__web_search")).toBe(false);

    expect(isDocumentTreeTool("list_document_tree")).toBe(true);
    expect(isDocumentTreeTool("summarize_document")).toBe(false);
  });
});

describe("stripDocumentUids", () => {
  it("removes a bracketed uid after a document name", () => {
    expect(stripDocumentUids("report.pdf [doc-abc123] (2026-01-01)")).toBe("report.pdf (2026-01-01)");
  });

  it("strips uids on every line of a multi-line tree", () => {
    const tree = ["Sales", "  report.pdf [doc-1] (2026-01-01)", "  HR", "    notes.docx [doc-2] (2026-02-02)"].join(
      "\n",
    );
    expect(stripDocumentUids(tree)).toBe(
      ["Sales", "  report.pdf (2026-01-01)", "  HR", "    notes.docx (2026-02-02)"].join("\n"),
    );
  });

  it("leaves text with no bracketed uid unchanged", () => {
    expect(stripDocumentUids("Sales\n  HR")).toBe("Sales\n  HR");
  });

  it("strips folder tag ids rendered as [folder:tag-id] (issue #2244)", () => {
    const tree = ["docs [folder:8e0927eb-3650-4696-a21c-47e78d48f54f]/", "  report.pdf [doc-1] (2026-01-01)"].join(
      "\n",
    );
    expect(stripDocumentUids(tree)).toBe(["docs/", "  report.pdf (2026-01-01)"].join("\n"));
  });
});

// ── groupTraceEntries — deduplication ────────────────────────────────────────

describe("groupTraceEntries deduplication", () => {
  it("collapses duplicate tool_call messages with the same call_id into one row", () => {
    const call1 = toolCallMsg("c1", "search");
    const call1dup = toolCallMsg("c1", "search"); // same call_id, duplicate
    const result = toolResultMsg("c1", "found it");
    const entries = groupTraceEntries([call1, call1dup, result]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "combo", call: call1, result });
  });

  it("preserves args and result on the surviving combo entry", () => {
    const call = toolCallMsg("c1", "mcp__tavily__web_search", { query: "hello" });
    const callDup = toolCallMsg("c1", "mcp__tavily__web_search", { query: "hello" });
    const result = toolResultMsg("c1", "some result");
    const entries = groupTraceEntries([call, callDup, result]);
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe("combo");
    if (entries[0].kind === "combo") {
      expect(entries[0].result).toBe(result);
    }
  });

  it("does not collapse tool_calls with different call_ids", () => {
    const call1 = toolCallMsg("c1", "search");
    const call2 = toolCallMsg("c2", "search");
    const entries = groupTraceEntries([call1, call2]);
    expect(entries).toHaveLength(2);
  });
});

describe("native web research trace rows", () => {
  it("labels the step, shows its query or URL, and counts the sources found", () => {
    const search = {
      kind: "combo" as const,
      call: toolCallMsg("w1", "web_search", { query: "fred agents" }),
      result: toolResultMsg("w1", JSON.stringify({ results: [{ url: "https://a.org" }, { url: "https://b.org" }] })),
    };
    expect(entryLabel(search, (key) => key)).toBe("rework.chatTrace.toolLabels.capabilities.webResearch.webSearch");
    expect(primaryTextForEntry(search)).toBe("fred agents");
    expect(toolDiscriminator(search)).toEqual({ kind: "sources", count: 2 });

    const fetch = {
      kind: "combo" as const,
      call: toolCallMsg("w2", "fetch_url", { url: "https://www.python.org/" }),
      result: toolResultMsg("w2", JSON.stringify({ error_code: "timed_out" }), false),
    };
    expect(primaryTextForEntry(fetch)).toBe("https://www.python.org/");
    expect(toolDiscriminator(fetch)).toBeNull();
  });
});

it("redacts historical tag ids and document ids without losing bracketed names", () => {
  expect(stripDocumentUids("Sales [draft] [old-tag]/\n  Report [draft].pdf [old-document] (uploaded 2026-01-01)")).toBe(
    "Sales [draft]/\n  Report [draft].pdf (uploaded 2026-01-01)",
  );
});

describe("skill load history", () => {
  it.each([
    ["fr", fr, "Skill partiellement chargé"],
    ["en", en, "Skill partially loaded"],
  ] as const)("discloses partial persisted reads in %s", async (language, resources, label) => {
    const locale = i18next.createInstance();
    await locale.init({ lng: language, resources: { [language]: { translation: resources } } });
    const step = msg({
      role: "system",
      channel: "system_note",
      metadata: {
        extras: {
          skill_load: {
            skill_id: "graph",
            space_id: "local",
            space_name: "",
            name: "graph",
            origin: "agent",
            load_id: "read",
            child: true,
            partial: true,
          },
        },
      },
    });
    const [entry] = groupTraceEntries([JSON.parse(JSON.stringify(step))]);
    expect(skillLoadOf(step)).toMatchObject({ partial: true, child: true });
    expect(entryLabel(entry, (key) => locale.t(key))).toBe(label);
  });

  it.each(["user", "agent"] as const)("retains compact %s attribution and hides successful body traces", (origin) => {
    const step = msg({
      role: "system",
      channel: "system_note",
      metadata: {
        extras: {
          skill_load: {
            skill_id: "meeting-minutes",
            space_id: "local",
            space_name: "",
            name: "meeting-minutes",
            origin,
            load_id: "load",
            child: false,
          },
        },
      },
    });
    const rows = groupTraceEntries([
      toolCallMsg("load", "load_skill", { name: "meeting-minutes" }),
      step,
      toolResultMsg("load", "PRIVATE BODY"),
      step,
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("solo");
    expect(skillLoadOf(step)).toMatchObject({ name: "meeting-minutes", origin, child: false });
    expect(entryLabel(rows[0], (key) => key)).toBe("chatbot.skills.loaded");
    expect(traceRows(rows).map((row) => row.index)).toEqual([1]);
  });
  it("retains child identity and leaves failed loads inspectable", () => {
    const step = msg({
      role: "system",
      channel: "system_note",
      metadata: {
        extras: {
          skill_load: {
            skill_id: "meeting-minutes",
            space_id: "local",
            space_name: "",
            name: "meeting-minutes",
            origin: "agent",
            load_id: "child:load",
            child: true,
            child_id: "child",
          },
        },
      },
    });
    expect(skillLoadOf(step)?.child).toBe(true);
    const rows = groupTraceEntries([
      step,
      toolCallMsg("failed", "load_skill"),
      toolResultMsg("failed", "Unavailable", false),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[1].kind).toBe("combo");
    expect(traceRows(rows).map((row) => row.index)).toEqual([1, 2]);
  });
});

describe("skill file read preview", () => {
  it("opens only a successful canonical read and preserves the exact returned text", () => {
    const call = toolCallMsg("ref", "read_skill_file", { skill_id: "meeting-minutes", path: "references/model.md" });
    const result = toolResultMsg("ref", "## Archived model\n**Exact** text");
    const [entry] = groupTraceEntries([call, result]);
    expect(skillFileReadOf(entry)).toEqual({
      name: "meeting-minutes",
      path: "references/model.md",
      content: "## Archived model\n**Exact** text",
    });
    expect(entryLabel(entry, (key) => key)).toBe("rework.chatTrace.toolLabels.platform.readSkillFile");
    expect(primaryTextForEntry(entry)).toBe("references/model.md");
    expect(skillFileReadOf(groupTraceEntries([call])[0])).toBeNull();
    expect(skillFileReadOf(groupTraceEntries([call, toolResultMsg("ref", "failed", false)])[0])).toBeNull();
    expect(
      skillFileReadOf(
        groupTraceEntries([
          toolCallMsg("ref", "custom_read_skill_file", { skill_id: "meeting-minutes", path: "model.md" }),
          result,
        ])[0],
      ),
    ).toBeNull();
  });
});

describe("native Deep skill reference preview", () => {
  it("uses the returned paginated excerpt and localized file label", () => {
    const call = toolCallMsg("native-ref", "read_file", {
      file_path: "/skills/meeting-minutes/references/model.md",
      offset: 1,
      limit: 1,
    });
    const content = "File: /skills/meeting-minutes/references/model.md\n2: **Exact window**";
    const [entry] = groupTraceEntries([call, toolResultMsg("native-ref", content)]);
    expect(skillFileReadOf(entry)).toEqual({
      name: "meeting-minutes",
      path: "references/model.md",
      content,
      excerpt: true,
    });
    expect(entryLabel(entry, (key) => key)).toBe("rework.chatTrace.toolLabels.platform.readSkillFile");
    expect(primaryTextForEntry(entry)).toBe("references/model.md");
    expect(skillFileReadOf(groupTraceEntries([call])[0])).toBeNull();
    expect(skillFileReadOf(groupTraceEntries([call, toolResultMsg("native-ref", "failed", false)])[0])).toBeNull();
  });
  it.each([
    "/ordinary.md",
    "/skills/meeting-minutes/SKILL.md",
    "/skills/meeting-minutes/../secret.md",
    "/skills/meeting-minutes/a\\secret.md",
    "/skills/meeting-minutes/a\u0000.md",
  ])("rejects non-reference paths: %s", (file_path) => {
    const [entry] = groupTraceEntries([toolCallMsg("ref", "read_file", { file_path }), toolResultMsg("ref", "text")]);
    expect(skillFileReadOf(entry)).toBeNull();
  });
});

it.each(["/skills/meeting-minutes/references//model.md", "skills/meeting-minutes/./references/model.md"])(
  "previews native paths normalized by the backend: %s",
  (file_path) => {
    const [entry] = groupTraceEntries([toolCallMsg("ref", "read_file", { file_path }), toolResultMsg("ref", "exact")]);
    expect(skillFileReadOf(entry)).toEqual({
      name: "meeting-minutes",
      path: "references/model.md",
      content: "exact",
      excerpt: true,
    });
  },
);

describe("read_document names its target from earlier authorized results", () => {
  const DOC = "75742dda-0000-4000-8000-000000000001";
  const FOLDER = "052a0000-0000-4000-8000-000000000002";
  const tree = [
    JSON.stringify({ folder: "Research" }),
    "  " + JSON.stringify({ folder: "public-tender", folder_id: FOLDER }),
    "    " +
      JSON.stringify({
        uid: DOC,
        name: "01-consultation-overview.md",
        mime: "text/markdown",
        added_to_kb: "2026-11-18T09:00:00Z",
      }),
  ].join("\n");
  const listing = [toolCallMsg("tree", "list_document_tree"), toolResultMsg("tree", tree)];
  const reading = (uid: string) =>
    groupTraceEntries([
      ...listing,
      toolCallMsg("read", "read_document", { document_uid: uid }),
      toolResultMsg("read", "Text"),
    ]);
  const english = i18next.createInstance();
  beforeAll(async () => {
    await english.init({ lng: "en", resources: { en: { translation: en } } });
  });
  const translate = (key: string, values?: Record<string, unknown>) => english.t(key, values);

  it("resolves documents and folders from the tree, without exposing the id", () => {
    const entries = reading(DOC);
    expect(resolveTraceDocument(entries, DOC, "read")).toEqual({
      kind: "document",
      name: "01-consultation-overview.md",
      folder: "Research/public-tender",
    });
    expect(resolveTraceDocument(entries, FOLDER, "read")).toEqual({
      kind: "folder",
      name: "public-tender",
      folder: "Research",
    });
    expect(resolveTraceDocument(entries, DOC, "tree")).toBeNull();
    expect(entryLabel(entries[1], translate, entries)).toBe("Reading 01-consultation-overview.md");
    const folder = reading(FOLDER);
    expect(entryLabel(folder[1], translate, folder)).toBe("Reading the folder public-tender");
  });

  it("names read_image through canonical message references and reuses the document detail projection", () => {
    const call = toolCallMsg("read", "read_image", { document_uid: DOC });
    const entries = groupTraceEntries([call, toolResultMsg("read", "Inspected")]);
    const reference = { document_id: DOC, content_id: "content", name: "diagram.png", mime: "image/png" };
    const user = msg({
      session_id: call.session_id,
      exchange_id: call.exchange_id,
      timestamp: call.timestamp,
      rank: call.rank - 1,
      role: "user",
      metadata: { extras: { attachments: [reference] } },
    });
    expect(entries[0].kind === "combo" && readDocumentTarget(entries[0], entries, [user])).toMatchObject({
      name: "diagram.png",
    });
    expect(entryLabel(entries[0], translate)).toBe("Inspecting an image");
    user.metadata!.extras!.attachments = [{ ...reference, document_id: null }];
    expect(resolveTraceDocument(entries, DOC, "read", [user])).toBeNull();
  });

  it("keeps an unavailable fork image name and never falls back to the source arguments", () => {
    const result = toolResultMsg("read", "Inspected");
    result.metadata = {
      extras: { image_reference: { document_id: null, content_id: null, name: "retained.png", mime: "image/png" } },
    };
    const entries = groupTraceEntries([...listing, toolCallMsg("read", "read_image", { document_uid: DOC }), result]);
    const entry = entries[1];
    expect(entry.kind === "combo" && readDocumentTarget(entry, entries)).toEqual({
      kind: "document",
      name: "retained.png",
      folder: null,
    });
    result.metadata.extras!.image_reference = null;
    expect(entry.kind === "combo" && readDocumentTarget(entry, entries)).toBeNull();
  });

  it("keeps the generic label when the id was never listed", () => {
    const entries = reading("unknown-uid");
    expect(entries[1].kind === "combo" && readDocumentTarget(entries[1], entries)).toBeNull();
    expect(entryLabel(entries[1], translate, entries)).toBe("Reading a document");
    expect(entryLabel(entries[1], translate)).toBe("Reading a document");
  });

  it("resolves search hits and tabular listings, the nearest earlier result winning", () => {
    const hits = {
      query: "tender",
      hits: [{ uid: DOC, title: "Consultation overview", file_name: "Consultation.pdf", content: "x", score: 1 }],
    };
    const tabular = [{ document_uid: DOC, document_name: "Budget.xlsx", kind: "spreadsheet", tables: [] }];
    const entries = groupTraceEntries([
      ...listing,
      toolCallMsg("search", "search_documents"),
      toolResultMsg("search", JSON.stringify(hits)),
      toolCallMsg("read-1", "read_document", { document_uid: DOC }),
      toolCallMsg("tabular", "list_tabular_documents"),
      toolResultMsg("tabular", JSON.stringify(tabular)),
      toolCallMsg("read-2", "read_document", { document_uid: DOC }),
    ]);
    expect(resolveTraceDocument(entries, DOC, "read-1")?.name).toBe("Consultation.pdf");
    expect(resolveTraceDocument(entries, DOC, "read-2")?.name).toBe("Budget.xlsx");
  });

  it("resolves from an earlier turn of the conversation", () => {
    const previous = listing.map((message) => ({ ...message, exchange_id: "e0" }));
    const entries = groupTraceEntries([...previous, toolCallMsg("read", "read_document", { document_uid: DOC })]);
    expect(resolveTraceDocument(entries, DOC, "read")?.name).toBe("01-consultation-overview.md");
  });
});

describe("conversation filesystem steps", () => {
  const english = i18next.createInstance();
  const french = i18next.createInstance();
  beforeAll(async () => {
    // As the app's i18n: React escapes, interpolation does not.
    const interpolation = { escapeValue: false };
    await english.init({ lng: "en", interpolation, resources: { en: { translation: en } } });
    await french.init({ lng: "fr", interpolation, resources: { fr: { translation: fr } } });
  });
  const call = (name: string, args: Record<string, unknown> = {}) => ({
    kind: "combo" as const,
    call: toolCallMsg("fs", name, args),
    result: toolResultMsg("fs", "     1\tsecret,row"),
  });

  it.each([
    ["write_file", { file_path: "/outputs/compliance-matrix.csv", content: "a" }, "Writing compliance-matrix.csv"],
    ["read_file", { file_path: "/notes.md" }, "Reading notes.md"],
    ["edit_file", { file_path: "/notes.md", old_string: "a", new_string: "b" }, "Editing notes.md"],
    ["ls", { path: "/outputs/" }, "Listing outputs"],
    ["glob", { pattern: "*.csv" }, "Finding files matching *.csv"],
    ["concat_files", { paths: ["/a.md", "/b.md"], output_path: "/report.md" }, "Combining files into report.md"],
    ["publish_conversation_file", { workspace_path: "/r.md", path: "reports/r.md" }, "Delivering r.md"],
  ])("names the subject of %s from its arguments", (name, args, expected) => {
    expect(entryLabel(call(name, args), (key, values) => english.t(key, values))).toBe(expected);
  });

  it("localizes the named label and keeps the generic one without a path", () => {
    const write = call("write_file", { file_path: "/compliance-matrix.csv" });
    expect(entryLabel(write, (key, values) => french.t(key, values))).toBe("Écriture : compliance-matrix.csv");
    expect(entryLabel(call("write_file"), (key, values) => english.t(key, values))).toBe("Creating a file");
    expect(entryLabel(call("ls", { path: "/" }), (key, values) => english.t(key, values))).toBe("Listing files");
  });

  it("names a stored tool result by a phrase, never its call id", () => {
    for (const file_path of ["/.deep/large_tool_results/call_abc123", "/large_tool_results/call_abc123"]) {
      const read = call("read_file", { file_path });
      expect(entryLabel(read, (key, values) => english.t(key, values))).toBe("Reading a stored tool result");
      expect(entryLabel(read, (key, values) => french.t(key, values))).toBe("Lecture : un résultat d'outil conservé");
    }
    expect(
      entryLabel(call("ls", { path: "/.deep/large_tool_results/" }), (key, values) => english.t(key, values)),
    ).toBe("Listing large_tool_results");
  });

  it("labels the delivered-file listing, which has no facts", () => {
    const list = call("list_conversation_files", { limit: 100 });
    expect(entryLabel(list, (key, values) => english.t(key, values))).toBe("Listing conversation files");
    expect(entryLabel(list, (key, values) => french.t(key, values))).toBe("Liste des fichiers de la conversation");
    expect(conversationFileFacts(list)).toEqual([]);
  });

  it("states paths and simple facts from the arguments, never the file text", () => {
    expect(conversationFileFacts(call("write_file", { file_path: "/m.csv", content: "é,1" }))).toEqual([
      { label: "file", values: ["/m.csv"] },
      { label: "size", bytes: 4 },
    ]);
    expect(conversationFileFacts(call("read_file", { file_path: "/m.csv", offset: 10, limit: 20 }))).toEqual([
      { label: "file", values: ["/m.csv"] },
      { label: "lines", values: ["11–30"] },
    ]);
    expect(conversationFileFacts(call("grep", { pattern: "TODO", glob: "*.md" }))).toEqual([
      { label: "text", values: ["TODO"] },
      { label: "files", values: ["*.md"] },
    ]);
    expect(
      conversationFileFacts(call("read_conversation_file", { document_id: "doc-uid", workspace_path: "/r.md" })),
    ).toEqual([{ label: "file", values: ["/r.md"] }]);
    expect(JSON.stringify(conversationFileFacts(call("edit_file", { file_path: "/m", old_string: "x" })))).not.toMatch(
      /secret|"x"/,
    );
    expect(conversationFileFacts(call("mcp__other__read_file", { file_path: "/m.csv" }))).toBeNull();
  });
});
