// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../ChatSidePanel/ChatSidePanel", () => ({
  default: ({ open, title, children }: { open: boolean; title: string; children: ReactNode }) =>
    open ? (
      <aside aria-label={title}>
        <h1>{title}</h1>
        {children}
      </aside>
    ) : null,
}));
vi.mock("../MarkdownRenderer/MarkdownRenderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div>{text}</div>,
}));
import { BusinessContextPanel } from "./BusinessContextPanel";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("lists each level with its name and text, organization first", async () => {
  await act(async () =>
    root.render(
      <BusinessContextPanel
        open
        onClose={() => undefined}
        sections={[
          { space_id: "o", kind: "organization", name: "Acme", text: "Defense supplier." },
          { space_id: "p", kind: "project", name: "Tender 42", text: "Deadline in March." },
        ]}
      />,
    ),
  );
  const text = container.textContent ?? "";
  expect(text).toContain("rework.businessContext.title");
  expect(text.indexOf("Acme")).toBeLessThan(text.indexOf("Tender 42"));
  expect(text).toContain("rework.spaceContext.label.project");
  expect(text).toContain("Deadline in March.");
});
