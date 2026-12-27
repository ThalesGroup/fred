// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AssistantMessage } from "./AssistantMessage";
import { TraceDrawerProvider } from "../ThoughtTrace/traceDrawerContext";
import { classifyAnswerLink } from "../MarkdownRenderer/useAnswerLinkRenderer";

vi.mock("../../../../../common/config", () => ({ getConfig: () => ({ frontend_basename: "/fred" }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: vi.fn() }) }));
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

  it("keeps a copied delegation file usable from its historical Markdown link", () => {
    const source =
      "/control-plane/v1/spaces/11111111-1111-4111-8111-111111111111/sessions/22222222-2222-4222-8222-222222222222/files/33333333-3333-4333-8333-333333333333/content";
    const target = source
      .replace("22222222-2222-4222-8222-222222222222", "44444444-4444-4444-8444-444444444444")
      .replace("33333333-3333-4333-8333-333333333333", "55555555-5555-4555-8555-555555555555");
    const doc = document.createElement("div");
    doc.innerHTML = renderToStaticMarkup(
      <TraceDrawerProvider value={{ linkAliases: { [source]: target } }}>
        <AssistantMessage
          text={`[Evidence](${source})`}
          isStreaming={false}
          uiParts={[
            {
              type: "link",
              kind: "download",
              href: target,
              document_uid: "55555555-5555-4555-8555-555555555555",
              file_name: "evidence.pdf",
            },
          ]}
        />
      </TraceDrawerProvider>,
    );
    expect(doc.querySelector("a")?.getAttribute("href")).toBe(target);
  });

  it("does not grant an un-emitted destination through an archive alias", () => {
    const html = renderToStaticMarkup(
      <TraceDrawerProvider value={{ linkAliases: { "/old": "/invented" } }}>
        <AssistantMessage text="[Unverified](/old)" isStreaming={false} />
      </TraceDrawerProvider>,
    );
    expect(html).not.toContain("<a ");
  });

  it("does not rewrite external links through an archive alias", () => {
    const html = renderToStaticMarkup(
      <TraceDrawerProvider value={{ linkAliases: { "https://example.com/file": "/invented" } }}>
        <AssistantMessage text="[External](https://example.com/file)" isStreaming={false} />
      </TraceDrawerProvider>,
    );
    expect(html).toContain('href="https://example.com/file"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});

// Independent counterexample: same-origin absolute spelling was already accepted.
it("resolves copied file aliases with absolute same-origin Markdown", () => {
  const source =
    "/control-plane/v1/spaces/11111111-1111-4111-8111-111111111111/sessions/22222222-2222-4222-8222-222222222222/files/33333333-3333-4333-8333-333333333333/content";
  const target = source
    .replace("22222222-2222-4222-8222-222222222222", "44444444-4444-4444-8444-444444444444")
    .replace("33333333-3333-4333-8333-333333333333", "55555555-5555-4555-8555-555555555555");
  const doc = document.createElement("div");
  doc.innerHTML = renderToStaticMarkup(
    <TraceDrawerProvider value={{ linkAliases: { [source]: target } }}>
      <AssistantMessage
        text={`[Evidence](${new URL(source, window.location.origin).href})`}
        isStreaming={false}
        uiParts={[
          { type: "link", kind: "download", href: target, document_uid: "55555555-5555-4555-8555-555555555555" },
        ]}
      />
    </TraceDrawerProvider>,
  );
  expect(doc.querySelector("a")?.getAttribute("href")).toBe(target);
});
it("resolves copied document aliases under the configured basename", () => {
  const source = "/documents/33333333-3333-4333-8333-333333333333";
  const target = "/documents/55555555-5555-4555-8555-555555555555";
  const doc = document.createElement("div");
  doc.innerHTML = renderToStaticMarkup(
    <TraceDrawerProvider value={{ linkAliases: { [source]: target } }}>
      <AssistantMessage
        text={`[Evidence](${source})`}
        isStreaming={false}
        uiParts={[
          { type: "link", kind: "citation", href: target, document_uid: "55555555-5555-4555-8555-555555555555" },
        ]}
      />
    </TraceDrawerProvider>,
  );
  expect(doc.querySelector("a")?.getAttribute("href")).toBe("/fred" + target);
});

it("does not choose a version when normalized alias spellings disagree", () => {
  const source = "/documents/original";
  const absolute = new URL("/fred" + source, window.location.origin).href;
  const html = renderToStaticMarkup(
    <TraceDrawerProvider value={{ linkAliases: { [source]: "/documents/first", [absolute]: "/documents/second" } }}>
      <AssistantMessage
        text={`[Evidence](${source})`}
        isStreaming={false}
        uiParts={[
          { type: "link", kind: "citation", href: "/documents/first" },
          { type: "link", kind: "citation", href: "/documents/second" },
        ]}
      />
    </TraceDrawerProvider>,
  );
  expect(html).not.toContain("<a ");
});
