// Copyright Thales 2025
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import technicalDiagramReducer from "../rework/features/capabilities/technical_diagram/diagramState";
import { technicalDiagramCapabilityApi } from "../rework/features/capabilities/technical_diagram/api/technicalDiagramCapabilityApi";
import { platformAccessDenied } from "./platformAccess";
import { combineReducers, configureStore, createReducer, isFulfilled, isPending, isRejected } from "@reduxjs/toolkit";
import { legacyControlPlaneApi } from "../slices/legacyControlPlane/legacyControlPlaneApi.ts";
import { runtimeApi } from "../slices/runtime/runtimeApi";
import { monitorApi } from "../slices/monitor/monitorApi";
import { controlPlaneApi } from "../slices/controlPlane/controlPlaneApi.ts";
import { knowledgeFlowApi } from "../slices/knowledgeFlow/knowledgeFlowApi.ts";
import { knowledgeFlowApi as legacyKnowledgeFlowApi } from "../slices/legacyKnowledgeFlow/knowledgeFlowApi";
import { taskSlice } from "../rework/features/tasks/taskSlice.ts";
import { capabilityRoutingSlice } from "./capabilityRoutingSlice.ts";
import { writableDocumentCapabilityApi } from "../rework/features/capabilities/writable_document/api/writableDocumentCapabilityApi.ts";
import writableDocumentReducer from "../rework/features/capabilities/writable_document/writableDocumentSlice.ts";
import { pptFillerCapabilityApi } from "../rework/features/capabilities/ppt_filler/api/pptFillerCapabilityApi.ts";
import { wordTemplateCapabilityApi } from "../rework/features/capabilities/word_template/api/wordTemplateCapabilityApi.ts";
import pptPreviewReducer from "../rework/features/capabilities/ppt_filler/pptPreviewSlice.ts";
import { pptBuilderCapabilityApi } from "../rework/features/capabilities/ppt_builder/api/pptBuilderCapabilityApi.ts";
import { webResearchCapabilityApi } from "../rework/features/capabilities/web_research/api/webResearchCapabilityApi.ts";
import htmlArtifactReducer from "../rework/features/capabilities/html_artifact/htmlArtifactSlice.ts";
import spreadsheetPreviewReducer from "../rework/features/capabilities/spreadsheet/spreadsheetPreviewSlice.ts";
import { sidePanelOpenRequestSlice } from "../rework/features/capabilities/sidePanelOpenRequestSlice.ts";

// Optional: Logging middleware for debugging
const loggingMiddleware = () => (next) => (action) => {
  if (action?.payload) {
    const { start, end, cluster, namespace, region, precision } = action.payload;
    if (!start || !end || !cluster || !namespace || !region || !precision) {
      // console.warn("Undefined value detected:", action); // Uncomment if needed
    }
  }
  return next(action);
};

// Combine reducers
const combinedReducer = combineReducers({
  pendingCount: createReducer(0, (builder) =>
    builder
      .addMatcher(isPending, (state) => state + 1)
      .addMatcher(isFulfilled, (state) => (state ? state - 1 : state))
      .addMatcher(isRejected, (state) => (state ? state - 1 : state)),
  ),
  ignoredRefreshesCount: createReducer(0, (builder) =>
    builder
      .addCase("incrementIgnoredRefresh", (state) => state + 1)
      .addCase("decrementIgnoredRefresh", (state) => state - 1),
  ),
  [knowledgeFlowApi.reducerPath]: knowledgeFlowApi.reducer,
  [legacyKnowledgeFlowApi.reducerPath]: legacyKnowledgeFlowApi.reducer,
  [legacyControlPlaneApi.reducerPath]: legacyControlPlaneApi.reducer,
  [controlPlaneApi.reducerPath]: controlPlaneApi.reducer,
  [monitorApi.reducerPath]: monitorApi.reducer,
  [runtimeApi.reducerPath]: runtimeApi.reducer,
  tasks: taskSlice.reducer,
  capabilityRouting: capabilityRoutingSlice.reducer,
  [writableDocumentCapabilityApi.reducerPath]: writableDocumentCapabilityApi.reducer,
  writableDocument: writableDocumentReducer,
  [pptFillerCapabilityApi.reducerPath]: pptFillerCapabilityApi.reducer,
  [wordTemplateCapabilityApi.reducerPath]: wordTemplateCapabilityApi.reducer,
  [pptBuilderCapabilityApi.reducerPath]: pptBuilderCapabilityApi.reducer,
  [webResearchCapabilityApi.reducerPath]: webResearchCapabilityApi.reducer,
  pptPreview: pptPreviewReducer,
  technicalDiagram: technicalDiagramReducer,
  [technicalDiagramCapabilityApi.reducerPath]: technicalDiagramCapabilityApi.reducer,
  htmlArtifact: htmlArtifactReducer,
  spreadsheetPreview: spreadsheetPreviewReducer,
  capabilitySidePanelOpenRequest: sidePanelOpenRequestSlice.reducer,
});

// Configure store
export const store = configureStore({
  reducer: (state, action) => combinedReducer(action.type === platformAccessDenied ? undefined : state, action),
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware().concat(
      knowledgeFlowApi.middleware,
      legacyKnowledgeFlowApi.middleware,
      legacyControlPlaneApi.middleware,
      controlPlaneApi.middleware,
      monitorApi.middleware,
      runtimeApi.middleware,
      writableDocumentCapabilityApi.middleware,
      technicalDiagramCapabilityApi.middleware,
      pptFillerCapabilityApi.middleware,
      wordTemplateCapabilityApi.middleware,
      pptBuilderCapabilityApi.middleware,
      webResearchCapabilityApi.middleware,
      loggingMiddleware,
    ),
  devTools: true,
});

// Export types
export type AppState = ReturnType<typeof store.getState>;

window.addEventListener(platformAccessDenied, () => {
  store.dispatch({ type: platformAccessDenied });
});
