// @vitest-environment happy-dom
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

// AssistantTurn × chat parts (#1977): the acceptance path "emitting the part
// from the demo capability's tool renders the custom card INLINE in chat" —
// the turn renders raw uiParts through the registry, skipping unknown kinds.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import type { RawUiPart } from "@rework/types/parts";
import { AssistantTurn } from "./AssistantTurn";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (value: string) => value }),
}));

vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError: () => undefined, showSuccess: () => undefined }),
}));

vi.mock("@shared/atoms/Icon/Icon", () => ({
  default: ({ type }: { type: string }) => <span data-icon={type} />,
}));

vi.mock("@shared/molecules/ThoughtTrace/ThoughtTrace", () => ({
  ThoughtTrace: ({ pendingToolCallIds }: { pendingToolCallIds?: readonly string[] | null }) => (
    <div data-pending-tool-call-ids={pendingToolCallIds ? pendingToolCallIds.join(",") : "null"}>thought-trace</div>
  ),
}));

vi.mock("@shared/molecules/AssistantMessage/AssistantMessage", () => ({
  AssistantMessage: ({ text }: { text: string }) => <p>{text}</p>,
}));

vi.mock("@shared/molecules/ActionBar/ActionBar", () => ({
  ActionBar: () => <div>action-bar</div>,
}));

vi.mock("@shared/molecules/TokenUsageBadge/TokenUsageBadge", () => ({
  TokenUsageBadge: () => <div>token-usage</div>,
}));

vi.mock("@rework/features/capabilities/partRendererRegistry", async (importOriginal) => {
  // A stub kind, not a real capability's: this file tests the turn host, and
  // pinning it to whichever capability ships a pure renderer is how it broke
  // when one was retired. The real registry still answers every other kind.
  const actual = await importOriginal<typeof import("@rework/features/capabilities/partRendererRegistry")>();
  const ProbeCard = ({ part }: { part: { title?: string; body?: string } }) => (
    <div>
      <strong>{part.title}</strong>
      <span>{part.body}</span>
    </div>
  );
  return {
    ...actual,
    rendererForPartKind: (kind: string) => (kind === "probe_card" ? ProbeCard : actual.rendererForPartKind(kind)),
  };
});

function renderTurn(
  uiParts: RawUiPart[],
  isStreaming = false,
  traceMessages: ChatMessage[] = [],
  pendingToolCallIds?: readonly string[] | null,
): string {
  return renderToStaticMarkup(
    <AssistantTurn
      text="the answer"
      traceMessages={traceMessages}
      sources={[]}
      uiParts={uiParts}
      tokenUsage={null}
      isStreaming={isStreaming}
      pendingToolCallIds={pendingToolCallIds}
    />,
  );
}

const A_TRACE_MESSAGE: ChatMessage = {
  session_id: "s1",
  exchange_id: "e1",
  rank: 0,
  timestamp: "2026-01-01T00:00:00.000Z",
  role: "assistant",
  channel: "tool_call",
  parts: [{ type: "tool_call", call_id: "c1", name: "summarize_document", args: {} }],
};

const PROBE_CARD: RawUiPart = { type: "probe_card", title: "Probe card", body: "HELLO" };
const UNKNOWN: RawUiPart = { type: "part_kind_from_the_future", payload: "??" };

it("omits a work region when its raw trace was replaced by a separate policy notice", () => {
  const html = renderToStaticMarkup(
    <AssistantTurn
      text=""
      traceMessages={[]}
      sources={[]}
      uiParts={[]}
      isStreaming={false}
      workDisclosure={{
        hasWork: true,
        exchangeOpen: false,
        foldable: false,
        collapsed: false,
        toggleId: "work",
        contentId: "content",
      }}
    />,
  );
  expect(html).toBe("");
});

it("places the web sources directly after the answer, before document sources and deliverables", () => {
  const html = renderToStaticMarkup(
    <AssistantTurn
      text="the answer"
      traceMessages={[]}
      sources={[{ uid: "doc-1", title: "Notes", file_name: "Notes.pdf", content: "Excerpt", score: 1 }]}
      uiParts={[PROBE_CARD, { type: "link", kind: "citation", href: "https://example.test/article" }]}
      isStreaming={false}
    />,
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  const sources = doc.querySelector("details");
  expect(sources?.previousElementSibling?.textContent).toBe("the answer");
  expect(sources?.nextElementSibling?.textContent).toContain("Notes.pdf");
  expect(sources?.nextElementSibling?.nextElementSibling?.textContent).toContain("Probe card");
});

it("labels each corpus passage with its filename and first folder and identifies chat attachments", () => {
  const stem = "Annual survey of regional water quality and seasonal changes across monitoring stations.revision-2";
  const corpus = {
    uid: "doc-1",
    file_name: `${stem}.pdf`,
    title: "anonymous",
    author: "Editorial team",
    repository: "fred",
    tag_full_paths: ["Aurora / Medicine", "Shared / Study notes"],
    score: 1,
  };
  const html = renderToStaticMarkup(
    <AssistantTurn
      text="the answer"
      traceMessages={[]}
      sources={[
        { ...corpus, content: "First passage" },
        { ...corpus, content: "Second passage" },
        { ...corpus, uid: "doc-2", file_name: `${stem}.xlsx`, content: "Workbook excerpt" },
        { uid: "attachment-1", title: "Notes v1.2", file_path: "fast_ingest", content: "Attached passage", score: 1 },
      ]}
      uiParts={[]}
      isStreaming={false}
    />,
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const [extension, count] of [
    [".pdf", 2],
    [".xlsx", 1],
  ] as const) {
    const name = stem + extension;
    const titles = doc.querySelectorAll(`button[aria-label="${name}"] [title="${name}"]`);
    expect(titles).toHaveLength(count);
    for (const title of titles) {
      expect(title.textContent).toBe(name);
      const parts = Array.from(title.querySelectorAll("span"), (part) => part.textContent);
      expect(parts).toEqual(expect.arrayContaining([stem, extension]));
    }
  }
  expect(doc.querySelector('[title="Notes v1.2"]')?.innerHTML).toBe("Notes v1.2");
  expect(html).not.toContain("anonymous");
  expect(html).not.toContain("Editorial team");
  expect(html.match(/>Aurora \/ Medicine<\/p>/g)).toHaveLength(3);
  expect(html).toContain(">chatbot.sourceDetails.attachment</p>");
  expect(html).not.toContain("Shared / Study notes");
  expect(html).not.toContain(">fred<");
});

describe("AssistantTurn × chat parts (#1977)", () => {
  it("renders a capability card inline with the answer", () => {
    const html = renderTurn([PROBE_CARD]);
    expect(html).toContain("the answer");
    expect(html).toContain("Probe card");
    expect(html).toContain("HELLO");
  });

  it("skips unknown kinds without dropping known siblings or crashing", () => {
    const html = renderTurn([UNKNOWN, PROBE_CARD]);
    expect(html).toContain("HELLO");
    expect(html).not.toContain("part_kind_from_the_future");
  });

  it("hides parts while streaming (unchanged behavior)", () => {
    const html = renderTurn([PROBE_CARD], true);
    expect(html).not.toContain("Probe card");
  });
});

describe("AssistantTurn × pendingToolCallIds forwarding", () => {
  it("forwards pendingToolCallIds to ThoughtTrace while the turn is streaming", () => {
    const html = renderTurn([], true, [A_TRACE_MESSAGE], ["c1"]);
    expect(html).toContain('data-pending-tool-call-ids="c1"');
  });

  // The SSE stream itself ends the instant the backend pauses for a HITL
  // approval (the interrupt closes the response) — so isStreaming/waitResponse
  // is ALREADY false by the time the "Confirm tool execution" prompt is on
  // screen. Gating the forward on isStreaming (an earlier version of this
  // fix did exactly that "to be safe") silently defeated the whole feature:
  // it nulled out the pending ids at the one moment they needed to be set
  // (found live-testing #2179). Forwarding must NOT depend on isStreaming.
  it("still forwards pendingToolCallIds once the stream has ended for a HITL pause (isStreaming false)", () => {
    const html = renderTurn([], false, [A_TRACE_MESSAGE], ["c1"]);
    expect(html).toContain('data-pending-tool-call-ids="c1"');
  });

  it("forwards every id of a batched HITL prompt (#2177), not just one", () => {
    const html = renderTurn([], false, [A_TRACE_MESSAGE], ["c1", "c2", "c3"]);
    expect(html).toContain('data-pending-tool-call-ids="c1,c2,c3"');
  });
});
