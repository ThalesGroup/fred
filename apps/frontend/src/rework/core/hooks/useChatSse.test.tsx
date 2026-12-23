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
  },
}));

import { KeyCloakService } from "../../../security/KeycloakService";
import { requestSidePanelOpen } from "../../features/capabilities/sidePanelOpenRequestSlice";
import { groupTraceEntries } from "../../utils/traceUtils";
import { ASSISTANT_PROGRESS_THOUGHT_TITLE, isCompletedAssistantProgress } from "../../utils/assistantProgress";
import { toolFailureDetail } from "../../utils/toolFailureTrace";
import { projectToolDetail } from "../../utils/toolDetailProjection";

let prepareExecutionImpl: (args: unknown) => Promise<unknown> = async () => ({
  execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
  chat_controls: [],
  capability_base_urls: {},
});
const prepareExecutionCalls: unknown[] = [];
const recordChatStreamStop = vi.fn<(_target: unknown) => Promise<{ error?: { status: number } }>>();

function requestSegmentId(init?: RequestInit) {
  return new Headers(init?.headers).get("X-Fred-Chat-Trace-Segment");
}

function mockMutationResult<T>(promise: Promise<T>): Promise<T> & { unwrap: () => Promise<T> } {
  const result = promise as Promise<T> & { unwrap: () => Promise<T> };
  result.unwrap = () => promise;
  return result;
}

vi.mock("../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  usePrepareAgentExecutionMutation: () => [
    (args: unknown) => {
      prepareExecutionCalls.push(args);
      return mockMutationResult(prepareExecutionImpl(args));
    },
    { isLoading: false },
  ],
}));
vi.mock("../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useRecordChatStreamStopMutation: () => [recordChatStreamStop],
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
    flushPendingWrites,
    onError: onErrorMock,
    onHitlUnavailable: (sid) => onHitlUnavailableMock(sid),
    onTurnPersisted: onTurnPersistedMock,
    onTurnStarted: () => onTurnStartedMock(),
    onTurnRejected: (draft, sessionId) => onTurnRejectedMock(draft, sessionId),
    onAwaitingHuman: (event) => onAwaitingHumanMock(event),
    onSessionTitle: (title, sessionId) => onSessionTitleMock(title, sessionId),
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
const interruptionMessage = ["chatbot.errors.streamInterrupted:", false, "chatbot.errors.streamInterruptedSummary:"];
const onHitlUnavailableMock = vi.fn();
const onTurnPersistedMock = vi.fn();
const onTurnStartedMock = vi.fn();
const onTurnRejectedMock = vi.fn();
const onAwaitingHumanMock = vi.fn();
const onSessionTitleMock = vi.fn();
const onBackgroundTurnSettledMock = vi.fn();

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
    onTurnPersistedMock.mockClear();
    onTurnStartedMock.mockClear();
    onTurnRejectedMock.mockClear();
    onAwaitingHumanMock.mockClear();
    onSessionTitleMock.mockClear();
    onBackgroundTurnSettledMock.mockClear();
    dispatchMock.mockClear();
    prepareExecutionCalls.length = 0;
    recordChatStreamStop.mockReset().mockResolvedValue({});
    prepareExecutionImpl = async () => ({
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

  it.each([
    ["final", []],
    ["awaiting_human", []],
    ["execution_error", [["Runtime execution failed", false]]],
    ["status", [interruptionMessage]],
  ])("reports an interruption only when EOF comes before a terminal event (%s)", async (kind, errors) => {
    const event = {
      kind,
      content: "done",
      status: "running",
      message: "Runtime execution failed",
      request: { stage: "agent_question", question: "Continue?" },
    };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(`data: ${JSON.stringify(event)}\n\n`));
    mount();
    await act(async () => {
      expect(await latest.send("hello", "session-1")).toBe(true);
    });
    expect(latest.waitResponse).toBe(false);
    expect(onErrorMock.mock.calls).toEqual(errors);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it.each(["status", "awaiting_human"])("keeps Stop silent after %s and preserves HTTP rejection", async (kind) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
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
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    await act(async () => {
      latest.abort();
      await sending;
    });
    expect(onErrorMock).not.toHaveBeenCalled();
    fetchSpy.mockResolvedValue(new Response("unavailable", { status: 503 }));
    await act(async () => {
      expect(await latest.send("hello", "session-1")).toBe(false);
    });
    expect(onErrorMock.mock.calls).toEqual([["Streaming failed: Runtime request failed (503)"]]);
    fetchSpy.mockRestore();
  });

  it("reports a connection failure before response headers without re-requesting", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    mount();
    await act(async () => {
      expect(await latest.send("hello", "session-1")).toBe(false);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(onErrorMock.mock.calls).toEqual([interruptionMessage]);
    expect(latest.waitResponse).toBe(false);
    fetchSpy.mockRestore();
  });

  it("keeps a late connection failure silent after navigation changes the active session", async () => {
    let activeSession = "session-1";
    isTurnCurrent = (session) => session === activeSession;
    const opening = deferred<Response>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockReturnValue(opening.promise);
    mount();
    let sending!: Promise<boolean>;
    await act(async () => {
      sending = latest.send("hello", "session-1");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    activeSession = "another-session";
    await act(async () => {
      opening.reject(new TypeError("Connection closed"));
      expect(await sending).toBe(false);
    });
    expect(onErrorMock).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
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
      preparation.resolve({ execute_stream_url: "/runtime/stream", chat_controls: [], capability_base_urls: {} });
      accepted = await result;
    });
    expect(accepted).toBe(false);
    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(latest.messages).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not send the bearer to a tampered preparation URL", async () => {
    prepareExecutionImpl = async () => ({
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

  it.each(
    (["user", "agent", "child"] as const).flatMap((source) => [false, true].map((partial) => ({ source, partial }))),
  )(
    "projects one compact $source skill load from repeated live statuses (partial: $partial)",
    async ({ source, partial }) => {
      const load = {
        name: "meeting-minutes",
        origin: source === "user" ? "user" : "agent",
        load_id: "same-load",
        revision: "snapshot",
        agent_id: "test",
        child: source === "child",
        child_id: source === "child" ? "child" : null,
        partial,
      };
      const status = { kind: "status", status: "skill_loaded", skill_load: load };
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(
          new Response(`data: ${JSON.stringify(status)}\n\ndata: ${JSON.stringify(status)}\n\n`, { status: 200 }),
        );
      mount();
      await act(async () => {
        await latest.send("notes", "session-1", { skill: { name: "meeting-minutes" } });
      });
      const rows = latest.messages.filter((message) => message.channel === "system_note");
      expect(rows).toHaveLength(1);
      expect(rows[0].parts).toEqual([{ type: "text", text: "meeting-minutes" }]);
      expect(rows[0].metadata?.extras).toEqual({ skill_load: load });
      expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).runtime_context.skill).toEqual({
        name: "meeting-minutes",
      });
      expect(latest.messages.find((message) => message.role === "user")?.metadata?.extras?.skill_invocation).toEqual({
        name: "meeting-minutes",
      });
      fetchSpy.mockRestore();
    },
  );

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
        is_error: true,
        content:
          "AUTHENTICATION_REQUIRED: Authentication was refused (HTTP 401). Authentication must be restored before retrying.",
      },
      { kind: "tool_result", call_id: "successful-call", is_error: false, content: "[]" },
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
        .map((entry) => {
          const failure = toolFailureDetail(entry);
          return failure
            ? { ...failure, request: projectToolDetail(entry, { content: "", payload: undefined }).request }
            : null;
        });
    const live = details(latest.messages);
    expect(live).toHaveLength(2);
    expect(live[0]).toMatchObject({
      request: [{ label: "document_uids", value: ["bad-id"] }],
      errorKey: "rework.chatTrace.failure.authentication",
    });
    expect(live[1]).toBeNull();
    expect(details(JSON.parse(JSON.stringify(latest.messages)))).toEqual(live);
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
    let outcome = "rejected";
    await act(async () => {
      outcome = await latest.steerActiveTurn("session-1", "message-1", "new direction");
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

  it("ignores retired tool attribution while retaining conversation usage", async () => {
    const usage = { input_tokens: 20672, output_tokens: 679, model_call_id: "response-1", tool_call_count: 2 };
    const events = [
      { kind: "tool_call", call_id: "c1", tool_name: "read_query", model_call_usage: usage },
      { kind: "tool_result", call_id: "c1", content: "done" },
      {
        kind: "final",
        content: "done",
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
    expect(final?.metadata?.token_usage?.total_tokens).toBe(107);
    expect(final?.metadata?.context_tokens).toBe(100);
    fetchSpy.mockRestore();
  });

  it("keeps the draft when fresh preparation removes its selected diagram tool", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mount();
    await act(async () => {
      expect(
        await latest.send("Edit this diagram", "session-1", undefined, {
          technical_diagram: { diagram_id: "9f32801b-45d0-41c5-829d-a04d07757379", revision_id: "a".repeat(64) },
        }),
      ).toBe(false);
    });
    expect(onTurnStartedMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(onErrorMock).toHaveBeenCalledWith(expect.stringContaining("chatbot.diagramTargetUnavailable"));
    fetchSpy.mockRestore();
  });

  it("opens the diagram drawer on the first published reply even after a draft tool result", async () => {
    const diagram = {
      type: "technical_diagram",
      title: "Architecture",
      diagram_id: "9f32801b-45d0-41c5-829d-a04d07757379",
      revision_id: "a".repeat(64),
    };
    const response = (part: typeof diagram) =>
      new Response(
        [
          { kind: "tool_result", call_id: "diagram-call", ui_parts: [part] },
          { kind: "final", content: "Diagram ready", ui_parts: [part] },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
      );
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(response(diagram))
      .mockResolvedValueOnce(response({ ...diagram, revision_id: "b".repeat(64) }));
    mount();

    await act(async () => {
      await latest.send("Create a diagram", "session-1");
    });
    const openRequests = () => dispatchMock.mock.calls.filter(([action]) => requestSidePanelOpen.match(action));
    expect(openRequests()).toEqual([
      [
        requestSidePanelOpen({
          sessionId: "session-1",
          capabilityId: "technical_diagram",
          widget: "technical_diagram",
        }),
      ],
    ]);

    await act(async () => {
      await latest.send("Edit the diagram", "session-1");
    });
    expect(openRequests()).toHaveLength(1);
    fetchSpy.mockRestore();
  });

  it("uses server trace ranks around a message sent during a tool call", async () => {
    const events = [
      { kind: "tool_call", call_id: "c1", tool_name: "lookup", arguments: {}, rank: 1 },
      { kind: "thought_start", thought_id: "hidden", phase: "tool_use" },
      { kind: "tool_result", call_id: "c1", content: "done", rank: 2 },
      { kind: "steered_user_message", message_id: "m1", content: "change course", rank: 3 },
      { kind: "final", content: "changed", rank: 4, exchange_id: "server-exchange" },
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
    const reply = latest.messages.find((message) => message.rank === 4);
    expect(reply?.exchange_id).toBe(latest.messages[0].exchange_id);
    expect(reply?.metadata?.extras?.fork_exchange_id).toBe("server-exchange");
    fetchSpy.mockRestore();
  });

  it("hands the streamed conversation title to the caller without adding a message", async () => {
    const event = { kind: "session_title", title: "Quarterly sales review", sequence: 0 };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200 }));
    mount();
    await act(async () => {
      await latest.send("original", "session-1");
    });
    expect(onSessionTitleMock).toHaveBeenCalledWith("Quarterly sales review", "session-1");
    expect(latest.messages.every((message) => message.role === "user")).toBe(true);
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
        execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
        chat_controls: [],
        capability_base_urls: {},
      });
      await sendA;
      preps[1].resolve({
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
      execute_stream_url: "/runtime/agents-v2/agents/execute/stream",
      chat_controls: [],
      capability_base_urls: { document_access: "/runtime/document-access" },
      context_prompt_text: "session prompt",
      chat_default_profile_id: "default.chat.team",
      reasoning_enabled_model_ids: ["model__x__y"],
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
        { document_access: { library_tag_ids: ["lib-1"], document_uids: [] }, removed_tool: {} },
      );
    });

    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body.runtime_context).toMatchObject({
      context_prompt_text: "session prompt",
      chat_default_profile_id: "default.chat.team",
      reasoning_enabled_model_ids: ["model__x__y"],
      selected_document_libraries_ids: ["lib-1"],
      language: "fr",
    });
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
    fetchSpy.mockRestore();
  });

  it("sendHitlResume() reports not-reached when the runtime rejects the resume outright", async () => {
    // A 503 from an unready pod (or a fetch rejection) means the runtime never
    // took the resume, so the paused checkpoint still needs an answer. The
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
    expect(onHitlUnavailableMock).toHaveBeenCalledTimes(discard ? 1 : 0);
    if (discard) expect(onHitlUnavailableMock).toHaveBeenCalledWith(hitlEvent.session_id);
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
          metadata: { approval_sibling_call_ids: '["read"]', unrelated: "not stored" },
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
      const request = latest.messages.find((message) => message.channel === "hitl_request");
      expect(request?.metadata?.extras).toEqual({ approval_sibling_call_ids: '["read"]' });
      expect(request?.parts[0]).toMatchObject({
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

  it("positions a refused approval before subsequent marked progress despite optimistic cancellation", async () => {
    const approval: RuntimeAwaitingHumanEvent = {
      ...hitlEvent,
      payload: {
        ...hitlEvent.payload,
        stage: "tool_approval",
        question: "Proceed?",
        choices: [{ id: "cancel", label: "Cancel" }],
      },
    };
    const frames = [
      { kind: "steered_user_message", message_id: "steer", content: "Check the other document", rank: 5 },
      {
        kind: "thought_start",
        rank: 6,
        thought_id: "progress-after-cancel",
        title: ASSISTANT_PROGRESS_THOUGHT_TITLE,
        source: "model_native",
        phase: "planning",
      },
      { kind: "thought_delta", thought_id: "progress-after-cancel", delta: "I will use another approach." },
      { kind: "thought_end", thought_id: "progress-after-cancel" },
      { kind: "tool_call", rank: 7, call_id: "next", tool_name: "read_document", arguments: {} },
      { kind: "tool_result", rank: 8, call_id: "next", content: "ok" },
      { kind: "final", rank: 9, content: "Done." },
    ];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""), { status: 200 }),
      );
    mount();
    act(() =>
      latest.replaceAllMessages([
        {
          session_id: "session-1",
          exchange_id: "exch-1",
          rank: 0,
          timestamp: new Date().toISOString(),
          role: "user",
          channel: "final",
          parts: [{ type: "text", text: "Analyze the file." }],
        },
        {
          session_id: "session-1",
          exchange_id: "exch-1",
          rank: 1,
          timestamp: new Date().toISOString(),
          role: "assistant",
          channel: "thought",
          parts: [{ type: "text", text: "I need permission to read the file." }],
          metadata: {
            extras: {
              thought_id: "progress-before",
              phase: "planning",
              title: ASSISTANT_PROGRESS_THOUGHT_TITLE,
              source: "model_native",
            },
          },
        },
        {
          session_id: "session-1",
          exchange_id: "exch-1",
          rank: 2,
          timestamp: new Date().toISOString(),
          role: "assistant",
          channel: "tool_call",
          parts: [{ type: "tool_call", call_id: "call-1", name: "old_tool", args: {} }],
        },
        {
          session_id: "session-1",
          exchange_id: "exch-1",
          rank: 3,
          timestamp: new Date().toISOString(),
          role: "system",
          channel: "hitl_request",
          parts: [
            {
              type: "hitl_request",
              stage: "tool_approval",
              question: "Proceed?",
              interrupt_id: "interrupt-a",
              choices: [{ id: "cancel", label: "Cancel" }],
            },
          ],
        },
      ]),
    );
    await act(async () => {
      expect(await latest.sendHitlResume(approval, "cancel")).toBe(true);
    });
    const reply = latest.messages.find((message) => message.channel === "hitl_response");
    const progress = latest.messages.find(
      (message) => message.metadata?.extras?.thought_id === "progress-after-cancel",
    );
    expect(reply?.rank).toBe(4);
    expect(progress?.rank).toBe(6);
    const rows = toThreadMessages(latest.messages, false);
    const row = rows.find((message) => message.role === "hitl_response");
    expect(row?.activityAnchor?.rank).toBe(4);
    const [beforeSteer, afterSteer] = rows.filter((message) => message.role === "assistant");
    expect(groupTraceEntries(beforeSteer.traceMessages).filter((entry) => entry.kind === "combo")).toHaveLength(1);
    expect(afterSteer.traceMessages.some((message) => message.metadata?.extras?.cancelled_by_user === true)).toBe(
      false,
    );
    fetchSpy.mockRestore();
  });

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

  it.each(["read failure", "early EOF"])("keeps a HITL resume accepted after %s", async (failure) => {
    // The counterpart: a 2xx means the checkpoint was consumed. A mid-stream
    // failure must NOT resurrect the prompt — answering it again would resume
    // an exchange the runtime has already moved past.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: () =>
            failure === "early EOF" ? Promise.resolve({ done: true }) : Promise.reject(new Error("connection reset")),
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
    expect(onErrorMock.mock.calls).toEqual([interruptionMessage]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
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

  it.each([
    ["opening", false],
    ["after a human-in-the-loop resume", true],
  ])("stops an accepted stream without an error or replay (%s)", async (_case, resume) => {
    flushPendingWrites = async () => true;
    const read = deferred<ReadableStreamReadResult<Uint8Array>>();
    const readFrame = vi.fn(() => read.promise);
    const body = {
      getReader: () => ({ read: readFrame, releaseLock: () => {} }),
    } as unknown as ReadableStream<Uint8Array>;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      body,
    } as Response);
    mount();

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = resume
        ? latest.sendHitlResume(
            {
              type: "awaiting_human",
              session_id: "session-1",
              exchange_id: "earlier-exchange",
              payload: { interrupt_id: "interrupt-1" },
            },
            "proceed",
          )
        : latest.send("hello", "session-1");
      await vi.waitFor(() => expect(readFrame).toHaveBeenCalledTimes(1));
    });
    act(() => latest.abort());
    const init = fetchSpy.mock.calls[0][1];
    expect(init?.signal?.aborted).toBe(true);
    expect(recordChatStreamStop).toHaveBeenCalledExactlyOnceWith({
      teamId: "team-1",
      sessionId: "session-1",
      segmentId: requestSegmentId(init),
    });
    read.reject(new DOMException("The operation was aborted.", "AbortError"));
    await act(async () => sendPromise);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(onErrorMock).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("records Stop before response headers and retries an admission race once", async () => {
    flushPendingWrites = async () => true;
    recordChatStreamStop.mockResolvedValueOnce({ error: { status: 404 } });
    const pendingResponse = deferred<Response>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockReturnValue(pendingResponse.promise);
    mount();

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("hello", "session-1");
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    });
    const init = fetchSpy.mock.calls[0][1];
    const segmentId = requestSegmentId(init);
    expect(segmentId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    act(() => latest.abort());
    expect(init?.signal?.aborted).toBe(true);
    const stopTarget = { teamId: "team-1", sessionId: "session-1", segmentId };
    expect(recordChatStreamStop).toHaveBeenCalledExactlyOnceWith(stopTarget);
    pendingResponse.reject(new DOMException("The operation was aborted.", "AbortError"));
    await act(async () => sendPromise);
    await vi.waitFor(() => expect(recordChatStreamStop.mock.calls).toEqual([[stopTarget], [stopTarget]]), {
      timeout: 3000,
    });
    expect(onErrorMock).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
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
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      body,
    } as Response);
    mount();

    await act(async () => {
      await latest.send("hello", "session-1");
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][1]?.body)).not.toContain("reconnect");
    expect(onErrorMock.mock.calls).toEqual([interruptionMessage]);
    expect(recordChatStreamStop).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("does not record Stop once a terminal frame has settled the result", async () => {
    const tail = deferred<ReadableStreamReadResult<Uint8Array>>();
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        done: false,
        value: new TextEncoder().encode('data: {"kind":"final","content":"done"}\n\n'),
      })
      .mockImplementation(() => tail.promise);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      body: { getReader: () => ({ read, releaseLock: () => {} }) },
    } as unknown as Response);
    mount();

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = latest.send("hello", "session-1");
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    });
    act(() => latest.abort());
    tail.resolve({ done: true, value: undefined });
    await act(async () => sendPromise);

    expect(recordChatStreamStop).not.toHaveBeenCalled();
    expect(onErrorMock).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("does not replace the runtime error when the underlying stream then fails", async () => {
    const event = new TextEncoder().encode('data: {"kind":"execution_error","message":"Runtime execution failed"}\n\n');
    const read = vi
      .fn()
      .mockResolvedValueOnce({ done: false, value: event })
      .mockRejectedValueOnce(new Error("stream dropped"));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      body: { getReader: () => ({ read, releaseLock: () => {} }) },
    } as unknown as Response);
    mount();
    await act(async () => {
      expect(await latest.send("hello", "session-1")).toBe(true);
    });
    expect(onErrorMock.mock.calls).toEqual([["Runtime execution failed", false]]);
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

    const text = (message: { parts: unknown[] }) => (message.parts[0] as { text?: string }).text;

    it("keeps preparation on the live stream without taking a history rank or adding a tool", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      const preparation = { kind: "status", status: "preparing_content", detail: "PowerPoint" };
      const expected = { kind: "preparing_content", format: "PowerPoint", startedAt: expect.any(String) };
      const initial = latest.messages;
      await act(async () => stream.push(preparation));
      expect(latest.preparingContent).toEqual(expected);
      const firstPhase = latest.preparingContent;
      await act(async () => stream.push(preparation));
      expect(latest.preparingContent).toBe(firstPhase);
      expect(latest.messages).toBe(initial);
      act(() => latest.reset());
      expect(latest.preparingContent).toBeUndefined();
      act(() => {
        latest.adoptBackgroundTurn("session-1");
      });
      expect(latest.preparingContent).toEqual(expected);
      await act(async () => stream.push({ ...preparation, detail: "Excel" }));
      expect(latest.preparingContent?.format).toBe("Excel");
      await act(async () => stream.push({ ...preparation, detail: "untrusted text" }));
      expect(latest.preparingContent).toEqual({ ...expected, format: undefined });
      await act(async () => stream.push({ kind: "assistant_delta", delta: "I'll make the slides." }));
      expect(latest.preparingContent).toBeUndefined();
      await act(async () => stream.push(preparation));
      expect(latest.preparingContent).toEqual(expected);
      await act(async () => stream.push({ kind: "tool_call", tool_name: "build_presentation", call_id: "deck" }));
      expect(latest.preparingContent).toBeUndefined();
      expect(latest.messages.filter((m) => m.channel === "tool_call")).toHaveLength(1);
      await act(async () => {
        stream.push(preparation);
        stream.push({ kind: "tool_result", call_id: "deck", content: "Done." });
      });
      expect(latest.preparingContent).toEqual(expected);
      await act(async () => {
        stream.push({ kind: "final", content: "Done." });
      });
      expect(latest.preparingContent).toBeUndefined();
      expect(latest.streamingExchangeId).toBeNull();
      expect(latest.waitResponse).toBe(true);
      await act(async () => {
        stream.close();
        await sendPromise;
      });
      expect(JSON.stringify(latest.messages)).not.toContain("preparing_content");
      fetchSpy.mockRestore();
    });

    it("stops activity on a server error ranked before provisional text after a refused approval", async () => {
      const stream = controlledStream();
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(stream.body));
      mount();
      const approval: RuntimeAwaitingHumanEvent = {
        ...hitlEvent,
        payload: { ...hitlEvent.payload, stage: "tool_approval", choices: [{ id: "cancel", label: "Cancel" }] },
      };
      act(() =>
        latest.replaceAllMessages([
          {
            session_id: approval.session_id,
            exchange_id: approval.exchange_id,
            rank: 1,
            timestamp: new Date().toISOString(),
            role: "assistant",
            channel: "tool_call",
            parts: [{ type: "tool_call", call_id: "call-1", name: "read_document", args: {} }],
          },
        ]),
      );
      let resume!: Promise<boolean>;
      await act(async () => {
        resume = latest.sendHitlResume(approval, "cancel");
        await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());
        stream.push({ kind: "assistant_delta", delta: "Draft" });
      });
      const reply = () =>
        toThreadMessages(latest.messages, latest.waitResponse, undefined, [], latest.streamingExchangeId).find(
          (row) => row.role === "assistant",
        );
      expect(reply()?.streamPhase?.kind).toBe("provisional_reply");
      await act(async () => {
        stream.push({ kind: "execution_error", rank: 4, message: "Failed", support_error_ref: "ref" });
      });
      expect(latest.waitResponse).toBe(true);
      expect(reply()).toMatchObject({ text: "Draft", isStreaming: false, streamPhase: undefined });
      await act(async () => {
        stream.close();
        await resume;
      });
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
          if (outcome === "cut_after_final" || outcome === "error_after_final") {
            stream.push({ kind: "final", content: "finished" });
            await vi.waitFor(() => expect(onTurnPersistedMock).toHaveBeenCalledWith("session-1"));
          } else if (outcome === "cancel") {
            abortTurn("session-1");
          } else {
            stream.push({ kind: outcome === "EOF" ? "status" : outcome, content: "finished", message: "failed" });
          }
          if (outcome === "cut_after_final") abortTurn("session-1");
          if (outcome === "error_after_final") stream.fail();
          else stream.close();
          await sendPromise;
        });
        expect(unread).toBe(outcome === "final");
        expect(settled).toHaveBeenCalledTimes(outcome === "final" ? 1 : 0);
        expect(onErrorMock).not.toHaveBeenCalled();
        if (outcome === "final")
          expect(settled).toHaveBeenCalledWith(
            expect.objectContaining({
              sessionId: "session-1",
              teamId: "team-1",
              agentInstanceId: "agent-1",
              completed: true,
            }),
          );
        act(() => probeRoot.unmount());
        unsubscribe();
        fetchSpy.mockRestore();
      },
    );

    it("commits marked progress once across a background turn and retains the actual final answer", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      const update = "I found the document.";
      await act(async () => {
        stream.push({ kind: "assistant_delta", delta: update });
        stream.push({
          kind: "thought_start",
          rank: 2,
          thought_id: "p1",
          phase: "planning",
          source: "model_native",
          title: ASSISTANT_PROGRESS_THOUGHT_TITLE,
        });
        stream.push({ kind: "thought_delta", thought_id: "p1", delta: update });
      });
      expect(latest.messages.some((message) => message.channel === "thought" && text(message) === update)).toBe(true);
      expect(latest.messages.filter(isCompletedAssistantProgress)).toHaveLength(0);
      expect(latest.messages.some((message) => message.channel === "final" && text(message) === update)).toBe(true);
      act(() => latest.reset());
      stream.push({ kind: "thought_end", thought_id: "p1" });
      stream.push({ kind: "tool_call", rank: 3, call_id: "read", tool_name: "read_document", arguments: {} });
      stream.push({ kind: "tool_result", rank: 4, call_id: "read", content: "ok" });
      stream.push({ kind: "assistant_delta", delta: "The result is ready." });
      await act(async () => vi.waitFor(() => expect(latest.adoptBackgroundTurn("session-1")).toBe(true)));
      expect(latest.messages.filter(isCompletedAssistantProgress)).toHaveLength(1);
      expect(latest.messages.filter((message) => message.channel === "final" && text(message) === update)).toHaveLength(
        0,
      );
      await act(async () => {
        stream.push({ kind: "final", rank: 5, content: "The result is ready." });
        stream.close();
        await sendPromise;
      });
      const rows = latest.messages.filter(
        (message) =>
          message.role === "assistant" && (message.channel === "final" || isCompletedAssistantProgress(message)),
      );
      expect(rows.map(text)).toEqual([update, "The result is ready."]);
      expect(rows.map((message) => message.rank)).toEqual([2, 5]);
      fetchSpy.mockRestore();
    });

    it("streams the next progress prose after a delivered steering message", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      const firstUpdate = "I will read the first document.";
      await act(async () => {
        stream.push({ kind: "assistant_delta", delta: firstUpdate });
        stream.push({
          kind: "thought_start",
          rank: 1,
          thought_id: "progress1",
          phase: "planning",
          source: "model_native",
          title: ASSISTANT_PROGRESS_THOUGHT_TITLE,
        });
        stream.push({ kind: "thought_delta", thought_id: "progress1", delta: firstUpdate });
        stream.push({ kind: "thought_end", thought_id: "progress1" });
        stream.push({ kind: "tool_call", rank: 2, call_id: "read", tool_name: "read_document", arguments: {} });
        stream.push({ kind: "tool_result", rank: 3, call_id: "read", content: "ok" });
        stream.push({
          kind: "steered_user_message",
          message_id: "steer",
          content: "Read the other document instead.",
          rank: 4,
        });
        stream.push({ kind: "assistant_delta", delta: "I will switch" });
        stream.push({ kind: "tool_result", rank: 3, call_id: "read", content: "ok" });
        stream.push({ kind: "assistant_delta", delta: " to the other document." });
      });
      const rows = toThreadMessages(latest.messages, true);
      const users = rows.filter((row) => row.role === "user");
      expect(users[users.length - 1]?.text).toBe("Read the other document instead.");
      expect(rows[rows.length - 1]).toMatchObject({
        role: "assistant",
        text: "I will switch to the other document.",
        isStreaming: true,
      });
      expect(rows.filter((row) => row.role === "assistant" && row.text.includes("I will switch"))).toHaveLength(1);
      await act(async () => {
        stream.push({ kind: "final", rank: 5, content: "I read the other document." });
        stream.close();
        await sendPromise;
      });
      expect(latest.messages.filter(isCompletedAssistantProgress)).toHaveLength(1);
      const completedRows = toThreadMessages(latest.messages, false);
      expect(completedRows[completedRows.length - 1]?.text).toBe("I read the other document.");
      fetchSpy.mockRestore();
    });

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
      expect(recordChatStreamStop).not.toHaveBeenCalled();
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

    it("replacing a stream cancels it without recording a deliberate Stop", async () => {
      mount();
      const { stream, fetchSpy, signal, sendPromise } = await startStreaming("session-1");
      const replacement = controlledStream();
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: replacement.body,
      } as Response);
      let nextPromise!: Promise<boolean>;
      await act(async () => {
        nextPromise = latest.send("next", "session-2");
        await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
      });
      expect(signal.aborted).toBe(true);
      expect(requestSegmentId(fetchSpy.mock.calls[1][1])).not.toBe(requestSegmentId(fetchSpy.mock.calls[0][1]));
      expect(recordChatStreamStop).not.toHaveBeenCalled();
      await act(async () => {
        stream.close();
        replacement.push({ kind: "final", content: "done" });
        replacement.close();
        await Promise.all([sendPromise, nextPromise]);
      });
      fetchSpy.mockRestore();
    });

    it("never writes into the session shown meanwhile, and Stop after adoption still cancels", async () => {
      mount();
      const { stream, fetchSpy, signal, sendPromise } = await startStreaming("session-1");
      act(() => latest.reset());
      act(() => latest.replaceAllMessages([]));
      await act(async () => stream.push({ kind: "assistant_delta", delta: "Hel" }));
      expect(latest.messages).toEqual([]);
      expect(onErrorMock).not.toHaveBeenCalled();
      expect(latest.adoptBackgroundTurn("session-2")).toBe(false);

      act(() => {
        latest.adoptBackgroundTurn("session-1");
      });
      act(() => latest.abort());
      expect(signal.aborted).toBe(true);
      expect(recordChatStreamStop).toHaveBeenCalledExactlyOnceWith({
        teamId: "team-1",
        sessionId: "session-1",
        segmentId: requestSegmentId(fetchSpy.mock.calls[0][1]),
      });
      stream.close();
      await act(async () => sendPromise);
      expect(latest.waitResponse).toBe(false);
      expect(onBackgroundTurnSettledMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it.each([
      ["internal_or_unknown", "Ask an administrator to enable this model for your team.", false],
      ["http_other_4xx", "The agent encountered an internal error.", true],
    ] as const)("routes a referenced %s error to the appropriate feedback", async (category, message, inline) => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      await act(async () => {
        stream.push({
          kind: "execution_error",
          message,
          support_error_ref: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          trace_failure_category: category,
        });
        stream.close();
        await sendPromise;
      });
      expect(onErrorMock).toHaveBeenCalledWith(message, inline);
      fetchSpy.mockRestore();
    });

    it("replaces partial output with one content notice carrying the related documents", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining("?content_context=1"), expect.anything());
      await act(async () => {
        stream.push({ kind: "assistant_delta", delta: "temporary provider output" });
      });
      expect(JSON.stringify(latest.messages)).toContain("temporary provider output");
      await act(async () => {
        stream.push({
          kind: "execution_error",
          rank: 2,
          message: "The model provider blocked content in this turn.",
          content_notice: { code: "content_policy_blocked", kind: "output_filtered", categories: ["violence"] },
          content_context: {
            evaluated_inputs: ["tool_results"],
            related_document_uids: ["access-guide", "office-guide"],
          },
        });
        stream.close();
        await sendPromise;
      });
      const errors = latest.messages.filter((message) => message.metadata?.content_notice);
      expect(errors).toHaveLength(1);
      expect(errors[0].metadata?.content_context).toEqual({
        evaluated_inputs: ["tool_results"],
        related_document_uids: ["access-guide", "office-guide"],
      });
      expect(JSON.stringify(latest.messages)).not.toContain("temporary provider output");
      expect(latest.waitResponse).toBe(false);
      expect(onErrorMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("enriches the matching Thales notice without adding another error row", async () => {
      mount();
      const { stream, fetchSpy, sendPromise } = await startStreaming("session-1");
      const errorRef = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining("content_explanation=1"), expect.anything());
      await act(async () => {
        stream.push({
          kind: "execution_error",
          message: "The model provider blocked content in this turn.",
          support_error_ref: errorRef,
          content_notice: { code: "content_policy_blocked", kind: "content_blocked" },
          content_policy_reason: "thales_data_protection",
        });
      });
      expect(latest.messages.find((message) => message.channel === "error")?.metadata).toMatchObject({
        content_policy_reason: "thales_data_protection",
      });
      expect(latest.waitingForContentExplanation).toBe(true);
      await act(async () => {
        stream.push({
          kind: "content_policy_explanation",
          support_error_ref: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          explanation: "contact_support",
        });
      });
      expect(
        latest.messages.find((message) => message.channel === "error")?.metadata?.content_policy_explanation,
      ).toBeUndefined();
      await act(async () => {
        stream.push({
          kind: "content_policy_explanation",
          support_error_ref: errorRef,
          explanation: "review_sharing",
        });
        stream.close();
        await sendPromise;
      });
      const errors = latest.messages.filter((message) => message.channel === "error");
      expect(errors).toHaveLength(1);
      expect(errors[0].metadata?.content_policy_explanation).toBe("review_sharing");
      expect(latest.waitingForContentExplanation).toBe(false);
      expect(onErrorMock).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });
  });
});
