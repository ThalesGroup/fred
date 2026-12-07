// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ stored: null as string | null, save: vi.fn(), refetch: vi.fn(), failed: false }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { used: number; limit: number }) =>
      values?.used !== undefined ? `${values.used}/${values.limit}` : key,
  }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useGetMyContextQuery: () => ({
    currentData: { text: h.stored },
    isFetching: false,
    isError: h.failed,
    refetch: h.refetch,
  }),
  usePutMyContextMutation: () => [h.save, { isLoading: false }],
}));
import UserContextCard, { USER_CONTEXT_MAX_LENGTH } from "./UserContextCard";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  h.stored = null;
  h.failed = false;
  vi.clearAllMocks();
  h.save.mockReturnValue({ unwrap: async () => undefined });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
const render = async () => {
  await act(async () => root.render(<UserContextCard />));
};
const field = () => container.querySelector("textarea")!;
const button = (label: string) =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!;
const type = async (value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), value);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("saves a trimmed context and states that it is private", async () => {
  await render();
  expect(container.textContent).toContain("rework.userContext.visibility");
  await type("  Buyer, prefers tables.  ");
  await act(async () => button("common.save").click());
  expect(h.save).toHaveBeenCalledWith({ setUserContext: { text: "Buyer, prefers tables." } });
});

it("cancels back to the saved text and enforces the limit", async () => {
  h.stored = "Saved.";
  await render();
  await type("😀".repeat(USER_CONTEXT_MAX_LENGTH + 1));
  expect(button("common.save").disabled).toBe(true);
  await act(async () => button("common.cancel").click());
  expect(field().value).toBe("Saved.");
  expect(button("common.cancel").disabled).toBe(true);
});

it("counts Unicode characters without a UTF-16 input limit", async () => {
  await render();
  await type("😀".repeat(USER_CONTEXT_MAX_LENGTH));
  expect(field().hasAttribute("maxlength")).toBe(false);
  expect(container.textContent).toContain("1500/1500");
  expect(button("common.save").disabled).toBe(false);
  await act(async () => button("common.save").click());
  expect(h.save).toHaveBeenCalledWith({ setUserContext: { text: "😀".repeat(USER_CONTEXT_MAX_LENGTH) } });
});

it("refreshes on focus without replacing a draft and blocks saving after a failed read", async () => {
  h.stored = "Original";
  await render();
  await type("My draft");
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(h.refetch).toHaveBeenCalledOnce();
  h.stored = "Edited elsewhere";
  await render();
  expect(field().value).toBe("My draft");
  h.failed = true;
  await render();
  expect(button("common.save").disabled).toBe(true);
});

it("clears a saved context and retains a draft when saving fails", async () => {
  h.stored = "Original";
  await render();
  await type("  ");
  h.save.mockReturnValue({
    unwrap: async () => {
      throw new Error("Unavailable");
    },
  });
  await act(async () => button("common.save").click());
  expect(h.save).toHaveBeenCalledWith({ setUserContext: { text: "" } });
  expect(field().value).toBe("  ");
  expect(container.textContent).toContain("rework.spaceContext.saveError");
});
