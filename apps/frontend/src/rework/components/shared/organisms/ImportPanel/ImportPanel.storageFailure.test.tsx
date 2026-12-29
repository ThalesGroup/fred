// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A file that could not be stored, or added as a version, says why in the words every
// document write uses.

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { taskSlice } from "../../../../features/tasks/taskSlice";
import type { TaskViewModel } from "../../../../features/tasks/taskTypes";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const probe = vi.hoisted(() => ({
  tasks: [] as unknown[],
  retry: vi.fn(),
  dismiss: vi.fn(),
  error: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("@shared/molecules/TaskCard/TaskCard", () => ({
  TaskCard: ({
    statusDetail,
    actions,
    onAcknowledge,
    acknowledging,
  }: {
    statusDetail?: string | null;
    actions?: ReactNode;
    onAcknowledge: () => void;
    acknowledging?: boolean;
  }) => (
    <div>
      <span data-detail>{statusDetail}</span>
      {actions}
      <button aria-label="dismiss" disabled={acknowledging} onClick={onAcknowledge}>
        dismiss
      </button>
    </div>
  ),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: probe.error }) }));
vi.mock("../../../../features/tasks/useTaskAcknowledgement", () => ({
  useTaskAcknowledgement: () => ({ acknowledge: vi.fn(), isAcknowledging: () => false }),
}));
vi.mock("../../../../features/imports/useManagerImports", () => ({
  useManagerImports: () => ({ tasks: probe.tasks, error: false }),
}));

vi.mock("../../../../features/imports/managerImportRun", async (original) => ({
  ...(await original<typeof import("../../../../features/imports/managerImportRun")>()),
  managerVersionFailed: (key: string) => key === "version",
  managerCanRetryWithoutFile: (key: string) => key !== "version",
  managerAwaitsFile: (key: string) => key === "resend",
  retryManagerImport: probe.retry,
  dismissManagerImport: probe.dismiss,
}));

import { ImportPanel } from "./ImportPanel";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  probe.retry.mockReset().mockResolvedValue(undefined);
  probe.dismiss.mockReset().mockResolvedValue(undefined);
  probe.error.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const upload = (taskId: string, step: string, error: string): TaskViewModel => ({
  taskId,
  kind: "document_upload",
  target: { type: "document", id: taskId, label: `${taskId}.pdf` },
  owner: "me",
  localOnly: true,
  state: "failed",
  progress: null,
  step,
  error,
  lastSeq: -1,
  stage: "upload",
  teamId: "space",
  conflict: null,
  registeredAt: 1,
  terminalAt: 2,
  acknowledgedAt: null,
  warnings: null,
  untracked: false,
});

it("names each storage failure by its code, and an unverified result as such", () => {
  const codes = [
    "version_pending",
    "retrieval_pending",
    "extension_changed",
    "knowledge_base_managed",
    "upload_timeout",
  ];
  probe.tasks = [
    ...codes.map((code) => upload(code, "failed", code)),
    upload("unsure", "uncertain", "storage_unavailable"),
  ];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <Provider store={configureStore({ reducer: { tasks: taskSlice.reducer } })}>
        <ImportPanel managerSpaceId="space" />
      </Provider>,
    ),
  );
  act(() => container.querySelector("button")!.click());
  const details = [...container.querySelectorAll("[data-detail]")].map((node) => node.textContent);
  expect(details.sort()).toEqual(
    [...codes.map((code) => `rework.writeFailure.${code}`), "rework.documentStorage.retryFailed"].sort(),
  );
});

it("explains that the previous version remains active without offering a candidate retry", () => {
  probe.tasks = [{ ...upload("version", "processing", "worker_failed"), stage: "analysis" }];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <Provider store={configureStore({ reducer: { tasks: taskSlice.reducer } })}>
        <ImportPanel managerSpaceId="space" />
      </Provider>,
    ),
  );
  act(() => container.querySelector("button")!.click());
  expect(container.querySelector("[data-detail]")?.textContent).toBe("rework.resources.versions.failed");
  expect(container.querySelector('[aria-label="rework.imports.retry.action"]')).toBeNull();
  expect(container.querySelector('[aria-label="rework.imports.resend.action"]')).toBeNull();
});

function openFailed(id: string) {
  probe.tasks = [upload(id, "failed", "storage_unavailable")];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <Provider store={configureStore({ reducer: { tasks: taskSlice.reducer } })}>
        <ImportPanel managerSpaceId="space" />
      </Provider>,
    ),
  );
  act(() => container.querySelector("button")!.click());
}

it("retries the durable receipt and reports a refusal without dismissing it", async () => {
  openFailed("retry");
  probe.retry.mockRejectedValueOnce(new Error("unavailable"));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="rework.imports.retry.action"]')!.click(),
  );
  expect(probe.retry).toHaveBeenCalledWith(expect.any(Function), "retry");
  expect(probe.error).toHaveBeenCalledWith({ summary: "rework.documentStorage.retryFailed" });
  expect(container.querySelector("[data-detail]")).not.toBeNull();
  expect(probe.dismiss).not.toHaveBeenCalled();
});
it("hands the chosen replacement file to exactly its durable import", async () => {
  openFailed("resend");
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="rework.imports.resend.action"]')!.click());
  const file = new File(["original"], "resend.pdf");
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(probe.retry).toHaveBeenCalledWith(expect.any(Function), "resend", file);
  expect(probe.dismiss).not.toHaveBeenCalled();
});
it("keeps a failed acknowledgement visible and allows a later successful dismissal", async () => {
  openFailed("dismiss");
  let reject: (error: Error) => void;
  probe.dismiss.mockReturnValueOnce(
    new Promise((_, no) => {
      reject = no;
    }),
  );
  const dismiss = () => container.querySelector<HTMLButtonElement>('[aria-label="dismiss"]')!;
  await act(async () => dismiss().click());
  expect(dismiss().disabled).toBe(true);
  await act(async () => reject!(new Error("offline")));
  expect(dismiss().disabled).toBe(false);
  expect(probe.error).toHaveBeenCalledOnce();
  await act(async () => dismiss().click());
  expect(probe.dismiss).toHaveBeenCalledTimes(2);
  expect(container.querySelector("[data-detail]")).toBeNull();
});
