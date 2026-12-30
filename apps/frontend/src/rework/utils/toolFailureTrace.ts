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

import {
  asFailedSqlQueryResult,
  isCancelledByUser,
  toolName,
  toolResultContent,
  toolResultFailure,
  textOf,
  type TraceEntry,
} from "./traceUtils";
import { isTabularQueryTool, tabularToolKind } from "./tabularTrace";
import { toolPreview, toolRequestFacts } from "./toolDetailProjection";
import { isLocalExchangeId } from "../core/hooks/chatSseUtils";

/** Project the recorded failure, business arguments and safe diagnoses.
 *
 * The runtime writes the person's sentence (`failure.message`); rows stored
 * before it have none. The result text guides the model and never classifies
 * the failure. It is shown only where its producer owns it.
 */
export function toolFailureDetail(entry: Extract<TraceEntry, { kind: "combo" }>) {
  const failure = entry.result ? toolResultFailure(entry.result) : null;
  if (!entry.result || !failure) return null;
  const name = toolName(entry.call);
  const query = isTabularQueryTool(name);
  const conversationFile = ["read_conversation_file", "publish_conversation_file"].includes(name);
  const displayed = Object.fromEntries(toolRequestFacts(entry).map(({ label, value }) => [label, value]));
  const sqlFailure = query ? asFailedSqlQueryResult(entry) : null;
  // A refusal by the person is a decision, not an incident to report.
  const declined = isCancelledByUser(entry);
  return {
    arguments: displayed,
    message: failure.message ?? null,
    setting: failure.setting ?? null,
    status: failure.status ?? null,
    tableReadFailed: failure.code === "service_error" && (query || tabularToolKind(name) === "search"),
    declined,
    // Only the runtime's exchange_id is in the logs; a browser-made one is not.
    reference: declined || isLocalExchangeId(entry.result.exchange_id) ? null : entry.result.exchange_id,
    // Conversation-file failures carry Fred's own recovery sentence; an
    // unexpected one may carry an uncaught exception text instead.
    error: sqlFailure?.error
      ? toolPreview(sqlFailure.error)
      : conversationFile && failure.code !== "unexpected"
        ? toolPreview(toolResultContent(entry.result).trim())
        : null,
  };
}

export type ToolFailureDetail = NonNullable<ReturnType<typeof toolFailureDetail>>;

/** The person's sentence of an execution error, shown verbatim. The platform
 * marks the rows it writes; an older row may hold a raw provider dump. */
export function executionFailureText(entry: TraceEntry): string | null {
  return entry.kind === "solo" && entry.message.metadata?.extras?.platform_written === true
    ? textOf(entry.message)
    : null;
}
