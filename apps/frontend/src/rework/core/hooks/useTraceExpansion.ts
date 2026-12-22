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

import { useState } from "react";

export interface TraceExpansionChoice {
  expanded: boolean;
  revealKey?: string;
}

export function useTraceExpansion(
  revealKey?: string,
  scopeKey?: number | null,
): { expanded: boolean; revealedBySearch: boolean; toggle: () => void } {
  const [choice, setChoice] = useState<TraceExpansionChoice & { scopeKey?: number | null }>();
  const current = choice?.scopeKey === scopeKey ? choice : undefined;
  // A new search match opens the details, even after an explicit collapse.
  const revealedBySearch = revealKey !== undefined && revealKey !== current?.revealKey;
  const expanded = revealedBySearch || (current?.expanded ?? false);
  return { expanded, revealedBySearch, toggle: () => setChoice({ expanded: !expanded, revealKey, scopeKey }) };
}
