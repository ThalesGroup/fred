// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { presentManagerDocument } from "../../../rework/features/imports/managerDocuments";
import { useDocumentPreview } from "./useDocumentPreview";
const h = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showInfo: h.info }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
it("opens originals before ingestion and waits for formats that require extraction", async () => {
  let hook: ReturnType<typeof useDocumentPreview>;
  function Harness() {
    hook = useDocumentPreview();
    return <span>{hook.previewTarget?.fileName}</span>;
  }
  const host = document.createElement("div"),
    root = createRoot(host);
  const file = presentManagerDocument({
    id: "doc",
    name: "report.PDF",
    space_id: "space",
    folder_id: "folder",
    created_by: "me",
    created_at: "today",
    mime: "application/pdf",
    size: 2,
    sha256: "a",
    retrievable: false,
    retrievable_pending: false,
  });
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => hook!.preview(file));
    expect(hook!.previewTarget).toEqual({ documentUid: "doc", fileName: "report.PDF" });
    await act(async () => hook!.closePreview());
    expect(hook!.previewTarget).toBeNull();
    for (const name of ["notes.txt", "Stock.XLSX", "items.csv", "list.tsv"]) {
      file.identity.document_name = name;
      await act(async () => hook!.preview(file));
      expect(host.textContent).toBe(name);
      await act(async () => hook!.closePreview());
    }
    file.identity.document_name = "notes.md";
    await act(async () => hook!.preview(file));
    expect(hook!.previewTarget).toBeNull();
    expect(h.info).toHaveBeenCalled();
    file.processing = { stages: { preview: "done" } };
    await act(async () => hook!.preview(file));
    expect(host.textContent).toBe("notes.md");
  } finally {
    await act(async () => root.unmount());
  }
});
