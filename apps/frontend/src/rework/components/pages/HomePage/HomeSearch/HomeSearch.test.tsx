// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const resize = vi.hoisted(() => ({ callback: undefined as ResizeObserverCallback | undefined }));

vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../../../hooks/useFrontendProperties.ts", () => ({ useFrontendProperties: () => ({}) }));
vi.mock("./useHomeSearchIndex.ts", () => ({ useHomeSearchIndex: () => ({ agents: [], teams: [], prompts: [] }) }));
vi.mock("../../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useLazyGetMarketplacePromptDetailControlPlaneV1MarketplacePromptsPromptIdGetQuery: () => [vi.fn()],
}));
vi.mock("../../PromptsPage/PromptViewDialog/PromptViewDialog.tsx", () => ({ default: () => null }));

import HomeSearch from "./HomeSearch";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.unstubAllGlobals();
  resize.callback = undefined;
});

describe("compact home search", () => {
  it("shortens its placeholder with available width while retaining its accessible name", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resize.callback = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<HomeSearch compact />));
      const input = container.querySelector("input")!;
      expect(input.placeholder).toBe("rework.home.search.placeholder");
      const updateWidth = (width: number) =>
        act(() => resize.callback?.([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver));
      updateWidth(200);
      expect(input.placeholder).toBe("rework.home.search.placeholderShort");
      updateWidth(100);
      expect(input.placeholder).toBe("rework.home.search.placeholderSmall");
      expect(input.getAttribute("aria-label")).toBe("rework.home.search.placeholder");
      updateWidth(300);
      expect(input.placeholder).toBe("rework.home.search.placeholder");
    } finally {
      act(() => root.unmount());
    }
  });
});
