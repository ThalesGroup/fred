// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { configureStore } from "@reduxjs/toolkit";
import { expect, it, vi } from "vitest";
import { knowledgeFlowApi } from "./knowledgeFlowApi";
import "./knowledgeFlowOpenApi";

it.each(["test", "swift-preview"])("refuses legacy requests without fetch in %s mode", async (mode) => {
  vi.stubEnv("MODE", mode);
  vi.stubEnv("DEV", true);
  const fetch = vi.spyOn(globalThis, "fetch");
  const api = knowledgeFlowApi.injectEndpoints({
    endpoints: (build) => ({
      probe: build.query<unknown, void>({ query: () => "/knowledge-flow/v1/documents/audit" }),
    }),
  });
  const store = configureStore({
    reducer: { [api.reducerPath]: api.reducer, swiftPreview: () => true },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(api.middleware),
  });
  const request = store.dispatch(api.endpoints.probe.initiate());
  try {
    expect((await request).error).toEqual({
      status: "CUSTOM_ERROR",
      error: "This Swift feature is not connected to Weaver.",
    });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    request.unsubscribe();
    store.dispatch(api.util.resetApiState());
    fetch.mockRestore();
    vi.unstubAllEnvs();
  }
});
