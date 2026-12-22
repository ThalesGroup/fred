// @vitest-environment happy-dom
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

// Regression coverage for `send()`'s ordering barrier, preflight reentrancy
// lock, and composer-safety contract:
//
// 1. `flushPendingWrites` returning `false` (a tracked session write failed)
//    must abort BEFORE prepare-execution is ever called — previously this
//    barrier only awaited void and could never observe a failure.
// 2. `prepareExecution(...).unwrap()` was not wrapped in try/catch — a
//    rejection (e.g. control-plane now rejecting a foreign/unknown
//    session_id — see the prepare_execution ownership-check fix) propagated
//    as an unhandled promise rejection: no toast, `waitResponse` never set,
//    the composer looked idle with no sign the message never sent.
// 3. `onTurnStarted` (the caller's cue to clear composer input/attachments)
//    must fire if and only if the turn actually starts — never on a flush
//    failure or a prepare-execution rejection, always once prep succeeds,
//    exactly once even across a failed-then-retried attempt.
// 4. A synchronous reentrancy lock, held from before the first await through
//    onTurnStarted, guarantees at most one prepare-execution in flight at a
//    time — a second Enter fired during preflight is dropped outright, not
//    turned into a cancel/replace (that behavior stays reserved for a
//    send() arriving once streaming has actually begun). An external
//    abort() during preflight must still let the in-flight call notice and
//    bail before onTurnStarted, and must release the lock so a subsequent
//    Send is not permanently blocked.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A promise whose settlement is controlled from outside — used to pin down
// exact ordering (e.g. "still preflighting when a second send() arrives")
// without guessing microtask-tick counts.
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const dispatchMock = vi.fn();
vi.mock("../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  enhancedControlPlaneApi: {
    util: { invalidateTags: (tags: string[]) => ({ type: "mcp/invalidate", payload: tags }) },
  },
}));
vi.mock("react-redux", () => ({
  useDispatch: () => dispatchMock,
}));

// Fixed UI locale so language-forwarding tests are deterministic — no other
// test in this file inspects request bodies, so a fixed value here is safe.
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: {
      language: "fr-FR",
      t: (key: string, values?: Record<string, unknown>) => `${key}:${values?.limit ?? ""}`,
    },
  }),
}));

vi.mock("../../../security/KeycloakService", () => ({
  KeyCloakService: {
    ensureFreshToken: vi.fn(async () => true),
    // Consulted only when ensureFreshToken resolves false. Mocked (not omitted)
    // so the refusal branch runs the real comparison instead of dying on
    // "GetTokenSecondsLeft is not a function" — the default is comfortably
    // above TURN_TOKEN_HARD_FLOOR_S so existing tests are unaffected.
    GetTokenSecondsLeft: vi.fn((): number | null => 3600),
    GetToken: () => "test-token",
    GetUserId: () => "user-1",
    GetSessionIdentity: () => "user-1-session",
  },
}));

import { KeyCloakService } from "../../../security/KeycloakService";
import { groupTraceEntries } from "../../utils/traceUtils";
import { toolFailureDetail } from "../../utils/toolFailureTrace";

const preparation = {
  agent_configuration_revision: 1,
  space_id: "space-1",
  agent_instance_id: "agent-1",
  supports_streaming: true,
  supports_hitl: true,
  model_choice: null,
  model_error: null,
  inference: {
    key: { source_id: "source", upstream_model_id: "model" },
    source: "default",
    options: {},
    source_revision: 1,
    snapshot_revision: 1,
    policy_revision: 1,
  },
};

let prepareExecutionImpl: (args: unknown) => Promise<unknown> = async () => ({
  ...preparation,
  execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
  chat_controls: [],
  capability_base_urls: {},
});
const prepareExecutionCalls: unknown[] = [];

function mockMutationResult<T>(promise: Promise<T>): Promise<T> & { unwrap: () => Promise<T> } {
  const result = promise as Promise<T> & { unwrap: () => Promise<T> };
  result.unwrap = () => promise;
  return result;
}

vi.mock("../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useRecordChatStreamStopMutation: () => [() => Promise.resolve({ data: undefined })],
  usePrepareExecutionMutation: () => [
    (args: unknown) => {
      prepareExecutionCalls.push(args);
      return mockMutationResult(prepareExecutionImpl(args));
    },
    { isLoading: false },
  ],
}));

import { useChatSse } from "./useChatSse";
import {
  useSessionUnread,
  markSessionRead,
  subscribeBackgroundSettled,
  abortTurn,
  useTurnStatus,
  type TurnStatus,
} from "./backgroundTurns";
import {
  clearSessionHistoryCache,
  getCachedSessionHistory,
  setCachedSessionHistory,
} from "../../components/pages/ManagedChatPage/sessionHistoryCache";
import type { RuntimeAwaitingHumanEvent } from "./useChatSse";
import { toThreadMessages } from "../../components/pages/ManagedChatPage/toThreadMessages";

function TestHost({ onRender }: { onRender: (hook: ReturnType<typeof useChatSse>) => void }) {
  const hook = useChatSse({
    agentInstanceId: "agent-1",
    teamId: "team-1",
    spaceId: "space-1",
    flushPendingWrites,
    onError: (msg) => onErrorMock(msg),
    onHitlUnavailable: (sid) => onHitlUnavailableMock(sid),
    onTurnStarted: () => onTurnStartedMock(),
    onTurnRejected: (draft, sessionId) => onTurnRejectedMock(draft, sessionId),
    onAwaitingHuman: (event) => onAwaitingHumanMock(event),
    onSessionTitle: (sessionId) => onSessionTitleMock(sessionId),
    onTurnPersisted: (sessionId) => onTurnPersistedMock(sessionId),
    onBackgroundTurnSettled: (sessionId, messages) => onBackgroundTurnSettledMock(sessionId, messages),
    isTurnCurrent,
    isExecutionAllowed,
  });
  onRender(hook);
  return null;
}

let flushPendingWrites: ((sessionId: string) => Promise<boolean>) | undefined;
let isTurnCurrent: ((sessionId: string) => boolean) | undefined;
let isExecutionAllowed: (() => boolean) | undefined;
const onErrorMock = vi.fn();
const onHitlUnavailableMock = vi.fn();
const onTurnStartedMock = vi.fn();
const onTurnRejectedMock = vi.fn();
const onAwaitingHumanMock = vi.fn();
const onBackgroundTurnSettledMock = vi.fn();
const onSessionTitleMock = vi.fn();
const onTurnPersistedMock = vi.fn();

describe("useChatSse — send() ordering barrier and prepare-execution failure handling", () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: ReturnType<typeof useChatSse>;

  const mount = () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<TestHost onRender={(h) => (latest = h)} />);
    });
  };

  beforeEach(() => {
    markSessionRead("session-1");
    clearSessionHistoryCache();
    flushPendingWrites = undefined;
    isTurnCurrent = undefined;
    isExecutionAllowed = undefined;
    onErrorMock.mockClear();
    onHitlUnavailableMock.mockClear();
    onTurnStartedMock.mockClear();
    onTurnRejectedMock.mockClear();
    onAwaitingHumanMock.mockClear();
    onBackgroundTurnSettledMock.mockClear();
    onSessionTitleMock.mockClear();
    onTurnPersistedMock.mockClear();
    dispatchMock.mockClear();
    prepareExecutionCalls.length = 0;
    prepareExecutionImpl = async () => ({
      ...preparation,
      execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: {},
    });
    // Reset the shared KeyCloakService mocks, including any queued
    // `...Once` values: without this an unconsumed queue entry leaks into the
    // next test and makes ordering load-bearing.
    vi.mocked(KeyCloakService.ensureFreshToken).mockReset();
    vi.mocked(KeyCloakService.ensureFreshToken).mockResolvedValue(true);
    vi.mocked(KeyCloakService.GetTokenSecondsLeft).mockReset();
    vi.mocked(KeyCloakService.GetTokenSecondsLeft).mockReturnValue(3600);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it.each(["message", "continue", "hitl"] as const)(
    "reports agent configuration changes for %s at preparation and runtime admission",
    async (mode) => {
      const fetchMock = vi.spyOn(globalThis, "fetch");
      mount();
      const run = () =>
        mode === "hitl"
          ? latest.sendHitlResume(hitlEvent, "proceed")
          : latest.send(
              "draft",
              "session-1",
              undefined,
              undefined,
              mode === "continue" ? { action: "continue", interruptionId: "stopped" } : undefined,
            );
      const normalPreparation = prepareExecutionImpl;
      prepareExecutionImpl = async () => {
        throw { status: 409, data: { code: "agent_configuration_changed" } };
      };
      await act(async () => {
        expect(await run()).toBe(false);
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(onErrorMock).toHaveBeenLastCalledWith("chatbot.agentConfigurationChanged:");
      prepareExecutionImpl = normalPreparation;
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ detail: { code: "agent_configuration_changed", message: "Changed" } }), {
          status: 409,
        }),
      );
      await act(async () => {
        expect(await run()).toBe(false);
      });
      expect(onErrorMock).toHaveBeenLastCalledWith("chatbot.agentConfigurationChanged:");
      expect(latest.messages).toEqual([]);
      fetchMock.mockRestore();
    },
  );
  it.each(["final", "awaiting_human", "status"])("reports only premature EOF as an interruption (%s)", async (kind) => {
    const event = {
      kind,
      content: "done",
      status: "running",
      request: { stage: "agent_question", question: "Continue?" },
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(`data: ${JSON.stringify(event)}\n\n`));
    mount();
    await act(async () => {
      await latest.send("hello", "session-1");
    });
  });

  it.each(["status", "awaiting_human"])("reports abort after %s, but not a failed HTTP preflight", async (kind) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify({ kind, request: { stage: "agent_question", question: "Continue?" } })}\n\n`,
                ),
              );
              init?.signal?.addEventListener("abort", () =>
                controller.error(new DOMException("Stopped", "AbortError")),
              );
            },
          }),
        ),
    );
    mount();
    let sending!: Promise<boolean>;
    await act(async () => {
      sending = latest.send("hello", "session-1");
    });
    await act(async () => {
      latest.abort();
      await sending;
    });
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response("unavailable", { status: 503 }));
    await act(async () => {
      await latest.send("hello", "session-1");
    });
  });

  it.each([false, true])("rejects %s resume/send when availability changes during preparation", async (resume) => {
    vi.stubGlobal("fetch", vi.fn());
    let available = true;
    isTurnCurrent = () => true;
    isExecutionAllowed = () => available;
    const preparation = deferred<unknown>();
    prepareExecutionImpl = () => preparation.promise;
    mount();
    let result!: Promise<boolean>;
    await act(async () => {
      result = resume
        ? latest.sendHitlResume(
            {
              type: "awaiting_human",
              session_id: "saved",
              exchange_id: "exchange",
              payload: {
                stage: "agent_question",
                question: "Question",
                interrupt_id: "interrupt",
                occurrence_id: "occurrence",
              },
            },
            undefined,
            "answer",
          )
        : latest.send("preserved draft", "saved");
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    available = false;
    let accepted: boolean | undefined;
    await act(async () => {
      preparation.resolve({
        ...preparation,
        execute_stream_url: "/runtime/stream",
        chat_controls: [],
        capability_base_urls: {},
      });
      accepted = await result;
    });
    expect(accepted).toBe(false);
    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(latest.messages).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not send the bearer to a tampered preparation URL", async () => {
    prepareExecutionImpl = async () => ({
      ...preparation,
      execute_stream_url: "https://outside.example/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: {},
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(onErrorMock).toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("never calls prepare-execution when the write barrier reports a failure", async () => {
    flushPendingWrites = async () => false;
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(prepareExecutionCalls).toHaveLength(0);
    expect(latest.waitResponse).toBe(false);
    // The turn never started — the caller must not clear composer state.
    expect(onTurnStartedMock).not.toHaveBeenCalled();
  });

  it("passes the target session id to the write barrier", async () => {
    const seenSids: unknown[] = [];
    flushPendingWrites = async (sid: string) => {
      seenSids.push(sid);
      return true;
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    await act(async () => {
      await latest.send("hello", "session-42");
    });

    expect(seenSids).toEqual(["session-42"]);
    fetchSpy.mockRestore();
  });

  it.each([
    { offered: true, requested: true, expected: true },
    { offered: true, requested: false, expected: false },
    { offered: true, requested: undefined, expected: true },
    { offered: false, requested: true, expected: undefined },
  ])(
    "uses the current preparation for first-turn ask_user availability ($offered, $requested)",
    async ({ offered, requested, expected }) => {
      prepareExecutionImpl = async () => ({
        ...preparation,
        execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
        chat_controls: offered
          ? [{ capability_id: "platform", widget: "ask_user_toggle", params: { default: true } }]
          : [],
        capability_base_urls: {},
      });
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
      mount();

      await act(async () => {
        await latest.send("first question", "session-1", requested === undefined ? {} : { ask_user: requested });
      });

      const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
      expect(body.runtime_context.ask_user).toBe(expected);
      fetchSpy.mockRestore();
    },
  );

  it("forwards a caller-supplied prompt command descriptor on runtime_context", async () => {
    // The trigger slice sets `command` on the context it already passes; the
    // send path must carry it through untouched, and leave it absent for an
    // ordinary turn.
    flushPendingWrites = async () => true;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    await act(async () => {
      await latest.send("Résume le document : 33 lignes", "session-1", {
        command: { command: "summary", appended_text: "33 lignes", prompt_id: "p-1", prompt_name: "Revue" },
      });
    });

    const bodyOf = (call: Parameters<typeof fetch>) => JSON.parse(String((call[1] as RequestInit).body));
    expect(fetchSpy).toHaveBeenCalled();
    const withCommand = bodyOf(fetchSpy.mock.calls[0] as Parameters<typeof fetch>);
    expect(withCommand.runtime_context.command).toEqual({
      command: "summary",
      appended_text: "33 lignes",
      prompt_id: "p-1",
      prompt_name: "Revue",
    });
    // The turn's own input is the assembled text, never the command.
    expect(withCommand.input).toBe("Résume le document : 33 lignes");

    fetchSpy.mockClear();
    await act(async () => {
      await latest.send("plain question", "session-1");
    });
    const plain = bodyOf(fetchSpy.mock.calls[0] as Parameters<typeof fetch>);
    expect(plain.runtime_context.command).toBeUndefined();

    fetchSpy.mockRestore();
  });

  it.each(["user", "agent", "child"] as const)(
    "projects one compact %s skill load from repeated live statuses",
    async (source) => {
      const load = {
        name: "meeting-minutes",
        origin: source === "user" ? "user" : "agent",
        load_id: "same-load",
        revision: "snapshot",
        agent_id: "test",
        child: source === "child",
        child_id: source === "child" ? "child" : null,
      };
      const status = { kind: "status", status: "skill_loaded", skill_load: load };
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(
          new Response(`data: ${JSON.stringify(status)}\n\ndata: ${JSON.stringify(status)}\n\n`, { status: 200 }),
        );
      mount();
      await act(async () => {
        await latest.send("notes", "session-1", {
          skill: { name: "meeting-minutes", skill_id: "meeting-minutes", space_id: "local" },
        });
      });
      const rows = latest.messages.filter((message) => message.channel === "system_note");
      expect(rows).toHaveLength(1);
      expect(rows[0].parts).toEqual([{ type: "text", text: "meeting-minutes" }]);
      expect(rows[0].metadata?.extras).toEqual({ skill_load: load });
      expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).runtime_context.skill).toEqual({
        name: "meeting-minutes",
        skill_id: "meeting-minutes",
        space_id: "local",
      });
      expect(latest.messages.find((message) => message.role === "user")?.metadata?.extras?.skill_invocation).toEqual({
        name: "meeting-minutes",
        skill_id: "meeting-minutes",
        space_id: "local",
      });
      fetchSpy.mockRestore();
    },
  );

  it("preserves a managed MCP display name separately from its execution name", async () => {
    const name = "mcp_b1322accb3dd44acbaf1dbdc2114db4f_cb162d4eff0f3b93";
    const displayName = "Parc Eolien · production_par_eolienne";
    const events = [
      { kind: "tool_call", call_id: "windfarm", tool_name: name, display_name: displayName, arguments: {} },
      { kind: "tool_result", call_id: "windfarm", content: "done" },
      { kind: "final", content: "Done.", finish_reason: "stop" },
    ];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")));
    mount();
    await act(async () => {
      await latest.send("production", "session-1");
    });
    expect(latest.messages.find((message) => message.channel === "tool_call")?.parts).toEqual([
      { type: "tool_call", call_id: "windfarm", name, display_name: displayName, args: {} },
    ]);
    fetchSpy.mockRestore();
  });

  it("retains structured search and read references before the final frame", async () => {
    const source = { uid: "doc", title: "Guide", content: "Evidence", score: 0.8 };
    const reference = { type: "link", kind: "citation", document_uid: "doc", href: "/documents/doc", title: "Guide" };
    const events = [
      { kind: "tool_result", call_id: "search", content: "Evidence", sources: [source] },
      { kind: "tool_result", call_id: "read", content: "Partial text", ui_parts: [reference] },
      { kind: "final", content: "No Markdown references", sources: [source], ui_parts: [reference] },
    ];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")));
    mount();
    await act(async () => {
      await latest.send("Read", "session-1");
    });
    const toolResults = latest.messages.filter((message) => message.channel === "tool_result");
    expect(toolResults[0].metadata?.sources).toEqual([source]);
    expect(toolResults[1].parts).toContainEqual(reference);
    fetchSpy.mockRestore();
  });

  describe("support reference of a live tool failure", () => {
    const failedSearch = [
      { kind: "tool_call", call_id: "search", tool_name: "search_documents", arguments: { query: "q" } },
      {
        kind: "tool_result",
        call_id: "search",
        failure: { code: "service_error", status: 500 },
        content: "The service could not complete this operation.",
      },
      { kind: "final", content: "Sorry.", finish_reason: "stop" },
    ];
    const references = (messages: typeof latest.messages) =>
      groupTraceEntries(messages)
        .filter((entry) => entry.kind === "combo")
        .map((entry) => toolFailureDetail(entry)?.reference);
    const stream = (headers: Record<string, string>) =>
      vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(
          new Response(failedSearch.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers }),
        );

    it("is the exchange_id the runtime announced, before and after a reload", async () => {
      const fetchSpy = stream({ "X-Fred-Exchange-Id": "exchange-from-runtime" });
      mount();
      await act(async () => {
        await latest.send("find it", "session-1");
      });
      expect(references(latest.messages)).toEqual(["exchange-from-runtime"]);
      // The optimistic user message joined the runtime's exchange too.
      expect(new Set(latest.messages.map((message) => message.exchange_id))).toEqual(
        new Set(["exchange-from-runtime"]),
      );
      // The runtime saves the turn under the id it announced (fred-runtime's
      // test_stream_announces_the_exchange_id_its_logs_and_history_carry):
      // the reloaded rows show the same reference.
      const row = { session_id: "session-1", exchange_id: "exchange-from-runtime", timestamp: "", metadata: {} };
      const reloaded: typeof latest.messages = [
        {
          ...row,
          rank: 1,
          role: "assistant",
          channel: "tool_call",
          parts: [{ type: "tool_call", call_id: "search", name: "search_documents", args: { query: "q" } }],
        },
        {
          ...row,
          rank: 2,
          role: "tool",
          channel: "tool_result",
          parts: [
            { type: "tool_result", call_id: "search", content: "", failure: { code: "service_error", status: 500 } },
          ],
        },
      ];
      expect(references(reloaded)).toEqual(references(latest.messages));
      fetchSpy.mockRestore();
    });

    it("is never the browser's own name when the stream announces none", async () => {
      const fetchSpy = stream({});
      mount();
      await act(async () => {
        await latest.send("find it", "session-1");
      });
      expect(references(latest.messages)).toEqual([null]);
      fetchSpy.mockRestore();
    });
  });

  it("preserves safe tabular failure details across streaming and a history round trip in a partial batch", async () => {
    const events = [
      {
        kind: "tool_call",
        call_id: "failed-call",
        tool_name: "describe_tabular_documents",
        arguments: { document_uids: ["bad-id"] },
      },
      { kind: "tool_call", call_id: "successful-call", tool_name: "list_tabular_documents", arguments: {} },
      {
        kind: "tool_result",
        call_id: "failed-call",
        failure: { code: "authentication_required", status: 401, message: "Authentication was refused." },
        content: "Authentication must be restored before retrying.",
      },
      { kind: "tool_result", call_id: "successful-call", content: "[]" },
    ];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { status: 200 }),
      );
    mount();
    await act(async () => {
      await latest.send("inspect data", "session-1");
    });
    const details = (messages: typeof latest.messages) =>
      groupTraceEntries(messages)
        .filter((entry) => entry.kind === "combo")
        .map(toolFailureDetail);
    const live = details(latest.messages);
    expect(live).toHaveLength(2);
    expect(live[0]).toMatchObject({
      arguments: { document_uids: "bad-id" },
      message: "Authentication was refused.",
      status: 401,
    });
    expect(live[1]).toBeNull();
    const reloaded: typeof latest.messages = JSON.parse(JSON.stringify(latest.messages));
    expect(details(reloaded)).toEqual(live);
    for (const messages of [latest.messages, reloaded]) {
      expect(messages.flatMap((message) => message.parts)).toContainEqual(
        expect.objectContaining({
          type: "tool_call",
          call_id: "failed-call",
          args: { document_uids: ["bad-id"] },
        }),
      );
    }
    fetchSpy.mockRestore();
  });

  it("posts steering through the prepared runtime URL", async () => {
    let finishStream!: (response: Response) => void;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (finishStream = resolve)))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_id: "session-1",
            exchange_id: "",
            rank: -1,
            timestamp: "2026-11-06T12:00:00Z",
            role: "user",
            channel: "final",
            parts: [{ type: "text", text: "new direction" }],
            metadata: { extras: { steered_message_id: "message-1", steering_state: "pending" } },
          }),
          { status: 202 },
        ),
      );
    mount();
    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("original", "session-1");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    let accepted = "rejected";
    await act(async () => {
      accepted = await latest.steerActiveTurn("session-1", "message-1", "new direction");
    });
    expect(accepted).toBe("accepted");
    expect(fetchSpy.mock.calls[1][0]).toBe("/runtime/agents-v2/agents/sessions/session-1/steer?message_id=message-1");
    const body = JSON.parse(String(fetchSpy.mock.calls[1][1]?.body));
    expect(body).toMatchObject({
      agent_instance_id: "agent-1",
      session_id: "session-1",
      input: "new direction",
    });
    expect(
      latest.messages.find((message) => message.metadata?.extras?.steered_message_id === "message-1"),
    ).toMatchObject({
      rank: expect.any(Number),
      metadata: { extras: { steering_state: "pending" } },
    });
    finishStream(new Response("", { status: 200 }));
    await act(async () => await sendPromise);
    fetchSpy.mockRestore();
  });

  it.each(["identity", "conversation"])("refuses a steer when its %s changes during preparation", async (change) => {
    const preparation = deferred<unknown>();
    prepareExecutionImpl = () => preparation.promise;
    let activeSessionId = "session-1";
    isTurnCurrent = (id) => id === activeSessionId;
    const identity = vi.spyOn(KeyCloakService, "GetSessionIdentity").mockReturnValue("login-a");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mount();
    let submitting!: Promise<"accepted" | "rejected" | "uncertain">;
    await act(async () => {
      submitting = latest.steerActiveTurn("session-1", "m1", "private update");
    });
    if (change === "identity") identity.mockReturnValue("login-b");
    else activeSessionId = "session-2";
    act(() => latest.replaceAllMessages([]));
    await act(async () => {
      preparation.resolve({ execute_stream_url: "/runtime/agents/execute/stream", chat_controls: [] });
      expect(await submitting).toBe("rejected");
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(latest.messages).toEqual([]);
    identity.mockRestore();
    fetchSpy.mockRestore();
  });

  it("submits steers in send order when the first preparation is delayed", async () => {
    let finishStream!: (response: Response) => void;
    const firstPreparation = deferred<unknown>();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (finishStream = resolve)))
      .mockImplementation((_url, options) => {
        const messageId = new URL(String(_url), "http://localhost").searchParams.get("message_id");
        const input = JSON.parse(String(options?.body)).input;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              session_id: "session-1",
              exchange_id: `pending:${messageId}`,
              rank: messageId === "m1" ? -1 : -2,
              timestamp: "2026-11-06T12:00:00Z",
              role: "user",
              channel: "final",
              parts: [{ type: "text", text: input }],
              metadata: { extras: { steered_message_id: messageId, steering_state: "pending" } },
            }),
            { status: 202 },
          ),
        );
      });
    mount();
    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("original", "session-1");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    prepareExecutionImpl = () => firstPreparation.promise;
    let firstSteer!: Promise<"accepted" | "rejected" | "uncertain">;
    let secondSteer!: Promise<"accepted" | "rejected" | "uncertain">;
    await act(async () => {
      firstSteer = latest.steerActiveTurn("session-1", "m1", "first update");
      secondSteer = latest.steerActiveTurn("session-1", "m2", "second update");
    });
    const pendingTexts = () =>
      toThreadMessages(latest.messages, true)
        .filter((message) => message.role === "user" && message.steeringState === "pending")
        .map((message) => message.text);
    expect(pendingTexts()).toEqual(["first update", "second update"]);
    expect(prepareExecutionCalls).toHaveLength(2);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      firstPreparation.resolve({
        execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
        chat_controls: [],
        capability_base_urls: {},
      });
      expect(await firstSteer).toBe("accepted");
      expect(await secondSteer).toBe("accepted");
    });
    expect(pendingTexts()).toEqual(["first update", "second update"]);
    expect(fetchSpy.mock.calls[1][0]).toContain("message_id=m1");
    expect(fetchSpy.mock.calls[2][0]).toContain("message_id=m2");
    expect(prepareExecutionCalls).toHaveLength(3);
    finishStream(new Response("", { status: 200 }));
    await act(async () => await sendPromise);
    fetchSpy.mockRestore();
  });

  it("continues with the next steer after the first preparation fails", async () => {
    let finishStream!: (response: Response) => void;
    const firstPreparation = deferred<unknown>();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (finishStream = resolve)))
      .mockResolvedValue(
        new Response(JSON.stringify({ session_id: "session-1", metadata: { extras: {} } }), { status: 202 }),
      );
    mount();
    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("original", "session-1");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    let preparationCount = 0;
    prepareExecutionImpl = () =>
      preparationCount++ === 0
        ? firstPreparation.promise
        : Promise.resolve({ execute_stream_url: "/runtime/agents-v2/agents/execute/stream" });
    let firstSteer!: Promise<"accepted" | "rejected" | "uncertain">;
    let secondSteer!: Promise<"accepted" | "rejected" | "uncertain">;
    await act(async () => {
      firstSteer = latest.steerActiveTurn("session-1", "m1", "first update");
      secondSteer = latest.steerActiveTurn("session-1", "m2", "second update");
    });
    expect(preparationCount).toBe(1);
    await act(async () => {
      firstPreparation.reject(new Error("preparation failed"));
      expect(await firstSteer).toBe("rejected");
      expect(await secondSteer).toBe("accepted");
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1][0]).toContain("message_id=m2");
    finishStream(new Response("", { status: 200 }));
    await act(async () => await sendPromise);
    fetchSpy.mockRestore();
  });

  it("does not let a later steer overtake a request with an uncertain outcome", async () => {
    let finishStream!: (response: Response) => void;
    const firstResponse = deferred<Response>();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (finishStream = resolve)))
      .mockImplementationOnce(() => firstResponse.promise);
    mount();
    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("original", "session-1");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    let firstSteer!: Promise<"accepted" | "rejected" | "uncertain">;
    let secondSteer!: Promise<"accepted" | "rejected" | "uncertain">;
    await act(async () => {
      firstSteer = latest.steerActiveTurn("session-1", "m1", "first update");
      secondSteer = latest.steerActiveTurn("session-1", "m2", "second update");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    });
    expect(prepareExecutionCalls).toHaveLength(2);
    await act(async () => {
      firstResponse.reject(new Error("response lost"));
      expect(await firstSteer).toBe("uncertain");
      expect(await secondSteer).toBe("rejected");
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(latest.messages.some((message) => message.metadata?.extras?.steered_message_id === "m2")).toBe(false);
    finishStream(new Response("", { status: 200 }));
    await act(async () => await sendPromise);
    fetchSpy.mockRestore();
  });

  it("reports uncertain steering when the request loses its response", async () => {
    let finishStream!: (response: Response) => void;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (finishStream = resolve)))
      .mockRejectedValueOnce(new Error("network lost"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_id: "session-1",
            exchange_id: "",
            rank: -1,
            timestamp: "2026-11-06T12:00:00Z",
            role: "user",
            channel: "final",
            parts: [{ type: "text", text: "new direction" }],
            metadata: { extras: { steered_message_id: "message-1", steering_state: "pending" } },
          }),
          { status: 202 },
        ),
      );
    mount();
    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("original", "session-1");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    const uses = [{ prompt_id: "prompt-a", occurrence_id: "occurrence-a" }];
    let outcome = "rejected";
    await act(async () => {
      outcome = await latest.steerActiveTurn("session-1", "message-1", "new direction", uses);
    });
    expect(outcome).toBe("uncertain");
    expect(
      latest.messages.find((message) => message.metadata?.extras?.steered_message_id === "message-1")?.metadata?.extras,
    ).toMatchObject({ steering_submission: "uncertain" });
    await act(async () => {
      expect(await latest.steerActiveTurn("session-1", "message-2", "later update")).toBe("rejected");
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(latest.messages.some((message) => message.metadata?.extras?.steered_message_id === "message-2")).toBe(false);
    const provisionalRank = latest.messages.find(
      (message) => message.metadata?.extras?.steered_message_id === "message-1",
    )?.rank;
    finishStream(new Response("", { status: 200 }));
    await act(async () => await sendPromise);
    await act(async () => {
      outcome = await latest.steerActiveTurn("session-1", "message-1", "new direction");
    });
    expect(outcome).toBe("accepted");
    expect(JSON.parse(String(fetchSpy.mock.calls[1][1]?.body)).prompt_uses).toEqual(uses);
    expect(JSON.parse(String(fetchSpy.mock.calls[2][1]?.body)).prompt_uses).toEqual(uses);
    expect(
      latest.messages.filter((message) => message.metadata?.extras?.steered_message_id === "message-1"),
    ).toHaveLength(1);
    expect(latest.messages.find((message) => message.metadata?.extras?.steered_message_id === "message-1")?.rank).toBe(
      provisionalRank,
    );
    fetchSpy.mockRestore();
  });

  it("does not restore a pending rank when HTTP responds after the delivery event", async () => {
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: (controller) => (streamController = controller) });
    const steeringResponse = deferred<Response>();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(stream, { status: 200 }))
      .mockImplementationOnce(() => steeringResponse.promise);
    mount();
    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("original", "session-1");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    let steerPromise!: Promise<"accepted" | "rejected" | "uncertain">;
    await act(async () => {
      steerPromise = latest.steerActiveTurn("session-1", "message-1", "new direction");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    });
    expect(
      latest.messages.find((message) => message.metadata?.extras?.steered_message_id === "message-1")?.rank,
    ).toBeLessThan(0);
    await act(async () => {
      streamController.enqueue(
        new TextEncoder().encode(
          `data: ${JSON.stringify({ kind: "steered_user_message", message_id: "message-1", content: "new direction", rank: 2 })}\n\n`,
        ),
      );
      await Promise.resolve();
    });
    await vi.waitFor(() =>
      expect(
        latest.messages.find((message) => message.metadata?.extras?.steered_message_id === "message-1")?.rank,
      ).toBe(2),
    );
    await act(async () => {
      steeringResponse.resolve(
        new Response(
          JSON.stringify({
            session_id: "session-1",
            exchange_id: "",
            rank: -1,
            timestamp: "2026-11-06T12:00:00Z",
            role: "user",
            channel: "final",
            parts: [{ type: "text", text: "new direction" }],
            metadata: { extras: { steered_message_id: "message-1", steering_state: "pending" } },
          }),
          { status: 202 },
        ),
      );
      expect(await steerPromise).toBe("accepted");
    });
    expect(
      latest.messages.find((message) => message.metadata?.extras?.steered_message_id === "message-1"),
    ).toMatchObject({
      rank: 2,
      metadata: { extras: { steering_state: "delivered" } },
    });
    await act(async () => {
      streamController.enqueue(new TextEncoder().encode('data: {"kind":"final","content":"done"}\n\n'));
      streamController.close();
      await sendPromise;
    });
    fetchSpy.mockRestore();
  });

  it.each([true, false])("retains the durable fork marker from the final frame (%s)", async (forkable) => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(`data: ${JSON.stringify({ kind: "final", content: "done", forkable })}\n\n`, { status: 200 }),
      );
    mount();
    await act(async () => {
      await latest.send("question", "session-1");
    });
    expect(
      latest.messages.find((message) => message.role === "assistant" && message.channel === "final")?.metadata
        ?.forkable,
    ).toBe(forkable);
    fetchSpy.mockRestore();
  });

  it("ignores retired tool attribution while retaining conversation usage", async () => {
    const usage = { input_tokens: 20672, output_tokens: 679, model_call_id: "response-1", tool_call_count: 2 };
    const choice = { source_id: "catalogue-a", upstream_model_id: "model-a" };
    const events = [
      { kind: "tool_call", call_id: "c1", tool_name: "read_query", model_call_usage: usage },
      { kind: "tool_result", call_id: "c1", content: "done" },
      {
        kind: "final",
        content: "done",
        model_choice: choice,
        model_call_usage: { input_tokens: 103991, output_tokens: 2956, tool_call_count: 0 },
        token_usage: { input_tokens: 100, output_tokens: 7, total_tokens: 107 },
        context_tokens: 100,
      },
    ];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { status: 200 }),
      );
    mount();
    await act(async () => {
      await latest.send("original", "session-1");
    });
    const call = latest.messages.find((message) => message.channel === "tool_call");
    expect(call?.metadata?.model_call_usage).toBeUndefined();
    expect(call?.metadata?.token_usage).toBeUndefined();
    const final = latest.messages.find((message) => message.role === "assistant" && message.channel === "final");
    expect(final?.metadata?.model_call_usage).toBeUndefined();
    expect(final?.metadata?.model_choice).toEqual(choice);
    expect(final?.metadata?.token_usage?.total_tokens).toBe(107);
    expect(final?.metadata?.context_tokens).toBe(100);
    fetchSpy.mockRestore();
  });

  it("uses server trace ranks around a message sent during a tool call", async () => {
    const events = [
      { kind: "tool_call", call_id: "c1", tool_name: "lookup", arguments: {}, rank: 1 },
      { kind: "thought_start", thought_id: "hidden", phase: "tool_use" },
      { kind: "tool_result", call_id: "c1", content: "done", rank: 2 },
      { kind: "steered_user_message", message_id: "m1", content: "change course", rank: 3 },
      { kind: "final", content: "changed", rank: 4 },
    ];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { status: 200 }),
      );
    mount();
    await act(async () => {
      await latest.send("original", "session-1");
    });
    expect(latest.messages.map(({ rank, channel }) => [rank, channel])).toEqual([
      [0, "final"],
      [1, "tool_call"],
      [2, "tool_result"],
      [3, "final"],
      [4, "final"],
    ]);
    expect(latest.messages.find((message) => message.rank === 3)?.parts).toEqual([
      { type: "text", text: "change course" },
    ]);
    fetchSpy.mockRestore();
  });

  it("shows an injected user message only after its delivery event", async () => {
    const event = { kind: "steered_user_message", message_id: "message-1", content: "new direction", sequence: 1 };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200 }));
    mount();
    await act(async () => {
      await latest.send("original", "session-1");
    });
    expect(latest.messages.filter((message) => message.role === "user").map((message) => message.parts[0])).toEqual([
      { type: "text", text: "original" },
      { type: "text", text: "new direction" },
    ]);
    fetchSpy.mockRestore();
  });

  it("calls prepare-execution and fires onTurnStarted exactly once when the write barrier reports success", async () => {
    flushPendingWrites = async () => true;
    // The stream fetch itself is irrelevant to this assertion — let it fail
    // fast rather than hang, `send()` swallows streaming errors via onError.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(prepareExecutionCalls).toHaveLength(1);
    // The turn genuinely started (prep succeeded) — even though the stream
    // itself then failed, that is a later, separate concern (onError), not
    // a reason to have skipped clearing the composer.
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("restores the draft and removes the optimistic turn after a runtime admission 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ detail: "Agent instance not found" }), { status: 404 })),
    );
    mount();
    await act(async () => {
      expect(await latest.send("preserved draft", "saved")).toBe(false);
    });
    expect(latest.messages).toEqual([]);
    expect(onTurnRejectedMock).toHaveBeenCalledWith("preserved draft", "saved");
    expect(onErrorMock).toHaveBeenCalled();
  });

  it("parses a structured length rejection, removes the optimistic message, and restores the full draft", async () => {
    flushPendingWrites = async () => true;
    prepareExecutionImpl = async () => ({
      ...preparation,
      execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: {},
      max_chat_input_chars: 5,
    });
    const rejectedDraft = "🙂🙂🙂🙂🙂🙂";
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          detail: {
            code: "chat_input_too_long",
            message: "safe backend message",
            limit_chars: 5,
            actual_chars: 6,
            input: rejectedDraft,
          },
        }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );
    mount();

    await act(async () => {
      await latest.send(rejectedDraft, "session-1");
    });

    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    expect(onTurnRejectedMock).toHaveBeenCalledWith(rejectedDraft, "session-1");
    expect(latest.messages).toHaveLength(0);
    expect(latest.maxChatInputChars).toBe(5);
    expect(onErrorMock).toHaveBeenCalledWith("chatbot.errors.chatInputTooLong:5");
    expect(onErrorMock.mock.calls.flat().join(" ")).not.toContain(rejectedDraft);
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain(rejectedDraft);
    errorSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it("suppresses a late length rejection after the request's session is reset", async () => {
    flushPendingWrites = async () => true;
    prepareExecutionImpl = async () => ({
      ...preparation,
      execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: {},
      max_chat_input_chars: 10,
    });
    const response = deferred<Response>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockReturnValue(response.promise);
    mount();

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("old session draft", "session-a");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    act(() => latest.reset());
    response.resolve(
      new Response(
        JSON.stringify({
          detail: {
            code: "chat_input_too_long",
            message: "safe backend message",
            limit_chars: 5,
            actual_chars: 17,
          },
        }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );
    await act(async () => sendPromise);

    expect(onTurnRejectedMock).not.toHaveBeenCalled();
    expect(onErrorMock).not.toHaveBeenCalled();
    expect(latest.maxChatInputChars).toBeUndefined();
    expect(latest.messages).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  it("suppresses a late length rejection after navigation changes session before reset runs", async () => {
    flushPendingWrites = async () => true;
    let activeSessionId = "session-a";
    isTurnCurrent = (turnSessionId) => turnSessionId === activeSessionId;
    prepareExecutionImpl = async () => ({
      ...preparation,
      execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: {},
      max_chat_input_chars: 10,
    });
    const response = deferred<Response>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockReturnValue(response.promise);
    mount();

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("old session draft", "session-a");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    activeSessionId = "session-b";
    response.resolve(
      new Response(
        JSON.stringify({
          detail: {
            code: "chat_input_too_long",
            message: "safe backend message",
            limit_chars: 5,
            actual_chars: 17,
          },
        }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );
    await act(async () => sendPromise);

    expect(onTurnRejectedMock).not.toHaveBeenCalled();
    expect(onErrorMock).not.toHaveBeenCalled();
    expect(latest.maxChatInputChars).toBe(10);
    fetchSpy.mockRestore();
  });

  it("omits the frontend limit when an older preparation does not publish it", async () => {
    mount();

    await act(async () => {
      await latest.prepareChatControls();
    });

    expect(latest.maxChatInputChars).toBeUndefined();
  });

  it("surfaces onError, never throws, and never fires onTurnStarted when prepare-execution itself rejects", async () => {
    flushPendingWrites = async () => true;
    prepareExecutionImpl = async () => {
      throw new Error("Session is not usable for this execution.");
    };
    mount();

    // Must resolve cleanly (not reject) — this is the exact bug: an
    // unguarded `await prepareExecution(...).unwrap()` used to leave this
    // promise rejecting with no caller ever catching it.
    await expect(
      act(async () => {
        await latest.send("hello", "session-1");
      }),
    ).resolves.toBeUndefined();

    expect(onErrorMock).toHaveBeenCalledTimes(1);
    expect(onErrorMock.mock.calls[0][0]).toContain("Session is not usable for this execution.");
    expect(latest.waitResponse).toBe(false);
    // The turn never started — composer input/attachments must survive so a
    // retry doesn't force the user to retype.
    expect(onTurnStartedMock).not.toHaveBeenCalled();
  });

  it("surfaces the backend detail (never '[object Object]') when prepare-execution rejects with an RTK Query error", async () => {
    flushPendingWrites = async () => true;
    // The real-world failure: `prepareExecution(...).unwrap()` rejects with a
    // FetchBaseQueryError ({ status, data }), which is NOT an Error and has no
    // `.message`. The old `String(err)` rendered "[object Object]" and hid the
    // real cause (#2449).
    prepareExecutionImpl = async () => {
      throw { status: 422, data: { detail: "Runtime not connected for this agent." } };
    };
    mount();

    await expect(
      act(async () => {
        await latest.send("hello", "session-1");
      }),
    ).resolves.toBeUndefined();

    expect(onErrorMock).toHaveBeenCalledTimes(1);
    const message = onErrorMock.mock.calls[0][0] as string;
    expect(message).toContain("Runtime not connected for this agent.");
    expect(message).not.toContain("[object Object]");
    expect(onTurnStartedMock).not.toHaveBeenCalled();
  });

  it("surfaces a SerializedError's message when prepare-execution rejects with one (no status field)", async () => {
    flushPendingWrites = async () => true;
    // RTK Query also rejects with a bare SerializedError ({ name, message })
    // when the mutation throws before producing a FetchBaseQueryError — also
    // not a real Error instance, so it needs the same normalization path.
    prepareExecutionImpl = async () => {
      throw { name: "Error", message: "Failed to fetch" };
    };
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(onErrorMock).toHaveBeenCalledTimes(1);
    const message = onErrorMock.mock.calls[0][0] as string;
    expect(message).toContain("Failed to fetch");
    expect(message).not.toContain("[object Object]");
  });

  it("a retry after a prepare-execution failure starts exactly one turn", async () => {
    flushPendingWrites = async () => true;
    prepareExecutionImpl = async () => {
      throw new Error("transient 503");
    };
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });
    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(onErrorMock).toHaveBeenCalledTimes(1);

    // Explicit retry: this time prepare-execution succeeds.
    prepareExecutionImpl = async () => ({
      ...preparation,
      execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: {},
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    // Exactly one turn actually started across both attempts — no duplicate
    // from the first, failed attempt. The lock was released on the earlier
    // failure — otherwise this second attempt would never have reached
    // prepare-execution at all.
    expect(prepareExecutionCalls).toHaveLength(2);
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("double Enter during prepare-execution: only one prepare-execution and one turn", async () => {
    flushPendingWrites = async () => true;
    const prep = deferred<unknown>();
    prepareExecutionImpl = () => prep.promise;
    mount();

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));

    // Everything inside ONE act() scope: two overlapping, unawaited async
    // act() calls left dangling work that leaked into a LATER, unrelated
    // test in an earlier version of this suite (see useManagedChat.test.tsx
    // for the writeup) — React's act() tracking does not support nested/
    // overlapping open scopes. Calling send() directly (not each wrapped in
    // its own act()) avoids that entirely.
    await act(async () => {
      // Two Enters fired back to back, before prepare-execution has settled.
      const firstSend = latest.send("hello", "session-1");
      const secondSend = latest.send("hello", "session-1");
      prep.resolve({
        ...preparation,
        execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
        chat_controls: [],
        capability_base_urls: {},
      });
      await Promise.all([firstSend, secondSend]);
    });

    // Only the first call's preflight ever reached prepare-execution — the
    // second was dropped outright, not queued/merged/replacing the first.
    expect(prepareExecutionCalls).toHaveLength(1);
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("cancellation during prepare-execution: onTurnStarted never fires, and a later Send is not blocked", async () => {
    flushPendingWrites = async () => true;
    const prep = deferred<unknown>();
    prepareExecutionImpl = () => prep.promise;
    mount();

    await act(async () => {
      const sendPromise = latest.send("hello", "session-1");
      // The user clicks Stop while prepare-execution is still pending.
      latest.abort();
      // The network reply arrives late, after cancellation.
      prep.resolve({
        ...preparation,
        execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
        chat_controls: [],
        capability_base_urls: {},
      });
      await sendPromise;
    });

    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(latest.messages).toHaveLength(0); // no optimistic bubble created
    expect(latest.waitResponse).toBe(false);

    // The lock must not be stuck — a subsequent Send proceeds normally.
    prepareExecutionImpl = async () => ({
      ...preparation,
      execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: {},
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("a stale, aborted attempt's late resumption never releases a later attempt's lock — a third send is still ignored, and the later attempt starts exactly one turn", async () => {
    flushPendingWrites = async () => true;
    const prep = deferred<unknown>();
    prepareExecutionImpl = () => prep.promise;
    mount();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));

    await act(async () => {
      // A starts preflighting.
      const sendA = latest.send("hello", "session-1");
      // The user hits Stop before A's own await (token refresh) has even
      // settled — A is cancelled mid-flight, well before reaching
      // prepare-execution.
      latest.abort();
      // B starts immediately after — the lock was freed by abort(), so B
      // becomes the new owner.
      const sendB = latest.send("hello", "session-1");
      // Let A's suspended continuation resume and run its own cleanup. It
      // must be a complete no-op on B's lock/abortRef/waitResponse.
      await sendA;

      // A third send, fired right now while B is still preflighting (not
      // yet reached prepare-execution), is still dropped outright — proving
      // A's stale cleanup did not free B's slot.
      const sendC = latest.send("hello", "session-1");
      await sendC;

      // B's prepare-execution reply finally arrives.
      prep.resolve({
        ...preparation,
        execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
        chat_controls: [],
        capability_base_urls: {},
      });
      await sendB;
    });

    // Exactly one prepare-execution call: A never reached it (aborted
    // first), and C was dropped by the still-held lock — only B's own call
    // remains.
    expect(prepareExecutionCalls).toHaveLength(1);
    // Only B's turn ever actually started.
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    expect(latest.messages).toHaveLength(1);
    expect(latest.waitResponse).toBe(false);
    fetchSpy.mockRestore();
  });

  it("sendHitlResume taking over from a preflighting send() frees the lock immediately — a later send is not blocked", async () => {
    // Regression test: sendHitlResume used to reassign abortRef without
    // touching preflightOwnerRef, so a send() it superseded stayed the
    // lock's "owner" until its own stale continuation happened to resume —
    // which could be arbitrarily late, silently dropping any send() fired
    // in the meantime.
    flushPendingWrites = async () => true;
    mount();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));

    const pendingHitl: RuntimeAwaitingHumanEvent = {
      type: "awaiting_human",
      session_id: "session-1",
      exchange_id: "exch-1",
      payload: { interrupt_id: "interrupt-1" },
    };

    await act(async () => {
      // A starts preflighting — synchronously acquires the reentrancy lock.
      const sendA = latest.send("hello", "session-1");
      // The pending HITL card is answered while A is still preflighting.
      // Fired in the same synchronous tick, before A's own stale
      // continuation has had a chance to run — exactly the window the fix
      // targets.
      const hitlPromise = latest.sendHitlResume(pendingHitl, "yes");
      // A third attempt, fired immediately after sendHitlResume takes over
      // — must NOT be dropped. Before the fix, preflightOwnerRef still
      // pointed at A's (aborted, but not yet self-cleaned) controller here.
      const sendC = latest.send("hello", "session-1");
      await Promise.all([sendA, hitlPromise, sendC]);
    });

    // Neither A (cancelled by the HITL takeover) nor the HITL resume itself
    // (cancelled in turn by the third send) ever reached prepare-execution
    // — only the third send's own call remains.
    expect(prepareExecutionCalls).toHaveLength(1);
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    expect(latest.waitResponse).toBe(false);
    fetchSpy.mockRestore();
  });

  it("ensureFreshToken rejection during preflight: lock released, error shown, no prepare-execution, no onTurnStarted, retry works", async () => {
    flushPendingWrites = async () => true;
    vi.mocked(KeyCloakService.ensureFreshToken).mockRejectedValueOnce(new Error("token refresh failed"));
    mount();

    // Must resolve cleanly, not reject — an uncaught rejection here would
    // surface as an unhandled promise rejection in production, since
    // handleSend() never awaits/catches send()'s own promise.
    await expect(
      act(async () => {
        await latest.send("hello", "session-1");
      }),
    ).resolves.toBeUndefined();

    expect(onErrorMock).toHaveBeenCalledTimes(1);
    expect(onErrorMock.mock.calls[0][0]).toContain("token refresh failed");
    expect(prepareExecutionCalls).toHaveLength(0);
    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(latest.waitResponse).toBe(false);

    // The lock was released on failure — an explicit retry proceeds
    // normally (mockRejectedValueOnce only applies to the first call).
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(prepareExecutionCalls).toHaveLength(1);
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("flushPendingWrites rejection during preflight: lock released, error shown, no prepare-execution, no onTurnStarted, retry works", async () => {
    // `flushPendingWrites` itself is only read once, at TestHost's render
    // (mount) time — reassigning the outer variable after mount would not
    // reach the already-rendered hook without a rerender (this file has no
    // rerender() helper). Indirect through a live-read inner function
    // instead, the same pattern `prepareExecutionImpl` already relies on.
    let flushImpl: () => Promise<boolean> = async () => {
      throw new Error("write flush failed");
    };
    flushPendingWrites = () => flushImpl();
    mount();

    await expect(
      act(async () => {
        await latest.send("hello", "session-1");
      }),
    ).resolves.toBeUndefined();

    expect(onErrorMock).toHaveBeenCalledTimes(1);
    expect(onErrorMock.mock.calls[0][0]).toContain("write flush failed");
    expect(prepareExecutionCalls).toHaveLength(0);
    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(latest.waitResponse).toBe(false);

    // Retry, this time the write barrier succeeds.
    flushImpl = async () => true;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(prepareExecutionCalls).toHaveLength(1);
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("reset() during A's preflight, then B starts and completes: A's late resolution does not alter B's state", async () => {
    flushPendingWrites = async () => true;
    const preps = [deferred<unknown>(), deferred<unknown>()];
    let callIndex = 0;
    prepareExecutionImpl = () => preps[callIndex++].promise;
    mount();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));

    await act(async () => {
      const sendA = latest.send("hello", "session-1");
      // reset() (e.g. leaving the chat page) cancels A outright and clears
      // all state — the lock is freed immediately for a next attempt.
      latest.reset();
      const sendB = latest.send("world", "session-2");
      // A's reply arrives late, after reset() and after B has already
      // taken over the lock.
      preps[0].resolve({
        ...preparation,
        execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
        chat_controls: [],
        capability_base_urls: {},
      });
      await sendA;
      preps[1].resolve({
        ...preparation,
        execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
        chat_controls: [],
        capability_base_urls: {},
      });
      await sendB;
    });

    // Only B's turn started, with exactly B's own optimistic message — A's
    // late resolution left no trace (no stray onTurnStarted, no stray
    // message, no stuck waitResponse).
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    expect(latest.messages).toHaveLength(1);
    expect(latest.messages[0].parts[0]).toMatchObject({ type: "text", text: "world" });
    expect(latest.waitResponse).toBe(false);
    fetchSpy.mockRestore();
  });

  // Backend-rendered copy (e.g. FredHitlMiddleware's approval prompt) reads
  // runtime_context.language — it silently defaulted to English regardless of
  // the UI's own locale because nothing ever sent it. Fixed by reading the
  // live i18next language (mocked to "fr-FR" for this file, see the
  // react-i18next mock above) into every request's runtime_context.
  it("an interrupted run gives the draft back and offers continue or restart on the HITL card", async () => {
    flushPendingWrites = async () => true;
    const interrupted = {
      kind: "execution_interrupted",
      interruption_id: "int-1",
      request: { stage: "execution_interrupted", metadata: { node_id: "publish", node_title: "Publish" } },
    };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(`data: ${JSON.stringify(interrupted)}\n\n`, { status: 200 }));
    mount();

    await act(async () => {
      await latest.send("again", "session-1");
    });

    expect(latest.messages).toHaveLength(0);
    expect(onTurnRejectedMock).toHaveBeenCalledWith("", "session-1");
    const card = onAwaitingHumanMock.mock.calls[0][0] as RuntimeAwaitingHumanEvent;
    expect(card.payload.stage).toBe("execution_interrupted");
    expect(card.payload.choices?.map((choice) => choice.id)).toEqual(["continue", "restart", "later"]);
    expect(card.payload.metadata?.interruption_id).toBe("int-1");
    fetchSpy.mockRestore();
  });

  it("continue sends the interruption with no input, no user bubble and the composer untouched", async () => {
    flushPendingWrites = async () => true;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    await act(async () => {
      await latest.send("", "session-1", undefined, undefined, { action: "continue", interruptionId: "int-1" });
    });

    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ input: "", interrupted_action: "continue", interruption_id: "int-1" });
    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(latest.messages.filter((message) => message.role === "user")).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  it("restart sends the message with interrupted_action restart", async () => {
    flushPendingWrites = async () => true;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    await act(async () => {
      await latest.send("again", "session-1", undefined, undefined, { action: "restart" });
    });

    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ input: "again", interrupted_action: "restart", interruption_id: null });
    fetchSpy.mockRestore();
  });

  it("after Stop, the next message of that session restarts, even after visiting another session", async () => {
    flushPendingWrites = async () => true;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(": accepted\n\n", { status: 200 }));
    mount();

    await act(async () => {
      await latest.send("running", "session-1");
    });
    act(() => latest.abort());
    act(() => latest.reset()); // navigating to another session
    await act(async () => {
      await latest.send("elsewhere", "session-2");
    });
    fetchSpy.mockResolvedValueOnce(new Response("refused", { status: 503 }));
    await act(async () => {
      await latest.send("after stop", "session-1");
    });
    await act(async () => {
      await latest.send("retry", "session-1");
    });
    await act(async () => {
      await latest.send("later", "session-1");
    });

    const bodies = fetchSpy.mock.calls.map((call) => JSON.parse(String(call[1]?.body)));
    expect(bodies.map((body) => body.interrupted_action)).toEqual([
      undefined,
      undefined,
      "restart",
      "restart",
      undefined,
    ]);
    fetchSpy.mockRestore();
  });

  it.each([401, 503])("send() reports HTTP %i as not accepted", async (status) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("refused", { status }));
    mount();
    let accepted: boolean | undefined;
    await act(async () => {
      accepted = await latest.send("", "session-1", undefined, undefined, {
        action: "continue",
        interruptionId: "int-1",
      });
    });
    expect(accepted).toBe(false);
    fetchSpy.mockRestore();
  });

  it("send() reports whether the turn started", async () => {
    flushPendingWrites = async () => false;
    mount();
    let started: boolean | undefined;
    await act(async () => {
      started = await latest.send("hello", "session-1");
    });
    expect(started).toBe(false);
  });

  it("send() forwards the UI language into runtime_context", async () => {
    flushPendingWrites = async () => true;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body.runtime_context.language).toBe("fr");
    fetchSpy.mockRestore();
  });

  it("sendHitlResume() forwards the UI language into runtime_context", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();
    const pendingHitl: RuntimeAwaitingHumanEvent = {
      type: "awaiting_human",
      session_id: "session-1",
      exchange_id: "exch-1",
      payload: { interrupt_id: "interrupt-1" },
    };

    await act(async () => {
      await latest.sendHitlResume(pendingHitl, "proceed");
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body.runtime_context.language).toBe("fr");
    fetchSpy.mockRestore();
  });

  it("sendHitlResume() carries the same prepared routing and composer context as send()", async () => {
    // A resumed turn used to reach the runtime with only team_id/language, so
    // it fell back to the pod default model and lost the context prompt and
    // search scope of the turn it continued.
    prepareExecutionImpl = async () => ({
      ...preparation,
      execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: {},
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();
    const pendingHitl: RuntimeAwaitingHumanEvent = {
      type: "awaiting_human",
      session_id: "session-1",
      exchange_id: "exch-1",
      payload: { interrupt_id: "int-1" },
    };

    await act(async () => {
      await latest.sendHitlResume(
        pendingHitl,
        "proceed",
        undefined,
        { selected_document_libraries_ids: ["lib-1"] },
        { document_access: { library_tag_ids: ["lib-1"], document_uids: [] } },
      );
    });

    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body.runtime_context).toMatchObject({
      selected_document_libraries_ids: ["lib-1"],
      language: "fr",
    });
    expect(body.runtime_context.space_id).toBe("space-1");
    expect(body.runtime_context).not.toHaveProperty("team_id");
    expect(body.runtime_context).not.toHaveProperty("chat_default_profile_id");
    expect(body.turn_options).toEqual({ document_access: { library_tag_ids: ["lib-1"], document_uids: [] } });
    fetchSpy.mockRestore();
  });

  it("sendHitlResume() round-trips interrupt and occurrence identity into the resume request body", async () => {
    // Resume identity: the id received on the awaiting_human SSE event
    // (LangGraph's own Interrupt.id) must be echoed back verbatim on resume —
    // the backend rejects a resume without it.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();
    const pendingHitl: RuntimeAwaitingHumanEvent = {
      type: "awaiting_human",
      session_id: "session-1",
      exchange_id: "exch-1",
      payload: { interrupt_id: "interrupt-a", occurrence_id: "call-2" },
    };

    await act(async () => {
      await latest.sendHitlResume(pendingHitl, "proceed");
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body.interrupt_id).toBe("interrupt-a");
    expect(body.occurrence_id).toBe("call-2");
    expect(body).not.toHaveProperty("checkpoint_id");
    fetchSpy.mockRestore();
  });

  it("a token that expires DURING preparation is refused without clearing the composer", async () => {
    // The preflight certifies headroom before flushPendingWrites and
    // prepare-execution, neither of which is time-bounded, so the floor is
    // re-checked at the wire. That gate must sit ABOVE onTurnStarted and the
    // optimistic user message: refusing after them would clear the user's text
    // and leave an orphan message in the thread with an error and no reply.
    flushPendingWrites = async () => true;
    // ensureFreshToken resolves true, so the preflight never consults the
    // remaining lifetime — only the wire-time re-check does, and it sees a
    // token that died while prepare-execution was in flight.
    vi.mocked(KeyCloakService.GetTokenSecondsLeft).mockReturnValue(5);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(onErrorMock).toHaveBeenCalledTimes(1);
    expect(onErrorMock.mock.calls[0][0]).toContain("expired while this turn was being prepared");
    // It refuses only AFTER trying to rescue the turn — the refusal must be
    // the last resort, not the first answer.
    expect(vi.mocked(KeyCloakService.ensureFreshToken).mock.calls.map((c) => c[0])).toEqual([120, 30]);
    // The turn never committed: no onTurnStarted (so the composer keeps its
    // text) and no optimistic user message left stranded in the thread.
    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(latest.messages).toHaveLength(0);
    expect(latest.waitResponse).toBe(false);
    fetchSpy.mockRestore();
  });

  it("a token below the floor at the wire is refreshed once, and the turn proceeds when that clears it", async () => {
    // This is the case the degraded band (§8.50) exists for: on a realm whose
    // access tokens live under TURN_TOKEN_MIN_VALIDITY_S the preflight can
    // NEVER reach its target, so it proceeds degraded by design — and a
    // refuse-only gate at the wire would hard-fail exactly those realms.
    flushPendingWrites = async () => true;
    vi.mocked(KeyCloakService.GetTokenSecondsLeft)
      .mockReturnValueOnce(12) // at the wire: under the 30 s floor
      .mockReturnValue(90); // after the rescue refresh: clear
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    // Two refreshes, and the second asks for the FLOOR, not the turn-start
    // target: on a short-lifespan realm `ensureFreshToken(120)` reports "not
    // fresh" for a refresh that did in fact clear the floor, which would put
    // this test's realm right back into a hard refusal.
    expect(vi.mocked(KeyCloakService.ensureFreshToken).mock.calls.map((c) => c[0])).toEqual([120, 30]);
    // The turn committed instead of being refused. (The stream itself fails —
    // there is no network here — which is a different, later error.)
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    expect(
      onErrorMock.mock.calls.filter(([m]) => String(m).includes("expired while this turn was being prepared")),
    ).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  // ── Turn-start token preflight (§8.50) ───────────────────────────────────
  //
  // `ensureFreshToken` RESOLVES false on a failed refresh rather than
  // rejecting, so these are the branches that actually run in production; the
  // rejection test above covers only the path keycloak-js never takes.

  const hitlEvent: RuntimeAwaitingHumanEvent = {
    type: "awaiting_human",
    session_id: "session-1",
    exchange_id: "exch-1",
    payload: {
      interrupt_id: "interrupt-a",
      pending_calls: [{ tool_call_id: "call-1" }],
    },
  } as RuntimeAwaitingHumanEvent;

  it("send() refuses to start a turn whose refresh failed with less than the hard floor left", async () => {
    flushPendingWrites = async () => true;
    vi.mocked(KeyCloakService.ensureFreshToken).mockResolvedValueOnce(false);
    vi.mocked(KeyCloakService.GetTokenSecondsLeft).mockReturnValueOnce(12);
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(onErrorMock).toHaveBeenCalledTimes(1);
    expect(onErrorMock.mock.calls[0][0]).toContain("12s");
    // The whole point: no doomed turn is started.
    expect(prepareExecutionCalls).toHaveLength(0);
    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(latest.waitResponse).toBe(false);
  });

  it("send() still starts the turn when the refresh failed but ample validity remains", async () => {
    flushPendingWrites = async () => true;
    vi.mocked(KeyCloakService.ensureFreshToken).mockResolvedValueOnce(false);
    vi.mocked(KeyCloakService.GetTokenSecondsLeft).mockReturnValueOnce(240);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    // Degraded, not refused — a turn with 240s of bearer left is worth trying.
    expect(prepareExecutionCalls).toHaveLength(1);
    expect(onTurnStartedMock).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it("sendHitlResume() reports not-reached and leaves no optimistic cancellation when the token is refused", async () => {
    vi.mocked(KeyCloakService.ensureFreshToken).mockResolvedValueOnce(false);
    vi.mocked(KeyCloakService.GetTokenSecondsLeft).mockReturnValueOnce(5);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    let reached: boolean | undefined;
    await act(async () => {
      reached = await latest.sendHitlResume(hitlEvent, "cancel");
    });

    // false is what tells useManagedChat to put the prompt back.
    expect(reached).toBe(false);
    expect(onErrorMock).toHaveBeenCalledTimes(1);
    expect(prepareExecutionCalls).toHaveLength(0);
    // Nothing may be shown as cancelled by an attempt the backend never heard.
    expect(latest.messages).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  it("sendHitlResume() leaves no optimistic cancellation when prepare-execution fails", async () => {
    prepareExecutionImpl = async () => {
      throw new Error("prepare boom");
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();

    let reached: boolean | undefined;
    await act(async () => {
      reached = await latest.sendHitlResume(hitlEvent, "cancel");
    });

    expect(reached).toBe(false);
    // The regression: the optimistic cancel used to be applied BEFORE
    // prepare-execution, so a failure here left the gated calls displayed as
    // cancelled while the prompt came back for a retry — and because those
    // messages are ranked by Date.now(), the real results could never
    // supersede them.
    expect(latest.messages).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  it("sendHitlResume() leaves no false cancellation when the network fails after preparation", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in test"));
    mount();
    await act(async () => {
      expect(await latest.sendHitlResume(hitlEvent, "cancel")).toBe(false);
    });
    expect(latest.messages).toHaveLength(0);
    expect(onHitlUnavailableMock).toHaveBeenCalledWith(hitlEvent.session_id);
    fetchSpy.mockRestore();
  });

  it("reconciles an execution error after HTTP admission with durable history", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('data: {"kind":"execution_error","message":"setup failed"}\n\n'));
    mount();
    await act(async () => {
      await latest.sendHitlResume(hitlEvent, "proceed");
    });
    expect(latest.waitResponse).toBe(false);
    expect(onHitlUnavailableMock).toHaveBeenCalledExactlyOnceWith(hitlEvent.session_id);
    expect(onErrorMock).toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("a second accepted cancel for the same calls does not duplicate the cancellation", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("connection reset"));
            },
          }),
        ),
    );
    mount();
    await act(async () => {
      expect(await latest.sendHitlResume(hitlEvent, "cancel")).toBe(true);
      expect(await latest.sendHitlResume(hitlEvent, "cancel")).toBe(true);
    });
    expect(latest.messages.filter((m) => m.channel === "tool_result")).toHaveLength(1);
    expect(onHitlUnavailableMock).toHaveBeenCalledTimes(2);
    fetchSpy.mockRestore();
  });

  it("sendHitlResume() reports not-reached when the runtime rejects the resume outright", async () => {
    // A 503 does not confirm consumption: history must decide whether the
    // paused checkpoint still needs an answer. The
    // previous unconditional `return true` reported "reached" here, so the
    // caller never restored the prompt and the interaction was unanswerable.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => "runtime unavailable",
    } as unknown as Response);
    mount();

    let reached: boolean | undefined;
    await act(async () => {
      reached = await latest.sendHitlResume(hitlEvent, "proceed");
    });

    expect(reached).toBe(false);
    expect(onErrorMock).toHaveBeenCalledTimes(1);
    expect(latest.messages.filter((message) => message.channel === "hitl_response")).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  it.each([
    ["No pending checkpoint was found for this session.", true, "hitlUnavailable"],
    ["checkpoint is not waiting for resume.", true, "hitlUnavailable"],
    ["interrupt_id does not match the pending HITL request for this session.", true, "hitlUnavailable"],
    ["occurrence_id does not match the pending HITL request for this session.", true, "hitlUnavailable"],
    ["batch answers must match every pending HITL occurrence", false, "hitlQuestionsChanged"],
    ["batch answers do not match pending agent questions", false, "hitlQuestionsChanged"],
    ["run_already_admitted", false, "hitlConflict"],
    ["unknown conflict", false, "hitlConflict"],
  ])("handles a HITL conflict without inventing acceptance: %s", async (detail, discard, messageKey) => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ detail }), { status: 409 }));
    const accepted = vi.fn();
    mount();
    let result: boolean | undefined;
    await act(async () => {
      result = await latest.sendHitlResume(hitlEvent, "cancel", undefined, undefined, undefined, false, accepted);
    });
    expect(result).toBe(discard);
    expect(onHitlUnavailableMock).toHaveBeenCalledTimes(1);
    expect(onHitlUnavailableMock).toHaveBeenCalledWith(hitlEvent.session_id);
    expect(accepted).not.toHaveBeenCalled();
    expect(latest.messages).toHaveLength(0);
    expect(onErrorMock).toHaveBeenCalledWith(`chatbot.errors.${messageKey}:`);
    expect(latest.waitResponse).toBe(false);
    fetchSpy.mockRestore();
  });

  it.each([false, true])("preserves actual acceptance when a HITL fetch is aborted (accepted=%s)", async (accepted) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (!accepted) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
        });
      }
      return new Response(
        new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener("abort", () => controller.error(new DOMException("Stopped", "AbortError")));
          },
        }),
      );
    });
    const onAccepted = vi.fn();
    mount();
    let result!: Promise<boolean>;
    await act(async () => {
      result = latest.sendHitlResume(hitlEvent, "cancel", undefined, undefined, undefined, false, onAccepted);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      latest.abort();
      await result;
    });
    await expect(result).resolves.toBe(accepted);
    expect(onAccepted).toHaveBeenCalledTimes(accepted ? 1 : 0);
    expect(latest.messages.filter((message) => message.channel === "tool_result")).toHaveLength(accepted ? 1 : 0);
    expect(onErrorMock).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("handles a structured HITL length rejection without echoing its content", async () => {
    const rejectedText = "🙂🙂🙂🙂🙂🙂";
    prepareExecutionImpl = async () => ({
      ...preparation,
      execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: {},
      max_chat_input_chars: 10,
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          detail: {
            code: "chat_input_too_long",
            message: "safe backend message",
            limit_chars: 5,
            actual_chars: 6,
            input: rejectedText,
          },
        }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );
    mount();

    let reached: boolean | undefined;
    await act(async () => {
      reached = await latest.sendHitlResume(hitlEvent, undefined, rejectedText);
    });

    expect(reached).toBe(false);
    expect(latest.maxChatInputChars).toBe(5);
    expect(onErrorMock).toHaveBeenCalledWith("chatbot.errors.chatInputTooLong:5");
    expect(onErrorMock.mock.calls.flat().join(" ")).not.toContain(rejectedText);
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain(rejectedText);
    errorSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it("sends agent-question answers and skip while keeping the pending tool mounted", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ detail: "runtime unavailable" }), { status: 503 });
    });
    mount();
    const question = {
      ...hitlEvent,
      payload: { ...hitlEvent.payload, stage: "agent_question", choices: [{ id: "yes", label: "Yes" }] },
    } as RuntimeAwaitingHumanEvent;
    await act(async () => {
      await latest.sendHitlResume(question, "yes", " Please ", { ask_user: false });
      await latest.sendHitlResume(question, undefined, undefined, { ask_user: false }, undefined, true);
    });
    expect(bodies[0].resume_payload).toEqual({ choice_id: "yes", text: " Please " });
    expect(bodies[1].resume_payload).toEqual({ skipped: true });
    expect((bodies[0].runtime_context as Record<string, unknown>).ask_user).toBe(true);
    expect((bodies[1].runtime_context as Record<string, unknown>).ask_user).toBe(true);
    fetchSpy.mockRestore();
  });

  it("sends simultaneous question answers in one runtime request", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response('data: {"kind":"status","status":"running"}\n\n', { status: 200 });
    });
    mount();
    const first = {
      ...hitlEvent,
      payload: {
        ...hitlEvent.payload,
        stage: "agent_question",
        interrupt_id: "interrupt-a",
        occurrence_id: "call-a",
        choices: [{ id: "yes", label: "Yes" }],
      },
    } as RuntimeAwaitingHumanEvent;
    const second = {
      ...hitlEvent,
      payload: {
        ...hitlEvent.payload,
        stage: "agent_question",
        interrupt_id: "interrupt-b",
        occurrence_id: "call-b",
        choices: [],
      },
    } as RuntimeAwaitingHumanEvent;
    await act(async () => {
      await latest.sendHitlResume(first, undefined, undefined, undefined, undefined, false, undefined, [
        { event: first, answer: "yes", skipped: false },
        { event: second, answer: undefined, freeText: " Other ", skipped: false },
      ]);
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].interrupt_id).toBeNull();
    expect(bodies[0]).not.toHaveProperty("occurrence_id");
    expect(bodies[0].resume_payload).toEqual({
      answers: [
        { interrupt_id: "interrupt-a", occurrence_id: "call-a", answer: { choice_id: "yes" } },
        { interrupt_id: "interrupt-b", occurrence_id: "call-b", answer: { text: " Other " } },
      ],
    });
    expect(latest.messages.filter((message) => message.channel === "hitl_response")).toHaveLength(2);
    fetchSpy.mockRestore();
  });

  it.each([
    { answer: "proceed", skipped: false, expectedChoice: "proceed" },
    { answer: "cancel", skipped: false, expectedChoice: "cancel" },
    { answer: undefined, skipped: true, expectedChoice: null },
  ])(
    "shows an accepted tool approval response for $answer (skipped: $skipped)",
    async ({ answer, skipped, expectedChoice }) => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response('data: {"kind":"status","status":"running"}\n\n', { status: 200 }));
      mount();
      const approval = {
        ...hitlEvent,
        payload: {
          ...hitlEvent.payload,
          stage: "tool_approval",
          question: "Execute Summarize Document?",
          choices: [
            { id: "proceed", label: "Continue" },
            { id: "cancel", label: "Cancel" },
          ],
        },
      } as RuntimeAwaitingHumanEvent;

      await act(async () => {
        await latest.sendHitlResume(approval, answer, undefined, undefined, undefined, skipped);
      });

      expect(latest.messages.filter((message) => message.channel === "hitl_request")).toHaveLength(1);
      expect(latest.messages.find((message) => message.channel === "hitl_request")?.parts[0]).toMatchObject({
        stage: "tool_approval",
        interrupt_id: "interrupt-a",
      });
      expect(latest.messages.filter((message) => message.channel === "hitl_response")).toHaveLength(1);
      expect(latest.messages.find((message) => message.channel === "hitl_response")?.parts[0]).toMatchObject({
        choice_id: expectedChoice,
        skipped,
      });
      fetchSpy.mockRestore();
    },
  );

  it("does not duplicate an existing tool approval prompt when showing its answer", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('data: {"kind":"status","status":"running"}\n\n', { status: 200 }));
    mount();
    const approval = {
      ...hitlEvent,
      payload: {
        ...hitlEvent.payload,
        stage: "tool_approval",
        question: "Execute Summarize Document?",
        choices: [{ id: "proceed", label: "Continue" }],
      },
    } as RuntimeAwaitingHumanEvent;
    act(() => {
      latest.replaceAllMessages([
        {
          session_id: "session-1",
          exchange_id: "exch-1",
          rank: 1,
          timestamp: new Date().toISOString(),
          role: "system",
          channel: "hitl_request",
          parts: [
            {
              type: "hitl_request",
              stage: "tool_approval",
              question: "Execute Summarize Document?",
              interrupt_id: "interrupt-a",
              choices: [{ id: "proceed", label: "Continue" }],
            },
          ],
        } as Parameters<typeof latest.replaceAllMessages>[0][number],
      ]);
    });

    await act(async () => {
      await latest.sendHitlResume(approval, "proceed");
    });

    expect(latest.messages.filter((message) => message.channel === "hitl_request")).toHaveLength(1);
    expect(latest.messages.filter((message) => message.channel === "hitl_response")).toHaveLength(1);
    fetchSpy.mockRestore();
  });

  it("shows an accepted agent-question choice without waiting for history reload", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('data: {"kind":"status","status":"running"}\n\n', { status: 200 }));
    mount();
    const question = {
      ...hitlEvent,
      payload: {
        ...hitlEvent.payload,
        stage: "agent_question",
        question: "Which bread?",
        occurrence_id: "call-bread",
        choices: [{ id: "complet", label: "Pain complet" }],
      },
    } as RuntimeAwaitingHumanEvent;

    await act(async () => {
      await latest.sendHitlResume(question, "complet");
    });

    expect(latest.messages.filter((message) => message.channel === "hitl_request")).toHaveLength(1);
    expect(latest.messages.filter((message) => message.channel === "hitl_response")).toHaveLength(1);
    expect(latest.messages.find((message) => message.channel === "hitl_response")?.parts[0]).toMatchObject({
      choice_id: "complet",
      occurrence_id: "call-bread",
    });
    fetchSpy.mockRestore();
  });

  it("preserves exact HITL free text and canonical choice fields on the wire", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ detail: "runtime unavailable" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    });
    mount();

    await act(async () => {
      await latest.sendHitlResume(hitlEvent, undefined, "  a  ");
    });
    const choiceEvent = {
      ...hitlEvent,
      payload: { ...hitlEvent.payload, choices: [{ id: "proceed", label: "Proceed" }] },
    } as RuntimeAwaitingHumanEvent;
    await act(async () => {
      await latest.sendHitlResume(choiceEvent, "proceed", " note ");
    });

    expect(requestBodies[0].resume_payload).toEqual({ answer: "  a  " });
    expect(requestBodies[0]).not.toHaveProperty("occurrence_id");
    expect(requestBodies[1].resume_payload).toEqual({
      answer: "proceed",
      choice_id: "proceed",
      text: " note ",
    });
    fetchSpy.mockRestore();
  });

  it("sendHitlResume() reports reached once the runtime accepted it, even if the stream then dies", async () => {
    // The counterpart: a 2xx means the checkpoint was consumed. A mid-stream
    // failure must NOT resurrect the prompt — answering it again would resume
    // an exchange the runtime has already moved past.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: () => Promise.reject(new Error("connection reset mid-stream")),
          releaseLock: () => {},
        }),
      },
    } as unknown as Response);
    mount();

    let reached: boolean | undefined;
    await act(async () => {
      reached = await latest.sendHitlResume(hitlEvent, "proceed");
    });

    expect(reached).toBe(true);
    fetchSpy.mockRestore();
  });

  it("a refused HITL resume releases the composer instead of wedging it", async () => {
    // sendHitlResume takes abortRef (and clears preflightOwnerRef) from any
    // send() still preflighting, so send()'s ownership-checked cleanup will not
    // clear waitResponse once this call owns the slot — the refusal must.
    vi.mocked(KeyCloakService.ensureFreshToken).mockResolvedValueOnce(false);
    vi.mocked(KeyCloakService.GetTokenSecondsLeft).mockReturnValueOnce(5);
    mount();

    await act(async () => {
      await latest.sendHitlResume(hitlEvent, "proceed");
    });

    expect(latest.waitResponse).toBe(false);
  });

  it("sendHitlResume() aborted during preflight reports not-reached and shows no error", async () => {
    // The abort path stranded the prompt: it returned "reached" while nothing
    // had contacted the backend, so the caller never restored pendingHitl and
    // the paused checkpoint became unanswerable. Not-reached is a fact about
    // the backend, not about who owns the UI — the caller guards restoration.
    let releaseToken: (v: boolean) => void = () => {};
    vi.mocked(KeyCloakService.ensureFreshToken).mockImplementationOnce(
      () => new Promise<boolean>((r) => (releaseToken = r)),
    );
    mount();

    let result: Promise<boolean> | undefined;
    act(() => {
      result = latest.sendHitlResume(hitlEvent, "proceed");
    });
    act(() => {
      latest.abort();
    });
    await act(async () => {
      releaseToken(true);
      await Promise.resolve();
    });

    await expect(result).resolves.toBe(false);
    expect(prepareExecutionCalls).toHaveLength(0);
    expect(onErrorMock).not.toHaveBeenCalled();
  });

  it("retains pause metadata when a sibling request is re-emitted", async () => {
    flushPendingWrites = async () => true;
    const event = {
      kind: "awaiting_human",
      sequence: 1,
      request: {
        stage: "agent_question",
        question: "Continue?",
        choices: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
        free_text: true,
        interrupt_id: "interrupt-1",
        occurrence_id: "question-1",
      },
      sources: [{ uid: "source-1", title: "Guide", content: "Evidence", score: 1 }],
      ui_parts: [{ type: "link", href: "https://example.test/guide" }],
      token_usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
      context_tokens: 100,
      model_name: "test-model",
    };
    const previouslySurfaced = {
      ...event,
      sources: [],
      ui_parts: [],
      token_usage: null,
      context_tokens: null,
      model_name: null,
    };
    const bytes = new TextEncoder().encode(
      `data: ${JSON.stringify(previouslySurfaced)}\n\ndata: ${JSON.stringify(event)}\n\n`,
    );
    let readCount = 0;
    const body = {
      getReader: () => ({
        read: async () => (readCount++ === 0 ? { done: false, value: bytes } : { done: true, value: undefined }),
        releaseLock: () => {},
      }),
    } as unknown as ReadableStream<Uint8Array>;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      body,
    } as Response);
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    const request = latest.messages.find((message) => message.channel === "hitl_request");
    const metadata = latest.messages.find(
      (message) => message.channel === "system_note" && message.metadata?.extras?.pause_metadata,
    );
    expect(request?.parts[0].type).toBe("hitl_request");
    expect(latest.messages.filter((message) => message.channel === "hitl_request")).toHaveLength(1);
    expect(metadata?.metadata?.sources?.[0].uid).toBe("source-1");
    expect(metadata?.metadata?.ui_parts?.[0].type).toBe("link");
    expect(metadata?.metadata?.token_usage?.total_tokens).toBe(120);
    expect(metadata?.metadata?.context_tokens).toBe(100);
    expect(latest.messages.some((message) => message.role === "assistant" && message.channel === "final")).toBe(false);
    fetchSpy.mockRestore();
  });

  it("a user abort of an accepted stream reports no error and never re-requests", async () => {
    flushPendingWrites = async () => true;
    const read = deferred<ReadableStreamReadResult<Uint8Array>>();
    const body = {
      getReader: () => ({ read: () => read.promise, releaseLock: () => {} }),
    } as unknown as ReadableStream<Uint8Array>;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      body,
    } as Response);
    mount();

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("hello", "session-1");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    act(() => latest.abort());
    read.reject(new DOMException("The operation was aborted.", "AbortError"));
    await act(async () => sendPromise);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(onErrorMock).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("reports a dropped stream once and never re-requests it", async () => {
    flushPendingWrites = async () => true;
    const body = {
      getReader: () => ({
        read: () => Promise.reject(new Error("stream dropped")),
        releaseLock: () => {},
      }),
    } as unknown as ReadableStream<Uint8Array>;
    // Whatever headers the runtime sends, a dropped stream is never re-requested.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "X-Fred-Run-Id": "run-a" }),
      body,
    } as Response);
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][1]?.body)).not.toContain("reconnect");
    expect(onErrorMock).toHaveBeenCalledTimes(1);
    expect(onErrorMock).toHaveBeenCalledWith("chatbot.errors.streamInterrupted:");
    fetchSpy.mockRestore();
  });

  describe("a turn that outlives its view", () => {
    // An SSE body whose frames the test pushes one by one.
    const controlledStream = () => {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({ start: (c) => (controller = c) });
      const encoder = new TextEncoder();
      return {
        body,
        push: (event: Record<string, unknown>) =>
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
        close: () => controller.close(),
        fail: () => controller.error(new Error("network disconnected")),
      };
    };

    const startStreaming = async (sessionId: string) => {
      const stream = controlledStream();
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: stream.body,
      } as Response);
      let sendPromise!: Promise<boolean>;
      await act(async () => {
        sendPromise = latest.send("hello", sessionId);
        await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
      });
      const signal = fetchSpy.mock.calls[0][1]?.signal as AbortSignal;
      return { stream, fetchSpy, signal, sendPromise };
    };

    it("refreshes only the original session title, including while detached", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      await act(async () => stream.push({ kind: "session_title", session_id: "wrong-session" }));
      expect(onSessionTitleMock).not.toHaveBeenCalled();
      act(() => latest.reset());
      await act(async () => stream.push({ kind: "session_title", session_id: "session-1" }));
      expect(onSessionTitleMock).toHaveBeenCalledExactlyOnceWith("session-1");
      expect(latest.messages).toEqual([]);
      const identity = vi.spyOn(KeyCloakService, "GetSessionIdentity").mockReturnValue("different-login");
      await act(async () => stream.push({ kind: "session_title", session_id: "session-1" }));
      expect(onSessionTitleMock).toHaveBeenCalledTimes(1);
      identity.mockRestore();
      stream.close();
      await act(async () => sendPromise);
      fetchSpy.mockRestore();
    });

    it.each([
      [
        "the runtime's sentence verbatim",
        "Le fournisseur du modèle est injoignable.",
        "Le fournisseur du modèle est injoignable.",
      ],
      ["the translated fallback without one", undefined, "rework.chatTrace.failure.unexpected:"],
    ])("reports an execution error with %s", async (_case, message, expected) => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      await act(async () => {
        stream.push({ kind: "execution_error", message });
        stream.close();
        await sendPromise;
      });
      expect(onErrorMock).toHaveBeenCalledExactlyOnceWith(expected);
      expect(latest.messages[latest.messages.length - 1]).toMatchObject({
        channel: "error",
        parts: [{ type: "text", text: expected }],
        metadata: { extras: { platform_written: true } },
      });
      fetchSpy.mockRestore();
    });

    it("reports a node error with the runtime's sentence verbatim", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      const sentence = "L'agent a rencontré une erreur interne en traitant votre demande.";
      await act(async () => {
        stream.push({ kind: "node_error", node_id: "fetch", routed_to: "finalize", error_message: sentence });
        stream.push({ kind: "final", content: "Recovered." });
        stream.close();
        await sendPromise;
      });
      expect(onErrorMock).toHaveBeenCalledExactlyOnceWith(sentence);
      fetchSpy.mockRestore();
    });

    const text = (message: { parts: unknown[] }) => (message.parts[0] as { text?: string }).text;

    // A new conversation stays "locally creating" until its first turn is
    // stored; a failed first turn is stored too, or the page never re-prepares.
    it("publishes diagrams and invalidates their list only on the successful final frame", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      const ref = {
        type: "technical_diagram",
        diagram_id: "11111111-1111-4111-8111-111111111111",
        revision_id: "a".repeat(64),
        title: "Graph",
      };
      dispatchMock.mockClear();
      await act(async () => {
        stream.push({ kind: "tool_result", tool_name: "create_technical_diagram", ui_parts: [ref] });
      });
      expect(dispatchMock.mock.calls.some(([action]) => action.type === "technicalDiagram/deliverDiagrams")).toBe(
        false,
      );
      await act(async () => {
        stream.push({ kind: "final", content: "Created", ui_parts: [ref] });
        stream.close();
        await sendPromise;
      });
      expect(dispatchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "technicalDiagram/deliverDiagrams",
          payload: {
            sessionId: "session-1",
            refs: [{ diagram_id: ref.diagram_id, revision_id: ref.revision_id, title: ref.title }],
          },
        }),
      );
      expect(dispatchMock).toHaveBeenCalledWith(
        expect.objectContaining({ type: "technicalDiagramCapabilityApi/invalidateTags" }),
      );
      fetchSpy.mockRestore();
    });

    it.each(["final", "execution_error"])("reports the turn as stored when it ends (%s)", async (outcome) => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      await act(async () => {
        stream.push({ kind: outcome, content: "finished", message: "failed" });
        stream.close();
        await sendPromise;
      });
      expect(onTurnPersistedMock).toHaveBeenCalledExactlyOnceWith("session-1");
      fetchSpy.mockRestore();
    });

    it.each(["final", "execution_error", "EOF", "cancel", "cut_after_final", "error_after_final"])(
      "marks only a completed background answer ready (%s)",
      async (outcome) => {
        let unread = false;
        function UnreadProbe() {
          unread = useSessionUnread("session-1");
          return null;
        }
        const probeRoot = createRoot(document.createElement("div"));
        act(() => probeRoot.render(<UnreadProbe />));
        const settled = vi.fn();
        const unsubscribe = subscribeBackgroundSettled(settled);
        mount();
        const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
        act(() => latest.reset());
        await act(async () => {
          if (outcome === "cancel") abortTurn("session-1");
          else stream.push({ kind: outcome === "EOF" ? "status" : outcome, content: "finished", message: "failed" });
          stream.close();
          await sendPromise;
        });
        expect(unread).toBe(outcome === "final");
        expect(settled).toHaveBeenCalledTimes(outcome === "final" ? 1 : 0);
        if (outcome === "final")
          expect(settled).toHaveBeenCalledWith(
            expect.objectContaining({
              sessionId: "session-1",
              scope: { actor: "user-1-session", spaceId: "space-1", agentInstanceId: "agent-1" },
              completed: true,
            }),
          );
        act(() => probeRoot.unmount());
        unsubscribe();
        fetchSpy.mockRestore();
      },
    );

    it("keeps streaming after its view unmounts and hands the full thread back", async () => {
      mount();
      const { stream, fetchSpy, signal, sendPromise } = await startStreaming("session-1");
      await act(async () => stream.push({ kind: "assistant_delta", delta: "Hel" }));

      act(() => root.unmount());
      expect(signal.aborted).toBe(false);
      stream.push({ kind: "final", content: "Hello world" });
      stream.close();
      await sendPromise;

      expect(onBackgroundTurnSettledMock).toHaveBeenCalledTimes(1);
      const [sessionId, messages] = onBackgroundTurnSettledMock.mock.calls[0];
      expect(sessionId).toBe("session-1");
      expect(messages.map(text)).toEqual(["hello", "Hello world"]);
      expect(onErrorMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
      mount();
    });

    it("is adopted live by the next view of its session", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      act(() => latest.reset());
      expect(latest.messages).toEqual([]);
      expect(latest.waitResponse).toBe(false);
      stream.push({ kind: "assistant_delta", delta: "Hel" });
      await act(async () => vi.waitFor(() => expect(latest.adoptBackgroundTurn("session-1")).toBe(true)));

      expect(latest.waitResponse).toBe(true);
      expect(latest.messages.map(text)).toEqual(["hello", "Hel"]);
      await act(async () => {
        stream.push({ kind: "final", content: "Hello world" });
        stream.close();
        await sendPromise;
      });

      expect(latest.messages.map(text)).toEqual(["hello", "Hello world"]);
      expect(latest.waitResponse).toBe(false);
      expect(onBackgroundTurnSettledMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("refuses a detached turn after the signed-in session changes", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      act(() => latest.reset());
      const identity = vi.spyOn(KeyCloakService, "GetSessionIdentity").mockReturnValue("other-login");
      act(() => expect(latest.adoptBackgroundTurn("session-1")).toBe(false));
      expect(latest.messages).toEqual([]);
      stream.close();
      await sendPromise;
      identity.mockRestore();
      fetchSpy.mockRestore();
    });

    it("a turn that stops on a question leaves its session waiting for the user", async () => {
      let status: TurnStatus = null;
      function StatusProbe() {
        status = useTurnStatus("session-1");
        return null;
      }
      const probeRoot = createRoot(document.createElement("div"));
      act(() => probeRoot.render(<StatusProbe />));
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      expect(status).toBe("running");
      await act(async () => {
        stream.push({
          kind: "awaiting_human",
          request: { stage: "agent_question", question: "Which year?", interrupt_id: "i-1", occurrence_id: "o-1" },
        });
        stream.close();
        await sendPromise;
      });
      expect(status).toBe("awaiting_input");
      act(() => abortTurn("session-1"));
      expect(status).toBe(null);
      act(() => probeRoot.unmount());
      fetchSpy.mockRestore();
    });

    it("deleting the shown conversation cancels its turn, releases the composer and forgets its cache", async () => {
      setCachedSessionHistory("session-1", [{ id: "cached" }] as never);
      mount();
      const { stream, fetchSpy, signal, sendPromise } = await startStreaming("session-1");
      act(() => abortTurn("session-1"));
      expect(signal.aborted).toBe(true);
      expect(getCachedSessionHistory("session-1")).toBeUndefined();
      expect(sessionStorage.getItem("chat.history.session-1")).toBeNull();
      // The view's departure snapshot runs after the deletion: it must not re-cache it.
      setCachedSessionHistory("session-1", [{ id: "snapshot" }] as never);
      expect(getCachedSessionHistory("session-1")).toBeUndefined();
      clearSessionHistoryCache();
      await act(async () => {
        stream.close();
        await sendPromise;
      });
      expect(latest.waitResponse).toBe(false);
      expect(onErrorMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("deleting a conversation answering in the background cancels it and caches nothing", async () => {
      mount();
      const { stream, fetchSpy, signal, sendPromise } = await startStreaming("session-1");
      act(() => root.unmount());
      abortTurn("session-1");
      expect(signal.aborted).toBe(true);
      stream.close();
      await sendPromise;
      expect(onBackgroundTurnSettledMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
      mount();
      expect(latest.adoptBackgroundTurn("session-1")).toBe(false);
    });

    it("never writes into the session shown meanwhile, and Stop after adoption still cancels", async () => {
      mount();
      const { stream, fetchSpy, signal, sendPromise } = await startStreaming("session-1");
      act(() => latest.reset());
      act(() => latest.replaceAllMessages([]));
      await act(async () => stream.push({ kind: "execution_error", message: "boom" }));
      expect(latest.messages).toEqual([]);
      expect(onErrorMock).not.toHaveBeenCalled();
      expect(latest.adoptBackgroundTurn("session-2")).toBe(false);

      act(() => {
        latest.adoptBackgroundTurn("session-1");
      });
      act(() => latest.abort());
      expect(signal.aborted).toBe(true);
      stream.close();
      await act(async () => sendPromise);
      expect(latest.waitResponse).toBe(false);
      expect(onBackgroundTurnSettledMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });
  });
});
