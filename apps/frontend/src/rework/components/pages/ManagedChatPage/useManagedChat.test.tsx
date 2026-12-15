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

// Regression coverage for the context-prompt / session-write reliability
// finding, and its go-live consolidation pass. These tests drive
// `useManagedChat` through a minimal host component (no
// @testing-library/react in this repo) and assert the fixed contract:
//
// - session writes (row creation, context-prompt PATCH) are serialized per
//   session id — two concurrent PATCHes for the same session never race,
//   and a write for one session never blocks or is affected by another's;
// - `flushSessionWrites` is a stability loop, not a point-in-time snapshot —
//   a write enqueued WHILE the flush is already awaiting is also awaited;
// - a stale write's failure callback is generation-guarded: it can never
//   roll back a selection the user has already superseded with a newer one;
// - failures roll back the UI to the last durably-confirmed value, surface a
//   toast, and block send until an explicit, successful retry — without
//   ever double-sending;
// - `onTurnStarted` (not a fixed point before send() is even called) is what
//   actually clears composer input/attachments, so a later prepare-execution
//   failure can never wipe text/attachments the user still needs to retry.

import { act, useEffect, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assemblePromptTurn } from "@rework/utils/skillInvocation";
import type { ChatMessage } from "../../../../slices/runtime/runtimeOpenApi";
import type { EffectiveChatModel } from "../../../../slices/controlPlane/controlPlaneOpenApi";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { GetUserId: () => "alice" },
}));

const translate = vi.hoisted(() => (key: string) => key);
vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "" }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate, i18n: { language: "en" } }),
}));

// Reactive stand-in for react-router-dom's useSearchParams: bindSessionId
// must actually update `sessionId` across renders for the retry tests below
// (a retry re-reads `sessionId` from this, exactly like the real hook).
// `capturedSetSearchParams` additionally lets a test jump directly back to an
// arbitrary previously-visited sid (e.g. clicking a session in a sidebar) —
// something `startNewConversation()`/`handleSend()` alone can't simulate,
// since both only ever mint a brand-new sid, never rebind to an existing one.
let postponeNavigation = false;
let renderedSearchParams: URLSearchParams;
let commitNavigation: (() => void) | undefined;
let capturedSetSearchParams:
  | ((updater: URLSearchParams | ((prev: URLSearchParams) => URLSearchParams)) => void)
  | undefined;
vi.mock("react-router-dom", () => ({
  useSearchParams: () => {
    const [params, setParams] = useState(new URLSearchParams());
    renderedSearchParams = params;
    const setSearchParams = (
      updater: URLSearchParams | ((prev: URLSearchParams) => URLSearchParams),
      _opts?: unknown,
    ) => {
      const commit = () => setParams((prev) => (typeof updater === "function" ? updater(prev) : updater));
      if (postponeNavigation) commitNavigation = commit;
      else commit();
    };
    capturedSetSearchParams = setSearchParams;
    return [params, setSearchParams] as const;
  },
}));

const showErrorMock = vi.fn();
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError: showErrorMock, showSuccess: vi.fn(), showWarn: vi.fn() }),
}));

const notifyApiErrorMock = vi.fn();
vi.mock("@core/hooks/useApiErrorToast.ts", () => ({
  useApiErrorToast: () => ({ notifyApiError: notifyApiErrorMock }),
}));

// Every mocked hook below returns the SAME object/function references across
// renders (module-scoped, not recreated per call) — several of these values
// flow into useManagedChat's own useCallback/useEffect dependency arrays, and
// a fresh `vi.fn()` per render would make those deps look "changed" every
// render, re-firing the sessionId-change reset effect forever (observed as
// an OOM from an actual infinite render loop while writing this test).
const sendMock = vi.fn(async (..._args: unknown[]) => true);
const steerActiveTurnMock = vi.fn(async (..._args: unknown[]) => "accepted");
let chatSseWaitResponse = false;
const prepareChatControlsMock = vi.fn(async () => ({}));
const chatSseResetMock = vi.fn();
// Default: the resume reached the backend. `useManagedChat` calls `.then()` on
// whatever this returns, so an implementation-less `vi.fn()` would throw inside
// a React continuation the moment a test forgot to arrange one — and `reached
// === true` is the outcome that asks nothing of the prompt-restore path, so a
// test that forgets fails on its own assertion rather than on a TypeError.
const sendHitlResumeMock = vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true);
const abortMock = vi.fn();
const replaceAllMessagesMock = vi.fn();
const adoptBackgroundTurnMock = vi.fn((_sessionId: string) => false);
let capturedOnBackgroundTurnSettled: ((sessionId: string, messages: unknown[]) => void) | undefined;
// Mutable so the #2239 departure-snapshot test below can put a displayed
// thread on screen; reset to [] in beforeEach.
let chatSseMessages: unknown[] = [];
let chatSseMaxChatInputChars: number | undefined;
let chatSseChatControls: unknown[] = [];
let hostEffectiveModel: EffectiveChatModel | undefined;
let capturedFlushPendingWrites: ((sid: string | null) => Promise<boolean>) | undefined;
let capturedOnTurnStarted: (() => void) | undefined;
let capturedOnTurnRejected: ((draft: string, sessionId: string) => void) | undefined;
let capturedIsTurnCurrent: ((sessionId: string) => boolean) | undefined;
let capturedOnError: ((msg: string) => void) | undefined;
let capturedOnAwaitingHuman: ((event: unknown) => void) | undefined;
let capturedOnSessionTitle: ((title: string, sessionId: string) => void) | undefined;
vi.mock("@hooks/useChatSse", () => ({
  useChatSse: (params: {
    flushPendingWrites?: (sid: string | null) => Promise<boolean>;
    onTurnStarted?: () => void;
    onTurnRejected?: (draft: string, sessionId: string) => void;
    isTurnCurrent?: (sessionId: string) => boolean;
    onError?: (msg: string) => void;
    onAwaitingHuman?: (event: unknown) => void;
    onSessionTitle?: (title: string, sessionId: string) => void;
    onBackgroundTurnSettled?: (sessionId: string, messages: unknown[]) => void;
  }) => {
    capturedOnBackgroundTurnSettled = params.onBackgroundTurnSettled;
    capturedFlushPendingWrites = params.flushPendingWrites;
    capturedOnTurnStarted = params.onTurnStarted;
    capturedOnTurnRejected = params.onTurnRejected;
    capturedIsTurnCurrent = params.isTurnCurrent;
    capturedOnError = params.onError;
    capturedOnAwaitingHuman = params.onAwaitingHuman;
    capturedOnSessionTitle = params.onSessionTitle;
    return {
      messages: chatSseMessages,
      waitResponse: chatSseWaitResponse,
      chatControls: chatSseChatControls,
      maxChatInputChars: chatSseMaxChatInputChars,
      prepareChatControls: prepareChatControlsMock,
      steerActiveTurn: steerActiveTurnMock,
      send: sendMock,
      sendHitlResume: sendHitlResumeMock,
      abort: abortMock,
      reset: chatSseResetMock,
      adoptBackgroundTurn: adoptBackgroundTurnMock,
      replaceAllMessages: replaceAllMessagesMock,
    };
  },
}));

const composerResetMock = vi.fn();
const composerBindSessionMock = vi.fn();
const composerValue = {
  searchPolicy: "corpus" as const,
  ragScope: "general" as const,
  selectedLibraryIds: [] as string[],
  selectedDocumentUids: [] as string[],
  askUser: true,
  setAskUser: vi.fn(),
  reasoning: false,
  setReasoning: vi.fn(),
  chatProfileId: null as string | null,
  setChatProfileId: vi.fn(),
  setSearchPolicy: vi.fn(),
  setRagScope: vi.fn(),
  setSelectedLibraryIds: vi.fn(),
  setSelectedDocumentUids: vi.fn(),
  reset: composerResetMock,
  bindSession: composerBindSessionMock,
};
let composerModelArg: unknown;
vi.mock("./useComposerSettings", () => ({
  useComposerSettings: (_sessionId: unknown, _controls: unknown, effectiveModel: unknown) => {
    composerModelArg = effectiveModel;
    return composerValue;
  },
}));

const sessionHistoryValue = { isLoading: false, isSettled: true, isUnavailable: false };
let historyToLoad: { sessionId: string; messages: ChatMessage[] } | undefined;
vi.mock("./useSessionHistory", () => ({
  useSessionHistory: ({ sessionId, onLoaded }: { sessionId: string; onLoaded: (messages: ChatMessage[]) => void }) => {
    useEffect(() => {
      if (historyToLoad?.sessionId === sessionId) onLoaded(historyToLoad.messages);
    }, [sessionId, onLoaded]);
    return sessionHistoryValue;
  },
}));

const chatAttachmentsValue = {
  attachments: [] as unknown[],
  persistedAttachments: [] as unknown[],
  pendingAttachmentCleanup: [],
  isHydratingAttachments: false,
  hasUploadingAttachments: false,
  addFiles: vi.fn(),
  removeAttachment: vi.fn(),
  deletePersistedAttachment: vi.fn(),
  clearReadyAttachments: vi.fn(),
};
vi.mock("../../../features/capabilities/chatAttachmentRegistry", () => ({
  chatAttachmentHandlersForCapabilities: () => [],
}));
vi.mock("./useChatAttachments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useChatAttachments")>()),
  useChatAttachments: () => chatAttachmentsValue,
}));

// Controllable per-test mutation behavior — mirrors PromptsPage.test.tsx's
// pattern of mutable module-scoped state read inside the mock factory.
let registerSessionImpl: (args: unknown) => Promise<unknown> = async () => ({});
let patchSessionImpl: (args: unknown) => Promise<unknown> = async () => ({});
const registerSessionCalls: unknown[] = [];
const patchSessionCalls: unknown[] = [];
let sessionData:
  | {
      context_prompt_ids?: string[];
      title?: string;
      agent_deleted?: boolean;
      agent_display_name?: string | null;
      agent_instance_id?: string;
    }
  | undefined;
let sessionQueryUnresolved = false;
let sessionQueryError: { status: number } | undefined;
let teamAgents: { agent_instance_id: string; status: string; suspension_reason?: string }[] = [];
let teamAgentsError: { status: number } | undefined;
let agentListRefetching = false;
const refetchSessionMock = vi.fn();
// True only for the regression test below modeling RTK Query's data/
// currentData divergence during a session switch (`data` reuses the last
// resolved result across an arg change; `currentData` doesn't). Every other
// test doesn't care about the distinction, so currentData mirrors data for
// them, unchanged.
let sessionDataIsStaleForCurrentArgs = false;

// Real RTK Query mutation triggers return a promise-like object that is
// BOTH directly catchable (`trigger(...).catch(...)`, used by
// touchSessionActivity) AND exposes `.unwrap()` (used everywhere else) —
// both must observe the same settlement, so `.unwrap` is attached directly
// onto the same promise instance rather than a separate wrapper object.
function mockMutationResult<T>(promise: Promise<T>): Promise<T> & { unwrap: () => Promise<T> } {
  const result = promise as Promise<T> & { unwrap: () => Promise<T> };
  result.unwrap = () => promise;
  return result;
}

// A promise whose settlement is controlled from outside, used to pin down
// exact ordering (e.g. "the second PATCH must not fire before the first
// settles") without guessing microtask-tick counts.
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

vi.mock("../../../../slices/knowledgeFlow/knowledgeFlowOpenApi", () => ({
  useResolveDocumentScopeMutation: () => [vi.fn(), {}],
}));

vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useGetContextPromptsEarlyControlPlaneV1TeamsTeamIdPromptsContextGetQuery: () => ({ data: [] }),
  useGetTeamAgentInstancesControlPlaneV1TeamsTeamIdAgentInstancesGetQuery: () => ({
    currentData: teamAgents,
    isSuccess: !teamAgentsError || agentListRefetching,
    error: teamAgentsError,
  }),
  controlPlaneApi: {
    endpoints: {
      getTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdGet: {
        useQueryState: (_args: unknown, { skip }: { skip: boolean }) => ({
          data: sessionData,
          currentData:
            skip || sessionQueryUnresolved || sessionDataIsStaleForCurrentArgs
              ? undefined
              : {
                  agent_instance_id: "agent-1",
                  agent_deleted: false,
                  messages_url: "/runtime/messages",
                  ...sessionData,
                },
          error: skip ? undefined : sessionQueryError,
          isError: !skip && !!sessionQueryError,
        }),
        useQuerySubscription: () => ({ refetch: refetchSessionMock }),
      },
    },
  },
  usePatchTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdPatchMutation: () => [
    (args: unknown) => {
      patchSessionCalls.push(args);
      return mockMutationResult(patchSessionImpl(args));
    },
    { isLoading: false },
  ],
  usePostTeamSessionControlPlaneV1TeamsTeamIdSessionsPostMutation: () => [
    (args: unknown) => {
      registerSessionCalls.push(args);
      return mockMutationResult(registerSessionImpl(args));
    },
    { isLoading: false },
  ],
}));

import { useManagedChat } from "./useManagedChat";
import { abortTurn } from "@core/hooks/backgroundTurns";
import {
  clearSessionHistoryCache,
  dropInMemorySessionHistoryForTests,
  getCachedSessionHistory,
} from "./sessionHistoryCache";
import { hasToolApprovalGrants, rememberToolApprovalGrants } from "@core/utils/toolApprovalGrants";

function TestHost({
  onCommit,
  teamId = "team-1",
}: {
  onCommit: (hook: ReturnType<typeof useManagedChat>) => void;
  teamId?: string;
}) {
  const hook = useManagedChat({ teamId, agentInstanceId: "agent-1", effectiveChatModel: hostEffectiveModel });
  useLayoutEffect(() => {
    onCommit(hook);
  });
  return null;
}

describe("useManagedChat — session write reliability", () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: ReturnType<typeof useManagedChat>;

  const capture = (hook: ReturnType<typeof useManagedChat>) => {
    latest = hook;
  };

  const mount = () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<TestHost onCommit={capture} />);
    });
  };

  const rerender = (teamId?: string, onCommit = capture) => {
    act(() => {
      root.render(<TestHost onCommit={onCommit} teamId={teamId} />);
    });
  };

  const flush = async (sid: string | null) => {
    await act(async () => {
      await capturedFlushPendingWrites?.(sid);
    });
  };

  // `enqueueSessionWrite` chains onto the write tail with `.then()` — even
  // when the previous tail is ALREADY resolved, `.then()` still defers its
  // callback (here, the write's actual network call) to the next microtask,
  // never firing synchronously. One awaited `Promise.resolve()` is exactly
  // enough for that one link to run before the next assertion.
  const tick = async () => {
    await act(async () => {
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    abortTurn("session-1");
    historyToLoad = undefined;
    sessionHistoryValue.isSettled = true;
    adoptBackgroundTurnMock.mockReset();
    postponeNavigation = false;
    commitNavigation = undefined;
    localStorage.clear();
    composerValue.askUser = true;
    composerValue.reasoning = false;
    composerValue.chatProfileId = null;
    chatSseChatControls = [];
    hostEffectiveModel = undefined;
    clearSessionHistoryCache();
    chatSseMessages = [];
    chatSseWaitResponse = false;
    chatSseMaxChatInputChars = undefined;
    chatAttachmentsValue.persistedAttachments = [];
    registerSessionImpl = async () => ({});
    patchSessionImpl = async () => ({});
    registerSessionCalls.length = 0;
    patchSessionCalls.length = 0;
    sessionData = undefined;
    sessionQueryUnresolved = false;
    sessionQueryError = undefined;
    teamAgents = [];
    teamAgentsError = undefined;
    agentListRefetching = false;
    refetchSessionMock.mockClear();
    sessionDataIsStaleForCurrentArgs = false;
    // `mockReset`, not `mockClear`: `mockClear` empties the call history and
    // NOTHING else (@vitest/spy `mockClear` — `state.calls = []` and friends).
    // It leaves `config.onceMockImplementations` intact, so a
    // `mockResolvedValueOnce`/`mockImplementationOnce` that its own test never
    // consumed — a rejected send, a never-resolving resume — stays queued and
    // fires in whichever LATER test happens to call the mock first. That is a
    // failure attributed to the wrong test, in a different file section, and
    // it has already happened once on this branch (in useChatSse.test.tsx).
    // `mockReset` drains that queue and restores the implementation passed to
    // `vi.fn(impl)`, which is why every mock below is declared with the default
    // it needs.
    // Reset EVERY mock the suite shares, not just the ones a test happens to
    // assert on: an uncleared spy is a silent cross-test dependency either way.
    for (const mock of [
      sendMock,
      steerActiveTurnMock,
      sendHitlResumeMock,
      prepareChatControlsMock,
      chatSseResetMock,
      abortMock,
      replaceAllMessagesMock,
      composerResetMock,
      composerBindSessionMock,
      showErrorMock,
      notifyApiErrorMock,
      chatAttachmentsValue.clearReadyAttachments,
      chatAttachmentsValue.addFiles,
      chatAttachmentsValue.removeAttachment,
    ]) {
      mock.mockReset();
    }
    // Captured callbacks are per-mount; leaving a previous test's copy behind
    // lets an assertion pass against a component that is already unmounted.
    capturedFlushPendingWrites = undefined;
    capturedOnTurnStarted = undefined;
    capturedOnTurnRejected = undefined;
    capturedIsTurnCurrent = undefined;
    capturedOnError = undefined;
    capturedOnAwaitingHuman = undefined;
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  // #2221: ConversationThread is React.memo'd to stop it re-rendering (and
  // re-parsing every historical message's markdown) on every composer
  // keystroke. That memo only holds if the callbacks useManagedChat hands
  // to useChatSse — and everything derived from them, like handleHitlAnswer
  // — keep a stable identity across a keystroke-only render. An inline
  // arrow at the useChatSse() call site would defeat this silently (no
  // test failure anywhere else would catch it, since behavior stays
  // correct — only the render count regresses).
  it("callbacks passed to useChatSse, and handleHitlAnswer, keep referential identity across a composer keystroke", async () => {
    mount();
    const firstOnError = capturedOnError;
    const firstOnAwaitingHuman = capturedOnAwaitingHuman;
    const firstOnTurnStarted = capturedOnTurnStarted;
    const firstHandleHitlAnswer = latest.handleHitlAnswer;
    expect(firstOnError).toBeDefined();
    expect(firstOnAwaitingHuman).toBeDefined();
    expect(firstOnTurnStarted).toBeDefined();

    act(() => {
      latest.setInput("o");
    });
    rerender();
    act(() => {
      latest.setInput("ok");
    });
    rerender();

    expect(capturedOnError).toBe(firstOnError);
    expect(capturedOnAwaitingHuman).toBe(firstOnAwaitingHuman);
    expect(capturedOnTurnStarted).toBe(firstOnTurnStarted);
    expect(latest.handleHitlAnswer).toBe(firstHandleHitlAnswer);
  });

  it("counts trimmed Unicode code points and blocks an over-limit draft without clearing it", async () => {
    chatSseMaxChatInputChars = 5;
    mount();

    act(() => {
      latest.setInput("  🙂🙂🙂🙂🙂🙂  ");
    });
    rerender();

    expect(latest.inputCharacterCount).toBe(6);
    expect(latest.inputTooLong).toBe(true);
    await act(async () => {
      await latest.handleSend();
    });

    expect(sendMock).not.toHaveBeenCalled();
    expect(registerSessionCalls).toHaveLength(0);
    expect(latest.input).toBe("  🙂🙂🙂🙂🙂🙂  ");
  });

  it("starts the first send after an intermediate render before router binding", async () => {
    sessionQueryUnresolved = true;
    mount();
    act(() => latest.setInput("hello"));
    const create = deferred<unknown>();
    registerSessionImpl = () => create.promise;
    postponeNavigation = true;
    const first = latest.handleSend();
    await tick();
    expect(registerSessionCalls).toHaveLength(1);
    // Mutation updates can render before the router commits its new search params.
    rerender();
    act(() => commitNavigation?.());
    expect(latest.executionDisabled).toBe(false);
    await act(async () => {
      create.resolve({});
      await first;
    });
    expect(sendMock).toHaveBeenCalledOnce();
    expect(capturedIsTurnCurrent?.(latest.sessionId!)).toBe(true);
  });

  it.each(["send", "attachment", "context"])("binds the %s session URL while creation is pending", async (entry) => {
    sessionQueryUnresolved = true;
    const creation = deferred<unknown>();
    registerSessionImpl = () => creation.promise;
    mount();
    act(() => capturedSetSearchParams?.(new URLSearchParams("view=chat")));
    act(() => latest.setInput("first turn"));
    let send: Promise<unknown> | undefined;
    act(() => {
      if (entry === "send") send = latest.handleSend();
      else if (entry === "attachment") latest.handleAddAttachments([], "picker");
      else latest.setContextPrompts(["prompt"]);
    });
    await tick();
    expect(registerSessionCalls).toHaveLength(1);
    const sid = latest.sessionId!;
    expect(registerSessionCalls[0]).toMatchObject({ createSessionRequest: { session_id: sid } });
    expect(renderedSearchParams.get("session")).toBe(sid);
    await act(async () => {
      creation.resolve({});
      await capturedFlushPendingWrites?.(sid);
      await send;
    });
    expect(renderedSearchParams.get("session")).toBe(sid);
    expect(renderedSearchParams.get("view")).toBe("chat");
  });

  it("can start a conversation from an empty session parameter", async () => {
    mount();
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=")));
    act(() => latest.setInput("first turn"));
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).toHaveBeenCalledOnce();
    expect(renderedSearchParams.get("session")).toBeTruthy();
  });

  it("keeps the effective first-turn identity when preparation precedes router binding", async () => {
    sessionQueryUnresolved = true;
    mount();
    act(() => latest.setInput("first draft"));
    postponeNavigation = true;
    sendMock.mockImplementationOnce(async (_text, sid) => {
      expect(capturedIsTurnCurrent?.(sid as string)).toBe(true);
      capturedOnTurnStarted?.();
      return true;
    });
    await act(async () => {
      await latest.handleSend();
    });
    expect(latest.sessionId).toBeNull();
    expect(renderedSearchParams.has("session")).toBe(false);
    expect(latest.input).toBe("");
    act(() => commitNavigation?.());
    expect(registerSessionCalls[0]).toMatchObject({
      createSessionRequest: { session_id: renderedSearchParams.get("session") },
    });
    expect(latest.executionDisabled).toBe(false);
    expect(sendMock).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "revokes a pending first send on navigation, including return to its sid (%s)",
    async (returnToOrigin) => {
      sessionQueryUnresolved = true;
      mount();
      act(() => latest.setInput("first draft"));
      const create = deferred<unknown>();
      registerSessionImpl = () => create.promise;
      const first = latest.handleSend();
      await tick();
      const sid = latest.sessionId!;
      sessionQueryUnresolved = false;
      act(() => capturedSetSearchParams?.(new URLSearchParams("session=other")));
      if (returnToOrigin) act(() => capturedSetSearchParams?.(new URLSearchParams(`session=${sid}`)));
      act(() => capturedOnAwaitingHuman?.(awaitingHumanEvent));
      const question = latest.pendingHitl;
      await act(async () => {
        create.resolve({});
        await first;
      });
      expect(sendMock).not.toHaveBeenCalled();
      expect(latest.pendingHitl).toBe(question);
    },
  );

  it("revokes a deferred draft handoff when starting another new conversation", async () => {
    sessionQueryUnresolved = true;
    mount();
    act(() => latest.setInput("first draft"));
    postponeNavigation = true;
    const create = deferred<unknown>();
    registerSessionImpl = () => create.promise;
    const first = latest.handleSend();
    await tick();
    act(() => latest.startNewConversation());
    await act(async () => {
      create.resolve({});
      await first;
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(latest.sessionId).toBeNull();
    expect(latest.input).toBe("");
  });

  it("does not start a first turn when session creation finishes after unmount", async () => {
    sessionQueryUnresolved = true;
    mount();
    act(() => latest.setInput("first draft"));
    const create = deferred<unknown>();
    registerSessionImpl = () => create.promise;
    const first = latest.handleSend();
    await tick();
    act(() => root.unmount());
    await act(async () => {
      create.resolve({});
      await first;
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("accepts an exact-limit Unicode draft", async () => {
    chatSseMaxChatInputChars = 5;
    mount();

    act(() => {
      latest.setInput("🙂🙂🙂🙂🙂");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });

    expect(latest.inputTooLong).toBe(false);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("keeps the ask_user choice for a first send before controls load (%s)", async (askUser) => {
    composerValue.askUser = askUser;
    mount();
    act(() => {
      latest.setInput("first question");
    });
    rerender();

    await act(async () => {
      await latest.handleSend();
    });

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][2]).toMatchObject({ ask_user: askUser });
  });

  it("sends the conversation's model choice and an explicit reasoning value while the row is shown", async () => {
    composerValue.chatProfileId = "chat.large";
    composerValue.reasoning = false;
    chatSseChatControls = [{ capability_id: "platform", widget: "reasoning_toggle", params: {} }];
    hostEffectiveModel = {
      capability_id: "model__mistral__small",
      selectable_models: [
        { profile_id: "chat.small", capability_id: "model__mistral__small", name: "small", reasoning_enabled: true },
        { profile_id: "chat.large", capability_id: "model__mistral__large", name: "large", reasoning_enabled: true },
      ],
    } as EffectiveChatModel;
    mount();
    act(() => latest.setInput("question"));
    rerender();

    await act(async () => {
      await latest.handleSend();
    });

    expect(sendMock.mock.calls[0][2]).toMatchObject({ chat_profile_id: "chat.large", reasoning: false });
  });

  it("sends only this turn's ready attachments", async () => {
    chatAttachmentsValue.attachments = [
      { id: "a-1", name: "brief.pdf", mime: "application/pdf", status: "ready", size: 1, isImage: false, taskIds: [] },
      { id: "a-2", name: "photo.png", mime: "image/png", status: "ready", size: 1, isImage: true, taskIds: [] },
      { id: "a-3", name: "broken.txt", mime: "text/plain", status: "error", size: 1, isImage: false, taskIds: [] },
    ];
    try {
      mount();
      act(() => latest.setInput("question"));
      rerender();

      await act(async () => {
        await latest.handleSend();
      });

      expect(sendMock.mock.calls[0][2]).toMatchObject({
        attachments: [
          { attachment_id: "a-1", name: "brief.pdf", mime: "application/pdf" },
          { attachment_id: "a-2", name: "photo.png", mime: "image/png" },
        ],
      });
    } finally {
      chatAttachmentsValue.attachments = [];
      chatAttachmentsValue.persistedAttachments = [];
    }
  });

  it("sends nothing for ready attachments without text: the runtime needs an input", async () => {
    chatAttachmentsValue.attachments = [
      { id: "a-1", name: "brief.pdf", mime: "application/pdf", status: "ready", size: 1, isImage: false, taskIds: [] },
    ];
    try {
      mount();
      await act(async () => {
        await latest.handleSend();
      });
      expect(sendMock).not.toHaveBeenCalled();
    } finally {
      chatAttachmentsValue.attachments = [];
    }
  });

  it("marks a turn without files with an empty attachment list", async () => {
    mount();
    act(() => latest.setInput("question"));
    rerender();

    await act(async () => {
      await latest.handleSend();
    });

    expect(sendMock.mock.calls[0][2]).toMatchObject({ attachments: [] });
  });

  it("sends no reasoning value when the chosen model cannot reason, and no choice when none is made", async () => {
    chatSseChatControls = [{ capability_id: "platform", widget: "reasoning_toggle", params: {} }];
    hostEffectiveModel = {
      capability_id: "model__mistral__large",
      selectable_models: [
        { profile_id: "chat.large", capability_id: "model__mistral__large", name: "large", reasoning_enabled: false },
      ],
    } as EffectiveChatModel;
    mount();
    act(() => latest.setInput("question"));
    rerender();

    await act(async () => {
      await latest.handleSend();
    });

    const context = sendMock.mock.calls[0][2] as Record<string, unknown>;
    expect("reasoning" in context).toBe(false);
    expect("chat_profile_id" in context).toBe(false);
  });

  // #2369: a brand-new conversation's composer settings live only in memory —
  // there is no session id to key sessionStorage on until handleSend mints
  // one. So the mint must both hand that id to the composer (making the pick
  // durable) and NOT trigger the sessionId-change reset(), which would rebuild
  // the composer from that session's still-empty storage and revert the pick.
  // Both halves are this hook's job and invisible from useComposerSettings'
  // own tests, which can only simulate the bind.
  it("hands a handleSend-minted session id to the composer instead of resetting it", async () => {
    mount();
    act(() => {
      latest.setInput("first question");
    });
    rerender();
    // The mount itself legitimately resets (entering a session, here the empty
    // one) — only what the send adds on top is under test.
    const resetsBeforeSend = composerResetMock.mock.calls.length;

    await act(async () => {
      await latest.handleSend();
    });
    rerender();

    const sid = (registerSessionCalls[0] as { createSessionRequest: { session_id: string } }).createSessionRequest
      .session_id;
    expect(composerBindSessionMock).toHaveBeenCalledWith(sid);
    expect(composerResetMock.mock.calls.length).toBe(resetsBeforeSend);
  });

  // A command turn sends the prompt's body, and the composer may hold only the
  // partial query Enter matched — neither is the session's name.
  it("titles a command-launched session from what was run", async () => {
    mount();
    // What `Enter` matched on: the user never finished typing the command.
    act(() => {
      latest.setInput("/ro");
    });
    rerender();

    await act(async () => {
      await latest.runCommand({
        text: "Liste la racine :\n\n33 lignes",
        command: {
          command: "root-ls",
          appended_text: "33 lignes",
          prompt_id: "p-1",
          prompt_name: "Lister la racine",
        },
      });
    });

    const created = registerSessionCalls[0] as { createSessionRequest: { title: string } };
    expect(created.createSessionRequest.title).toBe("Lister la racine — 33 lignes");
    // The prompt's body is what actually goes on the wire.
    expect(sendMock.mock.calls[0][0]).toBe("Liste la racine :\n\n33 lignes");
  });

  it("falls back to the command itself when the prompt has no name to show", async () => {
    mount();
    act(() => {
      latest.setInput("/ro");
    });
    rerender();

    await act(async () => {
      await latest.runCommand({
        text: "Liste la racine :",
        command: { command: "root-ls", prompt_id: "p-1" },
      });
    });

    const created = registerSessionCalls[0] as { createSessionRequest: { title: string } };
    expect(created.createSessionRequest.title).toBe("/root-ls");
  });

  it("refuses a command whose assembled text is over the limit, without a round trip", async () => {
    chatSseMaxChatInputChars = 20;
    mount();
    act(() => {
      latest.setInput("/summary");
    });
    rerender();

    await act(async () => {
      await latest.runCommand({
        text: "x".repeat(21),
        command: { command: "summary", prompt_id: "p-1" },
      });
    });

    expect(sendMock).not.toHaveBeenCalled();
    expect(registerSessionCalls).toHaveLength(0);
    expect(showErrorMock).toHaveBeenCalledTimes(1);
  });

  it("measures the assembled text of a turn with several prompt commands, not the typed line", async () => {
    chatSseMaxChatInputChars = 40;
    mount();
    const draft = "/summary and /tone";
    act(() => {
      latest.setInput(draft);
    });
    rerender();
    const run = assemblePromptTurn(draft, [
      { command: "summary", promptId: "p-1", promptName: "Summary", from: 0, to: 8, text: "x".repeat(20) },
      { command: "tone", promptId: "p-2", promptName: "Tone", from: 13, to: 18, text: "y".repeat(20) },
    ]);
    expect(draft.length).toBeLessThan(40);
    expect(run.text.length).toBeGreaterThan(40);

    await act(async () => {
      await latest.runCommand(run);
    });

    expect(sendMock).not.toHaveBeenCalled();
    expect(registerSessionCalls).toHaveLength(0);
    expect(showErrorMock).toHaveBeenCalledTimes(1);
  });

  it("titles a session started with several prompt commands from the first one and the user's own text", async () => {
    mount();
    const draft = "/summary /tone the Q3 report";
    act(() => {
      latest.setInput(draft);
    });
    rerender();

    await act(async () => {
      await latest.runCommand(
        assemblePromptTurn(draft, [
          { command: "summary", promptId: "p-1", promptName: "Weekly review", from: 0, to: 8, text: "Summarise." },
          { command: "tone", promptId: "p-2", promptName: "Formal", from: 9, to: 14, text: "Be formal." },
        ]),
      );
    });

    const created = registerSessionCalls[0] as { createSessionRequest: { title: string } };
    expect(created.createSessionRequest.title).toBe("Weekly review — the Q3 report");
    expect(sendMock.mock.calls[0][0]).toBe("Summarise.\n\nBe formal.\n\nthe Q3 report");
  });

  it("restores the complete ordinary draft after a backend length rejection", async () => {
    mount();
    const draft = "  full draft 🙂  ";

    act(() => {
      latest.setInput(draft);
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });
    act(() => capturedOnTurnStarted?.());
    rerender();
    expect(latest.input).toBe("");

    const sentSessionId = sendMock.mock.calls[0][1] as string;
    expect(capturedIsTurnCurrent?.(sentSessionId)).toBe(true);
    expect(capturedIsTurnCurrent?.("another-session")).toBe(false);
    act(() => capturedOnTurnRejected?.(draft.trim(), "another-session"));
    rerender();
    expect(latest.input).toBe("");

    act(() => capturedOnTurnRejected?.(draft.trim(), sentSessionId));
    rerender();
    expect(latest.input).toBe(draft);
  });

  it("selecting a context prompt persists it and a send proceeds", async () => {
    mount();

    act(() => {
      latest.setContextPrompts(["p1"]);
    });
    expect(latest.contextPromptIds).toEqual(["p1"]);
    await flush(latest.sessionId);

    expect(registerSessionCalls).toHaveLength(1);
    expect(patchSessionCalls).toHaveLength(1);
    expect(notifyApiErrorMock).not.toHaveBeenCalled();

    act(() => {
      latest.setInput("hello");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });

    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("deselecting a context prompt persists the empty selection", async () => {
    mount();
    act(() => {
      latest.setContextPrompts(["p1"]);
    });
    await flush(latest.sessionId);
    expect(latest.contextPromptIds).toEqual(["p1"]);

    act(() => {
      latest.setContextPrompts([]);
    });
    expect(latest.contextPromptIds).toEqual([]);
    await flush(latest.sessionId);

    expect(notifyApiErrorMock).not.toHaveBeenCalled();
  });

  it("rolls back the selection and surfaces a toast when the PATCH fails", async () => {
    mount();
    act(() => {
      latest.setContextPrompts(["p1"]);
    });
    await flush(latest.sessionId);
    expect(latest.contextPromptIds).toEqual(["p1"]);

    patchSessionImpl = async () => {
      throw new Error("network down");
    };

    act(() => {
      latest.setContextPrompts(["p1", "p2"]);
    });
    // Optimistic value shown immediately.
    expect(latest.contextPromptIds).toEqual(["p1", "p2"]);

    await flush(latest.sessionId);
    rerender();

    expect(latest.contextPromptIds).toEqual(["p1"]); // rolled back
    expect(notifyApiErrorMock).toHaveBeenCalledTimes(1);
  });

  it("blocks send while a context-prompt PATCH is still failing, then allows a clean retry with no duplicate send", async () => {
    sessionData = { context_prompt_ids: [] };
    mount();

    patchSessionImpl = async () => {
      throw new Error("save failed");
    };

    act(() => {
      latest.setContextPrompts(["p1"]);
    });
    act(() => {
      latest.setInput("hello");
    });
    rerender();

    await act(async () => {
      await latest.handleSend();
    });

    expect(sendMock).not.toHaveBeenCalled();
    rerender();
    expect(latest.contextPromptIds).toEqual([]); // rolled back, not left showing "p1"
    expect(latest.input).toBe("hello"); // preserved for retry

    // Explicit retry: this time the PATCH succeeds, and the message is sent
    // exactly once — no duplicate from the earlier blocked attempt.
    patchSessionImpl = async () => ({});
    act(() => {
      latest.setContextPrompts(["p1"]);
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });

    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("blocks send when session creation fails, with no send and the message preserved", async () => {
    mount();
    registerSessionImpl = async () => {
      throw new Error("could not create session");
    };
    act(() => {
      latest.setInput("first message");
    });
    rerender();

    await act(async () => {
      await latest.handleSend();
    });

    expect(sendMock).not.toHaveBeenCalled();
    expect(notifyApiErrorMock).toHaveBeenCalledTimes(1);
    rerender();
    expect(latest.input).toBe("first message"); // not cleared — retry keeps the text
  });

  it("retries session creation for the same bound sid after a prior failure, without double-sending", async () => {
    mount();
    sessionQueryUnresolved = true;
    registerSessionImpl = async () => {
      throw new Error("transient failure");
    };
    act(() => {
      latest.setInput("hello");
    });
    rerender();

    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(registerSessionCalls).toHaveLength(1);

    // Retry: the sid stayed bound to the URL from the failed attempt above —
    // creation must fire again for that same sid, not be silently skipped.
    registerSessionImpl = async () => ({});
    rerender();
    await act(async () => {
      await latest.handleSend();
    });

    expect(registerSessionCalls).toHaveLength(2);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("two concurrently-failing new sessions can each be retried independently", async () => {
    // Regression test: sessionCreateFailedIdRef used to be a single scalar
    // shared across ALL sessions — session B's failure silently overwrote
    // session A's, so returning to A skipped retrying its creation
    // (needsCreate false) while A's write tail stayed permanently failed,
    // making it unsendable forever. Fixed by keying it per sid, like
    // writeTailsRef.
    mount();
    sessionQueryUnresolved = true;
    registerSessionImpl = async () => {
      throw new Error("transient failure");
    };

    // Session A: creation fails.
    act(() => {
      latest.setInput("message for A");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).not.toHaveBeenCalled();
    const sidA = latest.sessionId;
    expect(sidA).not.toBeNull();
    expect(registerSessionCalls).toHaveLength(1);

    // Navigate away and start session B — its creation ALSO fails, while the
    // impl is still throwing.
    act(() => {
      latest.startNewConversation();
    });
    expect(latest.sessionId).toBeNull();
    expect(registerSessionCalls).toHaveLength(1);

    act(() => {
      latest.setInput("message for B");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).not.toHaveBeenCalled();
    const sidB = latest.sessionId;
    expect(sidB).not.toBeNull();
    expect(sidB).not.toBe(sidA);
    expect(registerSessionCalls).toHaveLength(2);

    // The transient failure has cleared — creation succeeds going forward.
    registerSessionImpl = async () => ({});

    // Navigate directly back to session A (e.g. clicking it in a sidebar) —
    // not via startNewConversation, which would mint an unrelated third sid.
    act(() => {
      capturedSetSearchParams?.(new URLSearchParams({ session: sidA! }));
    });
    rerender();
    expect(latest.sessionId).toBe(sidA);

    act(() => {
      latest.setInput("retry for A");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });

    // A's earlier failure must still be remembered independently of B's:
    // creation is retried (a 3rd registerSession call, for sid A again), and
    // the retried send actually goes through.
    expect(registerSessionCalls).toHaveLength(3);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("rehydrates the persisted context-prompt selection on reload", async () => {
    sessionData = undefined;
    mount();
    expect(latest.contextPromptIds).toEqual([]);

    act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));

    // Simulate a reload: the session query now resolves with the
    // previously-saved selection.
    sessionData = { context_prompt_ids: ["p1", "p2"] };
    rerender();

    expect(latest.contextPromptIds).toEqual(["p1", "p2"]);
  });

  it("échec de préparation: onTurnStarted clears input and ready attachments only once actually invoked", async () => {
    mount();
    act(() => {
      latest.setInput("typed text");
    });
    rerender();
    expect(latest.input).toBe("typed text");

    // Simulates useChatSse aborting BEFORE the turn starts (flush or
    // prepare-execution failure) — onTurnStarted is simply never called;
    // nothing here should have touched input or attachments.
    expect(chatAttachmentsValue.clearReadyAttachments).not.toHaveBeenCalled();
    expect(latest.input).toBe("typed text");

    // Only once the turn genuinely starts does the composer clear.
    act(() => {
      capturedOnTurnStarted?.();
    });
    rerender();

    expect(latest.input).toBe("");
    expect(chatAttachmentsValue.clearReadyAttachments).toHaveBeenCalledTimes(1);
  });

  it("serializes two rapid context-prompt selections — the second PATCH is not sent before the first settles", async () => {
    sessionData = { context_prompt_ids: [] };
    mount();
    // Establish a bound, already-created session first — this test is about
    // PATCH-to-PATCH ordering specifically, not the creation-then-PATCH
    // chaining already covered elsewhere.
    act(() => {
      latest.setContextPrompts([]);
    });
    await flush(latest.sessionId);
    patchSessionCalls.length = 0;

    const first = deferred<unknown>();
    patchSessionImpl = () => first.promise;

    act(() => {
      latest.setContextPrompts(["A"]);
    });
    await tick();
    const sid = latest.sessionId;
    expect(patchSessionCalls).toHaveLength(1);

    patchSessionImpl = async () => ({});
    act(() => {
      latest.setContextPrompts(["A", "B"]);
    });
    await tick();
    // Queued behind the still-pending first PATCH — not dispatched yet.
    expect(patchSessionCalls).toHaveLength(1);

    const flushPromise = flush(sid);
    first.resolve({});
    await flushPromise;

    expect(patchSessionCalls).toHaveLength(2);
    expect(latest.contextPromptIds).toEqual(["A", "B"]);
  });

  it("succès A puis succès B: UI and server end up with B", async () => {
    sessionData = { context_prompt_ids: [] };
    mount();

    act(() => {
      latest.setContextPrompts(["A"]);
    });
    await flush(latest.sessionId);
    act(() => {
      latest.setContextPrompts(["B"]);
    });
    await flush(latest.sessionId);

    expect(latest.contextPromptIds).toEqual(["B"]);
    expect(patchSessionCalls).toHaveLength(2);
    expect(notifyApiErrorMock).not.toHaveBeenCalled();
  });

  it("échec A puis succès B: B's success is not undone by A's later-observed (but stale) failure", async () => {
    sessionData = { context_prompt_ids: ["base"] };
    mount();
    act(() => {
      latest.setContextPrompts(["base"]);
    });
    await flush(latest.sessionId);
    patchSessionCalls.length = 0;

    const a = deferred<unknown>();
    patchSessionImpl = () => a.promise;
    act(() => {
      latest.setContextPrompts(["A"]);
    });
    await tick();
    const sid = latest.sessionId;
    expect(patchSessionCalls).toHaveLength(1);

    patchSessionImpl = async () => ({});
    act(() => {
      latest.setContextPrompts(["B"]);
    });
    await tick();
    expect(patchSessionCalls).toHaveLength(1); // B queued behind A

    const flushPromise = flush(sid);
    a.reject(new Error("A failed"));
    await flushPromise;
    rerender();

    expect(patchSessionCalls).toHaveLength(2); // B's write fired once A settled
    expect(latest.contextPromptIds).toEqual(["B"]); // never reverted to "base"
    // A's failure is stale by the time it resolves (B already superseded it):
    // no rollback, no toast for a selection the user has already moved past.
    expect(notifyApiErrorMock).not.toHaveBeenCalled();
  });

  it("succès A puis échec B: rolls back to A, not to whatever preceded A", async () => {
    sessionData = { context_prompt_ids: ["base"] };
    mount();

    act(() => {
      latest.setContextPrompts(["A"]);
    });
    await flush(latest.sessionId);
    expect(latest.contextPromptIds).toEqual(["A"]);

    patchSessionImpl = async () => {
      throw new Error("B failed");
    };
    act(() => {
      latest.setContextPrompts(["B"]);
    });
    expect(latest.contextPromptIds).toEqual(["B"]); // optimistic
    await flush(latest.sessionId);
    rerender();

    expect(latest.contextPromptIds).toEqual(["A"]); // rolled back to A, not "base"
    expect(notifyApiErrorMock).toHaveBeenCalledTimes(1);
  });

  it("flushSessionWrites waits for a write enqueued while it is already awaiting (stability loop)", async () => {
    sessionData = { context_prompt_ids: [] };
    mount();
    act(() => {
      latest.setContextPrompts([]);
    });
    await flush(latest.sessionId);
    patchSessionCalls.length = 0;

    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const impls = [() => first.promise, () => second.promise];
    patchSessionImpl = () => impls.shift()!();

    act(() => {
      latest.setContextPrompts(["A"]);
    });
    await tick();
    const sid = latest.sessionId;
    expect(patchSessionCalls).toHaveLength(1);

    let flushResolvedTo: boolean | "pending" = "pending";
    const flushPromise = capturedFlushPendingWrites!(sid).then((ok) => {
      flushResolvedTo = ok;
      return ok;
    });

    // A second write for the SAME session is enqueued while the flush above
    // is still awaiting the first, unsettled one.
    act(() => {
      latest.setContextPrompts(["A", "B"]);
    });
    await tick();
    expect(patchSessionCalls).toHaveLength(1); // B queued, not dispatched yet

    // Settle A: B's network call fires next, but the flush must not resolve
    // yet — it has to notice and wait for B too.
    await act(async () => {
      first.resolve({});
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(patchSessionCalls).toHaveLength(2);
    expect(flushResolvedTo).toBe("pending");

    // Only once B also settles does the flush resolve.
    await act(async () => {
      second.resolve({});
      await flushPromise;
    });
    expect(flushResolvedTo).toBe(true);
  });

  it("handleSend never calls send() until the write queue is fully stable, even if a write is added mid-flush", async () => {
    sessionData = { context_prompt_ids: [] };
    mount();
    act(() => {
      latest.setContextPrompts([]);
    });
    await flush(latest.sessionId);

    const first = deferred<unknown>();
    patchSessionImpl = () => first.promise;
    act(() => {
      latest.setContextPrompts(["A"]);
    });
    act(() => {
      latest.setInput("hello");
    });
    rerender();

    // Deliberately NOT wrapped in `act()`: with the session already
    // established above, `handleSend()` performs no synchronous state
    // update before its own first `await` (it goes straight into awaiting
    // the flush), so there is nothing here for `act()` to batch. Keeping an
    // async `act()` scope open (unawaited) while other `act()` calls run
    // below is an unsupported, overlapping-scope pattern that was observed
    // to corrupt React's act tracking badly enough to leak state into a
    // LATER, unrelated test.
    const handleSendPromise = latest.handleSend();

    const second = deferred<unknown>();
    await act(async () => {
      patchSessionImpl = () => second.promise;
      latest.setContextPrompts(["A", "B"]);
      await Promise.resolve();
    });
    expect(sendMock).not.toHaveBeenCalled();

    await act(async () => {
      first.resolve({});
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sendMock).not.toHaveBeenCalled(); // still waiting on B

    await act(async () => {
      second.resolve({});
      await handleSendPromise;
    });

    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("does not accept a file after a send takes ownership of the composer", async () => {
    chatAttachmentsValue.attachments = [
      {
        id: "existing",
        name: "existing.pdf",
        mime: "application/pdf",
        status: "ready",
        size: 1,
        isImage: false,
        taskIds: [],
      },
    ];
    try {
      mount();
      bindSession("session-1");
      const pendingWrite = deferred<unknown>();
      patchSessionImpl = () => pendingWrite.promise;
      act(() => latest.setContextPrompts(["A"]));
      await tick();
      act(() => latest.setInput("question"));
      rerender();

      const sendPromise = latest.handleSend();
      act(() => latest.handleAddAttachments([new File(["x"], "late.pdf")], "drop"));
      expect(chatAttachmentsValue.addFiles).not.toHaveBeenCalled();
      act(() => latest.removeAttachment("existing"));
      expect(chatAttachmentsValue.removeAttachment).not.toHaveBeenCalled();

      await act(async () => {
        pendingWrite.resolve({});
        await sendPromise;
      });
      act(() => latest.handleAddAttachments([new File(["x"], "next.pdf")], "drop"));
      expect(chatAttachmentsValue.addFiles).toHaveBeenCalledTimes(1);
    } finally {
      chatAttachmentsValue.attachments = [];
    }
  });

  it("keeps composer ownership when a second send arrives during transport preflight", async () => {
    const pendingSend = deferred<boolean>();
    sendMock.mockImplementationOnce(() => pendingSend.promise);
    mount();
    bindSession("session-1");
    act(() => latest.setInput("question"));
    const firstSend = latest.handleSend();
    await tick();
    expect(sendMock).toHaveBeenCalledTimes(1);

    await latest.handleSend();
    expect(sendMock).toHaveBeenCalledTimes(1);
    act(() => latest.handleAddAttachments([new File(["x"], "late.pdf")], "drop"));
    expect(chatAttachmentsValue.addFiles).not.toHaveBeenCalled();

    await act(async () => {
      pendingSend.resolve(true);
      await firstSend;
    });
    act(() => latest.handleAddAttachments([new File(["x"], "next.pdf")], "drop"));
    expect(chatAttachmentsValue.addFiles).toHaveBeenCalledTimes(1);
  });

  it("does not let a failed session-creation from a previous session contaminate a newly navigated-to session", async () => {
    mount();
    registerSessionImpl = async () => {
      throw new Error("create failed for session A");
    };
    act(() => {
      latest.setInput("first");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).not.toHaveBeenCalled();
    const sidA = latest.sessionId;
    expect(sidA).not.toBeNull();

    // Navigate away — this unbinds the session id (e.g. "New conversation").
    act(() => {
      latest.startNewConversation();
    });
    expect(latest.sessionId).toBeNull();

    // A brand-new session is created for the new conversation (a different
    // sid) and this time creation succeeds — it must not be blocked or
    // affected by session A's earlier rejected write tail.
    registerSessionImpl = async () => ({});
    act(() => {
      latest.setInput("second");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });

    const sidB = latest.sessionId;
    expect(sidB).not.toBeNull();
    expect(sidB).not.toBe(sidA);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("PATCH A pending, navigation to B, then A fails → B's UI is unaffected", async () => {
    mount();

    // Establish session A with a deliberately still-pending PATCH.
    const aPatch = deferred<unknown>();
    patchSessionImpl = () => aPatch.promise;
    act(() => {
      latest.setContextPrompts(["pA"]);
    });
    const sidA = latest.sessionId;
    expect(sidA).not.toBeNull();
    // Let A's own PATCH action actually fire (consuming `aPatch.promise`)
    // BEFORE the mock impl is reassigned for session B below — otherwise
    // A's write ends up using B's (later) impl instead, and `aPatch.promise`
    // is never actually consumed by anything.
    await tick();
    await tick();
    expect(patchSessionCalls).toHaveLength(1);

    // Navigate away — a genuine "enter a new session" transition (not a
    // handleSend-driven bind), so the reset effect runs normally.
    act(() => {
      latest.startNewConversation();
    });
    expect(latest.sessionId).toBeNull();

    // Session B gets its own successful selection.
    patchSessionImpl = async () => ({});
    act(() => {
      latest.setContextPrompts(["pB"]);
    });
    const sidB = latest.sessionId;
    expect(sidB).not.toBeNull();
    expect(sidB).not.toBe(sidA);
    await flush(sidB);
    expect(latest.contextPromptIds).toEqual(["pB"]);

    // A's long-pending PATCH finally fails, well after the user moved on.
    aPatch.reject(new Error("A failed after navigation"));
    await flush(sidA);

    // B's UI must be completely unaffected: no rollback to A's value, no
    // toast shown in B's context for a session the user no longer sees.
    expect(latest.contextPromptIds).toEqual(["pB"]);
    expect(notifyApiErrorMock).not.toHaveBeenCalled();
  });

  it("PATCH A pending, navigation to B, then A succeeds → B's confirmation is unaffected", async () => {
    mount();

    const aPatch = deferred<unknown>();
    patchSessionImpl = () => aPatch.promise;
    act(() => {
      latest.setContextPrompts(["pA"]);
    });
    const sidA = latest.sessionId;
    // Let A's own PATCH action actually fire before the mock impl is
    // reassigned for session B below — see the sibling test above.
    await tick();
    await tick();
    expect(patchSessionCalls).toHaveLength(1);

    act(() => {
      latest.startNewConversation();
    });

    patchSessionImpl = async () => ({});
    act(() => {
      latest.setContextPrompts(["pB"]);
    });
    const sidB = latest.sessionId;
    await flush(sidB);
    expect(latest.contextPromptIds).toEqual(["pB"]);

    // A's long-pending PATCH finally succeeds — after the user already
    // moved on to B. A's own write completing normally server-side must not
    // leak into B's UI.
    aPatch.resolve({});
    await flush(sidA);

    expect(latest.contextPromptIds).toEqual(["pB"]);
    expect(notifyApiErrorMock).not.toHaveBeenCalled();
  });

  it("an optimistic selection survives a stale sessionData snapshot arriving afterward", async () => {
    sessionData = undefined;
    mount();

    // Bind a session with no local mutation yet, so initial rehydration applies.
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));
    const sid = latest.sessionId;
    expect(sid).not.toBeNull();

    sessionData = { context_prompt_ids: ["old"] };
    rerender();
    expect(latest.contextPromptIds).toEqual(["old"]);

    // A local mutation, with its PATCH deliberately left pending.
    const pending = deferred<unknown>();
    patchSessionImpl = () => pending.promise;
    act(() => {
      latest.setContextPrompts(["new"]);
    });
    expect(latest.contextPromptIds).toEqual(["new"]);

    // A stale sessionData snapshot (a slow initial fetch, or a refetch that
    // started before the local mutation) resolves now, AFTER the local
    // mutation was already made.
    sessionData = { context_prompt_ids: ["old"] };
    rerender();

    // The optimistic (still-pending) local selection must survive — never
    // silently replaced by the older server snapshot.
    expect(latest.contextPromptIds).toEqual(["new"]);

    pending.resolve({});
    await flush(sid);
    expect(latest.contextPromptIds).toEqual(["new"]);
  });

  it("navigating to a genuinely new session re-enables normal rehydration", async () => {
    mount();

    // Session A: a local mutation happens, disabling further rehydration for A.
    act(() => {
      latest.setContextPrompts(["pA"]);
    });
    await flush(latest.sessionId);

    // Navigate to a new session B — a real transition, not a handleSend bind.
    act(() => {
      latest.startNewConversation();
    });
    expect(latest.contextPromptIds).toEqual([]);

    act(() => {
      latest.handleAddAttachments([], "picker");
    });
    await flush(latest.sessionId);
    const sidB = latest.sessionId;
    expect(sidB).not.toBeNull();

    // B has no local mutation yet — a fresh server snapshot for B must apply
    // normally, exactly like a first-time session entry.
    sessionData = { context_prompt_ids: ["pB-from-server"] };
    rerender();
    expect(latest.contextPromptIds).toEqual(["pB-from-server"]);
  });

  it("does not attribute session A's reused (stale) sessionData to session B while B's query is still resolving", async () => {
    // Regression test: RTK Query's `data` deliberately reuses the last
    // resolved result across an arg change (here, a session switch) while
    // the new args' request is still in flight — `sessionDataIsStaleForCurrentArgs`
    // models exactly that. The fix reads `currentData` instead, which stays
    // undefined until the result genuinely belongs to the new session.
    mount();

    // Bind and enter session A.
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));
    const sidA = latest.sessionId;
    expect(sidA).not.toBeNull();

    // A's server snapshot resolves normally.
    sessionData = { context_prompt_ids: ["pA-from-server"] };
    rerender();
    expect(latest.contextPromptIds).toEqual(["pA-from-server"]);

    // Navigate to a new session B — a real transition, not a handleSend bind.
    act(() => {
      latest.startNewConversation();
    });
    expect(latest.contextPromptIds).toEqual([]);

    // B's own query hasn't resolved yet — set this BEFORE the render where
    // sessionId actually flips to B, so the race is captured at the exact
    // render where they first interact: `data` still reflects A's payload
    // (the real-world RTK Query behavior), but `currentData` correctly does
    // not.
    sessionDataIsStaleForCurrentArgs = true;
    act(() => {
      latest.handleAddAttachments([], "picker");
    });
    await flush(latest.sessionId);
    const sidB = latest.sessionId;
    expect(sidB).not.toBeNull();
    expect(sidB).not.toBe(sidA);
    // Must NOT inherit A's prompts under B's session id.
    expect(latest.contextPromptIds).toEqual([]);

    // B's real snapshot finally arrives.
    sessionDataIsStaleForCurrentArgs = false;
    sessionData = { context_prompt_ids: ["pB-from-server"] };
    rerender();
    expect(latest.contextPromptIds).toEqual(["pB-from-server"]);
  });

  it("handleSend() called twice while session creation is suspended: one sid, one creation, one bind, one send", async () => {
    mount();
    const create = deferred<unknown>();
    registerSessionImpl = () => create.promise;
    act(() => {
      latest.setInput("hello");
    });
    rerender();

    // Two rapid handleSend() calls, back to back, before the first has any
    // chance to resolve its own await — mirrors a double Enter. Deliberately
    // NOT each wrapped in their own act(): keeping an async act() scope open
    // while a second, separate act() call runs before the first is awaited
    // is an unsupported, overlapping-scope pattern (see the note on this
    // elsewhere in this file and in useChatSse.test.tsx).
    const first = latest.handleSend();
    const second = latest.handleSend();

    await act(async () => {
      create.resolve({});
      await Promise.all([first, second]);
    });

    // The second call was dropped outright by handleSend's own reentrancy
    // guard, acquired synchronously before flushSessionWrites is ever
    // awaited — it never generated its own session id, never called
    // bindSessionId, and never created a session row of its own.
    expect(registerSessionCalls).toHaveLength(1);
    expect(sendMock).toHaveBeenCalledTimes(1);
    rerender();
    expect(latest.sessionId).not.toBeNull();
  });

  it("leaving a session snapshots the displayed thread into the session-history cache (#2239)", async () => {
    mount();
    // Bind session A without a send (attachment-drop path).
    act(() => {
      latest.handleAddAttachments([], "picker");
    });
    rerender();
    const sidA = latest.sessionId;
    expect(sidA).not.toBeNull();

    // The thread as displayed at departure time — streamed live into
    // useChatSse's state, so no history fetch ever saw it. Only the
    // departure snapshot can fold it into the cache.
    const displayed = [{ id: "x:1", session_id: sidA }];
    chatSseMessages = displayed;
    rerender();

    act(() => {
      latest.startNewConversation();
    });

    // The exact displayed array was snapshotted under A's session id.
    expect(getCachedSessionHistory(sidA!)).toBe(displayed);
  });

  it("re-attaches the session's background turn when entering it", () => {
    mount();
    adoptBackgroundTurnMock.mockClear();
    bindSession("session-1");
    expect(adoptBackgroundTurnMock).toHaveBeenCalledWith("session-1");
  });

  it("only exposes the incoming fork's file cards, including on the first render after navigation", () => {
    const source = "fork-source";
    const target = "fork-target";
    const firstReply: ChatMessage = {
      session_id: source,
      exchange_id: "checkpoint",
      rank: 1,
      timestamp: "2026-12-01T10:00:00Z",
      role: "assistant",
      channel: "final",
      parts: [{ type: "text", text: "Draft ready" }],
      metadata: { ui_parts: [{ type: "writable_document", document_id: "source-draft" }] },
    };
    const laterReply: ChatMessage = {
      ...firstReply,
      exchange_id: "after-checkpoint",
      rank: 3,
      parts: [{ type: "text", text: "Presentation ready" }],
      metadata: { ui_parts: [{ type: "ppt_preview", preview_id: "after-checkpoint" }] },
    };
    const inheritedReply: ChatMessage = {
      ...firstReply,
      session_id: target,
      metadata: { ui_parts: [{ type: "writable_document", document_id: "target-draft" }] },
    };
    const fileCards = (chat: ReturnType<typeof useManagedChat>) =>
      chat.threadMessages.flatMap((message) => message.uiParts ?? []);

    mount();
    bindSession(source);
    chatSseMessages = [firstReply, laterReply];
    const incomingCards: ReturnType<typeof fileCards>[] = [];
    rerender(undefined, (chat) => {
      capture(chat);
      if (chat.sessionId === target) incomingCards.push(fileCards(chat));
    });
    expect(fileCards(latest)).toEqual([
      { type: "writable_document", document_id: "source-draft" },
      { type: "ppt_preview", preview_id: "after-checkpoint" },
    ]);

    chatSseResetMock.mockImplementation(() => {
      chatSseMessages = [];
    });
    replaceAllMessagesMock.mockImplementation((messages: ChatMessage[]) => {
      chatSseMessages = messages;
    });
    historyToLoad = { sessionId: target, messages: [inheritedReply] };
    bindSession(target);
    expect(incomingCards[0]).toEqual([]);
    rerender();
    expect(fileCards(latest)).toEqual([{ type: "writable_document", document_id: "target-draft" }]);
  });

  it.each(["current view", "query cache"])("forgets the history of a missing session confirmed by the %s", (source) => {
    mount();
    const displayed = [{ id: "previous-message" }];
    if (source === "current view") bindSession("erased");
    capturedOnBackgroundTurnSettled?.("erased", displayed);
    expect(getCachedSessionHistory("erased")).toBe(displayed);

    sessionQueryError = { status: 404 };
    sessionQueryUnresolved = source === "current view";
    chatSseMessages = displayed;
    bindSession("erased");
    expect(latest.sessionNotFound).toBe(true);
    expect(getCachedSessionHistory("erased")).toBeUndefined();

    sessionQueryUnresolved = true;
    bindSession("unknown");
    capturedOnBackgroundTurnSettled?.("erased", displayed);
    expect(getCachedSessionHistory("erased")).toBeUndefined();
    capturedOnBackgroundTurnSettled?.("unknown", displayed);
    expect(getCachedSessionHistory("unknown")).toBe(displayed);
  });

  it("caches the full thread of a background turn that ended", () => {
    mount();
    const finished = [{ id: "done" }];
    capturedOnBackgroundTurnSettled?.("session-9", finished);
    expect(getCachedSessionHistory("session-9")).toBe(finished);
  });

  it("evicts persisted history after a wrong-team lookup and can cache it again in the owning team", () => {
    const displayed = [{ id: "previous-message", session_id: "saved" }];
    mount();
    capturedOnBackgroundTurnSettled?.("saved", displayed);
    dropInMemorySessionHistoryForTests();

    sessionQueryUnresolved = true;
    sessionQueryError = { status: 404 };
    rerender("other-team");
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));
    expect(latest.sessionNotFound).toBe(true);
    expect(getCachedSessionHistory("saved")).toBeUndefined();
    act(() => capturedSetSearchParams?.(new URLSearchParams()));
    expect(getCachedSessionHistory("saved")).toBeUndefined();

    sessionQueryUnresolved = false;
    sessionQueryError = undefined;
    rerender("team-1");
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));
    expect(latest.executionDisabled).toBe(false);
    chatSseMessages = displayed;
    rerender();
    act(() => capturedSetSearchParams?.(new URLSearchParams()));
    expect(getCachedSessionHistory("saved")).toBe(displayed);
  });

  // handleHitlAnswer clears pendingHitl BEFORE awaiting the resume, so the
  // prompt disappears from the UI immediately. When the resume never reaches
  // the backend (token refusal, prepare-execution failure) the checkpoint is
  // still paused server-side with nobody able to answer it — the prompt has to
  // come back, or the turn is stranded until the session is abandoned.
  const awaitingHumanEvent = {
    type: "awaiting_human" as const,
    session_id: "session-1",
    exchange_id: "exch-1",
    payload: { interrupt_id: "interrupt-a" },
  };

  // A HITL prompt always belongs to the ACTIVE session in production, and the
  // restore guard enforces exactly that — so these tests bind the session
  // param before dispatching the event, as the real flow does.
  const bindSession = (sid: string) => {
    act(() => {
      capturedSetSearchParams?.((prev: URLSearchParams) => {
        const next = new URLSearchParams(prev);
        next.set("session", sid);
        return next;
      });
    });
    rerender();
  };

  const attachmentRow = (attachmentId: string) => ({
    attachmentId,
    name: `${attachmentId}.pdf`,
    mime: "application/pdf",
    summaryMd: "",
    createdAt: "2026-11-08T10:02:00Z",
  });
  const userTurnListing = (attachmentId: string) =>
    ({
      session_id: "session-1",
      exchange_id: "sent",
      rank: 0,
      timestamp: "2026-11-08T10:01:00Z",
      role: "user",
      channel: "final",
      parts: [{ type: "text", text: "question" }],
      metadata: { extras: { attachments: [{ attachment_id: attachmentId, name: `${attachmentId}.pdf` }] } },
    }) as ChatMessage;

  it("sends restored drafts with the next message, and lists them beside the sent files for the agent", async () => {
    chatAttachmentsValue.persistedAttachments = [attachmentRow("sent"), attachmentRow("draft")];
    chatSseMessages = [userTurnListing("sent")];
    try {
      mount();
      bindSession("session-1");
      act(() => latest.setInput("next question"));
      rerender();
      await act(async () => {
        await latest.handleSend();
      });
      const context = sendMock.mock.calls[0][2] as { attachments: unknown[]; attachments_markdown: string };
      expect(context.attachments).toEqual([{ attachment_id: "draft", name: "draft.pdf", mime: "application/pdf" }]);
      expect(context.attachments_markdown).toContain("sent.pdf");
      expect(context.attachments_markdown).toContain("draft.pdf");
    } finally {
      chatAttachmentsValue.persistedAttachments = [];
      chatSseMessages = [];
    }
  });

  it("treats every attachment as sent when the history could not load", () => {
    chatAttachmentsValue.persistedAttachments = [attachmentRow("sent")];
    sessionHistoryValue.isUnavailable = true;
    try {
      mount();
      bindSession("session-1");
      expect(latest.attachments).toEqual([]);
      expect(latest.persistedAttachments.map((attachment) => attachment.attachmentId)).toEqual(["sent"]);
    } finally {
      chatAttachmentsValue.persistedAttachments = [];
      sessionHistoryValue.isUnavailable = false;
    }
  });

  it("keeps a restored draft out of an active-turn text submission", async () => {
    chatAttachmentsValue.persistedAttachments = [attachmentRow("draft")];
    chatSseWaitResponse = true;
    try {
      mount();
      bindSession("session-1");
      act(() => latest.setInput("later"));
      await act(async () => latest.handleSend());
      expect(steerActiveTurnMock).not.toHaveBeenCalled();
      expect(latest.input).toBe("later");
    } finally {
      chatAttachmentsValue.persistedAttachments = [];
    }
  });

  it("waits for cached history revalidation before sending a restored draft", async () => {
    chatAttachmentsValue.persistedAttachments = [attachmentRow("draft")];
    sessionHistoryValue.isSettled = false;
    try {
      mount();
      bindSession("session-1");
      act(() => latest.setInput("next question"));
      await act(async () => latest.handleSend());
      expect(sendMock).not.toHaveBeenCalled();

      sessionHistoryValue.isSettled = true;
      rerender();
      await act(async () => latest.handleSend());
      expect(sendMock.mock.calls[0][2]).toMatchObject({
        attachments: [{ attachment_id: "draft", name: "draft.pdf", mime: "application/pdf" }],
      });
    } finally {
      chatAttachmentsValue.persistedAttachments = [];
      sessionHistoryValue.isSettled = true;
    }
  });

  it("waits for attachment hydration before sending a persisted draft", async () => {
    chatAttachmentsValue.isHydratingAttachments = true;
    try {
      mount();
      bindSession("session-1");
      act(() => latest.setInput("next question"));
      await act(async () => latest.handleSend());
      expect(sendMock).not.toHaveBeenCalled();

      chatAttachmentsValue.persistedAttachments = [attachmentRow("draft")];
      chatAttachmentsValue.isHydratingAttachments = false;
      rerender();
      await act(async () => latest.handleSend());
      expect(sendMock.mock.calls[0][2]).toMatchObject({
        attachments: [{ attachment_id: "draft", name: "draft.pdf", mime: "application/pdf" }],
      });
    } finally {
      chatAttachmentsValue.persistedAttachments = [];
      chatAttachmentsValue.isHydratingAttachments = false;
    }
  });

  it("shows ingested drafts in their conversation's composer and drawer after reload", () => {
    const row = (attachmentId: string) => ({
      attachmentId,
      name: `${attachmentId}.pdf`,
      mime: "application/pdf",
      summaryMd: "",
      createdAt: "2026-11-08T10:02:00Z",
    });
    chatAttachmentsValue.persistedAttachments = [row("sent"), row("draft")];
    chatSseMessages = [
      {
        session_id: "session-1",
        exchange_id: "sent",
        rank: 0,
        timestamp: "2026-11-08T10:01:00Z",
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: "question" }],
        metadata: { extras: { attachments: [{ attachment_id: "sent", name: "sent.pdf" }] } },
      } as ChatMessage,
    ];
    try {
      mount();
      bindSession("session-1");
      expect(latest.attachments.map((attachment) => [attachment.id, attachment.status])).toEqual([["draft", "ready"]]);
      expect(latest.persistedAttachments.map((attachment) => attachment.attachmentId)).toEqual(["sent", "draft"]);

      // The attachment list is per conversation: session-2 has none.
      chatAttachmentsValue.persistedAttachments = [];
      chatSseMessages = [];
      bindSession("session-2");
      expect(latest.attachments).toEqual([]);
    } finally {
      chatAttachmentsValue.persistedAttachments = [];
    }
  });

  it("counts a composer draft only after ingestion persists it", () => {
    const chip = {
      id: "draft",
      sessionId: "session-1",
      name: "draft.pdf",
      mime: "application/pdf",
      status: "ingesting",
      size: 1,
      isImage: false,
      taskIds: [],
    };
    chatAttachmentsValue.attachments = [chip];
    try {
      mount();
      bindSession("session-1");
      expect(latest.persistedAttachments).toEqual([]);

      chatAttachmentsValue.attachments = [{ ...chip, status: "ready" }];
      chatAttachmentsValue.persistedAttachments = [attachmentRow("draft")];
      rerender();
      expect(latest.persistedAttachments.map((attachment) => attachment.attachmentId)).toEqual(["draft"]);
    } finally {
      chatAttachmentsValue.attachments = [];
      chatAttachmentsValue.persistedAttachments = [];
    }
  });

  it("posts a new message immediately while the agent is working", async () => {
    chatSseWaitResponse = true;
    mount();
    bindSession("session-1");
    act(() => latest.setInput("focus on Marseille"));
    await act(async () => latest.handleSend());
    expect(steerActiveTurnMock).toHaveBeenCalledWith("session-1", expect.any(String), "focus on Marseille");
    expect(latest.input).toBe("");
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("restores text when active-turn submission is rejected", async () => {
    steerActiveTurnMock.mockResolvedValueOnce("rejected");
    chatSseWaitResponse = true;
    mount();
    bindSession("session-1");
    act(() => latest.setInput("try again"));
    await act(async () => latest.handleSend());
    expect(latest.input).toBe("try again");
  });

  it("starts a persisted pending message with sent attachments and retries the same identity", async () => {
    chatAttachmentsValue.isHydratingAttachments = true;
    chatAttachmentsValue.persistedAttachments = [attachmentRow("sent"), attachmentRow("draft")];
    chatSseMessages = [
      userTurnListing("sent"),
      {
        session_id: "session-1",
        exchange_id: "pending:m1",
        rank: -1,
        timestamp: "2026-11-06T12:00:00Z",
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: "continue here" }],
        metadata: { extras: { steered_message_id: "m1", steering_state: "pending" } },
      },
    ];
    try {
      sendMock.mockResolvedValueOnce(false);
      mount();
      bindSession("session-1");
      await act(async () => rerender());
      expect(sendMock).toHaveBeenCalledWith(
        "continue here",
        "session-1",
        expect.anything(),
        undefined,
        undefined,
        "m1",
      );
      expect(sendMock).toHaveBeenCalledTimes(1);
      await act(async () => latest.retryPendingMessage("m1"));
      expect(sendMock).toHaveBeenCalledTimes(2);
      expect(sendMock.mock.calls[1][5]).toBe("m1");
      for (const [, , context] of sendMock.mock.calls) {
        expect(context).toMatchObject({
          attachments: [],
          attachments_markdown: expect.stringContaining("sent.pdf"),
        });
        expect(context).not.toMatchObject({
          attachments_markdown: expect.stringContaining("draft.pdf"),
        });
      }
    } finally {
      chatAttachmentsValue.isHydratingAttachments = false;
      chatAttachmentsValue.persistedAttachments = [];
    }
  });

  it("does not let a command or skill overtake a pending steer", async () => {
    chatSseMessages = [
      {
        session_id: "session-1",
        exchange_id: "pending:m1",
        rank: -1,
        timestamp: "2026-11-06T12:00:00Z",
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: "first update" }],
        metadata: {
          extras: { steered_message_id: "m1", steering_state: "pending", steering_submission: "uncertain" },
        },
      },
    ];
    mount();
    bindSession("session-1");
    await act(async () => {
      await latest.runCommand({ text: "new command", command: { command: "test" } });
      await latest.runSkill({ text: "new skill", skills: [{ name: "test" }] });
    });
    expect(sendMock).not.toHaveBeenCalled();

    let finish!: (value: string) => void;
    steerActiveTurnMock.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    let retry!: Promise<void>;
    act(() => {
      retry = latest.retryPendingMessage("m1");
    });
    expect(latest.isRetryingSubmission).toBe(true);
    await act(async () => {
      finish("rejected");
      await retry;
    });
    expect(latest.isRetryingSubmission).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });

  const toolApprovalEvent = {
    ...awaitingHumanEvent,
    payload: {
      ...awaitingHumanEvent.payload,
      stage: "tool_approval",
      pending_calls: [{ tool_call_id: "call-1", tool_name: "write_file", args_preview: "{}" }],
      choices: [
        { id: "proceed", label: "Accept" },
        { id: "cancel", label: "Reject" },
      ],
    },
  };
  const grantScope = { userId: "alice", agentInstanceId: "agent-1", sessionId: "session-1" };

  const interruptedEvent = {
    type: "awaiting_human",
    session_id: "session-1",
    exchange_id: "exchange-1",
    payload: {
      stage: "execution_interrupted",
      choices: [
        { id: "continue", label: "Continue" },
        { id: "restart", label: "Restart" },
      ],
      metadata: { node_id: "publish", interruption_id: "int-1" },
    },
  };

  it("Later dismisses unfinished work without sending or losing the draft", () => {
    mount();
    bindSession("session-1");
    act(() => latest.setInput("draft"));
    act(() => capturedOnAwaitingHuman?.(interruptedEvent));
    rerender();
    act(() => latest.handleHitlAnswer("later"));
    expect(latest.pendingHitl).toBeNull();
    expect(latest.input).toBe("draft");
    expect(sendMock).not.toHaveBeenCalled();
    expect(sendHitlResumeMock).not.toHaveBeenCalled();
    act(() => capturedOnAwaitingHuman?.(interruptedEvent));
    expect(latest.pendingHitl).toEqual(interruptedEvent);
  });

  it("continue on an interrupted run sends the interruption, not a HITL resume, and keeps the draft", async () => {
    chatAttachmentsValue.persistedAttachments = [
      { attachmentId: "paused", name: "paused.png", documentUid: "uid-paused", mime: "image/png" },
    ];
    chatSseMessages = [
      {
        session_id: "session-1",
        exchange_id: interruptedEvent.exchange_id,
        timestamp: "2026-10-09T00:00:00Z",
        rank: 0,
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: "Check the image." }],
        metadata: { extras: { attachments: [{ attachment_id: "paused" }], skill_invocations: [{ name: "scan" }] } },
      },
    ];
    mount();
    bindSession("session-1");
    act(() => latest.setInput("again"));
    act(() => capturedOnAwaitingHuman?.(interruptedEvent));
    rerender();

    await act(async () => {
      latest.handleHitlAnswer("continue");
      await Promise.resolve();
    });

    expect(sendHitlResumeMock).not.toHaveBeenCalled();
    expect(sendMock).toHaveBeenCalledWith(
      "",
      "session-1",
      expect.objectContaining({ attachments: [{ attachment_id: "paused", name: "paused.png", mime: "image/png" }] }),
      undefined,
      { action: "continue", interruptionId: "int-1" },
    );
    expect(sendMock.mock.calls[0]?.[2]).not.toHaveProperty("skills");
    expect(latest.pendingHitl).toBeNull();
    expect(latest.input).toBe("again");
  });

  it("keeps offering the choice when the continue request never started", async () => {
    sendMock.mockResolvedValueOnce(false);
    mount();
    bindSession("session-1");
    act(() => capturedOnAwaitingHuman?.(interruptedEvent));
    rerender();

    await act(async () => {
      latest.handleHitlAnswer("continue");
      await Promise.resolve();
    });
    rerender();

    expect(latest.pendingHitl).toEqual(interruptedEvent);
  });

  it("restart on an interrupted run re-sends the same turn, command included, with restart", async () => {
    mount();
    bindSession("session-1");
    const command = { command: "plan", prompt_name: "Plan", appended_text: "" };
    act(() => latest.setInput("/plan"));
    rerender();
    await act(async () => {
      await latest.runCommand({ text: "assembled prompt", command } as never);
    });
    act(() => capturedOnAwaitingHuman?.(interruptedEvent));
    rerender();

    await act(async () => {
      latest.handleHitlAnswer("restart");
      await Promise.resolve();
    });

    expect(sendHitlResumeMock).not.toHaveBeenCalled();
    const restart = sendMock.mock.calls[1];
    expect(restart[0]).toBe("assembled prompt");
    expect(restart[2]).toMatchObject({ command });
    expect(restart[4]).toEqual({ action: "restart" });
  });

  it("restarts an interrupted run while an update waits for the next turn", async () => {
    mount();
    bindSession("session-1");
    await act(async () => latest.runCommand({ text: "original request", command: { command: "plan" } }));
    chatSseMessages = [
      {
        session_id: "session-1",
        exchange_id: "pending:m1",
        rank: -1,
        timestamp: "2026-11-06T12:00:00Z",
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: "later update" }],
        metadata: { extras: { steered_message_id: "m1", steering_state: "pending" } },
      },
    ];
    act(() => capturedOnAwaitingHuman?.(interruptedEvent));
    rerender();

    await act(async () => {
      latest.handleHitlAnswer("restart");
      await Promise.resolve();
    });

    expect(sendMock).toHaveBeenCalledTimes(3);
    expect(sendMock.mock.calls[1][0]).toBe("original request");
    expect(sendMock.mock.calls[1][4]).toEqual({ action: "restart" });
    expect(sendMock.mock.calls[2][5]).toBe("m1");
  });

  it("restart re-sends the interrupted turn's attachments", async () => {
    chatAttachmentsValue.attachments = [
      { id: "a-1", name: "brief.pdf", mime: "application/pdf", status: "ready", size: 1, isImage: false, taskIds: [] },
    ];
    try {
      mount();
      bindSession("session-1");
      act(() => latest.setInput("question"));
      rerender();
      await act(async () => {
        await latest.handleSend();
      });
      chatAttachmentsValue.attachments = [];
      act(() => capturedOnAwaitingHuman?.(interruptedEvent));
      rerender();

      await act(async () => {
        latest.handleHitlAnswer("restart");
        await Promise.resolve();
      });

      expect(sendMock.mock.calls[1][2]).toMatchObject({
        attachments: [{ attachment_id: "a-1", name: "brief.pdf", mime: "application/pdf" }],
      });
    } finally {
      chatAttachmentsValue.attachments = [];
    }
  });

  it("keeps new composer drafts when restarting an interrupted turn", async () => {
    chatAttachmentsValue.attachments = [
      {
        id: "original",
        name: "original.pdf",
        mime: "application/pdf",
        status: "ready",
        size: 1,
        isImage: false,
        taskIds: [],
      },
    ];
    try {
      mount();
      bindSession("session-1");
      act(() => latest.setInput("original request"));
      rerender();
      await act(async () => {
        await latest.handleSend();
      });

      chatAttachmentsValue.attachments = [
        {
          id: "new-draft",
          name: "later.pdf",
          mime: "application/pdf",
          status: "ready",
          size: 1,
          isImage: false,
          taskIds: [],
        },
      ];
      act(() => latest.setInput("next question"));
      act(() => capturedOnAwaitingHuman?.(interruptedEvent));
      rerender();
      await act(async () => {
        latest.handleHitlAnswer("restart");
        await Promise.resolve();
      });

      expect(sendMock.mock.calls[1][2]).toMatchObject({
        attachments: [{ attachment_id: "original" }],
      });
      act(() => capturedOnTurnStarted?.());
      expect(chatAttachmentsValue.clearReadyAttachments).not.toHaveBeenCalled();
      expect(latest.input).toBe("next question");
      expect(chatAttachmentsValue.attachments).toMatchObject([{ id: "new-draft" }]);
    } finally {
      chatAttachmentsValue.attachments = [];
    }
  });

  it("submits Other text alone after a single question choice", async () => {
    const question = {
      ...awaitingHumanEvent,
      payload: {
        ...awaitingHumanEvent.payload,
        stage: "agent_question",
        choices: [{ id: "paris", label: "Paris" }],
        free_text: true,
      },
    };
    mount();
    bindSession("session-1");
    act(() => capturedOnAwaitingHuman?.(question));
    rerender();

    await act(async () => {
      latest.handleHitlAnswer("paris", "Lyon");
      await Promise.resolve();
    });

    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      question,
      undefined,
      "Lyon",
      expect.any(Object),
      undefined,
      false,
      expect.any(Function),
    );
  });

  it("replaces a staged choice with Other text in a grouped answer", async () => {
    const first = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Destination?",
        interrupt_id: "interrupt-a",
        occurrence_id: "call-a",
        choices: [{ id: "paris", label: "Paris" }],
        free_text: true,
      },
    };
    const second = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Budget?",
        interrupt_id: "interrupt-b",
        occurrence_id: "call-b",
        choices: [{ id: "low", label: "Low" }],
        free_text: true,
      },
    };
    mount();
    bindSession("session-1");
    act(() => {
      capturedOnAwaitingHuman?.(first);
      capturedOnAwaitingHuman?.(second);
    });
    rerender();
    act(() => latest.stageHitlAnswer("paris"));
    act(() => latest.selectHitlTab(first));
    act(() => latest.setHitlFreeText("Lyon"));
    // Typing withdraws the staged choice; the text counts once validated.
    expect(latest.stagedHitlAnswer).toBeUndefined();
    act(() => latest.stageHitlAnswer(undefined, "Lyon"));
    act(() => latest.stageHitlAnswer("low"));

    await act(async () => {
      latest.handleSendAllHitl();
      await Promise.resolve();
    });

    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      first,
      undefined,
      undefined,
      expect.any(Object),
      undefined,
      false,
      expect.any(Function),
      [
        { event: first, answer: undefined, freeText: "Lyon", skipped: false },
        { event: second, answer: "low", freeText: undefined, skipped: false },
      ],
    );
  });

  it("wraps Next to the first unanswered question tab", () => {
    const questions = ["first", "second", "third", "fourth"].map((id) => ({
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: `${id}?`,
        interrupt_id: `interrupt-${id}`,
        occurrence_id: `call-${id}`,
        choices: [{ id, label: id }],
        free_text: true,
      },
    }));
    mount();
    bindSession("session-1");
    act(() => questions.forEach((question) => capturedOnAwaitingHuman?.(question)));
    rerender();

    act(() => latest.selectHitlTab(questions[3]));
    act(() => latest.stageHitlAnswer("fourth"));
    expect(latest.pendingHitl).toEqual(questions[0]);
    act(() => latest.stageHitlAnswer("first"));
    expect(latest.pendingHitl).toEqual(questions[1]);
    act(() => latest.selectHitlTab(questions[3]));
    act(() => latest.stageHitlAnswer("fourth"));
    expect(latest.pendingHitl).toEqual(questions[1]);
    act(() => latest.stageHitlAnswer("second"));
    expect(latest.pendingHitl).toEqual(questions[2]);
  });

  it("replaces a validated Other text with a later choice", () => {
    const first = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Destination?",
        interrupt_id: "interrupt-a",
        occurrence_id: "call-a",
        choices: [{ id: "paris", label: "Paris" }],
        free_text: true,
      },
    };
    const second = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Budget?",
        interrupt_id: "interrupt-b",
        occurrence_id: "call-b",
        free_text: true,
      },
    };
    mount();
    bindSession("session-1");
    act(() => {
      capturedOnAwaitingHuman?.(first);
      capturedOnAwaitingHuman?.(second);
    });
    rerender();
    act(() => latest.setHitlFreeText("Lyon"));
    act(() => latest.stageHitlAnswer(undefined, "Lyon"));
    act(() => latest.selectHitlTab(first));
    // What the card does on a choice click: clear the Other field, then stage the choice.
    act(() => latest.setHitlFreeText(""));
    act(() => latest.stageHitlAnswer("paris"));
    act(() => latest.selectHitlTab(first));
    expect(latest.stagedHitlAnswer).toEqual({ answer: "paris", freeText: undefined, skipped: false });
    expect(latest.hitlFreeText).toBe("");
  });

  it("stages simultaneous answers, permits revision, then resumes once", async () => {
    const first = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Destination?",
        interrupt_id: "interrupt-a",
        occurrence_id: "call-a",
        choices: [
          { id: "paris", label: "Paris" },
          { id: "rome", label: "Rome" },
        ],
        free_text: true,
      },
    };
    const second = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Budget?",
        interrupt_id: "interrupt-b",
        occurrence_id: "call-b",
        free_text: true,
      },
    };
    mount();
    bindSession("session-1");
    act(() => {
      capturedOnAwaitingHuman?.(first);
      capturedOnAwaitingHuman?.(second);
    });
    rerender();
    expect(latest.pendingHitlTabs).toEqual([first, second]);
    act(() => latest.stageHitlAnswer("paris"));
    expect(latest.pendingHitl).toEqual(second);
    expect(latest.canSendAllHitl).toBe(false);
    expect(sendHitlResumeMock).not.toHaveBeenCalled();

    act(() => latest.setHitlFreeText("No limit"));
    expect(latest.pendingHitl).toEqual(second);
    // Typed text is only a draft until validated.
    expect(latest.stagedHitlCount).toBe(1);
    expect(latest.canSendAllHitl).toBe(false);
    act(() => latest.stageHitlAnswer(undefined, "No limit"));
    expect(latest.stagedHitlCount).toBe(2);
    expect(latest.canSendAllHitl).toBe(true);
    expect(sendHitlResumeMock).not.toHaveBeenCalled();
    act(() => latest.setHitlFreeText("  "));
    expect(latest.canSendAllHitl).toBe(false);
    act(() => latest.setHitlFreeText("No limit"));
    act(() => latest.stageHitlAnswer(undefined, "No limit"));
    expect(latest.canSendAllHitl).toBe(true);
    act(() => latest.selectHitlTab(first));
    act(() => latest.stageHitlAnswer("rome"));
    expect(latest.stagedHitlAnswer?.answer).toBe("rome");

    await act(async () => {
      latest.handleSendAllHitl();
      await Promise.resolve();
    });
    expect(sendHitlResumeMock).toHaveBeenCalledTimes(1);
    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      first,
      undefined,
      undefined,
      expect.any(Object),
      undefined,
      false,
      expect.any(Function),
      [
        { event: first, answer: "rome", freeText: undefined, skipped: false },
        { event: second, answer: undefined, freeText: "No limit", skipped: false },
      ],
    );
    expect(latest.pendingHitl).toBeNull();
  });

  it("skips every simultaneous question when the card is closed", async () => {
    const first = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Destination?",
        interrupt_id: "interrupt-a",
        occurrence_id: "call-a",
        free_text: true,
      },
    };
    const second = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Budget?",
        interrupt_id: "interrupt-b",
        occurrence_id: "call-b",
        free_text: true,
      },
    };
    mount();
    bindSession("session-1");
    act(() => {
      capturedOnAwaitingHuman?.(first);
      capturedOnAwaitingHuman?.(second);
    });
    rerender();
    act(() => latest.setHitlFreeText("Paris"));
    act(() => latest.selectHitlTab(second));
    expect(latest.canSendAllHitl).toBe(false);

    await act(async () => {
      latest.handleSkipAllHitl();
      await Promise.resolve();
    });
    expect(sendHitlResumeMock).toHaveBeenCalledTimes(1);
    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      first,
      undefined,
      undefined,
      expect.any(Object),
      undefined,
      false,
      expect.any(Function),
      [
        { event: first, answer: undefined, freeText: undefined, skipped: true },
        { event: second, answer: undefined, freeText: undefined, skipped: true },
      ],
    );
    expect(latest.pendingHitl).toBeNull();
  });

  it("removes an accepted batch before the stream finishes and preserves new questions", async () => {
    const first = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Destination?",
        interrupt_id: "interrupt-a",
        occurrence_id: "call-a",
        free_text: true,
      },
    };
    const second = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Budget?",
        interrupt_id: "interrupt-b",
        occurrence_id: "call-b",
        free_text: true,
      },
    };
    const followup = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Transport?",
        interrupt_id: "interrupt-c",
        occurrence_id: "call-c",
        free_text: true,
      },
    };
    let acceptResume: (() => void) | undefined;
    let finishResume: (accepted: boolean) => void = () => {};
    sendHitlResumeMock.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise<boolean>((resolve) => {
          acceptResume = args[6] as () => void;
          finishResume = resolve;
        }),
    );
    mount();
    bindSession("session-1");
    act(() => {
      capturedOnAwaitingHuman?.(first);
      capturedOnAwaitingHuman?.(second);
    });
    rerender();
    act(() => latest.setHitlFreeText("Paris"));
    act(() => latest.stageHitlAnswer(undefined, "Paris"));
    act(() => latest.setHitlFreeText("No limit"));
    act(() => latest.stageHitlAnswer(undefined, "No limit"));
    act(() => latest.handleSendAllHitl());
    expect(latest.pendingHitlTabs).toEqual([first, second]);

    act(() => {
      capturedOnAwaitingHuman?.(followup);
      acceptResume?.();
    });
    expect(latest.pendingHitlTabs).toEqual([followup]);
    expect(latest.pendingHitl).toEqual(followup);
    act(() => capturedOnAwaitingHuman?.(first));
    expect(latest.pendingHitlTabs).toEqual([followup]);

    await act(async () => {
      finishResume(true);
      await Promise.resolve();
    });
    expect(latest.pendingHitlTabs).toEqual([followup]);
    expect(latest.hitlFreeText).toBe("");
  });

  it("keeps all staged answers editable when a batch resume fails", async () => {
    const first = {
      ...awaitingHumanEvent,
      payload: { stage: "agent_question", question: "Duration?", interrupt_id: "interrupt-a", occurrence_id: "call-a" },
    };
    const second = {
      ...awaitingHumanEvent,
      payload: {
        stage: "agent_question",
        question: "Budget?",
        interrupt_id: "interrupt-b",
        occurrence_id: "call-b",
        free_text: true,
      },
    };
    sendHitlResumeMock.mockResolvedValueOnce(false);
    mount();
    bindSession("session-1");
    act(() => {
      capturedOnAwaitingHuman?.(first);
      capturedOnAwaitingHuman?.(second);
    });
    rerender();
    act(() => latest.stageHitlAnswer(undefined, undefined, true));
    act(() => latest.stageHitlAnswer(undefined, undefined, true));
    expect(latest.canSendAllHitl).toBe(true);
    await act(async () => {
      latest.handleSendAllHitl();
      await Promise.resolve();
    });
    expect(latest.pendingHitlTabs).toEqual([first, second]);
    expect(latest.canSendAllHitl).toBe(true);
    expect(sendHitlResumeMock).toHaveBeenCalledTimes(1);
    act(() => latest.setHitlFreeText("A different answer"));
    // Editing withdraws the staged skip until the new text is validated.
    expect(latest.stagedHitlAnswer).toBeUndefined();
    act(() => latest.stageHitlAnswer(undefined, "A different answer"));
    expect(latest.stagedHitlAnswer).toEqual({
      answer: undefined,
      freeText: "A different answer",
      skipped: false,
    });
    act(() => latest.setHitlFreeText(""));
    expect(latest.canSendAllHitl).toBe(false);
  });

  it("keeps a turn active for queued forks between approval and streaming", async () => {
    let finish!: (accepted: boolean) => void;
    sendHitlResumeMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    );
    mount();
    bindSession("session-1");
    act(() => capturedOnAwaitingHuman?.(toolApprovalEvent));
    act(() => latest.handleHitlAnswer("proceed"));
    expect(latest.pendingHitl).toBeNull();
    expect(latest.waitResponse).toBe(false);
    expect(latest.isResumingHitl).toBe(true);
    expect(latest.resumingAgentQuestionSessionId).toBeNull();
    await act(async () => finish(true));
    expect(latest.isResumingHitl).toBe(false);
  });

  it("remembers only the gated tool after the approval resume is accepted", async () => {
    localStorage.clear();
    sendHitlResumeMock.mockImplementationOnce(async (...args: unknown[]) => {
      (args[6] as (() => void) | undefined)?.();
      return true;
    });
    mount();
    bindSession("session-1");
    act(() => capturedOnAwaitingHuman?.(toolApprovalEvent));
    rerender();

    await act(async () => {
      latest.handleHitlAnswer("proceed", undefined, false, true);
      await Promise.resolve();
    });

    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      toolApprovalEvent,
      "proceed",
      undefined,
      expect.any(Object),
      undefined,
      false,
      expect.any(Function),
    );
    expect(hasToolApprovalGrants(grantScope, ["write_file"])).toBe(true);
    expect(hasToolApprovalGrants(grantScope, ["delete"])).toBe(false);
  });

  it("does not remember a conversation approval when the resume was not accepted", async () => {
    sendHitlResumeMock.mockResolvedValueOnce(false);
    mount();
    bindSession("session-1");
    act(() => capturedOnAwaitingHuman?.(toolApprovalEvent));
    rerender();

    await act(async () => {
      latest.handleHitlAnswer("proceed", undefined, false, true);
      await Promise.resolve();
    });

    expect(hasToolApprovalGrants(grantScope, ["write_file"])).toBe(false);
    expect(latest.pendingHitl).toEqual(toolApprovalEvent);
  });

  it("automatically resumes only when every gated tool was remembered", async () => {
    localStorage.clear();
    rememberToolApprovalGrants(grantScope, ["write_file"]);
    mount();
    bindSession("session-1");
    act(() => capturedOnAwaitingHuman?.(toolApprovalEvent));
    rerender();
    await tick();
    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      toolApprovalEvent,
      "proceed",
      undefined,
      expect.any(Object),
      undefined,
      false,
      expect.any(Function),
    );

    const mixedBatch = {
      ...toolApprovalEvent,
      exchange_id: "exch-2",
      payload: {
        ...toolApprovalEvent.payload,
        interrupt_id: "interrupt-b",
        pending_calls: [
          ...toolApprovalEvent.payload.pending_calls,
          { tool_call_id: "call-2", tool_name: "delete", args_preview: "{}" },
        ],
      },
    };
    act(() => capturedOnAwaitingHuman?.(mixedBatch));
    rerender();
    expect(latest.pendingHitl).toEqual(mixedBatch);
    expect(sendHitlResumeMock).toHaveBeenCalledTimes(1);
  });

  it("restores a failed automatic resume without retrying the same occurrence", async () => {
    localStorage.clear();
    rememberToolApprovalGrants(grantScope, ["write_file"]);
    sendHitlResumeMock.mockResolvedValueOnce(false);
    mount();
    bindSession("session-1");
    await act(async () => {
      capturedOnAwaitingHuman?.(toolApprovalEvent);
      await Promise.resolve();
    });
    rerender();
    expect(latest.pendingHitl).toEqual(toolApprovalEvent);
    expect(sendHitlResumeMock).toHaveBeenCalledTimes(1);
  });

  it("blocks over-limit HITL free text locally while leaving fixed choices available", async () => {
    chatSseMaxChatInputChars = 5;
    mount();
    bindSession("session-1");
    const freeTextEvent = {
      ...awaitingHumanEvent,
      payload: {
        ...awaitingHumanEvent.payload,
        free_text: true,
        choices: [{ id: "proceed", label: "Proceed" }],
      },
    };

    act(() => {
      capturedOnAwaitingHuman?.(freeTextEvent);
      latest.setHitlFreeText("🙂🙂🙂🙂🙂🙂");
    });
    rerender();
    act(() => latest.handleHitlAnswer(undefined, latest.hitlFreeText));

    expect(sendHitlResumeMock).not.toHaveBeenCalled();
    expect(latest.pendingHitl).toEqual(freeTextEvent);
    expect(latest.hitlFreeText).toBe("🙂🙂🙂🙂🙂🙂");

    await act(async () => {
      latest.handleHitlAnswer("proceed");
    });
    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      freeTextEvent,
      "proceed",
      undefined,
      expect.any(Object),
      undefined,
      false,
      expect.any(Function),
    );
  });

  it("accepts HITL free text at the exact configured code-point limit", async () => {
    chatSseMaxChatInputChars = 5;
    sendHitlResumeMock.mockResolvedValueOnce(true);
    mount();
    bindSession("session-1");
    const freeTextEvent = {
      ...awaitingHumanEvent,
      payload: { ...awaitingHumanEvent.payload, free_text: true },
    };

    act(() => {
      capturedOnAwaitingHuman?.(freeTextEvent);
      latest.setHitlFreeText("🙂🙂🙂🙂🙂");
    });
    rerender();
    await act(async () => {
      latest.handleHitlAnswer(undefined, latest.hitlFreeText);
      await Promise.resolve();
    });

    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      freeTextEvent,
      undefined,
      "🙂🙂🙂🙂🙂",
      expect.any(Object),
      undefined,
      false,
      expect.any(Function),
    );
  });

  it.each([
    { exchangeId: "exch-1", invocation: { name: "meeting-minutes" }, expected: "meeting-minutes" },
    { exchangeId: "older-exchange", invocation: { name: "meeting-minutes" }, expected: undefined },
    { exchangeId: "exch-1", invocation: { name: 42 }, expected: undefined },
  ])("restores only the resumed exchange's typed skill ($exchangeId)", async ({ exchangeId, invocation, expected }) => {
    chatSseMessages = [
      {
        session_id: "session-1",
        exchange_id: exchangeId,
        timestamp: "2026-10-09T00:00:00Z",
        rank: 0,
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: "/meeting-minutes notes" }],
        metadata: { extras: { skill_invocation: invocation } },
      },
    ];
    mount();
    bindSession("session-1");
    act(() => capturedOnAwaitingHuman?.(awaitingHumanEvent));
    rerender();
    await act(async () => latest.handleHitlAnswer("proceed"));
    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      awaitingHumanEvent,
      "proceed",
      undefined,
      expected
        ? expect.objectContaining({ skills: [{ name: expected }] })
        : expect.not.objectContaining({ skills: expect.anything() }),
      undefined,
      false,
      expect.any(Function),
    );
    act(() => latest.setInput("follow up"));
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).toHaveBeenCalledOnce();
    expect(sendMock.mock.calls[0]?.[2]).not.toHaveProperty("skill");
  });

  it("resumes with the surviving attachments of the interrupted exchange", async () => {
    chatAttachmentsValue.persistedAttachments = [
      { attachmentId: "older-image", name: "older.png", documentUid: "uid-older" },
      { attachmentId: "paused-image", name: "paused.png", documentUid: "uid-paused", mime: "image/png" },
      { attachmentId: "draft-image", name: "draft.png", documentUid: "uid-draft" },
    ];
    const userRow = (exchangeId: string, rank: number, ids: string[]): ChatMessage => ({
      session_id: "session-1",
      exchange_id: exchangeId,
      timestamp: "2026-10-09T00:00:00Z",
      rank,
      role: "user",
      channel: "final",
      parts: [{ type: "text", text: "Confirm the attachment." }],
      metadata: { extras: { attachments: ids.map((attachment_id) => ({ attachment_id })) } },
    });
    chatSseMessages = [
      userRow("exch-older", 0, ["older-image"]),
      userRow("exch-1", 1, ["paused-image", "deleted-image"]),
    ];
    mount();
    bindSession("session-1");
    act(() => capturedOnAwaitingHuman?.(awaitingHumanEvent));
    rerender();

    await act(async () => latest.handleHitlAnswer("proceed"));

    expect(sendHitlResumeMock.mock.calls[0]?.[3]).toEqual(
      expect.objectContaining({
        attachments: [{ attachment_id: "paused-image", name: "paused.png", mime: "image/png" }],
      }),
    );
  });

  it("sends a prompt with all skills and restores them only for its interrupted exchange", async () => {
    const skills = [{ name: "meeting-minutes" }, { name: "mermaid" }];
    const command = {
      command: "summary",
      prompt_id: "p-summary",
      draft_text: "Before /summary /meeting-minutes /mermaid after",
      draft_command_offset: 7,
    };
    mount();
    bindSession("session-1");
    await act(async () =>
      latest.runCommand({ text: "Before\n\nPrompt instructions\n\n/meeting-minutes /mermaid after", command, skills }),
    );
    expect(sendMock.mock.calls[sendMock.mock.calls.length - 1]?.[2]).toEqual(
      expect.objectContaining({ command, skills }),
    );
    chatSseMessages = [
      {
        session_id: "session-1",
        exchange_id: "exch-1",
        timestamp: "2026-10-09T00:00:00Z",
        rank: 0,
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: "assembled prompt" }],
        metadata: { command, extras: { skill_invocations: skills } },
      },
    ];
    rerender();
    act(() => capturedOnAwaitingHuman?.(awaitingHumanEvent));
    rerender();
    await act(async () => latest.handleHitlAnswer("proceed"));
    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      awaitingHumanEvent,
      "proceed",
      undefined,
      expect.objectContaining({ skills }),
      undefined,
      false,
      expect.any(Function),
    );
    act(() => latest.setInput("follow up"));
    await act(async () => latest.handleSend());
    expect(sendMock.mock.calls[sendMock.mock.calls.length - 1]?.[2]).not.toHaveProperty("skills");
  });

  it("blocks new turns while an agent question is pending and during its resume", async () => {
    let resolveResume: (reached: boolean) => void = () => {};
    sendHitlResumeMock.mockImplementationOnce(() => new Promise<boolean>((resolve) => (resolveResume = resolve)));
    mount();
    bindSession("session-1");
    const question = {
      ...awaitingHumanEvent,
      payload: { ...awaitingHumanEvent.payload, stage: "agent_question" },
    };
    act(() => {
      latest.setInput("next message");
      capturedOnAwaitingHuman?.(question);
    });
    rerender();

    await act(async () => {
      await latest.handleSend();
      await latest.runCommand({ text: "command body", command: { command: "test" } });
    });
    expect(sendMock).not.toHaveBeenCalled();

    act(() => latest.handleHitlAnswer(undefined, undefined, true));
    rerender();
    expect(latest.pendingHitl).toBeNull();
    expect(latest.resumingAgentQuestionSessionId).toBe("session-1");
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).not.toHaveBeenCalled();

    await act(async () => {
      resolveResume(true);
      await Promise.resolve();
    });
    rerender();
    expect(latest.resumingAgentQuestionSessionId).toBeNull();
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).toHaveBeenCalledOnce();
  });

  it("restores the HITL prompt when the resume never reached the backend", async () => {
    sendHitlResumeMock.mockResolvedValueOnce(false);
    mount();
    bindSession("session-1");

    act(() => {
      capturedOnAwaitingHuman?.(awaitingHumanEvent);
      latest.setHitlFreeText("  complete answer 🙂  ");
    });
    rerender();
    expect(latest.pendingHitl).toEqual(awaitingHumanEvent);

    await act(async () => {
      latest.handleHitlAnswer(undefined, latest.hitlFreeText);
    });
    rerender();

    expect(sendHitlResumeMock).toHaveBeenCalledTimes(1);
    expect(sendHitlResumeMock).toHaveBeenCalledWith(
      awaitingHumanEvent,
      undefined,
      "  complete answer 🙂  ",
      expect.any(Object),
      undefined,
      false,
      expect.any(Function),
    );
    expect(latest.pendingHitl).toEqual(awaitingHumanEvent);
    expect(latest.hitlFreeText).toBe("  complete answer 🙂  ");
  });

  it("does not resurrect the prompt over a new turn started in the same session", async () => {
    // The common abort: the user answers, then immediately sends a new
    // message. That aborts the resume, which now reports not-reached — but
    // re-displaying the old confirmation card over the streaming reply would
    // let them answer an exchange they have already moved past.
    let resolveResume: (v: boolean) => void = () => {};
    sendHitlResumeMock.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveResume = r)));
    mount();
    bindSession("session-1");

    act(() => {
      capturedOnAwaitingHuman?.(awaitingHumanEvent);
    });
    rerender();

    act(() => {
      latest.handleHitlAnswer("proceed");
    });
    // The user sends a new message while the resume is still in flight. The
    // supersede must land HERE, synchronously at the point of intent — waiting
    // for onTurnStarted (a preflight + prepare-execution round trip later)
    // loses the race against the aborted resume's continuation.
    // A turn that genuinely starts appends its optimistic user message under a
    // NEW exchange_id — that, not a counter, is what marks the prompt stale.
    chatSseMessages = [{ session_id: "session-1", exchange_id: "exch-2", rank: 1 }];
    act(() => {
      latest.setInput("a new message");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });

    await act(async () => {
      resolveResume(false);
      await Promise.resolve();
    });
    rerender();

    expect(latest.pendingHitl).toBeNull();
  });

  it("restores the prompt when a superseding send fails without starting a turn", async () => {
    // The generation bump has to be synchronous (before the resume's
    // continuation), but a send can still fail asynchronously afterwards — at
    // prepare-execution, the token floor, or the write barrier. A failed send
    // supersedes nothing, so the bump must be rolled back or the HITL prompt is
    // suppressed forever with no turn having replaced it.
    let resolveResume: (v: boolean) => void = () => {};
    sendHitlResumeMock.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveResume = r)));
    // A send that fails before committing appends NOTHING to the thread, so
    // the last message still belongs to the HITL prompt's own exchange.
    chatSseMessages = [{ session_id: "session-1", exchange_id: "exch-1", rank: 1 }];
    mount();
    bindSession("session-1");

    act(() => {
      capturedOnAwaitingHuman?.(awaitingHumanEvent);
    });
    rerender();

    act(() => {
      latest.handleHitlAnswer("proceed");
    });
    act(() => {
      latest.setInput("a new message");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });

    await act(async () => {
      resolveResume(false);
      await Promise.resolve();
    });
    rerender();

    expect(latest.pendingHitl).toEqual(awaitingHumanEvent);
  });

  it("restores the prompt when a superseding send never reaches the backend", async () => {
    // The write-barrier bail: a failed session write aborts handleSend before
    // send() is ever called. The old generation counter was already bumped by
    // then and nothing rolled it back, so the prompt was suppressed forever.
    // Deriving staleness from the thread has no such hole — nothing was
    // appended, so the last message still belongs to the prompt's exchange.
    let resolveResume: (v: boolean) => void = () => {};
    sendHitlResumeMock.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveResume = r)));
    chatSseMessages = [{ session_id: "session-1", exchange_id: "exch-1", rank: 1 }];
    patchSessionImpl = async () => {
      throw new Error("PATCH failed");
    };
    mount();
    bindSession("session-1");

    act(() => {
      capturedOnAwaitingHuman?.(awaitingHumanEvent);
    });
    rerender();

    act(() => {
      latest.handleHitlAnswer("proceed");
    });
    act(() => {
      latest.setInput("a new message");
    });
    rerender();
    await act(async () => {
      await latest.handleSend();
    });

    await act(async () => {
      resolveResume(false);
      await Promise.resolve();
    });
    rerender();

    expect(latest.pendingHitl).toEqual(awaitingHumanEvent);
  });

  it("restores the prompt when the resume rejects outright", async () => {
    // pendingHitl is cleared before awaiting, so a rejection with no .catch()
    // would strand the paused checkpoint and raise an unhandled rejection.
    sendHitlResumeMock.mockRejectedValueOnce(new Error("boom"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mount();
    bindSession("session-1");

    act(() => {
      capturedOnAwaitingHuman?.(awaitingHumanEvent);
    });
    rerender();

    await act(async () => {
      latest.handleHitlAnswer("cancel");
      await Promise.resolve();
    });
    rerender();

    expect(latest.pendingHitl).toEqual(awaitingHumanEvent);
    errorSpy.mockRestore();
  });

  it("does not resurrect the prompt into another session after navigating away", async () => {
    let resolveResume: (v: boolean) => void = () => {};
    sendHitlResumeMock.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveResume = r)));
    mount();
    bindSession("session-1");

    act(() => {
      capturedOnAwaitingHuman?.(awaitingHumanEvent);
    });
    rerender();

    act(() => {
      latest.handleHitlAnswer("cancel");
    });
    // The user navigates to a fresh conversation while the resume is still
    // in flight; its late "not reached" must not stomp the new view.
    act(() => {
      latest.startNewConversation();
    });
    rerender();

    await act(async () => {
      resolveResume(false);
      await Promise.resolve();
    });
    rerender();

    expect(latest.pendingHitl).toBeNull();
  });

  it("keeps the HITL prompt cleared once the resume has reached the backend", async () => {
    sendHitlResumeMock.mockResolvedValueOnce(true);
    mount();
    bindSession("session-1");

    act(() => {
      capturedOnAwaitingHuman?.(awaitingHumanEvent);
    });
    rerender();
    expect(latest.pendingHitl).toEqual(awaitingHumanEvent);

    await act(async () => {
      latest.handleHitlAnswer("proceed");
    });
    rerender();

    expect(sendHitlResumeMock).toHaveBeenCalledTimes(1);
    expect(latest.pendingHitl).toBeNull();
  });

  it("does not clear a newer HITL prompt's draft when an older resume settles", async () => {
    let resolveResume: (v: boolean) => void = () => {};
    sendHitlResumeMock.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveResume = r)));
    mount();
    bindSession("session-1");

    act(() => {
      capturedOnAwaitingHuman?.(awaitingHumanEvent);
      latest.setHitlFreeText("answer for the first prompt");
    });
    rerender();
    act(() => latest.handleHitlAnswer(undefined, latest.hitlFreeText));

    const newerPrompt = {
      ...awaitingHumanEvent,
      exchange_id: "exch-2",
      payload: { ...awaitingHumanEvent.payload, interrupt_id: "interrupt-b" },
    };
    act(() => {
      capturedOnAwaitingHuman?.(newerPrompt);
      latest.setHitlFreeText("answer for the newer prompt");
    });
    rerender();

    await act(async () => {
      resolveResume(true);
      await Promise.resolve();
    });
    rerender();

    expect(latest.pendingHitl).toEqual(newerPrompt);
    expect(latest.hitlFreeText).toBe("answer for the newer prompt");
  });
  // The page reads the model list before it knows whether the conversation can
  // run; that answer must not drop the stored choice (and warn) meanwhile.
  it("hides the model read from the composer while the conversation cannot run", () => {
    hostEffectiveModel = {
      capability_id: "model__mistral__small",
      selectable_models: [{ profile_id: "chat.small", capability_id: "model__mistral__small", name: "small" }],
    };
    mount();
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));
    expect(composerModelArg).toBe(hostEffectiveModel);

    // Agent deleted: the read answers with an empty model.
    sessionData = { agent_deleted: true };
    rerender();
    expect(composerModelArg).toBeUndefined();

    // Conversation of another agent: the read describes the wrong agent.
    sessionData = { agent_instance_id: "agent-2" };
    rerender();
    expect(composerModelArg).toBeUndefined();

    // Conversation row not loaded yet.
    sessionData = undefined;
    sessionQueryUnresolved = true;
    rerender();
    expect(composerModelArg).toBeUndefined();

    sessionQueryUnresolved = false;
    rerender();
    expect(composerModelArg).toBe(hostEffectiveModel);
  });

  it("freezes an existing conversation after deletion and resumes normal behavior on a live conversation", async () => {
    mount();
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));
    act(() => latest.setInput("draft to preserve"));
    const retainedSend = latest.handleSend;
    const retainedUpload = latest.handleAddAttachments;
    sessionData = { agent_deleted: true, agent_display_name: "Preserved assistant", title: "Preserved title" };
    rerender();
    expect(latest.isReadOnly).toBe(true);
    expect(latest.agentDisplayName).toBe("Preserved assistant");
    const prepCalls = prepareChatControlsMock.mock.calls.length;
    const writes = patchSessionCalls.length;
    await act(async () => {
      await retainedSend();
    });
    act(() => {
      retainedUpload([new File(["content"], "file.txt")], "picker");
      latest.setContextPrompts(["blocked"]);
      latest.setAskUser(false);
      latest.setChatProfileId("chat.fast");
      latest.startNewConversation();
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(composerValue.setChatProfileId).not.toHaveBeenCalled();
    expect(chatAttachmentsValue.addFiles).not.toHaveBeenCalled();
    expect(patchSessionCalls).toHaveLength(writes);
    expect(latest.sessionId).toBe("saved");
    expect(latest.input).toBe("draft to preserve");
    expect(prepareChatControlsMock).toHaveBeenCalledTimes(prepCalls);
    act(() => latest.commitTitle("Readable title"));
    expect(patchSessionCalls[patchSessionCalls.length - 1]).toMatchObject({
      updateSessionRequest: { title: "Readable title" },
    });
    sessionData = { agent_deleted: false };
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=live")));
    expect(latest.isReadOnly).toBe(false);
    expect(latest.executionDisabled).toBe(false);
    act(() => latest.setInput("send to live agent"));
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).toHaveBeenCalledOnce();
  });

  it.each(["agent_question", "tool_approval", "execution_interrupted"] as const)(
    "blocks retained single, batch, skip and interruption callbacks after deletion (%s)",
    async (stage) => {
      mount();
      act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));
      act(() =>
        capturedOnAwaitingHuman?.({
          type: "awaiting_human",
          session_id: "saved",
          exchange_id: "exchange",
          payload: {
            stage,
            question: "Preserved question",
            interrupt_id: "interrupt",
            occurrence_id: "occurrence",
            free_text: true,
          },
        }),
      );
      const answer = latest.handleHitlAnswer;
      const skipAll = latest.handleSkipAllHitl;
      sessionData = { agent_deleted: true };
      rerender();
      act(() => {
        answer(stage === "execution_interrupted" ? "continue" : "yes");
        answer("restart");
        skipAll();
        latest.handleSendAllHitl();
        latest.stageHitlAnswer("yes");
        latest.setHitlFreeText("blocked answer");
      });
      await tick();
      expect(sendMock).not.toHaveBeenCalled();
      expect(sendHitlResumeMock).not.toHaveBeenCalled();
      expect(latest.pendingHitl?.payload.question).toBe("Preserved question");
      expect(latest.hitlFreeText).toBe("");
    },
  );

  it("still permits retrying a known failed local creation after leaving and returning", async () => {
    mount();
    sessionQueryUnresolved = true;
    registerSessionImpl = async () => {
      throw new Error("creation failed");
    };
    act(() => latest.setInput("preserved draft"));
    await act(async () => {
      await latest.handleSend();
    });
    const failed = latest.sessionId!;
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=other")));
    act(() => capturedSetSearchParams?.(new URLSearchParams(`session=${failed}`)));
    expect(latest.executionDisabled).toBe(false);
    registerSessionImpl = async () => ({});
    act(() => latest.setInput("retry after creation failure"));
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).toHaveBeenCalledOnce();
  });

  it("ends a failed-create exemption once current details confirm the saved session", async () => {
    mount();
    sessionQueryUnresolved = true;
    registerSessionImpl = async () => {
      throw new Error("POST response lost after commit");
    };
    act(() => latest.setInput("preserved draft"));
    await act(async () => {
      await latest.handleSend();
    });
    const created = latest.sessionId!;
    expect(renderedSearchParams.get("session")).toBe(created);
    sessionQueryUnresolved = false;
    rerender();
    expect(renderedSearchParams.get("session")).toBe(created);
    await act(async () => {
      await latest.handleSend();
    });
    expect(registerSessionCalls).toHaveLength(1);
    expect(sendMock).toHaveBeenCalledOnce();
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=other")));
    sessionQueryUnresolved = true;
    act(() => capturedSetSearchParams?.(new URLSearchParams(`session=${created}`)));
    expect(latest.executionDisabled).toBe(true);
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).toHaveBeenCalledOnce();
  });

  it("keeps a confirmed 404 terminal when the original creation request later rejects", async () => {
    const creation = deferred<unknown>();
    registerSessionImpl = () => creation.promise;
    sessionQueryUnresolved = true;
    mount();
    act(() => latest.handleAddAttachments([], "picker"));
    await tick();
    expect(registerSessionCalls).toHaveLength(1);
    sessionQueryUnresolved = false;
    rerender();
    expect(latest.executionDisabled).toBe(false);
    sessionQueryError = { status: 404 };
    rerender();
    expect(latest.sessionNotFound).toBe(true);

    creation.reject(new Error("Creation response lost"));
    await flush(latest.sessionId);
    rerender();
    expect(latest.sessionNotFound).toBe(true);
    expect(latest.executionDisabled).toBe(true);
  });

  it("limits the local creation exemption to its first handoff and blocks a later unresolved visit", async () => {
    mount();
    sessionQueryUnresolved = true;
    act(() => latest.setContextPrompts(["initial"]));
    await tick();
    const created = latest.sessionId!;
    expect(latest.executionDisabled).toBe(false);
    sessionQueryUnresolved = false;
    rerender();
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=other")));
    sessionQueryUnresolved = true;
    act(() => capturedSetSearchParams?.(new URLSearchParams(`session=${created}`)));
    expect(latest.executionDisabled).toBe(true);
    expect(latest.isReadOnly).toBe(false);
  });

  it("keeps a failed context write blocked through confirmed creation retries until the context saves", async () => {
    mount();
    sessionQueryUnresolved = true;
    registerSessionImpl = async () => {
      throw new Error("POST response lost or duplicate");
    };
    act(() => latest.setInput("draft"));
    await act(async () => {
      await latest.handleSend();
    });
    patchSessionImpl = async () => {
      throw new Error("context save failed");
    };
    act(() => latest.setContextPrompts(["uncommitted"]));
    await flush(latest.sessionId);
    expect(latest.contextPromptIds).toEqual([]);
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).not.toHaveBeenCalled();
    sessionQueryUnresolved = false;
    sessionData = { context_prompt_ids: [] };
    rerender();
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).not.toHaveBeenCalled();
    patchSessionImpl = async () => ({});
    act(() => latest.setContextPrompts(["committed"]));
    await flush(latest.sessionId);
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).toHaveBeenCalledOnce();
  });

  it("leaves an unavailable conversation only when its agent can start a fresh chat", () => {
    sessionQueryError = { status: 404 };
    mount();
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=missing")));
    expect(latest.executionDisabled).toBe(true);
    expect(latest.canStartNewConversation).toBe(false);
    act(() => latest.startNewConversation());
    expect(latest.sessionId).toBe("missing");

    teamAgents = [{ agent_instance_id: "agent-1", status: "enabled" }];
    rerender();
    expect(latest.executionDisabled).toBe(true);
    expect(latest.canStartNewConversation).toBe(true);
    act(() => latest.startNewConversation());
    expect(latest.sessionId).toBeNull();
    expect(latest.executionDisabled).toBe(false);
    expect(registerSessionCalls).toHaveLength(0);
    expect(patchSessionCalls).toHaveLength(0);
  });

  it("starts with an empty thread on the first render after leaving a missing conversation", () => {
    teamAgents = [{ agent_instance_id: "agent-1", status: "enabled" }];
    chatSseResetMock.mockImplementation(() => {
      chatSseMessages = [];
    });
    mount();
    bindSession("session-1");
    chatSseMessages = [userTurnListing("sent")];
    rerender();
    expect(latest.threadMessages).toHaveLength(1);

    sessionQueryError = { status: 404 };
    const freshThreadSizes: number[] = [];
    rerender(undefined, (chat) => {
      capture(chat);
      if (chat.sessionId === null) freshThreadSizes.push(chat.threadMessages.length);
    });
    expect(latest.sessionNotFound).toBe(true);
    act(() => latest.startNewConversation());
    expect(freshThreadSizes[0]).toBe(0);
  });

  it("withdraws recovery when the agent list denies access after a cached success", () => {
    sessionQueryError = { status: 404 };
    teamAgents = [{ agent_instance_id: "agent-1", status: "enabled" }];
    mount();
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=missing")));
    const start = latest.startNewConversation;
    expect(latest.canStartNewConversation).toBe(true);

    teamAgentsError = { status: 403 };
    rerender();
    expect(latest.canStartNewConversation).toBe(false);
    agentListRefetching = true;
    rerender();
    expect(latest.canStartNewConversation).toBe(false);
    act(start);
    expect(latest.sessionId).toBe("missing");
    teamAgentsError = undefined;
    rerender();
    expect(latest.canStartNewConversation).toBe(true);
  });

  it("does not interpret unresolved session metadata as a deleted agent", async () => {
    mount();
    sessionQueryUnresolved = true;
    act(() => capturedSetSearchParams?.(new URLSearchParams("session=loading")));
    expect(latest.isReadOnly).toBe(false);
    expect(latest.executionDisabled).toBe(true);
    const before = prepareChatControlsMock.mock.calls.length;
    act(() => latest.setInput("waiting"));
    await act(async () => {
      await latest.handleSend();
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(prepareChatControlsMock).toHaveBeenCalledTimes(before);
    act(() => window.dispatchEvent(new Event("focus")));
    expect(refetchSessionMock).toHaveBeenCalled();
  });

  describe("automatic conversation title", () => {
    const sendText = async (text: string) => {
      act(() => latest.setInput(text));
      await act(async () => {
        await latest.handleSend();
      });
      return sendMock.mock.calls[sendMock.mock.calls.length - 1][2] as Record<string, unknown>;
    };

    it("asks for a title on the first exchange only", async () => {
      mount();
      expect((await sendText("first question")).auto_title).toBe(true);

      act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));
      chatSseMessages = [
        {
          session_id: "saved",
          exchange_id: "e1",
          rank: 0,
          timestamp: "2026-10-29T10:00:00Z",
          role: "user",
          channel: "final",
          parts: [{ type: "text", text: "q1" }],
        },
      ];
      rerender();
      expect(await sendText("second question")).not.toHaveProperty("auto_title");
    });

    it("stores the generated title unless the user renamed the conversation first", async () => {
      mount();
      act(() => capturedSetSearchParams?.(new URLSearchParams("session=saved")));
      act(() => capturedOnSessionTitle?.("Quarterly sales review", "saved"));
      expect(latest.sessionTitle).toBe("Quarterly sales review");
      expect(patchSessionCalls[patchSessionCalls.length - 1]).toMatchObject({
        sessionId: "saved",
        updateSessionRequest: { title: "Quarterly sales review" },
      });

      act(() => latest.commitTitle("My own name"));
      const writes = patchSessionCalls.length;
      act(() => capturedOnSessionTitle?.("Late summary", "saved"));
      expect(latest.sessionTitle).toBe("My own name");
      expect(patchSessionCalls).toHaveLength(writes);
    });
  });
});
