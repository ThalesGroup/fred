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

import { resourceScope } from "@core/utils/resourceScope";
import {
  DIAGRAM_CAPABILITY,
  DiagramHistoryUrlContext,
  diagramPart,
} from "../../../features/capabilities/technical_diagram/diagramState";
import { documentReadTraceSteps } from "@rework/utils/toolDetailProjection";
import Button from "@shared/atoms/Button/Button";
import {
  type DocumentLibrarySelection,
  DOCUMENT_SELECTION_SUPPORTED,
} from "@shared/molecules/DocumentLibraryScopePicker/documentLibrarySelection";
import { DragEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useLocation } from "react-router-dom";
import { useSelector } from "react-redux";
import { useTranslation } from "react-i18next";
import { ThinkingDots } from "@shared/atoms/ThinkingDots/ThinkingDots";
import { conversationHref } from "@core/hooks/useBackgroundTurnNotifications";
import { ConversationThread } from "./ConversationThread/ConversationThread";
import { ConversationOutlineRail } from "@shared/molecules/ConversationOutlineRail/ConversationOutlineRail";
import { sameTurnIds, toOutlinePreview, toTurnIds } from "@shared/molecules/ConversationOutlineRail/outlineItems";
import { RichInputField } from "@shared/molecules/RichInputField/RichInputField";
import type { InlinePromptTarget } from "@shared/molecules/RichInputField/InlineSkillInput";
import { SessionTitleEditor } from "@shared/molecules/SessionTitleEditor/SessionTitleEditor";
import SkillDetailPanel from "@shared/molecules/SkillDetailPanel/SkillDetailPanel";
import CommandPromptPanel from "@shared/molecules/CommandPromptPanel/CommandPromptPanel";
import { CommandMenu } from "@shared/molecules/CommandMenu/CommandMenu";
import { FullReasoningPanel } from "@shared/molecules/FullReasoningPanel/FullReasoningPanel";
import { BusinessContextPanel } from "@shared/molecules/BusinessContextPanel/BusinessContextPanel";
import { DelegatedConversationPanel } from "./DelegatedConversationPanel/DelegatedConversationPanel";
import { TraceConsentControls } from "@shared/molecules/DebugRawDrawer/TraceConsentControls";
import { DebugRawDrawer } from "@shared/molecules/DebugRawDrawer/DebugRawDrawer";
import { AttachmentChips } from "@shared/molecules/AttachmentChips/AttachmentChips";
import { useConversationFiles } from "../../../features/conversationFiles";
import { SessionAttachmentsDrawer } from "@shared/molecules/SessionAttachmentsDrawer/SessionAttachmentsDrawer";
import { DocumentScopePanel } from "@shared/molecules/DocumentScopePanel/DocumentScopePanel";
import { AgentTodoPanel } from "@shared/molecules/AgentTodoPanel/AgentTodoPanel";
import { TraceDetailDrawer } from "@shared/molecules/ThoughtTrace/TraceDetailDrawer/TraceDetailDrawer";
import { TraceDrawerProvider, type OpenedDelegation } from "@shared/molecules/ThoughtTrace/traceDrawerContext";
import {
  findTraceEntry,
  groupTraceEntries,
  skillFileReadOf,
  skillLoadOf,
  traceEntryKey,
  type TraceEntry,
} from "../../../utils/traceUtils";
import { MAX_TURN_PROMPTS, usablePromptList } from "@rework/utils/skillInvocation";
import { isAgentTodoSnapshotSettled, latestAgentTodoSnapshot, presentAgentTodos } from "../../../utils/agentTodo";
import { McpOAuthConnections } from "@shared/molecules/McpOAuthConnections/McpOAuthConnections";
import { ComposerActionsMenu } from "@shared/molecules/ComposerActionsMenu/ComposerActionsMenu";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { useTourBlocksSend, useTourLayoutRefresh } from "@rework/features/onboarding/runTour";
import { UploadWarningAckDialog } from "@shared/molecules/UploadWarningAckDialog/UploadWarningAckDialog";
import { CapabilitySidePanelHost } from "../../../features/capabilities/CapabilitySidePanelHost";
import { rememberPanelClosed, rememberPanelOpen } from "../../../features/capabilities/capabilityPanelMemory";
import { ComposerControlSlot } from "../../../features/capabilities/ComposerControlSlot";
import { COMPOSER_CHIP_WIDGETS, ReasoningChip } from "../../../features/capabilities/ReasoningChip";
import { ChatLauncherRail } from "../../../features/capabilities/ChatLauncherRail";
import { selectSidePanelOpenRequest } from "../../../features/capabilities/sidePanelOpenRequestSlice";
import PromptSelectionChatPanel from "@shared/molecules/PromptSelectionChatPanel/PromptSelectionChatPanel.tsx";
import type { CommandDescriptor, Mention } from "../../../../slices/runtime/runtimeOpenApi";
import { conversationTokenTotals } from "./toThreadMessages";
import { isAccessRefusal } from "./useConversationAvailability";
import { useChatAutoScroll } from "../../../core/hooks/useChatAutoScroll";
import { useConversationJump } from "../../../core/hooks/useConversationJump";
import { useOutlineScrollSpy } from "../../../core/hooks/useOutlineScrollSpy";
import { ChatNavPanelToggle } from "./ChatNavPanelToggle";
import { hitlHoldsComposer } from "./hitlHoldsComposer";
import { ManagedChatWelcome } from "./ManagedChatWelcome";
import { useManagedChat } from "./useManagedChat";
import { useDeleteConversation } from "@core/hooks/useDeleteConversation";
import { useComposerCommands } from "./useComposerCommands";
import { useComposerMentions } from "./useComposerMentions";
import { placeMentions } from "@rework/utils/agentMentions";
import type { ThreadMessage } from "@rework/types/thread";
import { useComposerRecall } from "./useComposerRecall";
import { useInitialPrompt } from "./useInitialPrompt";
import { useUploadWarningAcknowledgement } from "../../../core/hooks/useUploadWarningAcknowledgement";
import { usePastedFiles } from "./usePastedFiles";
import type { AttachmentSource, SessionAttachment } from "@rework/types/attachments";
import {
  useMySpacesQuery,
  useLazyGetPromptQuery,
  useTranscribeAgentAudioMutation,
  useGetSpaceContextChainQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import type {
  ManagedAgentInstanceSummary,
  MySpace,
  PromptSummary,
  SpaceContextSection,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { resolveAgentSpace } from "../TeamAgentsPage/weaverAgents";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { usePreviewSkillQuery } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import Chip from "@shared/atoms/Chip/Chip";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { KeyCloakService } from "../../../../security/KeycloakService";
import styles from "./ManagedChatPage.module.scss";
import { StarterPromptTiles } from "./StarterPromptTiles/StarterPromptTiles";
import { MemoryPanel } from "../../../features/capabilities/memory/MemoryPanel";
import { CAPABILITY_ID as MEMORY_CAPABILITY_ID } from "../../../features/capabilities/memory/types";

const NO_CONTEXTS: SpaceContextSection[] = [];

type ActivePushDrawer =
  | { kind: "skill"; name: string }
  | { kind: "skill-file"; entryKey: string }
  | { kind: "attachments" }
  | { kind: "capability"; key: string }
  | { kind: "document-scope" }
  | { kind: "prompt-library" }
  | { kind: "debug" }
  | { kind: "full-reasoning" }
  | { kind: "business-context" }
  | { kind: "memory" }
  // The conversation another agent held for a `delegate` call (#3799).
  | ({ kind: "delegation" } & OpenedDelegation)
  // Carries the turn's own stored text: the prompt is overwritten on edit
  // and gone once deleted, so it cannot be re-fetched by id.
  | { kind: "command-prompt"; text: string; command: string | null; promptName: string | null }
  // A composer token: nothing is sent yet, so the prompt is read as it is now.
  | { kind: "prompt-preview"; promptId: string; promptTeamId: string; command: string; promptName: string }
  | null;

export default function ManagedChatPage() {
  const { t } = useTranslation();
  const { teamId, agentInstanceId } = useParams<{ teamId: string; agentInstanceId: string }>();
  const context = useMySpacesQuery(undefined, { refetchOnMountOrArgChange: 60 });
  const space = !isAccessRefusal(context.error) ? resolveAgentSpace(context.currentData, teamId) : undefined;
  if (context.isFetching && !context.currentData) return <div>{t("rework.sidebar.chatList.loading")}</div>;
  if (!space || !agentInstanceId)
    return <ServiceNotice icon="lock" title={t("rework.weaverAgents.scopeUnavailable")} centered />;
  return (
    <ManagedChatContent
      key={`${KeyCloakService.GetSessionIdentity()}:${space.id}:${agentInstanceId}`}
      space={space}
      agentInstanceId={agentInstanceId}
      promptSourceIds={resourceScope(space, context.currentData ?? []).map((source) => source.id)}
      personalSpaceId={
        context.currentData?.find(
          (candidate) => candidate.kind === "personal" && candidate.organization_id === space.organization_id,
        )?.id
      }
    />
  );
}

/** The chat inside another page (the process editor's assistant): its page gives
 * the agent, its header and what shows above the composer. It lives in the page's
 * card: no launcher rail, no commands, no model or tool settings. */
export interface EmbeddedChat {
  /** An agent no list shows. */
  agent: ManagedAgentInstanceSummary;
  /** Shown instead of the welcome block of an empty conversation. */
  welcome: ReactNode;
  /** A full-width welcome uses the same centered composer and examples as the chat page. */
  starterPrompts?: string[];
  /** A folded panel must not intercept pastes elsewhere in the editor. */
  hidden?: boolean;
  /** The composer's placeholder: there are no commands to announce. */
  placeholder: string;
  /** Registers the conversation the first message opens, linked to what the page edits. */
  createSession: (sessionId: string) => Promise<unknown>;
  /** Shown above the composer, from the conversation's attachments. */
  aboveComposer?: (attachments: SessionAttachment[]) => ReactNode;
  /** A turn starts (true) or ends (false). */
  onBusyChange?: (busy: boolean) => void;
  /** Runs before a new turn is sent; false keeps the message in the composer. */
  beforeTurn?: () => Promise<boolean>;
}

export function ManagedChatContent({
  space,
  agentInstanceId,
  personalSpaceId,
  promptSourceIds = [space.id],
  embedded,
}: {
  space: MySpace;
  agentInstanceId: string;
  personalSpaceId?: string;
  promptSourceIds?: string[];
  embedded?: EmbeddedChat;
}) {
  const { t, i18n } = useTranslation();
  const { agentsNicknameSingular, agentIconName } = useFrontendProperties();
  const teamId = space.id;
  const { key: navigationKey, search: locationSearch } = useLocation();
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
  const previewSkillId = activePushDrawer?.kind === "skill" ? activePushDrawer.name : null;
  const promptPreviewDrawer = activePushDrawer?.kind === "prompt-preview" ? activePushDrawer : null;
  const previewPromptIdRef = useRef<string | null>(null);
  previewPromptIdRef.current = promptPreviewDrawer?.promptId ?? null;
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

  const isPersonalTeam = space.kind === "personal";
  const team = { id: space.id, name: space.name };
  const isAdmin =
    space.kind === "personal" || space.roles.some((role) => role === "owner" || role === "organization_admin");
  const chat = useManagedChat({
    teamId,
    spaceId: space.id,
    agentInstanceId,
    agent: embedded?.agent,
    createSession: embedded?.createSession,
    beforeTurn: embedded?.beforeTurn,
  });
  const onBusyChange = embedded?.onBusyChange;
  useEffect(() => {
    onBusyChange?.(chat.waitResponse);
  }, [chat.waitResponse, onBusyChange]);
  const panelCapabilityIds =
    !chat.capabilityIds.includes(DIAGRAM_CAPABILITY) &&
    chat.threadMessages.some((message) => message.uiParts?.some(diagramPart))
      ? [...chat.capabilityIds, DIAGRAM_CAPABILITY]
      : chat.capabilityIds;
  // The panel shows the levels that have a context; the chain also names empty ones.
  const contextQuery = useGetSpaceContextChainQuery({ spaceId: space.id }, { refetchOnMountOrArgChange: true });
  const contextChain = contextQuery.currentData ?? NO_CONTEXTS;
  const businessContexts = useMemo(() => contextChain.filter((level) => level.text), [contextChain]);
  const traceEntries = useMemo(() => groupTraceEntries(chat.messages), [chat.messages]);
  const traceDrawerApi = useMemo(
    () => ({
      entries: traceEntries,
      readSteps: documentReadTraceSteps(traceEntries),
      messages: chat.messages,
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
          openSkill(skill.skill_id);
        } else {
          setSelectedTraceKey(traceEntryKey(entry));
        }
      },
      openDelegation: (delegation: OpenedDelegation) => {
        setSelectedTraceKey(null);
        setActivePushDrawer((drawer) =>
          drawer?.kind === "delegation" && drawer.childSessionId === delegation.childSessionId
            ? null
            : { kind: "delegation", ...delegation },
        );
      },
      folded: !!embedded,
    }),
    [openSkill, traceEntries, chat.messages, embedded],
  );
  // Kept after close, so the panel still shows its conversation while it slides out.
  const lastDelegation = useRef<OpenedDelegation | null>(null);
  if (activePushDrawer?.kind === "delegation") lastDelegation.current = activePushDrawer;
  const [transcribeAudio] = useTranscribeAgentAudioMutation();
  const dictationSession = useRef(chat.sessionId);
  dictationSession.current = chat.sessionId;
  const conversationFiles = useConversationFiles(chat.workspaceFilesUrl);
  const { refetch: refreshFiles, isUninitialized: filesUninitialized } = conversationFiles;
  useEffect(() => {
    if (!chat.waitResponse && !filesUninitialized) void refreshFiles();
  }, [chat.waitResponse, attachmentsDrawerOpen, filesUninitialized, refreshFiles]);
  const skillPreview = usePreviewSkillQuery(
    {
      spaceId: space.id,
      skillId: previewSkillId ?? "",
    },
    { skip: !previewSkillId || !chat.skillDetailUrlTemplate, refetchOnMountOrArgChange: true },
  );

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
  const conversationUnresolved =
    (!chat.fork || chat.fork.state === "ready") && chat.threadMessages.length === 0 && !chat.isHistorySettled;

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
  const inPanel = embedded && !embedded.starterPrompts;
  const isInitialState =
    chat.threadMessages.length === 0 &&
    !chat.waitResponse &&
    !conversationUnresolved &&
    chat.pendingHitl == null &&
    !chat.executionDisabled &&
    !chat.historyUnavailable;

  const forkNotice = chat.fork && (
    <div className={styles.conversationNotice} role="status">
      {chat.fork.state === "pending" && (
        <>
          <ThinkingDots size="small" /> {t("chatbot.fork.pending")}
        </>
      )}
      {chat.fork.state === "failed" && (
        <>
          <p>
            {t(
              chat.fork.error === "fork_snapshot_unavailable"
                ? "chatbot.fork.snapshotUnavailable"
                : "chatbot.fork.failed",
            )}
          </p>
          {chat.fork.error !== "fork_snapshot_unavailable" && (
            <Button
              color="primary"
              size="small"
              variant="outlined"
              disabled={chat.forkBusy}
              onClick={() => void chat.forkConversation()}
            >
              {t("chatbot.fork.retry")}
            </Button>
          )}
        </>
      )}
      {chat.fork.warnings.length > 0 && <p>{t("chatbot.fork.warnings")}</p>}
      <p>
        {chat.forkSource ? (
          <Link to={conversationHref(teamId, chat.forkSource.agent_instance_id, chat.forkSource.session_id)}>
            {t("chatbot.fork.source", { title: chat.forkSource.title ?? t("chatbot.fork.sourceUntitled") })}
          </Link>
        ) : (
          <span>{t("chatbot.fork.sourceUnavailable")}</span>
        )}
      </p>
    </div>
  );

  const searchRank = useMemo(() => {
    const raw = new URLSearchParams(locationSearch).get("message");
    const rank = raw && /^-?\d+$/.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(rank) ? rank : undefined;
  }, [locationSearch]);
  const searchMatch = useMemo(
    () =>
      chat.isHistoryAuthorized &&
      chat.isHistorySettled &&
      !chat.sessionUnavailable &&
      (!chat.fork || chat.fork.state === "ready") &&
      searchRank !== undefined &&
      chat.messages.some((message) => message.session_id === chat.sessionId && message.rank === searchRank)
        ? { rank: searchRank, key: navigationKey }
        : undefined,
    [
      chat.isHistoryAuthorized,
      chat.isHistorySettled,
      chat.sessionUnavailable,
      chat.fork,
      chat.messages,
      chat.sessionId,
      searchRank,
      navigationKey,
    ],
  );

  const conversationNotice = (
    <>
      {forkNotice}
      {(chat.historyUnavailable || chat.sessionUnavailable || chat.preparationUnavailable) && (
        <p className={styles.conversationNotice} role="status">
          {chat.historyUnavailable || chat.sessionUnavailable
            ? t(chat.historyErrorKey ?? "chatbot.historyUnavailable")
            : chat.preparationErrorDetail || t("chatbot.preparationUnavailable")}
        </p>
      )}
    </>
  );

  const attachmentsCount = chat.persistedAttachments.length;
  const [fileCount, setFileCount] = useState({ sessionId: "", count: 0 });
  const receiveFileCount = useCallback(
    (sessionId: string, count: number) =>
      setFileCount((previous) =>
        previous.sessionId === sessionId && previous.count === count ? previous : { sessionId, count },
      ),
    [],
  );
  const conversationFileCount = fileCount.sessionId === chat.sessionId ? fileCount.count : 0;

  const conversationTokens = useMemo(() => conversationTokenTotals(chat.threadMessages), [chat.threadMessages]);
  const todoSnapshot = useMemo(() => latestAgentTodoSnapshot(chat.messages), [chat.messages]);
  const todoSnapshotSettled = useMemo(
    () => (todoSnapshot ? isAgentTodoSnapshotSettled(chat.messages, todoSnapshot.callId) : false),
    [chat.messages, todoSnapshot],
  );
  const presentedTodos = useMemo(
    () => presentAgentTodos(todoSnapshot?.todos ?? [], todoSnapshotSettled, chat.waitResponse),
    [todoSnapshot, todoSnapshotSettled, chat.waitResponse],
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
    isStreaming: chat.waitResponse,
    hasAnswerText: Boolean(lastTurn?.isStreaming && lastTurn.text),
    traceCount: lastTurn?.traceMessages.length ?? 0,
    isAwaitingHuman: chat.pendingHitl != null,
    searchMatchKey: searchMatch?.key,
  });
  // ── Outline rail ────────────────────────────────────────────────────────
  // Frozen while a turn runs: the rail then takes no input, so it can never
  // write the conversation's scroll position while useChatAutoScroll owns it.
  const outlineFrozen = chat.waitResponse || chat.pendingHitl != null;
  // Derived from the messages themselves, then handed back by identity when it
  // describes the same rail. The message list is replaced on every streamed
  // token, so a plain memo would re-render every mark tens of times a second;
  // a coarser key (session + turn count) avoids that but goes stale instead,
  // since `sessionId` changes a render before the messages do — switching
  // between two cached conversations of equal length would leave the previous
  // one's marks on screen. The fold itself is a linear scan over small objects.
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
    !chat.executionDisabled && chat.chatControls.some((control) => control.widget === "attach_files");

  // The rail's attachments launcher. Offered when the agent still exposes
  // attaching OR the conversation already holds files: an older session whose
  // agent lost `attach_files` must not lose the way back to its own files.
  // The conversation's own panels, above the capability viewers. The prompt
  // library is reachable from the composer's add menu too — the rail is a
  // second door to the same panel, not a different one.
  const railLaunchers = useMemo(
    () => [
      ...(allowChatAttachments || attachmentsCount > 0 || chat.sessionId
        ? [
            {
              key: "attachments",
              label: t("chatbot.sessionAttachments.title"),
              icon: "folder" as const,
              badgeCount: conversationFileCount,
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
    [
      chat.executionDisabled,
      chat.sessionId,
      conversationFileCount,
      conversationFiles.workspaceFiles.length,
      allowChatAttachments,
      attachmentsCount,
      attachmentsDrawerOpen,
      activePushDrawer,
      t,
    ],
  );
  // The composer options menu always renders: even when an agent exposes no
  // search options, the prompt-library row is always available (personal +
  // team library + platform defaults).

  // Picking a library prompt inserts its content straight into the composer draft
  // (it is not attached as a session-context chip). The prompt text lives on the
  // full record, not the summary, so we fetch it on demand; personal-scope prompts
  // are stored under the user's personal team, team-scope under the chat team.
  const [fetchPrompt] = useLazyGetPromptQuery();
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
  const promptScope = JSON.stringify([space.id, personalSpaceId, agentInstanceId, chat.sessionId, promptSourceIds]);
  const promptScopeRef = useRef({ key: promptScope });
  if (promptScopeRef.current.key !== promptScope) promptScopeRef.current = { key: promptScope };
  const promptScopeIdentity = promptScopeRef.current;
  const promptRequests = useRef(new Set<{ abort: () => void }>());
  const promptLive = useRef(true);
  useEffect(() => {
    promptLive.current = true;
    return () => {
      promptLive.current = false;
      for (const request of promptRequests.current) request.abort();
      promptRequests.current.clear();
    };
  }, [promptScope]);
  const insertContextPrompt = async (prompt: PromptSummary): Promise<boolean> => {
    if (executionDisabledRef.current) return false;
    const promptTeamId = prompt.space_id;
    if (!promptSourceIds.includes(promptTeamId) && promptTeamId !== personalSpaceId) return false;
    try {
      // No owning team means no way to fetch the text — the same dead end as a
      // failed request, so it gets the same toast rather than a silent no-op.
      if (!promptTeamId) throw new Error("unknown prompt team");
      const request = fetchPrompt({ spaceId: promptTeamId, promptId: prompt.prompt_id }, false);
      promptRequests.current.add(request);
      const detail = await request.unwrap().finally(() => promptRequests.current.delete(request));
      if (!promptLive.current || promptScopeRef.current !== promptScopeIdentity || executionDisabledRef.current)
        return false;
      const text = detail.text;
      // An empty record is a failed insert from the user's side, not a no-op:
      // without the toast the click would look ignored.
      if (!text.trim()) throw new Error("empty prompt");
      // Functional update: `chat.input` read before the await is stale by the
      // time it resolves, so typing (or sending) during the fetch would be
      // clobbered or resurrected.
      chat.insertPrompt(prompt.prompt_id, text);
      setFocusEndRequestId((n) => n + 1);
      return true;
    } catch {
      if (!promptLive.current || promptScopeRef.current !== promptScopeIdentity) return false;
      showError({
        summary: t("chatbot.contextPrompts.insertErrorSummary"),
        detail: t("chatbot.contextPrompts.insertErrorDetail"),
      });
      return false;
    }
  };

  // A starter prompt replaces the draft and is never sent.
  const insertStarterPrompt = (text: string) => {
    chat.setInput("");
    chat.setInput(text);
    setFocusEndRequestId((n) => n + 1);
  };

  const reportVoiceInputError = (message: string) => {
    showError({
      summary: t("chatbot.voiceInputErrorSummary"),
      detail: message,
    });
  };

  const handleTranscribeAudio = async (file: File) => {
    if (dictationSession.current !== chat.sessionId) return "";
    try {
      const { text } = await transcribeAudio({
        spaceId: space.id,
        agentInstanceId,
        // Whisper misreads short clips when it has to guess the language.
        dictationUpload: { file, language: i18n.resolvedLanguage ?? null },
      }).unwrap();
      return dictationSession.current === chat.sessionId ? text : "";
    } catch (error) {
      if (dictationSession.current !== chat.sessionId) return "";
      throw new Error(normalizeApiError(error).detail ?? t("chatbot.voiceInputTranscriptionFailed"));
    }
  };

  // First-file gate: while the deployer-configured upload warning is
  // unacknowledged, adds from both entry points (picker and drop) are parked
  // here and only forwarded once the user accepts the dialog. Cancel drops them.
  const { requiresAcknowledgement, acknowledge } = useUploadWarningAcknowledgement();
  const [pendingAttachments, setPendingAttachments] = useState<{ files: File[]; source: AttachmentSource } | null>(
    null,
  );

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
  usePastedFiles({
    enabled: allowChatAttachments && !embedded?.hidden,
    onFiles: (files) => addAttachments(files, "paste"),
  });

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!allowChatAttachments) return;
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragActive(true);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!allowChatAttachments) return;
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
  const documentConfig = chat.agentInstance?.capability_config?.document_access?.config;
  const configuredSelection: DocumentLibrarySelection | null =
    documentConfig && (documentConfig.bind_libraries === true || Array.isArray(documentConfig.document_uids))
      ? {
          folderIds:
            documentConfig.bind_libraries && Array.isArray(documentConfig.library_tag_ids)
              ? documentConfig.library_tag_ids
              : [],
          documentIds: Array.isArray(documentConfig.document_uids) ? documentConfig.document_uids : [],
        }
      : documentScopeParams?.bound_library_ids != null
        ? { folderIds: documentScopeParams.bound_library_ids, documentIds: [] }
        : null;
  const documentScopeBoundLibraryIds = documentScopeParams?.bound_library_ids ?? null;

  // Empty is a deliberate turn restriction too; only null inherits the agent.
  // This drives both the badge and reset action.
  const hasPonctualDocumentScope = DOCUMENT_SELECTION_SUPPORTED && chat.documentSelection !== null;

  // Shared composer state read/written by every chat-turn control, mounted in
  // both the "add" (primary) and "tune" (tools) popovers.
  const composerState = {
    teamId,
    onAttach: () => fileInputRef.current?.click(),
    documentSelection: chat.documentSelection,
    // The document_scope tune row calls this to open the side panel (#2259).
    onOpenDocumentScopePanel: () => setActivePushDrawer({ kind: "document-scope" }),
    onOpenPromptLibraryPanel: () => setActivePushDrawer({ kind: "prompt-library" }),
    searchPolicy: chat.searchPolicy,
    onSearchPolicyChange: chat.setSearchPolicy,
    ragScope: chat.ragScope,
    onRagScopeChange: chat.setRagScope,
    reasoningEffort: chat.reasoningEffort,
    onReasoningEffortChange: chat.setReasoningEffort,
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
  const awaitingHumanAnswer =
    hitlHoldsComposer(chat.pendingHitl, chat.sessionId) ||
    (chat.sessionId !== null && chat.resumingAgentQuestionSessionId === chat.sessionId);
  const composerControlsDisabled =
    chat.forkQueued ||
    chat.forkBusy ||
    chat.executionDisabled ||
    chat.waitResponse ||
    chat.isLoadingHistory ||
    (chat.sessionId !== null && chat.isHydratingAttachments) ||
    awaitingHumanAnswer;
  const composerInputDisabled =
    chat.forkQueued ||
    chat.forkBusy ||
    chat.executionDisabled ||
    chat.isLoadingHistory ||
    (chat.sessionId !== null && chat.isHydratingAttachments) ||
    awaitingHumanAnswer;
  // A question asked from the home page: copied into the composer, then sent
  // under the same conditions as the send button, once the agent is known.
  useInitialPrompt({
    input: chat.input,
    setInput: chat.setInput,
    send: () => void chat.handleSend(),
    focusEnd: () => setFocusEndRequestId((n) => n + 1),
    ready:
      !composerInputDisabled && !chat.waitResponse && !chat.attachmentsUploading && chat.agentInstance !== undefined,
  });
  // The agents the line mentions, read when the message goes out.
  const pickedMentionsRef = useRef<Mention[]>([]);
  // Prompts and skills resolve on submit; conversation actions run on selection.
  const deleteConversation = useDeleteConversation(space.id);
  const commands = useComposerCommands({
    enabled: !chat.executionDisabled && !embedded,
    onChatAction: (action) => {
      if (composerSendDisabled || tourBlocksSend) return;
      if (action === "fork") {
        chat.requestFork();
        return;
      }
      if (chat.waitResponse) return;
      if (action === "new" || !chat.sessionId) chat.startNewConversation();
      else
        deleteConversation(
          chat.sessionId,
          agentInstanceId,
          chat.sessionTitle || chat.sessionId.slice(0, 8),
          chat.startNewConversation,
        );
    },
    skillsEnabled: chat.skillsSupported,
    skillCatalog: chat.skills,
    skillsLoading: chat.modelPreparationPending,
    skillsFailed: chat.preparationUnavailable || chat.skillsUnavailable,
    refreshSkills: chat.refreshSkills,
    sessionId: chat.sessionId,
    teamId,
    agentInstanceId,
    personalTeamId: personalSpaceId,
    getMentions: () => pickedMentionsRef.current,
    onRunSkill: (run) => void chat.runSkill(run),
    onSkillError: (reason) =>
      showError({
        summary: t("chatbot.skills.errorTitle"),
        detail: t(`chatbot.skills.${reason}`),
      }),
    input: chat.input,
    setInput: chat.setInput,
    onRunCommand: (run) => void chat.runCommand(run),
    onSend: () => void chat.handleSend(pickedMentionsRef.current),
    onResolveError: (reason, command) =>
      showError({
        summary: t("chatbot.commandMenu.runErrorSummary"),
        detail:
          reason === "tooMany"
            ? t("chatbot.commandMenu.runErrorTooMany", { limit: MAX_TURN_PROMPTS })
            : reason === "ambiguous"
              ? t("chatbot.commandMenu.runErrorAmbiguous", { command })
              : t(reason === "stale" ? "chatbot.commandMenu.runErrorStale" : "chatbot.commandMenu.runErrorDetail", {
                  command,
                }),
      }),
  });

  // `@` mentions of the agents this one may ask, over the same field and menu.
  const mentions = useComposerMentions({
    agents: chat.callableAgents,
    enabled: !chat.executionDisabled,
    value: commands.composerValue,
    onPick: commands.pickMention,
    trigger: commands.trigger,
  });
  pickedMentionsRef.current = mentions.mentions;

  // A composer prompt token opens its own prompt; a second click closes it.
  const [fetchPromptPreview, promptPreview] = useLazyGetPromptQuery();
  // One identity for every token and across keystrokes, so no token is
  // rebuilt as the user types: the activated token says which prompt it is.
  const openPromptPreview = useCallback(
    ({ promptId, promptTeamId, command, prefix, name }: InlinePromptTarget) => {
      const open = previewPromptIdRef.current === promptId;
      setActivePushDrawer(
        open ? null : { kind: "prompt-preview", promptId, promptTeamId, command: prefix + command, promptName: name },
      );
      if (!open) {
        const request = fetchPromptPreview({ spaceId: promptTeamId, promptId }, false);
        promptRequests.current.add(request);
        void request.then(() => promptRequests.current.delete(request));
      }
    },
    [fetchPromptPreview],
  );
  const promptPreviewStatus = !promptPreviewDrawer
    ? undefined
    : promptPreview.isFetching
      ? ("loading" as const)
      : promptPreview.isError ||
          promptPreview.originalArgs?.promptId !== promptPreviewDrawer.promptId ||
          promptPreview.originalArgs?.spaceId !== promptPreviewDrawer.promptTeamId
        ? ("error" as const)
        : undefined;

  // Arrow keys bring back the messages sent in this conversation. A recalled
  // line keeps the command menu shut until the person edits it.
  const { setInput: setChatInput } = chat;
  const { dismiss: dismissCommandQuery } = commands;
  const { callableAgents } = chat;
  const recallLine = useCallback(
    (line: string, message?: ThreadMessage) => {
      // A recalled line mentions the agents its message mentioned.
      const mentioned = placeMentions(line, message?.mentions, callableAgents).map(({ from, to, agent }) => ({
        from,
        to,
        name: agent.name,
        agentId: agent.id,
      }));
      dismissCommandQuery(line, message, mentioned);
      setChatInput("");
      setChatInput(line);
      setFocusEndRequestId((n) => n + 1);
    },
    [dismissCommandQuery, setChatInput, callableAgents],
  );
  const recallKeyDown = useComposerRecall({
    messages: chat.threadMessages,
    input: chat.input,
    menuOpen: mentions.trigger.open,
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
    !!chat.modelPreparationError ||
    chat.modelPreparationPending;
  const composer = (
    <>
      {chat.forkQueued && <ServiceNotice color="info" title={t("chatbot.fork.queued")} />}
      {chat.modelPreparationError && !chat.executionDisabled && (
        <div className={styles.modelPreparationNotice}>
          <ServiceNotice
            color="error"
            title={t("chatbot.modelPreparationErrorTitle")}
            description={chat.modelPreparationError}
          />
        </div>
      )}
      <RichInputField
        tourAnchor={composerTourAnchor}
        sendTourAnchor={userTurnCount === 0 && !chat.executionDisabled ? TOUR_ANCHORS.chatSend : undefined}
        value={commands.composerValue}
        onChange={commands.onComposerChange}
        onSend={() => {
          if (!tourBlocksSend) commands.submit();
        }}
        onInterrupt={
          chat.forkQueued || (chat.waitResponse && !chat.waitingForContentExplanation) ? chat.handleAbort : undefined
        }
        placeholder={
          chat.isReadOnly
            ? t("chatbot.readOnlyComposerPlaceholder")
            : (embedded?.placeholder ??
              commands.selectedSkillArgumentHint ??
              t(commands.selectedSkills.length ? "chatbot.skills.requestPlaceholder" : "chatbot.composerPlaceholder"))
        }
        accessibleDescription={
          !chat.isReadOnly && embedded
            ? embedded.placeholder
            : t(chat.isReadOnly ? "chatbot.deletedAgentTooltip" : "chatbot.composerPlaceholder", {
                agentsNicknameSingular,
              })
        }
        commandTrigger={{
          ...mentions.trigger,
          onDraftEdit: (edits) => {
            mentions.trigger.onDraftEdit?.(edits);
            chat.onDraftEdit(edits);
          },
        }}
        onRecallKeyDown={recallKeyDown}
        aboveFieldSlot={
          chat.executionDisabled ? undefined : mentions.menu ? (
            <CommandMenu {...mentions.menu} ariaLabel={t("chatbot.mentions.ariaLabel")} />
          ) : commands.menu ? (
            <CommandMenu {...commands.menu} teamName={team?.name} />
          ) : undefined
        }
        disabled={composerInputDisabled}
        sendDisabled={composerSendDisabled}
        sendHint={chat.attachmentsUploading ? t("chatbot.attachments.waiting") : undefined}
        characterCount={chat.inputCharacterCount}
        characterLimit={chat.maxChatInputChars}
        enableVoiceInput={chat.dictationAvailable}
        voiceInputDisabled={composerControlsDisabled}
        onTranscribeAudio={handleTranscribeAudio}
        onVoiceInputError={reportVoiceInputError}
        focusEndRequestId={focusEndRequestId}
        showSendButton
        inlineSkills={{
          promptTokens: commands.selectedPrompts.map((prompt) => ({ ...prompt, teamName: team?.name })),
          onOpenPrompt: openPromptPreview,
          mentionTokens: mentions.tokens,
          tokens: commands.selectedSkills.map((token) => ({
            ...token,
            description: commands.skillSummaries.get(token.skillId)?.description,
            builtin: commands.skillSummaries.get(token.skillId)?.builtin,
            onOpen: () => openSkill(token.skillId),
          })),
        }}
        aboveTextSlot={
          <>
            <AttachmentChips
              attachments={chat.attachments}
              onRemove={chat.removeAttachment}
              onRetry={allowChatAttachments ? chat.retryAttachmentUpload : undefined}
            />
            {chat.attachmentListError && (
              <div role="alert">
                <p>{t("chatbot.attachments.listFailed")}</p>
                <Button
                  color="primary"
                  variant="text"
                  size="small"
                  onClick={() => {
                    void chat.refreshAttachments();
                  }}
                >
                  {t("common.retry")}
                </Button>
              </div>
            )}
          </>
        }
        rightExtraSlot={
          // The organization chooses an embedded assistant's model.
          embedded ? undefined : (
            <ReasoningChip
              chatControls={chat.chatControls}
              composer={composerState}
              disabled={composerControlsDisabled}
              effectiveModel={chat.models}
              chatProfileId={chat.chatProfileId}
              onChatProfileChange={chat.setChatProfileId}
            />
          )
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
            {!chat.executionDisabled && (
              <McpOAuthConnections
                spaceId={space.id}
                agentInstanceId={agentInstanceId}
                disabled={composerControlsDisabled}
              />
            )}
            {hasToolControls && !embedded && (
              <ComposerActionsMenu
                disabled={composerControlsDisabled}
                tourAnchor={TOUR_ANCHORS.chatTools}
                icon={{ category: "outlined", type: "tune" }}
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
          </>
        }
      />
    </>
  );

  // Expert tooling, so it sits at the rail's foot rather than among the
  // conversation's own panels. The full reasoning is for everyone — each block is
  // already readable in the trace drawer. Debug is reserved for administrators.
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
    // Shown only when a level of the space chain has a context to read.
    ...(businessContexts.length > 0
      ? [
          {
            key: "business-context",
            label: t("rework.businessContext.title"),
            icon: "domain" as const,
            selected: activePushDrawer?.kind === "business-context",
            onOpen: () => {
              if (activePushDrawer?.kind !== "business-context") void contextQuery.refetch();
              setActivePushDrawer((v) =>
                v?.kind === "business-context" ? null : { kind: "business-context" as const },
              );
            },
          },
        ]
      : []),
    // The agent's memory, read-only here: shown only when the agent has it.
    ...(chat.capabilityIds.includes(MEMORY_CAPABILITY_ID)
      ? [
          {
            key: "memory",
            label: t("capability.memory.name"),
            icon: "neurology" as const,
            selected: activePushDrawer?.kind === "memory",
            onOpen: () => setActivePushDrawer((v) => (v?.kind === "memory" ? null : { kind: "memory" as const })),
          },
        ]
      : []),
    {
      key: "full-reasoning",
      label: t("chatbot.fullReasoning.title"),
      icon: "lightbulb" as const,
      selected: activePushDrawer?.kind === "full-reasoning",
      onOpen: () =>
        setActivePushDrawer((v) => (v?.kind === "full-reasoning" ? null : { kind: "full-reasoning" as const })),
    },
    ...(isAdmin || (!chat.isReadOnly && !chat.sessionUnavailable)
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

  // The conversation can no longer continue: the composer gives way to the way out.
  const composerArea = (
    <>
      {embedded?.aboveComposer?.(chat.persistedAttachments)}
      {chat.agentConfigurationChanged && !chat.waitResponse ? (
        <div className={styles.agentChangedBar}>
          <div className={styles.agentChangedCard} role="status">
            <p>{t("chatbot.agentConfigurationChanged")}</p>
            <Button color="primary" variant="filled" size="medium" onClick={chat.startNewConversation}>
              {t("chatbot.newConversation")}
            </Button>
          </div>
        </div>
      ) : (
        composer
      )}
    </>
  );

  return (
    <DiagramHistoryUrlContext.Provider value={chat.diagramHistoryUrl}>
      <TraceDrawerProvider value={traceDrawerApi}>
        <div
          className={embedded ? `${styles.page} ${styles.embedded}` : styles.page}
          // The full-page chat draws its own cards; an embedded one stays in its page's card.
          data-shell-inset={embedded ? undefined : "none"}
          data-shell-card={embedded ? undefined : "none"}
          // A narrow side panel: the shared conversation pieces use the whole width.
          data-chat-layout={inPanel ? "panel" : undefined}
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
                holds the panel toggle: the welcome block names the agent. An embedded
                chat sits under its page's own header. */}
              {!embedded && (
                <div className={styles.topBar}>
                  <div className={styles.topBarInner}>
                    <ChatNavPanelToggle />
                    {!(isInitialState && chat.sessionId == null) && (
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
                                <Chip size="large" leading={agentChipIcon} label={chat.agentDisplayName} title="" />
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
                              onCommit={chat.commitTitle}
                            />
                          )}
                        </div>
                        <div className={styles.topBarRight}>
                          {conversationTokens.total_tokens > 0 && (
                            <span className={styles.conversationTokens}>
                              {t("chatbot.conversationTokenUsage.total", { count: conversationTokens.total_tokens })}
                            </span>
                          )}
                          {chat.sessionId && (!chat.executionDisabled || chat.agentConfigurationChanged) && (
                            <Tooltip text={t("chatbot.newConversation")}>
                              <IconButton
                                variant="icon"
                                size="medium"
                                color="on-surface-retreat"
                                icon={{ category: "outlined", type: "add_comment" }}
                                aria-label={t("chatbot.newConversation")}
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
              )}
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
                      className={`${styles.chatArea} ${isInitialState ? styles.chatAreaInitial : ""}`}
                      ref={scrollContainerRef}
                      tabIndex={-1}
                      role="region"
                      aria-label={t("chatbot.conversationAriaLabel")}
                    >
                      {isInitialState && inPanel ? (
                        // A narrow panel keeps its composer at the bottom from the start.
                        <div className={styles.initialStage}>{embedded.welcome}</div>
                      ) : isInitialState ? (
                        <div className={styles.initialStage}>
                          {embedded?.welcome ?? <ManagedChatWelcome agent={chat.agentInstance} />}
                          {conversationNotice}
                          <div className={styles.initialComposer} data-tour={selectedPromptAnchor}>
                            {composerArea}
                            <div className={styles.aiDisclaimer}>{t("chatbot.aiDisclaimer")}</div>
                            <StarterPromptTiles
                              prompts={embedded?.starterPrompts ?? chat.agentInstance?.starter_prompts}
                              onPick={insertStarterPrompt}
                              disabled={chat.executionDisabled}
                            />
                          </div>
                        </div>
                      ) : (
                        <ConversationThread
                          traceConsentSpaceId={!chat.isReadOnly && !chat.sessionUnavailable ? space.id : undefined}
                          readOnly={chat.executionDisabled || !chat.supportsHitl}
                          onRetryHitlAvailability={chat.retryHitlAvailability}
                          onRetryPendingMessage={chat.retryPendingMessage}
                          messages={chat.threadMessages}
                          searchMatch={searchMatch}
                          onFork={chat.canFork ? chat.forkConversation : undefined}
                          forkBusy={chat.forkBusy}
                          sessionAttachments={chat.persistedAttachments}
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
                          emptyState={chat.fork && chat.fork.state !== "ready" ? false : undefined}
                          isStreaming={chat.waitResponse}
                          scrollContainerRef={scrollContainerRef}
                          onHitlAnswer={chat.handleHitlAnswer}
                          maxChatInputChars={chat.maxChatInputChars}
                          hitlFreeText={chat.hitlFreeText}
                          onHitlFreeTextChange={chat.setHitlFreeText}
                          onOpenCommandPrompt={openCommandPrompt}
                          onOpenSkill={openSkill}
                          skillSummaries={commands.skillSummaries}
                          mentionableAgents={chat.callableAgents}
                        />
                      )}
                    </div>
                    {!isInitialState && !embedded && (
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

                  {todoPanelSessionId && todoSnapshot && hasRemainingTodos && (
                    <div className={styles.todoPanelSlot}>
                      <AgentTodoPanel sessionId={todoPanelSessionId} todos={presentedTodos} />
                    </div>
                  )}

                  {(!isInitialState || inPanel) && (
                    <div className={styles.inputOverlay} data-tour={selectedPromptAnchor}>
                      {conversationNotice}
                      {composerArea}
                      <div className={styles.aiDisclaimer}>
                        {t(embedded ? "chatbot.aiDisclaimerShort" : "chatbot.aiDisclaimer")}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Capability side-panel slot — sibling of the left stack: its push
            drawer reflows the chat card, header included. */}
            {!embedded && (
              <CapabilitySidePanelHost
                capabilityIds={panelCapabilityIds}
                activeKey={activeCapabilityKey}
                onActiveKeyChange={handleCapabilityPanelChange}
              />
            )}

            <SkillDetailPanel
              open={!!previewSkillId || activePushDrawer?.kind === "skill-file"}
              file={activePushDrawer?.kind === "skill-file" ? previewFile : undefined}
              skillId={previewSkillId ?? ""}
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

            <BusinessContextPanel
              open={activePushDrawer?.kind === "business-context"}
              onClose={() => setActivePushDrawer((v) => (v?.kind === "business-context" ? null : v))}
              sections={businessContexts}
            />
            {chat.capabilityIds.includes(MEMORY_CAPABILITY_ID) && (
              <MemoryPanel
                key={chat.sessionId}
                draftAgentSpaceId={!chat.sessionId ? chat.agentInstance?.space_id : undefined}
                open={activePushDrawer?.kind === "memory"}
                onClose={() => setActivePushDrawer((v) => (v?.kind === "memory" ? null : v))}
              />
            )}

            <FullReasoningPanel
              open={activePushDrawer?.kind === "full-reasoning"}
              onClose={() => setActivePushDrawer((v) => (v?.kind === "full-reasoning" ? null : v))}
              messages={chat.messages}
            />

            {/* Mounted from the first delegated conversation opened in this chat. */}
            {lastDelegation.current && (
              <DelegatedConversationPanel
                open={activePushDrawer?.kind === "delegation"}
                onClose={() => setActivePushDrawer((v) => (v?.kind === "delegation" ? null : v))}
                spaceId={space.id}
                childSessionId={lastDelegation.current.childSessionId}
                snapshot={lastDelegation.current.snapshot}
                agentName={lastDelegation.current.agentName}
                callerName={chat.agentDisplayName}
              />
            )}

            {(isAdmin || (!chat.isReadOnly && !chat.sessionUnavailable)) && (
              <DebugRawDrawer
                open={activePushDrawer?.kind === "debug"}
                onClose={() => setActivePushDrawer((v) => (v?.kind === "debug" ? null : v))}
                messages={chat.messages}
                showRaw={isAdmin}
                sharing={
                  !chat.isReadOnly && !chat.sessionUnavailable && chat.sessionId ? (
                    <TraceConsentControls
                      key={`${space.id}:${chat.sessionId}`}
                      spaceId={space.id}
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
              personalTeamId={personalSpaceId}
              isPersonalChat={isPersonalTeam}
              onInsert={insertContextPrompt}
            />

            <SessionAttachmentsDrawer
              key={`${space.id}:${chat.sessionId}`}
              open={attachmentsDrawerOpen}
              onClose={() => setActivePushDrawer((v) => (v?.kind === "attachments" ? null : v))}
              readOnly={chat.executionDisabled}
              capabilityIds={panelCapabilityIds}
              attachments={chat.persistedAttachments}
              files={conversationFiles.files}
              workspaceFiles={conversationFiles.workspaceFiles}
              workspaceFilesUrl={chat.workspaceFilesUrl}
              workspaceError={conversationFiles.workspaceError}
              workspaceLoading={conversationFiles.workspaceLoading}
              spaceId={space.id}
              spaceName={space.name}
              wikiUrl={`/team/${teamId}/wiki`}
              onFileCount={receiveFileCount}
              sessionId={chat.sessionId ?? ""}
              filesError={conversationFiles.error}
              attachmentsError={chat.attachmentListError}
              onRetryFiles={() => void refreshFiles()}
              onRetryAttachments={() => void chat.refreshAttachments()}
              filesLoading={conversationFiles.isFetching}
              isLoading={chat.isHydratingAttachments}
              onDelete={chat.deletePersistedAttachment}
              onDeleteFile={conversationFiles.removeFile}
              onDeleteWorkspaceFile={conversationFiles.removeWorkspaceFile}
            />

            {/* Document-scope side panel (#2259) — opened from the tune menu's
            document_scope row, sharing the single push-drawer slot above so it
            never stacks with the attachments / capability panels. Only mounted
            when the agent exposes the control. */}
            {!chat.executionDisabled && DOCUMENT_SELECTION_SUPPORTED && documentScopeParams && (
              <DocumentScopePanel
                open={activePushDrawer?.kind === "document-scope"}
                onClose={() => setActivePushDrawer((v) => (v?.kind === "document-scope" ? null : v))}
                spaceId={space.id}
                agentSpaceId={chat.agentInstance?.space_id ?? space.id}
                agentSpaceName={contextChain.find((level) => level.space_id === chat.agentInstance?.space_id)?.name}
                showLibraries={documentScopeParams.libraries === true}
                showDocuments={documentScopeParams.documents === true}
                boundLibraryIds={documentScopeBoundLibraryIds}
                configuredSelection={configuredSelection}
                selection={chat.documentSelection}
                onSelectionChange={chat.setDocumentSelection}
                canReset={hasPonctualDocumentScope}
                onReset={() => chat.setDocumentSelection(null)}
              />
            )}
          </div>
          {/* /pageBody */}

          {/* Launcher rail — page-root sibling of the body, outside the cards, at
            the far right. */}
          {!embedded && (
            <ChatLauncherRail
              capabilityIds={panelCapabilityIds}
              activeKey={activeCapabilityKey}
              onActiveKeyChange={handleCapabilityPanelChange}
              launchers={railLaunchers}
              footerLaunchers={footerLaunchers}
            />
          )}

          <TraceDetailDrawer
            entry={selectedTraceEntry}
            messages={chat.messages}
            entries={traceEntries}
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
        </div>
      </TraceDrawerProvider>
    </DiagramHistoryUrlContext.Provider>
  );
}
