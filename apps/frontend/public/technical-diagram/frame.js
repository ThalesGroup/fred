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
window.addEventListener("message", (event) => {
  if (event.source !== window.parent || !event.data) return;
  const { type, value } = event.data;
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
