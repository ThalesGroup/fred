// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ stored: null as string | null, save: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useGetMyContextQuery: () => ({ currentData: { text: h.stored }, isFetching: false, isError: false }),
  usePutMyContextMutation: () => [h.save, { isLoading: false }],
}));
import UserContextCard, { USER_CONTEXT_MAX_LENGTH } from "./UserContextCard";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  h.stored = null;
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
