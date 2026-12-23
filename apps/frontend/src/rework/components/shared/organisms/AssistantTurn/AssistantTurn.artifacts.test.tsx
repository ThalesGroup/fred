// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { readTooltip } from "@shared/atoms/Tooltip/Tooltip.testUtils";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, LinkPart } from "../../../../../slices/runtime/runtimeOpenApi";
import { toThreadMessages } from "@rework/components/pages/ManagedChatPage/toThreadMessages";
import { AssistantTurn } from "./AssistantTurn";

const config = vi.hoisted(() => ({ frontend_basename: "/fred/" }));
vi.mock("../../../../../common/config", () => ({ getConfig: () => config }));

const { showError, getToken } = vi.hoisted(() => ({ showError: vi.fn(), getToken: vi.fn(() => "fred-test-token") }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../../../security/KeycloakService", () => ({ KeyCloakService: { GetToken: getToken } }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError }) }));
vi.mock("@shared/atoms/Icon/Icon", () => ({ default: () => null }));
vi.mock("@shared/molecules/ThoughtTrace/ThoughtTrace", () => ({ ThoughtTrace: () => null }));
vi.mock("@shared/molecules/ActionBar/ActionBar", () => ({ ActionBar: () => null }));
vi.mock("@shared/molecules/TokenUsageBadge/TokenUsageBadge", () => ({ TokenUsageBadge: () => null }));
vi.mock("@shared/molecules/MermaidBlock/MermaidBlock", () => ({ MermaidBlock: () => null }));
vi.mock("@shared/molecules/MindMapBlock", () => ({ MindMapBlock: () => null }));

// Disposable fixture identities, unrelated to the user's audit conversation.
const documentId = "33333333-3333-4333-8333-333333333333";
const path = `/control-plane/v1/spaces/11111111-1111-4111-8111-111111111111/sessions/22222222-2222-4222-8222-222222222222/files/${documentId}/content`;
const artifact: LinkPart = {
  type: "link",
  kind: "download",
  href: path,
  document_uid: documentId,
  file_name: "audit-conversation.md",
};
let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.spyOn>;
let save: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("Three decisions"));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:artifact");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(
  href = path,
  parts: LinkPart[] = [artifact],
  carrier: "stream" | "history" | "tool_result" = "stream",
  streaming = false,
  sources: NonNullable<ChatMessage["metadata"]>["sources"] = [],
) {
  // The live SSE adapter adds UI parts to the core message union at runtime.
  const message: Omit<ChatMessage, "parts"> & { parts: (ChatMessage["parts"][number] | LinkPart)[] } = {
    session_id: "22222222-2222-4222-8222-222222222222",
    exchange_id: "exchange",
    rank: 1,
    timestamp: "2026-11-09T05:00:00Z",
    role: "assistant",
    channel: "final",
    parts: [
      { type: "text", text: `[Download **the file**](${href} "Deliverable")` },
      ...(carrier === "stream" ? parts : []),
    ],
    metadata: { sources, ...(carrier === "history" ? { ui_parts: parts } : {}) },
  };
  // Exercise the real history/stream fold, then the real Markdown renderer.
  const toolResult = {
    ...message,
    rank: 0,
    role: "tool",
    channel: "tool_result",
    parts: [{ type: "tool_result", call_id: "publish", content: "Published" }, ...parts],
  };
  const messages = carrier === "tool_result" ? [toolResult, message] : [message];
  const [turn] = toThreadMessages(JSON.parse(JSON.stringify(messages)), streaming);
  act(() => root.render(<AssistantTurn {...turn} />));
}

async function click(element: HTMLElement): Promise<boolean> {
  let intercepted = false;
  document.addEventListener(
    "click",
    (event) => {
      intercepted = event.defaultPrevented;
      event.preventDefault(); // Keep ordinary navigation out of this DOM test.
    },
    { once: true },
  );
  await act(async () => element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  return intercepted;
}
const anchor = () => container.querySelector("a")!;
const chip = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label="chatbot.artifactLinks.downloadAria"]')!;

it.each(["stream", "history"] as const)(
  "keeps unavailable file names visible without a download action (%s)",
  (carrier) => {
    render(path, [{ type: "link", kind: "download", title: "Missing report.pdf", href: null }], carrier);
    expect(container.textContent).toContain("Missing report.pdf (chatbot.artifactLinks.unavailable)");
    expect(chip()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  },
);

it.each(["stream", "history"] as const)(
  "downloads a recognized artifact through the shared mechanism (%s)",
  async (carrier) => {
    render(path, [artifact], carrier);
    expect(anchor().querySelector("strong")?.textContent).toBe("the file");
    expect(readTooltip(anchor())).toBe("Deliverable");
    expect(await click(anchor())).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(new URL(path, window.location.href).href, {
      headers: { Authorization: "Bearer fred-test-token" },
      redirect: "error",
    });
    expect(save).toHaveBeenCalledOnce();
    expect((save.mock.instances[0] as HTMLAnchorElement).download).toBe("audit-conversation.md");
    expect(chip()).toBeNull();
    await click(anchor());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(2);
  },
);

it("activates the Markdown link only once structured parts arrive, including while streaming", async () => {
  render(path, [], "stream", true);
  expect(anchor()).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  render(path, [artifact], "tool_result", true);
  expect(chip()).toBeNull();
  expect(await click(anchor())).toBe(true);
  expect(save).toHaveBeenCalledOnce();
  render();
  expect(chip()).toBeNull();
});

it.each(["relative", "absolute", "preview"])("matches the actual destination (%s)", async (form) => {
  const href = form === "preview" ? path.replace(/content$/, "preview") : path;
  const absolute = new URL(href, window.location.href).href;
  render(form === "relative" ? href : absolute, [{ ...artifact, href: form === "relative" ? absolute : href }]);
  expect(await click(anchor())).toBe(true);
  expect(fetchMock).toHaveBeenCalledWith(absolute, expect.objectContaining({ redirect: "error" }));
});

describe("untrusted Markdown destinations", () => {
  it.each([
    `https://external.example${path}`,
    `//external.example${path}`,
    `${path}/extra`,
    `${path}?redirect=https://external.example`,
    `${path}#fragment`,
    path.replace(documentId, "44444444-4444-4444-8444-444444444444"),
    path.replace("/sessions/", "/other/"),
    path.replace("/content", "/%63ontent"),
    "/control-plane/v1/me",
  ])("only keeps unrecognized external HTTP URLs clickable: %s", async (href) => {
    render(href);
    if (href.startsWith("https://")) expect(await click(anchor())).toBe(false);
    else expect(anchor()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
    expect(chip()).toBeNull();
  });

  it.each([
    `https://external.example${path}`,
    `//external.example${path}`,
    `http://localhost:9099${path}`,
    `http://localhost.evil.example${path}`,
    `http://user:password@localhost${path}`,
    "/control-plane/v1/me",
    `${path}?redirect=/other`,
  ])("does not trust an unsafe destination even when a structured download repeats it: %s", async (href) => {
    render(href, [{ ...artifact, href }]);
    if (anchor()) expect(await click(anchor())).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  });

  it.each([
    { ...artifact, kind: "citation" as const },
    { ...artifact, kind: "external" as const },
    { ...artifact, document_uid: undefined },
    { ...artifact, document_uid: "other-document" },
  ])("requires a download reference with matching document identity: %j", async (part) => {
    render(path, [part]);
    expect(await click(anchor())).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves external citations as ordinary links in prose and structured parts", async () => {
    const href = "https://external.example/article";
    render(href, [{ type: "link", kind: "citation", href, title: "External citation" }]);
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.href).toBe(href);
      expect(await click(link)).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  });
});

it.each([401, 403, 404])("reports a rejected download (%s), keeps the inline link and allows retry", async (status) => {
  fetchMock.mockResolvedValueOnce(new Response("Denied", { status }));
  render(path, [artifact], "history");
  expect(await click(anchor())).toBe(true);
  expect(save).not.toHaveBeenCalled();
  expect(showError).toHaveBeenCalledWith({ summary: "chatbot.artifactLinks.downloadFailed" });
  expect(chip()).toBeNull();
  await click(anchor());
  expect(save).toHaveBeenCalledOnce();
});

it("reports a network or redirect failure without falling back to navigation", async () => {
  fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  render();
  expect(await click(anchor())).toBe(true);
  expect(save).not.toHaveBeenCalled();
  expect(showError).toHaveBeenCalledOnce();
  expect(chip()).toBeNull();
});

it.each(["stream", "history"] as const)(
  "resolves Wiki citations and Markdown under the deployment basename (%s)",
  (carrier) => {
    const href = "/team/space/wiki/rule";
    render(href, [{ type: "link", kind: "citation", href, title: "Rule" }], carrier);
    expect(Array.from(container.querySelectorAll("a"), (a) => a.getAttribute("href"))).toEqual([
      "/fred" + href,
      "/fred" + href,
    ]);
    render(href, [], carrier);
    expect(anchor()).toBeNull();
  },
);

it.each(["stream", "history"] as const)(
  "uses the existing search source instead of a duplicate document citation (%s)",
  (carrier) => {
    const source = { uid: documentId, title: "Original", content: "Source text", score: 0.9 };
    const citation: LinkPart = {
      type: "link",
      kind: "citation",
      href: `/documents/${documentId}`,
      document_uid: documentId,
      title: "Document",
    };
    render(citation.href!, [citation], carrier, false, [source]);
    expect(container.querySelector('[aria-label="chatbot.artifactLinks.citationAria"]')).toBeNull();
    render(citation.href!, [citation], carrier);
    expect(container.querySelector('[data-tour="chat-sources"]')?.textContent).toContain("Document");
    expect(container.querySelector('[aria-label="chatbot.artifactLinks.citationAria"]')).toBeNull();
  },
);

it.each(["stream", "history"] as const)(
  "authenticates attachment source links without using the corpus viewer (%s)",
  async (carrier) => {
    const href = path.replace("/files/", "/attachments/");
    render(href, [{ ...artifact, href, file_name: "Input.pdf", mime: "application/pdf" }], carrier);
    expect(anchor().getAttribute("href")).toBe(href);
    expect(await click(anchor())).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(new URL(href, window.location.href).href, {
      headers: { Authorization: "Bearer fred-test-token" },
      redirect: "error",
    });
    expect((save.mock.instances[0] as HTMLAnchorElement).download).toBe("Input.pdf");
    expect(chip()).toBeNull();
  },
);

it.each(["preview", "content?redirect=/other", "content#fragment"])(
  "does not authenticate an invented attachment target %s",
  async (suffix) => {
    const href = path.replace("/files/", "/attachments/").replace(/content$/, suffix);
    render(href, [{ ...artifact, href }]);
    expect(await click(anchor())).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it.each(["stream", "history", "tool_result"] as const)("keeps emitted wiki links across %s", (carrier) => {
  const href = "/team/space/wiki/rule";
  render(href, [{ type: "link", kind: "citation", href, title: "Rule" }], carrier, carrier !== "history");
  expect(anchor().getAttribute("href")).toBe("/fred" + href);
});

it.each(["stream", "history"] as const)("accepts an exact source citation URL (%s)", (carrier) => {
  const href = "/documents/document";
  const source = { uid: "document", title: "Source", content: "Evidence", score: 1, citation_url: href };
  render(href, [], carrier, false, [source]);
  expect(anchor().getAttribute("href")).toBe("/fred" + href);
  render(href + "?other=1", [], carrier, false, [source]);
  expect(container.querySelector("[data-copyable-content] a")).toBeNull();
});

it("does not borrow a previous turn's emitted links", () => {
  const href = "/team/space/wiki/rule";
  const base = { session_id: "session", timestamp: "2026-12-18T00:00:00Z" };
  const messages: ChatMessage[] = [
    { ...base, exchange_id: "first", rank: 0, role: "user", channel: "final", parts: [{ type: "text", text: "Read" }] },
    {
      ...base,
      exchange_id: "first",
      rank: 1,
      role: "assistant",
      channel: "final",
      parts: [{ type: "text", text: `[Rule](${href})` }],
      metadata: { ui_parts: [{ type: "link", kind: "citation", href }] },
    },
    {
      ...base,
      exchange_id: "second",
      rank: 2,
      role: "user",
      channel: "final",
      parts: [{ type: "text", text: "Continue" }],
    },
    {
      ...base,
      exchange_id: "second",
      rank: 3,
      role: "assistant",
      channel: "final",
      parts: [{ type: "text", text: `[Rule](${href})` }],
    },
  ];
  const turns = toThreadMessages(messages, false).filter((turn) => turn.role === "assistant");
  act(() =>
    root.render(
      <>
        {turns.map((turn) => (
          <AssistantTurn key={turn.id} {...turn} />
        ))}
      </>,
    ),
  );
  const prose = container.querySelectorAll("[data-copyable-content]");
  expect(prose).toHaveLength(2);
  expect(prose[0].querySelector("a")).not.toBeNull();
  expect(prose[1].querySelector("a")).toBeNull();
});

const handbook: LinkPart & { type: "link" } = {
  type: "link",
  kind: "citation",
  document_uid: documentId,
  href: `/documents/${documentId}`,
  file_name: "handbook.md",
  title: "Handbook",
};
const checklist: LinkPart & { type: "link" } = {
  ...handbook,
  document_uid: "44444444-4444-4444-8444-444444444444",
  href: "/documents/44444444-4444-4444-8444-444444444444",
  file_name: "checklist.md",
};
const sourcePanel = () => container.querySelector('[data-tour="chat-sources"]')!;
const sourceCards = () => sourcePanel().querySelectorAll<HTMLElement>('[role="button"]');

it("converges tool streaming, final and reloaded references without Markdown or duplicate cards", async () => {
  const base = { session_id: "session", exchange_id: "turn", timestamp: "2026-12-23T00:00:00Z" };
  const tool = {
    ...base,
    rank: 0,
    role: "tool",
    channel: "tool_result",
    parts: [{ type: "tool_result", call_id: "read", content: "partial text" }, handbook, checklist, handbook],
  };
  const final = {
    ...base,
    rank: 1,
    role: "assistant",
    channel: "final",
    parts: [{ type: "text", text: "Answer without Markdown references" }],
    metadata: { ui_parts: [handbook, checklist] },
  };
  for (const [messages, streaming] of [
    [[tool], true],
    [[tool, final], false],
    [[final], false],
  ] as const) {
    const [turn] = toThreadMessages(JSON.parse(JSON.stringify(messages)), streaming);
    act(() => root.render(<AssistantTurn {...turn} />));
    expect(sourceCards()).toHaveLength(2);
    expect(sourcePanel().textContent).toContain("(2)");
    expect(sourcePanel().textContent).toContain("handbook.md");
    expect(sourcePanel().textContent).not.toContain("%");
    await click(sourceCards()[0]);
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).not.toContain("chatbot.sourceDetails.extract");
    expect(dialog.textContent).not.toContain("chatbot.sourceDetails.page");
    expect(dialog.querySelector("a")?.getAttribute("href")).toBe(`/fred/documents/${documentId}`);
    await click(dialog.querySelector('button[aria-label="common.close"]')!);
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps distinct RAG passages and citation indices when direct reads are also present", async () => {
  const hits = [1, 2].map((page) => ({
    uid: documentId,
    title: "Handbook",
    file_name: "handbook.md",
    content: `Passage ${page}`,
    page,
    section: `Section ${page}`,
    score: 0.8,
  }));
  act(() =>
    root.render(
      <AssistantTurn
        text="Evidence [2]"
        traceMessages={[]}
        sources={hits}
        uiParts={[handbook, handbook, checklist]}
        isStreaming={false}
      />,
    ),
  );
  expect(sourceCards()).toHaveLength(3);
  expect(sourcePanel().textContent).toContain("(3)");
  for (let attempt = 0; attempt < 2; attempt++) {
    const badge = container.querySelector<HTMLElement>('[data-copyable-content] [role="button"]')!;
    await click(badge);
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Passage 2");
    expect(dialog.textContent).toContain("Section 2");
    await click(dialog.querySelector('button[aria-label="common.close"]')!);
  }
});

it("keeps a selected direct source coherent when search results arrive during streaming", async () => {
  const props = { text: "Reading", traceMessages: [], uiParts: [handbook, checklist], isStreaming: true };
  act(() => root.render(<AssistantTurn {...props} sources={[]} />));
  await click(sourceCards()[1]);
  const hit = { uid: documentId, title: "Handbook", content: "A passage", score: 0.8 };
  act(() => root.render(<AssistantTurn {...props} sources={[hit, { ...hit, content: "Another passage" }]} />));
  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("[3]");
  expect(dialog.querySelector("h2")?.textContent).toBe("checklist.md");
});

it("keeps document cards inert in read-only replay and unavailable RAG references inert in details", async () => {
  act(() =>
    root.render(
      <AssistantTurn
        text={`[Invented](/documents/other)`}
        traceMessages={[]}
        sources={[]}
        uiParts={[handbook]}
        isStreaming={false}
        localLinksAsText
      />,
    ),
  );
  expect(sourcePanel().textContent).toContain("handbook.md");
  expect(sourceCards()).toHaveLength(0);
  expect(container.querySelector("a")).toBeNull();
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  act(() =>
    root.render(
      <AssistantTurn
        text="Historical answer"
        traceMessages={[]}
        sources={[{ uid: documentId, title: "Missing", content: "Historical excerpt", score: 0.8, unavailable: true }]}
        uiParts={[handbook]}
        isStreaming={false}
      />,
    ),
  );
  expect(sourceCards()).toHaveLength(1);
  await click(sourceCards()[0]);
  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("chatbot.sourceDetails.unavailable");
  expect(dialog.querySelector("a")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("opens an attachment from Sources through the authenticated download mechanism", async () => {
  const attachment = {
    ...artifact,
    type: "link" as const,
    href: path.replace("/files/", "/attachments/"),
    file_name: "Input.pdf",
  };
  act(() =>
    root.render(
      <AssistantTurn
        text="Read the input"
        traceMessages={[]}
        sources={[]}
        uiParts={[attachment]}
        isStreaming={false}
      />,
    ),
  );
  expect(sourceCards()).toHaveLength(1);
  await click(sourceCards()[0]);
  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("chatbot.sourceDetails.attachment");
  expect(dialog.querySelector('a[href*="/documents/"]')).toBeNull();
  await click(dialog.querySelector('button[aria-label="chatbot.artifactLinks.downloadAria"]')!);
  expect(fetchMock).toHaveBeenCalledWith(new URL(attachment.href, window.location.href).href, {
    headers: { Authorization: "Bearer fred-test-token" },
    redirect: "error",
  });
});
