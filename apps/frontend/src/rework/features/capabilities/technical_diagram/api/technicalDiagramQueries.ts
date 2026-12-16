// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useContext } from "react";
import type { CapabilityFetchArgs } from "../../../../../common/capabilityBaseQuery";
import { DiagramHistoryUrlContext, DIAGRAM_CAPABILITY } from "../diagramState";
import { technicalDiagramCapabilityApi } from "./technicalDiagramCapabilityOpenApi";

// History belongs to the conversation's runtime, even after its agent changes.
export function useDiagramBaseUrl(): string {
  const historyUrl = useContext(DiagramHistoryUrlContext);
  const runtime = historyUrl?.match(/^((?:\/[^/?#\\]+)*)\/agents\/sessions\/[^/?#\\]+\/messages$/)?.[1];
  return runtime === undefined ? "" : `${runtime}/capabilities/${DIAGRAM_CAPABILITY}`;
}

function bindSessionRoute<Arg>(endpoint: { query?: (arg: Arg) => CapabilityFetchArgs | string }) {
  const query = endpoint.query;
  if (!query) return;
  endpoint.query = (arg) => {
    const request = query(arg);
    const { capabilityBaseUrl } = arg as Arg & { capabilityBaseUrl: string };
    return typeof request === "string" ? { url: request, capabilityBaseUrl } : { ...request, capabilityBaseUrl };
  };
}

export const {
  useGetTechnicalDiagramRevisionQuery,
  useListTechnicalDiagramsQuery,
  useLazyGetTechnicalDiagramRevisionQuery,
} = technicalDiagramCapabilityApi.enhanceEndpoints({
  endpoints: {
    listTechnicalDiagrams: (definition) => {
      bindSessionRoute(definition);
      definition.providesTags = (_result, _error, { sessionId }) => [{ type: "DiagramList", id: sessionId }];
    },
    getTechnicalDiagramRevision: bindSessionRoute,
  },
});
