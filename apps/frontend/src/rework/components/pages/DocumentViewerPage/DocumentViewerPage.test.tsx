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

// A citation opens a document at the passage it quotes, and that passage lives in
// the markdown extraction. Once office documents gained a native render, this page
// had to keep a route back to that extraction — otherwise a render failure leaves
// the reader staring at an error where the cited text used to be.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const searchParams = vi.hoisted(() => ({ current: new URLSearchParams() }));
const metadataState = vi.hoisted(() => ({ value: undefined as string | undefined, query: vi.fn() }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  usePreviewQuery: (args: unknown, options: unknown) => {
    metadataState.query(args, options);
    return { currentData: metadataState.value };
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("react-router-dom", () => ({
  useParams: () => ({ uid: "doc-1" }),
  useSearchParams: () => [searchParams.current],
  useNavigate: () => vi.fn(),
}));
vi.mock("@shared/organisms/DocumentViewer/DocumentViewer", () => ({
  DocumentViewer: ({ view }: { view?: string }) => <div data-testid="viewer" data-view={view ?? "none"} />,
  DocumentViewerModeToggle: ({ onChange }: { onChange: (v: string) => void }) => (
    <button data-testid="mode-toggle" onClick={() => onChange("raw")} />
  ),
}));

import DocumentViewerPage from "./DocumentViewerPage.tsx";

let container: HTMLDivElement;
let root: Root;

function renderFor(fileName: string) {
  searchParams.current = new URLSearchParams({ file: fileName });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<DocumentViewerPage />);
  });
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  metadataState.value = undefined;
});

describe("DocumentViewerPage", () => {
  it.each(["rapport.docx", "ventes.csv", "Stock.xlsx", "notes.txt"])(
    "opens the original and offers ingestion output for %s",
    (fileName) => {
      renderFor(fileName);

      const toggle = container.querySelector('[data-testid="mode-toggle"]');
      expect(toggle).not.toBeNull();
      expect(container.querySelector('[data-testid="viewer"]')?.getAttribute("data-view")).toBe("file");

      act(() => {
        toggle?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(container.querySelector('[data-testid="viewer"]')?.getAttribute("data-view")).toBe("raw");
    },
  );

  it("offers no toggle for a format that only ever renders as markdown", () => {
    renderFor("notes.md");

    expect(container.querySelector('[data-testid="mode-toggle"]')).toBeNull();
    // `view` stays undefined so DocumentViewer keeps its single-strategy behaviour.
    expect(container.querySelector('[data-testid="viewer"]')?.getAttribute("data-view")).toBe("none");
  });
});

it("keeps the email filename in the header and exposes the existing mode control", () => {
  renderFor("mail-001.eml");
  searchParams.current.set("title", "Offre Atlas");
  act(() => root.render(<DocumentViewerPage />));
  expect(container.querySelector("header")?.textContent).toContain("mail-001.eml");
  expect(container.querySelector("header")?.textContent).not.toContain("Offre Atlas");
  expect(container.querySelector('[data-testid="mode-toggle"]')).not.toBeNull();
});

it("loads a direct document's extracted title without displaying its routing UUID", () => {
  renderFor("");
  expect(container.querySelector("header")?.textContent).not.toContain("doc-1");
  expect(metadataState.query).toHaveBeenLastCalledWith({ id: "doc-1", artifact: "metadata" }, { skip: false });
  metadataState.value = JSON.stringify({ identity: { title: "Guide Atlas" } });
  act(() => root.render(<DocumentViewerPage />));
  expect(container.querySelector("header")?.textContent).toContain("Guide Atlas");
});
it("uses the original filename from metadata on direct links", () => {
  metadataState.value = JSON.stringify({ identity: { document_name: "Stock.xlsx" } });
  renderFor("");
  expect(container.querySelector("header")?.textContent).toContain("Stock.xlsx");
  expect(container.querySelector('[data-testid="viewer"]')?.getAttribute("data-view")).toBe("file");
});

it("keeps citation metadata and suppresses managed repository identities from the information drawer", () => {
  renderFor("atlas.md");
  searchParams.current = new URLSearchParams({ title: "Guide Atlas", repo: "manager:space:folder" });
  act(() => root.render(<DocumentViewerPage />));
  expect(metadataState.query).toHaveBeenLastCalledWith(expect.anything(), { skip: true });
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="chatbot.sourceDetails.information"]')!.click());
  expect(container.textContent).toContain("Guide Atlas");
  expect(document.body.textContent).not.toContain("manager:");
  expect(document.body.textContent).not.toContain("doc-1");
});
it("keeps a document fallback when extracted metadata is missing or invalid", () => {
  metadataState.value = "invalid metadata";
  renderFor("");
  expect(container.querySelector("header")?.textContent).toContain("chatbot.sourceDetails.title");
  expect(container.querySelector("header")?.textContent).not.toContain("doc-1");
});
