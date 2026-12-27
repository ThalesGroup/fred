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

import { createContext, useContext } from "react";
import type { ChatMessage, DelegationSnapshot } from "../../../../../slices/runtime/runtimeOpenApi";
import type { DocumentReadTraceStep } from "../../../../utils/toolDetailProjection";
import type { TraceEntry } from "../../../../utils/traceUtils";

/**
 * Lets a deeply-nested {@link TraceEntryRow} open the trace detail panel that is
 * mounted at the page level. The panel must be a sibling of the chat's main
 * column so it can use `layout="push"` and reflow the conversation instead of
 * overlaying it — which is impossible if every row mounts its own drawer.
 *
 * The default `openTrace` is a no-op so rows render safely outside a provider.
 */
export interface TraceDrawerApi {
  /** Exact copied file destinations for the displayed archived turn only. */
  linkAliases?: Readonly<Record<string, string | null>>;
  /** Absent where steps open nothing: the rows are then plain, not focusable. */
  openTrace?: (entry: TraceEntry) => void;
  /** The conversation's entries, so a row names what earlier steps found. */
  entries?: TraceEntry[];
  messages?: ChatMessage[];
  readSteps?: Map<string, DocumentReadTraceStep>;
  /** Opens the conversation another agent held for a `delegate` call. Absent
   *  where no such panel exists (the row then offers no open action). */
  openDelegation?: (delegation: OpenedDelegation) => void;
  /** Every trace opens folded on its summary line, and its toggle is not kept
   *  as the person's preference (a narrow side panel). */
  folded?: boolean;
}

/** A `delegate` call opened in the side panel. */
export interface OpenedDelegation {
  childSessionId: string;
  snapshot?: DelegationSnapshot;
  agentName: string | null;
}

const TraceDrawerContext = createContext<TraceDrawerApi>({ openTrace: () => {} });

export const TraceDrawerProvider = TraceDrawerContext.Provider;

export function useTraceDrawer(): TraceDrawerApi {
  return useContext(TraceDrawerContext);
}
