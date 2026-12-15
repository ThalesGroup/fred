// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";

const PDF_SCALE = 0.95;
// Keep the raster within the split view's memory budget on wider displays.
const MAX_RASTER_CSS_WIDTH = 1500;

/** Fit a PDF page to its preview and bound its canvas resolution in expanded view. */
export function usePdfPreviewSize() {
  const contentRef = useRef<HTMLDivElement>(null);
  const [pageWidth, setPageWidth] = useState(600);

  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => setPageWidth(Math.floor(Math.max(280, content.clientWidth - 24) * PDF_SCALE));
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    measure();
    return () => observer.disconnect();
  }, []);

  const screenRatio = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const pixelRatio = screenRatio * Math.min(1, MAX_RASTER_CSS_WIDTH / pageWidth);
  return { contentRef, pageWidth, pixelRatio };
}
