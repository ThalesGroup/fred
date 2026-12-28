// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from "react";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { useEntriesQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { EntriesApiArg } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
const DOC_STATUS_POLL_MS = 3000;

/** Current-folder authority only; a failed refresh withholds stale rows and write rights. */
export function useDocumentDirectory(args: EntriesApiArg) {
  const managerQuery = useEntriesQuery(args, { refetchOnMountOrArgChange: true });
  const failedManagerRead = useRef(false);
  if (managerQuery.isError) failedManagerRead.current = true;
  if (managerQuery.isSuccess && !managerQuery.isFetching) failedManagerRead.current = false;
  const directory = failedManagerRead.current ? undefined : managerQuery.currentData;
  useRefetchOnWindowFocus(managerQuery.refetch, false);
  useEffect(() => {
    if (managerQuery.isFetching || !directory) return;
    const active = Object.values(directory.processing ?? {}).some(
      (processing) => processing.status === "pending" || processing.status === "running",
    );
    const inclusionPending = directory.items.some(
      (entry) => entry.kind === "document" && entry.data.retrievable_pending,
    );
    if (!active && !inclusionPending) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState !== "hidden") void managerQuery.refetch();
    }, DOC_STATUS_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [managerQuery.isFetching, managerQuery.refetch, directory]);
  return { query: managerQuery, directory, failedRead: failedManagerRead.current };
}
