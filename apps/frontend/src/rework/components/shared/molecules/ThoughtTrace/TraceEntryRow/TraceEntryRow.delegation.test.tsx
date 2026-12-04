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

// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../../../slices/runtime/runtimeOpenApi";
import type { TraceEntry } from "../../../../../utils/traceUtils";
import { TraceDrawerProvider } from "../traceDrawerContext";
import { TraceEntryRow } from "./TraceEntryRow";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values?.name ? `${key}(${String(values.name)})` : key),
  }),
}));
vi.mock("@shared/atoms/Icon/Icon", () => ({ default: ({ type }: { type: string }) => <span data-icon={type} /> }));

const base = { session_id: "s1", exchange_id: "e1", rank: 0, timestamp: "2026-01-01T00:00:00.000Z" };

function entry(result: Record<string, unknown>, args: Record<string, unknown> = { agent: "a-legal" }): TraceEntry {
  const call: ChatMessage = {
    ...base,
    role: "assistant",
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "c1", name: "delegate", args }],
  };
  const content = JSON.stringify({ agent_instance_id: "a-legal", answer: "", sources: [], artifacts: [], ...result });
  return {
    kind: "combo",
    call,
    result: {
      ...base,
      role: "tool",
      channel: "tool_result",
      parts: [{ type: "tool_result", call_id: "c1", content, latency_ms: 1200, failure: result.failure as never }],
    },
  };
}

let container: HTMLDivElement | null = null;
afterEach(() => {
  container?.remove();
  container = null;
});

function render(traceEntry: TraceEntry, openDelegation = vi.fn(), openTrace = vi.fn()) {
  container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <TraceDrawerProvider value={{ openTrace, openDelegation }}>
        <TraceEntryRow entry={traceEntry} index={1} />
      </TraceDrawerProvider>,
    ),
  );
  return { openDelegation, openTrace, root };
}

describe("TraceEntryRow for a delegate call", () => {
  it("names the agent and opens its conversation without opening the step details", () => {
    const { openDelegation, openTrace } = render(
      entry({ status: "done", agent_name: "Legal", child_session_id: "child-1" }),
    );
    expect(container!.textContent).toContain("rework.chatTrace.delegation.asked(Legal)");
    const open = container!.querySelector<HTMLButtonElement>('button[aria-label="rework.chatTrace.delegation.open"]');
    expect(open).not.toBeNull();
    act(() => open!.click());
    expect(openDelegation).toHaveBeenCalledWith({ childSessionId: "child-1", agentName: "Legal", brief: null });
    expect(openTrace).not.toHaveBeenCalled();
  });

  it("hands the call's brief to the conversation it opens", () => {
    const { openDelegation } = render(
      entry(
        { status: "done", agent_name: "Legal", child_session_id: "child-1" },
        { agent: "a-legal", objective: "Check the clause", expected_output: "A verdict" },
      ),
    );
    act(() =>
      container!.querySelector<HTMLButtonElement>('button[aria-label="rework.chatTrace.delegation.open"]')!.click(),
    );
    expect(openDelegation).toHaveBeenCalledWith({
      childSessionId: "child-1",
      agentName: "Legal",
      brief: { objective: "Check the clause", expectedOutput: "A verdict", constraints: null },
    });
  });

  it("says why the agent did not answer instead of a tool failure", () => {
    render(
      entry({
        status: "timed_out",
        agent_name: "Legal",
        child_session_id: "child-1",
        failure: { code: "timeout", message: "Raw failure" },
      }),
    );
    expect(container!.textContent).toContain("rework.chatTrace.delegation.status.timed_out");
    expect(container!.textContent).not.toContain("Raw failure");
  });

  it("offers no open action without a child conversation", () => {
    render(entry({ status: "busy", agent_name: "Legal", child_session_id: null }));
    expect(container!.textContent).toContain("rework.chatTrace.delegation.status.busy");
    expect(container!.querySelector('button[aria-label="rework.chatTrace.delegation.open"]')).toBeNull();
  });
});
