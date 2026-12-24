// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { normalizeApiError } from "../errors/normalizeApiError";

export function temporaryFailure(error: unknown) {
  const { kind, status } = normalizeApiError(error);
  return kind === "network" || (status !== undefined && status >= 500);
}

// Each boundary is mounted inside a single session. Retention never admits a new URL.
export function useTeamInterruption(route: string, verified: boolean, error: unknown) {
  const admitted = useRef<string | undefined>(undefined);
  const interrupted = route.startsWith("/team/") && admitted.current === route && temporaryFailure(error);
  useLayoutEffect(() => {
    if (verified && !error) admitted.current = route;
    else if (!interrupted && (error || admitted.current !== route)) admitted.current = undefined;
  }, [verified, route, interrupted, error]);
  return interrupted;
}

export const Blocked = createContext(false);
export const useAccessInterrupted = () => useContext(Blocked);
