// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { createApi } from "@reduxjs/toolkit/query/react";
import { createCapabilityBaseQuery } from "../../../../../common/capabilityBaseQuery";

const baseQuery = createCapabilityBaseQuery("technical_diagram");

export const technicalDiagramCapabilityApi = createApi({
  reducerPath: "technicalDiagramCapabilityApi",
  baseQuery: (args, api, options) => {
    if (api.endpoint !== "getTechnicalDiagramRevision" || typeof args === "string") {
      return baseQuery(args, api, options);
    }
    return baseQuery(
      {
        ...args,
        responseHandler: async (response) => (response.ok ? response.text() : response.json().catch(() => null)),
      },
      api,
      options,
    );
  },
  keepUnusedDataFor: 0,
  tagTypes: ["DiagramList"],
  endpoints: () => ({}),
});
