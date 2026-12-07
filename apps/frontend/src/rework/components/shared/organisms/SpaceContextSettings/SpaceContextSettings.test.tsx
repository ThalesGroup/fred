// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  kind: "organization",
  stored: null as string | null,
  access: { offered: true, allowed: true, settled: true, error: false },
  permission: "",
  save: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { used?: number; limit?: number }) =>
      key === "chatbot.characterCounter" ? `${values?.used} / ${values?.limit}` : key,
  }),
}));
vi.mock("@core/hooks/useSpaceAccess", () => ({
  useSpaceAccess: (_space: string, permission: string) => {
    h.permission = permission;
    return h.access;
  },
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [{ id: "space", kind: h.kind }] }),
  useGetSpaceContextQuery: () => ({ currentData: { text: h.stored }, isFetching: false, isError: false }),
  usePutSpaceContextMutation: () => [h.save, { isLoading: false }],
}));
import SpaceContextSettings, { SPACE_CONTEXT_MAX_LENGTH } from "./SpaceContextSettings";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  h.kind = "organization";
  h.stored = null;
  h.access = { offered: true, allowed: true, settled: true, error: false };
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
  await act(async () => root.render(<SpaceContextSettings spaceId="space" />));
};
const field = () => container.querySelector("textarea")!;
const button = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "common.save")!;
const type = async (value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), value);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("starts empty, labels the level and saves a trimmed context", async () => {
  await render();
  expect(field().value).toBe("");
  expect(container.textContent).toContain("rework.spaceContext.label.organization");
  expect(container.textContent).toContain("rework.spaceContext.visibility");
  expect(button().disabled).toBe(true);
  await type("  Defense supplier.  ");
  await act(async () => button().click());
  expect(h.save).toHaveBeenCalledWith({ spaceId: "space", setSpaceContext: { text: "Defense supplier." } });
  expect(container.textContent).toContain("rework.spaceContext.saved");
});

it("clears a saved context with an empty text", async () => {
  h.stored = "Old context.";
  await render();
  expect(field().value).toBe("Old context.");
  await type("   ");
  await act(async () => button().click());
  expect(h.save).toHaveBeenCalledWith({ spaceId: "space", setSpaceContext: { text: "" } });
});

it("cancels back to the saved text", async () => {
  h.stored = "Saved context.";
  await render();
  const cancel = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "common.cancel")!;
  expect(cancel().disabled).toBe(true);
  await type("");
  expect(cancel().disabled).toBe(false);
  await act(async () => cancel().click());
  expect(field().value).toBe("Saved context.");
  expect(cancel().disabled).toBe(true);
  expect(h.save).not.toHaveBeenCalled();
});

it("counts Unicode characters against the limit", async () => {
  await render();
  await type("😀".repeat(SPACE_CONTEXT_MAX_LENGTH));
  expect(button().disabled).toBe(false);
  expect(container.textContent).toContain("3000 / 3000");
  // Native maxlength counts UTF-16 units and would truncate 3,000 emoji halfway.
  expect(field().hasAttribute("maxlength")).toBe(false);
  await type("😀".repeat(SPACE_CONTEXT_MAX_LENGTH + 1));
  expect(button().disabled).toBe(true);
});

it("is refused without the access right", async () => {
  h.access = { offered: false, allowed: false, settled: true, error: false };
  await render();
  expect(container.querySelector("textarea")).toBeNull();
});

it("lets the person edit their personal space's context, stated as private", async () => {
  h.kind = "personal";
  await render();
  expect(container.textContent).toContain("rework.spaceContext.label.personal");
  expect(container.textContent).toContain("rework.spaceContext.visibilityPersonal");
  expect(h.permission).toBe("write");
});
