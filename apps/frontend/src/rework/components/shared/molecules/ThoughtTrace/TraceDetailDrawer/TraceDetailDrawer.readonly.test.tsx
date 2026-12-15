// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ChatMessage } from "src/slices/runtime/runtimeOpenApi";
import type { TraceEntry } from "@rework/utils/traceUtils";
import { TraceDetailDrawer } from "./TraceDetailDrawer";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
const base: ChatMessage = {
  session_id: "session",
  exchange_id: "exchange",
  timestamp: "2026-12-01T10:00:00Z",
  rank: 1,
  role: "assistant",
  channel: "thought",
  parts: [],
};
const prose =
  "Saved **evidence** [owner file](/control-plane/v1/spaces/owner/sessions/session/files/file/content) ![owner image](/documents/image.png)";
function tool(name: string, content: string): TraceEntry {
  return {
    kind: "combo",
    call: { ...base, channel: "tool_call", parts: [{ type: "tool_call", name, call_id: "call", args: {} }] },
    result: {
      ...base,
      rank: 2,
      role: "tool",
      channel: "tool_result",
      parts: [{ type: "tool_result", call_id: "call", content, failure: null }],
    },
  };
}
const reasoning: TraceEntry = { kind: "solo", message: { ...base, parts: [{ type: "text", text: prose }] } };
const cases: [string, TraceEntry][] = [
  ["reasoning", reasoning],
  ["document summary", tool("summarize_document", prose)],
  [
    "tabular catalog",
    tool("get_tabular_document_markdown", JSON.stringify({ document_uid: "document", content: prose })),
  ],
  [
    "RAG sources",
    tool(
      "search_documents",
      JSON.stringify({
        query: "Saved evidence",
        hits: [{ uid: "document", title: "Owner source", content: "Saved source excerpt" }],
      }),
    ),
  ],
];
it.each(cases)("keeps %s inert in a diagnostic drawer", async (_label, entry) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TraceDetailDrawer entry={entry} onClose={() => {}} localLinksAsText />));
    expect(host.textContent).toContain("Saved");
    expect(host.querySelector("a[href], img, [role=button]")).toBeNull();
    if (_label !== "RAG sources") {
      expect(host.querySelector("strong")?.textContent).toBe("evidence");
      expect(host.textContent).toContain("owner image");
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
