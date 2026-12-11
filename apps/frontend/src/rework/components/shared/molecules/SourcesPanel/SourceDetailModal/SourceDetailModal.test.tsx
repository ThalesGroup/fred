// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import fr from "../../../../../../locales/fr/translation.json";
import { SourceDetailModal } from "./SourceDetailModal";
import type { VectorSearchHit } from "../../../../../../slices/runtime/runtimeOpenApi";
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key.split(".").reduce((value: any, part) => value?.[part], fr) ?? key }),
}));
vi.mock("../../../../../../common/config", () => ({ getConfig: () => ({ frontend_basename: "/" }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
});
it("localizes source metadata and actions without displaying a managed repository reference", async () => {
  const source: VectorSearchHit = {
    uid: "document-id",
    title: "Guide Atlas",
    file_name: "atlas.md",
    content: "An extract",
    score: 0.9,
    repository: "manager:space-id:folder-id",
    section: "Configuration",
    mime_type: "text/markdown",
  };
  root = createRoot(container);
  await act(async () => root.render(<SourceDetailModal source={source} index={1} onClose={vi.fn()} />));
  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Fichier");
  expect(dialog.textContent).toContain("Extrait");
  expect(dialog.textContent).toContain("Ouvrir le document");
  expect(dialog.textContent).not.toContain("manager:");
  expect(dialog.textContent).not.toContain("Dépôt");
  expect(dialog.querySelector('[aria-label="Fermer"]')).not.toBeNull();
  expect(dialog.querySelector("a")?.getAttribute("href")).toContain("/documents/document-id?title=Guide+Atlas");
  expect(source.repository).toBe("manager:space-id:folder-id");
});

it("keeps the historical excerpt without offering to open an unavailable file", async () => {
  const source: VectorSearchHit = {
    uid: "source-document-id",
    title: "Guide Atlas",
    content: "The original excerpt",
    page: 12,
    score: 0.9,
    unavailable: true,
  };
  root = createRoot(container);
  await act(async () => root.render(<SourceDetailModal source={source} index={1} onClose={vi.fn()} />));
  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("The original excerpt");
  expect(dialog.textContent).toContain("12");
  expect(dialog.textContent).toContain("Le fichier n'est plus disponible");
  expect(dialog.querySelector("a")).toBeNull();
});
