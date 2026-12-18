// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AssistantMessage } from "./AssistantMessage";
import { classifyAnswerLink } from "../MarkdownRenderer/useAnswerLinkRenderer";

vi.mock("../../../../../common/config", () => ({ getConfig: () => ({ frontend_basename: "/fred" }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../MermaidBlock/MermaidBlock", () => ({ MermaidBlock: () => null }));
vi.mock("../MindMapBlock", () => ({ MindMapBlock: () => null }));

const href = "/team/space/wiki/page?revision=1#section";
const emitted = new Set([new URL("/fred" + href, window.location.origin).href]);

describe("answer link destinations", () => {
  it.each([
    undefined,
    "",
    "e1150ae2-f8da-4963-935a-b1c9dd1b8af3",
    "page",
    "/team/x/managed-chat/id",
    "#section",
    "javascript:alert(1)",
    "//evil.example",
    "/\\evil.example",
    href + "2",
    href.replace("revision=1", "revision=2"),
    new URL("/invented", window.location.origin).href,
  ])("rejects an unverified destination: %s", (target) => {
    expect(classifyAnswerLink(target, emitted).kind).toBe("text");
  });
  it.each([href, "/fred" + href, new URL("/fred" + href, window.location.origin).href])(
    "accepts the exact emitted destination: %s",
    (target) => {
      expect(classifyAnswerLink(target, emitted).kind).toBe("emitted");
    },
  );
  it.each(["https://example.com/page", "mailto:person@example.com"])("keeps external links safe: %s", (target) => {
    const doc = document.createElement("div");
    doc.innerHTML = renderToStaticMarkup(<AssistantMessage text={`[Label](${target})`} isStreaming={false} />);
    const link = doc.querySelector("a")!;
    expect(link.getAttribute("href")).toBe(target);
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
  });
  it("renders the reported hallucination as a label even without UI parts", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage
        text="[06-references-and-evidence.md](e1150ae2-f8da-4963-935a-b1c9dd1b8af3)"
        isStreaming={false}
      />,
    );
    expect(html).toContain("06-references-and-evidence.md");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("e1150ae2-f8da-4963-935a-b1c9dd1b8af3");
    expect(html).toContain('tabindex="0"');
  });
});
