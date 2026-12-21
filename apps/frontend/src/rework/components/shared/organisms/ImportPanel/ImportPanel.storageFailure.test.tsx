// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A file that could not be stored, or added as a version, says why in the words every
// document write uses.

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, expect, it, vi } from "vitest";
import { taskSlice } from "../../../../features/tasks/taskSlice";
import type { TaskViewModel } from "../../../../features/tasks/taskTypes";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const probe = vi.hoisted(() => ({ tasks: [] as unknown[] }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("@shared/molecules/TaskCard/TaskCard", () => ({
  TaskCard: ({ statusDetail, actions }: { statusDetail?: string | null; actions?: ReactNode }) => (
    <div>
      <span data-detail>{statusDetail}</span>
      {actions}
    </div>
  ),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: vi.fn() }) }));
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
  managerAwaitsFile: () => false,
}));

import { ImportPanel } from "./ImportPanel";

let container: HTMLDivElement;
let root: Root;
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
        <ImportPanel teamId="space" managerSpaceId="space" />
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
        <ImportPanel teamId="space" managerSpaceId="space" />
      </Provider>,
    ),
  );
  act(() => container.querySelector("button")!.click());
  expect(container.querySelector("[data-detail]")?.textContent).toBe("rework.resources.versions.failed");
  expect(container.querySelector('[aria-label="rework.imports.retry.action"]')).toBeNull();
  expect(container.querySelector('[aria-label="rework.imports.resend.action"]')).toBeNull();
});
