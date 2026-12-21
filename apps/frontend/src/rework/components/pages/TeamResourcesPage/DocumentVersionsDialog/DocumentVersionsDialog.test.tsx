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
  error: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock("@rework/features/imports/useManagerImports", () => ({ useManagerImports: () => ({ tasks: [] }) }));
vi.mock("react-redux", () => ({ useDispatch: () => h.dispatch }));
vi.mock("@rework/features/imports/managerImportRun", () => ({
  runManagerImport: h.add,
  managerImportsSnapshot: () => [],
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showSuccess: h.success, showError: h.error }),
}));
vi.mock("@rework/features/imports/managerDocuments", () => ({ downloadManagerDocument: h.download }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useVersionsQuery: () => ({ currentData: h.versions, isError: false }),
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
      <DocumentVersionsDialog
        document={{ id: "doc-1", name: "Offre.pdf", space_id: "space", folder_id: "folder" }}
        canWrite={canWrite}
        onClose={vi.fn()}
      />,
    ),
  );
const labelled = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(`[aria-label="${label}"]`)];

beforeEach(() => {
  h.versions = [version("v2", true), version("v1", false)];
  for (const mock of [h.add, h.copy, h.download, h.success, h.error]) mock.mockReset();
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

const refused = (code: string) => ({ unwrap: () => Promise.reject({ status: 409, data: { code, detail: code } }) });
const stored = (processing: unknown = null) => ({ unwrap: async () => ({ processing }) });
const key = (mock: typeof h.add, call: number) => mock.mock.calls[call][0]["Idempotency-Key"];

it("adds a reselected file through the durable import journal", async () => {
  h.add
    .mockRejectedValueOnce({ status: 409, data: { code: "version_pending" } })
    .mockResolvedValue([{ status: "stored", processing: { status: "pending" } }]);
  render(true);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(input.accept).toBe(".pdf");
  const choose = () =>
    act(async () => {
      const file = new File(["v3"], "Offre v3.pdf", { type: "application/pdf" });
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  await choose();
  expect(h.add).toHaveBeenCalledWith(h.dispatch, "space", [
    expect.objectContaining({
      documentId: "doc-1",
      folderId: "folder",
      file: expect.any(File),
    }),
  ]);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("rework.writeFailure.version_pending");
  await choose();
  expect(h.add.mock.calls[0][2][0].file).not.toBe(h.add.mock.calls[1][2][0].file);
  expect(h.success).toHaveBeenCalledWith({
    summary: "rework.resources.versions.added",
    detail: "rework.resources.versions.processing",
  });
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("restores the same version twice, each time as its own request", async () => {
  h.copy.mockReturnValueOnce(refused("transfer_capacity")).mockReturnValue(stored());
  render(true);
  const restore = () => act(async () => labelled("rework.resources.versions.restore")[0].click());
  await restore();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("rework.writeFailure.transfer_capacity");
  await restore();
  await restore();
  expect(key(h.copy, 1)).toBe(key(h.copy, 0));
  expect(key(h.copy, 2)).not.toBe(key(h.copy, 1));
  expect(h.success).toHaveBeenCalledTimes(2);
});

it("takes no file while the journal is sending a version", async () => {
  let finish!: (value: unknown) => void;
  h.add.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render(true);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  act(() => {
    Object.defineProperty(input, "files", { value: [new File(["v3"], "Offre.pdf")], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(input.closest("button")?.disabled).toBe(true);
  await act(async () => finish([{ status: "stored" }]));
  expect(input.closest("button")?.disabled).toBe(false);
});

it("says a failed download in a notice, and that only the latest versions are listed", async () => {
  h.download.mockRejectedValue(new Error("gone"));
  h.versions = Array.from({ length: 50 }, (_, index) => version(`v${index}`, index === 0));
  render(true);
  await act(async () => labelled("rework.resources.versions.download")[1].click());
  expect(h.error).toHaveBeenCalledWith({ summary: "rework.resources.toast.downloadError" });
  expect(document.querySelector("[aria-invalid]")).toBeNull();
  expect(document.body.textContent).toContain("rework.resources.versions.cap");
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
