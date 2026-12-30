// @vitest-environment jsdom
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

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, ToolFailure } from "../../../../../../slices/runtime/runtimeOpenApi";
import en from "../../../../../../locales/en/translation.json";
import fr from "../../../../../../locales/fr/translation.json";
import type { TraceEntry } from "../../../../../utils/traceUtils";
import { TraceDetailDrawer } from "./TraceDetailDrawer";
import { TraceEntryRow } from "../TraceEntryRow/TraceEntryRow";

const clipboard = vi.hoisted(() => vi.fn());
vi.mock("../../../../../utils/clipboardUtils", () => ({ writeRichClipboard: clipboard }));
vi.mock("../traceDrawerContext", () => ({ useTraceDrawer: () => ({ openTrace: () => undefined }) }));

// Real catalogues: every assertion reads the shipped sentence, English unless a test switches.
const locale = vi.hoisted(() => ({ catalogue: null as unknown }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const value = key
        .split(".")
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], locale.catalogue);
      if (typeof value !== "string") return key;
      return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ""));
    },
  }),
}));

const fallback = en.rework.chatTrace.failure.unexpected;
// The runtime's sentence, in the person's language; the browser never writes it.
const RUNTIME_SENTENCE = "Le service n'a pas pu terminer cette opération. Réessayez plus tard.";

function message(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    session_id: "session-1",
    exchange_id: "exchange-7f3a",
    rank: 0,
    timestamp: "2026-11-11T00:00:00.000Z",
    role: "tool",
    channel: "tool_result",
    parts: [],
    ...overrides,
  };
}

function entry(
  name: string,
  content: string,
  failure: ToolFailure | null,
  args: Record<string, unknown> = {},
): Extract<TraceEntry, { kind: "combo" }> {
  return {
    kind: "combo",
    call: message({
      role: "assistant",
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "c1", name, args }],
    }),
    result: message({ parts: [{ type: "tool_result", call_id: "c1", content, failure, latency_ms: 5 }] }),
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  locale.catalogue = en;
  clipboard.mockReset().mockResolvedValue(true);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function openDrawer(value: TraceEntry) {
  await act(async () => root.render(<TraceDetailDrawer entry={value} onClose={() => undefined} />));
}

describe("tool failure message", () => {
  const failed = (failure: ToolFailure) =>
    entry("summarize_document", "model-facing text that is never shown", failure);

  it("shows the runtime's sentence verbatim in the row and the drawer", async () => {
    const value = failed({ code: "service_error", message: RUNTIME_SENTENCE });
    await openDrawer(value);
    expect(host.textContent).toContain(RUNTIME_SENTENCE);
    expect(host.textContent).not.toContain("model-facing text");

    await act(async () => root.render(<TraceEntryRow entry={value} />));
    expect(host.textContent).toContain(RUNTIME_SENTENCE);
    expect(host.textContent).not.toContain("model-facing text");
  });

  it.each(["query_tabular_documents", "search_tabular_values"])(
    "explains %s errors without leaking the result",
    async (name) => {
      const value = entry(name, "private engine dump", {
        code: "service_error",
        status: 500,
        message: RUNTIME_SENTENCE,
      });
      await openDrawer(value);
      expect(host.textContent).toContain(en.rework.chatTrace.failure.tableRead);
      expect(host.textContent).toContain("exchange-7f3a");
      expect(host.textContent).not.toContain("private engine dump");
      await act(async () => root.render(<TraceEntryRow entry={value} />));
      expect(host.textContent).toContain("HTTP 500");
      expect(host.textContent).toContain(en.rework.chatTrace.failure.tableRead);
      expect(host.textContent).not.toContain("private engine dump");
    },
  );

  it("shows one generic sentence for a row stored before the runtime wrote one", async () => {
    const value = failed({ code: "authentication_required" });
    await openDrawer(value);
    expect(host.textContent).toContain(fallback);

    await act(async () => root.render(<TraceEntryRow entry={value} />));
    expect(host.textContent).toContain(fallback);
  });

  it("has the same failure keys in French and English", () => {
    expect(Object.keys(fr.rework.chatTrace.failure).sort()).toEqual(Object.keys(en.rework.chatTrace.failure).sort());
  });

  it("shows the HTTP status once, from the structured failure", async () => {
    await openDrawer(entry("summarize_document", "", { code: "rate_limited", status: 429 }));
    expect(host.textContent).toContain("HTTP status 429");
    expect(host.textContent?.match(/429/g)).toHaveLength(1);
  });

  it.each([
    ["en", en],
    ["fr", fr],
  ] as const)("shows unavailable approval as a failure in the row and drawer in %s", async (_lang, catalogue) => {
    locale.catalogue = catalogue;
    const value = failed({ code: "not_approved", reason: "approval_unavailable", message: RUNTIME_SENTENCE });
    await openDrawer(value);
    expect(host.querySelector('[data-status="failure"]')?.textContent).toBe(
      catalogue.rework.chatTrace.toolStatus.failure,
    );
    expect(host.textContent).toContain(RUNTIME_SENTENCE);
    expect(host.textContent).toContain("exchange-7f3a");
    expect(host.textContent).not.toContain(catalogue.rework.chatTrace.failure.declined);
    expect(host.textContent).not.toContain(catalogue.rework.chatTrace.cancelledByUser);

    await act(async () => root.render(<TraceEntryRow entry={value} />));
    expect(host.textContent).toContain(RUNTIME_SENTENCE);
    expect(host.textContent).not.toContain(catalogue.rework.chatTrace.cancelledByUser);
  });

  it.each([
    ["en", en],
    ["fr", fr],
  ] as const)("presents a declined call as a decision without retry or support in %s", async (_lang, catalogue) => {
    locale.catalogue = catalogue;
    await openDrawer(entry("wiki_submit_proposal", "", { code: "not_approved" }));
    expect(host.textContent).toContain(catalogue.rework.chatTrace.failure.declined);
    expect(host.querySelector('[data-status="cancelled"]')?.textContent).toBe(
      catalogue.rework.chatTrace.cancelledByUser,
    );
    expect(host.textContent).not.toContain(catalogue.rework.chatTrace.failure.unexpected);
    expect(host.textContent).not.toContain(catalogue.rework.chatTrace.failure.reference);
    expect(host.textContent).not.toContain(catalogue.rework.chatTrace.toolStatus.failure);
    expect(host.querySelector('[class*="errorBox"]')).toBeNull();
  });
});

describe("platform failure reported by Knowledge Flow", () => {
  // The 2026-11-11 scenario: a wrong KF_ARTIFACT_ACCESS_KEY.
  const refusedKey: ToolFailure = {
    code: "misconfigured",
    status: 502,
    origin: "object_storage",
    setting: "KF_ARTIFACT_ACCESS_KEY",
    message: RUNTIME_SENTENCE,
  };

  it.each([
    ["en", en, "Setting to check: KF_ARTIFACT_ACCESS_KEY (Knowledge Flow)", "HTTP status 502"],
    ["fr", fr, "Réglage à vérifier : KF_ARTIFACT_ACCESS_KEY (Knowledge Flow)", "Statut HTTP 502"],
  ])("adds the setting to correct, then the status, in %s", async (_lang, catalogue, setting, status) => {
    locale.catalogue = catalogue;
    await openDrawer(entry("read_document", "model-facing text that is never shown", refusedKey));
    const text = host.textContent?.replace(/\s+/g, " ") ?? "";
    expect(text).toContain(setting);
    expect(text).toContain(status);
    expect(text.indexOf(RUNTIME_SENTENCE)).toBeLessThan(text.indexOf(setting));
    expect(text.indexOf(setting)).toBeLessThan(text.indexOf(status));
    expect(text.indexOf(status)).toBeLessThan(text.indexOf("exchange-7f3a"));
    const settingCode = [...host.querySelectorAll("code")].find(
      (node) => node.textContent === "KF_ARTIFACT_ACCESS_KEY",
    );
    expect(settingCode?.className).toContain("failureSetting");
  });

  it("names no setting when Knowledge Flow reported none", async () => {
    await openDrawer(entry("read_document", "", { code: "service_busy", status: 503, origin: "search_index" }));
    expect(host.textContent).not.toContain("Setting to check");
  });
});

describe("tool failure reference", () => {
  it("shows the exchange reference under the message and copies it", async () => {
    await openDrawer(entry("summarize_document", "", { code: "service_error", status: 500 }));
    expect(host.textContent).toContain("Reference:");
    expect(host.querySelector("code")?.textContent).toBe("exchange-7f3a");
    const copy = host.querySelector<HTMLButtonElement>('button[aria-label="Copy the reference"]')!;
    await act(async () => copy.click());
    expect(clipboard).toHaveBeenCalledWith("", "exchange-7f3a");
    expect(host.querySelector('button[aria-label="Reference copied"]')).not.toBeNull();
  });
});

describe("query_tabular_documents SQL view", () => {
  it("opens on invalid_arguments and the tool name", async () => {
    await openDrawer(
      entry(
        "query_tabular_documents",
        'Binder Error: Referenced column "amount_typo" not found in FROM clause!',
        { code: "invalid_arguments", status: 400 },
        { sql: "SELECT amount_typo FROM d_sales" },
      ),
    );
    expect(host.textContent?.replace(/\s+/g, " ")).toContain("SELECT amount_typo FROM d_sales");
    expect(host.textContent).toContain('Referenced column "amount_typo" not found in FROM clause!');
    expect(host.textContent).not.toContain(fallback);
  });

  it("stays closed for another code, even with an SQL engine text", async () => {
    await openDrawer(
      entry(
        "query_tabular_documents",
        "Binder Error: private engine dump",
        { code: "service_error", message: RUNTIME_SENTENCE },
        { sql: "SELECT 1" },
      ),
    );
    expect(host.textContent).toContain(RUNTIME_SENTENCE);
    expect(host.textContent).not.toContain("private engine dump");
  });
});

describe("result text never classifies", () => {
  // The exact sentence the frontend used to recognise as an HTTP 401 failure.
  const formerPhrase =
    "AUTHENTICATION_REQUIRED: Authentication was refused (HTTP 401). Authentication must be restored before retrying.";

  it("shows no failure for a former frozen phrase without `failure`", async () => {
    const value = entry("describe_tabular_documents", formerPhrase, null);
    await openDrawer(value);
    expect(host.textContent).toContain("Success");
    expect(host.textContent).not.toContain(fallback);
    expect(host.textContent).not.toContain("Reference:");

    await act(async () => root.render(<TraceEntryRow entry={value} />));
    expect(host.textContent).not.toContain(fallback);
    expect(host.querySelector('[aria-label="error"]')).toBeNull();
  });
});

describe("unapproved row inputs", () => {
  it.each([
    ["read_skill_file", { skill_id: "skill", path: "PENDING_INPUT_SECRET.md" }],
    ["web_search", { query: "PENDING_INPUT_SECRET" }],
    ["fetch_url", { url: "https://example.test/PENDING_INPUT_SECRET" }],
  ] as const)("hides %s inputs in visible text and the accessible row name", async (name, args) => {
    for (const failure of [null, { code: "not_approved" } as ToolFailure]) {
      const value = entry(name, "", failure, args);
      if (!failure) delete value.result;
      await act(async () => root.render(<TraceEntryRow entry={value} />));
      expect(host.textContent).not.toContain("PENDING_INPUT_SECRET");
      const row = host.querySelector('[role="button"]');
      expect(row).not.toBeNull();
      expect(row?.getAttribute("aria-label")).not.toContain("PENDING_INPUT_SECRET");
    }
  });
});
