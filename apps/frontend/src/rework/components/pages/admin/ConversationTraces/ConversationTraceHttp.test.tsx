// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom

import { skipToken } from "@reduxjs/toolkit/query";
import { ToastProvider } from "@shared/molecules/Toast/ToastProvider";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type {
  ConversationTraceTurn,
  TraceHttpAttempt,
  TraceHttpEvidence,
  TraceNormalizationStatus,
  TraceToolCall,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { ConversationTraceModelCall, TraceHttpAttemptEvidence } from "./ConversationTraceHttp";
import { ConversationTraceModel } from "./ConversationTraceModel";
import { ConversationTraceTool } from "./ConversationTraceTool";

const { httpEvidenceQuery, maskedEvidenceQuery, modelEvidenceQuery, toolEvidenceQuery, writeRichClipboard } =
  vi.hoisted(() => ({
    httpEvidenceQuery: vi.fn(),
    maskedEvidenceQuery: vi.fn(),
    modelEvidenceQuery: vi.fn(),
    toolEvidenceQuery: vi.fn(),
    writeRichClipboard: vi.fn(),
  }));

vi.mock("@core/hooks/useConversationTraceAccess", () => ({
  useConversationTraceAccess: () => ({
    organizationId: "organization",
    canRead: true,
    canManage: true,
    isLoading: false,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { number?: number; status?: string }) =>
      key === "normalizationAttempt" ? `${key}:${values?.number}:${values?.status}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@rework/utils/clipboardUtils", () => ({ writeRichClipboard }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  enhancedControlPlaneApi: {
    useGetConversationTraceHttpEvidenceQuery: httpEvidenceQuery,
    useGetConversationTraceMaskedEvidenceQuery: maskedEvidenceQuery,
    useGetConversationTraceModelEvidenceQuery: modelEvidenceQuery,
    useGetConversationTraceToolEvidenceQuery: toolEvidenceQuery,
  },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it("switches the same tool input viewer between the original and the selected authorized MCP request", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const [first, second, outsideGrant] = [1, 2, 3].map(
    (number): TraceHttpAttempt => ({
      ref: String(number).repeat(32),
      call_id: "call",
      attempt: number,
      status: 200,
      duration_ms: 20,
      request_bytes: 150,
      response_bytes: 15,
      observed_through_rank: number,
      completeness: "complete",
    }),
  );
  const tool: TraceToolCall = {
    ref: "4".repeat(32),
    call_id: "call",
    tool_name: "list_tabular_documents",
    source: "mcp",
    outcome: "success",
    attempt: 1,
    duration_ms: 20,
    observed_through_rank: 1,
    completeness: "complete",
    http_attempts: [first, second, outsideGrant],
  };
  const turn: ConversationTraceTurn = {
    exchange_id: "exchange",
    turn_number: 1,
    started_at: "2026-11-19T12:00:00Z",
    duration_ms: 20,
    outcome: "completed",
    availability: "captured",
    checkpoint_status: "unknown",
    call_ids: ["call"],
    trace_id: null,
    span_id: null,
    access: "shared",
  };
  const requestBody = btoa(
    '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"list_tabular_documents","arguments":{"owner_filter":"personal","document_id":9007199254740993}}}',
  );
  const exchange: TraceHttpEvidence = {
    version: 1,
    target: "https://mcp.example/",
    method: "POST",
    request_headers: { "content-type": "application/json" },
    request_body: { encoding: "base64", data: requestBody, complete: true, offset: 0 },
    response_headers: {},
  };
  let rechecking = false;
  toolEvidenceQuery.mockReturnValue({
    currentData: { input: {}, output: ["fixture result"], model_result: { role: "tool", content: "model fixture" } },
  });
  maskedEvidenceQuery.mockReturnValue({ currentData: { documents: {} } });
  httpEvidenceQuery.mockClear();
  httpEvidenceQuery.mockImplementation((args: { ref: string } | symbol) => {
    if (typeof args === "symbol") return {};
    if (args.ref === second.ref) {
      return {
        currentData: { ...exchange, request_body: { encoding: "base64", ...exchange.request_body, next_offset: 100 } },
      };
    }
    return { currentData: exchange, isFetching: rechecking };
  });
  const paint = (cutoffRank = 2) =>
    act(async () =>
      root.render(
        <ConversationTraceTool
          sessionId="session"
          turn={turn}
          tool={tool}
          view="tool"
          cutoffRank={cutoffRank}
          onView={vi.fn()}
        />,
      ),
    );
  const argumentsPanel = () => host.querySelector('section[aria-label="input"]');
  const editor = () => argumentsPanel()?.querySelector(".cm-content");
  const inputButton = (text: string) =>
    [...(argumentsPanel()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (button) => button.textContent === text,
    );
  const clickSource = (source: "originalArguments" | "sentArguments") => act(async () => inputButton(source)?.click());
  const clickAttempt = (number: number) =>
    act(async () => {
      const buttons = [...(argumentsPanel()?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]") ?? [])].filter(
        (button) => button.textContent?.startsWith("attempt ·"),
      );
      buttons[number - 1].click();
    });
  try {
    await paint();
    const panel = argumentsPanel();
    expect(editor()?.textContent).toBe("{}");
    expect(panel?.querySelector("header")?.contains(inputButton("originalArguments") ?? null)).toBe(true);
    expect(panel?.querySelector("header")?.contains(inputButton("sentArguments") ?? null)).toBe(true);
    expect(panel?.textContent).toContain("JSON");
    expect(inputButton("originalArguments")?.getAttribute("aria-checked")).toBe("true");
    expect(inputButton("sentArguments")?.getAttribute("aria-checked")).toBe("false");
    expect(panel?.querySelector("[data-trace-navigation][tabindex]")).toBe(inputButton("originalArguments"));
    expect(httpEvidenceQuery.mock.calls.every(([args]) => args === skipToken)).toBe(true);

    await act(async () => {
      inputButton("originalArguments")?.focus();
      inputButton("originalArguments")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
    });
    expect(document.activeElement).toBe(inputButton("sentArguments"));
    expect(panel?.querySelectorAll('[role="radio"][aria-checked="true"]')).toHaveLength(1);
    expect(inputButton("sentArguments")?.getAttribute("aria-checked")).toBe("true");
    expect(argumentsPanel()).toBe(panel);
    expect(panel?.textContent).toContain("JSON");
    expect(argumentsPanel()?.querySelectorAll(".cm-editor")).toHaveLength(1);
    expect(editor()?.textContent).toContain('"owner_filter": "personal"');
    expect(editor()?.textContent).toContain("9007199254740993");
    expect(editor()?.textContent).not.toContain("tools/call");
    writeRichClipboard.mockResolvedValue(true);
    const copy = () => argumentsPanel()?.querySelector<HTMLButtonElement>('button[aria-label="common.copyCode"]');
    await act(async () => copy()?.click());
    expect(writeRichClipboard).toHaveBeenLastCalledWith("", expect.stringContaining("9007199254740993"));

    await clickSource("originalArguments");
    expect(editor()?.textContent).toBe("{}");
    expect(httpEvidenceQuery).toHaveBeenLastCalledWith(skipToken, expect.anything());
    await act(async () => copy()?.click());
    expect(writeRichClipboard).toHaveBeenLastCalledWith("", "{}");

    const output = host.querySelector('section[aria-label="output"]');
    expect(output?.textContent).toContain("fixture result");
    expect(output?.closest("details")).toBeNull();
    const modelResult = host.querySelector('section[aria-label="modelResult"]');
    expect(modelResult?.textContent).toContain('"role": "tool"');
    expect(modelResult?.querySelector("[data-message-role]")).toBeNull();

    await clickSource("sentArguments");
    await clickAttempt(2);
    expect(argumentsPanel()?.textContent).toContain("effectiveArgumentsUnavailable");
    expect(argumentsPanel()?.textContent).not.toContain("owner_filter");
    expect(copy()?.disabled).toBe(true);
    expect(panel?.querySelector("[data-trace-navigation][tabindex]")).toBe(inputButton("sentArguments"));
    await clickAttempt(3);
    expect(argumentsPanel()?.textContent).toContain("masked");
    expect(httpEvidenceQuery).toHaveBeenLastCalledWith(skipToken, expect.anything());
    expect(httpEvidenceQuery.mock.calls.some(([args]) => args?.ref === outsideGrant.ref)).toBe(false);

    rechecking = true;
    await clickAttempt(1);
    expect(argumentsPanel()?.querySelector('[role="status"]')?.textContent).toBe("loading");
    expect(argumentsPanel()?.textContent).not.toContain("owner_filter");
    rechecking = false;
    await paint();
    expect(argumentsPanel()?.textContent).toContain("owner_filter");
    await paint(0);
    expect(argumentsPanel()).toBeNull();
    expect(host.textContent).not.toContain("owner_filter");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("copies the selected provider request in masked and shared views even when the response is partial", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const attempt: TraceHttpAttempt = {
    ref: "1".repeat(32),
    call_id: "call",
    attempt: 1,
    status: 400,
    duration_ms: 1,
    request_bytes: 16,
    response_bytes: 0,
    completeness: "partial",
    observed_through_rank: 2,
  };
  const turn: ConversationTraceTurn = {
    exchange_id: "exchange",
    turn_number: 1,
    started_at: "2026-11-19T12:00:00Z",
    duration_ms: 1,
    outcome: "failed",
    availability: "captured",
    checkpoint_status: "unknown",
    call_ids: [attempt.call_id],
    trace_id: null,
    span_id: null,
    access: "shared",
  };
  const exchange: TraceHttpEvidence = {
    version: 1,
    target: "https://provider.example/v1/chat/completions",
    method: "POST",
    bearer_replay: true,
    request_headers: { "content-type": "application/json", authorization: "never-copy-this" },
    request_body: { encoding: "base64", data: btoa('{"model":"fixture"}'), complete: true },
    response_headers: {},
  };
  const copyButton = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
  const copyOptions = () => Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'));
  const formats = [
    ["python", "API_KEY = None"],
    ["curl", "--data-binary @-"],
    ["powershell", "curl.exe"],
  ];
  const onView = vi.fn();
  async function copyReplay(format: string, expected: string) {
    act(() => copyButton()!.click());
    expect(copyOptions()).toHaveLength(3);
    const option = copyOptions().find((item) => item.textContent?.endsWith("replay." + format))!;
    await act(async () => option.click());
    expect(copyOptions()).toHaveLength(0);
    expect(writeRichClipboard).toHaveBeenLastCalledWith("", expect.stringContaining(expected));
    return writeRichClipboard.mock.lastCall?.[1];
  }
  const render = (cutoffRank: number) =>
    act(async () =>
      root.render(
        <ToastProvider>
          <ConversationTraceModelCall
            sessionId="session"
            turn={turn}
            attempt={attempt}
            cutoffRank={cutoffRank}
            view="http"
            onView={onView}
          />
        </ToastProvider>,
      ),
    );

  httpEvidenceQuery.mockReturnValue({ currentData: exchange });
  const maskedRequest = {
    model: "fixture",
    messages: [{ role: "user", content: "<redacted>" }],
    tools: [
      { type: "function", function: { name: "<redacted>" } },
      { type: "function", function: { name: "<redacted>" } },
      { type: "function", function: { name: "masked_tool_1" } },
    ],
  };
  const maskedData = {
    http_endpoint: { method: exchange.method, target: exchange.target, bearer_replay: true },
    documents: {
      request: {
        data: maskedRequest,
        annotations: [
          { parent: ["messages", 0], position: 1, key: "new_field", value_type: "object" },
          { parent: ["tools", 0, "function"], position: 1, key: "parameters", value_type: "object" },
        ],
      },
      response: { data: { error: "separate response evidence" } },
    },
  };
  maskedEvidenceQuery.mockReturnValue({ currentData: maskedData });
  writeRichClipboard.mockResolvedValue(true);
  try {
    await render(1);
    expect(httpEvidenceQuery).toHaveBeenLastCalledWith(skipToken, expect.anything());
    expect(copyButton()?.textContent).toContain("replay.copyAs");
    expect(host.textContent).toContain("replay.maskedValues");
    expect(host.textContent).toContain(exchange.target);
    expect(maskedEvidenceQuery).toHaveBeenLastCalledWith(
      { organizationId: "organization", sessionId: "session", exchangeId: "exchange", ref: attempt.ref, kind: "http" },
      expect.anything(),
    );
    expect(host.textContent).toContain("masking.field");
    const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(toggle.checked).toBe(true);
    const copy = host.querySelector<HTMLButtonElement>('button[aria-label="common.copyCode"]')!;
    await act(async () => copy.click());
    expect(JSON.parse(writeRichClipboard.mock.lastCall?.[1])).toEqual(maskedRequest);
    for (const [format, expected] of formats) {
      const snippet = await copyReplay(format, expected);
      expect(snippet).toContain("<redacted>");
      expect(snippet).not.toContain("new_field");
      expect(snippet).not.toContain("separate response evidence");
      expect(snippet).toContain(exchange.target);
      expect(snippet).toContain("fixture");
      expect(snippet?.match(/parameters/g)).toHaveLength(1);
      expect(snippet).toContain("properties");
      for (const name of ["masked_tool_1", "masked_tool_2", "masked_tool_3"]) {
        expect(snippet?.match(new RegExp(name, "g"))).toHaveLength(1);
      }
      expect(snippet).not.toContain("never-copy-this");
    }
    await act(async () => toggle.click());
    expect(host.textContent).not.toContain("masking.field");

    maskedEvidenceQuery.mockReturnValue({
      currentData: { ...maskedData, http_endpoint: { ...maskedData.http_endpoint, bearer_replay: false } },
      isFetching: true,
    });
    await render(1);
    expect(host.textContent).toContain(exchange.target);
    expect(host.textContent).toContain("replay.maskedAuthentication");
    expect(host.querySelector('input[type="checkbox"]')).toBe(toggle);
    for (const [format] of formats) {
      const snippet = await copyReplay(format, exchange.target);
      if (format === "python") {
        expect(snippet).toContain('with_name(".env")');
        expect(snippet).toContain("AUTH_HEADER = None");
        expect(snippet).toContain('AUTH_PREFIX = ""');
        expect(snippet).toContain("API_KEY_ENV = None");
        expect(snippet).toContain("if AUTH_HEADER:");
      } else {
        expect(snippet).not.toContain("OPENAI_API_KEY");
        expect(snippet).not.toContain("Authorization: Bearer");
      }
    }

    const apimAuth = {
      scheme: "azure_apim",
      subscription_header: "TrustNest-Apim-Subscription-Key",
      requires_bearer: true,
    } as const;
    maskedEvidenceQuery.mockReturnValue({
      currentData: {
        ...maskedData,
        http_endpoint: { ...maskedData.http_endpoint, bearer_replay: false, replay_auth: apimAuth, path_masked: true },
      },
    });
    await render(1);
    expect(host.textContent).toContain("replay.apimSetup");
    expect(host.textContent).toContain("replay.urlSetup");
    const apimPython = await copyReplay("python", 'AUTH_HEADER = "TrustNest-Apim-Subscription-Key"');
    expect(apimPython).toContain('API_KEY_ENV = "AZURE_APIM_SUBSCRIPTION_KEY"');
    expect(apimPython).toContain('urlsplit(require_env("FRED_REPLAY_URL"))');
    expect(apimPython).toContain('read_env("AZURE_APIM_BEARER_TOKEN") or entra_access_token()');
    const apimCurl = await copyReplay("curl", "TrustNest-Apim-Subscription-Key:");
    expect(apimCurl).toContain("AZURE_APIM_BEARER_TOKEN");
    expect(apimCurl).toContain("FRED_REPLAY_URL");
    expect(apimCurl).toContain(exchange.target);

    await act(async () =>
      root.render(<TraceHttpAttemptEvidence sessionId="session" turn={turn} attempt={attempt} cutoffRank={1} />),
    );
    expect(copyButton()).toBeNull();

    await render(2);
    expect(httpEvidenceQuery).toHaveBeenLastCalledWith(
      { organizationId: "organization", sessionId: "session", exchangeId: "exchange", ref: attempt.ref },
      expect.anything(),
    );
    expect(copyButton()?.textContent).toContain("replay.copyAs");
    const firstSharedCopy = copyButton();
    httpEvidenceQuery.mockReturnValue({ currentData: exchange, isFetching: true });
    await render(2);
    expect(copyButton()).toBe(firstSharedCopy);
    expect(copyOptions()).toHaveLength(0);
    for (const [format, expected] of formats) {
      const snippet = await copyReplay(format, expected);
      expect(snippet).toContain(exchange.target);
      expect(snippet).toContain("fixture");
      expect(snippet).not.toContain("never-copy-this");
    }
    expect(host.querySelector('[role="alert"][data-severity="success"]')?.textContent).toContain("common.copied");

    writeRichClipboard.mockResolvedValueOnce(false);
    act(() => {
      copyButton()!.focus();
      copyButton()!.click();
    });
    const listbox = document.querySelector('[role="listbox"]')!;
    expect(listbox.getAttribute("aria-labelledby")).toBe(copyButton()!.id);
    for (const key of ["End", "Enter"]) {
      await act(async () => listbox.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
    }
    expect(host.querySelector('[role="alert"][data-severity="error"]')?.textContent).toContain("replay.copyFailed");
    expect(document.activeElement).toBe(copyButton());

    httpEvidenceQuery.mockReturnValue({
      currentData: {
        ...exchange,
        bearer_replay: false,
        replay_auth: { scheme: "azure_apim", subscription_header: "Ocp-Apim-Subscription-Key" },
      },
    });
    await render(2);
    const apimKeyOnly = await copyReplay("python", 'AUTH_HEADER = "Ocp-Apim-Subscription-Key"');
    expect(apimKeyOnly).toContain('API_KEY_ENV = "AZURE_APIM_SUBSCRIPTION_KEY"');
    expect(apimKeyOnly).not.toContain("entra_access_token");

    httpEvidenceQuery.mockReturnValue({
      currentData: {
        ...exchange,
        bearer_replay: false,
        request_headers: { ...exchange.request_headers, "ocp-apim-subscription-key": "captured-apim-key" },
      },
    });
    await render(2);
    expect(host.textContent).not.toContain("replay.manualSetup");
    for (const [format] of formats) {
      const snippet = await copyReplay(format, exchange.target);
      expect(snippet).toContain("fixture");
      expect(snippet).not.toContain("captured-apim-key");
      expect(snippet).not.toContain("never-copy-this");
      expect(snippet).not.toContain("Authorization: Bearer");
    }

    httpEvidenceQuery.mockReturnValue({
      currentData: { ...exchange, request_headers: { "content-encoding": "gzip" } },
    });
    await render(2);
    expect(copyButton()).toBeNull();
    expect(host.textContent).toContain("replay.unsupported");

    httpEvidenceQuery.mockReturnValue({
      currentData: { ...exchange, request_body: { encoding: "base64", ...exchange.request_body, complete: false } },
    });
    await render(2);
    expect(copyButton()).toBeNull();
    expect(host.textContent).toContain("replay.incomplete");

    let decodedResponse = true;
    httpEvidenceQuery.mockImplementation((args) => ({
      currentData: {
        ...exchange,
        request_body: { encoding: "base64", ...exchange.request_body, offset: 0, next_offset: 15, total_bytes: 30 },
        response_headers: {
          "content-type": decodedResponse ? "text/event-stream" : "application/json",
          "content-encoding": "gzip",
        },
        response_body: {
          encoding: "base64",
          data: btoa(args?.responseOffset ? "late provider frame" : "early provider frame"),
          complete: false,
          decoded: decodedResponse,
          offset: args?.responseOffset ? 64 : 0,
          next_offset: args?.responseOffset ? null : 64,
          total_bytes: 83,
        },
      },
    }));
    const responseButton = (text: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('section[aria-label="response"] button')].find(
        (button) => button.textContent === text,
      );
    await render(2);
    expect(copyButton()).toBeNull();
    expect(host.textContent).toContain("replay.paged");
    expect(host.textContent).not.toContain("early provider frame");
    expect(host.textContent).toContain("text/event-stream");
    const streamActions = responseButton("openSse")?.parentElement;
    expect([...streamActions!.children].slice(0, 3).map((child) => child.textContent)).toEqual([
      "openSse",
      "statusBadge",
      "showRawStream",
    ]);
    await act(async () => responseButton("openSse")!.click());
    expect(onView).toHaveBeenLastCalledWith("sse");
    await act(async () => responseButton("showRawStream")!.click());
    expect(host.textContent).toContain("early provider frame");
    expect(host.textContent).toContain("decodedBody");
    await act(async () => responseButton("next")!.click());
    expect(httpEvidenceQuery).toHaveBeenLastCalledWith(
      {
        organizationId: "organization",
        sessionId: "session",
        exchangeId: "exchange",
        ref: attempt.ref,
        responseOffset: 64,
      },
      expect.anything(),
    );
    expect(host.textContent).toContain("late provider frame");
    expect(host.textContent).not.toContain("early provider frame");
    await act(async () => responseButton("previous")!.click());
    expect(host.textContent).toContain("early provider frame");

    decodedResponse = false;
    await render(2);
    expect(host.textContent).toContain("compressedPagePreview");
    expect(host.textContent).not.toContain("early provider frame");
    expect(responseButton("downloadPage")?.disabled).toBe(false);
    await act(async () => responseButton("next")!.click());
    expect(host.textContent).toContain("compressedPagePreview");
    expect(responseButton("downloadPage")?.disabled).toBe(false);

    await act(async () =>
      root.render(
        <ConversationTraceModelCall
          sessionId="session"
          turn={turn}
          attempt={{ ...attempt, failure_stage: "response_body" }}
          view="info"
          onView={onView}
          llmGapMs={150}
        />,
      ),
    );
    expect([...host.querySelectorAll("dt")].map((item) => item.textContent)).toEqual([
      "execution",
      "turnStart",
      "callDuration",
      "llmGap",
      "capture",
      "checkpointStatus",
      "callId",
      "failureStage",
      "captureDetails",
    ]);
    expect(host.textContent).toContain("150 ms");
    expect(host.textContent).toContain("missingResponseBody");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("colors masked LangChain input messages and initially folds their tool definitions", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const model = {
    ref: "2".repeat(32),
    call_id: "call",
    model: "fixture",
    observed_through_rank: 2,
    completeness: "complete",
  } as const;
  modelEvidenceQuery.mockReturnValue({});
  maskedEvidenceQuery.mockReturnValue({
    currentData: {
      documents: {
        model: {
          data: {
            input: {
              tools: [{ name: "<redacted>" }],
              messages: [{ role: "user" }, { role: "assistant" }],
            },
          },
          annotations: [{ parent: ["input", "messages", 0], position: 1, key: "args", value_type: "object" }],
        },
      },
    },
  });
  try {
    await act(async () =>
      root.render(
        <ConversationTraceModel
          sessionId="session"
          turn={{
            exchange_id: "exchange",
            turn_number: 1,
            started_at: "2026-11-19T12:00:00Z",
            duration_ms: 1,
            outcome: "failed",
            availability: "captured",
            checkpoint_status: "unknown",
            call_ids: [model.call_id],
            trace_id: null,
            span_id: null,
            access: "masked",
          }}
          model={model}
        />,
      ),
    );
    expect(modelEvidenceQuery).toHaveBeenLastCalledWith(skipToken, expect.anything());
    expect(host.querySelector(".cm-foldPlaceholder")).toBeTruthy();
    expect(host.querySelector(".cm-content")?.textContent).not.toContain("<redacted>");
    expect(host.querySelector('[data-message-role="user"]')).toBeTruthy();
    expect(host.querySelector('[data-message-role="assistant"]')).toBeTruthy();
    expect(host.querySelector(".cm-content")?.textContent).toContain("masking.field");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("omits routine normalization and keeps the original number of corrected attempts", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const model = {
    ref: "2".repeat(32),
    call_id: "call",
    model: "fixture",
    observed_through_rank: 2,
    completeness: "complete",
  } as const;
  const turn: ConversationTraceTurn = {
    exchange_id: "exchange",
    turn_number: 1,
    started_at: "2026-11-19T12:00:00Z",
    duration_ms: null,
    outcome: "completed",
    availability: "captured",
    checkpoint_status: "unknown",
    call_ids: [model.call_id],
    trace_id: null,
    span_id: null,
    access: "shared",
  };
  const repaint = (statuses: TraceNormalizationStatus[]) => {
    modelEvidenceQuery.mockReturnValue({
      currentData: {
        input: { messages: [] },
        output: null,
        output_state: "absent",
        normalization: statuses.map((status, index) => ({ attempt_ref: String(index), status, rewrites: [] })),
      },
    });
    return act(async () =>
      root.render(<ConversationTraceModel sessionId="session" turn={turn} model={model} cutoffRank={2} />),
    );
  };
  try {
    await repaint(["unchanged", "skipped"]);
    expect(host.querySelector('[aria-label="normalizationTitle"]')).toBeNull();
    expect(host.querySelector('[aria-label="input"]')).toBeTruthy();
    await repaint(["unchanged", "corrected"]);
    const normalization = host.querySelector('[aria-label="normalizationTitle"]');
    expect(normalization?.textContent).toContain("normalizationAttempt:2:normalization.corrected");
    expect(normalization?.textContent).not.toContain("normalization.unchanged");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
