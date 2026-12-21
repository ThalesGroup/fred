// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { browse } = vi.hoisted(() => ({ browse: vi.fn() }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({ useLazyEntriesQuery: () => [browse] }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("@shared/molecules/Dialog/Dialog", () => ({
  Dialog: ({
    children,
    onConfirm,
    confirmDisabled,
  }: {
    children: ReactNode;
    onConfirm: () => void;
    confirmDisabled: boolean;
  }) => (
    <div>
      {children}
      <button disabled={confirmDisabled} onClick={onConfirm}>
        Confirm
      </button>
    </div>
  ),
}));
import { LinkDeliverableDialog } from "./LinkDeliverableDialog";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const doc = (id: string) => ({
  kind: "document",
  data: { id, name: `${id}.pdf`, created_at: "2026-01-01T00:00:00Z", created_by: "alice", folder_id: "nested" },
});
const page = (items: unknown[], total = items.length) => ({
  items,
  total,
  ancestors: [],
  uploaders: { alice: "Alice" },
  with_subfolders: [],
  can_write: true,
  processing_enabled: true,
  folder_paths: { nested: "Parent/Nested" },
});
let container: HTMLDivElement;
let root: Root;
const link = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  browse.mockReset();
  link.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});
async function render(spaceId = "project") {
  await act(async () =>
    root.render(
      <LinkDeliverableDialog open spaceId={spaceId} deliverableName="Report" onCancel={() => {}} onLink={link} />,
    ),
  );
}
async function search(value: string) {
  const input = container.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(250));
}

it("searches the whole project without a folder crawl and links a result beyond the first page with its path", async () => {
  browse.mockImplementation(({ search, offset }) => ({
    unwrap: async () =>
      !search
        ? page([{ kind: "folder", data: { id: "uncrawled", name: "Unopened" } }])
        : page(offset ? [doc("last-report")] : Array.from({ length: 200 }, (_, i) => doc(`report-${i}`)), 201),
  }));
  await render();
  await search("report");
  expect(browse).toHaveBeenCalledTimes(2);
  expect(browse).toHaveBeenLastCalledWith(
    expect.objectContaining({ search: "report", searchAllDocuments: true, parentId: undefined, limit: 200 }),
  );
  expect(container.textContent).toContain("Parent / Nested");
  expect(container.textContent).toContain("Alice");
  const more = [...container.querySelectorAll("button")].find((button) => button.textContent === "dataHub.loadMore")!;
  await act(async () => more.click());
  const last = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("last-report.pdf"),
  )!;
  expect(last).toBeDefined();
  await act(async () => last.click());
  await act(async () =>
    [...container.querySelectorAll("button")].find((button) => button.textContent === "Confirm")!.click(),
  );
  expect(link).toHaveBeenCalledWith("last-report", "last-report.pdf");
  expect(browse).toHaveBeenCalledTimes(3);
});

it("clears old results and selection when the project changes", async () => {
  browse.mockImplementation(({ id, search }) => ({ unwrap: async () => page(search ? [doc(id)] : []) }));
  await render();
  await search("report");
  await act(async () =>
    [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("project.pdf"))!.click(),
  );
  await render("other");
  expect(container.textContent).not.toContain("project.pdf");
  expect([...container.querySelectorAll("button")].find((button) => button.textContent === "Confirm")!.disabled).toBe(
    true,
  );
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(container.textContent).toContain("other.pdf");
});
