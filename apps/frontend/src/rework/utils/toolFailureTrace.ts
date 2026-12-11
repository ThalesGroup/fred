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
  toolArgs,
  toolName,
  toolResultContent,
  toolResultOk,
  type TraceEntry,
} from "./traceUtils";
import { isTabularQueryTool, tabularToolKind } from "./tabularTrace";

// These exact Fred-owned messages are the versioned text boundary used by history.
const ERROR_MESSAGES: Record<string, string> = {
  "INVALID_ARGUMENTS: The tool rejected its arguments. Check the tool schema before correcting the request.":
    "invalidArguments",
  "AUTHENTICATION_REQUIRED: Authentication was refused (HTTP 401). Authentication must be restored before retrying.":
    "authentication",
  "RESOURCE_UNAVAILABLE: The requested resource is unavailable in this access scope (HTTP 403). Use only authorized discovered references.":
    "unavailable",
  "RESOURCE_UNAVAILABLE: The requested resource could not be resolved (HTTP 404). Check the discovered references and resource readiness.":
    "unavailable",
  "INVALID_ARGUMENTS: The tool rejected the argument format (HTTP 422). Check the tool schema before correcting the request.":
    "invalidArguments",
  "RATE_LIMITED: The service is rate limited (HTTP 429). Avoid repeating requests while the limit applies.":
    "rateLimited",
  "SERVICE_BUSY: The service is temporarily unavailable or at capacity (HTTP 503). A later attempt may succeed.":
    "busy",
  "TOOL_TIMEOUT: The operation exceeded its time budget (HTTP 504). Narrow the request before retrying.": "timeout",
  "SERVICE_ERROR: The service could not complete this operation (HTTP 500). No further safe diagnostic is available.":
    "service",
};

function redactDiagnostic(text: string): string {
  return text
    .replace(/https?:\/\/[^\s'"<>]+/gi, "[URL redacted]")
    .replace(/Bearer\s+[^\s'"<>]+/gi, "Bearer [redacted]");
}

/** Keep the dedicated SQL display and safe diagnoses for failed calls. */
export function toolFailureDetail(entry: Extract<TraceEntry, { kind: "combo" }>) {
  if (!entry.result || toolResultOk(entry.result)) return null;
  const name = toolName(entry.call);
  const query = isTabularQueryTool(name);
  const tabular = query || tabularToolKind(name) !== null;
  const content = toolResultContent(entry.result).trim();
  const errorKey = Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, content) ? ERROR_MESSAGES[content] : undefined;
  if (!tabular && !errorKey) return null;
  const submittedSql = toolArgs(entry.call).sql;
  const sqlFailure =
    query &&
    !errorKey &&
    /^(?:(?:Binder|Parser|Catalog|Conversion|Invalid Input|Invalid Type|Out of Range|Type Mismatch|Syntax) Error:|Invalid SQL query:|Exactly one SQL statement is allowed|Unable to parse SQL query|Query exceeded the per-query memory budget|Reading this dataset exceeded the per-query memory budget|Query references|Query uses|Table functions|No authorized|Description references|Empty SQL|Only SELECT)/.test(
      content,
    )
      ? asFailedSqlQueryResult(entry)
      : null;
  return {
    sql: query && typeof submittedSql === "string" ? redactDiagnostic(submittedSql) : null,
    errorKey: `rework.chatTrace.failure.${errorKey ?? "unknown"}`,
    error: sqlFailure?.error ? redactDiagnostic(sqlFailure.error).slice(0, 20000) : null,
  };
}
