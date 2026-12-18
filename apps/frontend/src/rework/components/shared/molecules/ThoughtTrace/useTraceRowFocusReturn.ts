// Copyright Thales 2026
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

import { useCallback, useLayoutEffect, useRef } from "react";

/** A live trace row can be replaced by a settled activity while it holds focus. */
export function useTraceRowFocusReturn(...fallbackIds: string[]) {
  const detachedFocus = useRef<string | null>(null);
  const rememberFocus = useCallback((row: HTMLElement) => {
    if (row === row.ownerDocument.activeElement) detachedFocus.current = row.dataset.focusReturnId ?? "";
  }, []);
  useLayoutEffect(() => {
    const id = detachedFocus.current;
    detachedFocus.current = null;
    if (id === null || document.activeElement !== document.body) return;
    const fallback = [id, ...fallbackIds].map((candidate) => document.getElementById(candidate)).find(Boolean);
    fallback?.focus({ preventScroll: true });
  });
  return rememberFocus;
}
