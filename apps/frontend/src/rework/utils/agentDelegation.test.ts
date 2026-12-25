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

import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../slices/runtime/runtimeOpenApi";
import { delegationLinks, delegationStatusKey, parseDelegationResult } from "./agentDelegation";
import { delegationOf, entryLabel, type TraceEntry } from "./traceUtils";

const RESULT = {
  status: "done",
  agent_instance_id: "a-legal",
  agent_name: "Legal",
  answer: "The clause is fine.",
  truncated: false,
  sources: [],
  child_session_id: "child-1",
  reason: null,
  artifacts: [],
};

function delegateEntry(content?: string, name = "delegate"): TraceEntry {
  const base = { session_id: "s1", exchange_id: "e1", rank: 0, timestamp: "2026-01-01T00:00:00.000Z" };
  const call: ChatMessage = {
    ...base,
    role: "assistant",
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "c1", name, args: { agent: "a-legal", objective: "Check" } }],
  };
  const result: ChatMessage | undefined =
    content === undefined
      ? undefined
      : { ...base, role: "tool", channel: "tool_result", parts: [{ type: "tool_result", call_id: "c1", content }] };
  return { kind: "combo", call, result };
}

const translate = (key: string, values?: Record<string, unknown>) =>
  values?.name ? `${key}(${String(values.name)})` : key;

describe("parseDelegationResult", () => {
  it("reads the status, the agent and the child conversation", () => {
    expect(parseDelegationResult(JSON.stringify(RESULT))).toEqual({
      status: "done",
      agentInstanceId: "a-legal",
      agentName: "Legal",
      childSessionId: "child-1",
    });
  });

  it("keeps a result without a child conversation", () => {
    const parsed = parseDelegationResult(
      JSON.stringify({ ...RESULT, status: "busy", agent_name: null, child_session_id: null }),
    );
    expect(parsed).toMatchObject({ status: "busy", agentName: null, childSessionId: null });
  });

  it("rejects content that is not a delegation result", () => {
    expect(parseDelegationResult("not json")).toBeNull();
    expect(parseDelegationResult("[]")).toBeNull();
    expect(parseDelegationResult(JSON.stringify({ ...RESULT, status: "working" }))).toBeNull();
  });
});

describe("delegation row", () => {
  it("says who was asked once the result is in", () => {
    expect(entryLabel(delegateEntry(JSON.stringify(RESULT)), translate)).toBe(
      "rework.chatTrace.delegation.asked(Legal)",
    );
  });

  it("says an agent is being asked while the call runs", () => {
    expect(entryLabel(delegateEntry(), translate)).toBe("rework.chatTrace.delegation.asking");
    expect(delegationOf(delegateEntry())).toBeNull();
  });

  it("falls back to an unnamed agent when the result has no name", () => {
    const content = JSON.stringify({ ...RESULT, status: "failed", agent_name: null, child_session_id: null });
    expect(entryLabel(delegateEntry(content), translate)).toBe("rework.chatTrace.delegation.askedUnnamed");
  });

  it("says the agent could not be asked when the call was refused before running", () => {
    expect(entryLabel(delegateEntry("Invalid arguments: agent is required"), translate)).toBe(
      "rework.chatTrace.delegation.notAsked",
    );
  });

  it("ignores other tools", () => {
    expect(delegationOf(delegateEntry(JSON.stringify(RESULT), "search_documents"))).toBeNull();
  });

  it("puts every stop but an answer in plain words", () => {
    expect(delegationStatusKey("done")).toBeNull();
    expect(delegationStatusKey("needs_input")).toBe("rework.chatTrace.delegation.status.needs_input");
    expect(delegationStatusKey("failed")).toBe("rework.chatTrace.delegation.status.failed");
    expect(delegationStatusKey("timed_out")).toBe("rework.chatTrace.delegation.status.timed_out");
    expect(delegationStatusKey("busy")).toBe("rework.chatTrace.delegation.status.busy");
  });
});

it("scopes copied link versions to their messages and refuses turn ambiguity", () => {
  const snapshot = {
    status: "copied" as const,
    messages: [],
    links: { "1": { "/source": "/first" }, "2": { "/source": "/second" } },
  };
  expect(delegationLinks(snapshot, [1])).toEqual({ "/source": "/first" });
  expect(delegationLinks(snapshot, [2])).toEqual({ "/source": "/second" });
  expect(delegationLinks(snapshot, [1, 2])).toEqual({ "/source": null });
});
