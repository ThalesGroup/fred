// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Directory, MySpace } from "../../../../slices/controlPlane/controlPlaneOpenApi";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  query: vi.fn(),
  preview: vi.fn(),
  download: vi.fn(),
  openFolder: vi.fn(),
  error: false,
  directory: undefined as Directory | undefined,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useEntriesQuery: (args: unknown) => {
    h.query(args);
    return { currentData: h.directory, isError: h.error };
  },
}));
vi.mock("../../../../components/documents/common/useDocumentCommands", () => ({
  useDocumentCommands: () => ({ preview: h.preview, previewTarget: null, closePreview: vi.fn() }),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock("@shared/molecules/DocumentPreviewDrawer/DocumentPreviewDrawer", () => ({ default: () => null }));
vi.mock("@rework/features/imports/managerDocuments", () => ({
  presentManagerDocument: (document: unknown) => document,
  downloadManagerDocument: h.download,
}));
import { DocumentSourceSearch } from "./DocumentSourceSearch";

const source: MySpace = {
  id: "org",
  name: "Acme",
  kind: "organization",
  organization_id: "org",
  roles: ["member"],
  path: ["org"],
  selectable: false,
  description: null,
  parent_id: null,
  personal_owner: null,
  has_process: false,
};
let root: Root;
let container: HTMLDivElement;
const render = () =>
  act(() => root.render(<DocumentSourceSearch source={source} local search="report" onOpenFolder={h.openFolder} />));
beforeEach(() => {
  vi.clearAllMocks();
  h.error = false;
  h.download.mockResolvedValue(undefined);
  h.directory = {
    items: [
      {
        kind: "document",
        data: {
          id: "document",
          name: "report.pdf",
          folder_id: "folder",
          space_id: "org",
          size: 12,
          mime: "application/pdf",
          created_at: "",
          created_by: "member",
          sha256: "",
          retrievable: false,
          retrievable_pending: false,
        },
      },
    ],
    total: 45,
    offset: 0,
    limit: 20,
    ancestors: [],
    agents: {},
    deliverables: {},
    processing: {},
    uploaders: {},
    with_subfolders: [],
    processing_enabled: false,
    can_write: true,
    folder_paths: { folder: "Policy / Current" },
  };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("uses the source drive's recursive search and server pagination", () => {
  render();
  expect(h.query).toHaveBeenLastCalledWith({
    id: "org",
    search: "report",
    searchAllDocuments: true,
    offset: 0,
    limit: 20,
    order: "name_asc",
  });
  const next = container.querySelector<HTMLButtonElement>('[aria-label="dataTable.pagination.next"]');
  expect(next).not.toBeNull();
  act(() => next!.click());
  expect(h.query).toHaveBeenLastCalledWith(expect.objectContaining({ id: "org", offset: 20 }));
});

it("reads and downloads the source document and opens its real folder without mutation controls", async () => {
  render();
  act(() =>
    [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "report.pdf")!
      .click(),
  );
  expect(h.preview).toHaveBeenCalledWith(h.directory!.items[0].data);
  act(() =>
    [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Policy / Current")!
      .click(),
  );
  expect(h.openFolder).toHaveBeenCalledWith("folder");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="rework.resources.action.download: report.pdf"]')!.click(),
  );
  expect(h.download).toHaveBeenCalledWith(h.directory!.items[0].data);
  expect(container.textContent).not.toMatch(/rename|delete|addFile/);
});

it("withdraws cached results when the source access check fails", () => {
  render();
  h.error = true;
  render();
  expect(container.textContent).not.toContain("report.pdf");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});
