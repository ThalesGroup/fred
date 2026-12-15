// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
const base = new URL(".", document.location.href).href.replace(/\/$/, "");
window.DRAWIO_VIEWER_BASE = base;
window.DRAWIO_BASE_URL = base;
window.mxLanguage = "none";
window.onDrawioViewerLoad = () => {
  mxStencilRegistry.dynamicLoading = false;
  mxStyleRegistry.dynamicLoading = false;
  mxStencilRegistry.allowEval = false;
};

const diagram = document.getElementById("diagram");
let graph;

async function exportPng() {
  const bounds = graph.getGraphBounds();
  const padding = 24;
  const maxDimension = 4096;
  const scale = Math.min(
    2,
    ((maxDimension - 2 * padding) * graph.view.scale) / Math.max(bounds.width, bounds.height, 1),
  );
  const exporter = graph.createSvgImageExport();
  const drawText = exporter.drawText.bind(exporter);
  exporter.drawText = (state, canvas) => {
    if (!state.text) return;
    // Export wrapped labels as SVG text so the browser can read back the canvas.
    const previous = state.text.convertToSvg;
    state.text.convertToSvg = true;
    try {
      drawText(state, canvas);
    } finally {
      state.text.convertToSvg = previous;
    }
  };
  const svg = graph.getSvg("#ffffff", scale, padding, null, null, null, null, exporter);
  const source = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent || !event.data) return;
  const { type, value } = event.data;
  if (type === "fred-diagram-png" && event.ports[0]) {
    const port = event.ports[0];
    void (graph ? exportPng() : Promise.resolve(null))
      .then(
        (png) => port.postMessage(png),
        () => port.postMessage(null),
      )
      .finally(() => port.close());
    return;
  }
  if (type === "fred-diagram-load" && typeof value === "string" && !graph) {
    diagram.style.width = "100%";
    diagram.style.height = "100%";
    diagram.setAttribute(
      "data-mxgraph",
      JSON.stringify({
        xml: value,
        "auto-fit": true,
        responsive: false,
        resize: false,
        lightbox: false,
        highlight: false,
      }),
    );
    GraphViewer.createViewerForElement(diagram, (viewer) => {
      graph = viewer.graph;
      graph.setPanning(true);
      graph.useScrollbarsForPanning = false;
      graph.panningHandler.useLeftButtonForPanning = true;
      graph.panningHandler.isPanningTrigger = (event) =>
        mxEvent.isLeftMouseButton(event.getEvent()) || mxEvent.isTouchEvent(event.getEvent());
      graph.centerZoom = true;
      graph.fit(12);
      graph.center();
    });
  }
  if (type !== "fred-diagram-view" || !graph) return;
  if (value === "zoomIn") graph.zoomIn();
  if (value === "zoomOut") graph.zoomOut();
  if (value === "fit") {
    graph.fit(12);
    graph.center();
  }
});
