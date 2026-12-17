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

import { DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { useTranslation } from "react-i18next";
import { ConversationThread } from "./ConversationThread/ConversationThread";
import { ManagedChatWelcome } from "./ManagedChatWelcome";
import { McpOAuthConnections } from "./McpOAuthConnections";
import { ConversationOutlineRail } from "@shared/molecules/ConversationOutlineRail/ConversationOutlineRail";
import { sameTurnIds, toOutlinePreview, toTurnIds } from "@shared/molecules/ConversationOutlineRail/outlineItems";
import { RichInputField } from "@shared/molecules/RichInputField/RichInputField";
import type { InlinePromptTarget } from "@shared/molecules/RichInputField/InlineSkillInput";
import { SessionTitleEditor } from "@shared/molecules/SessionTitleEditor/SessionTitleEditor";
import SkillDetailPanel from "@shared/molecules/SkillDetailPanel/SkillDetailPanel";
import CommandPromptPanel from "@shared/molecules/CommandPromptPanel/CommandPromptPanel";
import { DeleteChatDialog } from "@shared/organisms/ChatList/DeleteChatDialog";
import { CommandMenu } from "@shared/molecules/CommandMenu/CommandMenu";
import { FullReasoningPanel } from "@shared/molecules/FullReasoningPanel/FullReasoningPanel";
import { DebugRawDrawer } from "@shared/molecules/DebugRawDrawer/DebugRawDrawer";
import { TraceConsentControls } from "@shared/molecules/DebugRawDrawer/TraceConsentControls";
import { AttachmentChips } from "@shared/molecules/AttachmentChips/AttachmentChips";
import { SessionAttachmentsDrawer } from "@shared/molecules/SessionAttachmentsDrawer/SessionAttachmentsDrawer";
import { DocumentScopePanel } from "@shared/molecules/DocumentScopePanel/DocumentScopePanel";
import { AgentTodoPanel } from "@shared/molecules/AgentTodoPanel/AgentTodoPanel";
import { TraceDetailDrawer } from "@shared/molecules/ThoughtTrace/TraceDetailDrawer/TraceDetailDrawer";
import { TraceDrawerProvider } from "@shared/molecules/ThoughtTrace/traceDrawerContext";
import {
  findTraceEntry,
  skillFileReadOf,
  skillLoadOf,
  traceEntryKey,
  type TraceEntry,
} from "../../../utils/traceUtils";
import { MAX_TURN_PROMPTS, usablePromptList } from "@rework/utils/skillInvocation";
import { isAgentTodoSnapshotSettled, latestAgentTodoSnapshot, presentAgentTodos } from "../../../utils/agentTodo";
import { ComposerActionsMenu } from "@shared/molecules/ComposerActionsMenu/ComposerActionsMenu";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { useTourBlocksSend, useTourLayoutRefresh } from "@rework/features/onboarding/runTour";
import { UploadWarningAckDialog } from "@shared/molecules/UploadWarningAckDialog/UploadWarningAckDialog";
import { CapabilitySidePanelHost } from "../../../features/capabilities/CapabilitySidePanelHost";
import { rememberPanelClosed, rememberPanelOpen } from "../../../features/capabilities/capabilityPanelMemory";
import { ComposerControlSlot } from "../../../features/capabilities/ComposerControlSlot";
import { COMPOSER_CHIP_WIDGETS, ReasoningChip } from "../../../features/capabilities/ReasoningChip";
import { ChatLauncherRail } from "../../../features/capabilities/ChatLauncherRail";
import {
  requestSidePanelOpen,
  selectSidePanelOpenRequest,
} from "../../../features/capabilities/sidePanelOpenRequestSlice";
import {
  DIAGRAM_CAPABILITY,
  DiagramHistoryUrlContext,
  diagramPart,
  rememberDiagram,
  rememberedDiagram,
  selectDiagram,
  selectDiagramSession,
} from "../../../features/capabilities/technical_diagram/diagramState";
import { useOpenSessionId } from "../../../features/capabilities/useOpenSessionId";
import PromptSelectionChatPanel from "@shared/molecules/PromptSelectionChatPanel/PromptSelectionChatPanel.tsx";
import type { CommandDescriptor } from "../../../../slices/runtime/runtimeOpenApi";
import { conversationTokenTotals } from "./toThreadMessages";
import { useChatAutoScroll } from "../../../core/hooks/useChatAutoScroll";
import { useRefetchOnWindowFocus } from "../../../core/hooks/crossSessionRefresh";
import { readOnce } from "@rework/core/utils/readOnce";
import { useConversationJump } from "../../../core/hooks/useConversationJump";
import { useOutlineScrollSpy } from "../../../core/hooks/useOutlineScrollSpy";
import { ChatNavPanelToggle } from "./ChatNavPanelToggle";
import { hitlHoldsComposer } from "./hitlHoldsComposer";
import { useManagedChat } from "./useManagedChat";
import { useConversationFork } from "./useConversationFork";
import { useConversationContext } from "./useConversationContext";
import { ContextUsageRing } from "./ContextUsageRing";
import { conversationHref } from "@core/hooks/useBackgroundTurnNotifications";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import Button from "@shared/atoms/Button/Button";
import { useComposerCommands } from "./useComposerCommands";
import type { ThreadMessage } from "@rework/types/thread";
import { useComposerRecall } from "./useComposerRecall";
import { useInitialPrompt } from "./useInitialPrompt";
import { useUploadWarningAcknowledgement } from "../../../core/hooks/useUploadWarningAcknowledgement";
import { usePastedFiles } from "./usePastedFiles";
import type { AttachmentSource } from "@rework/types/attachments";
import { useFrontendBootstrap } from "../../../../hooks/useFrontendBootstrap";
import {
  useEffectiveChatModelQuery,
  useGetTeamQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  useGetAgentInstanceSkillDetailQuery,
  useLazyGetTeamPromptControlPlaneV1TeamsTeamIdPromptsPromptIdGetQuery,
  type ContextPromptSummary,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { useTeamCapabilities } from "@hooks/useTeamCapabilities.ts";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import Chip from "@shared/atoms/Chip/Chip";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import {
  knowledgeFlowApi,
  useTranscribeAudioKnowledgeFlowV1AudioTranscriptionsPostMutation,
} from "../../../../slices/knowledgeFlow/knowledgeFlowOpenApi";
import type { store } from "../../../../common/store";
import { transcribeAudioClip } from "./knowledgeFlowTranscription";
import styles from "./ManagedChatPage.module.scss";

type ActivePushDrawer =
  | { kind: "skill"; name: string }
  | { kind: "skill-file"; entryKey: string }
  | { kind: "attachments" }
  | { kind: "capability"; key: string }
  | { kind: "document-scope" }
  | { kind: "prompt-library" }
  | { kind: "debug" }
  | { kind: "full-reasoning" }
  // Carries the turn's own stored text: the prompt is overwritten on edit
  // and gone once deleted, so it cannot be re-fetched by id.
  | { kind: "command-prompt"; text: string; command: string | null; promptName: string | null }
  // A composer token: nothing is sent yet, so the prompt is read as it is now.
  | { kind: "prompt-preview"; promptId: string; promptTeamId: string; command: string; promptName: string }
  | null;

// A focus refetch of the composer's model list waits this long after the last read.
const MODEL_READ_MIN_AGE_MS = 30_000;

export default function ManagedChatPage({ teamId, agentInstanceId }: { teamId: string; agentInstanceId: string }) {
  const { t, i18n } = useTranslation();
  const { key: navigationKey, search: locationSearch } = useLocation();
  const { agentsNicknameSingular, agentIconName } = useFrontendProperties();
  const { showError } = useToast();

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const chatColumnRef = useRef<HTMLDivElement>(null);
  useTourLayoutRefresh(chatColumnRef);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The capability side-panel and the session attachments drawer are both
  // `InlineDrawer layout="push"` — sharing one slot keeps at most one open at
  // a time so their widths never cumulate.
  const [activePushDrawer, setActivePushDrawer] = useState<ActivePushDrawer>(null);
  const openSkill = useCallback(
    (name: string) =>
      setActivePushDrawer((drawer) =>
        drawer?.kind === "skill" && drawer.name === name ? null : { kind: "skill", name },
      ),
    [],
  );
  const previewSkillName = activePushDrawer?.kind === "skill" ? activePushDrawer.name : null;
  const promptPreviewDrawer = activePushDrawer?.kind === "prompt-preview" ? activePushDrawer : null;
  const previewPromptIdRef = useRef<string | null>(null);
  previewPromptIdRef.current = promptPreviewDrawer?.promptId ?? null;
  const skillPreview = useGetAgentInstanceSkillDetailQuery(
    { teamId, agentInstanceId, skillName: previewSkillName ?? "" },
    { skip: !previewSkillName, refetchOnMountOrArgChange: true },
  );
  const previewScope = useRef({ teamId, agentInstanceId });
  useEffect(() => {
    if (previewScope.current.teamId !== teamId || previewScope.current.agentInstanceId !== agentInstanceId) {
      setActivePushDrawer((drawer) =>
        drawer?.kind === "skill" || drawer?.kind === "skill-file" || drawer?.kind === "prompt-preview" ? null : drawer,
      );
      previewScope.current = { teamId, agentInstanceId };
    }
  }, [teamId, agentInstanceId]);
  const attachmentsDrawerOpen = activePushDrawer?.kind === "attachments";

  const activeCapabilityKey = activePushDrawer?.kind === "capability" ? activePushDrawer.key : null;
  const [dragActive, setDragActive] = useState(false);
  // Trace detail panel state is lifted here so the drawer is a sibling of the main
  // column. We store the selected entry's *key* (not a snapshot) and re-resolve it
  // against the live message list below, so reasoning streams into the open drawer
  // as deltas arrive. Trace rows open it through TraceDrawerProvider.
  const [selectedTraceKey, setSelectedTraceKey] = useState<string | null>(null);
  const traceDrawerActions = useMemo(
    () => ({
      openTrace: (entry: TraceEntry) => {
        const skill = entry.kind === "solo" ? skillLoadOf(entry.message) : null;
        if (skillFileReadOf(entry)) {
          setSelectedTraceKey(null);
          const entryKey = traceEntryKey(entry);
          setActivePushDrawer((drawer) =>
            drawer?.kind === "skill-file" && drawer.entryKey === entryKey ? null : { kind: "skill-file", entryKey },
          );
        } else if (skill) {
          setSelectedTraceKey(null);
          openSkill(skill.name);
        } else {
          setSelectedTraceKey(traceEntryKey(entry));
        }
      },
    }),
    [openSkill],
  );

  const { activeTeam } = useFrontendBootstrap();
  const isPersonalTeam = teamId === activeTeam?.id;
  const { data: fetchedTeam } = useGetTeamQuery({ teamId }, { skip: isPersonalTeam });
  const team = isPersonalTeam ? activeTeam : fetchedTeam;
  const { canAdministerAdmins } = useTeamCapabilities(team);
  const isAdmin = isPersonalTeam || canAdministerAdmins;

  // The agent's recommended model and the models a member may pick. Its own
  // read: prepare-execution runs on every send and stays free of pod-catalog
  // fetches. Saving the team's models or the agent refetches it; an admin change
  // made in another browser lands on window focus (at most every 30 s: each read
  // also asks the pod for its catalog) or when a conversation opens.
  // `currentData`: another agent's model list must never judge this agent's choice.
  // A deleted agent has no model to read: its conversation is read-only.
  const [agentDeleted, setAgentDeleted] = useState(false);
  const {
    currentData: effectiveChatModel,
    isError: modelReadFailed,
    fulfilledTimeStamp: modelReadAt,
    refetch: refetchEffectiveChatModel,
  } = useEffectiveChatModelQuery(
    { teamId, agentInstanceId },
    { skip: agentDeleted, refetchOnMountOrArgChange: MODEL_READ_MIN_AGE_MS / 1000 },
  );
  const refetchStaleModelRead = useCallback(() => {
    if (modelReadAt !== undefined && Date.now() - modelReadAt < MODEL_READ_MIN_AGE_MS) return;
    void refetchEffectiveChatModel();
  }, [modelReadAt, refetchEffectiveChatModel]);
  useRefetchOnWindowFocus(refetchStaleModelRead, agentDeleted);
  const diagramSessionId = useOpenSessionId();
  const diagramSession = useSelector((state: Parameters<typeof selectDiagramSession>[0]) =>
    selectDiagramSession(state, diagramSessionId),
  );
  const diagramSelection = diagramSession?.selection;
  const selectedDiagram = diagramSelection?.ref;
  const chat = useManagedChat({
    teamId,
    agentInstanceId,
    effectiveChatModel,
    modelReadFailed,
    diagramSelection: selectedDiagram,
  });
  const attachmentNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const { documentUid, name } of chat.persistedAttachments) {
      if (documentUid) names.set(documentUid, name);
    }
    return names;
  }, [chat.persistedAttachments]);
  const dispatch = useDispatch<typeof store.dispatch>();
  const loadCorpusDocumentName = useCallback(
    (uid: string) =>
      dispatch(async (dispatch, getState) => {
        const endpoint = knowledgeFlowApi.endpoints.getDocumentMetadataKnowledgeFlowV1DocumentsMetadataDocumentUidGet;
        const args = { documentUid: encodeURIComponent(uid) };
        const cached = endpoint.select(args)(getState()).data;
        const { identity } =
          cached ??
          (await readOnce((options) => dispatch(endpoint.initiate(args, options)), AbortSignal.timeout(15_000)));
        return identity.document_uid === uid ? identity.document_name : undefined;
      }),
    [dispatch],
  );
  const traceDrawerApi = useMemo(
    () => ({ ...traceDrawerActions, conversationMessages: chat.messages, attachmentNames, loadCorpusDocumentName }),
    [traceDrawerActions, chat.messages, attachmentNames, loadCorpusDocumentName],
  );
  const fork = useConversationFork(
    teamId,
    chat.sessionId,
    chat.executionDisabled,
    chat.threadMessages,
    chat.waitResponse || Boolean(chat.pendingHitl) || chat.isResumingHitl || chat.isRetryingSubmission,
  );
  const forkBusy = fork.queued || fork.busy;
  const forkStatus = chat.sessionData?.fork_status;
  // The reservation can reach the sidebar before the first session read returns.
  // A queued command stays silent until the reservation actually starts.
  const loadingBranch =
    chat.sessionId?.startsWith("fork-") && !chat.sessionData && !chat.sessionUnavailable && !chat.sessionNotFound;
  const openingBranch =
    forkStatus === "ready" &&
    !chat.historyUnavailable &&
    ((!chat.isHistorySettled && !chat.threadMessages.length) ||
      (chat.isHistorySettled && chat.isHydratingAttachments && !chat.hasAttachmentInventory));
  const preparingFork =
    fork.busy ||
    loadingBranch ||
    openingBranch ||
    forkStatus === "preparing" ||
    (forkStatus === "failed" && fork.retrying);
  const forkPending = preparingFork || forkStatus === "failed";
  const forkSourceId = chat.sessionData?.fork_source_session_id;
  const forkSourceStatus = chat.sessionData?.fork_source_status;
  const knownDiagram = diagramSession?.known;
  const panelCapabilityIds =
    knownDiagram && !chat.capabilityIds.includes(DIAGRAM_CAPABILITY)
      ? [...chat.capabilityIds, DIAGRAM_CAPABILITY]
      : chat.capabilityIds;
  const initializedDiagramSession = useRef<string | null>(null);
  useEffect(() => {
    const sessionId = chat.sessionId;
    if (!sessionId || initializedDiagramSession.current === sessionId || forkPending || !chat.isHistorySettled) return;
    initializedDiagramSession.current = sessionId;
    if (selectedDiagram) return;
    const remembered = rememberedDiagram(sessionId);
    if (remembered) {
      dispatch(selectDiagram({ sessionId, ...remembered }));
    } else if (forkStatus === "ready") {
      const inherited = chat.threadMessages
        .flatMap((message) => message.uiParts)
        .map(diagramPart)
        .reverse()
        .find((ref) => !!ref);
      if (inherited) {
        dispatch(selectDiagram({ sessionId, ref: inherited }));
        dispatch(requestSidePanelOpen({ capabilityId: DIAGRAM_CAPABILITY, widget: DIAGRAM_CAPABILITY }));
      }
    }
  }, [chat.sessionId, chat.isHistorySettled, chat.threadMessages, dispatch, forkPending, forkStatus, selectedDiagram]);
  useEffect(() => {
    if (chat.sessionId && diagramSelection) rememberDiagram(chat.sessionId, diagramSelection);
  }, [chat.sessionId, diagramSelection]);
  // The chat hook needs the model read, so its verdict comes back through state.
  if (chat.isReadOnly !== agentDeleted) setAgentDeleted(chat.isReadOnly);
  const lastModelReadSessionId = useRef(chat.sessionId);
  useEffect(() => {
    if (lastModelReadSessionId.current === chat.sessionId) return;
    lastModelReadSessionId.current = chat.sessionId;
    // A skipped query cannot be refetched; it starts by itself once the agent is live.
    if (!agentDeleted) void refetchEffectiveChatModel();
  }, [chat.sessionId, agentDeleted, refetchEffectiveChatModel]);

  // Opening a push drawer is a statement about ONE conversation, so switching
  // conversations closes it: the panels (capability, attachments, document
  // scope) all read the open session, and a drawer carried across would sit
  // there empty. A capability whose new conversation warrants its panel asks
  // for it again through the request counter above.
  const lastDrawerSessionId = useRef(chat.sessionId);
  useEffect(() => {
    if (lastDrawerSessionId.current === chat.sessionId) return;
    // Binding the FIRST conversation of a page load is not a switch - a panel a
    // probe just asked for must not be closed under it.
    const wasBound = Boolean(lastDrawerSessionId.current);
    lastDrawerSessionId.current = chat.sessionId;
    if (wasBound) setActivePushDrawer(null);
  }, [chat.sessionId]);

  // Has this conversation answered yet? `isLoadingHistory` cannot say: it is
  // false BEFORE a load starts and stays false on a cache hit, so an empty
  // thread never means an empty conversation on its own. Drives the loading
  // state, the welcome stage and the hold below. Rationale: COMPONENT-UX.md.
  const conversationUnresolved = chat.threadMessages.length === 0 && !chat.isHistorySettled;

  // Capability part renderers ask for their own panel (the ppt_filler preview
  // card after a fill); this page stays the single open-state authority and
  // applies the request — held until the thread is on screen, because mounting
  // a panel is one long synchronous task. Rationale: COMPONENT-UX.md.
  const sidePanelOpenRequest = useSelector(selectSidePanelOpenRequest);
  const lastSidePanelRequestId = useRef(sidePanelOpenRequest.requestId);
  const heldPanelRequest = useRef<{
    key: string | null;
    sessionId: string | null;
    drawer: ActivePushDrawer;
  } | null>(null);
  useEffect(() => {
    if (sidePanelOpenRequest.requestId !== lastSidePanelRequestId.current) {
      lastSidePanelRequestId.current = sidePanelOpenRequest.requestId;
      heldPanelRequest.current = {
        key: sidePanelOpenRequest.key,
        sessionId: chat.sessionId,
        drawer: activePushDrawer,
      };
    }
    const held = heldPanelRequest.current;
    if (!held) return;
    // A request speaks for the conversation it was made in AND for the drawer
    // it was made against. Leaving drops it rather than carrying it into the
    // next conversation; opening something else while it waits drops it too,
    // or the hold would reach over the user and shut what they just opened.
    if (held.sessionId !== chat.sessionId || held.drawer !== activePushDrawer) {
      heldPanelRequest.current = null;
      return;
    }
    if (conversationUnresolved) return;
    heldPanelRequest.current = null;
    if (held.key) setActivePushDrawer({ kind: "capability", key: held.key });
  }, [sidePanelOpenRequest, conversationUnresolved, chat.sessionId, activePushDrawer]);

  const handleCapabilityPanelChange = (key: string | null) =>
    setActivePushDrawer(key ? { kind: "capability", key } : null);

  // Which capability panel this conversation is left with, derived from the
  // drawer state rather than recorded at each of the dozen places that change
  // it — the attachments drawer retires the editor as surely as its own ✕ does.
  // Rationale: COMPONENT-UX.md.
  const panelMemorySessionRef = useRef(chat.sessionId);
  const recordedPanelKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const previousSessionId = panelMemorySessionRef.current;
    if (previousSessionId !== chat.sessionId) {
      panelMemorySessionRef.current = chat.sessionId;
      recordedPanelKeyRef.current = null;
      // A switch still carries the outgoing conversation's drawer state, and
      // the page's own close lands a render later: neither speaks for either
      // side. A FIRST bind keeps its drawer (`wasBound` above) — fall through.
      if (previousSessionId) return;
    }
    if (recordedPanelKeyRef.current === activeCapabilityKey) return;
    if (chat.sessionId) {
      if (recordedPanelKeyRef.current) rememberPanelClosed(chat.sessionId, recordedPanelKeyRef.current);
      if (activeCapabilityKey) rememberPanelOpen(chat.sessionId, activeCapabilityKey);
    }
    recordedPanelKeyRef.current = activeCapabilityKey;
  }, [chat.sessionId, activeCapabilityKey]);

  const [transcribeAudio] = useTranscribeAudioKnowledgeFlowV1AudioTranscriptionsPostMutation();
  // Use the rendered traces so the live drawer retains history availability annotations.
  const selectedTraceEntry = selectedTraceKey
    ? findTraceEntry(
        chat.threadMessages.flatMap((message) => message.traceMessages),
        selectedTraceKey,
      )
    : null;
  const fileTraceEntry =
    activePushDrawer?.kind === "skill-file" ? findTraceEntry(chat.messages, activePushDrawer.entryKey) : null;
  const previewFile = fileTraceEntry ? skillFileReadOf(fileTraceEntry) : null;
  const isInitialState =
    !forkPending &&
    chat.threadMessages.length === 0 &&
    !chat.waitResponse &&
    !conversationUnresolved &&
    chat.pendingHitl == null &&
    !chat.executionDisabled &&
    !chat.historyUnavailable;

  const showThread = !chat.sessionNotFound && !isInitialState;
  const searchRank = useMemo(() => {
    const raw = new URLSearchParams(locationSearch).get("message");
    const rank = raw && /^-?\d+$/.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(rank) ? rank : undefined;
  }, [locationSearch]);
  // Revalidation may replace cached history and reset the scroll position.
  const searchMatchReady = useMemo(
    () =>
      showThread &&
      !forkPending &&
      chat.isHistorySettled &&
      chat.sessionId != null &&
      searchRank !== undefined &&
      chat.messages.some((message) => message.session_id === chat.sessionId && message.rank === searchRank),
    [chat.isHistorySettled, chat.messages, chat.sessionId, forkPending, searchRank, showThread],
  );
  const searchMatch = useMemo(
    () => (searchMatchReady && searchRank !== undefined ? { rank: searchRank, key: navigationKey } : undefined),
    [navigationKey, searchMatchReady, searchRank],
  );
  const attachmentsCount = chat.persistedAttachments.length + chat.pendingAttachmentCleanup.length;

  const conversationTokens = useMemo(() => conversationTokenTotals(chat.threadMessages), [chat.threadMessages]);
  const todoSnapshot = useMemo(
    () => (chat.sessionNotFound ? null : latestAgentTodoSnapshot(chat.messages)),
    [chat.sessionNotFound, chat.messages],
  );
  const todoSnapshotSettled = useMemo(
    () => (todoSnapshot ? isAgentTodoSnapshotSettled(chat.messages, todoSnapshot.callId) : false),
    [chat.messages, todoSnapshot],
  );
  const presentedTodos = useMemo(
    () => presentAgentTodos(todoSnapshot?.todos ?? [], todoSnapshotSettled),
    [todoSnapshot, todoSnapshotSettled],
  );
  const todoRemainingCount = presentedTodos.filter((todo) => todo.status !== "completed").length;
  const hasRemainingTodos = todoRemainingCount > 0;
  const todoAnnouncement =
    todoSnapshot === null
      ? ""
      : todoRemainingCount === 0
        ? t("rework.agentTodoPanel.announcementComplete")
        : [
            t("rework.agentTodoPanel.remaining", { count: todoRemainingCount }),
            ...presentedTodos.map((todo) => `${t(`rework.agentTodoPanel.status.${todo.status}`)}: ${todo.content}`),
          ].join(". ");
  const todoPanelSessionId = chat.sessionId ?? chat.messages[chat.messages.length - 1]?.session_id ?? null;
  const conversationContext = useConversationContext({
    scope: JSON.stringify([
      teamId,
      agentInstanceId,
      navigationKey,
      chat.sessionId,
      chat.chatProfileId,
      effectiveChatModel?.capability_id,
    ]),
    sessionId: chat.sessionId,
    profileId: chat.chatProfileId,
    revision: chat.threadMessages[chat.threadMessages.length - 1]?.id,
    enabled: !chat.executionDisabled && !forkPending,
    busy: chat.waitResponse || Boolean(chat.pendingHitl) || chat.isResumingHitl || chat.isRetryingSubmission,
    request: chat.conversationContext,
    onCompacted: chat.markContextCompacted,
  });
  const followingLiveWork = chat.waitResponse || conversationContext.compacting;

  // Keeps the running turn in view. The key changes when the conversation is
  // replaced or a new user turn starts — the two moments the view jumps to the
  // bottom — and never on a streaming token. `hasAnswerText` separates the two
  // phases: trace rows are followed to the bottom, answer text only until it
  // has filled ANSWER_FOLLOW_FRACTION of the viewport.
  const lastTurn = chat.threadMessages[chat.threadMessages.length - 1];
  const userTurnCount = useMemo(
    () => chat.threadMessages.reduce((n, m) => (m.role === "user" ? n + 1 : n), 0),
    [chat.threadMessages],
  );
  useChatAutoScroll(scrollContainerRef, {
    // Session id included: two conversations can hold the same number of turns,
    // and switching between them must still land at the bottom.
    turnKey: `${chat.sessionId ?? ""}:${userTurnCount}`,
    isStreaming: followingLiveWork,
    hasAnswerText: Boolean(lastTurn?.isStreaming && lastTurn.text),
    traceCount: lastTurn?.traceMessages.length ?? 0,
    isAwaitingHuman: chat.pendingHitl != null,
    searchMatchKey: searchMatch?.key,
  });
  // ── Outline rail ────────────────────────────────────────────────────────
  // Frozen while a turn runs: the rail then takes no input, so it can never
  // write the conversation's scroll position while useChatAutoScroll owns it.
  const outlineFrozen = followingLiveWork || chat.pendingHitl != null;
  // Derived from the messages themselves, then handed back by identity when it
  // describes the same rail. The message list is replaced on every streamed
  // token, so compare turn IDs to keep the rail stable without ignoring
  // changes to the turn list that leave its length the same.
  const outlineTurnIdsRef = useRef<string[]>([]);
  const outlineTurnIds = useMemo(() => {
    const next = toTurnIds(chat.threadMessages);
    if (sameTurnIds(outlineTurnIdsRef.current, next)) return outlineTurnIdsRef.current;
    outlineTurnIdsRef.current = next;
    return next;
  }, [chat.threadMessages]);
  const activeTurnId = useOutlineScrollSpy(scrollContainerRef, outlineTurnIds, outlineFrozen);
  const jumpToTurn = useConversationJump(scrollContainerRef, outlineFrozen);
  // Reads the message list only when a mark is actually hovered — see
  // ConversationOutlineRail's PreviewTile. Through a ref, so this callback keeps
  // one identity for the life of the page: keyed on `threadMessages` it would
  // change on every streamed token and defeat the rail's own `memo`, which is
  // the whole thing that keeps streaming off the rail's back.
  const threadMessagesRef = useRef(chat.threadMessages);
  threadMessagesRef.current = chat.threadMessages;
  const outlinePreview = useCallback((turnId: string) => toOutlinePreview(threadMessagesRef.current, turnId), []);

  // CAPAB-01 #1976: attachments are allowed when the resolved chat controls
  // (ExecutionPreparation.chat_controls) include an `attach_files` descriptor —
  // supersedes the retired `EffectiveChatOptions.attach_files`.
  const allowChatAttachments =
    !forkPending && !chat.executionDisabled && chat.chatControls.some((control) => control.widget === "attach_files");
  const awaitingHumanAnswer =
    hitlHoldsComposer(chat.pendingHitl, chat.sessionId) ||
    (chat.sessionId !== null && chat.resumingAgentQuestionSessionId === chat.sessionId);
  // Drop and paste reach the whole page: they follow the composer, held while a question waits.
  const acceptsDroppedFiles = allowChatAttachments && !awaitingHumanAnswer && !forkBusy;

  // The rail's attachments launcher. Offered when the agent still exposes
  // attaching OR the conversation already holds files: an older session whose
  // agent lost `attach_files` must not lose the way back to its own files.
  // The conversation's own panels, above the capability viewers. The prompt
  // library is reachable from the composer's add menu too — the rail is a
  // second door to the same panel, not a different one.
  const railLaunchers = useMemo(
    () => [
      ...(allowChatAttachments || attachmentsCount > 0
        ? [
            {
              key: "attachments",
              label: t("chatbot.sessionAttachments.title"),
              icon: "folder" as const,
              badgeCount: attachmentsCount,
              selected: attachmentsDrawerOpen,
              onOpen: () => setActivePushDrawer((v) => (v?.kind === "attachments" ? null : { kind: "attachments" })),
            },
          ]
        : []),
      ...(!chat.executionDisabled
        ? [
            {
              key: "prompt-library",
              label: t("chatbot.promptSelectionPanel.menuRow"),
              icon: "chat" as const,
              selected: activePushDrawer?.kind === "prompt-library",
              onOpen: () =>
                setActivePushDrawer((v) => (v?.kind === "prompt-library" ? null : { kind: "prompt-library" })),
            },
          ]
        : []),
    ],
    [chat.executionDisabled, allowChatAttachments, attachmentsCount, attachmentsDrawerOpen, activePushDrawer, t],
  );
  // The composer options menu always renders: even when an agent exposes no
  // search options, the prompt-library row is always available (personal +
  // team library + platform defaults).

  // Picking a library prompt inserts its content straight into the composer draft
  // (it is not attached as a session-context chip). The prompt text lives on the
  // full record, not the summary, so we fetch it on demand; personal-scope prompts
  // are stored under the user's personal team, team-scope under the chat team.
  const [fetchPrompt] = useLazyGetTeamPromptControlPlaneV1TeamsTeamIdPromptsPromptIdGetQuery();
  // Asks RichInputField to focus with the caret at the end of the draft: bumped
  // alongside chat.setInput below (an inserted prompt, batched into one render)
  // and on entering a conversation.
  const [focusEndRequestId, setFocusEndRequestId] = useState(0);

  // Opening a conversation puts the cursor in the composer. Focus used to fall
  // out of the composer being RE-ENABLED after a load, so a conversation served
  // from cache silently got none. Rationale: COMPONENT-UX.md.
  const focusedForSessionRef = useRef(chat.sessionId);
  useEffect(() => {
    if (focusedForSessionRef.current === chat.sessionId) return;
    focusedForSessionRef.current = chat.sessionId;
    setFocusEndRequestId((n) => n + 1);
  }, [chat.sessionId]);
  // Resolves true once the text is in the composer. The prompt panel closes on
  // true only, so a failed fetch leaves the user where they were instead of
  // dismissing the list under them.
  const executionDisabledRef = useRef(chat.executionDisabled);
  executionDisabledRef.current = chat.executionDisabled;
  const insertContextPrompt = async (prompt: ContextPromptSummary): Promise<boolean> => {
    if (executionDisabledRef.current) return false;
    const promptTeamId = prompt.scope === "personal" ? activeTeam?.id : teamId;
    try {
      // No owning team means no way to fetch the text — the same dead end as a
      // failed request, so it gets the same toast rather than a silent no-op.
      if (!promptTeamId) throw new Error("unknown prompt team");
      const detail = await fetchPrompt({ teamId: promptTeamId, promptId: prompt.id }).unwrap();
      if (executionDisabledRef.current) return false;
      const text = detail.text?.trim();
      // An empty record is a failed insert from the user's side, not a no-op:
      // without the toast the click would look ignored.
      if (!text) throw new Error("empty prompt");
      // Functional update: `chat.input` read before the await is stale by the
      // time it resolves, so typing (or sending) during the fetch would be
      // clobbered or resurrected.
      chat.setInput((current) => (current.trim().length > 0 ? `${current}\n\n${text}` : text));
      setFocusEndRequestId((n) => n + 1);
      return true;
    } catch {
      showError({
        summary: t("chatbot.contextPrompts.insertErrorSummary"),
        detail: t("chatbot.contextPrompts.insertErrorDetail"),
      });
      return false;
    }
  };

  const reportVoiceInputError = (message: string) => {
    showError({
      summary: t("chatbot.voiceInputErrorSummary"),
      detail: message,
    });
  };

  const handleTranscribeAudio = async (file: File): Promise<string> => {
    if (executionDisabledRef.current) return "";
    const language = i18n.language?.split("-")[0] || undefined;
    return transcribeAudioClip(
      (formData) =>
        transcribeAudio({ bodyTranscribeAudioKnowledgeFlowV1AudioTranscriptionsPost: formData as never }).unwrap(),
      file,
      { language },
    );
  };

  // First-file gate: while the deployer-configured upload warning is
  // unacknowledged, adds from both entry points (picker and drop) are parked
  // here and only forwarded once the user accepts the dialog. Cancel drops them.
  const { requiresAcknowledgement, acknowledge } = useUploadWarningAcknowledgement();
  const [pendingAttachments, setPendingAttachments] = useState<{ files: File[]; source: AttachmentSource } | null>(
    null,
  );

  useEffect(() => {
    if (chat.sessionNotFound) {
      setActivePushDrawer(null);
      setSelectedTraceKey(null);
      setPendingAttachments(null);
      setDragActive(false);
    }
  }, [chat.sessionNotFound]);

  const addAttachments = (files: File[], source: AttachmentSource) => {
    if (requiresAcknowledgement) {
      setPendingAttachments({ files, source });
      return;
    }
    chat.handleAddAttachments(files, source);
  };

  const handleFilesSelected = (files: FileList | null) => {
    if (!allowChatAttachments) return;
    const selected = Array.from(files ?? []);
    if (selected.length > 0) addAttachments(selected, "picker");
  };

  // Page-wide like drop: a paste event only reaches the focused element, so
  // the composer alone would miss every Ctrl+V made with the focus elsewhere.
  usePastedFiles({ enabled: acceptsDroppedFiles, onFiles: (files) => addAttachments(files, "paste") });

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!acceptsDroppedFiles) return;
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragActive(true);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!acceptsDroppedFiles) return;
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) addAttachments(files, "drop");
  };

  // Resolve the `document_scope` widget's params once (#2259) — shared by the
  // tune-menu launcher row, the tune badge, and the side panel. `libraries` /
  // `documents` gate which sections the picker shows; `bound_library_ids`
  // (non-null) means the agent binds specific libraries at creation, so the
  // library scope is read-only and reset returns to that bound baseline.
  const documentScopeParams = chat.chatControls.find((c) => c.widget === "document_scope")?.params as
    | { libraries?: boolean; documents?: boolean; bound_library_ids?: string[] | null }
    | undefined;
  const documentScopeBoundLibraryIds = documentScopeParams?.bound_library_ids ?? [];
  const documentScopeHasBound = documentScopeBoundLibraryIds.length > 0;
  // A ponctual (per-turn) narrowing exists when the user selected something
  // beyond the agent's configured scope. A bound agent can't change libraries
  // (read-only), so only a document narrowing counts there. Drives the tune
  // badge and the panel's reset-enabled state.
  const hasPonctualDocumentScope =
    (!documentScopeHasBound && chat.selectedLibraryIds.length > 0) || chat.selectedDocumentUids.length > 0;

  // Shared composer state read/written by every chat-turn control, mounted in
  // both the "add" (primary) and "tune" (tools) popovers.
  const composerState = {
    teamId,
    onAttach: () => fileInputRef.current?.click(),
    selectedLibraryIds: chat.selectedLibraryIds,
    onSelectedLibraryIdsChange: chat.setSelectedLibraryIds,
    selectedDocumentUids: chat.selectedDocumentUids,
    onSelectedDocumentUidsChange: chat.setSelectedDocumentUids,
    // The document_scope tune row calls this to open the side panel (#2259).
    onOpenDocumentScopePanel: () => setActivePushDrawer({ kind: "document-scope" }),
    onOpenPromptLibraryPanel: () => setActivePushDrawer({ kind: "prompt-library" }),
    searchPolicy: chat.searchPolicy,
    onSearchPolicyChange: chat.setSearchPolicy,
    ragScope: chat.ragScope,
    onRagScopeChange: chat.setRagScope,
    reasoning: chat.reasoning,
    onReasoningChange: chat.setReasoning,
    askUser: chat.askUser,
    onAskUserChange: chat.setAskUser,
  };
  // The "tune" button only appears when the agent exposes tool controls the
  // tune popover actually renders — i.e. any chat control that isn't the
  // attach action (lives in the "add" menu) and isn't one of
  // COMPOSER_CHIP_WIDGETS (promoted to the always-visible right-edge
  // ReasoningChip instead, see below) — otherwise an agent exposing only
  // those two would show a "tune" button that opens onto an empty popover.
  const hasToolControls = chat.chatControls.some(
    (control) => control.widget !== "attach_files" && !COMPOSER_CHIP_WIDGETS.has(control.widget),
  );
  const composerInputDisabled =
    conversationContext.compacting ||
    forkPending ||
    forkBusy ||
    chat.executionDisabled ||
    chat.isLoadingHistory ||
    (chat.sessionId !== null && chat.isHydratingAttachments) ||
    awaitingHumanAnswer;
  const composerControlsDisabled = composerInputDisabled || chat.waitResponse;
  // A question asked from the home page: copied into the composer, then sent
  // under the same conditions as the send button, once the agent is known.
  useInitialPrompt({
    input: chat.input,
    setInput: chat.setInput,
    send: () => void chat.handleSend(),
    ready:
      !composerInputDisabled && !chat.waitResponse && !chat.attachmentsUploading && chat.agentInstance !== undefined,
  });
  const [clearTarget, setClearTarget] = useState<string | null>(null);
  useEffect(() => setClearTarget(null), [teamId, agentInstanceId, chat.sessionId]);
  const startFresh = () => {
    chat.setInput("");
    chat.startNewConversation();
  };
  const commands = useComposerCommands({
    compactAvailable: conversationContext.usage !== null,
    onChatAction: (action) => {
      if (composerSendDisabled) return;
      if (action === "compact") {
        chat.setInput("");
        void conversationContext.compact();
        return;
      }
      if (action === "fork") {
        chat.setInput("");
        fork.forkLatest();
        return;
      }
      if (chat.waitResponse) return;
      if (action === "clear" && chat.sessionId) {
        chat.setInput("");
        setClearTarget(chat.sessionId);
      } else startFresh();
    },
    teamId,
    agentInstanceId,
    personalTeamId: activeTeam?.id,
    onRunSkill: (run) => void chat.runSkill(run),
    onSkillError: (reason) =>
      showError({
        summary: t("chatbot.skills.errorTitle"),
        detail: t(reason === "usage" ? "chatbot.skills.usage" : "chatbot.skills.unavailable"),
      }),
    input: chat.input,
    setInput: chat.setInput,
    onRunCommand: (run) => void chat.runCommand(run),
    onSend: () => void chat.handleSend(),
    onResolveError: (reason, command) =>
      showError({
        summary: t("chatbot.commandMenu.runErrorSummary"),
        detail:
          reason === "tooMany"
            ? t("chatbot.commandMenu.runErrorTooMany", { limit: MAX_TURN_PROMPTS })
            : t(reason === "stale" ? "chatbot.commandMenu.runErrorStale" : "chatbot.commandMenu.runErrorDetail", {
                command,
              }),
      }),
  });

  // A composer prompt token opens its own prompt; a second click closes it.
  const [fetchPromptPreview, promptPreview] = useLazyGetTeamPromptControlPlaneV1TeamsTeamIdPromptsPromptIdGetQuery();
  // One identity for every token and across keystrokes, so no token is
  // rebuilt as the user types: the activated token says which prompt it is.
  const openPromptPreview = useCallback(
    ({ promptId, promptTeamId, command, prefix = "/", name }: InlinePromptTarget) => {
      const open = previewPromptIdRef.current === promptId;
      setActivePushDrawer(
        open ? null : { kind: "prompt-preview", promptId, promptTeamId, command: prefix + command, promptName: name },
      );
      if (!open) void fetchPromptPreview({ teamId: promptTeamId, promptId });
    },
    [fetchPromptPreview],
  );
  const promptPreviewStatus = !promptPreviewDrawer
    ? undefined
    : promptPreview.isFetching
      ? ("loading" as const)
      : promptPreview.isError || promptPreview.originalArgs?.promptId !== promptPreviewDrawer.promptId
        ? ("error" as const)
        : undefined;

  // Arrow keys bring back the messages sent in this conversation. A recalled
  // line keeps the command menu shut until the person edits it.
  const { setInput: setChatInput } = chat;
  const { dismiss: dismissCommandQuery } = commands;
  const recallLine = useCallback(
    (line: string, message?: ThreadMessage) => {
      dismissCommandQuery(line, message);
      setChatInput(line);
      setFocusEndRequestId((n) => n + 1);
    },
    [dismissCommandQuery, setChatInput],
  );
  const recallKeyDown = useComposerRecall({
    messages: chat.threadMessages,
    input: chat.input,
    menuOpen: commands.trigger.open,
    disabled: composerControlsDisabled,
    onRecall: recallLine,
  });

  // A deleted agent has no instance left: its name alone still picks an icon.
  const agentChipIcon = (
    <span className={styles.agentChipIcon}>
      <Icon
        category="outlined"
        type={resolveAgentIcon(chat.agentInstance ?? { display_name: chat.agentDisplayName, role: "" }, agentIconName)}
      />
    </span>
  );

  // A read-only conversation has nothing to teach: without its anchor, no chat tour starts here.
  const composerTourAnchor = chat.executionDisabled ? undefined : TOUR_ANCHORS.chatComposer;
  // A guided tour shows the composer; sending from it would start a turn mid-tour,
  // unless the tour's step asks for exactly that.
  const selectedPrompt = commands.selectedPrompts[commands.selectedPrompts.length - 1];
  const selectedPromptAnchor = selectedPrompt ? TOUR_ANCHORS.chatSelectedPrompt : undefined;
  const demoPromptReady = !!selectedPrompt && commands.composerValue.slice(selectedPrompt.to).trim().length > 0;
  const tourBlocksSend = useTourBlocksSend(demoPromptReady);
  const composerSendDisabled =
    composerInputDisabled ||
    chat.attachmentsUploading ||
    chat.inputTooLong ||
    chat.waitingForContentExplanation ||
    tourBlocksSend;
  const composer = (
    <RichInputField
      tourAnchor={composerTourAnchor}
      sendTourAnchor={userTurnCount === 0 && !chat.executionDisabled ? TOUR_ANCHORS.chatSend : undefined}
      value={commands.composerValue}
      onChange={commands.onComposerChange}
      onSend={() => {
        if (!tourBlocksSend) commands.submit();
      }}
      onInterrupt={
        chat.waitResponse && !chat.waitingForContentExplanation
          ? () => {
              fork.cancelQueuedFork();
              chat.handleAbort();
            }
          : undefined
      }
      placeholder={
        chat.isReadOnly
          ? t("chatbot.readOnlyComposerPlaceholder")
          : (commands.selectedSkillArgumentHint ??
            t(commands.selectedSkills.length ? "chatbot.skills.requestPlaceholder" : "chatbot.composerPlaceholder"))
      }
      accessibleDescription={t(chat.isReadOnly ? "chatbot.deletedAgentTooltip" : "chatbot.composerPlaceholder", {
        agentsNicknameSingular,
      })}
      commandTrigger={commands.trigger}
      onRecallKeyDown={recallKeyDown}
      aboveFieldSlot={
        !chat.executionDisabled && commands.menu ? <CommandMenu {...commands.menu} teamName={team?.name} /> : undefined
      }
      disabled={composerInputDisabled}
      sendDisabled={composerSendDisabled}
      characterCount={chat.inputCharacterCount}
      characterLimit={chat.maxChatInputChars}
      enableVoiceInput
      onTranscribeAudio={handleTranscribeAudio}
      voiceInputDisabled={composerControlsDisabled}
      onVoiceInputError={reportVoiceInputError}
      focusEndRequestId={focusEndRequestId}
      showSendButton
      inlineSkills={{
        promptTokens: commands.selectedPrompts.map((prompt) => ({ ...prompt, teamName: team?.name })),
        onOpenPrompt: openPromptPreview,
        tokens: commands.selectedSkills.map((token) => ({
          ...token,
          ...commands.skillSummaries.get(token.name),
          onOpen: openSkill,
        })),
      }}
      aboveTextSlot={
        chat.attachments.length > 0 ? (
          <AttachmentChips attachments={chat.attachments} onRemove={chat.removeAttachment} />
        ) : undefined
      }
      rightExtraSlot={
        <>
          {conversationContext.usage && <ContextUsageRing usage={conversationContext.usage} />}
          <ReasoningChip
            chatControls={chat.chatControls}
            composer={composerState}
            disabled={composerControlsDisabled}
            effectiveModel={effectiveChatModel}
            chatProfileId={chat.chatProfileId}
            onChatProfileChange={chat.setChatProfileId}
          />
        </>
      }
      leftSlot={
        <>
          <ComposerActionsMenu disabled={composerControlsDisabled} tourAnchor={TOUR_ANCHORS.chatActions}>
            {({ closeMenu }) => (
              <ComposerControlSlot
                part="primary"
                chatControls={chat.chatControls}
                onRequestClose={closeMenu}
                composer={composerState}
              />
            )}
          </ComposerActionsMenu>
          {hasToolControls && (
            <ComposerActionsMenu
              disabled={composerControlsDisabled}
              icon={{ category: "outlined", type: "tune" }}
              tourAnchor={TOUR_ANCHORS.chatTools}
              openAriaLabel={t("chatbot.composerActions.tuneOpenAria")}
              dialogAriaLabel={t("chatbot.composerActions.tuneDialogAria")}
              badge={hasPonctualDocumentScope}
            >
              {({ closeMenu }) => (
                <ComposerControlSlot
                  part="tools"
                  chatControls={chat.chatControls}
                  onRequestClose={closeMenu}
                  composer={composerState}
                />
              )}
            </ComposerActionsMenu>
          )}
          {!chat.executionDisabled && (
            <McpOAuthConnections
              teamId={teamId}
              agentInstanceId={agentInstanceId}
              disabled={composerControlsDisabled}
            />
          )}
        </>
      }
    />
  );

  // Expert tooling, so it sits at the rail's foot rather than among the
  // conversation's own panels. The full reasoning is for everyone — each block is
  // already readable in the trace drawer. Debug also contains the owner sharing controls.
  // Stable identity: an inline arrow here would defeat ConversationThread's
  // memo and re-render the whole transcript on every composer keystroke.
  const openCommandPrompt = useCallback((turn: { text: string; command: CommandDescriptor; promptIndex?: number }) => {
    // A listed prompt shows its own part of the stored text; a turn without
    // a usable list shows the whole text under its single command.
    const entry =
      turn.promptIndex === undefined ? undefined : usablePromptList(turn.command, turn.text)?.[turn.promptIndex];
    const offset = entry?.draft_offset ?? turn.command.draft_command_offset ?? 0;
    const prefix = turn.command.draft_text?.[offset] === "$" ? "$" : "/";
    setActivePushDrawer({
      kind: "command-prompt",
      text: entry ? turn.text.slice(entry.text_offset, entry.text_offset + entry.text_length) : turn.text,
      command: prefix + (entry ?? turn.command).command,
      promptName: (entry ?? turn.command).prompt_name ?? null,
    });
  }, []);

  const footerLaunchers = [
    {
      key: "full-reasoning",
      label: t("chatbot.fullReasoning.title"),
      icon: "neurology" as const,
      selected: activePushDrawer?.kind === "full-reasoning",
      onOpen: () =>
        setActivePushDrawer((v) => (v?.kind === "full-reasoning" ? null : { kind: "full-reasoning" as const })),
    },
    ...(isAdmin || chat.sessionId
      ? [
          {
            key: "debug",
            label: t("chatbot.debugRaw.title"),
            icon: "bug_report" as const,
            selected: activePushDrawer?.kind === "debug",
            onOpen: () => setActivePushDrawer((v) => (v?.kind === "debug" ? null : { kind: "debug" as const })),
          },
        ]
      : []),
  ];

  return (
    <TraceDrawerProvider value={traceDrawerApi}>
      {clearTarget && clearTarget === chat.sessionId && (
        <DeleteChatDialog
          key={clearTarget}
          resetConversation
          teamId={teamId}
          agentInstanceId={agentInstanceId}
          sessionId={clearTarget}
          label={chat.sessionTitle ?? clearTarget}
          onClose={() => setClearTarget(null)}
          onDeleted={() => {
            setClearTarget(null);
            if (new URLSearchParams(window.location.search).get("session") === clearTarget) startFresh();
          }}
        />
      )}
      <div
        className={styles.page}
        data-shell-inset="none"
        data-shell-card="none"
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={(event) => {
          if (!allowChatAttachments) return;
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setDragActive(false);
        }}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            handleFilesSelected(event.currentTarget.files);
            event.currentTarget.value = "";
          }}
        />
        {/* Chat body — a row of [ chat card ][ viewer card ]. */}
        <div className={styles.pageBody}>
          <div className={styles.leftStack} ref={chatColumnRef}>
            {/* Conversation header, inside the chat card. On a new conversation it only
                holds the panel toggle: the welcome block names the agent. */}
            <div className={styles.topBar}>
              <div className={styles.topBarInner}>
                <ChatNavPanelToggle />
                {!chat.sessionNotFound && !(isInitialState && chat.sessionId == null) && (
                  <>
                    <div className={styles.topBarTitle}>
                      {chat.isReadOnly ? (
                        <Tooltip
                          text={`${chat.agentDisplayName} - ${t("chatbot.deletedAgentTooltip", { agentsNicknameSingular })}`}
                        >
                          <span
                            className={`${styles.topBarAgentName} ${styles.deletedAgent}`}
                            data-agent-deleted="true"
                            tabIndex={0}
                            aria-label={`${chat.agentDisplayName} - ${t("chatbot.deletedAgentTooltip", { agentsNicknameSingular })}`}
                          >
                            <Chip size="large" leading={agentChipIcon} label={chat.agentDisplayName} />
                            <span className={styles.deletedAgentSuffix}>{t("chatbot.deletedAgentSuffix")}</span>
                          </span>
                        </Tooltip>
                      ) : (
                        <div className={styles.topBarAgentName}>
                          <Chip size="large" leading={agentChipIcon} label={chat.agentDisplayName} />
                        </div>
                      )}
                      {chat.sessionId && chat.sessionTitle != null && (
                        <SessionTitleEditor
                          key={chat.sessionId}
                          title={chat.sessionTitle}
                          disabled={preparingFork}
                          onCommit={chat.commitTitle}
                        />
                      )}
                      {forkSourceStatus && (
                        <span className={styles.forkSource}>
                          {forkSourceStatus === "available" && forkSourceId ? (
                            <Link to={conversationHref(teamId, agentInstanceId, forkSourceId)}>
                              {t("chatbot.fork.source")}
                            </Link>
                          ) : (
                            t(
                              forkSourceStatus === "deleted"
                                ? "chatbot.fork.sourceDeleted"
                                : "chatbot.fork.sourceUnavailable",
                            )
                          )}
                        </span>
                      )}
                    </div>
                    <div className={styles.topBarRight}>
                      {conversationTokens.total_tokens > 0 && (
                        <Tooltip
                          content={
                            <span className={styles.conversationTokenDetails}>
                              {conversationTokens.hasCompleteBreakdown ? (
                                <>
                                  <span>
                                    {conversationTokens.cache_read_tokens === undefined
                                      ? t("chatbot.conversationTokenUsage.input", {
                                          count: conversationTokens.input_tokens,
                                        })
                                      : t("chatbot.conversationTokenUsage.inputWithCache", {
                                          count: conversationTokens.input_tokens,
                                          cached: conversationTokens.cache_read_tokens,
                                        })}
                                  </span>
                                  <span>
                                    {t("chatbot.conversationTokenUsage.output", {
                                      count: conversationTokens.output_tokens,
                                    })}
                                  </span>
                                </>
                              ) : (
                                <span>{t("chatbot.conversationTokenUsage.breakdownUnavailable")}</span>
                              )}
                              <span className={styles.conversationTokenHint}>
                                {t("chatbot.conversationTokenUsage.totalHint")}
                              </span>
                            </span>
                          }
                        >
                          <span className={styles.conversationTokens} tabIndex={0}>
                            {t("chatbot.conversationTokenUsage.total", { count: conversationTokens.total_tokens })}
                          </span>
                        </Tooltip>
                      )}
                      {!forkPending && chat.sessionId && !chat.executionDisabled && (
                        <Tooltip text={t("chatbot.newConversation")}>
                          <IconButton
                            variant="icon"
                            size="medium"
                            color="on-surface-retreat"
                            icon={{ category: "outlined", type: "add_comment" }}
                            aria-label={t("chatbot.newConversation")}
                            className={styles.newConversationButton}
                            onClick={chat.startNewConversation}
                            data-tour={TOUR_ANCHORS.chatNewConversation}
                          />
                        </Tooltip>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
            {/* Conversation column — holds only the main column now. */}
            <div className={styles.contentRow}>
              <div className={styles.mainColumn} data-chat-main>
                {allowChatAttachments && dragActive && (
                  <div className={styles.dropOverlay} aria-hidden>
                    <div className={styles.dropOverlayContent}>
                      <span className={styles.dropOverlayPlus}>+</span>
                      <span className={styles.dropOverlayLabel}>{t("chatbot.dropFilesHere")}</span>
                    </div>
                  </div>
                )}

                {/* Positioning context for the outline rail, scoped to the
                    conversation alone — anchoring it on mainColumn would centre
                    the rail across the composer too. */}
                <div
                  className={styles.conversationStage}
                  data-tour-chat-stage
                  data-tour-chat-busy={chat.waitResponse || chat.pendingHitl != null ? "" : undefined}
                >
                  <div
                    className={`${styles.chatArea} ${showThread ? "" : styles.chatAreaInitial}`}
                    ref={scrollContainerRef}
                    tabIndex={-1}
                    role="region"
                    aria-label={t("chatbot.conversationAriaLabel")}
                  >
                    {chat.sessionNotFound ? (
                      <div className={styles.initialStage} role="status">
                        <PageEmptyState
                          icon="chat_bubble"
                          message={t("chatbot.sessionNotFound")}
                          action={
                            chat.canStartNewConversation
                              ? { label: t("chatbot.startNewConversation"), onClick: chat.startNewConversation }
                              : undefined
                          }
                        />
                      </div>
                    ) : isInitialState ? (
                      <div className={styles.initialStage}>
                        <ManagedChatWelcome agent={chat.agentInstance} />
                        <div className={styles.initialComposer} data-tour={selectedPromptAnchor}>
                          {composer}
                          <div className={styles.aiDisclaimer}>{t("chatbot.aiDisclaimer")}</div>
                        </div>
                      </div>
                    ) : forkPending ? (
                      <div className={styles.forkNotice}>
                        {preparingFork ? (
                          <span role="status">
                            <Spinner size={18} decorative />
                            {t("chatbot.fork.preparing")}
                          </span>
                        ) : (
                          <>
                            <span role="status">
                              {t(chat.sessionData?.fork_retryable ? "chatbot.fork.failed" : "chatbot.fork.unavailable")}
                            </span>
                            {chat.sessionData?.fork_retryable && (
                              <Button
                                color="primary"
                                variant="outlined"
                                size="small"
                                onClick={fork.retryFork}
                                disabled={fork.retrying}
                              >
                                {t("chatbot.fork.retry")}
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    ) : (
                      <ConversationThread
                        key={chat.sessionId}
                        readOnly={chat.executionDisabled}
                        traceConsentTeamId={teamId}
                        onRetryHitlAvailability={chat.retryHitlAvailability}
                        onRetryPendingMessage={chat.retryPendingMessage}
                        messages={chat.threadMessages}
                        searchMatch={searchMatch}
                        sessionId={chat.sessionId}
                        sessionAttachments={chat.persistedAttachments}
                        hasAttachmentInventory={chat.hasAttachmentInventory}
                        forkAnchors={fork.anchors}
                        onFork={fork.fork}
                        forkBusy={forkBusy}
                        pendingHitl={chat.pendingHitl}
                        pendingHitlTabs={chat.pendingHitlTabs}
                        onSelectHitlTab={chat.selectHitlTab}
                        hitlBusy={chat.resumingAgentQuestionSessionId === chat.sessionId}
                        stagedHitlAnswer={chat.stagedHitlAnswer}
                        canSendAllHitl={chat.canSendAllHitl}
                        hitlTabStates={chat.hitlTabStates}
                        onStageHitlAnswer={chat.stageHitlAnswer}
                        onSendAllHitl={chat.handleSendAllHitl}
                        onSkipAllHitl={chat.handleSkipAllHitl}
                        isLoading={conversationUnresolved}
                        isStreaming={chat.waitResponse}
                        manualCompacting={conversationContext.compacting}
                        scrollContainerRef={scrollContainerRef}
                        onHitlAnswer={chat.handleHitlAnswer}
                        maxChatInputChars={chat.maxChatInputChars}
                        hitlFreeText={chat.hitlFreeText}
                        onHitlFreeTextChange={chat.setHitlFreeText}
                        onOpenCommandPrompt={openCommandPrompt}
                        onOpenSkill={openSkill}
                        skillSummaries={commands.skillSummaries}
                      />
                    )}
                  </div>
                  {showThread && !forkPending && (
                    <ConversationOutlineRail
                      turnIds={outlineTurnIds}
                      activeId={activeTurnId}
                      frozen={outlineFrozen}
                      onJump={jumpToTurn}
                      getPreview={outlinePreview}
                    />
                  )}
                </div>

                <span className={styles.todoStatusAnnouncement} role="status" aria-live="polite" aria-atomic="true">
                  {todoAnnouncement}
                </span>

                {!forkPending && todoPanelSessionId && todoSnapshot && hasRemainingTodos && (
                  <div className={styles.todoPanelSlot}>
                    <AgentTodoPanel sessionId={todoPanelSessionId} todos={presentedTodos} />
                  </div>
                )}

                {showThread && (
                  <div className={styles.inputOverlay} data-tour={selectedPromptAnchor} inert={preparingFork}>
                    {!forkPending && (chat.historyUnavailable || chat.sessionUnavailable) && (
                      <p className={styles.conversationNotice} role="status">
                        {t("chatbot.historyUnavailable")}
                      </p>
                    )}
                    {composer}
                    <div className={styles.aiDisclaimer}>{t("chatbot.aiDisclaimer")}</div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {!chat.sessionNotFound && !forkPending && (
            <>
              {/* Capability side-panel slot — sibling of the left stack: its push
            drawer reflows the chat card, header included. */}
              <DiagramHistoryUrlContext.Provider
                value={chat.sessionData ? (chat.sessionData.messages_url ?? null) : undefined}
              >
                <CapabilitySidePanelHost
                  capabilityIds={panelCapabilityIds}
                  activeKey={activeCapabilityKey}
                  onActiveKeyChange={handleCapabilityPanelChange}
                />
              </DiagramHistoryUrlContext.Provider>

              <SkillDetailPanel
                open={!!previewSkillName || activePushDrawer?.kind === "skill-file"}
                file={activePushDrawer?.kind === "skill-file" ? previewFile : undefined}
                name={previewSkillName ?? ""}
                onClose={() =>
                  setActivePushDrawer((drawer) =>
                    drawer?.kind === "skill" || drawer?.kind === "skill-file" ? null : drawer,
                  )
                }
                detail={skillPreview.currentData}
                loading={skillPreview.isFetching}
                error={!!skillPreview.error}
                onRetry={() => void skillPreview.refetch()}
              />

              <CommandPromptPanel
                open={activePushDrawer?.kind === "command-prompt" || promptPreviewDrawer !== null}
                onClose={() =>
                  setActivePushDrawer((v) => (v?.kind === "command-prompt" || v?.kind === "prompt-preview" ? null : v))
                }
                text={
                  activePushDrawer?.kind === "command-prompt"
                    ? activePushDrawer.text
                    : (promptPreview.currentData?.text ?? "")
                }
                command={
                  activePushDrawer?.kind === "command-prompt"
                    ? activePushDrawer.command
                    : (promptPreviewDrawer?.command ?? null)
                }
                promptName={
                  activePushDrawer?.kind === "command-prompt"
                    ? activePushDrawer.promptName
                    : (promptPreviewDrawer?.promptName ?? null)
                }
                status={promptPreviewStatus}
              />

              <FullReasoningPanel
                open={activePushDrawer?.kind === "full-reasoning"}
                onClose={() => setActivePushDrawer((v) => (v?.kind === "full-reasoning" ? null : v))}
                messages={chat.messages}
              />

              {(isAdmin || chat.sessionId) && (
                <DebugRawDrawer
                  open={activePushDrawer?.kind === "debug"}
                  onClose={() => setActivePushDrawer((v) => (v?.kind === "debug" ? null : v))}
                  messages={chat.messages}
                  showRaw={isAdmin}
                  sharing={
                    chat.sessionId ? (
                      <TraceConsentControls
                        key={chat.sessionId}
                        teamId={teamId}
                        sessionId={chat.sessionId}
                        turnPending={chat.waitResponse}
                      />
                    ) : undefined
                  }
                />
              )}

              <PromptSelectionChatPanel
                open={!chat.executionDisabled && activePushDrawer?.kind === "prompt-library"}
                onClose={() => setActivePushDrawer((v) => (v?.kind === "prompt-library" ? null : v))}
                teamId={teamId}
                personalTeamId={activeTeam?.id}
                isPersonalChat={isPersonalTeam}
                onInsert={insertContextPrompt}
              />

              <SessionAttachmentsDrawer
                key={chat.sessionId}
                sessionId={chat.sessionId}
                open={attachmentsDrawerOpen}
                onClose={() => setActivePushDrawer((v) => (v?.kind === "attachments" ? null : v))}
                readOnly={chat.executionDisabled}
                attachments={chat.persistedAttachments}
                pendingCleanup={chat.pendingAttachmentCleanup}
                isLoading={chat.isHydratingAttachments}
                onDelete={(attachmentId) => {
                  void chat.deletePersistedAttachment(attachmentId);
                }}
              />

              {/* Document-scope side panel (#2259) — opened from the tune menu's
            document_scope row, sharing the single push-drawer slot above so it
            never stacks with the attachments / capability panels. Only mounted
            when the agent exposes the control. */}
              {!chat.executionDisabled && documentScopeParams && (
                <DocumentScopePanel
                  open={activePushDrawer?.kind === "document-scope"}
                  onClose={() => setActivePushDrawer((v) => (v?.kind === "document-scope" ? null : v))}
                  teamId={teamId}
                  showLibraries={documentScopeParams.libraries === true}
                  showDocuments={documentScopeParams.documents === true}
                  boundLibraryIds={documentScopeBoundLibraryIds}
                  selectedLibraryIds={chat.selectedLibraryIds}
                  onSelectedLibraryIdsChange={chat.setSelectedLibraryIds}
                  selectedDocumentUids={chat.selectedDocumentUids}
                  onSelectedDocumentUidsChange={chat.setSelectedDocumentUids}
                  canReset={hasPonctualDocumentScope}
                  onReset={() => {
                    chat.setSelectedLibraryIds([]);
                    chat.setSelectedDocumentUids([]);
                  }}
                />
              )}
            </>
          )}
        </div>
        {/* /pageBody */}

        {!chat.sessionNotFound && (
          <>
            {/* Launcher rail — page-root sibling of the body, outside the cards, at
            the far right. */}
            <ChatLauncherRail
              inert={preparingFork}
              capabilityIds={forkPending ? [] : panelCapabilityIds}
              activeKey={activeCapabilityKey}
              onActiveKeyChange={handleCapabilityPanelChange}
              launchers={railLaunchers}
              footerLaunchers={footerLaunchers}
            />

            <TraceDetailDrawer
              entry={selectedTraceEntry}
              messages={chat.messages}
              onClose={() => setSelectedTraceKey(null)}
            />
            <UploadWarningAckDialog
              open={!chat.executionDisabled && pendingAttachments !== null}
              onConfirm={() => {
                acknowledge();
                if (pendingAttachments) chat.handleAddAttachments(pendingAttachments.files, pendingAttachments.source);
                setPendingAttachments(null);
              }}
              onCancel={() => setPendingAttachments(null)}
            />
          </>
        )}
      </div>
    </TraceDrawerProvider>
  );
}
