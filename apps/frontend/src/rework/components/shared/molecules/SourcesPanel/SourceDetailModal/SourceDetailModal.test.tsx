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

import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import en from "src/locales/en/translation.json";
import fr from "src/locales/fr/translation.json";
import type { VectorSearchHit } from "src/slices/runtime/runtimeOpenApi";
import { SourceDetailModal } from "./SourceDetailModal";

const configState = { frontend_basename: "" };
vi.mock("src/common/config", () => ({ getConfig: () => configState }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

afterEach(() => {
  configState.frontend_basename = "";
  act(() => root.unmount());
  container.remove();
});

async function renderSource(source: Partial<VectorSearchHit>, lng = "fr") {
  const i18n = createInstance();
  await i18n.init({ lng, resources: { en: { translation: en }, fr: { translation: fr } } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <SourceDetailModal
          source={{ uid: "doc-1", title: "Discovery log", content: "", score: 1, ...source }}
          index={1}
          onClose={() => {}}
        />
      </I18nextProvider>,
    );
  });
  return document.querySelector('[role="dialog"]')?.textContent;
}

it("heads a corpus reference with its filename and identifies the embedded metadata and retrieved passage", async () => {
  const fileName = "Annual survey of regional water quality across all monitoring stations.revision-2.pdf";
  const details = await renderSource(
    {
      repository: "fred",
      file_name: fileName,
      title: "Survey results",
      author: "anonymous",
      tag_full_paths: ["Archive / Surveys"],
      page: 7,
      section: "Methods",
      content: "Responses were counted twice.",
    },
    "en",
  );
  const heading = document.querySelector('[role="dialog"] h2');
  expect(heading?.textContent).toBe(fileName);
  expect(heading?.getAttribute("title")).toBe(fileName);
  expect(Array.from(heading!.querySelectorAll("span"), (part) => part.textContent)).toContain(".pdf");
  expect(details).toContain(`File${fileName}`);
  expect(details).toContain("TitleSurvey results");
  expect(details).toContain("Authoranonymous");
  expect(details).toContain("FolderArchive / Surveys");
  expect(details).toContain("Page7");
  expect(details).toContain("SectionMethods");
  expect(details).toContain("ExtractResponses were counted twice.");
});

it.each(["table.csv", "table"])(
  "omits the filename-derived title %s and unavailable author, folder and passage metadata",
  async (title) => {
    const details = await renderSource({ repository: "fred", file_name: "table.csv", title }, "en");
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("table.csv");
    for (const label of ["Title", "Author", "Folder", "Page", "Section", "Extract"]) {
      expect(details).not.toContain(label);
    }
  },
);

it.each([
  { lng: "fr", label: "Dossier", paths: ["Aurora / Medicine"] },
  { lng: "en", label: "Folders", paths: ["Aurora / Medicine", "Shared / Study notes"] },
])("renders the full corpus folder paths in $lng", async ({ lng, label, paths }) => {
  const details = await renderSource({ repository: "fred", tag_full_paths: paths }, lng);
  expect(details).toContain(label);
  expect(details).toContain(paths.join("\n"));
  expect(details).not.toContain("Repository");
  expect(details).not.toContain("fred");
});

it.each([
  ["fr", "Pièce jointe"],
  ["en", "Attachment"],
])("labels chat attachment chunks in %s", async (lng, label) => {
  const details = await renderSource({ file_path: "fast_ingest" }, lng);
  expect(details).toContain(label);
  expect(details).not.toContain("Repository");
});

it("hides the manual import identifier when an older citation has no folder path", async () => {
  const details = await renderSource({ repository: "fred" });
  expect(details).toContain("Discovery log");
  expect(details).not.toContain("Repository");
  expect(details).not.toContain("fred");
});

it.each([
  { file_path: "fast_ingest", repository: "org/project" },
  { repository: "fred", pull_location: "reference.md" },
  { repository: "fred", repo_url: "https://example.test/fred/reference.md" },
])("keeps repository metadata for $repository when folder paths are absent", async (source) => {
  const details = await renderSource(source);
  expect(details).toContain("Repository");
  expect(details).toContain(source.repository);
  expect(details).not.toContain("Pièce jointe");
});

it("links wiki_page sources to their team wiki route with basename", async () => {
  configState.frontend_basename = "/fred/";
  await renderSource(
    {
      type: "wiki_page",
      uid: "architecture-overview",
      title: "Architecture Overview",
      content: "Service layout",
      preview_url: "/team/team-1/wiki/architecture-overview",
    },
    "en",
  );
  const link = document.querySelector('[role="dialog"] a');
  expect(link?.getAttribute("href")).toBe("/fred/team/team-1/wiki/architecture-overview");
});

it("omits the link for wiki_page sources without a preview_url", async () => {
  await renderSource(
    {
      type: "wiki_page",
      uid: "architecture-overview",
      title: "Architecture Overview",
      preview_url: null,
    },
    "en",
  );
  expect(document.querySelector('[role="dialog"] a')).toBeNull();
});

it("keeps linking non-wiki sources to the document viewer", async () => {
  configState.frontend_basename = "/fred";
  await renderSource({ uid: "doc-1", title: "Discovery log" }, "en");
  const link = document.querySelector('[role="dialog"] a');
  expect(link?.getAttribute("href")).toBe("/fred/documents/doc-1?title=Discovery+log");
});
