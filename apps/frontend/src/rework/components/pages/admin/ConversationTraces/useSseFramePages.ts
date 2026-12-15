// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from "react";
import { useDispatch } from "react-redux";
import type { store } from "../../../../../common/store";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  GetConversationTraceSseFramePageApiArg,
  TraceSseFramePage,
  TraceSseFrameIndexPage,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";

const concurrentPages = 4;
export type SsePageRequest = GetConversationTraceSseFramePageApiArg & { shared: boolean; accessScope?: string };
type SsePage = TraceSseFramePage | TraceSseFrameIndexPage;

export function useSseFramePages(requests: SsePageRequest[]) {
  const dispatch = useDispatch<typeof store.dispatch>();
  const [loaded, setLoaded] = useState<{
    requests: SsePageRequest[];
    pages: Map<string, SsePage[]>;
    hasError: boolean;
  }>();

  useEffect(() => {
    if (!requests.length) return;
    let cancelled = false;
    const { getConversationTraceSseFramePage, getConversationTraceSseIndexPage } = enhancedControlPlaneApi.endpoints;

    async function load() {
      const pages = new Map<string, SsePage[]>();
      let hasError = false;
      for (let start = 0; start < requests.length && !cancelled; start += concurrentPages) {
        const batch = requests.slice(start, start + concurrentPages);
        // Keep the results subscribed until read, including deduplicated in-flight requests.
        const pending = batch.map(({ shared, ...request }) =>
          shared
            ? dispatch(getConversationTraceSseFramePage.initiate(request, { forceRefetch: true }))
            : dispatch(getConversationTraceSseIndexPage.initiate(request, { forceRefetch: true })),
        );
        const results = await Promise.all(pending).finally(() => pending.forEach((query) => query.unsubscribe()));
        if (cancelled) return;
        const accessDenied = results.some(({ error }) => {
          if (!error || !("status" in error)) return false;
          const status = error.status === "PARSING_ERROR" ? error.originalStatus : error.status;
          return status === 401 || status === 403 || status === 404 || status === 409;
        });
        if (accessDenied) {
          // Consent may have changed after earlier pages were authorized.
          setLoaded({ requests, pages: new Map(), hasError: true });
          return;
        }
        for (const [index, result] of results.entries()) {
          if (!result.isSuccess || !result.data) {
            hasError = true;
            continue;
          }
          const { ref } = batch[index];
          const lane = pages.get(ref);
          if (lane) lane.push(result.data);
          else pages.set(ref, [result.data]);
        }
      }
      if (!cancelled) setLoaded({ requests, pages, hasError });
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [dispatch, requests]);

  const current = loaded?.requests === requests ? loaded : undefined;
  // Drop the previous protected index when the requested evidence changes.
  if (loaded && !current) setLoaded(undefined);
  return { pages: current?.pages, hasError: current?.hasError, isLoading: requests.length > 0 && !current };
}
