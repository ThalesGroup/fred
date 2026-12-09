// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { controlPlaneApi } from "./controlPlaneOpenApi";

const sessionDetails = controlPlaneApi.endpoints.getTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdGet;

export function isSessionMissingError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (("status" in error && error.status === 404) ||
      ("sessionReportedMissing" in error && error.sessionReportedMissing === true))
  );
}

// Retain a confirmed 404 on this cache entry while later attempts fail. A
// successful lookup clears the error, and eviction removes the entry entirely.
export const reduceControlPlaneQueries: typeof controlPlaneApi.reducer = (state, action) => {
  if (
    state &&
    sessionDetails.matchRejected(action) &&
    isSessionMissingError(state.queries[action.meta.arg.queryCacheKey]?.error)
  ) {
    return controlPlaneApi.reducer(state, {
      ...action,
      payload: { ...(action.payload ?? action.error), sessionReportedMissing: true },
    });
  }
  return controlPlaneApi.reducer(state, action);
};
