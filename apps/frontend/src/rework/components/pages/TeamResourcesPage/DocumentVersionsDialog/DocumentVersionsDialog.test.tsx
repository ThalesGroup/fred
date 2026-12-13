// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentVersion } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import en from "../../../../../locales/en/translation.json";
import fr from "../../../../../locales/fr/translation.json";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  versions: [] as unknown[],
  add: vi.fn(),
  copy: vi.fn(),
  download: vi.fn(),
  success: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showSuccess: h.success }) }));
vi.mock("@rework/features/imports/managerDocuments", () => ({ downloadManagerDocument: h.download }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useVersionsQuery: () => ({ currentData: h.versions, isError: false }),
  useAddVersionMutation: () => [h.add, { isLoading: false }],
  useCopyVersionMutation: () => [h.copy, { isLoading: false }],
}));

import { DocumentVersionsDialog } from "./DocumentVersionsDialog";

const version = (id: string, current: boolean): DocumentVersion => ({
  id,
  current,
  size: 12,
  mime: "application/pdf",
  sha256: "0".repeat(64),
  added_at: "2026-12-13T10:00:00Z",
  added_by: "alice",
  added_by_name: "Alice",
  agent_name: current ? "Archiviste" : null,
  kept_until: current ? null : "2026-12-20T10:00:00Z",
});

let host: HTMLDivElement;
let root: Root;
const render = (canWrite: boolean) =>
  act(() =>
    root.render(
      <DocumentVersionsDialog document={{ id: "doc-1", name: "Offre.pdf" }} canWrite={canWrite} onClose={vi.fn()} />,
    ),
  );
const labelled = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(`[aria-label="${label}"]`)];

beforeEach(() => {
  h.versions = [version("v2", true), version("v1", false)];
  for (const mock of [h.add, h.copy, h.download, h.success]) mock.mockReset();
  h.download.mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("lists the current version and the kept ones, downloads any, restores only a previous one", async () => {
  h.copy.mockReturnValue({ unwrap: async () => ({ processing: null }) });
  render(true);
  expect(document.body.textContent).toContain("rework.resources.versions.current");
  expect(document.body.textContent).toContain("rework.resources.versions.keptUntil");
  const restore = labelled("rework.resources.versions.restore");
  expect(restore).toHaveLength(1);
  await act(async () => labelled("rework.resources.versions.download")[1].click());
  expect(h.download).toHaveBeenCalledWith({ id: "doc-1", name: "Offre.pdf", size: 12 }, "v1");
  await act(async () => restore[0].click());
  expect(h.copy).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "doc-1",
      newVersion: { source_document_id: "doc-1", version_id: "v1", replaces: "v2" },
    }),
  );
  expect(h.success).toHaveBeenCalledWith(expect.objectContaining({ summary: "rework.resources.versions.restored" }));
});

it("adds a dropped file as a new version, and says why one is refused", async () => {
  h.add.mockReturnValueOnce({ unwrap: async () => ({ processing: { status: "pending" } }) }).mockReturnValueOnce({
    unwrap: () => Promise.reject({ status: 409, data: { code: "processing_active", detail: "busy" } }),
  });
  render(true);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(input.accept).toBe(".pdf");
  const file = new File(["v3"], "Offre v3.pdf", { type: "application/pdf" });
  const choose = () =>
    act(async () => {
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  await choose();
  expect(h.add).toHaveBeenCalledWith(expect.objectContaining({ id: "doc-1", fileUpload: { file } }));
  expect(h.success).toHaveBeenCalledWith({
    summary: "rework.resources.versions.added",
    detail: "rework.resources.versions.processing",
  });
  await choose();
  // Retrying the same file replays its key.
  expect(h.add.mock.calls[1][0]["Idempotency-Key"]).toBe(h.add.mock.calls[0][0]["Idempotency-Key"]);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("rework.resources.versions.busy");
});

it("only lists and downloads for a reader", () => {
  render(false);
  expect(document.querySelector('input[type="file"]')).toBeNull();
  expect(labelled("rework.resources.versions.restore")).toHaveLength(0);
  expect(labelled("rework.resources.versions.download")).toHaveLength(2);
});

it("words every version message in both languages", () => {
  for (const locale of [en, fr]) {
    expect(Object.keys(locale.rework.resources.versions).sort()).toEqual(
      Object.keys(en.rework.resources.versions).sort(),
    );
    expect(locale.rework.resources.action.versions).toBeTruthy();
  }
});
