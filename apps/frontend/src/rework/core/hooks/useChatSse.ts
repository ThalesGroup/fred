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

import { useDispatch } from "react-redux";
import { enhancedControlPlaneApi } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { ComposerReasoningEffort } from "../../features/capabilities/modelChoice";
import { technicalDiagramCapabilityApi } from "../../features/capabilities/technical_diagram/api/technicalDiagramCapabilityApi";
import {
  DIAGRAM_CAPABILITY,
  diagramPart,
  deliverDiagrams,
} from "../../features/capabilities/technical_diagram/diagramState";
import { requestSidePanelOpen } from "../../features/capabilities/sidePanelOpenRequestSlice";
import { handlePlatformAccessResponse } from "../../../common/platformAccess";
import type { ChatAttachment } from "@rework/types/attachments";
import { runtimeExecuteStreamPath } from "../utils/runtimeExecutionUrl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { v4 as uuidv4 } from "uuid";

import { KeyCloakService } from "../../../security/KeycloakService";
import type { ChatControlDescriptor, ExecutionPreparation } from "../../../slices/controlPlane/controlPlaneOpenApi";
import {
  usePrepareExecutionMutation,
  useRecordChatStreamStopMutation,
} from "../../../slices/controlPlane/controlPlaneOpenApi";
import type {
  AssistantDeltaRuntimeEvent,
  AwaitingHumanRuntimeEvent,
  ChatMessage,
  ContentPolicyExplanationRuntimeEvent,
  FinalRuntimeEvent,
  HumanInputRequest,
  NodeErrorRuntimeEvent,
  RuntimeContext,
  RuntimeErrorEvent,
  ExecutionInterruptedRuntimeEvent,
  RuntimeExecuteRequest,
  SteeredUserMessageRuntimeEvent,
  StatusRuntimeEvent,
  ThoughtDeltaEvent,
  ThoughtEndEvent,
  ThoughtStartEvent,
  ToolCallRuntimeEvent,
  ToolResultRuntimeEvent,
  TurnPersistedEvent,
  SessionTitleRuntimeEvent,
} from "../../../slices/runtime/runtimeOpenApi";
import { EXCHANGE_ID_HEADER, localExchangeId, toolResultCallId, upsertOne } from "./chatSseUtils";
import {
  detachTurn,
  readTurnMessages,
  registerTurn,
  settleTurn,
  takeDetachedTurn,
  turnCallbacks,
  writeTurnMessages,
  type LiveTurn,
  type TurnHost,
} from "./backgroundTurns";
import { parseSseFrames } from "../utils/runtimeStream";
import { countUnicodeCodePoints } from "../utils/chatInput";
import { normalizeApiError } from "../errors/normalizeApiError";
import { isInlineHttpFailure } from "@rework/utils/traceUtils";
import { AGENT_ACTION_STAGE } from "@rework/features/agentActions/agentActionStage";

// ── Turn-start token preflight ────────────────────────────────────────────────
// The runtime pod forwards this turn's bearer to Knowledge Flow for the WHOLE
// turn and has no mid-turn refresh (#2073 Item 3, RUNTIME-EXECUTION-CONTRACT
// §8.48): a turn that starts with seconds of token life dies mid-stream. So a
// turn asks for more headroom than the 30 s used for ordinary fetches, and a
// FAILED refresh over a nearly-dead token blocks the send here — a clear error
// now beats an opaque tool failure 30 s into the stream.
const TURN_TOKEN_MIN_VALIDITY_S = 120;
// Below this remaining validity, refusing to start is strictly better than
// starting a turn that admission (exp, leeway=0) or the first tool call will
// kill anyway.
const TURN_TOKEN_HARD_FLOOR_S = 30;

/**
 * Refresh the bearer for a turn about to start; report whether it is usable.
 *
 * Why: `ensureFreshToken` resolves false instead of rejecting, so the old
 * `try/catch` around it was dead code and a silently failed refresh started
 * doomed turns. Returns null when the turn may proceed, or a user-facing
 * message when it must not.
 *
 * `degradedWarned` is the caller's warn-once latch. It is a parameter, not a
 * module global: a module-level latch is shared by every mounted chat (a
 * degraded warning in one pane silences the other) and survives between tests,
 * making assertion order load-bearing.
 */
async function preflightTurnToken(degradedWarned: { current: boolean }): Promise<string | null> {
  let fresh: boolean;
  try {
    fresh = await KeyCloakService.ensureFreshToken(TURN_TOKEN_MIN_VALIDITY_S);
  } catch (err) {
    // `ensureFreshToken` resolves false rather than rejecting on the paths it
    // handles itself, but a rejection must still never escape: send()'s
    // callers do not await/catch its promise (see failPreflight), so an
    // escaping rejection strands the preflight lock and silently drops every
    // later send. Report it as a refusal instead.
    //
    // Never an EMPTY string: `??` does not substitute for `""`, and both call
    // sites test truthiness — so `new Error("")` (or a bare `throw ""`, which
    // keycloak-js does) would read as "no problem" and start the very turn this
    // path exists to refuse.
    const detail = (err as Error)?.message || String(err) || "";
    return detail.trim() || "the session token could not be refreshed";
  }
  if (fresh) {
    degradedWarned.current = false;
    return null;
  }
  const secondsLeft = KeyCloakService.GetTokenSecondsLeft();
  if (secondsLeft !== null && secondsLeft < TURN_TOKEN_HARD_FLOOR_S) {
    return `your session token expires in ${Math.max(0, Math.floor(secondsLeft))}s and could not be refreshed — check your connection or sign in again`;
  }
  // Once per TRANSITION into the degraded state, not once per send: during a
  // Keycloak outage every retried send lands here, and keycloak-js emits its
  // own warning per attempt — repeating this one would bury the hard refusal
  // that eventually matters under interleaved duplicates.
  if (!degradedWarned.current) {
    degradedWarned.current = true;
    console.warn(
      `[useChatSse] token refresh failed; proceeding with ~${secondsLeft === null ? "unbounded" : Math.floor(secondsLeft)}s of token validity`,
    );
  }
  return null;
}

/**
 * Re-check the hard floor after the unbounded pre-stream awaits, taking one
 * more refresh before refusing.
 *
 * Why the re-check: `preflightTurnToken` certifies headroom BEFORE
 * `flushPendingWrites` and prepare-execution, neither of which is time-bounded.
 * A slow control-plane can put minutes between the certificate and the bearer
 * actually going on the wire, so the go/no-go decision has to be taken again at
 * the wire. Re-reading the token string alone could not detect this — only the
 * remaining lifetime can.
 *
 * Why it refreshes instead of refusing outright: being under the floor here is
 * the ORDINARY state on a realm whose access tokens live less than
 * TURN_TOKEN_MIN_VALIDITY_S. The preflight can never reach its target there, so
 * it deliberately proceeds degraded (see `degradedWarned` above) — and a
 * refuse-only gate at the wire would turn that designed-for band into a hard
 * failure on precisely the realms it exists for. The cost is one round trip, in
 * a case that is rare on a normal realm and is already the slow path.
 *
 * The verdict is always the MEASURED lifetime afterwards, never the refresh's
 * own boolean: `ensureFreshToken` answers "is THIS caller's headroom
 * satisfied?", and its rejection is not a verdict either — a refresh that
 * raised after storing a new token still cleared the floor. Returns a
 * user-facing message when the turn must not start.
 */
async function verifyTokenStillUsable(): Promise<string | null> {
  const before = KeyCloakService.GetTokenSecondsLeft();
  // `null` = no floor to enforce (dev token, or no token parsed yet). The
  // preflight already made that call and let the turn through; this gate must
  // not second-guess it.
  if (before === null || before >= TURN_TOKEN_HARD_FLOOR_S) return null;

  try {
    // The FLOOR, not TURN_TOKEN_MIN_VALIDITY_S. At the wire the only question
    // left is whether the bearer survives admission and the first tool call;
    // asking for the full turn-start headroom on a short-lifespan realm would
    // report "not fresh" for a refresh that had in fact just cleared the floor.
    await KeyCloakService.ensureFreshToken(TURN_TOKEN_HARD_FLOOR_S);
  } catch {
    // Never a verdict on its own — the re-read below decides. Swallowed for the
    // same reason `preflightTurnToken` catches: send()'s callers do not await
    // its promise, so an escaping rejection would strand the preflight lock.
  }

  const after = KeyCloakService.GetTokenSecondsLeft();
  if (after === null || after >= TURN_TOKEN_HARD_FLOOR_S) return null;
  return `your session token expired while this turn was being prepared (${Math.max(0, Math.floor(after))}s left) — please try again`;
}

// ── SSE event union ───────────────────────────────────────────────────────────

type AnyRuntimeEvent =
  | ({ kind: "steered_user_message" } & SteeredUserMessageRuntimeEvent)
  | ({ kind: "assistant_delta" } & AssistantDeltaRuntimeEvent)
  | ({ kind: "awaiting_human" } & AwaitingHumanRuntimeEvent)
  | ({ kind: "final" } & FinalRuntimeEvent)
  | ({ kind: "node_error" } & NodeErrorRuntimeEvent)
  | ({ kind: "status" } & StatusRuntimeEvent)
  | ({ kind: "thought_start" } & ThoughtStartEvent)
  | ({ kind: "thought_delta" } & ThoughtDeltaEvent)
  | ({ kind: "thought_end" } & ThoughtEndEvent)
  | ({ kind: "tool_call" } & ToolCallRuntimeEvent)
  | ({ kind: "tool_result" } & ToolResultRuntimeEvent)
  | ({ kind: "session_title" } & SessionTitleRuntimeEvent)
  | ({ kind: "turn_persisted" } & TurnPersistedEvent)
  | ({ kind: "execution_error" } & RuntimeErrorEvent)
  | ({ kind: "content_policy_explanation" } & ContentPolicyExplanationRuntimeEvent)
  | ({ kind: "execution_interrupted" } & ExecutionInterruptedRuntimeEvent);

/** The user's answer to an interrupted Graph run, sent with the next turn. */
export type InterruptedRunChoice = {
  action: NonNullable<RuntimeExecuteRequest["interrupted_action"]>;
  interruptionId?: string;
};

class RuntimeHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly limitChars?: number,
    readonly actualChars?: number,
    message = `Runtime request failed (${status})`,
  ) {
    super(message);
    this.name = "RuntimeHttpError";
  }
}

// Only an HTTP refusal's detail is shown; network failures keep the generic notice.
function preparationRefusal(error: unknown): string | undefined {
  const { status, detail } = normalizeApiError(error);
  return status === undefined ? undefined : detail;
}

// Preparation and execution must agree, even if an old toggle is still in the composer context.
function requestedModel({ reasoning, reasoning_effort: effort, ...context }: RuntimeContext = {}) {
  return {
    context: effort == null ? { ...context, reasoning } : { ...context, reasoning_effort: effort },
    preparation: {
      modelSourceId: context.model_choice?.source_id,
      modelUpstreamId: context.model_choice?.upstream_model_id,
      ...(effort == null ? { reasoning: reasoning === true } : { reasoningEffort: effort }),
    },
  };
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

async function runtimeHttpError(response: Response): Promise<RuntimeHttpError> {
  await handlePlatformAccessResponse(response);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return new RuntimeHttpError(response.status);
  }
  const rawDetail = recordValue(body)?.detail;
  const detail = recordValue(rawDetail);
  // FastAPI validation errors include input/ctx: never serialize those into
  // notifications or logs. Only the explicit diagnostic message is displayed.
  const message =
    typeof rawDetail === "string"
      ? rawDetail
      : Array.isArray(rawDetail)
        ? rawDetail
            .map((issue) => recordValue(issue)?.msg)
            .filter((msg): msg is string => typeof msg === "string")
            .join("; ") || undefined
        : typeof detail?.message === "string"
          ? detail.message
          : undefined;
  return new RuntimeHttpError(
    response.status,
    typeof detail?.code === "string" ? detail.code : undefined,
    typeof detail?.limit_chars === "number" ? detail.limit_chars : undefined,
    typeof detail?.actual_chars === "number" ? detail.actual_chars : undefined,
    message,
  );
}

// ── HITL event/payload (#2216) ──────────────────────────────────────────────
//
// Explicit types based on the generated runtime `HumanInputRequest` contract.
// `interrupt_id` (LangGraph's own Interrupt.id) is the resume identity for
// ReAct and Graph agents alike.

export type RuntimeHitlPayload = HumanInputRequest;

export type HitlBatchAnswer = {
  event: RuntimeAwaitingHumanEvent;
  answer: string | boolean | undefined;
  freeText?: string;
  skipped: boolean;
};

export type RuntimeAwaitingHumanEvent = {
  type?: "awaiting_human";
  session_id: string;
  exchange_id: string;
  payload: RuntimeHitlPayload;
};

// ── Public API ────────────────────────────────────────────────────────────────

export type ChatSseCallbacks = {
  onSessionTitle?: (sessionId: string) => void;
  onBindDraftAgentToSessionId?: (sessionId: string) => void;
  onTurnPersisted?: (sessionId: string) => void;
  /** A turn that kept streaming after its view left has ended; `messages` is its full thread. */
  onBackgroundTurnSettled?: (sessionId: string, messages: ChatMessage[]) => void;
  onHitlUnavailable?: (sessionId: string) => void;
  onAwaitingHuman?: (event: RuntimeAwaitingHumanEvent) => void;
  onError?: (message: string, code?: string, inline?: boolean, summary?: string) => void;
  onPreparation?: (preparation: ExecutionPreparation) => void;
  /**
   * Fires the instant this turn actually starts — right before the
   * optimistic user message is created and streaming begins, once
   * prepare-execution has succeeded. Callers use this (not a fixed point
   * before send() is even called) to clear composer input/attachments, so a
   * prepare-execution failure (flush barrier, 404/503/network) never wipes
   * text or attachments the user still needs for a retry. Deliberately a
   * distinct, positive-only signal rather than a second error callback: by
   * default (this never firing) nothing has been cleared, so there is
   * nothing to "undo" on failure — no `onPreparationFailed` needed, `onError`
   * already covers showing the failure itself.
   */
  onTurnStarted?: () => void;
  /** Restores an ordinary composer draft after a runtime length rejection. */
  onTurnRejected?: (draft: string, sessionId: string) => void;
  /** Reads current navigation ownership before applying late turn side effects. */
  isTurnCurrent?: (sessionId: string) => boolean;
  isExecutionAllowed?: () => boolean;
  /**
   * Ordering barrier awaited immediately before prepare-execution, keyed on
   * the session id this turn is about to use. Lets the caller flush any
   * in-flight session writes (row creation, context-prompt PATCH) for THAT
   * session so the control-plane resolves chat context from the freshly
   * persisted session instead of a stale/empty set on the first turn.
   *
   * Resolves `false` when any tracked write failed — `send()` must then abort
   * before calling prepare-execution rather than proceed against a session
   * the caller's own writes never actually committed to.
   */
  flushPendingWrites?: (sessionId: string) => Promise<boolean>;
};

/**
 * SSE chat transport for managed agent instances.
 *
 * - Calls control-plane /prepare-execution before each send to resolve the runtime URLs
 *   and context prompt (no signed grant — the pod authorizes via validated identity and the Control Plane turn context).
 * - POSTs to the runtime execute_stream_url using fetch() with SSE response parsing.
 * - Maps RuntimeEvent frames (assistant_delta, final, tool_call, …) onto a flat ChatMessage[].
 * - Supports HITL resume via sendHitlResume().
 */
export function useChatSse(
  params: {
    agentInstanceId: string;
    teamId: string;
    spaceId?: string;
  } & ChatSseCallbacks,
) {
  const {
    agentInstanceId,
    spaceId = "",
    onError,
    onPreparation,
    onHitlUnavailable,
    onTurnStarted,
    onTurnRejected,
    isTurnCurrent,
    isExecutionAllowed,
    flushPendingWrites,
  } = params;

  const [prepareExecution] = usePrepareExecutionMutation();
  const [recordChatStreamStop] = useRecordChatStreamStopMutation({ selectFromResult: () => ({}) });
  const { i18n } = useTranslation();

  const reportRequestError = useCallback(
    (error: unknown, fallback: string) => {
      const { code } = normalizeApiError(error);
      onError?.(code === "agent_configuration_changed" ? i18n.t("chatbot.agentConfigurationChanged") : fallback, code);
    },
    [onError, i18n],
  );

  const abortRef = useRef<AbortController | null>(null);
  // Synchronous reentrancy lock for the preflight phase of send() (token
  // refresh → flush → prepare-execution, i.e. everything before
  // onTurnStarted). Checked and set BEFORE any await, so two Enters fired
  // back to back can never both reach prepare-execution — the second is
  // dropped outright, not turned into a cancel/replace of the first. Once
  // the preflight succeeds and the turn genuinely starts, this is released
  // and the existing "a new send() aborts the current stream" behavior
  // (via abortRef) takes back over, unchanged.
  //
  // Holds the OWNING attempt's own AbortController, not a bare boolean —
  // ownership matters because an aborted attempt can resume its cleanup
  // (releasePreflightLock, below) arbitrarily late, well after a later
  // send() has already become the current owner. A boolean flag would let
  // that stale cleanup wrongly clear the NEW owner's lock (the exact bug: A
  // aborted, B starts, A's suspended await resumes and releases B's lock,
  // letting a third send() sneak in concurrently with B). Comparing against
  // `ac` — this attempt's own controller — makes a late cleanup a no-op
  // once someone else owns the slot.
  const preflightOwnerRef = useRef<AbortController | null>(null);
  // Per-hook warn-once latch for the degraded token preflight (see
  // `preflightTurnToken`), so two mounted chats do not silence each other.
  const degradedTokenWarnedRef = useRef(false);
  // A deliberate Stop is never offered back as an interrupted run: the next
  // send in that session restarts instead. Survives session switches.
  const stoppedSessionsRef = useRef(new Set<string>());
  const turnSessionRef = useRef<string | null>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  const steeringSubmissionsRef = useRef(new Map<string, Promise<"accepted" | "rejected" | "uncertain">>());
  // The streamed turn this view renders, if any (see backgroundTurns.ts).
  const liveTurnRef = useRef<LiveTurn | null>(null);
  const callbacksRef = useRef<ChatSseCallbacks>(params);
  callbacksRef.current = params;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [waitResponse, setWaitResponse] = useState(false);

  const host = useMemo<TurnHost>(
    () => ({
      read: () => messagesRef.current,
      write: (next) => {
        messagesRef.current = next;
        setMessages([...next]);
      },
      callbacks: () => callbacksRef.current,
      finish: (turn) => {
        if (liveTurnRef.current === turn) liveTurnRef.current = null;
        // Stop and a replacing send take the slot before aborting. Still owning
        // it after an abort means abortTurn() on deletion: release the composer here.
        const owned = abortRef.current === turn.controller;
        if (owned) abortRef.current = null;
        if (!turn.controller.signal.aborted || owned) setWaitResponse(false);
      },
    }),
    [],
  );

  // Leaving the thread: a started turn on a real session keeps streaming in the
  // background; anything else (a preflight, a draft) is cancelled as before.
  const releaseCurrentTurn = useCallback(() => {
    const turn = liveTurnRef.current;
    liveTurnRef.current = null;
    turnSessionRef.current = null;
    if (turn && turn.host === host && abortRef.current === turn.controller && turn.sessionId !== "draft") {
      detachTurn(turn);
    } else {
      abortRef.current?.abort();
    }
    abortRef.current = null;
    preflightOwnerRef.current = null;
  }, [host]);
  // Chat-turn controls (CAPAB-01 #1976, RFC §3.3/§3.7) — supersedes the retired
  // `effectiveChatOptions`. Populated by prepare-execution; the composer
  // resolves each descriptor's `widget` id against the chat-turn-control
  // registry (plugin first, then the capability-agnostic stock kit).
  const dispatch = useDispatch();
  const [preparationUnavailable, setPreparationUnavailable] = useState(false);
  const [preparationErrorDetail, setPreparationErrorDetail] = useState<string>();
  const preparationGeneration = useRef(0);
  const [preparation, setPreparation] = useState<ExecutionPreparation>();
  const [chatControls, setChatControls] = useState<ChatControlDescriptor[]>([]);
  const [maxChatInputChars, setMaxChatInputChars] = useState<number | undefined>();

  useEffect(() => releaseCurrentTurn, [releaseCurrentTurn]);

  const setAll = useCallback((next: ChatMessage[]) => {
    messagesRef.current = next;
    setMessages(next);
  }, []);

  // Applies a prepare-execution response's session-scoped side effects, shared
  // by the eager open-time prep, every send(), and HITL resume.
  const applyPreparation = useCallback(
    (prep: ExecutionPreparation) => {
      if (prep.space_id !== spaceId || prep.agent_instance_id !== agentInstanceId || !prep.supports_streaming) {
        throw new Error("Execution preparation does not match the selected instance");
      }
      onPreparation?.(prep);
      setPreparationUnavailable(false);
      setPreparationErrorDetail(undefined);
      setPreparation(prep);
      setChatControls(prep.chat_controls);
      setMaxChatInputChars(
        typeof prep.max_chat_input_chars === "number" && prep.max_chat_input_chars > 0
          ? prep.max_chat_input_chars
          : undefined,
      );
    },
    [spaceId, agentInstanceId, onPreparation],
  );

  const reset = useCallback(() => {
    console.debug("[useChatSse] reset() called — clearing all state");
    // An explicit reset always frees the preflight slot for the next send() —
    // unconditional, unlike releasePreflightLock's ownership-checked release,
    // because this IS the current owner's cancellation, issued from outside.
    releaseCurrentTurn();
    setWaitResponse(false);
    setAll([]);
    preparationGeneration.current += 1;
    setPreparationUnavailable(false);
    setPreparationErrorDetail(undefined);
    setPreparation(undefined);
    setChatControls([]);
    setMaxChatInputChars(undefined);
  }, [setAll, releaseCurrentTurn]);

  const startTurn = useCallback(
    (sessionId: string, controller: AbortController): LiveTurn => {
      const turn: LiveTurn = {
        sessionId,
        scope: { actor: KeyCloakService.GetSessionIdentity(), spaceId, agentInstanceId },
        controller,
        thoughts: new Map(),
        host,
        messages: [],
        detachedCallbacks: {},
      };
      liveTurnRef.current = turn;
      registerTurn(turn);
      return turn;
    },
    [host, spaceId, agentInstanceId],
  );

  // Re-attaches the session's turn that kept streaming while this view was
  // elsewhere. Returns whether one was adopted.
  const adoptBackgroundTurn = useCallback(
    (sessionId: string): boolean => {
      const turn = takeDetachedTurn(sessionId);
      if (!turn) return false;
      if (
        turn.scope.actor !== KeyCloakService.GetSessionIdentity() ||
        turn.scope.spaceId !== spaceId ||
        turn.scope.agentInstanceId !== agentInstanceId
      ) {
        turn.controller.abort();
        return false;
      }
      turn.host = host;
      liveTurnRef.current = turn;
      abortRef.current = turn.controller;
      turnSessionRef.current = sessionId;
      setAll(turn.messages);
      setWaitResponse(true);
      return true;
    },
    [host, setAll, spaceId, agentInstanceId],
  );
  const replaceAllMessages = useCallback((msgs: ChatMessage[]) => setAll(msgs), [setAll]);
  // A turn the runtime refused before running: its optimistic bubble goes away.
  const dropOptimisticTurn = useCallback((exchangeId: string) => {
    messagesRef.current = messagesRef.current.filter(
      (message) => !(message.exchange_id === exchangeId && message.metadata?.extras?.optimistic_user === true),
    );
    setMessages([...messagesRef.current]);
  }, []);

  const abort = useCallback(() => {
    console.debug("[useChatSse] abort() called — clearing waitResponse");
    const controller = abortRef.current;
    const turn = liveTurnRef.current;
    const traceStopTarget = turn && turn.controller === controller ? turn.traceStopTarget : undefined;
    controller?.abort();
    abortRef.current = null;
    // Otherwise an explicit Stop during preflight would leave the lock held
    // forever, blocking every subsequent Send. Unconditional for the same
    // reason as in reset() above.
    preflightOwnerRef.current = null;
    if (turnSessionRef.current) {
      stoppedSessionsRef.current.add(turnSessionRef.current);
    }
    setWaitResponse(false);
    if (traceStopTarget) {
      void (async () => {
        const { error } = await recordChatStreamStop(traceStopTarget);
        // Admission can still be in flight when Stop aborts the request.
        if (error && "status" in error && (error.status === 404 || error.status === 503)) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          if (turn.scope.actor === KeyCloakService.GetSessionIdentity()) await recordChatStreamStop(traceStopTarget);
        }
      })();
    }
  }, [recordChatStreamStop]);

  // Parse one SSE block and dispatch it to the turn's thread + callbacks. Reads
  // nothing from this hook: the turn may be detached or adopted by another view.
  const processEvent = useCallback(
    (
      event: AnyRuntimeEvent,
      ctx: {
        exchangeId: string;
        turn: LiveTurn;
        preparedModel?: RuntimeContext["model_choice"];
        rankRef: { current: number };
        deltaRankRef: { current: number | null };
      },
    ) => {
      const { exchangeId, turn, rankRef, deltaRankRef } = ctx;
      const { sessionId, thoughts } = turn;
      const { onAwaitingHuman, onBindDraftAgentToSessionId, onTurnPersisted, onTurnRejected, onError } =
        turnCallbacks(turn);
      const ts = new Date().toISOString();

      const emit = (msg: ChatMessage) => writeTurnMessages(turn, upsertOne(readTurnMessages(turn), msg));
      const takeRank = (rank?: number | null) => {
        const resolved = rank ?? rankRef.current;
        rankRef.current = Math.max(rankRef.current, resolved + 1);
        return resolved;
      };

      // Emit one streaming "thought" trace message. The start/delta/end handlers
      // share the same envelope and differ only in rank, accumulated text, and extras.
      const emitThought = (rank: number, text: string, extras: Record<string, unknown>) =>
        emit({
          session_id: sessionId,
          exchange_id: exchangeId,
          rank,
          timestamp: ts,
          role: "assistant",
          channel: "thought",
          parts: [{ type: "text", text }],
          metadata: { extras },
        });

      switch (event.kind) {
        case "session_title": {
          if (event.session_id === sessionId && turn.scope.actor === KeyCloakService.GetSessionIdentity()) {
            turnCallbacks(turn).onSessionTitle?.(sessionId);
          }
          break;
        }
        case "steered_user_message": {
          const existing = readTurnMessages(turn).find(
            (message) => message.metadata?.extras?.steered_message_id === event.message_id,
          );
          const rank = takeRank(event.rank);
          emit({
            session_id: sessionId,
            exchange_id: exchangeId,
            rank,
            timestamp: existing?.timestamp ?? ts,
            role: "user",
            channel: "final",
            parts: [{ type: "text", text: event.content }],
            metadata: {
              extras: { attachments: [], steered_message_id: event.message_id, steering_state: "delivered" },
            },
          });
          break;
        }
        case "assistant_delta": {
          if (deltaRankRef.current === null) {
            deltaRankRef.current = rankRef.current++;
          }
          emit({
            session_id: sessionId,
            exchange_id: exchangeId,
            rank: deltaRankRef.current,
            timestamp: ts,
            role: "assistant",
            channel: "final",
            parts: [{ type: "text", text: event.delta }],
            metadata: { extras: { streaming_delta: true } },
          });
          break;
        }

        case "final": {
          dispatch(enhancedControlPlaneApi.util.invalidateTags(["McpOAuthConnections"]));
          turn.completed = true;
          const diagrams = event.ui_parts?.flatMap((part) => {
            const ref = diagramPart(part);
            return ref ? [ref] : [];
          });
          if (diagrams?.length) {
            dispatch(deliverDiagrams({ sessionId, refs: diagrams }));
            dispatch(technicalDiagramCapabilityApi.util.invalidateTags([{ type: "DiagramList", id: sessionId }]));
            if (turn.host)
              dispatch(requestSidePanelOpen({ capabilityId: DIAGRAM_CAPABILITY, widget: DIAGRAM_CAPABILITY }));
          }

          // `final` is the only reliable end-of-turn signal on this stream (see
          // agent_app.py's `execute_stream` docstring) — the contract's
          // `turn_persisted` event is defined but never actually emitted, so the
          // session's activity timestamp/list position must be refreshed here
          // instead of waiting on that dead event.
          onTurnPersisted?.(sessionId);
          // Authoritative frame — replaces any accumulated delta at the same rank.
          const rank = takeRank(event.rank);
          const parts: ChatMessage["parts"] = [{ type: "text", text: event.content ?? "" }];
          if (event.ui_parts?.length) {
            for (const p of event.ui_parts) {
              parts.push(p as unknown as ChatMessage["parts"][number]);
            }
          }
          emit({
            session_id: sessionId,
            exchange_id: exchangeId,
            rank,
            timestamp: ts,
            role: "assistant",
            channel: "final",
            parts,
            metadata: {
              forkable: event.forkable === true,
              model: event.model_name ?? null,
              // Display fallback for streams carrying only a provider alias.
              // Capture this send's preparation, never the current composer selection.
              model_choice: event.model_choice ?? (event.model_name ? ctx.preparedModel : undefined),
              finish_reason: event.finish_reason ?? null,
              sources: event.sources ?? [],
              token_usage: event.token_usage
                ? {
                    input_tokens: event.token_usage["input_tokens"] ?? 0,
                    output_tokens: event.token_usage["output_tokens"] ?? 0,
                    total_tokens: event.token_usage["total_tokens"] ?? 0,
                    cache_read_tokens: event.token_usage["cache_read_tokens"],
                  }
                : null,
              context_tokens: event.context_tokens ?? null,
              extras: {},
            },
          });
          break;
        }

        case "tool_call": {
          console.debug(`[useChatSse] tool_call name=${event.tool_name} call_id=${event.call_id}`);
          emit({
            session_id: sessionId,
            exchange_id: exchangeId,
            rank: takeRank(event.rank),
            timestamp: ts,
            role: "assistant",
            channel: "tool_call",
            parts: [
              {
                type: "tool_call",
                call_id: event.call_id,
                name: event.tool_name,
                display_name: event.display_name,
                args: event.arguments ?? {},
              },
            ],
          });
          break;
        }

        case "tool_result": {
          console.debug(`[useChatSse] tool_result call_id=${event.call_id} failure=${event.failure?.code ?? "none"}`);
          const toolResultParts: ChatMessage["parts"] = [
            {
              type: "tool_result",
              call_id: event.call_id,
              failure: event.failure ?? null,
              content: event.content ?? "",
              latency_ms: event.latency_ms ?? null,
            },
          ];
          if (event.ui_parts?.length) {
            for (const p of event.ui_parts) {
              toolResultParts.push(p as unknown as ChatMessage["parts"][number]);
            }
          }
          emit({
            session_id: sessionId,
            exchange_id: exchangeId,
            rank: takeRank(event.rank),
            timestamp: ts,
            role: "tool",
            channel: "tool_result",
            parts: toolResultParts,
            metadata: {
              sources: event.sources ?? [],
              ...(event.image_reference ? { extras: { image_reference: event.image_reference } } : {}),
            },
          });
          break;
        }

        case "awaiting_human": {
          turn.awaitingInput = true;
          if (
            event.token_usage ||
            event.sources?.length ||
            event.ui_parts?.length ||
            event.model_name ||
            event.context_tokens != null
          ) {
            emit({
              session_id: sessionId,
              exchange_id: exchangeId,
              rank: takeRank(event.pause_metadata_rank),
              timestamp: ts,
              role: "system",
              channel: "system_note",
              parts: [],
              metadata: {
                model: event.model_name ?? null,
                token_usage: event.token_usage ?? null,
                context_tokens: event.context_tokens ?? null,
                sources: event.sources ?? [],
                ui_parts: event.ui_parts ?? [],
                extras: { pause_metadata: true },
              },
            });
          }
          const occurrenceId = event.request.occurrence_id ?? event.request.interrupt_id;
          const alreadyRecorded =
            occurrenceId &&
            readTurnMessages(turn).some(
              (message) =>
                message.session_id === sessionId &&
                message.exchange_id === exchangeId &&
                message.channel === "hitl_request" &&
                message.parts.some(
                  (part) => part.type === "hitl_request" && (part.occurrence_id ?? part.interrupt_id) === occurrenceId,
                ),
            );
          if (!alreadyRecorded) {
            emit({
              session_id: sessionId,
              exchange_id: exchangeId,
              rank: takeRank(event.rank),
              timestamp: ts,
              role: "system",
              channel: "hitl_request",
              parts: [
                {
                  type: "hitl_request",
                  stage: event.request.stage,
                  title: event.request.title,
                  question: event.request.question ?? event.request.title ?? "HITL pause",
                  choices: (event.request.choices ?? []).map(({ id, label }) => ({ id, label })),
                  free_text: event.request.free_text ?? false,
                  interrupt_id: event.request.interrupt_id,
                  occurrence_id: event.request.occurrence_id,
                  pending_calls: event.request.pending_calls ?? [],
                },
              ],
            });
          }
          const hitl: RuntimeAwaitingHumanEvent = {
            type: "awaiting_human",
            session_id: sessionId,
            exchange_id: exchangeId,
            payload: {
              title: event.request.title ?? null,
              question: event.request.question ?? null,
              choices: event.request.choices ?? [],
              free_text: event.request.free_text ?? false,
              stage: event.request.stage ?? null,
              // The pause's resume identity (#2216) — LangGraph's own
              // Interrupt.id, required back on resume so the backend can
              // reject a stale/duplicate response.
              interrupt_id: event.request.interrupt_id ?? null,
              occurrence_id: event.request.occurrence_id ?? null,
              metadata: event.request.metadata,
              // Tool calls this prompt gates (#2177 batching — one combined
              // interrupt can cover several calls at once). Lets the trace
              // correlate every one of them, not just a single call_id.
              pending_calls: event.request.pending_calls ?? [],
            },
          };
          onAwaitingHuman?.(hitl);
          break;
        }

        case "execution_interrupted": {
          turn.awaitingInput = true;
          // Nothing ran: drop the optimistic message, give the draft back, and
          // offer the choice on the human-input card.
          writeTurnMessages(
            turn,
            readTurnMessages(turn).filter(
              (message) => !(message.exchange_id === exchangeId && message.metadata?.extras?.optimistic_user === true),
            ),
          );
          onTurnRejected?.("", sessionId);
          const step = String(event.request.metadata?.node_title ?? event.request.metadata?.node_id ?? "");
          onAwaitingHuman?.({
            type: "awaiting_human",
            session_id: sessionId,
            exchange_id: exchangeId,
            payload: {
              ...event.request,
              title: i18n.t("chatbot.interruptedRun.title", { step }),
              question: i18n.t("chatbot.interruptedRun.question"),
              choices: [
                { id: "continue", label: i18n.t("chatbot.interruptedRun.continue") },
                { id: "restart", label: i18n.t("chatbot.interruptedRun.restart") },
                { id: "later", label: i18n.t("chatbot.interruptedRun.later") },
              ],
              metadata: { ...event.request.metadata, interruption_id: event.interruption_id },
            },
          });
          break;
        }

        case "turn_persisted": {
          onBindDraftAgentToSessionId?.(event.session_id);
          onTurnPersisted?.(event.session_id);
          break;
        }

        case "node_error": {
          onError?.(event.error_message);
          break;
        }

        case "thought_start": {
          if (event.phase === "tool_use") break;
          const rank = takeRank(event.rank);
          console.debug(
            `[useChatSse] thought_start id=${event.thought_id} phase=${event.phase} title="${event.title ?? ""}"`,
          );
          thoughts.set(event.thought_id, {
            rank,
            text: "",
            phase: event.phase,
            title: event.title,
            source: event.source,
          });
          emitThought(rank, "", {
            thought_id: event.thought_id,
            phase: event.phase,
            title: event.title ?? null,
            source: event.source ?? null,
            streaming_delta: true,
          });
          break;
        }

        case "thought_delta": {
          const buf = thoughts.get(event.thought_id);
          if (!buf) break;
          buf.text += event.delta;
          emitThought(buf.rank, buf.text, {
            thought_id: event.thought_id,
            phase: buf.phase,
            title: buf.title ?? null,
            source: buf.source ?? null,
            streaming_delta: true,
          });
          break;
        }

        case "thought_end": {
          const buf = thoughts.get(event.thought_id);
          console.debug(
            `[useChatSse] thought_end id=${event.thought_id} buf_found=${!!buf} open_ids=[${[...thoughts.keys()].join(",")}]`,
          );
          if (!buf) break;
          thoughts.delete(event.thought_id);
          emitThought(buf.rank, buf.text, {
            thought_id: event.thought_id,
            phase: buf.phase,
            title: buf.title ?? null,
            source: buf.source ?? null,
            conclusion: event.conclusion ?? null,
            duration_ms: event.duration_ms ?? null,
          });
          break;
        }

        case "execution_error": {
          dispatch(enhancedControlPlaneApi.util.invalidateTags(["McpOAuthConnections"]));
          turn.completed = false;
          turn.awaitingInput = false;
          const message = event.message ?? i18n.t("rework.chatTrace.failure.unexpected");
          console.error(`[useChatSse] execution_error received — ${message}`);
          turn.waitingForContentExplanation = event.content_policy_reason === "thales_data_protection";
          if (event.content_notice) {
            writeTurnMessages(
              turn,
              readTurnMessages(turn).filter(
                (message) =>
                  !(
                    message.exchange_id === exchangeId &&
                    message.role === "assistant" &&
                    message.channel === "final" &&
                    message.metadata?.extras?.streaming_delta
                  ),
              ),
            );
            deltaRankRef.current = null;
          }
          // Close any thoughts that are still open so they don't blink forever.
          for (const [thoughtId, buf] of thoughts.entries()) {
            emit({
              session_id: sessionId,
              exchange_id: exchangeId,
              rank: buf.rank,
              timestamp: ts,
              role: "assistant",
              channel: "thought",
              parts: [{ type: "text", text: buf.text }],
              metadata: {
                extras: {
                  thought_id: thoughtId,
                  phase: buf.phase,
                  title: buf.title ?? null,
                  conclusion: "Error",
                  duration_ms: null,
                },
              },
            });
          }
          thoughts.clear();
          // Persist the crash in the chain of thought as an error entry (not
          // just the transient toast), marked like the runtime's stored row:
          // the platform wrote the sentence, so the trace shows it verbatim.
          emit({
            session_id: sessionId,
            exchange_id: exchangeId,
            rank: takeRank(event.rank),
            timestamp: ts,
            role: "system",
            channel: "error",
            parts: [{ type: "text", text: message }],
            metadata: {
              extras: { platform_written: true },
              support_error_ref: event.support_error_ref,
              trace_failure_category: event.trace_failure_category,
              content_notice: event.content_notice,
              content_context: event.content_context,
              content_policy_reason: event.content_policy_reason,
            },
          });
          onTurnPersisted?.(sessionId);
          if (!event.content_notice) {
            const inlineHttpError =
              Boolean(event.support_error_ref) && isInlineHttpFailure(event.trace_failure_category);
            onError?.(message, undefined, inlineHttpError);
          }
          break;
        }

        case "content_policy_explanation": {
          writeTurnMessages(
            turn,
            readTurnMessages(turn).map((message) =>
              message.exchange_id === exchangeId &&
              message.channel === "error" &&
              message.metadata?.support_error_ref === event.support_error_ref &&
              message.metadata.content_policy_reason === "thales_data_protection"
                ? { ...message, metadata: { ...message.metadata, content_policy_explanation: event.explanation } }
                : message,
            ),
          );
          break;
        }

        case "status":
          if (event.attachment_refs != null) {
            writeTurnMessages(
              turn,
              readTurnMessages(turn).map((message) =>
                message.exchange_id === exchangeId && message.role === "user" && message.channel === "final"
                  ? {
                      ...message,
                      metadata: {
                        ...message.metadata,
                        extras: { ...message.metadata?.extras, attachments: event.attachment_refs },
                      },
                    }
                  : message,
              ),
            );
          }
          if (event.skill_load) {
            const alreadyLoaded = readTurnMessages(turn).some(
              (message) =>
                message.exchange_id === exchangeId &&
                (message.metadata?.extras as Record<string, unknown> | undefined)?.skill_load &&
                ((message.metadata?.extras as Record<string, unknown>).skill_load as { load_id?: string }).load_id ===
                  event.skill_load?.load_id,
            );
            if (!alreadyLoaded)
              emit({
                session_id: sessionId,
                exchange_id: exchangeId,
                rank: takeRank(event.rank),
                timestamp: ts,
                role: "system",
                channel: "system_note",
                parts: [{ type: "text", text: event.skill_load.name }],
                metadata: { extras: { skill_load: event.skill_load } },
              });
          }
          console.debug("[useChatSse] status:", event.status, event.detail);
          break;
      }
    },
    [i18n],
  );

  const streamToMessages = useCallback(
    async (
      body: RuntimeExecuteRequest,
      { execute_stream_url, inference }: ExecutionPreparation,
      token: string,
      exchangeId: string,
      turn: LiveTurn,
      // Fired once the runtime has ACCEPTED the request (2xx, stream opening).
      // `sendHitlResume` needs to distinguish "the runtime never took this
      // resume" (fetch rejected, or a 401/502/503 response) from "it ran and
      // then failed mid-stream" — only the first may put the HITL prompt back.
      onAccepted?: () => void,
    ): Promise<void> => {
      const url = runtimeExecuteStreamPath(execute_stream_url);
      const { signal } = turn.controller;
      const segmentId = uuidv4();
      turn.traceStopTarget = { spaceId: turn.scope.spaceId, sessionId: turn.sessionId, segmentId };
      const reportInterruption = (error?: unknown) => {
        turn.interrupted = true;
        const { onError, isTurnCurrent } = turnCallbacks(turn);
        if (!signal.aborted && (error as Error)?.name !== "AbortError" && isTurnCurrent?.(turn.sessionId) !== false) {
          onError?.(
            i18n.t("chatbot.errors.streamInterrupted"),
            undefined,
            false,
            i18n.t("chatbot.errors.streamInterruptedSummary"),
          );
        }
      };
      console.debug(`[useChatSse] streamToMessages — resolved URL="${url}" signal.aborted=${signal.aborted}`);
      const response = await fetch(`${url}?content_context=1&content_explanation=1`, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Fred-Chat-Trace-Segment": segmentId,
        },
        body: JSON.stringify(body),
        signal,
      }).catch((error: unknown) => {
        turn.traceStopTarget = undefined;
        reportInterruption(error);
      });
      if (!response) return;

      console.debug(`[useChatSse] fetch response — status=${response.status} ok=${response.ok}`);
      if (!response.ok) {
        turn.traceStopTarget = undefined;
        throw await runtimeHttpError(response);
      }

      if (!response.body) {
        turn.traceStopTarget = undefined;
        reportInterruption();
        return;
      }

      onAccepted?.();

      // The runtime names the exchange once, on the response: the turn's live
      // messages, the optimistic user message included, take that name.
      const announced = response.headers.get(EXCHANGE_ID_HEADER);
      if (announced && announced !== exchangeId) {
        writeTurnMessages(
          turn,
          readTurnMessages(turn).map((message) =>
            message.exchange_id === exchangeId ? { ...message, exchange_id: announced } : message,
          ),
        );
        exchangeId = announced;
      }

      const visibleRanks = readTurnMessages(turn)
        .filter((message) => message.rank >= 0)
        .map((message) => message.rank);
      const resumeAnswers = (body.resume_payload as { answers?: unknown[] } | null | undefined)?.answers;
      const openingSlots = body.pending_message_id
        ? 1
        : body.resume_payload
          ? Array.isArray(resumeAnswers)
            ? resumeAnswers.length
            : 1
          : 0;
      const rankRef = {
        current: Math.max(-1, ...visibleRanks) + 1 + openingSlots,
      };
      const deltaRankRef: { current: number | null } = { current: null };

      let readError: unknown;
      const frames = parseSseFrames<AnyRuntimeEvent>(
        response.body,
        (raw) => console.warn("[useChatSse] Failed to parse SSE frame:", raw),
        (error) => {
          turn.interrupted = true;
          readError = error;
        },
      );
      let terminal = false;
      try {
        for await (const event of frames) {
          if (["final", "awaiting_human", "execution_interrupted", "execution_error"].includes(event.kind)) {
            terminal = true;
            turn.traceStopTarget = undefined;
          }
          processEvent(event, { exchangeId, turn, preparedModel: inference?.key, rankRef, deltaRankRef });
        }
      } catch (error) {
        turn.interrupted = true;
        throw error;
      } finally {
        turn.traceStopTarget = undefined;
      }
      if (!terminal) reportInterruption(readError);
    },
    [i18n, processEvent],
  );

  const send = useCallback(
    async (
      input: string,
      sessionId: string | null,
      runtimeContext?: RuntimeContext,
      turnOptions?: RuntimeExecuteRequest["turn_options"],
      interrupted?: InterruptedRunChoice,
      pendingMessageId?: string,
      attachments: readonly ChatAttachment[] = [],
      promptUses?: RuntimeExecuteRequest["prompt_uses"],
    ): Promise<boolean> => {
      const sendId = Math.random().toString(36).slice(2, 8);
      const stopped = stoppedSessionsRef.current.has(sessionId ?? "draft");
      const choice = interrupted ?? (stopped ? { action: "restart" as const } : undefined);
      const continuing = choice?.action === "continue";
      console.debug(
        `[useChatSse][${sendId}] send() START — sessionId=${sessionId ?? "null"} inputChars=${countUnicodeCodePoints(input)}`,
      );

      // Synchronous reentrancy lock — checked and acquired before the first
      // await. A second Enter fired while this call is still preflighting
      // is dropped here, outright: not cancelled, not merged, not queued.
      if (preflightOwnerRef.current) {
        console.debug(`[useChatSse][${sendId}] IGNORED — a send() is already preflighting`);
        return false;
      }

      if (abortRef.current) {
        console.debug(`[useChatSse][${sendId}] aborting previous in-flight request`);
        abortRef.current.abort();
      }
      const ac = new AbortController();
      abortRef.current = ac;
      preflightOwnerRef.current = ac;
      // Immediately non-reentrant, not only once prepare-execution succeeds —
      // the send button disables right away, matching the synchronous lock.
      setWaitResponse(true);

      // Releases the preflight lock on every early-return path below —
      // INCLUDING every error path (a rejected await must never leave the
      // lock or waitResponse stuck, or the composer becomes permanently
      // unusable). Ownership-checked: only touches preflightOwnerRef/
      // abortRef/waitResponse if THIS attempt (`ac`) still owns them. An
      // explicit abort()/reset() (Stop button, or a later attempt that took
      // over after this one was cancelled) may already have handed the slot
      // to someone else — this attempt's cleanup, however late it resumes,
      // must then be a complete no-op on shared state.
      const releasePreflightLock = () => {
        if (preflightOwnerRef.current === ac) {
          preflightOwnerRef.current = null;
        }
        if (abortRef.current === ac) {
          abortRef.current = null;
          setWaitResponse(false);
        }
      };

      // Uniform handling for every preflight-stage failure (token refresh,
      // write-barrier flush, prepare-execution + its synchronous response
      // processing): release this attempt's own state, then — unless the
      // failure is really just this attempt having been cancelled (Stop /
      // reset while the stage was in flight, in which case no toast is
      // shown for an intentional cancellation) — surface it via onError.
      // Always returns normally: no stage here is allowed to let a
      // rejection escape send() as an unhandled promise rejection, since
      // callers (handleSend) do not await/catch send()'s own promise.
      const failPreflight = (stage: string, err: unknown) => {
        releasePreflightLock();
        if (ac.signal.aborted) {
          console.debug(`[useChatSse][${sendId}] ${stage} settled after cancellation — no toast`);
          return;
        }
        // Extract a readable message. The prepare-execution stage rejects with
        // an RTK Query error ({ status, data }) or a SerializedError, neither of
        // which is a real Error nor has a usable `.message` — so the old
        // `String(err)` rendered "[object Object]" and hid the real failure.
        // normalizeApiError pulls the backend `detail`/network reason out of
        // those shapes; fall back to a real Error's message, then the HTTP
        // status, then a generic string — never "[object Object]".
        const normalized = normalizeApiError(err);
        const msg =
          normalized.detail ??
          (err instanceof Error ? err.message : undefined) ??
          (normalized.status !== undefined ? `HTTP ${normalized.status}` : "unexpected error");
        console.error(`[useChatSse][${sendId}] ${stage} failed — ${msg}`, err);
        reportRequestError(err, `Could not prepare this turn: ${msg}`);
      };

      const tokenProblem = await preflightTurnToken(degradedTokenWarnedRef);
      if (ac.signal.aborted) {
        console.debug(`[useChatSse][${sendId}] aborted during token refresh — never reaching onTurnStarted`);
        releasePreflightLock();
        return false;
      }
      if (tokenProblem) {
        failPreflight("token refresh", new Error(tokenProblem));
        return false;
      }
      // Ordering barrier: any in-flight session row creation and context-prompt
      // PATCH must commit before prepare-execution reads them, otherwise the
      // first turn is prepared from a stale/empty prompt set while the composer
      // chip already shows the new selection. No-op latency when already settled.
      // A `false` result means a tracked write failed — never call
      // prepare-execution against a session the caller's writes never actually
      // committed to; the failure already surfaced its own toast at the write
      // site, this just stops the turn from starting.
      let writesCommitted: boolean | undefined;
      try {
        writesCommitted = await flushPendingWrites?.(sessionId ?? "");
      } catch (err) {
        failPreflight("session write flush", err);
        return false;
      }
      if (ac.signal.aborted) {
        console.debug(`[useChatSse][${sendId}] aborted during flush — never reaching onTurnStarted`);
        releasePreflightLock();
        return false;
      }
      if (writesCommitted === false) {
        console.debug(`[useChatSse][${sendId}] aborting — a pending session write failed`);
        releasePreflightLock();
        return false;
      }

      console.debug(`[useChatSse][${sendId}] calling prepareExecution...`);
      let prep: ExecutionPreparation;
      let effectiveContext: RuntimeContext;
      let exchangeId: string;
      let effectiveSessionId: string;
      try {
        preparationGeneration.current += 1;
        const model = requestedModel(runtimeContext);
        prep = await prepareExecution({
          spaceId,
          agentInstanceId,
          ...(sessionId ? { sessionId } : {}),
          ...model.preparation,
        }).unwrap();
        if (ac.signal.aborted || isTurnCurrent?.(sessionId ?? "draft") === false || isExecutionAllowed?.() === false) {
          console.debug(`[useChatSse][${sendId}] aborted right after prepare-execution — never reaching onTurnStarted`);
          releasePreflightLock();
          return false;
        }
        console.debug(
          `[useChatSse][${sendId}] prepareExecution done — aborted=${ac.signal.aborted} execute_stream_url=${prep.execute_stream_url}`,
        );
        applyPreparation(prep);
        if (prep.model_error || !prep.inference) {
          onError?.(prep.model_error?.message ?? "Inference preparation is incomplete.");
          releasePreflightLock();
          return false;
        }

        // Weaver admission resolves authority from the canonical requested space.
        // The Control Plane binding supplies the team; the browser does not.
        // `language` rides the same way: it drives backend-rendered copy (e.g.
        // FredHitlMiddleware's approval prompt), which otherwise defaults to
        // English regardless of the UI's own locale — read live off i18next
        // (not memoized) so a mid-session language switch takes effect on the
        // very next turn, matching the existing pattern for voice transcription
        // (ManagedChatPage.tsx's handleTranscribeAudio).
        // The current preparation decides availability, even when the eager
        // control request has not populated React state before the first send.
        const askUserControl = prep.chat_controls?.find((control) => control.widget === "ask_user_toggle");
        const { ask_user: requestedAskUser, ...contextWithoutAskUser } = model.context;
        const askUserDefault = askUserControl?.params?.default;
        effectiveContext = {
          ...contextWithoutAskUser,
          ...(askUserControl
            ? { ask_user: requestedAskUser ?? (typeof askUserDefault === "boolean" ? askUserDefault : true) }
            : {}),
          space_id: spaceId,
          language: i18n.language?.split("-")[0] || undefined,
        };
        exchangeId = localExchangeId(uuidv4());
        effectiveSessionId = sessionId ?? "draft";
      } catch (err) {
        // Was previously unguarded: a rejection here (e.g. an unknown/foreign
        // session_id, an unreachable runtime source) propagated as an
        // unhandled promise rejection — silently dropping the turn with no
        // toast and `waitResponse` never set, so the composer looked idle
        // with no sign the message never sent.
        if (!ac.signal.aborted) {
          setPreparation(undefined);
          setChatControls([]);
          setPreparationUnavailable(true);
          setPreparationErrorDetail(preparationRefusal(err));
        }
        failPreflight("prepare-execution", err);
        return false;
      }

      // Last gate BEFORE the turn commits. Deliberately above `onTurnStarted`
      // and the optimistic user message: those clear the composer and paint the
      // message into the thread, so refusing after them would lose the user's
      // text AND leave an orphan message with an error and no reply. Everything
      // above this point is still undoable.
      const staleToken = await verifyTokenStillUsable();
      // The gate now awaits a refresh, so it is one more window in which the
      // user can cancel — re-check before committing, exactly as every other
      // await above does. `failPreflight` would stay silent on an aborted
      // signal, but it would not stop the turn from starting below.
      if (ac.signal.aborted || isTurnCurrent?.(effectiveSessionId) === false || isExecutionAllowed?.() === false) {
        console.debug(
          `[useChatSse][${sendId}] aborted during the wire-time token check — never reaching onTurnStarted`,
        );
        releasePreflightLock();
        return false;
      }
      if (staleToken) {
        failPreflight("token refresh", new Error(staleToken));
        return false;
      }

      // The turn is now genuinely starting. Preflight is over — release the
      // reentrancy lock so the existing "a new send() replaces the current
      // stream" behavior (via abortRef, below) governs from here on,
      // unchanged. This is also the caller's cue to clear composer
      // input/attachments; any earlier failure or cancellation returned
      // above without ever reaching this point, leaving them untouched.
      if (preflightOwnerRef.current === ac) {
        preflightOwnerRef.current = null;
      }
      turnSessionRef.current = effectiveSessionId;
      const turn = startTurn(effectiveSessionId, ac);
      // A continue sends no message: the composer keeps the user's draft.
      if (!continuing && !pendingMessageId) onTurnStarted?.();

      // Optimistic user message for immediate UI feedback before the first SSE frame.
      const userMsg: ChatMessage = {
        session_id: effectiveSessionId,
        exchange_id: exchangeId,
        rank:
          Math.max(-1, ...messagesRef.current.filter((message) => message.rank >= 0).map((message) => message.rank)) +
          1,
        timestamp: new Date().toISOString(),
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: input }],
        // The descriptor the caller put on the context also labels the
        // optimistic row, so the turn renders as its command from the first
        // frame rather than flashing the assembled prompt text.
        metadata: {
          extras: {
            optimistic_user: true,
            ...(turnOptions?.[DIAGRAM_CAPABILITY]
              ? { conversation_target_options: { [DIAGRAM_CAPABILITY]: turnOptions[DIAGRAM_CAPABILITY] } }
              : {}),
            attachments: attachments.map((a) => ({
              document_id: a.documentUid ?? null,
              content_id: null,
              name: a.name,
              mime: a.mime,
            })),
            ...(runtimeContext?.skills
              ? { skill_invocations: runtimeContext.skills }
              : runtimeContext?.skill
                ? { skill_invocation: runtimeContext.skill }
                : {}),
          },
          ...(runtimeContext?.command ? { command: runtimeContext.command } : {}),
          ...(runtimeContext?.mentions?.length ? { mentions: runtimeContext.mentions } : {}),
        },
      };
      if (!continuing && !pendingMessageId) {
        messagesRef.current = upsertOne(messagesRef.current, userMsg);
        setMessages([...messagesRef.current]);
      }
      console.debug(`[useChatSse][${sendId}] starting streamToMessages`);

      // Read as LATE as possible — right before the bearer goes on the wire.
      // Captured before `flushPendingWrites`/`prepare-execution` (neither
      // time-bounded), the preflight's freshness certificate could be a hundred
      // seconds stale by the time the stream opened, and any refresh those
      // awaits triggered would have been discarded.
      const token = KeyCloakService.GetToken() ?? "";

      const attachmentIds =
        continuing || pendingMessageId ? [] : attachments.flatMap((a) => (a.documentUid ? [a.documentUid] : []));
      let accepted = false;
      try {
        await streamToMessages(
          {
            agent_instance_id: agentInstanceId,
            input,
            session_id: sessionId,
            ...(pendingMessageId ? { pending_message_id: pendingMessageId } : {}),
            runtime_context: effectiveContext,
            ...(!continuing &&
            !pendingMessageId &&
            !runtimeContext?.command &&
            !runtimeContext?.skills?.length &&
            promptUses?.length
              ? { prompt_uses: promptUses }
              : {}),
            ...(attachmentIds.length ? { attachment_ids: attachmentIds } : {}),
            ...(turnOptions ? { turn_options: turnOptions } : {}),
            ...(choice ? { interrupted_action: choice.action, interruption_id: choice.interruptionId ?? null } : {}),
          },
          prep,
          token,
          exchangeId,
          turn,
          () => {
            accepted = true;
            stoppedSessionsRef.current.delete(effectiveSessionId);
          },
        );
        console.debug(`[useChatSse][${sendId}] streamToMessages completed normally`);
      } catch (err) {
        turn.interrupted = true;
        const name = (err as Error)?.name;
        const msg = (err as Error)?.message ?? String(err);
        if (ac.signal.aborted || abortRef.current !== ac || isTurnCurrent?.(effectiveSessionId) === false) {
          console.debug(`[useChatSse][${sendId}] stream error settled after cancellation — side effects suppressed`);
        } else if (name === "AbortError") {
          console.debug(`[useChatSse][${sendId}] streamToMessages aborted (AbortError) — swallowed`);
        } else if (err instanceof RuntimeHttpError && err.code === "chat_input_too_long") {
          dropOptimisticTurn(exchangeId);
          onTurnRejected?.(input, effectiveSessionId);
          if (err.limitChars !== undefined) setMaxChatInputChars(err.limitChars);
          onError?.(
            err.limitChars === undefined
              ? err.message
              : i18n.t("chatbot.errors.chatInputTooLong", {
                  limit: err.limitChars.toLocaleString(i18n.language),
                }),
          );
        } else {
          if (err instanceof RuntimeHttpError && !accepted) {
            dropOptimisticTurn(exchangeId);
            if (!continuing) onTurnRejected?.(input, effectiveSessionId);
          }
          console.error(`[useChatSse][${sendId}] streamToMessages error — ${name}: ${msg}`);
          reportRequestError(err, `Streaming failed: ${msg}`);
        }
      } finally {
        console.debug(
          `[useChatSse][${sendId}] finally — ac.signal.aborted=${ac.signal.aborted} detached=${turn.host === null}`,
        );
        settleTurn(turn);
      }
      return accepted;
    },
    [
      agentInstanceId,
      spaceId,
      prepareExecution,
      streamToMessages,
      onError,
      reportRequestError,
      onTurnStarted,
      onTurnRejected,
      dropOptimisticTurn,
      isTurnCurrent,
      isExecutionAllowed,
      flushPendingWrites,
      applyPreparation,
      startTurn,
      i18n,
    ],
  );

  // False keeps the card retryable; true removes an accepted or obsolete card.
  // Only onAccepted reports acceptance. The caller guards restoration against newer UI state.
  const sendHitlResume = useCallback(
    async (
      pending: RuntimeAwaitingHumanEvent,
      answer: string | boolean | undefined,
      freeText?: string,
      runtimeContext?: RuntimeContext,
      turnOptions?: RuntimeExecuteRequest["turn_options"],
      skipped = false,
      onAccepted?: () => void,
      batchAnswers?: HitlBatchAnswer[],
    ): Promise<boolean> => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      turnSessionRef.current = pending.session_id;
      // Takes over `abortRef` from outside, exactly like abort()/reset() do —
      // so it must also unconditionally free preflightOwnerRef the same way
      // they do. Without this, a send() still preflighting when this fires
      // keeps "owning" preflightOwnerRef until its own stale continuation
      // happens to resume and notice it was aborted — which can be
      // arbitrarily late, since prepare-execution isn't actually
      // signal-cancellable — silently dropping every send() attempt made in
      // the meantime.
      preflightOwnerRef.current = null;

      // This call has taken `abortRef` (and cleared `preflightOwnerRef`) from a
      // send() that may still be preflighting. That send's own cleanup is
      // ownership-checked, so it will NOT clear `waitResponse` once we own the
      // slot — every early return below therefore has to release the spinner
      // itself, or the composer stays disabled until reset()/abort().
      const bailOut = (reached: boolean): boolean => {
        if (!ac.signal.aborted) setWaitResponse(false);
        return reached;
      };

      // Preflight BEFORE any optimistic UI mutation: a refusal here never
      // reaches the backend, so nothing may already be shown as applied.
      const tokenProblem = await preflightTurnToken(degradedTokenWarnedRef);
      if (ac.signal.aborted || isTurnCurrent?.(pending.session_id) === false || isExecutionAllowed?.() === false) {
        // Superseded before the backend heard anything: not reached. No toast
        // — the newer owner's flow speaks for the UI now.
        return bailOut(false);
      }
      if (tokenProblem) {
        onError?.(`Could not resume this turn: ${tokenProblem}`);
        return bailOut(false);
      }

      const model = requestedModel(runtimeContext);
      let prep: ExecutionPreparation;
      try {
        preparationGeneration.current += 1;
        prep = await prepareExecution({
          spaceId,
          agentInstanceId,
          sessionId: pending.session_id,
          ...model.preparation,
        }).unwrap();
        if (!prep.supports_hitl) throw new Error("HITL is unavailable for this execution");
      } catch (err) {
        if (!ac.signal.aborted) {
          reportRequestError(err, `Could not resume this turn: ${(err as Error)?.message ?? String(err)}`);
        }
        // prepare-execution failed, so the resume never started either — the
        // prompt must come back for the same reason as the token refusal.
        return bailOut(false);
      }
      // This attempt may have been superseded (by a new send() or another
      // sendHitlResume) while prepare-execution was in flight — don't apply
      // a stale response's chat controls/capability URLs over the current
      // owner's state, and the resume itself was never sent: not reached.
      if (ac.signal.aborted || isTurnCurrent?.(pending.session_id) === false || isExecutionAllowed?.() === false) {
        return bailOut(false);
      }
      const staleResumeToken = await verifyTokenStillUsable();
      // The gate now awaits a refresh, so it is one more window in which this
      // attempt can be superseded — re-check before committing, exactly as
      // every other await above does.
      if (ac.signal.aborted || isTurnCurrent?.(pending.session_id) === false || isExecutionAllowed?.() === false) {
        return bailOut(false);
      }
      if (staleResumeToken) {
        onError?.(`Could not resume this turn: ${staleResumeToken}`);
        return bailOut(false);
      }

      // Read as LATE as possible — right before the bearer goes on the wire.
      // Captured before `flushPendingWrites`/`prepare-execution` (neither
      // time-bounded), the preflight's freshness certificate could be a hundred
      // seconds stale by the time the stream opened, and any refresh those
      // awaits triggered would have been discarded.
      const token = KeyCloakService.GetToken() ?? "";
      try {
        applyPreparation(prep);
      } catch (error) {
        reportRequestError(error, "Could not resume this turn.");
        return bailOut(false);
      }
      if (prep.model_error || !prep.inference) {
        onError?.(prep.model_error?.message ?? "Inference preparation is incomplete.");
        return bailOut(false);
      }

      const sessionId = pending.session_id;
      // Reuse the interrupted turn's exchange_id straight from the event that
      // reported it — `pending` is the exact `RuntimeAwaitingHumanEvent` this
      // resume answers, so its own `exchange_id` is authoritative by construction,
      // unlike a ref that a later, unrelated send() could have overwritten
      // (or that a stale closure could read before it was ever set). A HITL
      // resume continues the same exchange as the interrupted turn, not a
      // new one — otherwise the pre-pause tool_call and the post-resume
      // tool_result would land under two different exchange_ids and the
      // trace step would stay "in progress" forever, even after the result
      // had actually arrived (toThreadMessages buckets trace entries by
      // exchange_id before groupTraceEntries can pair a call with its result
      // by call_id).
      const exchangeId = pending.exchange_id;
      const hitlPayload = pending.payload;
      const hasChoices = Array.isArray(hitlPayload?.choices) && hitlPayload.choices.length > 0;
      const exactFreeText = typeof freeText === "string" && freeText.trim() ? freeText : undefined;
      const answerValue = !hasChoices && exactFreeText ? exactFreeText : answer;
      const agentQuestion = hitlPayload?.stage === "agent_question";
      const answersToMirror = batchAnswers ?? [{ event: pending, answer, freeText, skipped }];

      setWaitResponse(true);
      const turn = startTurn(sessionId, ac);

      // A 2xx confirms HTTP admission, not consumption of the interrupt. A
      // lost response is ambiguous too: reconcile failed attempts with durable
      // history below, whose resume_status is derived from the SQL claim.
      let acceptedByRuntime = false;
      let obsoletePrompt = false;

      try {
        await streamToMessages(
          {
            agent_instance_id: agentInstanceId,
            session_id: sessionId,
            // #2216: a resume echoes interrupt_id (LangGraph's Interrupt.id,
            // validated against the currently pending occurrence backend-side).
            interrupt_id: batchAnswers ? null : (hitlPayload?.interrupt_id ?? null),
            occurrence_id: batchAnswers ? undefined : (hitlPayload?.occurrence_id ?? undefined),
            // `language` matters here too: a resumed turn can reach a fresh
            // gated tool call of its own (the model replans and requests more
            // approval-needing tools within the same resumed stream) — see
            // the matching comment in send() above.
            // The same composer context and prepared routing as a send: the
            // resumed turn keeps the session's model, prompt and search scope.
            runtime_context: {
              ...model.context,
              ...(agentQuestion ? { ask_user: true } : {}),
              space_id: spaceId,
              language: i18n.language?.split("-")[0] || undefined,
            },
            turn_options: turnOptions,
            resume_payload: batchAnswers
              ? {
                  answers: batchAnswers.map(
                    ({ event, answer: itemAnswer, freeText: itemText, skipped: itemSkipped }) => ({
                      interrupt_id: event.payload.interrupt_id,
                      occurrence_id: event.payload.occurrence_id,
                      answer: itemSkipped
                        ? { skipped: true }
                        : {
                            choice_id:
                              event.payload.choices?.length && typeof itemAnswer === "string" ? itemAnswer : undefined,
                            text: itemText?.trim() ? itemText : undefined,
                          },
                    }),
                  ),
                }
              : agentQuestion
                ? skipped
                  ? { skipped: true }
                  : {
                      choice_id: hasChoices && typeof answer === "string" ? answer : undefined,
                      text: exactFreeText,
                    }
                : {
                    answer: answerValue,
                    choice_id: hasChoices && typeof answer === "string" ? answer : undefined,
                    text: hasChoices ? exactFreeText : undefined,
                  },
          },
          prep,
          token,
          exchangeId,
          turn,
          () => {
            acceptedByRuntime = true;
            // A refused answer must not leave tool calls falsely marked cancelled. A refused
            // agent action is the tool's own result, which the resumed call returns.
            if (answer === "cancel" && hitlPayload?.stage !== AGENT_ACTION_STAGE) {
              let next = readTurnMessages(turn);
              const cancelTs = new Date().toISOString();
              const rankBase = Date.now();
              (pending.payload.pending_calls ?? []).forEach((call, i) => {
                if (!call.tool_call_id) return;
                const alreadyResolved = next.some(
                  (x) =>
                    x.session_id === pending.session_id &&
                    x.exchange_id === pending.exchange_id &&
                    toolResultCallId(x) === call.tool_call_id,
                );
                if (alreadyResolved) return;
                next = upsertOne(next, {
                  session_id: pending.session_id,
                  exchange_id: pending.exchange_id,
                  rank: rankBase + i,
                  timestamp: cancelTs,
                  role: "tool",
                  channel: "tool_result",
                  parts: [
                    {
                      type: "tool_result",
                      call_id: call.tool_call_id,
                      failure: { code: "not_approved" },
                      content: "",
                      latency_ms: null,
                    },
                  ],
                  metadata: { extras: { cancelled_by_user: true } },
                });
              });
              writeTurnMessages(turn, next);
            }
            if (agentQuestion || hitlPayload?.stage === "tool_approval" || hitlPayload?.stage === AGENT_ACTION_STAGE) {
              // The SSE resume does not emit HITL history rows. Mirror the accepted
              // answer now; a later history load replaces these with persisted rows.
              let next = readTurnMessages(turn);
              let rank = next.reduce((max, message) => Math.max(max, message.rank), 0) + 1;
              const timestamp = new Date().toISOString();
              for (const item of answersToMirror) {
                const itemPayload = item.event.payload;
                const occurrenceId = itemPayload.occurrence_id ?? null;
                const sameOccurrence = (message: ChatMessage) =>
                  message.session_id === sessionId &&
                  message.exchange_id === exchangeId &&
                  (message.parts?.[0] as { occurrence_id?: string | null } | undefined)?.occurrence_id === occurrenceId;
                const requestId = occurrenceId ?? itemPayload.interrupt_id;
                const hasRequest = next.some(
                  (message) =>
                    message.session_id === sessionId &&
                    message.exchange_id === exchangeId &&
                    message.channel === "hitl_request" &&
                    (requestId == null
                      ? agentQuestion && sameOccurrence(message)
                      : message.parts.some(
                          (part) =>
                            part.type === "hitl_request" && (part.occurrence_id ?? part.interrupt_id) === requestId,
                        )),
                );
                if (!hasRequest) {
                  next = upsertOne(next, {
                    session_id: sessionId,
                    exchange_id: exchangeId,
                    rank: rank++,
                    timestamp,
                    role: "system",
                    channel: "hitl_request",
                    parts: [
                      {
                        type: "hitl_request",
                        question: itemPayload.question ?? "",
                        title: itemPayload.title ?? null,
                        stage: itemPayload.stage ?? "tool_approval",
                        choices: (itemPayload.choices ?? []).map((choice) => ({ id: choice.id, label: choice.label })),
                        free_text: itemPayload.free_text ?? false,
                        occurrence_id: occurrenceId,
                        interrupt_id: itemPayload.interrupt_id ?? null,
                        pending_calls: itemPayload.pending_calls ?? [],
                      },
                    ],
                  });
                }
                if (
                  !agentQuestion ||
                  !next.some((message) => message.channel === "hitl_response" && sameOccurrence(message))
                ) {
                  next = upsertOne(next, {
                    session_id: sessionId,
                    exchange_id: exchangeId,
                    rank: rank++,
                    timestamp,
                    role: "user",
                    channel: "hitl_response",
                    parts: [
                      {
                        type: "hitl_response",
                        choice_id: itemPayload.choices?.length && typeof item.answer === "string" ? item.answer : null,
                        text: item.freeText?.trim() ? item.freeText : null,
                        skipped: item.skipped,
                        occurrence_id: occurrenceId,
                      },
                    ],
                  });
                }
              }
              writeTurnMessages(turn, next);
            }
            onAccepted?.();
          },
        );
      } catch (err) {
        const status = (err as { status?: number })?.status;
        const aborted = (err as Error)?.name === "AbortError";
        const conflictCode = err instanceof RuntimeHttpError ? (err.code ?? err.message) : undefined;
        // Only these existing runtime reasons prove that this card cannot be answered.
        // Other conflicts leave the answer editable; no conflict counts as approval.
        obsoletePrompt =
          status === 409 &&
          [
            "No pending checkpoint was found for this session.",
            "checkpoint is not waiting for resume.",
            "interrupt_id does not match the pending HITL request for this session.",
            "occurrence_id does not match the pending HITL request for this session.",
          ].includes(conflictCode ?? "");
        // A detached resume has no view to report to; its thread still records the failure.
        if (!aborted && turn.host === host) {
          if (conflictCode === "agent_configuration_changed") {
            reportRequestError(err, i18n.t("chatbot.agentConfigurationChanged"));
          } else if (status === 409) {
            const batchChanged =
              conflictCode === "batch answers must match every pending HITL occurrence" ||
              conflictCode === "batch answers do not match pending agent questions";
            onError?.(
              i18n.t(
                `chatbot.errors.${obsoletePrompt ? "hitlUnavailable" : batchChanged ? "hitlQuestionsChanged" : "hitlConflict"}`,
              ),
            );
          } else if (err instanceof RuntimeHttpError && err.code === "chat_input_too_long") {
            if (err.limitChars !== undefined) setMaxChatInputChars(err.limitChars);
            onError?.(
              err.limitChars === undefined
                ? err.message
                : i18n.t("chatbot.errors.chatInputTooLong", {
                    limit: err.limitChars.toLocaleString(i18n.language),
                  }),
            );
          } else {
            reportRequestError(err, `HITL resume failed: ${(err as Error)?.message ?? String(err)}`);
          }
        }
      } finally {
        settleTurn(turn);
      }
      // Setup can fail after 2xx but before claiming the interrupt; conversely,
      // a network failure can hide a consumed answer. Reload only after settling
      // the stream so useSessionHistory can apply the authoritative snapshot.
      if ((obsoletePrompt || (!turn.completed && !turn.awaitingInput)) && turn.host === host) {
        onHitlUnavailable?.(pending.session_id);
      }
      // Neither an accepted answer nor a proven obsolete card should be offered again.
      return acceptedByRuntime || obsoletePrompt;
    },
    [
      agentInstanceId,
      spaceId,
      prepareExecution,
      streamToMessages,
      isTurnCurrent,
      isExecutionAllowed,
      onError,
      reportRequestError,
      onHitlUnavailable,
      applyPreparation,
      startTurn,
      host,
      i18n,
    ],
  );

  const prepareChatControls = useCallback(
    (
      sessionId?: string | null,
      modelChoice?: RuntimeContext["model_choice"],
      reasoningEffort?: ComposerReasoningEffort,
    ) => {
      const generation = ++preparationGeneration.current;
      const request = prepareExecution({
        spaceId,
        agentInstanceId,
        ...(sessionId ? { sessionId } : {}),
        ...requestedModel({ model_choice: modelChoice, reasoning_effort: reasoningEffort }).preparation,
      });
      const result = request
        .unwrap()
        .then((prep) => {
          if (generation === preparationGeneration.current) applyPreparation(prep);
          return prep;
        })
        .catch((error: unknown) => {
          if (generation === preparationGeneration.current) {
            setPreparation(undefined);
            setChatControls([]);
            setPreparationUnavailable(true);
            setPreparationErrorDetail(preparationRefusal(error));
            if (normalizeApiError(error).code === "agent_configuration_changed") reportRequestError(error, "");
          }
          throw error;
        });
      return Object.assign(result, {
        abort: () => {
          if (generation === preparationGeneration.current) preparationGeneration.current += 1;
          request.abort();
        },
      });
    },
    [spaceId, agentInstanceId, prepareExecution, applyPreparation, reportRequestError],
  );

  const steerActiveTurn = useCallback(
    async (
      sessionId: string,
      messageId: string,
      input: string,
      insertions?: RuntimeExecuteRequest["prompt_uses"],
    ): Promise<"accepted" | "rejected" | "uncertain"> => {
      let requestStarted = false;
      const actor = KeyCloakService.GetSessionIdentity();
      const isCurrent = () =>
        actor === KeyCloakService.GetSessionIdentity() &&
        isTurnCurrent?.(sessionId) !== false &&
        isExecutionAllowed?.() !== false;
      if (!isCurrent()) return "rejected";
      const currentTurn = liveTurnRef.current;
      const turn = currentTurn?.sessionId === sessionId ? currentTurn : null;
      if (turn?.waitingForContentExplanation) return "rejected";
      const read = () => (turn ? readTurnMessages(turn) : messagesRef.current);
      const write = (next: ChatMessage[]) => {
        if (actor !== KeyCloakService.GetSessionIdentity()) return;
        if (turn) writeTurnMessages(turn, next);
        else if (isCurrent()) setAll(next);
      };
      const unresolvedEarlier = () =>
        read().some(
          (message) =>
            message.metadata?.extras?.steered_message_id !== messageId &&
            message.metadata?.extras?.steering_state === "pending" &&
            message.metadata?.extras?.steering_submission === "uncertain",
        );
      if (unresolvedEarlier()) return "rejected";
      const current = read().find((message) => message.metadata?.extras?.steered_message_id === messageId);
      const promptUses: RuntimeExecuteRequest["prompt_uses"] = insertions ?? current?.metadata?.extras?.prompt_uses;
      const provisionalRank =
        Math.min(
          0,
          ...read()
            .filter((message) => message.metadata?.extras?.steering_state === "pending")
            .map((message) => message.rank),
        ) - 1;
      const optimistic: ChatMessage = {
        session_id: sessionId,
        exchange_id: `pending:${messageId}`,
        rank: provisionalRank,
        timestamp: new Date().toISOString(),
        role: "user",
        channel: "final",
        parts: [{ type: "text", text: input }],
        metadata: {
          extras: {
            attachments: [],
            steered_message_id: messageId,
            steering_state: "pending",
            steering_submission: "submitting",
            ...(promptUses?.length ? { prompt_uses: promptUses } : {}),
          },
        },
      };
      if (!current) write(upsertOne(read(), optimistic));
      const dropOptimistic = () => {
        if (!current) write(read().filter((message) => message.metadata?.extras?.steered_message_id !== messageId));
      };
      const precedingSubmission = steeringSubmissionsRef.current.get(sessionId);
      let finishSubmission!: (outcome: "accepted" | "rejected" | "uncertain") => void;
      const submission = new Promise<"accepted" | "rejected" | "uncertain">((resolve) => (finishSubmission = resolve));
      steeringSubmissionsRef.current.set(sessionId, submission);
      let outcome: "accepted" | "rejected" | "uncertain" = "rejected";
      try {
        await precedingSubmission;
        if (!isCurrent() || unresolvedEarlier()) {
          dropOptimistic();
          return outcome;
        }
        const prep = await prepareExecution({ spaceId, agentInstanceId, sessionId }).unwrap();
        const streamPath = runtimeExecuteStreamPath(prep.execute_stream_url);
        const path = streamPath.replace(/\/execute\/stream$/, `/sessions/${encodeURIComponent(sessionId)}/steer`);
        await KeyCloakService.ensureFreshToken(TURN_TOKEN_HARD_FLOOR_S);
        if (!isCurrent()) {
          dropOptimistic();
          return outcome;
        }
        requestStarted = true;
        const steeringRequest: RuntimeExecuteRequest = {
          agent_instance_id: agentInstanceId,
          session_id: sessionId,
          input,
          runtime_context: { space_id: spaceId },
          attachment_ids: [],
          ...(promptUses?.length ? { prompt_uses: promptUses } : {}),
        };
        const response = await fetch(`${path}?message_id=${encodeURIComponent(messageId)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${KeyCloakService.GetToken() ?? ""}`,
          },
          body: JSON.stringify(steeringRequest),
        });
        if (response.ok) {
          const persisted = (await response.json()) as ChatMessage;
          const latest = read().find((message) => message.metadata?.extras?.steered_message_id === messageId);
          if (latest?.metadata?.extras?.steering_state === "pending") {
            write(upsertOne(read(), { ...persisted, rank: latest.rank, timestamp: latest.timestamp }));
          }
          return (outcome = "accepted");
        }
        if (response.status >= 500) {
          requestStarted = true;
          throw new Error("Submission outcome unknown");
        }
        if (
          !current &&
          read().some(
            (message) =>
              message.metadata?.extras?.steered_message_id === messageId &&
              message.metadata.extras?.steering_submission,
          )
        ) {
          write(read().filter((message) => message.metadata?.extras?.steered_message_id !== messageId));
        }
        return outcome;
      } catch {
        if (requestStarted) {
          const latest = read().find((message) => message.metadata?.extras?.steered_message_id === messageId);
          if (latest?.metadata?.extras?.steering_state === "pending" && latest.metadata.extras?.steering_submission) {
            write(
              upsertOne(read(), {
                ...latest,
                metadata: {
                  ...latest.metadata,
                  extras: { ...latest.metadata.extras, steering_submission: "uncertain" },
                },
              }),
            );
          }
          return (outcome = "uncertain");
        }
        if (
          !current &&
          read().some(
            (message) =>
              message.metadata?.extras?.steered_message_id === messageId &&
              message.metadata.extras?.steering_submission,
          )
        ) {
          write(read().filter((message) => message.metadata?.extras?.steered_message_id !== messageId));
        }
        return outcome;
      } finally {
        finishSubmission(outcome);
        if (steeringSubmissionsRef.current.get(sessionId) === submission) {
          steeringSubmissionsRef.current.delete(sessionId);
        }
      }
    },
    [spaceId, agentInstanceId, prepareExecution, setAll, isTurnCurrent, isExecutionAllowed],
  );

  return {
    messages,
    waitResponse,
    preparation,
    preparationUnavailable,
    preparationErrorDetail,
    waitingForContentExplanation: waitResponse && Boolean(liveTurnRef.current?.waitingForContentExplanation),
    chatControls,
    maxChatInputChars,
    prepareChatControls,
    steerActiveTurn,
    send,
    sendHitlResume,
    abort,
    reset,
    adoptBackgroundTurn,
    replaceAllMessages,
  };
}
