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

// Regression coverage: DocumentViewer's markdown fetch effect used to have no
// cancellation guard, so switching `documentUid` before the in-flight fetch
// resolved let a slower, superseded response win the race and overwrite the
// newer document's content (and its derived-title callback) via a stale
// `.then()`. Fixed by tracking a `cancelled` flag in the effect's cleanup.

import { act, type ReactNode, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MetadataPreview } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// MarkdownRenderer pulls in mermaid/katex/react-markdown — irrelevant to this
// race and heavy to render. Stub it down to the one thing this test asserts on:
// the raw text it was handed.
vi.mock("@shared/molecules/MarkdownRenderer/MarkdownRenderer", () => ({
  MarkdownRenderer: ({
    text,
    imageRenderer: Image,
  }: {
    text: string;
    imageRenderer?: ComponentType<{ src: string }>;
  }) => (
    <>
      <p data-testid="content">{text}</p>
      {text === "embedded-image" && Image && <Image src="embedded.png" />}
    </>
  ),
}));

vi.mock("./ManagerPreviewImage", () => ({
  ManagerPreviewImage: ({ documentUid, sessionId, src }: { documentUid: string; sessionId?: string; src?: string }) => (
    <img data-document={documentUid} data-session={sessionId} data-artifact={src} alt="preview" />
  ),
}));

// Deferred promises so each documentUid's fetch can be resolved independently,
// in whatever order the test chooses — that's how we force the out-of-order
// resolution the real bug depended on.
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const pending = new Map<string, ReturnType<typeof deferred<string>>>();
const fetchBlob = vi.hoisted(() => vi.fn());
vi.mock("../../../../../utils/downloadUtils", () => ({ fetchAuthedBlob: fetchBlob }));
const fetchPreview = vi.fn((arg: { id: string; artifact: string }) => {
  let entry = pending.get(arg.id);
  if (!entry) {
    entry = deferred<string>();
    pending.set(arg.id, entry);
  }
  return { unwrap: () => entry.promise };
});

vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useLazyPreviewQuery: () => [fetchPreview],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// The PDF path pulls in react-pdf and a pdf.js worker; the markdown-mode tests
// only need to observe WHICH renderer was chosen.
vi.mock("../../../../../common/PdfStreamingDocumentViewer", () => ({
  PdfStreamingDocumentViewer: ({ documentUid, sourceUrl }: { documentUid: string; sourceUrl?: string }) => (
    <p data-testid="pdf" data-source={sourceUrl}>{`pdf:${documentUid}`}</p>
  ),
}));

import { DocumentViewer } from "./DocumentViewer";

let container: HTMLDivElement;
let root: Root;

function renderViewer(documentUid: string, onLoaded: (content: string) => void) {
  act(() => {
    root.render(<DocumentViewer documentUid={documentUid} onMarkdownLoaded={onLoaded} />);
  });
}

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  pending.clear();
  fetchPreview.mockClear();
  fetchBlob.mockReset();
});

it.each([undefined, "session"])("reads the literal TXT original in its own scope (%s)", async (sessionId) => {
  container = document.createElement("div");
  root = createRoot(container);
  const text = "# Résultat\n<img src=x>";
  fetchBlob.mockResolvedValue(new Blob([text]));
  await act(async () =>
    root.render(
      <DocumentViewer
        documentUid="doc"
        fileName="source.txt"
        sessionId={sessionId}
        originalUrl={sessionId && "/scoped/attachment"}
        view="file"
      />,
    ),
  );
  expect(fetchBlob).toHaveBeenCalledWith(sessionId ? "/scoped/attachment" : "/control-plane/v1/documents/doc/content");
  expect(container.querySelector("pre")?.textContent).toBe(text);
  expect(container.querySelector("img")).toBeNull();
  expect(fetchPreview).not.toHaveBeenCalled();
});

describe("workspace text previews", () => {
  it.each(["notes.txt", "response.md", "matrix.csv"])(
    "renders %s as literal text without requesting a CP preview",
    async (fileName) => {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      const text = "# Résultat\na,b\n<img src=x onerror=alert(1)>";
      fetchBlob.mockResolvedValue(new Blob([text]));
      const loaded = vi.fn();
      await act(async () =>
        root.render(
          <DocumentViewer
            documentUid="workspace-file"
            fileName={fileName}
            sourceUrl="/pod/workspace/content?path=file"
            sourceFormat="text"
            onLoaded={loaded}
          />,
        ),
      );
      expect(container.querySelector("pre")?.textContent).toBe(text);
      expect(container.querySelector("img")).toBeNull();
      expect(container.querySelector('[data-testid="pdf"]')).toBeNull();
      expect(fetchPreview).not.toHaveBeenCalled();
      expect(loaded).toHaveBeenCalledOnce();
    },
  );
  it("bounds the preview and tells the user when the content is truncated", async () => {
    container = document.createElement("div");
    root = createRoot(container);
    fetchBlob.mockResolvedValue(new Blob(["a".repeat(300_000)]));
    await act(async () => root.render(<DocumentViewer documentUid="large" sourceUrl="/large" sourceFormat="text" />));
    expect(container.querySelector("pre")?.textContent).toHaveLength(256 * 1024);
    expect(container.textContent).toContain("previewTruncated");
  });
  it("reports an unauthorized read without showing its response body", async () => {
    container = document.createElement("div");
    root = createRoot(container);
    const error = new Error("Download failed (404)");
    fetchBlob.mockRejectedValue(error);
    const onError = vi.fn();
    await act(async () =>
      root.render(<DocumentViewer documentUid="refused" sourceUrl="/refused" sourceFormat="text" onError={onError} />),
    );
    expect(container.querySelector("pre")).toBeNull();
    expect(onError).toHaveBeenCalledWith(error);
  });
  it("discards an old file's late response after switching the preview", async () => {
    container = document.createElement("div");
    root = createRoot(container);
    const old = deferred<Blob>();
    fetchBlob.mockReturnValueOnce(old.promise).mockResolvedValueOnce(new Blob(["new"]));
    await act(async () => root.render(<DocumentViewer documentUid="old" sourceUrl="/old" sourceFormat="text" />));
    await act(async () => root.render(<DocumentViewer documentUid="new" sourceUrl="/new" sourceFormat="text" />));
    await act(async () => old.resolve(new Blob(["old"])));
    expect(container.querySelector("pre")?.textContent).toBe("new");
  });
});

describe("DocumentViewer — stale fetch race (out-of-order resolution)", () => {
  it("never lets a slower response for a superseded documentUid overwrite the current one", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const loadedWith: string[] = [];
    const onLoaded = (content: string) => loadedWith.push(content);

    // 1. Open document A — its fetch is now in flight.
    renderViewer("doc-A", onLoaded);
    expect(fetchPreview).toHaveBeenCalledWith({ id: "doc-A", artifact: "raw" });

    // 2. Before A resolves, switch to document B — A's effect cleanup should
    // mark it cancelled; B's fetch is now in flight too.
    renderViewer("doc-B", onLoaded);
    expect(fetchPreview).toHaveBeenCalledWith({ id: "doc-B", artifact: "raw" });

    // 3. B resolves first (plausible: smaller payload / warm cache).
    await act(async () => {
      pending.get("doc-B")!.resolve("content-B");
      await pending.get("doc-B")!.promise;
    });
    expect(container.querySelector('[data-testid="content"]')?.textContent).toBe("content-B");

    // 4. A resolves after B, despite being requested first. Without the
    // cancellation guard this used to overwrite B's already-committed content.
    await act(async () => {
      pending.get("doc-A")!.resolve("content-A");
      await pending.get("doc-A")!.promise;
    });

    expect(container.querySelector('[data-testid="content"]')?.textContent).toBe("content-B");
    // The superseded A response must never have reached the onLoaded callback either
    // — only B's title-derivation call should have fired.
    expect(loadedWith).toEqual(["content-B"]);
  });
});

// The preview drawer's markdown toggle: a PDF must be able to show its markdown
// extraction on demand, and fall back to a readable empty state when the
// ingestion never produced one (the endpoint 404s).
describe("DocumentViewer — markdown mode for a natively-rendered file", () => {
  function render(node: ReactNode) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(node);
    });
  }

  it("renders the PDF viewer for a .pdf when no view is passed (default)", () => {
    render(<DocumentViewer documentUid="doc-pdf" fileName="facture.pdf" />);
    expect(container.querySelector('[data-testid="pdf"]')?.textContent).toBe("pdf:doc-pdf");
  });

  it("keeps native attachment previews in their owning conversation", () => {
    render(<DocumentViewer documentUid="doc-pdf" sessionId="conversation" fileName="file.pdf" />);
    expect(container.querySelector('[data-testid="pdf"]')?.getAttribute("data-source")).toBe(
      "/control-plane/v1/documents/doc-pdf/preview?artifact=native&session_id=conversation",
    );
  });

  it("uses the existing PDF viewer for the catalogue's preview URL", () => {
    render(<DocumentViewer documentUid="deck" fileName="Slides.pptx" sourceUrl="/conversation/files/deck/preview" />);
    expect(container.querySelector('[data-testid="pdf"]')?.getAttribute("data-source")).toBe(
      "/conversation/files/deck/preview",
    );
    expect(fetchPreview).not.toHaveBeenCalled();
  });

  it("reports failed and empty previews to its host without a false success", async () => {
    const onError = vi.fn();
    const onLoaded = vi.fn();
    render(<DocumentViewer documentUid="failed" fileName="notes.md" onError={onError} onLoaded={onLoaded} />);
    await act(async () => pending.get("failed")!.reject({ status: 503 }));
    expect(onError).toHaveBeenCalledWith({ status: 503 });
    act(() =>
      root.render(<DocumentViewer documentUid="empty" fileName="notes.md" onError={onError} onLoaded={onLoaded} />),
    );
    await act(async () => pending.get("empty")!.resolve(""));
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onLoaded).not.toHaveBeenCalled();
  });

  it("renders the markdown extraction for that same .pdf when view is raw", async () => {
    render(<DocumentViewer documentUid="doc-pdf" fileName="facture.pdf" view="raw" />);
    expect(container.querySelector('[data-testid="pdf"]')).toBeNull();
    expect(fetchPreview).toHaveBeenCalledWith({ id: "doc-pdf", artifact: "raw" });

    await act(async () => {
      pending.get("doc-pdf")!.resolve("# Facture");
      await pending.get("doc-pdf")!.promise;
    });
    expect(container.querySelector('[data-testid="content"]')?.textContent).toBe("# Facture");
  });

  it("shows an unavailable notice — not document text — when no markdown was generated", async () => {
    render(<DocumentViewer documentUid="doc-nomd" fileName="facture.pdf" view="raw" />);
    await act(async () => {
      pending.get("doc-nomd")!.reject(new Error("404"));
      await pending.get("doc-nomd")!.promise.catch(() => undefined);
    });

    expect(container.querySelector('[data-testid="content"]')).toBeNull();
    expect(container.textContent).toContain("rework.resources.preview.markdownUnavailable");
  });
});

describe("DocumentViewer - structured email facts", () => {
  it("reads the published metadata with conversation scope and renders facts as text", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const loaded = vi.fn();
    act(() =>
      root.render(
        <DocumentViewer
          documentUid="mail"
          sessionId="conversation"
          fileName="message.EML"
          view="metadata"
          onMarkdownLoaded={loaded}
        />,
      ),
    );
    expect(fetchPreview).toHaveBeenCalledWith({ id: "mail", artifact: "metadata", sessionId: "conversation" });
    await act(async () => {
      pending.get("mail")!.resolve(
        JSON.stringify({
          identity: { title: '<img src=x onerror="attack()">', author: "Paul", created: "2026-10-27T10:30:00+01:00" },
          extensions: { email: { to: ["Alice", "Bob"], cc: [], message_id: "<external>", in_reply_to: null } },
        } satisfies MetadataPreview),
      );
    });
    expect(container.textContent).toContain('<img src=x onerror="attack()">');
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("Paul");
    expect(container.textContent).toContain("Alice; Bob");
    expect(container.textContent).toContain("2026-10-27T10:30:00+01:00");
    expect(container.textContent).toContain("rework.resources.preview.email.missing");
    expect(loaded).not.toHaveBeenCalled();
  });

  it("keeps old documents without extracted headers readable with an explicit empty state", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<DocumentViewer documentUid="old-mail" fileName="message.msg" view="metadata" />));
    await act(async () => {
      pending.get("old-mail")!.resolve(JSON.stringify({ identity: {}, extensions: null }));
    });
    expect(container.textContent).toContain("rework.resources.preview.email.unavailable");
  });
});

it("places the published image before its description and passes the session to embedded Markdown images", async () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <DocumentViewer
        documentUid="image"
        sessionId="private-session"
        fileName="photo.svg"
        previewPath="image-preview.png"
      />,
    ),
  );
  await act(async () => pending.get("image")!.resolve("embedded-image"));
  const images = container.querySelectorAll("img");
  expect(images).toHaveLength(2);
  expect(images[0].getAttribute("data-artifact")).toBe("image-preview.png");
  expect(images[1].getAttribute("data-artifact")).toBe("embedded.png");
  for (const image of images) expect(image.getAttribute("data-session")).toBe("private-session");
  expect(
    images[0].compareDocumentPosition(container.querySelector('[data-testid="content"]')!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
