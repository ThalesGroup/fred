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

import { editBetween } from "./useComposerCommands";
import type { DraftEdit } from "@shared/molecules/RichInputField/RichInputField";
import type { RuntimeExecuteRequest } from "../../../../slices/runtime/runtimeOpenApi";

import { requestSidePanelOpen } from "../../../features/capabilities/sidePanelOpenRequestSlice";
import { callableAgentCandidates } from "../../../features/capabilities/agent_delegation/callableAgents";
import {
  DIAGRAM_CAPABILITY,
  selectDiagramSession,
  selectDiagram,
  diagramPart,
  rememberedDiagram,
  rememberDiagram,
  type DiagramRef,
} from "../../../features/capabilities/technical_diagram/diagramState";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch, useSelector } from "react-redux";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { enhancedControlPlaneApi } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  ExecutionPreparation,
  ManagedAgentInstanceSummary,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { useComposerSettings } from "./useComposerSettings";
import { DOCUMENT_SELECTION_SUPPORTED } from "@shared/molecules/DocumentLibraryScopePicker/documentLibrarySelection";
import { useLocation, useSearchParams } from "react-router-dom";
import { setCapabilityBaseUrls } from "../../../../common/capabilityRoutingSlice";
import { v4 as uuidv4 } from "uuid";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import { useChatSse } from "@hooks/useChatSse";
import type { HitlBatchAnswer, InterruptedRunChoice, RuntimeAwaitingHumanEvent } from "@hooks/useChatSse";
import { hitlHoldsComposer } from "./hitlHoldsComposer";
import {
  useListAgentInstancesQuery,
  useListInheritedAgentInstancesQuery,
  useListCallableAgentsQuery,
  useUpdateSessionMutation,
  useCreateSessionMutation,
  useCreateSessionForkMutation,
  useGetSessionQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";

import { useConversationAvailability } from "./useConversationAvailability";
import { useSessionHistory } from "./useSessionHistory";
import { useChatAttachments } from "./useChatAttachments";
import {
  currentModelRow,
  modelChoiceKey,
  offersReasoning,
  parseModelChoice,
} from "../../../features/capabilities/modelChoice";
import {
  attachmentsByMessageTime,
  messageAttachments,
  reconstructPendingHitls,
  toThreadMessages,
  userMessageTimes,
} from "./toThreadMessages";
import type { ChatMessage, Mention, SkillInvocation, TurnCommand } from "../../../../slices/runtime/runtimeOpenApi";
import { countUnicodeCodePoints } from "@core/utils/chatInput";
import { markSessionRead, setSessionAwaitingInput } from "@core/hooks/backgroundTurns";
import { hasToolApprovalGrants, rememberToolApprovalGrants } from "@core/utils/toolApprovalGrants";
import { KeyCloakService } from "../../../../security/KeycloakService";
import type { AttachmentSource } from "@rework/types/attachments";
import { mentionableAgents, shiftMentions } from "@rework/utils/agentMentions";
import type { HitlQuestionState } from "@shared/molecules/HitlPrompt/HitlPrompt";

type StagedHitlAnswer = {
  answer: string | boolean | undefined;
  freeText?: string;
  skipped: boolean;
};

// A pause is its interrupt and its occurrence, as the runtime claims its answer: a graph
// node looping in one exchange, or a provider reusing a tool call id, pauses again with
// the same occurrence under a new interrupt.
function hitlKey(event: RuntimeAwaitingHumanEvent): string {
  const { interrupt_id, occurrence_id, question } = event.payload;
  return [
    event.session_id,
    event.exchange_id,
    interrupt_id ?? "",
    occurrence_id ?? (interrupt_id ? "" : question),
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
  spaceId?: string;
  /** An agent no list shows (the platform's process assistant), given by its page. */
  agent?: ManagedAgentInstanceSummary;
  /** Registers a new conversation in its page's own way (linked to what the page edits). */
  createSession?: (sessionId: string) => Promise<unknown>;
  /** Runs before a new turn is sent; false keeps the message in the composer. */
  beforeTurn?: () => Promise<boolean>;
}

export function useManagedChat({
  teamId,
  agentInstanceId,
  spaceId = "",
  agent,
  createSession,
  beforeTurn,
}: UseManagedChatParams) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { showError, showWarn } = useToast();
  const { notifyApiError } = useApiErrorToast();
  const { t } = useTranslation();
  const { agentsNicknameSingular, agentIconName } = useFrontendProperties();

  const sessionId = searchParams.get("session");
  const { key: locationKey } = useLocation();
  const actor = KeyCloakService.GetSessionIdentity();
  // A new object per visit also revokes requests when navigating away and back.
  const visit = useMemo(
    () => ({ locationKey, sessionId, teamId, spaceId, agentInstanceId, actor }),
    [locationKey, sessionId, teamId, spaceId, agentInstanceId, actor],
  );
  const visitRef = useRef(visit);
  visitRef.current = visit;
  const [forkIntent, setForkIntent] = useState<object | null>(null);
  const forkIntentRef = useRef<object | null>(null);
  const actorRef = useRef(KeyCloakService.GetSessionIdentity());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isScopeCurrent = useCallback(
    () => mountedRef.current && actorRef.current === KeyCloakService.GetSessionIdentity(),
    [],
  );
  const [persistedSessionId, setPersistedSessionId] = useState<string | null>(null);
  const visibleSessionRef = useRef(sessionId);
  const sameSession = visibleSessionRef.current === sessionId;
  const [configurationRefused, setConfigurationRefused] = useState(false);
  const composerRef = useRef<ReturnType<typeof useComposerSettings> | null>(null);
  const dispatch = useDispatch();
  const acceptPreparation = useCallback(
    (prep: ExecutionPreparation) => {
      dispatch(setCapabilityBaseUrls(prep.capability_base_urls));
      composerRef.current?.acceptPreparation(prep.agent_configuration_revision, prep.chat_controls);
    },
    [dispatch],
  );
  // Attribution belongs to this editable draft, then to submittedDraftRef for retry.
  const [draft, setDraft] = useState<{
    text: string;
    prompts: (NonNullable<RuntimeExecuteRequest["prompt_uses"]>[number] & { from: number; to: number })[];
  }>({ text: "", prompts: [] });
  const input = draft.text;
  const draftPromptUses = useMemo(
    () => [
      ...new Map(
        draft.prompts.map(({ prompt_id, occurrence_id }) => [prompt_id, { prompt_id, occurrence_id }]),
      ).values(),
    ],
    [draft.prompts],
  );
  const draftEditsRef = useRef<readonly DraftEdit[] | null>(null);
  const onDraftEdit = useCallback((edits: readonly DraftEdit[]) => {
    draftEditsRef.current = edits;
  }, []);
  const setInput = useCallback((value: string | ((current: string) => string)) => {
    const edits = draftEditsRef.current;
    draftEditsRef.current = null;
    setDraft((current) => {
      const text = typeof value === "function" ? value(current.text) : value;
      // Edits move existing insertion ranges; they never reconstruct identities.
      if (!text.trim()) return { text, prompts: [] };
      const changes = edits ?? editBetween(current.text, text);
      const prompts = current.prompts.flatMap((prompt) => {
        let { from, to } = prompt;
        for (const edit of [...changes].reverse()) {
          if (edit.from <= from && edit.to >= to) return [];
          const delta = edit.insert - (edit.to - edit.from);
          if (edit.to <= from) {
            from += delta;
            to += delta;
          } else if (edit.from < to) {
            from = Math.min(from, edit.from);
            to = edit.to >= to ? edit.from + edit.insert : to + delta;
          }
        }
        return from < to ? [{ ...prompt, from, to }] : [];
      });
      return { text, prompts };
    });
  }, []);
  const insertPrompt = useCallback(
    (promptId: string, text: string) => {
      if (!isScopeCurrent() || executionDisabledRef.current) return;
      const occurrenceId = uuidv4();
      setDraft((current) => {
        const prefix = current.text.trim() ? `${current.text}\n\n` : "";
        const existing = current.prompts.find((prompt) => prompt.prompt_id === promptId);
        return {
          text: prefix + text,
          prompts: [
            ...current.prompts,
            {
              prompt_id: promptId,
              occurrence_id: existing?.occurrence_id ?? occurrenceId,
              from: prefix.length,
              to: prefix.length + text.length,
            },
          ],
        };
      });
    },
    [isScopeCurrent],
  );
  useEffect(() => {
    setDraft({ text: "", prompts: [] });
    submittedDraftRef.current = null;
  }, [actor, spaceId, agentInstanceId]);
  const pendingStartRef = useRef<string | null>(null);
  const executionDisabledRef = useRef(false);
  const locallyCreatedSessionIdRef = useRef<string | null>(null);
  const sessionCreatingIdsRef = useRef<Set<string>>(new Set());
  const sessionCreateFailedIdRef = useRef<Set<string>>(new Set());
  const confirmedSessionIdsRef = useRef<Set<string>>(new Set());
  const failedContextWriteIdsRef = useRef<Set<string>>(new Set());
  // `text`/`command`/`mentions` are what went on the wire, so a Restart re-sends the same turn.
  const submittedDraftRef = useRef<{
    diagramTarget?: DiagramRef;
    sessionId: string;
    draft: typeof draft;
    promptUses?: RuntimeExecuteRequest["prompt_uses"];
    pendingMessageId?: string;
    text: string;
    command?: TurnCommand;
    skills?: SkillInvocation[];
    mentions?: Mention[];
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
  const [resumingAgentQuestionSessionId, setResumingAgentQuestionSessionId] = useState<string | null>(null);
  const hitlResumeOwnerRef = useRef<RuntimeAwaitingHumanEvent | null>(null);
  const waitResponseRef = useRef(false);
  // Keys of the prompts answered in this visit. An answer stays here until the
  // loaded history records it, or until its resume fails without reaching the
  // backend, so no older snapshot or replayed event can bring its card back.
  const answeredHitlKeysRef = useRef<Set<string>>(new Set());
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
  const [renamedTitle, setRenamedTitle] = useState<string | null>(null);
  const contextPromptIds: string[] = [];
  const activeSessionIdRef = useRef(sessionId);
  activeSessionIdRef.current = sessionId ?? locallyCreatedSessionIdRef.current;
  // Live mirror of the rendered thread. `handleHitlAnswer`'s continuation
  // settles after arbitrary delay and must read the CURRENT thread, not the one
  // captured when the user answered.
  const latestMessagesRef = useRef<ChatMessage[]>([]);
  // Suppresses the sessionId-change reset when handleSend itself binds a new session.
  const skipResetOnSessionBindRef = useRef(false);
  // The attempt owns preflight before SSE starts. Navigation revokes it even
  // if the user later returns to the same session while creation is pending.
  const sendAttemptRef = useRef<{ sessionId: string; originSessionId: string | null; cancelled: boolean } | null>(null);
  useEffect(
    () => () => {
      if (sendAttemptRef.current) sendAttemptRef.current.cancelled = true;
    },
    [],
  );

  const { currentData: agentInstances } = useListAgentInstancesQuery(
    { spaceId },
    { skip: !spaceId || !!agent, refetchOnMountOrArgChange: true },
  );
  const ownInstance = agentInstances?.items.find((i) => i.agent_instance_id === agentInstanceId);
  // An agent of a parent space (a project's team) runs here too: look it up there
  // only when it is not one of this space's own agents.
  const { currentData: inheritedInstances } = useListInheritedAgentInstancesQuery(
    { spaceId },
    { skip: !spaceId || !agentInstances || !!ownInstance || !!agent, refetchOnMountOrArgChange: true },
  );
  const agentInstance =
    agent ?? ownInstance ?? inheritedInstances?.items.find((i) => i.agent_instance_id === agentInstanceId);
  // Capabilities active in this session — drives the capability side-panel slot
  // (#1979, RFC §9 item 3). The host resolves each id against the plugin index.
  const capabilityIds = agentInstance?.selected_capability_ids ?? [];
  const diagramSelection = useSelector(
    (state: Parameters<typeof selectDiagramSession>[0]) => selectDiagramSession(state, sessionId ?? "")?.selection,
  );
  const diagramTarget = capabilityIds.includes(DIAGRAM_CAPABILITY) ? diagramSelection?.ref : undefined;
  useEffect(() => {
    if (!sessionId) return;
    if (diagramSelection) rememberDiagram(sessionId, diagramSelection);
    else {
      const saved = rememberedDiagram(sessionId);
      if (saved) dispatch(selectDiagram({ sessionId, ...saved }));
    }
  }, [sessionId, diagramSelection, dispatch]);

  // The agents this one may ask (#3799), which the user can mention with `@`:
  // of this space and, in a project, of its team, served by the same runtime.
  const delegates = agentInstance?.selected_capability_ids?.includes("agent_delegation") ?? false;
  const { currentData: callableProfiles } = useListCallableAgentsQuery(
    { spaceId },
    { skip: !spaceId || !delegates, refetchOnMountOrArgChange: true },
  );
  const callableAgents = useMemo(
    () =>
      mentionableAgents(
        agentInstance,
        callableAgentCandidates(callableProfiles ?? [], {
          selfId: agentInstance?.agent_instance_id,
          runtimeId: agentInstance?.source_runtime_id,
        }),
        agentIconName,
      ),
    [agentInstance, callableProfiles, agentIconName],
  );

  useEffect(() => {
    const attempt = sendAttemptRef.current;
    if (attempt && sessionId !== attempt.sessionId && sessionId !== attempt.originSessionId) attempt.cancelled = true;
    // A mutation can render the draft route before its new session binding commits.
    if (locallyCreatedSessionIdRef.current !== sessionId) locallyCreatedSessionIdRef.current = null;
  }, [sessionId]);
  const locallyCreatingSession =
    sessionId !== null &&
    sessionId !== persistedSessionId &&
    (locallyCreatedSessionIdRef.current === sessionId || sessionCreateFailedIdRef.current.has(sessionId));
  const {
    sessionData,
    isReadOnly,
    executionDisabled: availabilityDisabled,
    sessionUnavailable,
    historyRevision,
    sessionErrorKey,
    refetchSession,
  } = useConversationAvailability(spaceId, agentInstanceId, sessionId, locallyCreatingSession);
  const agentConfigurationChanged = configurationRefused || sessionData?.agent_configuration_changed === true;
  const fork = sessionData?.fork;
  const [restoredForkSession, setRestoredForkSession] = useState<string | null>(null);
  const restoringFork = fork?.state === "ready" && restoredForkSession !== sessionId;
  const executionDisabled = availabilityDisabled || agentConfigurationChanged;
  const forkSource = useGetSessionQuery(
    { spaceId, sessionId: fork?.source_session_id ?? "" },
    { skip: !fork, refetchOnMountOrArgChange: true },
  );
  const agentDisplayName =
    (isReadOnly ? sessionData?.agent_display_name : (agentInstance?.display_name ?? sessionData?.agent_display_name)) ??
    t("rework.sidebar.chatList.unknownAgent", { agentsNicknameSingular });
  executionDisabledRef.current = executionDisabled;
  if (sessionData) {
    locallyCreatedSessionIdRef.current = null;
    if (sessionId) {
      confirmedSessionIdsRef.current.add(sessionId);
      sessionCreateFailedIdRef.current.delete(sessionId);
    }
  }
  const refetchSessionRef = useRef(refetchSession);
  refetchSessionRef.current = refetchSession;

  const [registerSession] = useCreateSessionMutation();
  const [createFork, { isLoading: forkBusy }] = useCreateSessionForkMutation();
  const forkRequestRef = useRef<{
    visit: object;
    source: string;
    exchange: string;
    target: string;
    busy: boolean;
    cancelled: boolean;
  } | null>(null);
  const cancelFork = useCallback(() => {
    forkIntentRef.current = null;
    setForkIntent(null);
    if (forkRequestRef.current) {
      forkRequestRef.current.cancelled = true;
      forkRequestRef.current.busy = false;
    }
  }, []);
  useEffect(() => cancelFork, [visit, cancelFork]);
  const forkConversation = useCallback(
    async (exchangeId?: string) => {
      const source = exchangeId ? sessionId : fork?.source_session_id;
      const exchange = exchangeId ?? fork?.source_exchange_id;
      if (
        !source ||
        !exchange ||
        forkIntentRef.current ||
        forkRequestRef.current?.busy ||
        !isScopeCurrent() ||
        visitRef.current !== visit
      )
        return;
      if (
        exchangeId &&
        (availabilityDisabled ||
          !sameSession ||
          !latestMessagesRef.current.some(
            (message) => message.exchange_id === exchangeId && message.metadata?.forkable,
          ))
      )
        return;
      if (!exchangeId && fork?.state !== "failed") return;
      const previous = forkRequestRef.current;
      const target = !exchangeId
        ? sessionId!
        : previous?.source === source && previous.exchange === exchange
          ? previous.target
          : uuidv4();
      const request = { visit, source, exchange, target, busy: true, cancelled: false };
      forkRequestRef.current = request;
      let confirmed = false;
      try {
        const created = await createFork({
          spaceId,
          sessionId: source,
          forkSessionRequest: { session_id: target, source_exchange_id: exchange },
        }).unwrap();
        confirmed = true;
        if (!isScopeCurrent() || visitRef.current !== visit || request.cancelled) return;
        setSearchParams((previous) => {
          const next = new URLSearchParams(previous);
          next.set("session", created.session_id);
          return next;
        });
        refetchSessionRef.current();
      } catch (error) {
        if (isScopeCurrent() && visitRef.current === visit && !request.cancelled) {
          const code = normalizeApiError(error).code;
          showError({
            summary: t("chatbot.fork.failed"),
            detail: t(
              code === "fork_snapshot_unavailable" ? "chatbot.fork.snapshotUnavailable" : "chatbot.fork.requestFailed",
            ),
          });
        }
      } finally {
        request.busy = false;
        if (confirmed && forkRequestRef.current === request) forkRequestRef.current = null;
      }
    },
    [
      sessionId,
      fork,
      spaceId,
      availabilityDisabled,
      sameSession,
      visit,
      createFork,
      isScopeCurrent,
      setSearchParams,
      showError,
      t,
    ],
  );
  const [refreshSession] = useUpdateSessionMutation();
  const refreshSessionTitle = useCallback(
    (sid: string) => {
      if (!isScopeCurrent()) return;
      dispatch(
        enhancedControlPlaneApi.util.invalidateTags([
          { type: "Sessions", id: spaceId },
          { type: "Sessions", id: `${spaceId}:${sid}` },
        ]),
      );
    },
    [dispatch, spaceId, isScopeCurrent],
  );
  // Bumps the session's activity timestamp (tile date + chat-list ordering) —
  // called both at send time (so the tile jumps to the top the moment the
  // user hits Enter) and again when the turn completes.
  const touchSessionActivity = useCallback(
    (sid: string) => {
      if (!isScopeCurrent()) return;
      refreshSession({
        spaceId,
        sessionId: sid,
        updateSessionRequest: { updated_at: new Date().toISOString() },
      }).catch(() => {});
    },
    [refreshSession, spaceId, isScopeCurrent],
  );

  const bindSessionId = useCallback(
    (sid: string) => {
      activeSessionIdRef.current = sid;
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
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
        .then(() => {
          if (!isScopeCurrent()) throw new Error("Conversation closed");
          return action();
        })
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
    [isScopeCurrent],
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
        (result.ok || Boolean(result.sessionCreation && confirmedSessionIdsRef.current.has(sid)));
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
      if (answeredHitlKeysRef.current.has(hitlKey(event))) return;
      const current = pendingHitlsRef.current;
      const sameGroup = event.payload.stage === "agent_question" && lastHitlExchangeRef.current === event.exchange_id;
      if (sameGroup && current.some((candidate) => hitlKey(candidate) === hitlKey(event))) return;
      const next =
        sameGroup && current.every((candidate) => candidate.payload.stage === "agent_question")
          ? [...current, event]
          : [event];
      if (!sameGroup) {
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
    (msg: string, code?: string, inline = false, summary = t("chatbot.errors.agentErrorSummary")) => {
      cancelFork();
      if (code === "agent_configuration_changed") setConfigurationRefused(true);
      if (!inline) showError({ summary, detail: msg });
      refetchSessionRef.current();
    },
    [cancelFork, showError, t],
  );
  // Fires only once prepare-execution has actually succeeded and the turn is
  // really starting — clearing the composer any earlier would lose the
  // user's text/attachments on a prepare-execution failure (404/503/network).
  const handleTurnStarted = useCallback(() => {
    if (submittedDraftRef.current?.pendingMessageId) return;
    setInput("");
  }, []);
  const handleTurnRejected = useCallback((_wireDraft: string, rejectedSessionId: string) => {
    if (activeSessionIdRef.current !== rejectedSessionId) return;
    const submitted = submittedDraftRef.current;
    if (activeSessionIdRef.current !== rejectedSessionId || submitted?.sessionId !== rejectedSessionId) return;
    if (!submitted.pendingMessageId) setDraft(submitted.draft);
  }, []);
  const isTurnCurrent = useCallback(
    (turnSessionId: string) => {
      const attempt = sendAttemptRef.current;
      return (
        isScopeCurrent() &&
        activeSessionIdRef.current === turnSessionId &&
        !(attempt?.sessionId === turnSessionId && attempt.cancelled)
      );
    },
    [isScopeCurrent],
  );

  const isExecutionAllowed = useCallback(() => isScopeCurrent() && !executionDisabledRef.current, [isScopeCurrent]);
  const reloadHitlHistoryRef = useRef<() => void>(() => {});
  const handleHitlUnavailable = useCallback((sid: string) => {
    if (activeSessionIdRef.current === sid) reloadHitlHistoryRef.current();
  }, []);

  const {
    messages,
    waitResponse,
    waitingForContentExplanation,
    chatControls,
    maxChatInputChars,
    preparation,
    preparationUnavailable,
    preparationErrorDetail,
    prepareChatControls,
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
    spaceId,
    flushPendingWrites: flushSessionWrites,
    onBindDraftAgentToSessionId: bindSessionId,
    onSessionTitle: refreshSessionTitle,
    onTurnPersisted: useCallback(
      (sid: string) => {
        touchSessionActivity(sid);
        if (activeSessionIdRef.current === sid) setPersistedSessionId(sid);
      },
      [touchSessionActivity],
    ),
    onAwaitingHuman: handleAwaitingHuman,
    onHitlUnavailable: handleHitlUnavailable,
    onError: handleChatError,
    onPreparation: acceptPreparation,
    onTurnStarted: handleTurnStarted,
    onTurnRejected: handleTurnRejected,
    isTurnCurrent,
    isExecutionAllowed,
  });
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

  // Chat controls are resolved per agent instance/config, not per session — a
  // session change should keep showing the last-known controls (no composer
  // flicker) while prepareChatControls quietly refreshes them, mirroring the
  // old agentChatOptionsRef pattern this replaces.
  const chatControlsRef = useRef(chatControls);
  chatControlsRef.current = chatControls;

  // Live-turn indicator handed to useSessionHistory — its async closures need
  // the CURRENT streaming state at response-arrival time, not the render-time
  // value a plain boolean capture would freeze.
  // A HITL resume counts from the answer on: `waitResponse` only turns true
  // after its preflight and preparation, and a snapshot read meanwhile predates
  // the answer.
  const isTurnActive = useCallback(() => waitResponseRef.current || hitlResumeOwnerRef.current !== null, []);
  const getCurrentMessages = useCallback(() => latestMessagesRef.current, []);

  const handleModelChoiceDropped = useCallback(
    (model: string) => showWarn({ summary: t("chatbot.composerSettings.modelChoiceLost", { model }) }),
    [showWarn, t],
  );
  // A conversation that cannot run must not judge the stored choice.
  const composer = useComposerSettings(
    sessionId,
    chatControls,
    executionDisabled || restoringFork ? undefined : preparation?.models,
    `${spaceId}:${agentInstanceId}`,
    handleModelChoiceDropped,
  );
  composerRef.current = composer;
  useEffect(() => {
    visibleSessionRef.current = sessionId;
    if (skipResetOnSessionBindRef.current) {
      console.debug(
        `[useManagedChat] sessionId changed → skipping reset (bound by handleSend) — sessionId=${sessionId ?? "null"}`,
      );
      skipResetOnSessionBindRef.current = false;
      return;
    }
    setConfigurationRefused(false);
    console.debug(`[useManagedChat] sessionId changed → reset() — sessionId=${sessionId ?? "null"}`);
    reset();
    // A detached turn holds the previous visit's full transcript. Keep it
    // detached until this visit obtains an authorized history response.
    waitResponseRef.current = false;
    replacePendingHitls([]);
    hitlResumeOwnerRef.current = null;
    setResumingAgentQuestionSessionId(null);
    lastHitlExchangeRef.current = null;
    answeredHitlKeysRef.current.clear();
    hitlDraftsRef.current.clear();
    replaceStagedHitlAnswers(new Map());
    setSelectedHitlKey(null);
    hitlDraftOwnerRef.current += 1;
    setHitlFreeText("");
    setInput("");
    submittedDraftRef.current = null;
    pendingStartRef.current = null;
    setRenamedTitle(null);
    // A genuine entry into a (new or different) session — normal
    // rehydration governs from here until the first local mutation.
    composer.reset(sessionId, chatControlsRef.current);
  }, [sessionId, reset, composer.reset, replacePendingHitls, replaceStagedHitlAnswers]);

  const requestedModel = useMemo(() => {
    try {
      return {
        choice: !restoringFork && composer.chatProfileId ? parseModelChoice(composer.chatProfileId) : undefined,
        error: null,
      };
    } catch {
      return { choice: undefined, error: "chatbot.savedModelChoiceInvalid" };
    }
  }, [composer.chatProfileId, restoringFork]);
  const requestedEffort =
    !restoringFork && offersReasoning(chatControls, preparation?.models, composer.chatProfileId)
      ? composer.reasoningEffort
      : undefined;
  const preparedModelKey = preparation?.model_choice ? modelChoiceKey(preparation.model_choice) : null;
  const requestedModelKey = requestedModel.choice ? modelChoiceKey(requestedModel.choice) : null;
  const modelPreparationCurrent = preparation !== undefined && preparedModelKey === requestedModelKey;
  const modelPreparationError = requestedModel.error
    ? t(requestedModel.error)
    : modelPreparationCurrent
      ? preparation?.model_error?.message
      : null;
  const modelPreparationPending =
    (!sessionId && composer.agentConfigurationRevision === null) ||
    (!preparationUnavailable && !modelPreparationCurrent);
  useEffect(() => {
    if (executionDisabled || !sameSession || (sessionId && locallyCreatingSession)) return;
    const request = prepareChatControls(sessionId, requestedModel.choice, requestedEffort);
    void request.catch(() => refetchSessionRef.current());
    return () => request.abort();
  }, [
    sessionId,
    executionDisabled,
    prepareChatControls,
    sameSession,
    locallyCreatingSession,
    requestedModel,
    requestedEffort,
  ]);

  // Read from the session, not copied: a reset has no way to lose it. A rename
  // only shows until the session comes back carrying it.
  useEffect(() => setRenamedTitle(null), [sessionData]);
  const sessionTitle = renamedTitle ?? sessionData?.title ?? null;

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
      hitlDraftsRef.current.clear();
      replaceStagedHitlAnswers(new Map());
      setHitlFreeText("");
      setSelectedHitlKey(null);
      const answered = answeredHitlKeysRef.current;
      const stillOpen = reconstructPendingHitls(msgs);
      const stillOpenKeys = new Set(stillOpen.map(hitlKey));
      for (const key of answered) if (!stillOpenKeys.has(key)) answered.delete(key);
      const pending = stillOpen.filter((event) => !answered.has(hitlKey(event)));
      const sid = msgs[0]?.session_id;
      if (sid && activeSessionIdRef.current === sid) setSessionAwaitingInput(sid, pending.length > 0);
      lastHitlExchangeRef.current = pending[0]?.exchange_id ?? null;
      replacePendingHitls(pending);
    },
    [replaceAllMessages, replacePendingHitls, replaceStagedHitlAnswers],
  );

  const {
    isAuthorized: isHistoryAuthorized,
    isLoading: isLoadingHistory,
    isSettled: isHistorySettled,
    isUnavailable: historyUnavailable,
    errorKey: historyErrorKey,
    reload: retryHitlAvailability,
  } = useSessionHistory({
    sessionId: locallyCreatingSession && !sessionData ? null : sessionId,
    spaceId,
    revision: historyRevision,
    visitKey: searchParams.has("message") ? locationKey : undefined,
    messagesUrl:
      fork && fork.state !== "ready"
        ? undefined
        : sessionData
          ? (sessionData.messages_url ?? null)
          : sessionUnavailable
            ? null
            : undefined,
    historySupported: !(
      sessionData &&
      !sessionUnavailable &&
      !preparationUnavailable &&
      preparation?.messages_url_template === null
    ),
    onLoaded: handleHistoryLoaded,
    isTurnActive,
    getCurrentMessages,
  });

  useEffect(() => {
    if (!sessionId || !isHistoryAuthorized || sessionUnavailable || !isScopeCurrent()) return;
    if (!waitResponseRef.current && adoptBackgroundTurn(sessionId)) waitResponseRef.current = true;
    markSessionRead(sessionId);
  }, [sessionId, isHistoryAuthorized, sessionUnavailable, isScopeCurrent, adoptBackgroundTurn]);

  useEffect(() => {
    if (!sameSession || !restoringFork || !isHistoryAuthorized || !isHistorySettled || !preparation) return;
    const saved = [...messages]
      .reverse()
      .find((message) => message.session_id === sessionId && message.metadata?.fork_settings)?.metadata?.fork_settings;
    composer.restoreForkSettings(saved, preparation.models);
    setRestoredForkSession(sessionId);
  }, [
    sameSession,
    restoringFork,
    isHistorySettled,
    isHistoryAuthorized,
    preparation,
    messages,
    composer.restoreForkSettings,
    sessionId,
  ]);

  const mayShowMessages =
    sameSession && !sessionUnavailable && (!fork || fork.state === "ready") && (!historyUnavailable || waitResponse);
  executionDisabledRef.current = executionDisabled || restoringFork;
  // Canonical references identify submitted files; only older history needs timestamps.
  const sentBefore = useMemo(
    () =>
      isHistorySettled
        ? Math.max(
            0,
            ...messages
              .filter((m) => m.role === "user" && messageAttachments(m) === undefined)
              .map((m) => Date.parse(m.timestamp)),
          )
        : Infinity,
    [isHistorySettled, messages],
  );
  const sentDocumentIds = useMemo(
    () =>
      new Set(
        messages.flatMap(
          (message) => messageAttachments(message)?.flatMap((a) => (a.documentUid ? [a.documentUid] : [])) ?? [],
        ),
      ),
    [messages],
  );
  const attachments = useChatAttachments({
    capabilityIds,
    spaceId,
    sessionId,
    enabled: !executionDisabled,
    canUpload: chatControls.some((control) => control.widget === "attach_files"),
    sentBefore,
    sentDocumentIds,
  });
  // Preserve the legacy temporal projection across streamed frames (#2221).
  // Canonical references also receive current preview availability below.
  const userTimes = userMessageTimes(messages.filter((message) => messageAttachments(message) === undefined));
  const attachmentsByTime = useMemo(
    () => attachmentsByMessageTime(userTimes, attachments.persistedAttachments),
    [userTimes, attachments.persistedAttachments],
  );
  const selectedModel = currentModelRow(preparation?.models, composer.chatProfileId)?.key;
  const threadMessages = useMemo(
    () =>
      toThreadMessages(
        mayShowMessages ? messages : [],
        waitResponse,
        attachmentsByTime,
        attachments.persistedAttachments,
        attachments.inventoryVerified,
        attachments.deletedAttachmentIds,
        preparation?.models?.offers,
        selectedModel,
      ),
    [
      mayShowMessages,
      messages,
      waitResponse,
      attachmentsByTime,
      attachments.persistedAttachments,
      attachments.inventoryVerified,
      attachments.deletedAttachmentIds,
      preparation?.models?.offers,
      selectedModel,
    ],
  );
  useEffect(() => {
    if (!sessionId || !isHistorySettled || !isHistoryAuthorized || diagramSelection || rememberedDiagram(sessionId))
      return;
    const inherited = threadMessages
      .flatMap((message) => message.uiParts)
      .map(diagramPart)
      .reverse()
      .find((ref) => !!ref);
    if (inherited) {
      dispatch(selectDiagram({ sessionId, ref: inherited }));
      if (fork?.state === "ready")
        dispatch(requestSidePanelOpen({ capabilityId: DIAGRAM_CAPABILITY, widget: DIAGRAM_CAPABILITY }));
    }
  }, [sessionId, isHistorySettled, isHistoryAuthorized, diagramSelection, threadMessages, dispatch, fork?.state]);
  reloadHitlHistoryRef.current = retryHitlAvailability;

  const notifySessionSaveFailed = useCallback(
    (error: unknown) => {
      if (normalizeApiError(error).code === "agent_configuration_changed") {
        handleChatError(t("chatbot.agentConfigurationChanged"), "agent_configuration_changed");
        return;
      }
      notifyApiError(error, {
        summary: t("chatbot.errors.sessionSaveFailedSummary"),
        fallbackDetail: t("chatbot.errors.sessionSaveFailedDetail"),
      });
    },
    [notifyApiError, t, handleChatError],
  );

  // Enqueues the session-row creation POST onto this sid's write tail, so it
  // always precedes any context-prompt PATCH for the same sid (both go
  // through `enqueueSessionWrite` keyed on `sid`). Marks/clears `sid` in
  // `sessionCreateFailedIdRef` so a retry against the same (already
  // URL-bound) sid re-attempts creation instead of silently skipping it.
  const createSessionRow = useCallback(
    (sid: string, title: string) => {
      const revision = composer.agentConfigurationRevision;
      if (revision === null || sessionCreatingIdsRef.current.has(sid)) return;
      sessionCreatingIdsRef.current.add(sid);
      locallyCreatedSessionIdRef.current = sid;
      void enqueueSessionWrite(
        sid,
        () =>
          createSession
            ? createSession(sid)
            : registerSession({
                spaceId,
                createSessionRequest: {
                  session_id: sid,
                  agent_instance_id: agentInstanceId,
                  agent_configuration_revision: revision,
                  title,
                },
              }).unwrap(),
        (error) => {
          if (!confirmedSessionIdsRef.current.has(sid)) sessionCreateFailedIdRef.current.add(sid);
          if (isTurnCurrent(sid)) notifySessionSaveFailed(error);
        },
        true,
      ).then((result) => {
        sessionCreatingIdsRef.current.delete(sid);
        if (result.ok) {
          sessionCreateFailedIdRef.current.delete(sid);
          confirmedSessionIdsRef.current.add(sid);
        }
      });
    },
    [
      agentInstanceId,
      createSession,
      enqueueSessionWrite,
      notifySessionSaveFailed,
      registerSession,
      spaceId,
      composer.agentConfigurationRevision,
      isTurnCurrent,
    ],
  );

  const [attachmentPreparations, setAttachmentPreparations] = useState<Record<string, number>>({});
  const attachmentPreparationsRef = useRef<Record<string, number>>({});
  const ensureSessionForAttachments = useCallback(async (): Promise<string | null> => {
    let sid = sessionId ?? locallyCreatedSessionIdRef.current;
    const needsCreate = !sid || sessionCreateFailedIdRef.current.has(sid);
    if (!sid) {
      sid = uuidv4();
      locallyCreatedSessionIdRef.current = sid;
      activeSessionIdRef.current = sid;
      skipResetOnSessionBindRef.current = true;
      composer.bindSession(sid);
      bindSessionId(sid);
    }
    if (needsCreate) createSessionRow(sid, "New conversation");
    if (!(await flushSessionWrites(sid)) || !confirmedSessionIdsRef.current.has(sid)) return null;
    return isScopeCurrent() && activeSessionIdRef.current === sid ? sid : null;
  }, [bindSessionId, composer.bindSession, createSessionRow, flushSessionWrites, isScopeCurrent, sessionId]);

  const handleAddAttachments = useCallback(
    async (files: File[], source: AttachmentSource) => {
      if (
        forkIntentRef.current ||
        forkRequestRef.current?.busy ||
        executionDisabledRef.current ||
        !chatControlsRef.current.some((control) => control.widget === "attach_files")
      )
        return;
      const confirmation = ensureSessionForAttachments();
      const pendingSid = activeSessionIdRef.current;
      if (!pendingSid) return;
      const updatePending = (delta: number) => {
        const next = {
          ...attachmentPreparationsRef.current,
          [pendingSid]: (attachmentPreparationsRef.current[pendingSid] ?? 0) + delta,
        };
        attachmentPreparationsRef.current = next;
        setAttachmentPreparations(next);
      };
      updatePending(1);
      try {
        const sid = await confirmation;
        if (
          sid &&
          !executionDisabledRef.current &&
          chatControlsRef.current.some((control) => control.widget === "attach_files")
        )
          await attachments.addFiles(files, source, sid);
      } finally {
        updatePending(-1);
      }
    },
    [attachments.addFiles, ensureSessionForAttachments],
  );

  const buildTurnContext = useCallback(
    (resumedExchangeId?: string, selection: DiagramRef | null | undefined = diagramTarget) => {
      const saved = resumedExchangeId
        ? messages.find((message) => message.role === "user" && message.exchange_id === resumedExchangeId)?.metadata
            ?.extras?.conversation_target_options
        : undefined;
      const target = resumedExchangeId
        ? diagramPart({
            type: DIAGRAM_CAPABILITY,
            title: "",
            ...(saved && typeof saved === "object" ? (saved as Record<string, object>)[DIAGRAM_CAPABILITY] : {}),
          })
        : selection;
      return {
        diagramTarget: target ?? undefined,
        turnOptions: target
          ? { [DIAGRAM_CAPABILITY]: { diagram_id: target.diagram_id, revision_id: target.revision_id } }
          : undefined,
        runtimeContext: {
          ...(chatControls.some((control) => control.widget === "ask_user_toggle")
            ? { ask_user: composer.askUser }
            : {}),
          ...(composer.chatProfileId ? { model_choice: parseModelChoice(composer.chatProfileId) } : {}),
          ...(requestedEffort !== undefined ? { reasoning_effort: requestedEffort } : {}),
          ...(chatControls.some((control) => control.widget === "search_policy")
            ? { search_policy: composer.searchPolicy }
            : {}),
          ...(chatControls.some((control) => control.widget === "rag_scope")
            ? { search_rag_scope: composer.ragScope }
            : {}),
          // One conversation scope for every document consumer, including tabular alone.
          ...(DOCUMENT_SELECTION_SUPPORTED &&
          (composer.documentSelection !== null || chatControls.some((control) => control.widget === "document_scope"))
            ? {
                selected_document_libraries_ids: composer.documentSelection?.folderIds ?? null,
                selected_document_uids: composer.documentSelection?.documentIds ?? null,
              }
            : {}),
        },
      };
    },
    [
      diagramTarget,
      messages,
      composer.chatProfileId,
      composer.askUser,
      requestedEffort,
      composer.searchPolicy,
      composer.ragScope,
      composer.documentSelection,
      chatControls,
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
      /** The agents picked in the composer's `@` menu. */
      mentions?: Mention[],
      restartedExchangeId?: string,
      retriedPromptUses?: RuntimeExecuteRequest["prompt_uses"],
    ): Promise<boolean> => {
      const resumingPending = Boolean(pendingMessageId);
      const promptUses =
        turnCommand || skills?.length || pendingMessageId || interrupted?.action === "continue"
          ? undefined
          : (retriedPromptUses ?? draftPromptUses);
      if (promptUses && promptUses.length > 20) {
        showWarn({ summary: t("chatbot.commandMenu.runErrorTooMany", { limit: 20 }) });
        return false;
      }
      console.debug(
        `[useManagedChat] sendTurn() — inputChars=${inputCharacterCount} waitResponse=${waitResponse} sessionId=${sessionId ?? "null"}`,
      );
      const awaitingAgentQuestion =
        hitlHoldsComposer(pendingHitl, sessionId) || hitlHoldsComposer(hitlResumeOwnerRef.current, sessionId);
      if (
        (!resumingPending && !interrupted && (forkIntentRef.current !== null || forkRequestRef.current?.busy)) ||
        executionDisabledRef.current ||
        !text ||
        waitResponse ||
        awaitingAgentQuestion ||
        attachments.hasUploadingAttachments ||
        (attachmentPreparationsRef.current[activeSessionIdRef.current ?? ""] ?? 0) > 0 ||
        (!resumingPending && inputTooLong) ||
        modelPreparationError ||
        modelPreparationPending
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
      if (sendAttemptRef.current && !sendAttemptRef.current.cancelled) {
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
      try {
        // The page settles what the turn depends on first (a process draft saved).
        if (beforeTurn && (!(await beforeTurn()) || attempt.cancelled || !isScopeCurrent())) return false;
        // Composer input is left untouched until the session write barrier below
        // confirms success — clearing it eagerly would lose the user's message if
        // session creation fails, forcing a retype on retry.
        let sid = sessionId;
        const needsCreate = !sid || sessionCreateFailedIdRef.current.has(sid);
        if (!sid) {
          sid = attempt.sessionId;
          console.debug(`[useManagedChat] sendTurn() — no session, creating new sid=${sid}, calling bindSessionId`);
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
          // retry against the same (already URL-bound) sid whose prior creation
          // failed — see `sessionCreateFailedIdRef`.
          // A command turn titles itself from what was RUN, not from the
          // composer (which may hold only the partial query `Enter` matched)
          // and not from the prompt body (which would give every run of one
          // command the same name). The prompt's name reads best; any text
          // typed after the command is what makes this conversation its own.
          // The server may replace this initial title after the first admitted turn.
          const titleSource = turnCommand
            ? [turnCommand.prompt_name || `/${turnCommand.command}`, turnCommand.appended_text]
                .filter(Boolean)
                .join(" — ")
            : text;
          createSessionRow(sid, titleSource.slice(0, 120));
        }

        // Block the send entirely on any pending or just-failed session write —
        // including a context-prompt PATCH fired earlier that hasn't committed
        // yet. A failure already triggered its own toast (via the write's
        // onError above); nothing further to show here, just don't proceed —
        // the message stays in the composer for an explicit retry.
        const writesOk = await flushSessionWrites(sid);
        if (
          !writesOk ||
          !isScopeCurrent() ||
          executionDisabledRef.current ||
          attempt.cancelled ||
          activeSessionIdRef.current !== sid
        ) {
          console.debug("[useManagedChat] sendTurn() ABORTED — a pending session write failed");
          return false;
        }

        // Input/attachments stay untouched here too — cleared only from
        // onTurnStarted, once prepare-execution inside send() has actually
        // succeeded. A prepare-execution failure (404/503/network) must never
        // wipe text the user still needs to retry with; see useChatSse.ts.
        replacePendingHitls([]);
        lastHitlExchangeRef.current = null;
        hitlDraftsRef.current.clear();
        replaceStagedHitlAnswers(new Map());
        setSelectedHitlKey(null);
        console.debug(`[useManagedChat] sendTurn() — calling send() with sid=${sid}`);
        const selectedDiagram =
          interrupted?.action === "restart" ? submittedDraftRef.current?.diagramTarget : diagramTarget;
        const {
          runtimeContext,
          turnOptions,
          diagramTarget: submittedDiagramTarget,
        } = buildTurnContext(restartedExchangeId, selectedDiagram ?? null);
        touchSessionActivity(sid);
        // `send()` receives the trimmed wire value, but a backend rejection must
        // restore the complete editable draft, including surrounding whitespace —
        // for a command, the command line the user actually typed.
        submittedDraftRef.current = {
          diagramTarget: submittedDiagramTarget,
          sessionId: sid,
          draft: retriedPromptUses ? (submittedDraftRef.current?.draft ?? draft) : draft,
          promptUses,
          pendingMessageId,
          text,
          command: turnCommand,
          skills,
          mentions,
        };
        return send(
          text,
          sid,
          {
            ...runtimeContext,
            ...(turnCommand ? { command: turnCommand } : {}),
            ...(mentions?.length ? { mentions } : {}),
            ...(skills?.length ? { skills } : {}),
          },
          turnOptions,
          interrupted,
          pendingMessageId,
          attachments.attachments.filter((a) => a.status === "ready" && a.documentUid),
          promptUses,
        );
      } catch (error) {
        if (isScopeCurrent() && !attempt.cancelled && activeSessionIdRef.current === attempt.sessionId)
          notifySessionSaveFailed(error);
        return false;
      } finally {
        if (sendAttemptRef.current === attempt) sendAttemptRef.current = null;
      }
    },
    [
      attachments.hasUploadingAttachments,
      attachments.attachments,
      input,
      draft,
      draftPromptUses,
      inputCharacterCount,
      inputTooLong,
      modelPreparationError,
      modelPreparationPending,
      waitResponse,
      pendingHitl,
      replacePendingHitls,
      replaceStagedHitlAnswers,
      sessionId,
      buildTurnContext,
      diagramTarget,
      composer.bindSession,
      bindSessionId,
      createSessionRow,
      flushSessionWrites,
      isScopeCurrent,
      touchSessionActivity,
      send,
      maxChatInputChars,
      notifySessionSaveFailed,
      showError,
      t,
      beforeTurn,
    ],
  );

  const handleSend = useCallback(
    async (mentions?: Mention[]) => {
      if (
        forkIntentRef.current ||
        forkRequestRef.current?.busy ||
        executionDisabledRef.current ||
        waitingForContentExplanation
      )
        return;
      const text = input.trim();
      if (!text || inputTooLong) return;
      if (waitResponse) {
        if (diagramTarget) {
          showWarn({ summary: t("chatbot.steering.waitForDiagram") });
          return;
        }
        // Mentions, like commands and skills, cannot join a running turn.
        if (
          mentions?.length ||
          attachments.hasUploadingAttachments ||
          (attachmentPreparationsRef.current[activeSessionIdRef.current ?? ""] ?? 0) > 0
        ) {
          showWarn({ summary: t("chatbot.steering.textOnly") });
          return;
        }
        const sid = sessionId;
        if (!sid) return;
        const messageId = uuidv4();
        setInput("");
        const result = await steerActiveTurn(sid, messageId, text, draftPromptUses);
        if (result === "rejected" && isScopeCurrent() && activeSessionIdRef.current === sid) {
          setDraft((current) => (current.text ? current : draft));
          showWarn({ summary: t("chatbot.steering.unavailable") });
        }
        return;
      }
      const leading = input.length - input.trimStart().length;
      await sendTurn(text, undefined, undefined, undefined, undefined, shiftMentions(mentions, -leading));
    },
    [
      sendTurn,
      input,
      draft,
      draftPromptUses,
      isScopeCurrent,
      waitResponse,
      waitingForContentExplanation,
      sessionId,
      steerActiveTurn,
      diagramTarget,
      attachments.hasUploadingAttachments,
      inputTooLong,
      showWarn,
      t,
    ],
  );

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
        const submitted = await steerActiveTurn(sessionId, messageId, text);
        if (submitted !== "accepted") {
          if (submitted === "rejected") showWarn({ summary: t("chatbot.steering.unavailable") });
          return;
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
      attachments.hasUploadingAttachments ||
      (attachmentPreparations[sessionId] ?? 0) > 0 ||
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
  }, [
    sessionId,
    waitResponse,
    isHistorySettled,
    isLoadingHistory,
    messages,
    retryPendingMessage,
    attachments.hasUploadingAttachments,
    attachmentPreparations,
    pendingHitl,
  ]);
  const requestFork = () => {
    if (forkIntentRef.current || forkRequestRef.current?.busy || !isScopeCurrent()) return;
    forkIntentRef.current = visit;
    setForkIntent(visit);
    setInput("");
  };
  useEffect(() => {
    if (!forkIntent || forkIntentRef.current !== visit || forkIntent !== visit) return;
    if (!isScopeCurrent() || executionDisabled || !sessionId || historyUnavailable) {
      cancelFork();
      showError({ summary: t("chatbot.fork.failed"), detail: t("chatbot.fork.latestUnavailable") });
      return;
    }
    if (
      waitResponse ||
      waitResponseRef.current ||
      sendAttemptRef.current ||
      pendingHitlsRef.current.length ||
      hitlResumeOwnerRef.current ||
      !sameSession ||
      !isHistorySettled ||
      isLoadingHistory ||
      attachments.hasUploadingAttachments ||
      (attachmentPreparations[sessionId] ?? 0) > 0 ||
      messages.some((message) => message.metadata?.extras?.steering_state === "pending")
    )
      return;
    // Never skip an unfinished/failed last exchange to branch an older answer.
    const latest = threadMessages[threadMessages.length - 1];
    cancelFork();
    if (latest?.role !== "assistant" || !latest.forkExchangeId) {
      showError({ summary: t("chatbot.fork.failed"), detail: t("chatbot.fork.latestUnavailable") });
      return;
    }
    void forkConversation(latest.forkExchangeId);
  }, [
    forkIntent,
    visit,
    isScopeCurrent,
    executionDisabled,
    sessionId,
    historyUnavailable,
    cancelFork,
    showError,
    t,
    waitResponse,
    sameSession,
    isHistorySettled,
    isLoadingHistory,
    attachments.hasUploadingAttachments,
    attachmentPreparations,
    messages,
    threadMessages,
    forkConversation,
    pendingHitl,
    resumingAgentQuestionSessionId,
  ]);
  // Read at answer time, like buildTurnContextRef, so the card's handler keeps
  // its identity across keystrokes.
  const restartLastTurn = (exchangeId: string) => {
    const submitted = submittedDraftRef.current;
    return sendTurn(
      submitted?.text ?? input.trim(),
      submitted?.command,
      { action: "restart" },
      submitted?.skills,
      undefined,
      submitted?.mentions,
      submitted ? undefined : exchangeId,
      submitted?.promptUses,
    );
  };
  const restartLastTurnRef = useRef(restartLastTurn);
  restartLastTurnRef.current = restartLastTurn;

  // Runs a prompt command: the assembled text goes on the wire, the descriptor
  // on the turn's context, and the composer keeps the short command line the
  // user typed until the turn actually starts.
  const runSkill = useCallback(
    async (run: { text: string; skills: SkillInvocation[]; mentions?: Mention[] }) => {
      if (waitResponse) {
        showWarn({ summary: t("chatbot.steering.textOnly") });
        return;
      }
      await sendTurn(run.text, undefined, undefined, run.skills, undefined, run.mentions);
    },
    [sendTurn, waitResponse, showWarn, t],
  );

  const runCommand = useCallback(
    async (run: { text: string; command: TurnCommand; skills?: SkillInvocation[]; mentions?: Mention[] }) => {
      if (waitResponse) {
        showWarn({ summary: t("chatbot.steering.textOnly") });
        return;
      }
      await sendTurn(run.text, run.command, undefined, run.skills, undefined, run.mentions);
    },
    [sendTurn, waitResponse, showWarn, t],
  );

  const handleHitlAnswer = useCallback(
    (answer: string | boolean | undefined, freeText?: string, skipped = false, rememberApproval = false) => {
      if (executionDisabledRef.current || !pendingHitl || answeredHitlKeysRef.current.has(hitlKey(pendingHitl))) return;
      // A card decided while its conversation was open can answer after the person left it:
      // that answer must not touch the conversation now on screen.
      if (activeSessionIdRef.current !== pendingHitl.session_id) return;
      if (pendingHitl.payload.stage === "execution_interrupted") {
        // Not a HITL resume: the answer is a new turn that continues or restarts.
        const prompt = pendingHitl;
        const interruptionId = prompt.payload.metadata?.interruption_id;
        replacePendingHitls([]);
        if (answer === "later") {
          cancelFork();
          return;
        }
        // A request that never started leaves the run interrupted: offer the choice again.
        const restoreIfNotSent = (started: boolean) => {
          if (!started && activeSessionIdRef.current === prompt.session_id) {
            if (pendingHitlsRef.current.length === 0) replacePendingHitls([prompt]);
          }
        };
        if (answer === "continue" && typeof interruptionId === "string" && interruptionId) {
          const { runtimeContext, turnOptions } = buildTurnContextRef.current(prompt.exchange_id);
          void send("", prompt.session_id, runtimeContext, turnOptions, { action: "continue", interruptionId }).then(
            restoreIfNotSent,
          );
        } else {
          void restartLastTurnRef.current(prompt.exchange_id).then(restoreIfNotSent);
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
      answeredHitlKeysRef.current.add(hitlKey(prompt));
      hitlResumeOwnerRef.current = prompt;
      if (prompt.payload.stage === "agent_question") setResumingAgentQuestionSessionId(prompt.session_id);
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
        answeredHitlKeysRef.current.delete(hitlKey(prompt));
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
          if (prompt.payload.stage === "agent_question") setResumingAgentQuestionSessionId(null);
        });
    },
    [
      agentInstanceId,
      maxChatInputChars,
      pendingHitl,
      replacePendingHitls,
      send,
      sendHitlResume,
      showError,
      t,
      cancelFork,
    ],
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
      setResumingAgentQuestionSessionId(owner.session_id);
      const submittedKeys = new Set(prompts.map(hitlKey));
      for (const key of submittedKeys) answeredHitlKeysRef.current.add(key);
      const withdrawAnswers = () => {
        for (const key of submittedKeys) answeredHitlKeysRef.current.delete(key);
      };
      let cleared = false;
      const clearAcceptedBatch = () => {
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
            withdrawAnswers();
            return;
          }
          clearAcceptedBatch();
        })
        .catch((error) => {
          console.error("[useManagedChat] HITL batch resume failed", error);
          withdrawAnswers();
        })
        .finally(() => {
          if (hitlResumeOwnerRef.current !== owner) return;
          hitlResumeOwnerRef.current = null;
          setResumingAgentQuestionSessionId(null);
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
    if (availabilityDisabled && !agentConfigurationChanged) return;
    cancelFork();
    setConfigurationRefused(false);
    const attempt = sendAttemptRef.current;
    if (attempt) attempt.cancelled = true;
    locallyCreatedSessionIdRef.current = null;
    activeSessionIdRef.current = null;
    composer.discardDraft();
    composer.reset(null, []);
    reset();
    setInput("");
    submittedDraftRef.current = null;
    pendingStartRef.current = null;
    skipResetOnSessionBindRef.current = false;
    if (!sessionId) void prepareChatControls(null).catch(() => {});
    replacePendingHitls([]);
    lastHitlExchangeRef.current = null;
    answeredHitlKeysRef.current.clear();
    hitlDraftsRef.current.clear();
    replaceStagedHitlAnswers(new Map());
    setSelectedHitlKey(null);
    hitlDraftOwnerRef.current += 1;
    setHitlFreeText("");
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("session");
        return next;
      },
      { replace: true },
    );
  }, [
    setSearchParams,
    replacePendingHitls,
    replaceStagedHitlAnswers,
    reset,
    sessionId,
    composer.discardDraft,
    composer.reset,
    cancelFork,
    availabilityDisabled,
    agentConfigurationChanged,
    prepareChatControls,
  ]);

  const commitTitle = useCallback(
    async (title: string) => {
      if (!sessionId || sessionUnavailable) return;
      try {
        const saved = await refreshSession({ spaceId, sessionId, updateSessionRequest: { title } }).unwrap();
        if (isScopeCurrent() && activeSessionIdRef.current === sessionId) setRenamedTitle(saved.title);
      } catch (error) {
        if (isScopeCurrent() && activeSessionIdRef.current === sessionId) notifySessionSaveFailed(error);
      }
    },
    [spaceId, sessionId, sessionUnavailable, refreshSession, notifySessionSaveFailed, isScopeCurrent],
  );

  const setContextPrompts = useCallback((_ids: string[]) => {}, []);

  const guardChange = useCallback(
    <Args extends unknown[]>(action: (...args: Args) => unknown) =>
      (...args: Args) => {
        if (!executionDisabledRef.current) return action(...args);
      },
    [],
  );
  const guardedComposer = useMemo(
    () => ({
      setDocumentSelection: guardChange(composer.setDocumentSelection),
      setSearchPolicy: guardChange(composer.setSearchPolicy),
      setRagScope: guardChange(composer.setRagScope),
      setReasoningEffort: guardChange(composer.setReasoningEffort),
      setAskUser: guardChange(composer.setAskUser),
      setChatProfileId: guardChange(composer.setChatProfileId),
    }),
    [
      guardChange,
      composer.setDocumentSelection,
      composer.setSearchPolicy,
      composer.setRagScope,
      composer.setReasoningEffort,
      composer.setAskUser,
      composer.setChatProfileId,
    ],
  );
  const setComposerInput = useMemo(() => guardChange(setInput), [guardChange]);
  const deletePersistedAttachment = useCallback(
    async (id: string) => {
      return !executionDisabledRef.current && (await attachments.deletePersistedAttachment(id));
    },
    [attachments.deletePersistedAttachment],
  );

  return {
    sessionId,
    // The embedded Rust agent has no Python runtime workspace.
    diagramHistoryUrl:
      sameSession && isHistoryAuthorized && !sessionUnavailable && (!fork || fork.state === "ready")
        ? sessionData?.messages_url
        : null,
    workspaceFilesUrl:
      (!fork || fork.state === "ready") && sessionData?.runtime_id !== "control-plane"
        ? sessionData?.messages_url?.replace(/\/messages$/, "/workspace/files")
        : undefined,
    sessionTitle: sameSession && !sessionUnavailable ? sessionTitle : null,
    agentDisplayName,
    isReadOnly,
    executionDisabled: executionDisabled || restoringFork,
    fork,
    forkBusy:
      (forkBusy && forkRequestRef.current?.visit === visit && !forkRequestRef.current.cancelled) ||
      forkIntent === visit,
    forkQueued: forkIntent === visit,
    requestFork,
    canFork: !availabilityDisabled && sameSession,
    forkConversation,
    forkSource:
      !forkSource.error && forkSource.currentData?.session_id === fork?.source_session_id
        ? forkSource.currentData
        : undefined,
    sessionUnavailable,
    agentConfigurationChanged,
    preparationUnavailable,
    preparationErrorDetail,
    modelPreparationError,
    modelPreparationPending,
    dictationAvailable: preparation?.dictation_available === true,
    historyErrorKey: sessionErrorKey ?? historyErrorKey,
    historyUnavailable,
    retryHitlAvailability,
    agentInstance,
    capabilityIds,
    callableAgents,
    chatControls,
    models: preparation?.models,
    skills: preparation?.skills?.availability === "unavailable" ? undefined : (preparation?.skills ?? undefined),
    skillsUnavailable:
      !!preparation?.skill_detail_url_template &&
      preparation.skills?.supported === true &&
      preparation.skills.availability === "unavailable",
    skillsSupported: !!preparation?.skill_detail_url_template,
    skillDetailUrlTemplate: preparation?.skill_detail_url_template,
    refreshSkills: async () => ({
      data: (await prepareChatControls(sessionId, requestedModel.choice, requestedEffort)).skills ?? undefined,
    }),
    supportsHitl: preparation?.supports_hitl === true,
    input,
    setInput: setComposerInput,
    insertPrompt,
    onDraftEdit,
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
    resumingAgentQuestionSessionId,
    hitlFreeText,
    setHitlFreeText: setSelectedHitlFreeText,
    documentSelection: composer.documentSelection,
    attachments: attachments.attachments,
    persistedAttachments: attachments.persistedAttachments,
    isHydratingAttachments: attachments.isHydratingAttachments,
    attachmentsUploading:
      attachments.hasUploadingAttachments ||
      (attachmentPreparations[sessionId ?? locallyCreatedSessionIdRef.current ?? ""] ?? 0) > 0,
    handleAddAttachments,
    retryAttachmentUpload: async (id: string, file: File) => {
      if (
        !forkIntentRef.current &&
        !forkRequestRef.current?.busy &&
        !executionDisabledRef.current &&
        chatControlsRef.current.some((control) => control.widget === "attach_files")
      )
        await attachments.retryUpload(id, file);
    },
    attachmentListError: attachments.listError,
    refreshAttachments: attachments.refreshAttachments,
    // Unguarded: dismissing a failed chip is local, and the hook itself blocks backend deletion.
    removeAttachment: attachments.removeAttachment,
    deletePersistedAttachment,
    setDocumentSelection: guardedComposer.setDocumentSelection,
    searchPolicy: composer.searchPolicy,
    setSearchPolicy: guardedComposer.setSearchPolicy,
    ragScope: composer.ragScope,
    setRagScope: guardedComposer.setRagScope,
    reasoningEffort: composer.reasoningEffort,
    setReasoningEffort: guardedComposer.setReasoningEffort,
    askUser: composer.askUser,
    setAskUser: guardedComposer.setAskUser,
    chatProfileId: composer.chatProfileId,
    setChatProfileId: guardedComposer.setChatProfileId,
    contextPromptIds,
    setContextPrompts,
    threadMessages,
    messages: mayShowMessages ? messages : [],
    waitResponse,
    waitingForContentExplanation,
    isLoadingHistory,
    isHistorySettled,
    isHistoryAuthorized,
    handleSend,
    retryPendingMessage,
    runCommand,
    runSkill,
    handleHitlAnswer,
    handleSendAllHitl,
    handleSkipAllHitl,
    handleAbort: () => {
      cancelFork();
      abort();
    },
    startNewConversation,
    commitTitle,
  };
}
