// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import data from "../../../../../releases/weaver.json";
import CodenameModal from "./CodenameModal";

const locale = vi.hoisted(() => ({ language: "en" }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: () => "Close", i18n: locale }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CodenameModal", () => {
  it.each(["en", "fr"] as const)("keeps the %s codename content and closes with Escape", (language) => {
    locale.language = language;
    const onClose = vi.fn();
    act(() => root.render(<CodenameModal open onClose={onClose} data={data} />));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain(data[language].hint);
    expect(dialog.textContent).toContain(data[language].interpretation);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not render a closed card", () => {
    act(() => root.render(<CodenameModal open={false} onClose={vi.fn()} data={data} />));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
