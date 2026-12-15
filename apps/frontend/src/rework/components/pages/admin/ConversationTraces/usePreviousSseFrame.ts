// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";

export function usePreviousSseFrame<T>(ready: T | undefined, pending: boolean): T | undefined {
  const [last, remember] = useState<T>();
  // Query caches can keep data after a denial. Only retain a preview that is still being displayed.
  const visible = ready ?? (pending ? last : undefined);
  if (visible !== last) remember(visible);
  return ready === undefined && pending ? last : undefined;
}
