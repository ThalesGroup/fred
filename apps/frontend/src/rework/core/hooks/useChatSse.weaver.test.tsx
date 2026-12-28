// @vitest-environment happy-dom
// Copyright Thales 2026
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prepare, onError, onTurnStarted, recordStop } = vi.hoisted(() => ({
  recordStop: vi.fn(async () => ({ data: undefined })),
  prepare: vi.fn(),
  onError: vi.fn(),
  onTurnStarted: vi.fn(),
}));
vi.mock("../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  enhancedControlPlaneApi: {
    util: { invalidateTags: (tags: string[]) => ({ type: "mcp/invalidate", payload: tags }) },
  },
}));
vi.mock("react-redux", () => ({ useDispatch: () => vi.fn() }));
vi.mock("../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  usePrepareExecutionMutation: () => [prepare],
  useRecordChatStreamStopMutation: () => [recordStop],
}));
vi.mock("../../../security/KeycloakService", () => ({
  KeyCloakService: {
    ensureFreshToken: vi.fn(async () => true),
    GetTokenSecondsLeft: () => 3600,
    GetToken: () => "test-token",
    GetUserId: () => "user-1",
    GetSessionIdentity: () => "user-1-session",
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "fr-FR", t: (key: string) => key } }),
}));
vi.mock("../../../common/platformAccess", () => ({ handlePlatformAccessResponse: vi.fn() }));

import { useChatSse, type RuntimeAwaitingHumanEvent } from "./useChatSse";
import type { ExecutionPreparation } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { fullReasoning } from "../../components/shared/molecules/FullReasoningPanel/fullReasoning";
import { toThreadMessages } from "../../components/pages/ManagedChatPage/toThreadMessages";
import { asRagSearchResult, groupTraceEntries, parseToolResultContent } from "../../utils/traceUtils";
import embeddedSearchTurn from "../../../../../../libs/fred-sdk/tests/fixtures/embedded_search_turn.json";

const spaceId = "f0137825-89b0-4d36-bdc3-b007a9777122";
const preparation: ExecutionPreparation = {
  capability_base_urls: {},
  agent_configuration_revision: 1,
  space_id: spaceId,
  agent_instance_id: "agent-1",
  execute_stream_url: "/runtime/agents/execute/stream",
  execute_url: "/runtime/agents/execute",
  execution_transport: "sse",
  max_chat_input_chars: null,
  messages_url_template: "/runtime/agents/sessions/{session_id}/messages",
  runtime_id: "fred-agents",
  dictation_available: false,
  // Exercise the resume contract only; Weaver preparation currently returns false.
  supports_hitl: true,
  supports_ui_parts: false,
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
  models: {
    default: null,
    fallback: null,
    offers: [],
    options: {},
    recommendation: null,
  },
  supports_streaming: true,
  chat_controls: [],
};
const pending: RuntimeAwaitingHumanEvent = {
  type: "awaiting_human",
  session_id: "saved-session",
  exchange_id: "exchange-1",
  payload: { interrupt_id: "interrupt-1", occurrence_id: "occurrence-1" },
};
let latest: ReturnType<typeof useChatSse>;
function Host() {
  latest = useChatSse({ agentInstanceId: "agent-1", teamId: "team-1", spaceId, onError, onTurnStarted });
  return null;
}

describe("Weaver execution context and HTTP diagnostics", () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    prepare.mockReset();
    recordStop.mockClear();
    prepare.mockImplementation(() => ({ unwrap: async () => preparation }));
    onError.mockClear();
    onTurnStarted.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<Host />));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["/runtime/agents/execute/stream", "/control-plane/v1/agents/execute/stream"])(
    "sends explicit prompt occurrences through native admission at %s, excluding continuations and commands",
    async (url) => {
      prepare.mockImplementation(() => ({ unwrap: async () => ({ ...preparation, execute_stream_url: url }) }));
      const fetchMock = vi.fn(
        async (_url: RequestInfo | URL, _init?: RequestInit) =>
          new Response('data: {"kind":"final","content":"Done","finish_reason":"stop","sequence":1}\n\n', {
            headers: { "content-type": "text/event-stream" },
          }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const uses = [{ prompt_id: "prompt-a", occurrence_id: "occurrence-a" }];
      await act(async () => {
        await latest.send("Question", "saved-session", undefined, undefined, undefined, undefined, [], uses);
      });
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).prompt_uses).toEqual(uses);
      await act(async () => {
        await latest.send("", "saved-session", undefined, undefined, { action: "continue" }, undefined, [], uses);
      });
      expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).prompt_uses).toBeUndefined();
      await act(async () => {
        await latest.send(
          "Question",
          "saved-session",
          { command: { command: "sample" } },
          undefined,
          undefined,
          undefined,
          [],
          uses,
        );
      });
      expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)).prompt_uses).toBeUndefined();
    },
  );

  it.each([false, true])(
    "renders Ralph's SSE response and shared traces=%s without a history route",
    async (traces) => {
      const ralph: ExecutionPreparation = {
        ...preparation,
        runtime_id: "control-plane",
        execute_stream_url: "/control-plane/v1/agents/execute/stream",
        execute_url: null,
        messages_url_template: null,
        supports_hitl: false,
      };
      prepare.mockImplementation(() => ({ unwrap: async () => ralph }));
      const frames = [
        { kind: "status", sequence: 1, status: "running" },
        ...(traces
          ? [
              { kind: "thought_start", thought_id: "model-1", phase: "planning", source: "model_native" },
              { kind: "thought_delta", thought_id: "model-1", delta: "Provider explanation" },
              { kind: "thought_end", thought_id: "model-1" },
              { kind: "tool_call", tool_name: "search_documents", call_id: "search-1", arguments: { query: "manual" } },
              {
                kind: "tool_result",
                tool_name: "search_documents",
                call_id: "search-1",
                content: "[]",
                latency_ms: 12,
              },
            ]
          : []),
        { kind: "assistant_delta", delta: "Bonjour" },
        { kind: "final", content: "Bonjour", finish_reason: "stop" },
      ].map((event, index) => ({ ...event, sequence: index + 1 }));
      const fetchMock = vi.fn(
        async () =>
          new Response(frames.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
            headers: { "content-type": "text/event-stream" },
          }),
      );
      vi.stubGlobal("fetch", fetchMock);
      await act(async () => {
        expect(await latest.send("bonjour", "saved-session")).toBe(true);
      });
      expect(String(vi.mocked(globalThis.fetch).mock.calls[0][0])).toContain(ralph.execute_stream_url);
      expect(latest.waitResponse).toBe(false);
      expect(
        latest.messages.some(
          (message) =>
            message.role === "assistant" &&
            message.parts.some((part) => part.type === "text" && part.text === "Bonjour"),
        ),
      ).toBe(true);
      expect(fullReasoning(latest.messages)).toHaveLength(traces ? 1 : 0);
      expect(groupTraceEntries(latest.messages).filter((entry) => entry.kind === "combo")).toHaveLength(traces ? 1 : 0);
      if (traces) {
        expect(latest.messages.find((message) => message.channel === "tool_result")?.parts).toContainEqual({
          type: "tool_result",
          call_id: "search-1",
          failure: null,
          content: "[]",
          latency_ms: 12,
        });
      }
      expect(onError).not.toHaveBeenCalled();
    },
  );

  it("gives Ralph's search the chat's source cards and trace view", async () => {
    prepare.mockImplementation(() => ({
      unwrap: async () => ({
        ...preparation,
        runtime_id: "control-plane",
        execute_stream_url: "/control-plane/v1/agents/execute/stream",
        execute_url: null,
        messages_url_template: null,
        supports_hitl: false,
      }),
    }));
    const frames = [
      { kind: "status", sequence: 1, status: "running" },
      {
        kind: "tool_call",
        sequence: 2,
        tool_name: "search_documents",
        call_id: "call-search",
        arguments: { query: embeddedSearchTurn.query },
      },
      embeddedSearchTurn.tool_result,
      { kind: "assistant_delta", sequence: 4, delta: embeddedSearchTurn.final.content },
      embeddedSearchTurn.final,
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(frames.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
            headers: { "content-type": "text/event-stream" },
          }),
      ),
    );
    await act(async () => {
      expect(await latest.send("question", "saved-session")).toBe(true);
    });

    const answer = toThreadMessages(latest.messages, false).find((message) => message.role === "assistant");
    expect(answer?.role === "assistant" && answer.sources).toEqual(embeddedSearchTurn.final.sources);
    const result = latest.messages.find((message) => message.channel === "tool_result");
    const rag = asRagSearchResult(parseToolResultContent(result!));
    expect(rag?.query).toBe(embeddedSearchTurn.query);
    expect(rag?.hits.map((hit) => hit.uid)).toEqual(["doc-1", "doc-2"]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("sends only this message's file IDs and keeps names in the optimistic projection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response('data: {"kind":"done"}\n\n', { headers: { "Content-Type": "text/event-stream" } }),
      ),
    );
    await act(async () => {
      await latest.send("Look", "saved-session", { command: { command: "inspect" } }, undefined, undefined, undefined, [
        { id: "local", documentUid: "new-image", name: "picture.png", mime: "image/png", size: 3, status: "ready" },
      ]);
    });
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.attachment_ids).toEqual(["new-image"]);
    expect(body).not.toHaveProperty("attachments");
    expect(latest.messages.find((message) => message.role === "user")?.metadata).toMatchObject({
      command: { command: "inspect" },
      extras: { attachments: [{ document_id: "new-image", content_id: null, name: "picture.png", mime: "image/png" }] },
    });
  });

  it("replaces optimistic image references with canonical ones during streaming without erasing metadata", async () => {
    const refs = [
      { document_id: "new-image", content_id: "canonical-content", name: "canonical.png", mime: "image/png" },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            `data: ${JSON.stringify({ kind: "status", status: "attachments_bound", attachment_refs: refs })}\n\ndata: {"kind":"done"}\n\n`,
            { headers: { "Content-Type": "text/event-stream" } },
          ),
      ),
    );
    await act(async () => {
      await latest.send("Look", "saved-session", { command: { command: "inspect" } });
    });
    expect(latest.messages.find((message) => message.role === "user")?.metadata).toMatchObject({
      command: { command: "inspect" },
      extras: { attachments: refs },
    });
  });

  it.each(["send", "hitl"])("keeps the prepared offer for a %s reply that reports only an alias", async (turn) => {
    const frame = { kind: "final", content: "Done", model_name: "aliasalias", sequence: 1 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(`data: ${JSON.stringify(frame)}\n\n`)),
    );
    await act(async () => {
      if (turn === "hitl") await latest.sendHitlResume(pending, "yes");
      else await latest.send("question", "saved-session");
    });
    const reply = latest.messages.find((message) => message.role === "assistant" && message.channel === "final");
    expect(reply?.metadata?.model_choice).toEqual(preparation.inference.key);
  });

  it.each(["first", "reopened", "hitl"])("sends canonical space without team on %s turn", async (turn) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ detail: "Refused" }), { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      if (turn === "hitl") await latest.sendHitlResume(pending, "yes");
      else await latest.send("bonjour", turn === "first" ? null : "saved-session");
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.runtime_context).toMatchObject({ space_id: spaceId, language: "fr" });
    expect(body.runtime_context.team_id).toBeUndefined();
    expect(body).not.toHaveProperty("attachment_ids");
    if (turn !== "first") expect(body.session_id).toBe("saved-session");
    if (turn === "hitl") {
      expect(body.interrupt_id).toBe("interrupt-1");
      expect(body.occurrence_id).toBe("occurrence-1");
    }
  });

  it.each(["first", "reopened", "hitl"])("blocks %s before runtime on a model preparation error", async (turn) => {
    const message = "No model is selected. Choose a model in the chat.";
    prepare.mockImplementation(() => ({
      unwrap: async () => ({ ...preparation, model_error: { code: "selection_missing", message } }),
    }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    let started: boolean | undefined;
    await act(async () => {
      started =
        turn === "hitl"
          ? await latest.sendHitlResume(pending, "cancel")
          : await latest.send("bonjour", turn === "first" ? null : "saved-session");
    });
    expect(started).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onTurnStarted).not.toHaveBeenCalled();
    expect(latest.messages).toEqual([]);
    expect(latest.waitResponse).toBe(false);
    expect(latest.preparation?.model_error?.message).toBe(message);
    expect(onError).toHaveBeenCalledWith(message);
  });

  it.each(["send", "hitl"])("keeps the boolean reasoning request for %s without an effort", async (turn) => {
    const choice = { source_id: "source", upstream_model_id: "model" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 403 })),
    );
    await act(async () => {
      if (turn === "hitl")
        await latest.sendHitlResume(pending, "yes", undefined, {
          model_choice: choice,
          reasoning: true,
          reasoning_effort: null,
        });
      else await latest.send("bonjour", "saved-session", { model_choice: choice, reasoning: true });
    });
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ modelSourceId: "source", modelUpstreamId: "model", reasoning: true }),
    );
    expect(prepare.mock.calls[0][0]).not.toHaveProperty("reasoningEffort");
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.runtime_context.reasoning).toBe(true);
    expect(body.runtime_context).not.toHaveProperty("reasoning_effort");
  });

  it.each([
    ["send", "max"],
    ["send", "none"],
    ["hitl", "xhigh"],
    ["hitl", "none"],
    ["controls", "minimal"],
    ["controls", "none"],
  ] as const)("uses only the explicit %s effort %s for preparation and execution", async (turn, effort) => {
    const choice = { source_id: "source", upstream_model_id: "model" };
    const context = { model_choice: choice, reasoning_effort: effort, reasoning: true };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 403 })),
    );
    await act(async () => {
      if (turn === "hitl") await latest.sendHitlResume(pending, "yes", undefined, context);
      else if (turn === "controls") await latest.prepareChatControls("saved-session", choice, effort);
      else await latest.send("bonjour", "saved-session", context);
    });
    expect(prepare.mock.calls[0][0]).toMatchObject({
      modelSourceId: "source",
      modelUpstreamId: "model",
      reasoningEffort: effort,
    });
    expect(prepare.mock.calls[0][0]).not.toHaveProperty("reasoning");
    if (turn === "controls") {
      expect(globalThis.fetch).not.toHaveBeenCalled();
      return;
    }
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.runtime_context).toMatchObject({ model_choice: choice, reasoning_effort: effort });
    expect(body.runtime_context).not.toHaveProperty("reasoning");
    expect(context.reasoning).toBe(true);
  });

  it("keeps the initial preparation default until an effort is selected", async () => {
    await act(async () => {
      await latest.prepareChatControls();
    });
    expect(prepare.mock.calls[0][0]).toHaveProperty("reasoning", false);
    expect(prepare.mock.calls[0][0]).not.toHaveProperty("reasoningEffort");
  });

  it("blocks runtime when preparation lacks an admitted selection", async () => {
    prepare.mockImplementation(() => ({
      unwrap: async () => ({ ...preparation, inference: null }),
    }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      expect(await latest.send("bonjour", null)).toBe(false);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onTurnStarted).not.toHaveBeenCalled();
  });

  it("preserves the configuration refusal code when HITL admission fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: { code: "agent_configuration_changed", message: "Changed" } }), {
            status: 409,
          }),
      ),
    );
    await act(async () => {
      expect(await latest.sendHitlResume(pending, "yes")).toBe(false);
    });
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(String), "agent_configuration_changed");
  });

  it.each([
    { detail: "A canonical space_id is required", expected: "A canonical space_id is required" },
    {
      detail: { message: "Execution refused", code: "refused", input: "private-input" },
      expected: "Execution refused",
      expectedCode: "refused",
    },
    {
      detail: [
        {
          loc: ["body"],
          msg: "Value error, runtime_context.space_id is required",
          input: "private-input",
          ctx: { token: "private-token" },
        },
      ],
      expected: "runtime_context.space_id is required",
    },
    { detail: [{ input: "private-input", ctx: { token: "private-token" } }], expected: "Runtime request failed (422)" },
  ])("reports only the diagnostic from $expected", async ({ detail, expected, expectedCode }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ detail }), { status: 422 })),
    );
    await act(async () => {
      await latest.send("bonjour", "saved-session");
    });
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(expected), expectedCode);
    const displayed = JSON.stringify(onError.mock.calls);
    expect(displayed).not.toContain("private-input");
    expect(displayed).not.toContain("private-token");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("private-input");
  });
  it("transmits a new insertion after Stop as restart, and retains it on explicit Restart", async () => {
    const oldUses = [{ prompt_id: "prompt-a", occurrence_id: "first-occurrence" }];
    const newUses = [{ prompt_id: "prompt-a", occurrence_id: "new-occurrence" }];
    const fetchMock = vi.fn((_url: unknown, init?: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener(
                "abort",
                () => controller.error(new DOMException("Stopped", "AbortError")),
                { once: true },
              );
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    let sending!: ReturnType<typeof latest.send>;
    await act(async () => {
      sending = latest.send("First", "saved-session", undefined, undefined, undefined, undefined, [], oldUses);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    });
    await act(async () => {
      latest.abort();
      await sending;
    });
    fetchMock.mockImplementation(
      async () =>
        new Response('data: {"kind":"final","content":"Done","finish_reason":"stop","sequence":1}\n\n', {
          headers: { "content-type": "text/event-stream" },
        }),
    );
    await act(async () => {
      await latest.send("New instructions", "saved-session", undefined, undefined, undefined, undefined, [], newUses);
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({
      interrupted_action: "restart",
      prompt_uses: newUses,
    });
    await act(async () => {
      await latest.send(
        "New instructions",
        "saved-session",
        undefined,
        undefined,
        { action: "restart" },
        undefined,
        [],
        newUses,
      );
    });
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toMatchObject({
      interrupted_action: "restart",
      prompt_uses: newUses,
    });
  });

  it.each(["pending", "stream", "terminal", "disconnected"])(
    "annotates only an explicit Stop on an active %s segment",
    async (phase) => {
      const fetchMock = vi.fn((_url: unknown, init?: RequestInit) => {
        if (phase === "pending")
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), {
              once: true,
            });
          });
        if (phase === "stream")
          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  init?.signal?.addEventListener(
                    "abort",
                    () => controller.error(new DOMException("Stopped", "AbortError")),
                    { once: true },
                  );
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
          );
        return Promise.resolve(
          new Response(
            phase === "terminal"
              ? 'data: {"kind":"final","sequence":1,"content":"Done","finish_reason":"stop"}\n\n'
              : "",
            { headers: { "content-type": "text/event-stream" } },
          ),
        );
      });
      vi.stubGlobal("fetch", fetchMock);
      let sending: ReturnType<typeof latest.send>;
      await act(async () => {
        sending = latest.send("bonjour", "saved-session");
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
        if (phase === "terminal" || phase === "disconnected") await sending;
      });
      const init = fetchMock.mock.calls[0][1]!;
      const segmentId = new Headers(init.headers).get("X-Fred-Chat-Trace-Segment");
      expect(segmentId).toMatch(/^[a-f0-9-]{36}$/);
      expect(recordStop).not.toHaveBeenCalled();
      await act(async () => {
        latest.abort();
        await sending;
      });
      if (phase === "pending" || phase === "stream") {
        expect(init.signal?.aborted).toBe(true);
        expect(recordStop).toHaveBeenCalledExactlyOnceWith({ spaceId, sessionId: "saved-session", segmentId });
      } else expect(recordStop).not.toHaveBeenCalled();
    },
  );
});
