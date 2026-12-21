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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import { useComposerSettings } from "./useComposerSettings";
import { useSearchParams } from "react-router-dom";
import { DIAGRAM_CAPABILITY, type DiagramRef } from "../../../features/capabilities/technical_diagram/diagramState";
import { v4 as uuidv4 } from "uuid";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import { useChatSse } from "@hooks/useChatSse";
import { ConversationContextError, type RequestConversationContext } from "@rework/core/utils/conversationContext";
import type { HitlBatchAnswer, InterruptedRunChoice, RuntimeAwaitingHumanEvent } from "@hooks/useChatSse";
import { hitlHoldsComposer } from "./hitlHoldsComposer";
import {
  useGetTeamAgentInstancesControlPlaneV1TeamsTeamIdAgentInstancesGetQuery,
  usePatchTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdPatchMutation,
  usePostTeamSessionControlPlaneV1TeamsTeamIdSessionsPostMutation,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { EffectiveChatModel } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { useConversationAvailability } from "./useConversationAvailability";
import { useForkComposerScope } from "./useForkComposerScope";
import { useSessionHistory } from "./useSessionHistory";
import { forgetCachedSessionHistory, setCachedSessionHistory } from "./sessionHistoryCache";
import {
  buildAttachmentsMarkdown,
  lastReadImageUid,
  splitSessionAttachments,
  toDraftChip,
  turnAttachmentIds,
  useChatAttachments,
} from "./useChatAttachments";
import { buildComposerRuntimeContext, toTurnAttachments } from "./runtimeContextBuilder";
import { offersReasoning } from "../../../features/capabilities/modelChoice";
import { reconstructPendingHitls, toThreadMessages } from "./toThreadMessages";
import type {
  ChatMessage,
  SkillInvocation,
  TurnAttachment,
  TurnCommand,
} from "../../../../slices/runtime/runtimeOpenApi";
import { countUnicodeCodePoints } from "@core/utils/chatInput";
import { markSessionRead, setSessionAwaitingInput } from "@core/hooks/backgroundTurns";
import { hasToolApprovalGrants, rememberToolApprovalGrants } from "@core/utils/toolApprovalGrants";
import { KeyCloakService } from "../../../../security/KeycloakService";
import type { AttachmentSource } from "@rework/types/attachments";
import type { HitlQuestionState } from "@shared/molecules/HitlPrompt/HitlPrompt";

type StagedHitlAnswer = {
  answer: string | boolean | undefined;
  freeText?: string;
  skipped: boolean;
};

function hitlKey(event: RuntimeAwaitingHumanEvent): string {
  return [
    event.session_id,
    event.exchange_id,
    event.payload.occurrence_id ?? event.payload.interrupt_id ?? event.payload.question,
  ].join(":");
}

function answerWithOtherPriority(
  event: RuntimeAwaitingHumanEvent,
  answer: string | boolean | undefined,
  freeText?: string,
): string | boolean | undefined {
  return event.payload.stage === "agent_question" &&
    event.payload.free_text &&
    event.payload.choices?.length &&
    freeText?.trim()
    ? undefined
    : answer;
}

// Typed text stays a draft until the person validates it (button or shortcut).
function resolvedHitlAnswer(
  event: RuntimeAwaitingHumanEvent,
  stagedAnswers: ReadonlyMap<string, StagedHitlAnswer>,
): StagedHitlAnswer | undefined {
  return stagedAnswers.get(hitlKey(event));
}

// ── Hook ──────────────────────────────────────────────────────────────────────

interface UseManagedChatParams {
  teamId: string;
  agentInstanceId: string;
  /** The agent's resolved model and the models a member may pick for it. */
  effectiveChatModel?: EffectiveChatModel;
  modelReadFailed?: boolean;
  diagramSelection?: DiagramRef;
}

const EMPTY_MESSAGES: ChatMessage[] = [];

export function useManagedChat({
  teamId,
  agentInstanceId,
  effectiveChatModel,
  modelReadFailed,
  diagramSelection,
}: UseManagedChatParams) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { showError, showWarn } = useToast();
  const { notifyApiError } = useApiErrorToast();
  const { t } = useTranslation();
  const { agentsNicknameSingular } = useFrontendProperties();

  const sessionId = searchParams.get("session") || null;
  const [input, setInput] = useState("");
  const pendingStartRef = useRef<string | null>(null);
  const [retryingSubmission, setRetryingSubmission] = useState<string | null>(null);
  const executionDisabledRef = useRef(false);
  const locallyCreatedSessionIdRef = useRef<string | null>(null);
  const sessionCreateFailedIdRef = useRef<Set<string>>(new Set());
  const confirmedSessionTeamsRef = useRef(new Map<string, string>());
  const failedContextWriteIdsRef = useRef<Set<string>>(new Set());
  // `text`/`command`/`attachments` are what went on the wire, so a Restart re-sends the same turn.
  const submittedDraftRef = useRef<{
    diagramTarget?: DiagramRef;
    sessionId: string;
    draft: string;
    text: string;
    command?: TurnCommand;
    skills?: SkillInvocation[];
    attachments?: TurnAttachment[];
    preserveComposer?: boolean;
  } | null>(null);
  const [pendingHitls, setPendingHitls] = useState<RuntimeAwaitingHumanEvent[]>([]);
  const pendingHitlsRef = useRef<RuntimeAwaitingHumanEvent[]>([]);
  const [selectedHitlKey, setSelectedHitlKey] = useState<string | null>(null);
  const lastHitlExchangeRef = useRef<string | null>(null);
  const hitlDraftsRef = useRef<Map<string, string>>(new Map());
  const [stagedHitlAnswers, setStagedHitlAnswers] = useState<Map<string, StagedHitlAnswer>>(new Map());
  const stagedHitlAnswersRef = useRef<Map<string, StagedHitlAnswer>>(new Map());
  const replaceStagedHitlAnswers = useCallback((answers: Map<string, StagedHitlAnswer>) => {
    stagedHitlAnswersRef.current = answers;
    setStagedHitlAnswers(answers);
  }, []);
  const replacePendingHitls = useCallback((events: RuntimeAwaitingHumanEvent[]) => {
    pendingHitlsRef.current = events;
    setPendingHitls(events);
  }, []);
  const pendingHitl = pendingHitls.find((event) => hitlKey(event) === selectedHitlKey) ?? pendingHitls[0] ?? null;
  const pendingHitlTabs = pendingHitl?.payload.stage === "agent_question" ? pendingHitls : [];
  const stagedHitlAnswer = pendingHitl ? resolvedHitlAnswer(pendingHitl, stagedHitlAnswers) : undefined;
  const stagedHitlCount = pendingHitlTabs.filter((event) => resolvedHitlAnswer(event, stagedHitlAnswers)).length;
  // One state per tab, in tab order, for the tab icons.
  const hitlTabStates: HitlQuestionState[] = pendingHitlTabs.map((event) => {
    const answer = resolvedHitlAnswer(event, stagedHitlAnswers);
    if (!answer) return "waiting";
    return answer.skipped ? "skipped" : "answered";
  });
  // An approval card disappears before transport preflight finishes. A queued
  // fork must still see the turn as active until that resume settles.
  const [resumingHitl, setResumingHitl] = useState<RuntimeAwaitingHumanEvent | null>(null);
  const hitlResumeOwnerRef = useRef<RuntimeAwaitingHumanEvent | null>(null);
  const hitlResumePreparingRef = useRef<RuntimeAwaitingHumanEvent | null>(null);
  const waitResponseRef = useRef(false);
  const submittedBatchKeysRef = useRef<Set<string>>(new Set());
  const autoApprovalAttemptedRef = useRef(new Set<string>());
  const [hitlFreeText, setHitlFreeText] = useState("");
  // Identifies the HITL prompt that owns `hitlFreeText`. A resume can settle
  // after another prompt has arrived; only its own draft may be cleared.
  const hitlDraftOwnerRef = useRef(0);
  const setSelectedHitlFreeText = useCallback(
    (value: string) => {
      if (executionDisabledRef.current) return;
      const selected =
        pendingHitlsRef.current.find((event) => hitlKey(event) === selectedHitlKey) ?? pendingHitlsRef.current[0];
      if (selected) {
        const key = hitlKey(selected);
        hitlDraftsRef.current.set(key, value);
        // Editing the text withdraws a validated answer until it is validated again.
        const staged = stagedHitlAnswersRef.current.get(key);
        if (staged && value !== (staged.freeText ?? "")) {
          const next = new Map(stagedHitlAnswersRef.current);
          next.delete(key);
          replaceStagedHitlAnswers(next);
        }
      }
      setHitlFreeText(value);
    },
    [selectedHitlKey, replaceStagedHitlAnswers],
  );
  const selectHitlTab = useCallback((event: RuntimeAwaitingHumanEvent) => {
    if (!pendingHitlsRef.current.some((candidate) => hitlKey(candidate) === hitlKey(event))) return;
    setSelectedHitlKey(hitlKey(event));
    setHitlFreeText(hitlDraftsRef.current.get(hitlKey(event)) ?? "");
    hitlDraftOwnerRef.current += 1;
  }, []);
  const stageHitlAnswer = useCallback(
    (answer: string | boolean | undefined, freeText?: string, skipped = false) => {
      if (executionDisabledRef.current) return;
      const current = pendingHitlsRef.current;
      const selected = current.find((event) => hitlKey(event) === selectedHitlKey) ?? current[0];
      if (!selected || current.length < 2) return;
      const nextAnswers = new Map(stagedHitlAnswersRef.current);
      nextAnswers.set(hitlKey(selected), {
        answer: answerWithOtherPriority(selected, answer, freeText),
        freeText,
        skipped,
      });
      replaceStagedHitlAnswers(nextAnswers);
      const index = current.findIndex((event) => hitlKey(event) === hitlKey(selected));
      const next = [...current.slice(index + 1), ...current.slice(0, index)].find(
        (event) => !resolvedHitlAnswer(event, nextAnswers),
      );
      if (next) {
        setSelectedHitlKey(hitlKey(next));
        setHitlFreeText(hitlDraftsRef.current.get(hitlKey(next)) ?? "");
      }
    },
    [replaceStagedHitlAnswers, selectedHitlKey],
  );
  const [sessionTitle, setSessionTitle] = useState<string | null>(null);
  // Set by a manual rename, so a generated title still in flight never overwrites it.
  const titleRenamedRef = useRef(false);
  // Ordered chat-context prompts attached to this session (PROMPT-05). Source of
  // truth is the control-plane session; hydrated from sessionData and persisted
  // via PATCH on every change.
  const [contextPromptIds, setContextPromptIds] = useState<string[]>([]);
  // Monotonic counter, PER SESSION ID — the "generation" of the most
  // recently issued setContextPrompts call for that sid. A write's failure
  // callback only rolls back if its own generation still matches the
  // CURRENT generation for the SAME sid it was issued for (i.e. no newer
  // selection for that same session has since superseded it) — otherwise an
  // old rejection could stomp a newer already-applied selection, regardless
  // of network resolution order. Keyed by sid (not a single global counter)
  // so session A's write settling after navigating to session B can never
  // even be mistaken for "still current" — B's generation for A's sid never
  // moves, since nothing ever calls setContextPrompts against A's sid again.
  const contextPromptGenerationBySidRef = useRef<Map<string, number>>(new Map());
  // The last context-prompt selection we know the server actually holds,
  // PER SESSION ID — the correct rollback target on a failed PATCH. Kept in
  // sync by every successful write and by the session-load rehydrate
  // effect, both scoped to the sid they apply to.
  const lastConfirmedContextPromptIdsBySidRef = useRef<Map<string, string[]>>(new Map());
  // Always the CURRENTLY active session id, refreshed every render — a
  // callback closure captures `sid` (whatever session it was issued for) at
  // call time, but must compare against the LATEST active session at
  // settlement time, which requires a ref (a plain closure over `sessionId`
  // would be frozen at call time too). A settling write for a session the
  // user has since navigated away from must never touch `contextPromptIds`
  // (a single, not-per-session piece of UI state) or show a toast for it.
  const activeSessionIdRef = useRef(sessionId);
  activeSessionIdRef.current = sessionId ?? locallyCreatedSessionIdRef.current;
  // Live mirror of the rendered thread. `handleHitlAnswer`'s continuation
  // settles after arbitrary delay and must read the CURRENT thread, not the one
  // captured when the user answered.
  const latestMessagesRef = useRef<ChatMessage[]>([]);
  // Whether a local context-prompt mutation has happened for the CURRENTLY
  // active session. Once true, the rehydrate effect below stops applying
  // incoming `sessionData` snapshots — a GET that resolves late (e.g. after
  // a refetch) must never overwrite an already-pending or already-confirmed
  // local selection with an older server snapshot. Reset to false by the
  // sessionId-change effect below, so entering a (new or different) session
  // always starts with normal rehydration.
  const hasLocalMutationForActiveSessionRef = useRef(false);
  // Suppresses the sessionId-change reset when handleSend itself binds a new session.
  const skipResetOnSessionBindRef = useRef(false);
  // The attempt owns preflight before SSE starts. Navigation revokes it even
  // if the user later returns to the same session while creation is pending.
  const sendAttemptRef = useRef<{ sessionId: string; originSessionId: string | null; cancelled: boolean } | null>(null);
  // A late drop during preflight would be cleared without reaching the captured turn.
  const preparingComposerRef = useRef<NonNullable<typeof sendAttemptRef.current> | null>(null);
  const contextWritesRef = useRef(new Set<string>());
  useEffect(
    () => () => {
      if (sendAttemptRef.current) sendAttemptRef.current.cancelled = true;
    },
    [],
  );

  const {
    currentData: agentInstances,
    error: agentListError,
    fulfilledTimeStamp: agentListUpdatedAt,
  } = useGetTeamAgentInstancesControlPlaneV1TeamsTeamIdAgentInstancesGetQuery({ teamId }, { skip: !teamId });
  const agentInstance = agentInstances?.find((i) => i.agent_instance_id === agentInstanceId);
  // Capabilities active in this session — drives the capability side-panel slot
  // (#1979, RFC §9 item 3). The host resolves each id against the plugin index.
  const listedCapabilityIds = useMemo(
    () => [
      ...new Set([
        ...(agentInstance?.selected_capability_ids ?? []),
        ...(agentInstance?.inherited_capability_ids ?? []),
      ]),
    ],
    [agentInstance],
  );

  useEffect(() => {
    const attempt = sendAttemptRef.current;
    if (attempt && sessionId !== attempt.sessionId && sessionId !== attempt.originSessionId) attempt.cancelled = true;
    // A mutation can render the draft route before its new session binding commits.
    if (locallyCreatedSessionIdRef.current !== sessionId) locallyCreatedSessionIdRef.current = null;
  }, [sessionId]);
  const locallyCreatingSession =
    sessionId !== null &&
    (locallyCreatedSessionIdRef.current === sessionId || sessionCreateFailedIdRef.current.has(sessionId));
  const {
    sessionData,
    hasCachedSessionDetails,
    isReadOnly,
    sessionNotFound,
    executionDisabled: sessionExecutionDisabled,
    sessionUnavailable,
    refetchSession,
  } = useConversationAvailability(teamId, agentInstanceId, sessionId, locallyCreatingSession);
  const attachments = useChatAttachments({
    teamId,
    sessionId: sessionNotFound ? null : sessionId,
    capabilityIds: listedCapabilityIds,
    skipInventory: !sessionData || sessionData.fork_status === "preparing",
    refreshInventory: sessionData?.fork_status === "ready",
  });
  const {
    settings: inheritedComposer,
    unverifiedScope: unverifiedForkScope,
    loading: checkingForkScope,
    unavailable: inheritedScopeUnavailable,
  } = useForkComposerScope(teamId, sessionData?.fork_composer_settings);
  const checksInheritedModel = typeof inheritedComposer?.chat_profile_id === "string";
  const executionDisabled =
    sessionExecutionDisabled ||
    checkingForkScope ||
    (sessionData?.fork_status === "ready" && attachments.isHydratingAttachments) ||
    (checksInheritedModel && !effectiveChatModel && !modelReadFailed);
  const canStartNewConversation =
    !executionDisabled ||
    (sessionNotFound && !agentListError && agentInstance?.status === "enabled" && !agentInstance.suspension_reason);
  const canStartNewConversationRef = useRef(canStartNewConversation);
  canStartNewConversationRef.current = canStartNewConversation;
  const agentDisplayName =
    (isReadOnly ? sessionData?.agent_display_name : (agentInstance?.display_name ?? sessionData?.agent_display_name)) ??
    t("rework.sidebar.chatList.unknownAgent", { agentsNicknameSingular });
  executionDisabledRef.current = executionDisabled;
  if (sessionData) {
    locallyCreatedSessionIdRef.current = null;
    if (sessionId) {
      confirmedSessionTeamsRef.current.set(sessionId, teamId);
      sessionCreateFailedIdRef.current.delete(sessionId);
    }
  }
  useEffect(() => {
    if (!sessionId || !sessionNotFound) return;
    forgetCachedSessionHistory(sessionId, {
      preventFutureWrites: hasCachedSessionDetails || confirmedSessionTeamsRef.current.get(sessionId) === teamId,
    });
  }, [sessionId, teamId, sessionNotFound, hasCachedSessionDetails]);
  const refetchSessionRef = useRef(refetchSession);
  refetchSessionRef.current = refetchSession;

  const [registerSession] = usePostTeamSessionControlPlaneV1TeamsTeamIdSessionsPostMutation();
  const [refreshSession] = usePatchTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdPatchMutation();
  // Bumps the session's activity timestamp (tile date + chat-list ordering) —
  // called both at send time (so the tile jumps to the top the moment the
  // user hits Enter) and again when the turn completes.
  const touchSessionActivity = useCallback(
    (sid: string) => {
      refreshSession({
        teamId,
        sessionId: sid,
        updateSessionRequest: { updated_at: new Date().toISOString() },
      }).catch(() => {});
    },
    [refreshSession, teamId],
  );

  const storeGeneratedTitle = useCallback(
    (title: string, sid: string) => {
      if (activeSessionIdRef.current === sid) {
        if (titleRenamedRef.current) return;
        setSessionTitle(title);
      }
      refreshSession({ teamId, sessionId: sid, updateSessionRequest: { title } }).catch(() => {});
    },
    [refreshSession, teamId],
  );

  const bindSessionId = useCallback(
    (sid: string) => {
      activeSessionIdRef.current = sid;
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (next.get("session") !== sid) next.delete("message");
          next.set("session", sid);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Serialize creation and context writes per session so older requests cannot
  // overwrite newer intent. Failed writes settle normally so retries can run.
  const writeTailsRef = useRef<Map<string, Promise<{ ok: boolean; sessionCreation?: boolean }>>>(new Map());

  const enqueueSessionWrite = useCallback(
    (
      sid: string,
      action: () => Promise<unknown>,
      onError: (error: unknown) => void,
      sessionCreation = false,
    ): Promise<{ ok: boolean; sessionCreation?: boolean }> => {
      const previousTail = writeTailsRef.current.get(sid) ?? Promise.resolve({ ok: true });
      const nextTail: Promise<{ ok: boolean; sessionCreation?: boolean }> = previousTail
        .then(() => action())
        .then(() => {
          if (!sessionCreation) failedContextWriteIdsRef.current.delete(sid);
          return { ok: true, sessionCreation };
        })
        .catch((error: unknown) => {
          if (!sessionCreation) failedContextWriteIdsRef.current.add(sid);
          onError(error);
          return { ok: false, sessionCreation };
        });
      writeTailsRef.current.set(sid, nextTail);
      return nextTail;
    },
    [],
  );

  // Re-read after each await so writes queued during a flush also settle before
  // sending. Creation confirmation cannot clear an unresolved context failure.
  const flushSessionWrites = useCallback(async (sid: string | null): Promise<boolean> => {
    if (!sid) return true;
    let ok = true;
    let observedTail: Promise<{ ok: boolean; sessionCreation?: boolean }> | undefined;
    for (;;) {
      const currentTail = writeTailsRef.current.get(sid);
      if (!currentTail || currentTail === observedTail) return ok;
      observedTail = currentTail;
      const result = await currentTail;
      // A confirmed row recovers a lost creation response, not failed context writes.
      ok =
        !failedContextWriteIdsRef.current.has(sid) &&
        (result.ok || Boolean(result.sessionCreation && confirmedSessionTeamsRef.current.has(sid)));
    }
  }, []);

  // Stabilized (not inlined at the useChatSse call site below): useChatSse's
  // own send()/sendHitlResume() memoize around these callbacks, so an inline
  // arrow here — recreated on every useManagedChat render, including every
  // composer keystroke — would silently invalidate that memoization on every
  // keystroke too, cascading into handleHitlAnswer below and defeating
  // ConversationThread's React.memo (#2221).
  const handleAwaitingHuman = useCallback(
    (event: RuntimeAwaitingHumanEvent) => {
      if (submittedBatchKeysRef.current.has(hitlKey(event))) return;
      const current = pendingHitlsRef.current;
      const sameGroup = event.payload.stage === "agent_question" && lastHitlExchangeRef.current === event.exchange_id;
      if (sameGroup && current.some((candidate) => hitlKey(candidate) === hitlKey(event))) return;
      const next =
        sameGroup && current.every((candidate) => candidate.payload.stage === "agent_question")
          ? [...current, event]
          : [event];
      if (!sameGroup) {
        submittedBatchKeysRef.current = new Set();
        hitlDraftsRef.current.clear();
        replaceStagedHitlAnswers(new Map());
      }
      if (!sameGroup || current.length === 0) {
        setSelectedHitlKey(null);
        setHitlFreeText(hitlDraftsRef.current.get(hitlKey(event)) ?? "");
        hitlDraftOwnerRef.current += 1;
      }
      lastHitlExchangeRef.current = event.exchange_id;
      replacePendingHitls(next);
    },
    [replacePendingHitls, replaceStagedHitlAnswers],
  );
  const handleChatError = useCallback(
    (msg: string, inline = false, summary = "Agent error") => {
      if (!inline) showError({ summary, detail: msg });
      refetchSessionRef.current();
    },
    [showError],
  );
  // Fires only once prepare-execution has actually succeeded and the turn is
  // really starting — clearing the composer any earlier would lose the
  // user's text/attachments on a prepare-execution failure (404/503/network).
  const handleTurnStarted = useCallback(() => {
    preparingComposerRef.current = null;
    if (submittedDraftRef.current?.preserveComposer) return;
    setInput("");
    attachments.clearReadyAttachments();
  }, [attachments.clearReadyAttachments]);
  const handleTurnRejected = useCallback((_wireDraft: string, rejectedSessionId: string) => {
    if (activeSessionIdRef.current !== rejectedSessionId) return;
    const submitted = submittedDraftRef.current;
    if (activeSessionIdRef.current !== rejectedSessionId || submitted?.sessionId !== rejectedSessionId) return;
    setInput(submitted.draft);
  }, []);
  const isTurnCurrent = useCallback((turnSessionId: string) => {
    const attempt = sendAttemptRef.current;
    return activeSessionIdRef.current === turnSessionId && !(attempt?.sessionId === turnSessionId && attempt.cancelled);
  }, []);

  const isExecutionAllowed = useCallback(() => !executionDisabledRef.current, []);
  const reloadHitlHistoryRef = useRef<() => void>(() => {});
  const handleHitlUnavailable = useCallback((sid: string) => {
    if (activeSessionIdRef.current === sid) reloadHitlHistoryRef.current();
  }, []);

  const {
    messages: sessionMessages,
    waitResponse,
    streamingExchangeId,
    waitingForContentExplanation,
    chatControls,
    capabilityPreparation,
    maxChatInputChars,
    prepareChatControls,
    requestConversationContext,
    steerActiveTurn,
    send,
    sendHitlResume,
    abort,
    reset,
    adoptBackgroundTurn,
    replaceAllMessages,
  } = useChatSse({
    agentInstanceId,
    teamId,
    flushPendingWrites: flushSessionWrites,
    onBindDraftAgentToSessionId: bindSessionId,
    onTurnPersisted: touchSessionActivity,
    onBackgroundTurnSettled: setCachedSessionHistory,
    onSessionTitle: storeGeneratedTitle,
    onAwaitingHuman: handleAwaitingHuman,
    onHitlUnavailable: handleHitlUnavailable,
    onError: handleChatError,
    onTurnStarted: handleTurnStarted,
    onTurnRejected: handleTurnRejected,
    isTurnCurrent,
    isExecutionAllowed,
  });
  const capabilityIds =
    capabilityPreparation && capabilityPreparation.preparedAt >= (agentListUpdatedAt ?? 0)
      ? capabilityPreparation.ids
      : listedCapabilityIds;
  const diagramTarget = capabilityIds.includes(DIAGRAM_CAPABILITY) ? diagramSelection : undefined;
  // The URL changes before the previous thread resets. Its cards must never mount in the new session.
  const messages = sessionMessages[0]?.session_id === sessionId ? sessionMessages : EMPTY_MESSAGES;
  waitResponseRef.current = waitResponse;
  const canSendAllHitl =
    pendingHitlTabs.length > 1 &&
    pendingHitlTabs.every((event) => {
      const answer = resolvedHitlAnswer(event, stagedHitlAnswers);
      if (!answer) return false;
      if (!answer.skipped && answer.answer === undefined && !answer.freeText?.trim()) return false;
      return (
        answer.freeText === undefined ||
        maxChatInputChars === undefined ||
        countUnicodeCodePoints(answer.freeText) <= maxChatInputChars
      );
    });
  latestMessagesRef.current = messages;

  const conversationContext = useCallback<RequestConversationContext>(
    async (sid, profileId, compact, signal) => {
      if (!requestConversationContext) return null;
      if (compact && sid) {
        if (
          contextWritesRef.current.has(sid) ||
          waitResponseRef.current ||
          pendingHitlsRef.current.length ||
          sendAttemptRef.current ||
          preparingComposerRef.current ||
          latestMessagesRef.current.some((message) => message.metadata?.extras?.steering_state === "pending")
        )
          throw new ConversationContextError(409);
        contextWritesRef.current.add(sid);
      }
      try {
        return await requestConversationContext(sid, profileId, compact, signal);
      } finally {
        if (compact && sid) contextWritesRef.current.delete(sid);
      }
    },
    [requestConversationContext],
  );

  // Chat controls are resolved per agent instance/config, not per session — a
  // session change should keep showing the last-known controls (no composer
  // flicker) while prepareChatControls quietly refreshes them, mirroring the
  // old agentChatOptionsRef pattern this replaces.
  const chatControlsRef = useRef(chatControls);
  chatControlsRef.current = chatControls;

  // Live-turn indicator handed to useSessionHistory — its async closures need
  // the CURRENT streaming state at response-arrival time, not the render-time
  // value a plain boolean capture would freeze.
  const isTurnActive = useCallback(() => waitResponseRef.current, []);

  // Keep the outgoing thread available for the effect cleanup after the URL changes.
  const sessionMessagesRef = useRef(sessionMessages);
  sessionMessagesRef.current = sessionMessages;
  const isLoadingHistoryRef = useRef(false);

  // Cache live turns on departure so the next visit can replay them immediately.
  useEffect(() => {
    if (!sessionId || sessionNotFound) return;
    return () => {
      const departingMessages = sessionMessagesRef.current;
      if (isLoadingHistoryRef.current || departingMessages[0]?.session_id !== sessionId) return;
      setCachedSessionHistory(sessionId, departingMessages);
    };
  }, [sessionId, sessionNotFound]);

  const handleModelChoiceDropped = useCallback(
    (model: string) => showWarn({ summary: t("chatbot.composerSettings.modelChoiceLost", { model }) }),
    [showWarn, t],
  );
  // A conversation that cannot run ignores the model read: it may describe
  // another agent, or none (deleted), and must not judge the stored choice.
  const composerModel = sessionExecutionDisabled ? undefined : effectiveChatModel;
  const composer = useComposerSettings(
    sessionId,
    chatControls,
    composerModel,
    handleModelChoiceDropped,
    inheritedComposer,
    unverifiedForkScope,
  );
  const inheritedModelUnverified = checksInheritedModel && !effectiveChatModel && !!modelReadFailed;
  const chatProfileId = inheritedModelUnverified ? null : composer.chatProfileId;
  const scopeWarningSession = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionId || !inheritedScopeUnavailable || scopeWarningSession.current === sessionId) return;
    scopeWarningSession.current = sessionId;
    showWarn({ summary: t("chatbot.fork.scopeUnavailable") });
  }, [sessionId, inheritedScopeUnavailable, showWarn, t]);

  useEffect(() => {
    if (skipResetOnSessionBindRef.current) {
      console.debug(
        `[useManagedChat] sessionId changed → skipping reset (bound by handleSend) — sessionId=${sessionId ?? "null"}`,
      );
      skipResetOnSessionBindRef.current = false;
      return;
    }
    console.debug(`[useManagedChat] sessionId changed → reset() — sessionId=${sessionId ?? "null"}`);
    reset();
    // reset() detaches any in-flight turn synchronously, but the waitResponse
    // STATE only flips on the next render — too late for the history effect
    // running later in this same commit, whose isTurnActive() must already see
    // whether this session has a live turn, or it would render over it.
    waitResponseRef.current = sessionId ? adoptBackgroundTurn(sessionId) : false;
    if (sessionId) markSessionRead(sessionId);
    replacePendingHitls([]);
    hitlResumeOwnerRef.current = null;
    hitlResumePreparingRef.current = null;
    setResumingHitl(null);
    lastHitlExchangeRef.current = null;
    submittedBatchKeysRef.current = new Set();
    hitlDraftsRef.current.clear();
    replaceStagedHitlAnswers(new Map());
    setSelectedHitlKey(null);
    hitlDraftOwnerRef.current += 1;
    setHitlFreeText("");
    setInput("");
    pendingStartRef.current = null;
    setSessionTitle(null);
    titleRenamedRef.current = false;
    setContextPromptIds([]);
    // A genuine entry into a (new or different) session — normal
    // rehydration governs from here until the first local mutation.
    hasLocalMutationForActiveSessionRef.current = false;
    composer.reset(sessionId, chatControlsRef.current);
  }, [sessionId, reset, adoptBackgroundTurn, composer.reset, replacePendingHitls, replaceStagedHitlAnswers]);

  useEffect(() => {
    if (executionDisabled) return;
    void prepareChatControls(sessionId).catch(() => refetchSessionRef.current());
  }, [sessionId, executionDisabled, prepareChatControls]);

  useEffect(() => {
    if (sessionData?.title != null) setSessionTitle(sessionData.title);
  }, [sessionData]);

  // Rehydrate attached chat-context prompts from the persisted session so the
  // pills survive a reload (PROMPTS.md §5). Also resets the rollback target
  // (see setContextPrompts) to this freshly-loaded, durably-confirmed value.
  //
  // Guarded by `hasLocalMutationForActiveSessionRef`: `sessionData` is an
  // RTK Query result that can resolve or re-resolve (a refetch, a slow
  // initial fetch racing a fast local PATCH) at any time, including WHILE a
  // local mutation for this same session is pending or has already
  // committed. Once the user has made at least one local mutation for the
  // CURRENTLY active session, an incoming (possibly older) server snapshot
  // must never silently replace their pending/confirmed selection — this
  // effect goes back to applying it only once a genuinely new session is
  // entered (the sessionId-change effect above resets the flag).
  useEffect(() => {
    if (!sessionId) return;
    if (sessionData?.context_prompt_ids == null) return;
    if (hasLocalMutationForActiveSessionRef.current) return;
    setContextPromptIds(sessionData.context_prompt_ids);
    lastConfirmedContextPromptIdsBySidRef.current.set(sessionId, sessionData.context_prompt_ids);
  }, [sessionData, sessionId]);

  const forkFinalRank = sessionData?.fork_final_rank;
  const threadMessages = useMemo(
    () =>
      toThreadMessages(messages, waitResponse, forkFinalRank, attachments.persistedAttachments, streamingExchangeId),
    [messages, waitResponse, forkFinalRank, attachments.persistedAttachments, streamingExchangeId],
  );
  const inputCharacterCount = useMemo(() => countUnicodeCodePoints(input.trim()), [input]);
  const inputTooLong = maxChatInputChars !== undefined && inputCharacterCount > maxChatInputChars;

  // History load/switch always REPLACES pendingHitl with whatever the loaded
  // messages actually say — set when the trailing exchange has a HITL gate
  // still open (no matching response yet), cleared (null) otherwise. Fixes
  // refreshing mid-confirmation: the prompt used to simply vanish (live-only
  // state, never reconstructed from history) and the gated tool stayed stuck
  // rendering as "running" with no way to answer it.
  const handleHistoryLoaded = useCallback(
    (msgs: ChatMessage[]) => {
      replaceAllMessages(msgs);
      hitlDraftOwnerRef.current += 1;
      submittedBatchKeysRef.current = new Set();
      hitlDraftsRef.current.clear();
      replaceStagedHitlAnswers(new Map());
      setHitlFreeText("");
      setSelectedHitlKey(null);
      const pending = reconstructPendingHitls(msgs);
      const sid = msgs[0]?.session_id;
      if (sid && activeSessionIdRef.current === sid) setSessionAwaitingInput(sid, pending.length > 0);
      lastHitlExchangeRef.current = pending[0]?.exchange_id ?? null;
      replacePendingHitls(pending);
    },
    [replaceAllMessages, replacePendingHitls, replaceStagedHitlAnswers],
  );

  const {
    isLoading: isLoadingHistory,
    isSettled: isHistorySettled,
    isUnavailable: historyUnavailable,
    reload: retryHitlAvailability,
  } = useSessionHistory({
    sessionId: sessionNotFound || (locallyCreatingSession && !sessionData) ? null : sessionId,
    messagesUrl:
      sessionData?.fork_status === "preparing" || sessionData?.fork_status === "failed"
        ? undefined
        : sessionData
          ? (sessionData.messages_url ?? null)
          : sessionUnavailable
            ? null
            : undefined,
    onLoaded: handleHistoryLoaded,
    isTurnActive,
  });
  isLoadingHistoryRef.current = isLoadingHistory;

  const markContextCompacted = useCallback(
    (rank: number) => {
      const current = latestMessagesRef.current;
      const reply = current.find(
        (message) =>
          message.session_id === sessionId &&
          message.rank === rank &&
          message.role === "assistant" &&
          message.channel === "final",
      );
      if (!reply || !isHistorySettled) retryHitlAvailability();
      if (!reply) return;
      replaceAllMessages(
        current.map((message) =>
          message === reply ? { ...reply, metadata: { ...reply.metadata, context_compacted_after: true } } : message,
        ),
      );
    },
    [isHistorySettled, replaceAllMessages, retryHitlAvailability, sessionId],
  );

  // Unsent rows stay in this conversation's composer and out of earlier turns' context.
  // Without history, treat all rows as sent to avoid offering sent files as removable drafts.
  const { sent: sentAttachments, drafts: draftAttachments } = useMemo(() => {
    if (historyUnavailable) return { sent: attachments.persistedAttachments, drafts: [] };
    return isHistorySettled && sessionId
      ? splitSessionAttachments(attachments.persistedAttachments, messages)
      : { sent: [], drafts: [] };
  }, [attachments.persistedAttachments, historyUnavailable, isHistorySettled, messages, sessionId]);
  const composerAttachments = useMemo(() => {
    const localIds = new Set(attachments.attachments.map((attachment) => attachment.id));
    const restored = sessionId
      ? draftAttachments
          .filter((draft) => !localIds.has(draft.attachmentId))
          .map((draft) => toDraftChip(draft, sessionId))
      : [];
    return [...attachments.attachments, ...restored];
  }, [attachments.attachments, draftAttachments, sessionId]);
  // A composer send also carries its drafts; any other turn only knows the sent files.
  const lastOpenedUid = useMemo(
    () => lastReadImageUid(messages, sentAttachments, sessionId),
    [messages, sentAttachments, sessionId],
  );
  const sentAttachmentsMarkdown = useMemo(
    () => buildAttachmentsMarkdown(sentAttachments, lastOpenedUid),
    [sentAttachments, lastOpenedUid],
  );
  const composerTurnAttachmentsMarkdown = useMemo(
    () => buildAttachmentsMarkdown([...sentAttachments, ...draftAttachments], lastOpenedUid),
    [draftAttachments, sentAttachments, lastOpenedUid],
  );
  reloadHitlHistoryRef.current = retryHitlAvailability;

  const notifySessionSaveFailed = useCallback(
    (error: unknown) =>
      notifyApiError(error, {
        summary: t("chatbot.errors.sessionSaveFailedSummary"),
        fallbackDetail: t("chatbot.errors.sessionSaveFailedDetail"),
      }),
    [notifyApiError, t],
  );

  // Enqueues the session-row creation POST onto this sid's write tail, so it
  // always precedes any context-prompt PATCH for the same sid (both go
  // through `enqueueSessionWrite` keyed on `sid`). Marks/clears `sid` in
  // `sessionCreateFailedIdRef` so a retry against the same (already
  // URL-bound) sid re-attempts creation instead of silently skipping it.
  const createSessionRow = useCallback(
    (sid: string, title: string) => {
      locallyCreatedSessionIdRef.current = sid;
      void enqueueSessionWrite(
        sid,
        () =>
          registerSession({
            teamId,
            createSessionRequest: { session_id: sid, agent_instance_id: agentInstanceId, title },
          }).unwrap(),
        (error) => {
          if (!confirmedSessionTeamsRef.current.has(sid)) sessionCreateFailedIdRef.current.add(sid);
          notifySessionSaveFailed(error);
        },
        true,
      ).then((result) => {
        if (result.ok) {
          sessionCreateFailedIdRef.current.delete(sid);
        }
      });
    },
    [agentInstanceId, enqueueSessionWrite, notifySessionSaveFailed, registerSession, teamId],
  );

  const ensureSessionForAttachments = useCallback((): string => {
    let sid = sessionId;
    const needsCreate = !sid || sessionCreateFailedIdRef.current.has(sid);
    if (!sid) {
      sid = uuidv4();
      skipResetOnSessionBindRef.current = true;
      // Save the draft's composer settings under the ID used for registration.
      composer.bindSession(sid);
      bindSessionId(sid);
    }
    if (needsCreate) {
      createSessionRow(sid, "New conversation");
    }
    return sid;
  }, [bindSessionId, composer.bindSession, createSessionRow, sessionId]);

  const handleAddAttachments = useCallback(
    (files: File[], source: AttachmentSource) => {
      if (executionDisabledRef.current) return;
      if (preparingComposerRef.current && !preparingComposerRef.current.cancelled) {
        showWarn({ summary: t("chatbot.steering.waiting") });
        return;
      }
      const sid = ensureSessionForAttachments();
      void attachments.addFiles(files, source, sid);
    },
    [attachments.addFiles, ensureSessionForAttachments, showWarn, t],
  );

  // The composer's context for one turn, shared by send and HITL resume so a
  // resumed turn keeps the user's search scope, attachments and reasoning choice.
  const buildTurnContext = useCallback(
    (resumedExchangeId?: string, selection: DiagramRef | null | undefined = diagramTarget) => {
      // `document_scope`'s params carry the same `bound_library_ids` the retired
      // `EffectiveChatOptions.bound_library_ids` did (CAPAB-01 #1976) — an
      // MCP-server-bound library scope the picker cannot override.
      const documentScopeControl = chatControls.find((c) => c.widget === "document_scope");
      const boundLibraryIds =
        (documentScopeControl?.params as { bound_library_ids?: string[] | null } | undefined)?.bound_library_ids ??
        null;
      // The picker's per-turn selection reaches the OWNING capability's typed
      // `turn_options[capability_id]` slice (RFC §3.5) — but ONLY
      // `document_access` declares a TurnOptionsModel for it. The MCP
      // capability's document_scope widget reads RuntimeContext (built below)
      // and validates turn_options against EmptyModel, so sending it a slice
      // is a typed 422.
      const documentOptions =
        documentScopeControl && documentScopeControl.capability_id === "document_access"
          ? {
              [documentScopeControl.capability_id]: {
                library_tag_ids: composer.selectedLibraryIds,
                document_uids: composer.selectedDocumentUids,
              },
            }
          : undefined;
      // The reasoning value is explicit while the composer shows its row, and
      // absent otherwise; the model choice rides along when one is made.
      const reasoningShown = !inheritedModelUnverified && offersReasoning(chatControls, composerModel, chatProfileId);
      const hasDocumentScope =
        boundLibraryIds?.length || composer.selectedLibraryIds.length || composer.selectedDocumentUids.length;
      const withoutInheritedCorpus = inheritedScopeUnavailable && !hasDocumentScope;
      const extras = resumedExchangeId
        ? latestMessagesRef.current.find(
            (message) => message.exchange_id === resumedExchangeId && message.role === "user",
          )?.metadata?.extras
        : null;
      const savedOptions = extras?.conversation_target_options;
      const savedTarget =
        savedOptions && typeof savedOptions === "object" && DIAGRAM_CAPABILITY in savedOptions
          ? savedOptions[DIAGRAM_CAPABILITY]
          : undefined;
      const selectedTarget = resumedExchangeId ? savedTarget : selection;
      const turnOptions = {
        ...documentOptions,
        ...(selectedTarget &&
        typeof selectedTarget === "object" &&
        "diagram_id" in selectedTarget &&
        typeof selectedTarget.diagram_id === "string" &&
        "revision_id" in selectedTarget &&
        typeof selectedTarget.revision_id === "string"
          ? {
              [DIAGRAM_CAPABILITY]: { diagram_id: selectedTarget.diagram_id, revision_id: selectedTarget.revision_id },
            }
          : {}),
      };
      const selections: unknown =
        extras?.skill_invocations ?? (extras?.skill_invocation ? [extras.skill_invocation] : []);
      const skills = Array.isArray(selections)
        ? selections.flatMap((item: unknown) =>
            item && typeof item === "object" && "name" in item && typeof item.name === "string"
              ? [{ name: item.name }]
              : [],
          )
        : [];
      const resumedAttachmentIds = new Set(turnAttachmentIds(extras?.attachments));
      const resumedAttachments = resumedAttachmentIds.size
        ? sentAttachments
            .filter((attachment) => resumedAttachmentIds.has(attachment.attachmentId))
            .map((attachment) => ({
              attachment_id: attachment.attachmentId,
              name: attachment.name,
              mime: attachment.mime ?? null,
            }))
        : [];
      return {
        runtimeContext: {
          ...buildComposerRuntimeContext({
            selectedLibraryIds: composer.selectedLibraryIds,
            selectedDocumentUids: composer.selectedDocumentUids,
            searchPolicy: composer.searchPolicy,
            ragScope: composer.ragScope,
            boundLibraryIds,
            attachmentsMarkdown: sentAttachmentsMarkdown,
            ...(reasoningShown ? { reasoning: composer.reasoning } : {}),
            askUser: composer.askUser,
            chatProfileId,
          }),
          ...(withoutInheritedCorpus ? { include_corpus_scope: false } : {}),
          ...(skills?.length ? { skills } : {}),
          ...(resumedAttachments.length ? { attachments: resumedAttachments } : {}),
        },
        turnOptions: Object.keys(turnOptions).length ? turnOptions : undefined,
      };
    },
    [
      sentAttachments,
      sentAttachmentsMarkdown,
      chatControls,
      composer.selectedLibraryIds,
      composer.selectedDocumentUids,
      composer.searchPolicy,
      composer.ragScope,
      composer.reasoning,
      composer.askUser,
      chatProfileId,
      inheritedModelUnverified,
      inheritedScopeUnavailable,
      composerModel,
      diagramTarget,
    ],
  );

  // Read at answer time so handleHitlAnswer keeps its identity across keystrokes.
  const buildTurnContextRef = useRef(buildTurnContext);
  buildTurnContextRef.current = buildTurnContext;

  // One send path for both entry points: the composer's own draft, and a
  // command whose text comes from the prompt behind it and never passed
  // through the composer. `turnCommand` only adds the descriptor to the
  // context; every guard, session write and restore below is shared.
  const sendTurn = useCallback(
    async (
      text: string,
      turnCommand?: TurnCommand,
      interrupted?: InterruptedRunChoice,
      skills?: SkillInvocation[],
      pendingMessageId?: string,
    ): Promise<boolean> => {
      const resumingPending = Boolean(pendingMessageId);
      console.debug(
        `[useManagedChat] sendTurn() — inputChars=${inputCharacterCount} waitResponse=${waitResponse} sessionId=${sessionId ?? "null"}`,
      );
      const awaitingAgentQuestion =
        hitlHoldsComposer(pendingHitl, sessionId) || hitlHoldsComposer(hitlResumeOwnerRef.current, sessionId);
      if (
        executionDisabledRef.current ||
        // The runtime rejects a turn without text, attachments or not.
        !text ||
        waitResponse ||
        awaitingAgentQuestion ||
        (sessionId !== null && !resumingPending && (!isHistorySettled || attachments.isHydratingAttachments)) ||
        (!resumingPending && attachments.hasUploadingAttachments) ||
        (!resumingPending && inputTooLong)
      ) {
        console.debug(
          `[useManagedChat] sendTurn() BLOCKED — hasText=${!!text} waitResponse=${waitResponse} uploading=${attachments.hasUploadingAttachments} inputTooLong=${inputTooLong}`,
        );
        return false;
      }
      if (
        !resumingPending &&
        !interrupted &&
        latestMessagesRef.current.some((message) => message.metadata?.extras?.steering_state === "pending")
      ) {
        showWarn({ summary: t("chatbot.steering.waiting") });
        return false;
      }
      if (
        (sessionId !== null && contextWritesRef.current.has(sessionId)) ||
        (sendAttemptRef.current && !sendAttemptRef.current.cancelled) ||
        (preparingComposerRef.current && !preparingComposerRef.current.cancelled)
      ) {
        console.debug("[useManagedChat] sendTurn() IGNORED — a send is already in flight");
        return false;
      }
      // `inputTooLong` above measures the composer draft, which on a command
      // is the short command line — not what goes on the wire. The runtime
      // rejects an oversized turn either way; checking here spares the round
      // trip and says so before the send rather than after.
      if (
        turnCommand !== undefined &&
        maxChatInputChars !== undefined &&
        countUnicodeCodePoints(text) > maxChatInputChars
      ) {
        showError({
          summary: t("chatbot.commandMenu.runErrorSummary"),
          detail: t("chatbot.errors.chatInputTooLong", { limit: maxChatInputChars }),
        });
        return false;
      }
      const attempt = { sessionId: sessionId ?? uuidv4(), originSessionId: sessionId, cancelled: false };
      sendAttemptRef.current = attempt;
      if (!resumingPending && interrupted?.action !== "continue") preparingComposerRef.current = attempt;
      let enteredSend = false;
      try {
        // Composer input is left untouched until the session write barrier below
        // confirms success — clearing it eagerly would lose the user's message if
        // session creation fails, forcing a retype on retry.
        let sid = sessionId;
        const needsCreate = !sid || sessionCreateFailedIdRef.current.has(sid);
        if (!sid) {
          sid = attempt.sessionId;
          skipResetOnSessionBindRef.current = true;
          // See ensureSessionForAttachments: makes this turn's composer settings
          // durable under the id they were picked for.
          composer.bindSession(sid);
          bindSessionId(sid);
        }
        if (needsCreate) {
          // Tracked so the barrier below (flushSessionWrites) waits for the
          // session row before prepare-execution runs, and surfaces a toast +
          // aborts the send if the row was never actually created. Re-fires on a
          // retry against the same sid whose prior creation
          // failed — see `sessionCreateFailedIdRef`.
          // A command turn titles itself from what was RUN, not from the
          // composer (which may hold only the partial query `Enter` matched)
          // and not from the prompt body (which would give every run of one
          // command the same name). The prompt's name reads best; any text
          // typed after the command is what makes this conversation its own.
          // The runtime replaces it once with a generated title (auto_title below).
          const titleSource = turnCommand
            ? [turnCommand.prompt_name || `/${turnCommand.command}`, turnCommand.appended_text]
                .filter(Boolean)
                .join(" — ")
            : text;
          createSessionRow(sid, titleSource ? titleSource.slice(0, 120) : "Attached files");
        }

        // Block the send entirely on any pending or just-failed session write —
        // including a context-prompt PATCH fired earlier that hasn't committed
        // yet. A failure already triggered its own toast (via the write's
        // onError above); nothing further to show here, just don't proceed —
        // the message stays in the composer for an explicit retry.
        const writesOk = await flushSessionWrites(sid);
        if (!writesOk || executionDisabledRef.current || attempt.cancelled || activeSessionIdRef.current !== sid) {
          console.debug("[useManagedChat] sendTurn() ABORTED — a pending session write failed");
          return false;
        }

        // Input/attachments stay untouched here too — cleared only from
        // onTurnStarted, once prepare-execution inside send() has actually
        // succeeded. A prepare-execution failure (404/503/network) must never
        // wipe text the user still needs to retry with; see useChatSse.ts.
        replacePendingHitls([]);
        lastHitlExchangeRef.current = null;
        submittedBatchKeysRef.current = new Set();
        hitlDraftsRef.current.clear();
        replaceStagedHitlAnswers(new Map());
        setSelectedHitlKey(null);
        console.debug(`[useManagedChat] sendTurn() — calling send() with sid=${sid}`);
        const selectedDiagram = resumingPending
          ? undefined
          : interrupted?.action === "restart"
            ? submittedDraftRef.current?.diagramTarget
            : diagramTarget;
        const { runtimeContext, turnOptions } = buildTurnContext(undefined, selectedDiagram ?? null);
        if (resumingPending && historyUnavailable) delete runtimeContext.attachments_markdown;
        if (!resumingPending && interrupted?.action !== "restart" && composerTurnAttachmentsMarkdown != null) {
          runtimeContext.attachments_markdown = composerTurnAttachmentsMarkdown;
        }
        // Only this turn's files: earlier ones already sit on their own turns. A
        // restart re-sends the interrupted turn's files, already cleared from the composer.
        const turnAttachments = resumingPending
          ? []
          : interrupted?.action === "restart"
            ? (submittedDraftRef.current?.attachments ?? [])
            : toTurnAttachments(composerAttachments);
        // Titled once, on the first exchange; renaming afterwards is the user's call.
        const autoTitle =
          !sessionData?.fork_status &&
          !titleRenamedRef.current &&
          !latestMessagesRef.current.some((message) => message.role === "user");
        touchSessionActivity(sid);
        // `send()` receives the trimmed wire value, but a backend rejection must
        // restore the complete editable draft, including surrounding whitespace —
        // for a command, the command line the user actually typed.
        submittedDraftRef.current = {
          sessionId: sid,
          draft: resumingPending ? text : input,
          text,
          command: turnCommand,
          skills,
          attachments: turnAttachments,
          preserveComposer: interrupted?.action === "restart",
          diagramTarget: selectedDiagram,
        };
        const result = send(
          text,
          sid,
          {
            ...runtimeContext,
            ...(turnCommand ? { command: turnCommand } : {}),
            ...(skills?.length ? { skills } : {}),
            attachments: turnAttachments,
            ...(autoTitle ? { auto_title: true } : {}),
          },
          turnOptions,
          interrupted,
          pendingMessageId,
        );
        enteredSend = true;
        void result.then(
          () => {
            if (preparingComposerRef.current === attempt) preparingComposerRef.current = null;
          },
          () => {
            if (preparingComposerRef.current === attempt) preparingComposerRef.current = null;
          },
        );
        return result;
      } finally {
        if (sendAttemptRef.current === attempt) sendAttemptRef.current = null;
        if (preparingComposerRef.current === attempt && (!enteredSend || attempt.cancelled))
          preparingComposerRef.current = null;
      }
    },
    [
      composerAttachments,
      composerTurnAttachmentsMarkdown,
      historyUnavailable,
      attachments.hasUploadingAttachments,
      attachments.isHydratingAttachments,
      input,
      inputCharacterCount,
      inputTooLong,
      waitResponse,
      isHistorySettled,
      pendingHitl,
      sessionData?.fork_status,
      replacePendingHitls,
      replaceStagedHitlAnswers,
      sessionId,
      buildTurnContext,
      diagramTarget,
      composer.bindSession,
      bindSessionId,
      createSessionRow,
      flushSessionWrites,
      touchSessionActivity,
      send,
      maxChatInputChars,
      showError,
      t,
    ],
  );

  const handleSend = useCallback(async () => {
    if (executionDisabledRef.current || waitingForContentExplanation) return;
    if (sessionId !== null && (!isHistorySettled || attachments.isHydratingAttachments)) return;
    const text = input.trim();
    if (!text || inputTooLong) return;
    if (waitResponse) {
      if (diagramTarget) {
        showWarn({ summary: t("chatbot.steering.waitForDiagram") });
        return;
      }
      if (composerAttachments.length > 0) {
        showWarn({ summary: t("chatbot.steering.textOnly") });
        return;
      }
      const sid = sessionId;
      if (!sid) return;
      const messageId = uuidv4();
      setInput("");
      const result = await steerActiveTurn(sid, messageId, text);
      if (result === "rejected" && activeSessionIdRef.current === sid) {
        setInput((current) => current || text);
        showWarn({ summary: t("chatbot.steering.unavailable") });
      }
      return;
    }
    await sendTurn(text);
  }, [
    sendTurn,
    input,
    waitResponse,
    waitingForContentExplanation,
    sessionId,
    isHistorySettled,
    attachments.isHydratingAttachments,
    steerActiveTurn,
    diagramTarget,
    composerAttachments.length,
    inputTooLong,
    showWarn,
    t,
  ]);

  const retryPendingMessage = useCallback(
    async (messageId: string): Promise<void> => {
      if (waitResponse || pendingHitlsRef.current.length || executionDisabledRef.current) return;
      const pending = messages.find(
        (message) =>
          message.metadata?.extras?.steered_message_id === messageId &&
          message.metadata?.extras?.steering_state === "pending",
      );
      const text = pending?.parts?.[0]?.type === "text" ? pending.parts[0].text : null;
      if (!text || !sessionId) return;
      pendingStartRef.current = messageId;
      if (pending?.metadata?.extras?.steering_submission) {
        // An uncertain row keeps its status while the retry is in flight.
        setRetryingSubmission(sessionId);
        try {
          const submitted = await steerActiveTurn(sessionId, messageId, text);
          if (submitted !== "accepted") {
            if (submitted === "rejected") showWarn({ summary: t("chatbot.steering.unavailable") });
            return;
          }
        } finally {
          setRetryingSubmission((current) => (current === sessionId ? null : current));
        }
      }
      const accepted = await sendTurn(text, undefined, undefined, undefined, messageId);
      if (!accepted && activeSessionIdRef.current === sessionId) {
        showWarn({ summary: t("chatbot.steering.unavailable") });
      }
    },
    [messages, sendTurn, sessionId, showWarn, steerActiveTurn, t, waitResponse],
  );

  useEffect(() => {
    if (
      !sessionId ||
      waitResponse ||
      waitResponseRef.current ||
      executionDisabledRef.current ||
      pendingHitlsRef.current.length > 0 ||
      hitlResumeOwnerRef.current?.session_id === sessionId ||
      !isHistorySettled ||
      isLoadingHistory
    )
      return;
    const pending = messages
      .filter(
        (message) =>
          message.metadata?.extras?.steering_state === "pending" && !message.metadata?.extras?.steering_submission,
      )
      .sort((a, b) => b.rank - a.rank)[0];
    const messageId = pending?.metadata?.extras?.steered_message_id;
    const text = pending?.parts?.[0]?.type === "text" ? pending.parts[0].text : null;
    if (typeof messageId !== "string" || !text || pendingStartRef.current === messageId) return;
    void retryPendingMessage(messageId);
  }, [sessionId, waitResponse, isHistorySettled, isLoadingHistory, messages, retryPendingMessage]);
  // Read at answer time, like buildTurnContextRef, so the card's handler keeps
  // its identity across keystrokes.
  const restartLastTurn = () => {
    const submitted = submittedDraftRef.current;
    return sendTurn(submitted?.text ?? input.trim(), submitted?.command, { action: "restart" }, submitted?.skills);
  };
  const restartLastTurnRef = useRef(restartLastTurn);
  restartLastTurnRef.current = restartLastTurn;

  // Runs a prompt command: the assembled text goes on the wire, the descriptor
  // on the turn's context, and the composer keeps the short command line the
  // user typed until the turn actually starts.
  const runSkill = useCallback(
    async (run: { text: string; skills: SkillInvocation[] }) => {
      if (waitResponse) {
        showWarn({ summary: t("chatbot.steering.textOnly") });
        return;
      }
      await sendTurn(run.text, undefined, undefined, run.skills);
    },
    [sendTurn, waitResponse, showWarn, t],
  );

  const runCommand = useCallback(
    async (run: { text: string; command: TurnCommand; skills?: SkillInvocation[] }) => {
      if (waitResponse) {
        showWarn({ summary: t("chatbot.steering.textOnly") });
        return;
      }
      await sendTurn(run.text, run.command, undefined, run.skills);
    },
    [sendTurn, waitResponse, showWarn, t],
  );

  const handleHitlAnswer = useCallback(
    (answer: string | boolean | undefined, freeText?: string, skipped = false, rememberApproval = false) => {
      if (executionDisabledRef.current || !pendingHitl || hitlResumeOwnerRef.current === pendingHitl) return;
      if (pendingHitl.payload.stage === "execution_interrupted") {
        // Not a HITL resume: the answer is a new turn that continues or restarts.
        const prompt = pendingHitl;
        const interruptionId = prompt.payload.metadata?.interruption_id;
        replacePendingHitls([]);
        if (answer === "later") return;
        // A request that never started leaves the run interrupted: offer the choice again.
        const restoreIfNotSent = (started: boolean) => {
          if (!started && activeSessionIdRef.current === prompt.session_id) {
            if (pendingHitlsRef.current.length === 0) replacePendingHitls([prompt]);
          }
        };
        if (answer === "continue" && typeof interruptionId === "string" && interruptionId) {
          const { runtimeContext, turnOptions } = buildTurnContextRef.current(prompt.exchange_id);
          // A continued checkpoint has already processed its skill selections.
          delete runtimeContext.skills;
          void send("", prompt.session_id, runtimeContext, turnOptions, { action: "continue", interruptionId }).then(
            restoreIfNotSent,
          );
        } else {
          void restartLastTurnRef.current().then(restoreIfNotSent);
        }
        return;
      }
      if (
        freeText !== undefined &&
        maxChatInputChars !== undefined &&
        countUnicodeCodePoints(freeText) > maxChatInputChars
      ) {
        return;
      }
      const prompt = pendingHitl;
      hitlResumeOwnerRef.current = prompt;
      hitlResumePreparingRef.current = prompt;
      setResumingHitl(prompt);
      const draftOwner = hitlDraftOwnerRef.current;
      const promptsBeforeResume = pendingHitlsRef.current;
      const remaining =
        prompt.payload.stage === "agent_question"
          ? promptsBeforeResume.filter((event) => hitlKey(event) !== hitlKey(prompt))
          : [];
      replacePendingHitls(remaining);
      if (remaining.length > 0) {
        const answeredIndex = promptsBeforeResume.findIndex((event) => hitlKey(event) === hitlKey(prompt));
        const next = remaining[Math.min(answeredIndex, remaining.length - 1)];
        setSelectedHitlKey(hitlKey(next));
        setHitlFreeText(hitlDraftsRef.current.get(hitlKey(next)) ?? "");
        hitlDraftOwnerRef.current += 1;
      }
      // Restore the prompt when the resume never reached the backend: the
      // checkpoint is still paused, so dropping it would strand the turn with
      // no way to answer.
      //
      // Whether the restore is still WANTED is derived from the thread itself,
      // not accumulated in a counter. `sendHitlResume` also reports
      // "not reached" when a newer interaction aborted it, and its continuation
      // can settle arbitrarily late — but if the user has genuinely moved on,
      // the new turn has already appended its optimistic user message under a
      // DIFFERENT exchange_id, so the thread says so. A turn that failed before
      // committing (write barrier, prepare-execution, the token floor) appends
      // nothing, which is exactly when the prompt should come back.
      //
      // This replaced a turn-generation counter with rollbacks and ownership:
      // three rounds of review found three holes in it (bumping on rejected
      // sends, a bail that skipped the rollback, one rollback slot with several
      // owners). Nothing here accumulates, so there is nothing to unwind.
      const restoreIfStillWanted = () => {
        if (activeSessionIdRef.current !== prompt.session_id) return;
        const thread = latestMessagesRef.current;
        const last = thread.length > 0 ? thread[thread.length - 1] : undefined;
        if (last && last.exchange_id !== prompt.exchange_id) return;
        // Functional update: a newer awaiting_human that arrived meanwhile owns
        // the slot and must not be stomped.
        if (pendingHitlsRef.current === remaining || pendingHitlsRef.current.length === 0) {
          replacePendingHitls(promptsBeforeResume);
          lastHitlExchangeRef.current = prompt.exchange_id;
          setSelectedHitlKey(hitlKey(prompt));
          setHitlFreeText(hitlDraftsRef.current.get(hitlKey(prompt)) ?? "");
        }
      };
      const { runtimeContext, turnOptions } = buildTurnContextRef.current(prompt.exchange_id);
      const toolNames = (prompt.payload.pending_calls ?? []).map((call) => call.tool_name);
      const rememberTools =
        rememberApproval && prompt.payload.stage === "tool_approval" && answer === "proceed" && toolNames.length > 0;
      const onAccepted = () => {
        if (hitlResumePreparingRef.current === prompt) hitlResumePreparingRef.current = null;
        if (rememberTools) {
          const saved = rememberToolApprovalGrants(
            { userId: KeyCloakService.GetUserId(), agentInstanceId, sessionId: prompt.session_id },
            toolNames,
          );
          if (!saved) {
            showError({
              summary: t("chatbot.errors.toolApprovalSaveFailedSummary"),
              detail: t("chatbot.errors.toolApprovalSaveFailedDetail"),
            });
          }
        }
      };
      const selectedAnswer = answerWithOtherPriority(prompt, answer, freeText);
      const resume = sendHitlResume(prompt, selectedAnswer, freeText, runtimeContext, turnOptions, skipped, onAccepted);
      void resume
        .then((reached) => {
          if (reached) {
            hitlDraftsRef.current.delete(hitlKey(prompt));
            if (hitlDraftOwnerRef.current === draftOwner) setHitlFreeText("");
            return;
          }
          restoreIfStillWanted();
        })
        // `pendingHitl` is already cleared, so these are the ONLY paths that can
        // put it back — a rejection would strand the checkpoint exactly like the
        // silent refusal this restore exists to prevent, and surface as an
        // unhandled rejection on top.
        .catch((err) => {
          console.error("[useManagedChat] HITL resume rejected; restoring the prompt", err);
          restoreIfStillWanted();
        })
        .finally(() => {
          if (hitlResumeOwnerRef.current !== prompt) return;
          hitlResumeOwnerRef.current = null;
          if (hitlResumePreparingRef.current === prompt) hitlResumePreparingRef.current = null;
          setResumingHitl(null);
        });
    },
    [agentInstanceId, maxChatInputChars, pendingHitl, replacePendingHitls, send, sendHitlResume, showError, t],
  );

  const submitHitlBatch = useCallback(
    (skipAll: boolean) => {
      if (executionDisabledRef.current) return;
      const prompts = pendingHitlsRef.current;
      if (prompts.length < 2 || prompts.some((event) => event.payload.stage !== "agent_question")) return;
      if (hitlResumeOwnerRef.current) return;
      const answers: HitlBatchAnswer[] = [];
      for (const event of prompts) {
        const staged = skipAll
          ? { answer: undefined, freeText: undefined, skipped: true }
          : resolvedHitlAnswer(event, stagedHitlAnswersRef.current);
        if (!staged || !event.payload.interrupt_id || !event.payload.occurrence_id) return;
        if (!staged.skipped && staged.answer === undefined && !staged.freeText?.trim()) return;
        if (
          staged.freeText &&
          maxChatInputChars !== undefined &&
          countUnicodeCodePoints(staged.freeText) > maxChatInputChars
        )
          return;
        answers.push({
          event,
          ...staged,
          answer: answerWithOtherPriority(event, staged.answer, staged.freeText),
        });
      }
      const owner = prompts[0];
      hitlResumeOwnerRef.current = owner;
      hitlResumePreparingRef.current = owner;
      setResumingHitl(owner);
      const submittedKeys = new Set(prompts.map(hitlKey));
      submittedBatchKeysRef.current = submittedKeys;
      let cleared = false;
      const clearAcceptedBatch = () => {
        if (hitlResumePreparingRef.current === owner) hitlResumePreparingRef.current = null;
        if (cleared) return;
        cleared = true;
        if (activeSessionIdRef.current !== owner.session_id) return;
        const current = pendingHitlsRef.current;
        const remaining = current.filter((event) => !submittedKeys.has(hitlKey(event)));
        if (remaining.length === current.length) return;
        replacePendingHitls(remaining);
        const staged = new Map(stagedHitlAnswersRef.current);
        for (const key of submittedKeys) {
          staged.delete(key);
          hitlDraftsRef.current.delete(key);
        }
        replaceStagedHitlAnswers(staged);
        setSelectedHitlKey(remaining.length ? hitlKey(remaining[0]) : null);
        setHitlFreeText(remaining.length ? (hitlDraftsRef.current.get(hitlKey(remaining[0])) ?? "") : "");
      };
      const { runtimeContext, turnOptions } = buildTurnContextRef.current(owner.exchange_id);
      void sendHitlResume(owner, undefined, undefined, runtimeContext, turnOptions, false, clearAcceptedBatch, answers)
        .then((accepted) => {
          if (!accepted) {
            if (submittedBatchKeysRef.current === submittedKeys) submittedBatchKeysRef.current = new Set();
            return;
          }
          clearAcceptedBatch();
        })
        .catch((error) => {
          console.error("[useManagedChat] HITL batch resume failed", error);
          if (submittedBatchKeysRef.current === submittedKeys) submittedBatchKeysRef.current = new Set();
        })
        .finally(() => {
          if (hitlResumeOwnerRef.current !== owner) return;
          hitlResumeOwnerRef.current = null;
          if (hitlResumePreparingRef.current === owner) hitlResumePreparingRef.current = null;
          setResumingHitl(null);
        });
    },
    [maxChatInputChars, replacePendingHitls, replaceStagedHitlAnswers, sendHitlResume],
  );
  const handleSendAllHitl = useCallback(() => submitHitlBatch(false), [submitHitlBatch]);
  const handleSkipAllHitl = useCallback(() => submitHitlBatch(true), [submitHitlBatch]);

  useEffect(() => {
    if (executionDisabled || !pendingHitl || waitResponse || pendingHitl.payload.stage !== "tool_approval") return;
    if (!pendingHitl.payload.choices?.some((choice) => choice.id === "proceed")) return;
    if (activeSessionIdRef.current !== pendingHitl.session_id) return;
    const toolNames = (pendingHitl.payload.pending_calls ?? []).map((call) => call.tool_name);
    const scope = {
      userId: KeyCloakService.GetUserId(),
      agentInstanceId,
      sessionId: pendingHitl.session_id,
    };
    if (!hasToolApprovalGrants(scope, toolNames)) return;
    const occurrence = [
      pendingHitl.session_id,
      pendingHitl.exchange_id,
      pendingHitl.payload.interrupt_id,
      pendingHitl.payload.occurrence_id,
    ].join(":");
    if (autoApprovalAttemptedRef.current.has(occurrence)) return;
    autoApprovalAttemptedRef.current.add(occurrence);
    handleHitlAnswer("proceed");
  }, [agentInstanceId, executionDisabled, handleHitlAnswer, pendingHitl, waitResponse]);

  const startNewConversation = useCallback(() => {
    if (!canStartNewConversationRef.current) return;
    const attempt = sendAttemptRef.current;
    if (attempt) attempt.cancelled = true;
    locallyCreatedSessionIdRef.current = null;
    activeSessionIdRef.current = null;
    if (sessionNotFound || (attempt && !sessionId)) {
      reset();
      setInput("");
      skipResetOnSessionBindRef.current = false;
    }
    replacePendingHitls([]);
    lastHitlExchangeRef.current = null;
    submittedBatchKeysRef.current = new Set();
    hitlDraftsRef.current.clear();
    replaceStagedHitlAnswers(new Map());
    setSelectedHitlKey(null);
    hitlDraftOwnerRef.current += 1;
    setHitlFreeText("");
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("session");
        next.delete("message");
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams, replacePendingHitls, replaceStagedHitlAnswers, reset, sessionId, sessionNotFound]);

  const commitTitle = useCallback(
    (title: string) => {
      if (!sessionId) return;
      setSessionTitle(title);
      titleRenamedRef.current = true;
      refreshSession({ teamId, sessionId, updateSessionRequest: { title } }).catch(() => {});
    },
    [teamId, sessionId, refreshSession],
  );

  // Replace the full ordered set of attached chat-context prompts and persist it.
  // Ensures a session exists first so prompts can be attached before the first
  // message of a brand-new conversation. Optimistic for a snappy UI; on a
  // failed PATCH, rolled back — but ONLY if:
  // - this call is still the most recent one FOR THIS SID (per-sid
  //   generation counter), so a slow/failed old write can never stomp a
  //   newer selection for the SAME session, regardless of which write's
  //   network response lands first (both are additionally serialized
  //   per-sid — see `enqueueSessionWrite` — so this guard is defense-in-depth
  //   against the fact that the optimistic update itself is synchronous and
  //   not part of that serialization);
  // - AND `sid` is still the currently active session (`activeSessionIdRef`)
  //   — a write for session A settling after the user has navigated to
  //   session B must never touch B's `contextPromptIds` (a single, shared
  //   piece of UI state, not itself keyed by session) or show a toast in B's
  //   context. A's own write still completes normally server-side either
  //   way; only the UI-facing side effects are suppressed.
  const setContextPrompts = useCallback(
    (ids: string[]) => {
      if (executionDisabledRef.current) return;
      const sid = ensureSessionForAttachments();
      const myGeneration = (contextPromptGenerationBySidRef.current.get(sid) ?? 0) + 1;
      contextPromptGenerationBySidRef.current.set(sid, myGeneration);
      hasLocalMutationForActiveSessionRef.current = true;
      setContextPromptIds(ids);
      void enqueueSessionWrite(
        sid,
        () => refreshSession({ teamId, sessionId: sid, updateSessionRequest: { context_prompt_ids: ids } }).unwrap(),
        (error) => {
          if (activeSessionIdRef.current !== sid) {
            // The user has navigated away from `sid` entirely — its write
            // still failed for real (surfaced nowhere now, by design: there
            // is no longer a UI context to attach the error to), but must
            // not touch whatever session is displayed now.
            return;
          }
          if (myGeneration !== contextPromptGenerationBySidRef.current.get(sid)) {
            // Superseded by a newer selection for this SAME session — that
            // one's own outcome now governs the UI; showing an error for a
            // choice the user has already moved past would be confusing
            // and, worse, could silently revert their newer, already-
            // confirmed selection.
            return;
          }
          setContextPromptIds(lastConfirmedContextPromptIdsBySidRef.current.get(sid) ?? []);
          notifyApiError(error, {
            summary: t("chatbot.errors.contextPromptSaveFailedSummary"),
            fallbackDetail: t("chatbot.errors.contextPromptSaveFailedDetail"),
          });
        },
      ).then((result) => {
        // Always recorded, even for a no-longer-active sid — this is the
        // durable per-session bookkeeping a LATER visit to `sid` (or a
        // still-current write for it) may need, not a UI side effect.
        if (result.ok) lastConfirmedContextPromptIdsBySidRef.current.set(sid, ids);
      });
    },
    [enqueueSessionWrite, ensureSessionForAttachments, notifyApiError, refreshSession, t, teamId],
  );

  const guardChange = useCallback(
    <Args extends unknown[]>(action: (...args: Args) => unknown) =>
      (...args: Args) => {
        if (!executionDisabledRef.current) return action(...args);
      },
    [],
  );
  const guardedComposer = useMemo(
    () => ({
      setSelectedLibraryIds: guardChange(composer.setSelectedLibraryIds),
      setSelectedDocumentUids: guardChange(composer.setSelectedDocumentUids),
      setSearchPolicy: guardChange(composer.setSearchPolicy),
      setRagScope: guardChange(composer.setRagScope),
      setReasoning: guardChange(composer.setReasoning),
      setAskUser: guardChange(composer.setAskUser),
      setChatProfileId: guardChange(composer.setChatProfileId),
    }),
    [
      guardChange,
      composer.setSelectedLibraryIds,
      composer.setSelectedDocumentUids,
      composer.setSearchPolicy,
      composer.setRagScope,
      composer.setReasoning,
      composer.setAskUser,
      composer.setChatProfileId,
    ],
  );
  const setComposerInput = useMemo(() => guardChange(setInput), [guardChange]);
  const removeAttachment = useCallback(
    (id: string) => {
      if (executionDisabledRef.current || (preparingComposerRef.current && !preparingComposerRef.current.cancelled))
        return;
      attachments.removeAttachment(id);
    },
    [attachments.removeAttachment],
  );
  const deletePersistedAttachment = useCallback(
    async (id: string) => {
      if (!executionDisabledRef.current || attachments.pendingAttachmentCleanup.some((row) => row.attachmentId === id))
        await attachments.deletePersistedAttachment(id);
    },
    [attachments.deletePersistedAttachment, attachments.pendingAttachmentCleanup],
  );

  return {
    sessionId,
    sessionTitle,
    sessionData,
    agentDisplayName,
    isReadOnly,
    executionDisabled,
    sessionNotFound,
    sessionUnavailable,
    historyUnavailable,
    retryHitlAvailability,
    markContextCompacted,
    agentInstance,
    capabilityIds,
    chatControls,
    input,
    setInput: setComposerInput,
    inputCharacterCount,
    inputTooLong,
    maxChatInputChars,
    pendingHitl,
    pendingHitlTabs,
    stagedHitlAnswer,
    stagedHitlCount,
    hitlTabStates,
    canSendAllHitl,
    stageHitlAnswer,
    selectHitlTab,
    resumingAgentQuestionSessionId: resumingHitl?.payload.stage === "agent_question" ? resumingHitl.session_id : null,
    isResumingHitl: resumingHitl?.session_id === sessionId,
    isRetryingSubmission: sessionId !== null && retryingSubmission === sessionId,
    hitlFreeText,
    setHitlFreeText: setSelectedHitlFreeText,
    selectedLibraryIds: composer.selectedLibraryIds,
    attachments: composerAttachments,
    persistedAttachments: attachments.persistedAttachments,
    pendingAttachmentCleanup: attachments.pendingAttachmentCleanup,
    hasAttachmentInventory: attachments.hasAttachmentInventory,
    isHydratingAttachments: attachments.isHydratingAttachments || (!isHistorySettled && !historyUnavailable),
    attachmentsUploading: attachments.hasUploadingAttachments,
    handleAddAttachments,
    removeAttachment,
    deletePersistedAttachment,
    setSelectedLibraryIds: guardedComposer.setSelectedLibraryIds,
    selectedDocumentUids: composer.selectedDocumentUids,
    setSelectedDocumentUids: guardedComposer.setSelectedDocumentUids,
    searchPolicy: composer.searchPolicy,
    setSearchPolicy: guardedComposer.setSearchPolicy,
    ragScope: composer.ragScope,
    setRagScope: guardedComposer.setRagScope,
    reasoning: composer.reasoning,
    setReasoning: guardedComposer.setReasoning,
    askUser: composer.askUser,
    setAskUser: guardedComposer.setAskUser,
    chatProfileId,
    setChatProfileId: guardedComposer.setChatProfileId,
    contextPromptIds,
    setContextPrompts,
    threadMessages,
    messages,
    waitResponse,
    waitingForContentExplanation,
    conversationContext: requestConversationContext ? conversationContext : undefined,
    isLoadingHistory,
    isHistorySettled,
    handleSend,
    retryPendingMessage,
    runCommand,
    runSkill,
    handleHitlAnswer,
    handleSendAllHitl,
    handleSkipAllHitl,
    handleAbort: () => {
      abort();
    },
    startNewConversation,
    canStartNewConversation,
    commitTitle,
  };
}
