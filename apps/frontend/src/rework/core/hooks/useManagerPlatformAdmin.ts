// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useMeQuery } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import { crossSessionRefreshOptions, useRefetchOnWindowFocus } from "./crossSessionRefresh";

/** Platform authority comes from /me; each operation is still authorized by the server. */
export function useManagerPlatformAdmin(skip = false, refresh = false) {
  const query = useMeQuery(undefined, {
    refetchOnMountOrArgChange: 60,
    ...(refresh ? crossSessionRefreshOptions(skip) : { skip }),
  });
  useRefetchOnWindowFocus(query.refetch, skip || !refresh);
  return {
    ...query,
    isAdmin: !query.isError && !query.error && query.currentData?.platform_roles.includes("platform_admin") === true,
  };
}
