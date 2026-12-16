// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { usePdfPreviewSize } from "./usePdfPreviewSize";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it("fits resized previews while bounding the wide-screen raster and disconnects on close", () => {
  let measure = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        measure = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.stubGlobal("devicePixelRatio", 2);
  function Preview() {
    const { contentRef, pageWidth, pixelRatio } = usePdfPreviewSize();
    return <div ref={contentRef} data-width={pageWidth} data-ratio={pixelRatio} />;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(<Preview />));
    const preview = container.firstElementChild as HTMLElement;
    for (const width of [640, 2400, 640]) {
      Object.defineProperty(preview, "clientWidth", { configurable: true, value: width });
      act(() => measure());
      const pageWidth = Number(preview.dataset.width);
      expect(pageWidth).toBeLessThan(width);
      expect(pageWidth).toBeGreaterThan(width * 0.9);
      expect(pageWidth * Number(preview.dataset.ratio)).toBeLessThanOrEqual(3000);
      if (width === 640) expect(Number(preview.dataset.ratio)).toBe(2);
    }
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(disconnect).toHaveBeenCalledOnce();
});
