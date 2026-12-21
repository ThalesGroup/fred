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

import type { CommandTriggerBinding } from "@shared/molecules/RichInputField/RichInputField";
import { SkillBadge } from "@shared/molecules/SkillBadge/SkillBadge";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../slices/runtime/runtimeOpenApi";
import type { ThreadMessage } from "../../../types/thread";
import { ThoughtTrace } from "@shared/molecules/ThoughtTrace/ThoughtTrace";
import type { TraceEntry } from "../../../utils/traceUtils";
import { toThreadMessages } from "./toThreadMessages";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The capability side-panel open request the page watches, mutable so a test
// can raise the counter the way a capability renderer's dispatch does.
const openRequest = vi.hoisted(() => ({ requestId: 0, key: null as string | null }));

// The launcher rail's buttons, captured so a test can press one the way the
// user does. They open the other push drawers, which share the capability
// panel's one slot.
type CapturedLauncher = { key: string; icon?: string; iconFilled?: boolean; badgeCount?: number; onOpen: () => void };
const rail = vi.hoisted(() => ({ launchers: [] as CapturedLauncher[], footerLaunchers: [] as CapturedLauncher[] }));
const attachmentDrawer = vi.hoisted(() => ({ attachments: [] as { attachmentId: string }[] }));
// The personal team's id: a chat in it counts as administered by its owner.
const bootstrap = vi.hoisted(() => ({ activeTeamId: "team-1" }));
const tour = vi.hoisted(() => ({ active: false }));
// The composer's recall handler, captured so a test can press an arrow on it.
const composerKeys = vi.hoisted(() => ({
  trigger: undefined as CommandTriggerBinding | undefined,
  recall: undefined as undefined | ((event: unknown) => boolean),
  send: undefined as undefined | (() => void),
}));
// The composer's model read: refetched when the window regains focus or a conversation opens.
const modelRead = vi.hoisted(() => ({
  refetch: vi.fn(),
  fulfilledTimeStamp: undefined as number | undefined,
  options: undefined as { skip?: boolean } | undefined,
}));
// The thread's opener for a sent prompt badge, and the error toast.
const threadProps = vi.hoisted(() => ({
  openCommandPrompt: undefined as
    | undefined
    | ((turn: { text: string; command: { command: string }; promptIndex?: number }) => void),
}));
const showError = vi.hoisted(() => vi.fn());
const showSuccess = vi.hoisted(() => vi.fn());
const showInfo = vi.hoisted(() => vi.fn());

vi.mock("./useInitialPrompt", () => ({ useInitialPrompt: () => undefined }));
vi.mock("@rework/features/onboarding/runTour", () => ({
  isTourDemoPrompt: () => false,
  useTourBlocksSend: () => tour.active,
  useTourLayoutRefresh: () => undefined,
}));
// A fresh object per read, like a real selector over changing store state: the
// page's effect compares the snapshot by reference, so a mutated singleton
// would never look like a new request.
vi.mock("react-redux", () => ({
  useSelector: (selector: { name?: string }) =>
    selector.name === "selectSidePanelOpenRequest" ? { ...openRequest } : undefined,
  useDispatch: () => vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    // The values a command error is built from are part of the message.
    t: (
      key: string,
      options?: {
        command?: string;
        limit?: number;
        used?: string;
        budget?: string;
        remaining?: string;
        count?: number;
        cached?: number;
      },
    ) => {
      if (key === "chatbot.contextUsage.detail")
        return `${options?.used} k / ${options?.budget} k (${options?.remaining} remaining)`;
      if (key === "chatbot.conversationTokenUsage.inputWithCache") return `${key}:${options?.count}/${options?.cached}`;
      if (key.startsWith("chatbot.conversationTokenUsage.") && options?.count !== undefined)
        return `${key}:${options.count}`;
      return key.startsWith("chatbot.commandMenu.runError") && options
        ? `${key}:${options.command ?? options.limit}`
        : key;
    },
    i18n: { language: "en" },
  }),
}));

let chatValue: Record<string, unknown>;
vi.mock("./useManagedChat", () => ({ useManagedChat: () => chatValue }));
vi.mock("../../../features/capabilities/useOpenSessionId", () => ({
  useOpenSessionId: () => chatValue?.sessionId ?? "",
}));
const forkLatest = vi.hoisted(() => vi.fn());
const forkState = vi.hoisted(() => ({ queued: false, busy: false, cancelQueuedFork: vi.fn() }));
vi.mock("./useConversationFork", () => ({ useConversationFork: () => ({ ...forkState, forkLatest }) }));
vi.mock("@shared/molecules/RichInputField/RichInputField", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shared/molecules/RichInputField/RichInputField")>()),
  RichInputField: (props: {
    commandTrigger?: CommandTriggerBinding;
    aboveTextSlot?: React.ReactNode;
    rightExtraSlot?: React.ReactNode;
    placeholder?: string;
    accessibleDescription?: string;
    sendDisabled?: boolean;
    disabled?: boolean;
    characterCount?: number;
    characterLimit?: number;
    focusEndRequestId?: number;
    inlineSkills?: {
      tokens: { name: string; description?: string; onOpen: (name: string) => void }[];
      promptTokens?: {
        name: string;
        promptId: string;
        promptTeamId: string;
        from: number;
        to: number;
        teamName?: string;
      }[];
      onOpenPrompt?: (target: { promptId: string; promptTeamId: string; name: string; command: string }) => void;
    };
    value?: string;
    onSend?: () => void;
    onRecallKeyDown?: (event: unknown) => boolean;
  }) => {
    composerKeys.trigger = props.commandTrigger;
    composerKeys.recall = props.onRecallKeyDown;
    composerKeys.send = props.onSend;
    return (
      <div
        data-testid="composer"
        data-placeholder={props.placeholder}
        data-description={props.accessibleDescription}
        data-send-disabled={props.sendDisabled}
        data-composer-disabled={props.disabled}
        data-character-count={props.characterCount}
        data-character-limit={props.characterLimit}
        data-focus-request={props.focusEndRequestId}
      >
        {props.aboveTextSlot}
        {props.rightExtraSlot}
        {props.inlineSkills?.tokens.map((token) => <SkillBadge key={token.name} {...token} />)}
        {props.inlineSkills?.promptTokens?.map((token) => (
          <button
            key={token.from}
            type="button"
            data-testid="prompt-token"
            data-team-name={token.teamName}
            onClick={() =>
              props.inlineSkills?.onOpenPrompt?.({
                promptId: token.promptId,
                promptTeamId: token.promptTeamId,
                name: token.name,
                command: (props.value ?? "").slice(token.from + 1, token.to),
              })
            }
          >
            {token.name}
          </button>
        ))}
      </div>
    );
  },
}));
vi.mock("./ConversationThread/ConversationThread", () => ({
  ConversationThread: (props: {
    messages: ThreadMessage[];
    searchMatch?: { rank: number };
    maxChatInputChars?: number;
    hitlFreeText: string;
    onHitlFreeTextChange: unknown;
    isLoading?: boolean;
    readOnly?: boolean;
    onOpenCommandPrompt?: typeof threadProps.openCommandPrompt;
  }) => {
    threadProps.openCommandPrompt = props.onOpenCommandPrompt;
    return (
      <div
        data-testid="thread"
        data-character-limit={props.maxChatInputChars}
        data-hitl-draft={props.hitlFreeText}
        data-has-hitl-change-handler={typeof props.onHitlFreeTextChange === "function"}
        data-readonly={props.readOnly}
        data-loading={props.isLoading}
        data-search-rank={props.searchMatch?.rank}
      >
        {props.messages.map((message) => (
          <ThoughtTrace
            key={message.id}
            messages={message.traceMessages ?? []}
            done={!message.isStreaming}
            groupToolAttempts
          />
        ))}
      </div>
    );
  },
}));
vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentIconName: "person", agentsNicknameSingular: "" }),
}));
vi.mock("../../../../hooks/useFrontendBootstrap", () => ({
  useFrontendBootstrap: () => ({ activeTeam: { id: bootstrap.activeTeamId } }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useGetTraceConsentQuery: () => ({ currentData: {}, isSuccess: true }),
  useGetTeamQuery: () => ({ data: fetchedTeam.current }),
  // #2387 — the composer's model label. Undefined here: this file covers the
  // chat-input policy wiring, and the label's own behaviour is covered in
  // ReasoningChip.test.tsx.
  useEffectiveChatModelQuery: (_: unknown, options?: { skip?: boolean }) => {
    modelRead.options = options;
    return {
      data: undefined,
      currentData: undefined,
      fulfilledTimeStamp: modelRead.fulfilledTimeStamp,
      refetch: modelRead.refetch,
    };
  },
  useAddPromptFavoriteMutation: () => [vi.fn()],
  useRemovePromptFavoriteMutation: () => [vi.fn()],
}));
const commandQueries = vi.hoisted(() => vi.fn());
const fetchedTeam = vi.hoisted(() => ({ current: undefined as { id: string; name: string } | undefined }));
const teamCommands = vi.hoisted(() => ({ current: [] as unknown[] }));
const promptPreviewFetch = vi.hoisted(() => vi.fn());
// What reading a prompt answers when a command runs; a rejection is a failed read.
const promptRead = vi.hoisted(() => ({
  current: (async () => ({ text: "" })) as (args: { promptId: string }) => Promise<{ text: string }>,
}));
const promptPreviewResult = vi.hoisted(() => ({
  currentData: undefined as { text: string } | undefined,
  isFetching: false,
  isError: false,
  originalArgs: undefined as { promptId: string } | undefined,
}));
const skillPreviewQuery = vi.hoisted(() => vi.fn());
const previewResult = vi.hoisted(() => ({
  currentData: undefined as unknown,
  isFetching: false,
  error: undefined as unknown,
  refetch: vi.fn(),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useDeleteTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdDeleteMutation: () => [deleteSession, {}],
  useGetAgentInstanceSkillsQuery: () => ({
    currentData: {
      supported: true,
      skills: [
        { name: "compare-options", description: "Compare", argument_hint: "[options]" },
        { name: "review", description: "Review" },
      ],
    },
  }),
  useGetAgentInstanceSkillDetailQuery: (args: unknown, options: unknown) => {
    skillPreviewQuery(args, options);
    return previewResult;
  },

  useLazyGetTeamPromptControlPlaneV1TeamsTeamIdPromptsPromptIdGetQuery: () => [
    (args: { promptId: string }) => {
      promptPreviewFetch(args);
      promptPreviewResult.originalArgs = args;
      return { unwrap: () => promptRead.current(args) };
    },
    promptPreviewResult,
  ],
  // Read by the prompt-selection panel the page mounts; it is closed here, so
  // the queries are skipped and only their shape matters.
  useGetContextPromptsEarlyControlPlaneV1TeamsTeamIdPromptsContextGetQuery: () => ({
    data: [],
    isLoading: false,
  }),
  useGetTeamPromptCategoriesControlPlaneV1TeamsTeamIdPromptCategoriesGetQuery: () => ({ data: [] }),
  // The composer's command list — no prompt carries a command here, so the
  // trigger stays closed and the composer behaves as it did before.
  useGetTeamPromptCommandsControlPlaneV1TeamsTeamIdPromptCommandsGetQuery: (args: unknown, options: unknown) => {
    commandQueries(args, options);
    return { currentData: (args as { teamId: string }).teamId === "team-1" ? teamCommands.current : [] };
  },
}));
vi.mock("@hooks/useTeamCapabilities.ts", () => ({
  useTeamCapabilities: () => ({ canAdministerAdmins: false }),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError, showSuccess, showInfo }),
}));
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { GetUserId: () => "user-1", GetUserGivenName: () => "Ada" },
}));
vi.mock("../../../../slices/knowledgeFlow/knowledgeFlowOpenApi", () => ({
  useTranscribeAudioKnowledgeFlowV1AudioTranscriptionsPostMutation: () => [() => ({ unwrap: async () => ({}) })],
}));
vi.mock("../../../core/hooks/useUploadWarningAcknowledgement", () => ({
  useUploadWarningAcknowledgement: () => ({ requiresAcknowledgement: false, acknowledge: () => undefined }),
}));

vi.mock("@shared/molecules/AgentTodoPanel/AgentTodoPanel", () => ({
  AgentTodoPanel: ({ sessionId, todos }: { sessionId: string; todos: { content: string }[] }) => (
    <div data-testid="agent-todo-panel" data-session-id={sessionId}>
      {todos.map((todo) => todo.content).join("|")}
    </div>
  ),
}));
vi.mock("@shared/molecules/DebugRawDrawer/DebugRawDrawer", () => ({
  DebugRawDrawer: ({ showRaw, sharing }: { showRaw: boolean; sharing?: React.ReactNode }) => (
    <div data-testid="debug-drawer" data-show-raw={showRaw} data-sharing={Boolean(sharing)} />
  ),
}));
vi.mock("@shared/molecules/FullReasoningPanel/FullReasoningPanel", () => ({ FullReasoningPanel: () => null }));
vi.mock("@shared/molecules/AttachmentChips/AttachmentChips", () => ({ AttachmentChips: () => null }));
vi.mock("@shared/molecules/SessionAttachmentsDrawer/SessionAttachmentsDrawer", () => ({
  SessionAttachmentsDrawer: ({ attachments }: { attachments: { attachmentId: string }[] }) => {
    attachmentDrawer.attachments = attachments;
    return null;
  },
}));
vi.mock("@shared/molecules/DocumentScopePanel/DocumentScopePanel", () => ({ DocumentScopePanel: () => null }));
vi.mock("@shared/molecules/ThoughtTrace/TraceDetailDrawer/TraceDetailDrawer", () => ({
  TraceDetailDrawer: ({ entry }: { entry: TraceEntry | null }) =>
    entry?.kind === "combo" ? (
      <div data-testid="trace-detail-status">{String(entry.call.metadata?.extras?.hitl_resume_status)}</div>
    ) : null,
}));
vi.mock("@shared/molecules/UploadWarningAckDialog/UploadWarningAckDialog", () => ({
  UploadWarningAckDialog: () => null,
}));
vi.mock("@shared/molecules/TokenUsageBadge/TokenUsageBadge", () => ({ TokenUsageBadge: () => null }));
// Stands in for the real host on the one thing the page owns: which panel key
// it is told to show. Rendering that back is what lets a test see the drawer
// open (or stay shut) without mounting a capability's editor.
vi.mock("../../../features/capabilities/CapabilitySidePanelHost", () => ({
  CapabilitySidePanelHost: ({ activeKey }: { activeKey: string | null }) =>
    activeKey ? <div data-testid="capability-panel" data-key={activeKey} /> : null,
}));
vi.mock("../../../features/capabilities/ChatLauncherRail", () => ({
  ChatLauncherRail: ({
    launchers,
    footerLaunchers,
  }: {
    launchers: CapturedLauncher[];
    footerLaunchers: CapturedLauncher[];
  }) => {
    rail.launchers = launchers;
    rail.footerLaunchers = footerLaunchers;
    return null;
  },
}));
vi.mock("../../../features/capabilities/ComposerControlSlot", () => ({ ComposerControlSlot: () => null }));
vi.mock("../../../features/capabilities/ComposerOptionChips", () => ({
  COMPOSER_CHIP_WIDGETS: new Set<string>(),
  ComposerOptionChips: () => null,
}));
import ChatPage from "./ManagedChatPage";

function ManagedChatPage({ path = "/" }: { path?: string } = {}) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <ChatPage teamId="team-1" agentInstanceId="agent-1" />
    </MemoryRouter>
  );
}

const PANEL_KEY = "writable_document:writable_document_pane";
// The page reads the last turn (auto-scroll, outline rail), so a stand-in has
// to carry the fields it looks at, not just an id.
const renderedTurn = { id: "m1", role: "assistant", text: "hello", isStreaming: false, traceMessages: [] };
const OTHER_PANEL_KEY = "ppt_filler:ppt_preview_pane";

describe("ManagedChatPage chat-input policy wiring", () => {
  it("passes the runtime policy to both the composer and active HITL prompt", () => {
    const noop = () => undefined;
    chatValue = {
      agentDisplayName: "Agent",
      attachments: [],
      attachmentsUploading: false,
      capabilityIds: [],
      chatControls: [],
      commitTitle: noop,
      deletePersistedAttachment: noop,
      handleAbort: noop,
      handleAddAttachments: noop,
      handleHitlAnswer: noop,
      handleSend: noop,
      hitlFreeText: "complete HITL draft",
      input: "six!!",
      inputCharacterCount: 6,
      inputTooLong: true,
      isHydratingAttachments: false,
      isLoadingHistory: false,
      maxChatInputChars: 5,
      messages: [],
      pendingHitl: { session_id: "session-1", exchange_id: "exchange-1", payload: { free_text: true } },
      persistedAttachments: [],
      pendingAttachmentCleanup: [],
      ragScope: "all",
      reasoning: false,
      removeAttachment: noop,
      searchPolicy: "hybrid",
      selectedDocumentUids: [],
      selectedLibraryIds: [],
      sessionId: "session-1",
      sessionTitle: "Chat",
      setHitlFreeText: noop,
      setInput: noop,
      setRagScope: noop,
      setReasoning: noop,
      setSearchPolicy: noop,
      setSelectedDocumentUids: noop,
      setSelectedLibraryIds: noop,
      threadMessages: [],
      waitResponse: false,
    };

    const html = renderToStaticMarkup(<ManagedChatPage />);

    expect(html).toContain('data-testid="composer"');
    expect(html).toContain('data-send-disabled="true"');
    expect(html).toContain('data-character-count="6"');
    expect(html.match(/data-character-limit="5"/g)).toHaveLength(2);
    expect(html).toContain('data-testid="thread"');
    expect(html).toContain('data-hitl-draft="complete HITL draft"');
    expect(html).toContain('data-has-hitl-change-handler="true"');

    chatValue.pendingHitl = {
      session_id: "session-1",
      exchange_id: "exchange-1",
      payload: { stage: "agent_question", free_text: true },
    };
    const pendingQuestionHtml = renderToStaticMarkup(<ManagedChatPage />);
    expect(pendingQuestionHtml).toContain('data-composer-disabled="true"');
  });
});

const baseChatValue = (messages: Record<string, unknown>[]) => {
  const noop = () => undefined;
  return {
    agentDisplayName: "Agent",
    attachments: [],
    attachmentsUploading: false,
    capabilityIds: [],
    chatControls: [],
    commitTitle: noop,
    deletePersistedAttachment: noop,
    handleAbort: noop,
    handleAddAttachments: noop,
    handleHitlAnswer: noop,
    handleSend: noop,
    hitlFreeText: "",
    input: "",
    inputCharacterCount: 0,
    inputTooLong: false,
    isHistorySettled: true,
    isHydratingAttachments: false,
    isLoadingHistory: false,
    messages,
    pendingHitl: null,
    persistedAttachments: [],
    pendingAttachmentCleanup: [],
    ragScope: "all",
    reasoning: false,
    removeAttachment: noop,
    searchPolicy: "hybrid",
    selectedDocumentUids: [],
    selectedLibraryIds: [],
    sessionId: "session-1",
    sessionTitle: "Chat",
    setHitlFreeText: noop,
    setInput: noop,
    setRagScope: noop,
    setReasoning: noop,
    setSearchPolicy: noop,
    setSelectedDocumentUids: noop,
    setSelectedLibraryIds: noop,
    threadMessages: [renderedTurn],
    waitResponse: false,
  };
};

it("waits for history revalidation before targeting a search match from the cache", () => {
  const saved: ChatMessage = {
    session_id: "session-1",
    exchange_id: "exchange",
    rank: 0,
    timestamp: "2026-12-11T09:44:00Z",
    role: "user",
    channel: "final",
    parts: [{ type: "text", text: "Planning" }],
  };
  chatValue = { ...baseChatValue([saved]), isHistorySettled: false };
  const page = <ManagedChatPage path="/?session=session-1&message=0" />;
  expect(renderToStaticMarkup(page)).not.toContain("data-search-rank");

  chatValue = {
    ...baseChatValue([saved, { ...saved, rank: 1, parts: [{ type: "text", text: "Newer message" }] }]),
    isHistorySettled: true,
  };
  expect(renderToStaticMarkup(page)).toContain('data-search-rank="0"');
});

it("keeps the recorded total and shows one input with cache and one output when they reconcile", () => {
  const replies = [
    { context: 100, input: 300, output: 10 },
    { context: 150, input: 500, output: 20, cacheRead: 350 },
    { context: 165, input: 800, output: 20, cacheRead: 600 },
  ].map<ChatMessage>(({ context, input, output, cacheRead }, rank) => ({
    session_id: "session-1",
    exchange_id: `exchange-${rank}`,
    rank,
    timestamp: "2026-12-17T14:00:00Z",
    role: "assistant",
    channel: "final",
    parts: [{ type: "text", text: "Reply" }],
    metadata: {
      context_tokens: context,
      token_usage: {
        input_tokens: input,
        output_tokens: output,
        total_tokens: input + output,
        cache_read_tokens: cacheRead,
      },
    },
  }));
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const showReplies = (messages: ChatMessage[]) => {
    chatValue = { ...baseChatValue(messages), threadMessages: toThreadMessages(messages, false) };
    act(() => root.render(<ManagedChatPage />));
  };
  const counter = (total: number) =>
    [...container.querySelectorAll('span[tabindex="0"]')].find(
      (span) => span.textContent === `chatbot.conversationTokenUsage.total:${total}`,
    );
  const tooltip = () => document.querySelector('[role="tooltip"]')?.textContent;
  try {
    showReplies(replies.slice(0, 1));
    act(() => counter(310)?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(tooltip()).toContain("chatbot.conversationTokenUsage.input:300");
    expect(tooltip()).toContain("chatbot.conversationTokenUsage.output:10");
    expect(tooltip()).not.toContain("chatbot.conversationTokenUsage.inputWithCache");

    showReplies(replies);
    expect(counter(1650)).toBeDefined();
    expect(tooltip()).toContain("chatbot.conversationTokenUsage.inputWithCache:1600/950");
    expect(tooltip()).toContain("chatbot.conversationTokenUsage.output:50");
    expect(tooltip()).not.toContain("chatbot.conversationTokenUsage.input:");

    showReplies([
      ...replies,
      {
        ...replies[2],
        exchange_id: "exchange-3",
        rank: 3,
        metadata: { token_usage: { total_tokens: 125 } },
      },
    ]);
    expect(counter(1775)).toBeDefined();
    expect(tooltip()).toContain("chatbot.conversationTokenUsage.breakdownUnavailable");
    expect(tooltip()).not.toContain("chatbot.conversationTokenUsage.inputWithCache");
    expect(tooltip()).not.toContain("chatbot.conversationTokenUsage.output:");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

describe("ManagedChatPage conversation files", () => {
  it("uses ingested attachments for the folder badge and drawer", () => {
    const draft = { attachmentId: "draft", name: "draft.pdf", summaryMd: "Preview" };
    chatValue = { ...baseChatValue([]), persistedAttachments: [draft] };

    renderToStaticMarkup(<ManagedChatPage />);

    expect(rail.launchers.find((launcher) => launcher.key === "attachments")?.badgeCount).toBe(1);
    expect(attachmentDrawer.attachments).toEqual([draft]);
  });

  it("names a direct document read using the attachment's ingested document UID", () => {
    const user: ChatMessage = {
      session_id: "session-1",
      exchange_id: "exchange-1",
      rank: 0,
      timestamp: "2026-12-14T08:30:00Z",
      role: "user",
      channel: "final",
      parts: [{ type: "text", text: "Read the attachment" }],
      metadata: { extras: { attachments: [{ attachment_id: "upload-id", name: "Service charter.pdf" }] } },
    };
    const read: ChatMessage = {
      ...user,
      rank: 1,
      role: "assistant",
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "read", name: "read_document", args: { document_uid: "ingested-doc" } }],
      metadata: {},
    };
    const messages = [user, read];
    chatValue = {
      ...baseChatValue(messages),
      persistedAttachments: [{ attachmentId: "upload-id", documentUid: "ingested-doc", name: "Service charter.pdf" }],
      threadMessages: toThreadMessages(messages, true),
      waitResponse: true,
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() => root.render(<ManagedChatPage />));
      const toggle = container.querySelector<HTMLButtonElement>('button[data-tour="chat-trace"]');
      expect(toggle?.getAttribute("aria-expanded")).toBe("false");
      act(() => toggle!.click());
      const row = container.querySelector('[data-trace-entry-key="tool:read"]');
      expect(row?.getAttribute("aria-label")).toContain(
        "rework.chatTrace.toolLabels.capabilities.documents.read_document: Service charter.pdf",
      );
      expect(row?.textContent).toContain("Service charter.pdf");
      expect(container.innerHTML).not.toContain("ingested-doc");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});

describe("ManagedChatPage conversation title", () => {
  it.each([
    { action: "Enter", draft: "Meeting notes", saved: "Meeting notes" },
    { action: "Escape", draft: "Discard this edit", saved: null },
    { action: "blur", draft: "Meeting notes", saved: "Meeting notes" },
    { action: "Enter", draft: "   ", saved: null },
    { action: "blur", title: "Project\nnotes", draft: null, saved: null },
    { action: "blur", updatedTitle: "Generated notes", draft: null, saved: null },
    { action: "Enter", updatedTitle: "Generated notes", draft: "My notes", saved: "My notes" },
  ])(
    "edits the highlighted title in place on $action with draft '$draft'",
    ({ action, title, updatedTitle, draft, saved }) => {
      const commitTitle = vi.fn();
      chatValue = { ...baseChatValue([]), sessionTitle: title ?? "Project notes", commitTitle };
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        act(() => root.render(<ManagedChatPage />));
        const title = container.querySelector<HTMLButtonElement>('button[data-tour="chat-title"]')!;
        expect(title.textContent).toBe("Project notes");

        act(() => title.click());
        const input = container.querySelector<HTMLInputElement>('input[data-tour="chat-title-editor"]')!;
        expect(input.value).toBe("Project notes");
        expect(document.activeElement).toBe(input);
        expect(input.selectionStart).toBe(0);

        const newConversation = container.querySelector<HTMLButtonElement>(
          'button[data-tour="chat-new-conversation"]',
        )!;
        if (draft !== null) {
          act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, draft);
            input.dispatchEvent(new Event("input", { bubbles: true }));
          });
        }
        if (updatedTitle) {
          chatValue = { ...chatValue, sessionTitle: updatedTitle };
          act(() => root.render(<ManagedChatPage />));
          expect(input.value).toBe(draft ?? updatedTitle);
        }
        act(() => {
          if (action === "blur") newConversation.focus();
          else input.dispatchEvent(new KeyboardEvent("keydown", { key: action, bubbles: true, cancelable: true }));
        });

        expect(commitTitle.mock.calls).toEqual(saved === null ? [] : [[saved]]);
        expect(container.querySelector('[data-tour="chat-title-editor"]')).toBeNull();
        const restoredTitle = container.querySelector<HTMLButtonElement>('button[data-tour="chat-title"]')!;
        expect(document.activeElement).toBe(action === "blur" ? newConversation : restoredTitle);
        expect(restoredTitle.hasAttribute("data-title-saved")).toBe(action === "Enter");
        act(() => newConversation.focus());
        expect(restoredTitle.hasAttribute("data-title-saved")).toBe(false);
      } finally {
        act(() => root.unmount());
        container.remove();
      }
    },
  );
});

describe("ManagedChatPage agent todo panel", () => {
  const todoCall = (todos: Record<string, unknown>[]) => ({
    session_id: "session-1",
    exchange_id: "exchange-1",
    rank: 1,
    timestamp: "2026-09-17T00:00:00.000Z",
    role: "assistant",
    channel: "tool_call",
    parts: [{ type: "tool_call", call_id: "todo-1", name: "write_todos", args: { todos } }],
  });

  it("mounts the latest live or restored snapshot between the thread and composer", () => {
    chatValue = baseChatValue([
      todoCall([{ content: "First plan", status: "pending" }]),
      { ...todoCall([{ content: "Current plan", status: "in_progress" }]), rank: 2 },
    ]);

    const html = renderToStaticMarkup(<ManagedChatPage />);
    expect(html).toContain('data-testid="agent-todo-panel"');
    expect(html).toContain("Current plan");
    expect(html).not.toContain("First plan");
    expect(html.indexOf('data-testid="thread"')).toBeLessThan(html.indexOf('data-testid="agent-todo-panel"'));
    expect(html.indexOf('data-testid="agent-todo-panel"')).toBeLessThan(html.indexOf('data-testid="composer"'));
  });

  it("removes the panel when the final answer settles its only remaining task", () => {
    chatValue = baseChatValue([
      todoCall([{ content: "Current plan", status: "in_progress" }]),
      {
        session_id: "session-1",
        exchange_id: "exchange-1",
        rank: 2,
        timestamp: "2026-09-17T00:00:01.000Z",
        role: "assistant",
        channel: "final",
        parts: [{ type: "text", text: "Done" }],
      },
    ]);

    const html = renderToStaticMarkup(<ManagedChatPage />);
    expect(html).not.toContain('data-testid="agent-todo-panel"');
    expect(html).toContain("rework.agentTodoPanel.announcementComplete");
  });

  it("removes the panel when the streamed final retains an earlier array slot", () => {
    chatValue = baseChatValue([
      {
        session_id: "session-1",
        exchange_id: "exchange-1",
        rank: 0,
        timestamp: "2026-09-17T00:00:01.000Z",
        role: "assistant",
        channel: "final",
        parts: [{ type: "text", text: "Done" }],
      },
      todoCall([{ content: "Current plan", status: "in_progress" }]),
    ]);

    const html = renderToStaticMarkup(<ManagedChatPage />);
    expect(html).not.toContain('data-testid="agent-todo-panel"');
    expect(html).toContain("rework.agentTodoPanel.announcementComplete");
  });

  it("does not mount a panel for an explicit empty snapshot", () => {
    chatValue = baseChatValue([todoCall([])]);

    const html = renderToStaticMarkup(<ManagedChatPage />);
    expect(html).not.toContain('data-testid="agent-todo-panel"');
    expect(html).toContain("rework.agentTodoPanel.announcementComplete");
  });
});

describe("ManagedChatPage deleted agent", () => {
  it("labels the preserved name, freezes the thread and disables the composer without a redundant banner", () => {
    chatValue = {
      ...baseChatValue([]),
      executionDisabled: true,
      isReadOnly: true,
      agentDisplayName: "Preserved assistant",
      isHistorySettled: true,
    };
    const html = renderToStaticMarkup(<ManagedChatPage />);
    expect(html).toContain("Preserved assistant");
    expect(html).toContain('data-agent-deleted="true"');
    expect(html).toContain('data-placeholder="chatbot.readOnlyComposerPlaceholder"');
    expect(html).toContain('data-description="chatbot.deletedAgentTooltip"');
    const rendered = document.createElement("div");
    rendered.innerHTML = html;
    const deletedAgent = rendered.querySelector('[data-agent-deleted="true"]');
    expect(deletedAgent?.textContent).toContain("chatbot.deletedAgentSuffix");
    // The suffix sits beside the chip, out of the truncating label.
    const chipLabel = deletedAgent?.querySelector('[title="Preserved assistant"]');
    expect(chipLabel?.textContent).toBe("Preserved assistant");
    expect(rendered.textContent).not.toContain("chatbot.deletedAgentTooltip");
    expect(html).toContain('data-composer-disabled="true"');
    expect(html).toContain('data-send-disabled="true"');
    expect(html).toContain('data-readonly="true"');
    expect(html).not.toContain('aria-label="chatbot.newConversation"');
  });
  it("shows history failure without labeling a live agent as deleted", () => {
    chatValue = { ...baseChatValue([]), historyUnavailable: true, isReadOnly: false, isHistorySettled: true };
    const html = renderToStaticMarkup(<ManagedChatPage />);
    expect(html).toContain("chatbot.historyUnavailable");
    expect(html).not.toContain("chatbot.deletedAgentTooltip");
  });
});

describe("ManagedChatPage unavailable conversation", () => {
  it("recovers from a 404 with auto-scroll on the same conversation region", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const startNewConversation = vi.fn(() => {
      chatValue = { ...baseChatValue([]), threadMessages: [], sessionId: null, sessionTitle: null };
      root.render(<ManagedChatPage />);
    });
    chatValue = {
      ...baseChatValue([]),
      sessionTitle: "Previously loaded title",
      sessionNotFound: true,
      historyUnavailable: true,
      executionDisabled: true,
      canStartNewConversation: false,
      startNewConversation,
    };
    const regionSelector = '[role="region"][aria-label="chatbot.conversationAriaLabel"]';
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    try {
      act(() => root.render(<ManagedChatPage />));
      expect(container.textContent).toContain("chatbot.sessionNotFound");
      expect(container.textContent).not.toContain("chatbot.historyUnavailable");
      expect(container.textContent).not.toContain("chatbot.startNewConversation");
      expect(container.textContent).not.toContain("Previously loaded title");
      expect(container.querySelector('[data-testid="thread"]')).toBeNull();
      expect(container.querySelector('[data-testid="composer"]')).toBeNull();
      expect(container.querySelector('button[aria-label="chatbot.hideNavPanel"]')).not.toBeNull();
      const region = container.querySelector<HTMLDivElement>(regionSelector)!;
      expect(region).not.toBeNull();
      expect(observe).toHaveBeenCalledWith(region, { childList: true });

      chatValue = { ...chatValue, canStartNewConversation: true };
      act(() => root.render(<ManagedChatPage />));
      const start = Array.from(container.querySelectorAll("button")).find((button) =>
        button.textContent?.includes("chatbot.startNewConversation"),
      );
      expect(start).toBeDefined();
      act(() => start!.click());
      expect(startNewConversation).toHaveBeenCalledOnce();
      expect(container.textContent).not.toContain("chatbot.sessionNotFound");
      expect(container.querySelector('[data-testid="composer"]')).not.toBeNull();
      expect(container.querySelector(regionSelector)).toBe(region);

      Object.defineProperty(region, "scrollHeight", { value: 480 });
      chatValue = { ...baseChatValue([]), sessionId: "fresh-session", threadMessages: [renderedTurn] };
      act(() => root.render(<ManagedChatPage />));
      expect(region.querySelector('[data-testid="thread"]')).not.toBeNull();
      expect(region.scrollTop).toBe(region.scrollHeight);
    } finally {
      act(() => root.unmount());
      observe.mockRestore();
    }
  });

  it("keeps the retry notice after a temporary session lookup failure", () => {
    chatValue = { ...baseChatValue([]), sessionUnavailable: true, executionDisabled: true };
    const html = renderToStaticMarkup(<ManagedChatPage />);
    expect(html).toContain("chatbot.historyUnavailable");
    expect(html).not.toContain("chatbot.sessionNotFound");
    expect(html).not.toContain("chatbot.startNewConversation");
  });
});

const deleteSession = vi.fn();

describe("ManagedChatPage new conversation action", () => {
  it("updates the composer's context ring after compaction, a new reply and a model change", async () => {
    const handleSend = vi.fn();
    const markContextCompacted = vi.fn();
    const oldUsage = { used_tokens: 3000, input_budget_tokens: 6000, outcome: "measured" };
    let finishMeasurement!: (value: typeof oldUsage) => void;
    const pendingMeasurement = new Promise<typeof oldUsage>((resolve) => {
      finishMeasurement = resolve;
    });
    const usage = vi
      .fn()
      .mockResolvedValueOnce(oldUsage)
      .mockReturnValueOnce(pendingMeasurement)
      .mockResolvedValueOnce({
        used_tokens: 900,
        input_budget_tokens: 6000,
        outcome: "compacted",
        compaction_after_rank: 12,
      })
      .mockResolvedValueOnce({ used_tokens: 1500, input_budget_tokens: 6000, outcome: "measured" })
      .mockResolvedValueOnce({ used_tokens: 1500, input_budget_tokens: 12000, outcome: "measured" });
    chatValue = {
      ...baseChatValue([]),
      input: "/compact",
      handleSend,
      chatProfileId: null,
      conversationContext: usage,
      markContextCompacted,
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const meter = () => container.querySelector('[data-testid="composer"] [role="meter"]');
    try {
      await act(async () => root.render(<ManagedChatPage />));
      expect(meter()?.getAttribute("aria-valuetext")).toBe("3 k / 6 k (50% remaining)");
      act(() => meter()?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
      const tooltip = document.querySelector('[role="tooltip"]');
      expect(tooltip?.querySelector("strong")?.textContent).toBe("chatbot.contextUsage.label");
      expect(tooltip?.textContent).toContain("3 k / 6 k (50% remaining)");
      expect(tooltip?.textContent).toContain("chatbot.contextUsage.hint");

      act(() => window.dispatchEvent(new Event("focus")));
      const previousMeasurement: AbortSignal = usage.mock.lastCall?.[3];
      await act(async () => composerKeys.send?.());
      expect(previousMeasurement.aborted).toBe(true);
      await act(async () => finishMeasurement(oldUsage));
      expect(usage).toHaveBeenCalledWith("session-1", null, true, expect.any(AbortSignal));
      expect(meter()?.getAttribute("aria-valuenow")).toBe("15");
      expect(meter()?.getAttribute("aria-valuetext")).toBe("0.9 k / 6 k (85% remaining)");
      expect(markContextCompacted).toHaveBeenCalledWith(12);
      expect(handleSend).not.toHaveBeenCalled();

      await act(async () => {
        chatValue = { ...chatValue, threadMessages: [{ ...renderedTurn, id: "another-reply" }] };
        root.render(<ManagedChatPage />);
      });
      expect(meter()?.getAttribute("aria-valuenow")).toBe("25");

      await act(async () => {
        chatValue = { ...chatValue, chatProfileId: "larger" };
        root.render(<ManagedChatPage />);
      });
      expect(usage).toHaveBeenLastCalledWith("session-1", "larger", false, expect.any(AbortSignal));
      expect(meter()?.getAttribute("aria-valuetext")).toBe("1.5 k / 12 k (87.5% remaining)");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it.each([false, true])("keeps the compaction receipt scoped to its session (reopened: %s)", async (reopen) => {
    const result = { used_tokens: 900, input_budget_tokens: 6000, outcome: "compacted", compaction_after_rank: 1 };
    const markContextCompacted = vi.fn();
    let finish!: (value: typeof result) => void;
    const pending = new Promise<typeof result>((resolve) => {
      finish = resolve;
    });
    const usage = vi.fn(async (sid: string, _profile: string | null, compact: boolean) =>
      compact
        ? pending
        : sid === "session-1"
          ? { used_tokens: 3000, input_budget_tokens: 6000 }
          : { used_tokens: 2400, input_budget_tokens: 6000 },
    );
    chatValue = {
      ...baseChatValue([]),
      input: "/compact",
      chatProfileId: null,
      conversationContext: usage,
      markContextCompacted,
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    const composer = () => container.querySelector('[data-testid="composer"]');
    try {
      await act(async () => root.render(<ManagedChatPage />));
      await act(async () => composerKeys.send?.());
      expect(composer()?.getAttribute("data-composer-disabled")).toBe("true");

      await act(async () => {
        chatValue = { ...chatValue, sessionId: "session-2", input: "" };
        root.render(<ManagedChatPage />);
      });
      expect(composer()?.getAttribute("data-composer-disabled")).toBe("false");
      expect(composer()?.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("40");
      if (reopen) {
        await act(async () => {
          chatValue = { ...chatValue, sessionId: "session-1", chatProfileId: "new-model" };
          root.render(<ManagedChatPage />);
        });
      }
      await act(async () => finish(result));
      if (reopen) expect(markContextCompacted).toHaveBeenCalledWith(1);
      else expect(markContextCompacted).not.toHaveBeenCalled();
      expect(composer()?.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe(reopen ? "50" : "40");
    } finally {
      act(() => root.unmount());
    }
  });

  it("applies the send restrictions to menu actions and queues a selected fork during streaming", () => {
    forkLatest.mockClear();
    const setInput = vi.fn();
    const handleSend = vi.fn();
    chatValue = { ...baseChatValue([]), input: "/fo", waitResponse: true, setInput, handleSend };
    const root = createRoot(document.createElement("div"));
    const select = () =>
      act(() => {
        composerKeys.trigger!.onKeyDown({
          key: "Enter",
          shiftKey: false,
          nativeEvent: { isComposing: false },
          preventDefault: vi.fn(),
        });
      });
    try {
      tour.active = true;
      act(() => root.render(<ManagedChatPage />));
      act(() => {
        composerKeys.trigger!.onFocusChange(true);
        composerKeys.trigger!.onQueryChange("fo", { start: 0, end: 3 });
      });
      select();
      expect(forkLatest).not.toHaveBeenCalled();
      expect(setInput).not.toHaveBeenCalled();
      tour.active = false;
      act(() => root.render(<ManagedChatPage />));
      select();
      expect(forkLatest).toHaveBeenCalledOnce();
      expect(setInput).toHaveBeenCalledWith("");
      expect(handleSend).not.toHaveBeenCalled();
    } finally {
      tour.active = false;
      act(() => root.unmount());
    }
  });

  it.each([true, false])("handles /fork locally even when streaming is %s", (waitResponse) => {
    const handleSend = vi.fn();
    const startNewConversation = vi.fn();
    const setInput = vi.fn();
    forkLatest.mockClear();
    chatValue = { ...baseChatValue([]), input: "/fork", waitResponse, handleSend, startNewConversation, setInput };
    const root = createRoot(document.createElement("div"));
    try {
      act(() => root.render(<ManagedChatPage />));
      act(() => composerKeys.send?.());
      expect(forkLatest).toHaveBeenCalledOnce();
      expect(setInput).toHaveBeenCalledWith("");
      expect(handleSend).not.toHaveBeenCalled();
      expect(startNewConversation).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
    }
  });

  it("keeps the queued fork silent, then blocks the chat from reservation through preparation", () => {
    chatValue = { ...baseChatValue([]), waitResponse: true };
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<ManagedChatPage />));
      const composer = () => container.querySelector('[data-testid="composer"]')!;
      const before = composer().textContent;
      forkState.queued = true;
      act(() => root.render(<ManagedChatPage />));
      expect(composer().textContent).toBe(before);
      expect(composer().querySelector('[role="status"]')).toBeNull();
      expect(composer().getAttribute("data-composer-disabled")).toBe("true");
      forkState.queued = false;
      forkState.busy = true;
      chatValue.waitResponse = false;
      act(() => root.render(<ManagedChatPage />));
      const expectPreparing = () => {
        expect(container.querySelector('[role="region"] [role="status"]')?.textContent).toBe("chatbot.fork.preparing");
        expect(container.querySelector('[role="region"] svg')).not.toBeNull();
        expect(container.querySelector('[data-testid="thread"]')).toBeNull();
        expect(container.querySelector('[data-tour="chat-title"]:disabled')).not.toBeNull();
        expect(composer().getAttribute("data-composer-disabled")).toBe("true");
        expect(composer().closest("[inert]")).not.toBeNull();
        expect(container.querySelector('button[aria-label="chatbot.newConversation"]')).toBeNull();
      };
      expectPreparing();
      forkState.busy = false;
      chatValue = { ...baseChatValue([]), sessionId: "fork-1", executionDisabled: true, threadMessages: [] };
      act(() => root.render(<ManagedChatPage />));
      expectPreparing();
      chatValue.sessionData = { fork_status: "preparing" };
      act(() => root.render(<ManagedChatPage />));
      expectPreparing();
      chatValue.sessionData = { fork_status: "failed", fork_retryable: true };
      act(() => root.render(<ManagedChatPage />));
      expect(container.textContent).toContain("chatbot.fork.retry");
      expect(container.textContent).not.toContain("chatbot.fork.preparing");
      chatValue.sessionData = { fork_status: "ready" };
      chatValue.isHistorySettled = false;
      act(() => root.render(<ManagedChatPage />));
      expectPreparing();
      chatValue = {
        ...baseChatValue([]),
        sessionId: "fork-1",
        sessionData: { fork_status: "ready" },
        isHydratingAttachments: true,
        hasAttachmentInventory: false,
      };
      act(() => root.render(<ManagedChatPage />));
      expectPreparing();
      chatValue.isHydratingAttachments = false;
      chatValue.hasAttachmentInventory = true;
      act(() => root.render(<ManagedChatPage />));
      expect(container.textContent).not.toContain("chatbot.fork.preparing");
      expect(composer().getAttribute("data-composer-disabled")).toBe("false");
    } finally {
      forkState.queued = false;
      forkState.busy = false;
      act(() => root.unmount());
    }
  });

  it("shows a branch lookup error instead of leaving the preparation spinner running", () => {
    chatValue = { ...baseChatValue([]), sessionId: "fork-1", sessionUnavailable: true, executionDisabled: true };
    const html = renderToStaticMarkup(<ManagedChatPage />);
    expect(html).toContain("chatbot.historyUnavailable");
    expect(html).not.toContain("chatbot.fork.preparing");
  });

  it.each(["new", "clear"])("starts fresh on /%s and only deletes after confirmation", async (action) => {
    const startNewConversation = vi.fn();
    const handleSend = vi.fn();
    deleteSession.mockClear().mockReturnValue({ unwrap: () => Promise.resolve() });
    chatValue = { ...baseChatValue([]), input: "/" + action, startNewConversation, handleSend };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const previous = window.location.href;
    try {
      window.history.replaceState(null, "", "?session=session-1");
      act(() => root.render(<ManagedChatPage />));
      act(() => composerKeys.send?.());
      expect(deleteSession).not.toHaveBeenCalled();
      if (action === "clear") {
        expect(startNewConversation).not.toHaveBeenCalled();
        const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
          (button) => button.textContent === "resetConfirm",
        );
        await act(async () => confirm!.click());
        expect(deleteSession).toHaveBeenCalledWith({
          teamId: "team-1",
          sessionId: "session-1",
          keepSharedDiagnostics: false,
          expectedTraceGrantId: "unshared",
        });
      }
      expect(startNewConversation).toHaveBeenCalledOnce();
      expect(handleSend).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", previous);
      act(() => root.unmount());
      container.remove();
    }
  });
  it("keeps the header on a bound session whose history came back empty", () => {
    chatValue = { ...baseChatValue([]), threadMessages: [], startNewConversation: vi.fn() };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(<ManagedChatPage />);
    });
    expect(container.querySelector('[class*="topBar"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="chatbot.newConversation"]')).not.toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("starts an empty chat that names the same agent and hides the action there", () => {
    const startNewConversation = vi.fn();
    chatValue = { ...baseChatValue([]), startNewConversation };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(<ManagedChatPage />);
    });
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="chatbot.newConversation"]');
    expect(button).not.toBeNull();
    expect(container.textContent).toContain("Agent");

    act(() => {
      button?.click();
    });
    expect(startNewConversation).toHaveBeenCalledOnce();

    chatValue = {
      ...chatValue,
      agentInstance: { display_name: "Contract Reviewer", role: "Reviews supplier contracts" },
      sessionId: null,
      sessionTitle: null,
      threadMessages: [],
    };
    act(() => {
      root.render(<ManagedChatPage />);
    });
    expect(container.textContent).toContain("Contract Reviewer");
    expect(container.textContent).toContain("Reviews supplier contracts");
    expect(container.querySelector('[class*="topBarAgentName"]')).toBeNull();
    expect(container.querySelector('button[aria-label="chatbot.hideNavPanel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="composer"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="chatbot.newConversation"]')).toBeNull();
    expect(container.querySelector("[data-chat-welcome-agent-description]")).toBeNull();

    chatValue = {
      ...chatValue,
      agentInstance: {
        display_name: "Contract Reviewer",
        role: "Reviews supplier contracts",
        description: "Attach the contract as a PDF before asking.",
      },
    };
    act(() => {
      root.render(<ManagedChatPage />);
    });
    const description = container.querySelector("[data-chat-welcome-agent-description]");
    expect(description?.textContent).toBe("Attach the contract as a PDF before asking.");
    expect(description?.parentElement).toBe(container.querySelector("[data-chat-welcome-agent]"));
    expect(container.querySelector("[data-chat-welcome-agent] button[aria-expanded]")).toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});

// A capability can ask for its own panel back (the document card's opener, a
// live agent write). That path bypasses the page's open/close handler, so
// without recording here a panel the user then left open would not be restored
// on re-entry — the record would only ever reflect openings they clicked.
const memoryStorage = (): Storage => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
};

describe("ManagedChatPage capability panel memory", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    openRequest.requestId = 0;
    openRequest.key = null;
    chatValue = {
      ...chatValue,
      capabilityIds: ["writable_document", "ppt_filler"],
      sessionId: "session-1",
      isHistorySettled: true,
    };
  });

  const mount = () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ManagedChatPage />);
    });
  };

  const rerender = () =>
    act(() => {
      root.render(<ManagedChatPage />);
    });

  const openPanel = (key: string) => {
    openRequest.requestId += 1;
    openRequest.key = key;
    rerender();
  };

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it("records the panel as open when a capability asks for it to be opened", async () => {
    const { wasPanelOpen } = await import("../../../features/capabilities/capabilityPanelMemory");
    mount();

    expect(wasPanelOpen("session-1", PANEL_KEY)).toBe(false);

    openPanel(PANEL_KEY);

    expect(wasPanelOpen("session-1", PANEL_KEY)).toBe(true);
  });

  it("retires the panel it replaces — only one drawer is open, so only one can be remembered", async () => {
    const { wasPanelOpen } = await import("../../../features/capabilities/capabilityPanelMemory");
    mount();
    openPanel(PANEL_KEY);
    openPanel(OTHER_PANEL_KEY);

    expect(wasPanelOpen("session-1", OTHER_PANEL_KEY)).toBe(true);
    expect(wasPanelOpen("session-1", PANEL_KEY)).toBe(false);
  });

  // The page closes the drawer itself on a conversation switch. That close is
  // ours, not the user's, and it lands while the state still describes the
  // conversation being left — so it must touch neither side's record.
  it("leaves both conversations' records alone when the user switches between them", async () => {
    const { rememberPanelOpen, wasPanelOpen } = await import("../../../features/capabilities/capabilityPanelMemory");
    rememberPanelOpen("session-2", PANEL_KEY);
    mount();
    openPanel(PANEL_KEY);

    chatValue = { ...chatValue, sessionId: "session-2" };
    rerender();
    rerender();

    // The one being entered keeps the record that will restore its panel...
    expect(wasPanelOpen("session-2", PANEL_KEY)).toBe(true);
    // ...and the one being left keeps the panel it was left with.
    expect(wasPanelOpen("session-1", PANEL_KEY)).toBe(true);
  });

  // A panel opened on a blank chat, then the first send mints the session. The
  // drawer is deliberately kept across that bind, so what is open belongs to
  // the conversation just created — and has to be recorded under it.
  it("records a panel that was already open when the first send bound the session", async () => {
    const { wasPanelOpen } = await import("../../../features/capabilities/capabilityPanelMemory");
    chatValue = { ...chatValue, sessionId: null };
    mount();
    openPanel(PANEL_KEY);

    chatValue = { ...chatValue, sessionId: "session-1" };
    rerender();
    rerender();

    expect(wasPanelOpen("session-1", PANEL_KEY)).toBe(true);
  });

  it("records nothing for a conversation whose panel was never opened", async () => {
    const { wasPanelOpen } = await import("../../../features/capabilities/capabilityPanelMemory");
    mount();
    rerender();

    expect(wasPanelOpen("session-1", PANEL_KEY)).toBe(false);
  });
});

// Restoring a panel mounts an editor whose first render is one long synchronous
// task. On a conversation whose thread is still loading it lands on an empty
// column and delays the messages — which is what the user actually opened.
describe("ManagedChatPage restores a panel behind the conversation", () => {
  let container: HTMLDivElement;
  let root: Root;

  const mount = () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ManagedChatPage />);
    });
  };

  const rerender = () =>
    act(() => {
      root.render(<ManagedChatPage />);
    });

  const requestOpen = (key: string) => {
    openRequest.requestId += 1;
    openRequest.key = key;
    rerender();
  };

  const panelIsOpen = () => container.querySelector('[data-testid="capability-panel"]') !== null;

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    openRequest.requestId = 0;
    openRequest.key = null;
    chatValue = {
      ...chatValue,
      capabilityIds: ["writable_document"],
      sessionId: "session-1",
      threadMessages: [],
      isHistorySettled: false,
    };
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it("holds the restore while the thread is still loading, then applies it", () => {
    mount();
    requestOpen(PANEL_KEY);

    expect(panelIsOpen()).toBe(false);

    // The history lands: the thread renders, and the held request goes through.
    chatValue = { ...chatValue, threadMessages: [renderedTurn], isHistorySettled: true };
    rerender();

    expect(panelIsOpen()).toBe(true);
  });

  it("applies immediately once the conversation is on screen — a live write must not wait", () => {
    chatValue = { ...chatValue, threadMessages: [renderedTurn], isHistorySettled: true };
    mount();
    requestOpen(PANEL_KEY);

    expect(panelIsOpen()).toBe(true);
  });

  it("applies on an empty conversation once history has settled with nothing to show", () => {
    chatValue = { ...chatValue, isHistorySettled: true };
    mount();
    requestOpen(PANEL_KEY);

    expect(panelIsOpen()).toBe(true);
  });

  // Without the hold this could not happen: the request applied on the spot and
  // anything the user did afterwards simply won. Holding it opens a window in
  // which they can act, so the request has to yield to them rather than land a
  // second later on top of whatever they chose.
  it("drops a held request when the user opens another drawer while it waits", () => {
    mount();
    requestOpen(PANEL_KEY);

    act(() => {
      const promptLibrary = rail.launchers.find((l) => l.key === "prompt-library");
      expect(promptLibrary).toBeDefined();
      promptLibrary?.onOpen();
    });
    chatValue = { ...chatValue, threadMessages: [renderedTurn], isHistorySettled: true };
    rerender();

    expect(panelIsOpen()).toBe(false);
  });

  it.each([
    ["an admin", "team-1", true],
    ["a member of a shared team", "personal-team", false],
  ])(
    "offers %s full reasoning and owner sharing while preserving the raw debug permission",
    (_label, activeTeamId, showRaw) => {
      bootstrap.activeTeamId = activeTeamId;
      try {
        mount();
        expect(rail.footerLaunchers.map((l) => l.key)).toEqual(["full-reasoning", "debug"]);
        expect(container.querySelector('[data-testid="debug-drawer"]')?.getAttribute("data-show-raw")).toBe(
          String(showRaw),
        );
        expect(container.querySelector('[data-testid="debug-drawer"]')?.getAttribute("data-sharing")).toBe("true");
        // The glyph a reasoning row carries in the chain of thought.
        expect(rail.footerLaunchers[0]).toMatchObject({ icon: "neurology" });
      } finally {
        bootstrap.activeTeamId = "team-1";
      }
    },
  );

  it("drops a held request when the user leaves for another conversation", () => {
    mount();
    requestOpen(PANEL_KEY);

    chatValue = { ...chatValue, sessionId: "session-2" };
    rerender();
    chatValue = { ...chatValue, threadMessages: [renderedTurn], isHistorySettled: true };
    rerender();

    expect(panelIsOpen()).toBe(false);
  });
});

// Entering a conversation, its messages land a moment after the click. For that
// moment the page held no messages and nothing said a load was under way, so it
// rendered the welcome stage — "start a new conversation" flashing on the way
// into an existing one.
describe("ManagedChatPage — the welcome stage waits for the history to answer", () => {
  let container: HTMLDivElement;
  let root: Root;

  const show = () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ManagedChatPage />);
    });
  };

  const threadEl = () => container.querySelector('[data-testid="thread"]');
  const welcomeIsShown = () => threadEl() === null;

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    openRequest.requestId = 0;
    openRequest.key = null;
    chatValue = {
      ...chatValue,
      capabilityIds: [],
      pendingHitl: null,
      waitResponse: false,
      threadMessages: [],
      sessionId: "session-1",
      isHistorySettled: false,
    };
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it("shows the loading state, not the welcome, while the conversation is unresolved", () => {
    show();

    expect(welcomeIsShown()).toBe(false);
    expect(threadEl()?.getAttribute("data-loading")).toBe("true");
  });

  it("shows the welcome once the history has answered that there is nothing", () => {
    chatValue = { ...chatValue, isHistorySettled: true };
    show();

    expect(welcomeIsShown()).toBe(true);
  });

  it("stops loading as soon as the messages are there", () => {
    chatValue = { ...chatValue, threadMessages: [renderedTurn] };
    show();

    expect(threadEl()?.getAttribute("data-loading")).toBe("false");
  });

  // A chat with no session has no history to resolve — making it wait would put
  // a spinner in front of the one screen that is genuinely empty by nature.
  it("shows the welcome straight away on a conversation that has not been minted yet", () => {
    chatValue = { ...chatValue, sessionId: null, isHistorySettled: true };
    show();

    expect(welcomeIsShown()).toBe(true);
  });
});

// Focus used to fall out of the composer being RE-ENABLED after a history load,
// so it happened only when a load actually ran — a conversation served from the
// cache silently got none, and which conversations those are is arbitrary.
describe("ManagedChatPage — entering a conversation puts the cursor in the composer", () => {
  let container: HTMLDivElement;
  let root: Root;

  const show = () =>
    act(() => {
      root.render(<ManagedChatPage />);
    });

  const focusRequest = () => container.querySelector('[data-testid="composer"]')?.getAttribute("data-focus-request");

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    openRequest.requestId = 0;
    openRequest.key = null;
    chatValue = { ...chatValue, capabilityIds: [], sessionId: "session-1", isHistorySettled: true };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    show();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it("asks the composer to focus when the conversation changes", () => {
    const before = focusRequest();

    chatValue = { ...chatValue, sessionId: "session-2" };
    show();

    expect(focusRequest()).not.toBe(before);
  });

  it("does not ask again while the same conversation stays open", () => {
    chatValue = { ...chatValue, sessionId: "session-2" };
    show();
    const after = focusRequest();

    show();

    expect(focusRequest()).toBe(after);
  });
});

describe("ManagedChatPage — arrow keys recall sent messages", () => {
  let container: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it("puts the last sent line back in the composer, a command turn as typed", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    const setInput = vi.fn();
    chatValue = {
      ...chatValue,
      capabilityIds: [],
      sessionId: "session-1",
      isHistorySettled: true,
      input: "",
      setInput,
      waitResponse: false,
      isLoadingHistory: false,
      pendingHitl: null,
      threadMessages: [
        { id: "u1", role: "user", text: "Hello", isStreaming: false, traceMessages: [] },
        {
          id: "u2",
          role: "user",
          text: "Résume le document en :\n\nfocus on risks",
          isStreaming: false,
          traceMessages: [],
          command: { command: "summary", appended_text: "focus on risks", prompt_id: "p", prompt_name: "Résumé" },
        },
      ],
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ManagedChatPage />);
    });

    const preventDefault = vi.fn();
    let consumed = false;
    act(() => {
      consumed =
        composerKeys.recall?.({ key: "ArrowUp", preventDefault, nativeEvent: { isComposing: false } }) ?? false;
    });

    expect(consumed).toBe(true);
    expect(setInput).toHaveBeenCalledWith("/summary focus on risks");
  });
});

describe("ManagedChatPage — the model list follows admin changes made elsewhere", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    modelRead.refetch.mockClear();
    modelRead.fulfilledTimeStamp = Date.now() - 31_000;
    chatValue = { ...chatValue, sessionId: "session-1", isHistorySettled: true };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ManagedChatPage />);
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it("refetches the model list when the window regains focus", () => {
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(modelRead.refetch).toHaveBeenCalledTimes(1);
  });

  // Each read also asks the pod for its catalog: tab switching must not hammer it.
  it("skips a focus refetch when the last read is under 30 seconds old", () => {
    modelRead.fulfilledTimeStamp = Date.now() - 5_000;
    act(() => {
      root.render(<ManagedChatPage />);
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(modelRead.refetch).not.toHaveBeenCalled();
  });

  it("refetches the model list when another conversation opens, not on a plain re-render", () => {
    act(() => {
      root.render(<ManagedChatPage />);
    });
    expect(modelRead.refetch).not.toHaveBeenCalled();

    chatValue = { ...chatValue, sessionId: "session-2" };
    act(() => {
      root.render(<ManagedChatPage />);
    });

    expect(modelRead.refetch).toHaveBeenCalledTimes(1);
  });

  it("stops reading the model list once the conversation's agent is deleted", () => {
    expect(modelRead.options?.skip).toBeFalsy();

    chatValue = { ...chatValue, sessionId: "session-2", isReadOnly: true, executionDisabled: true };
    act(() => {
      root.render(<ManagedChatPage />);
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(modelRead.options?.skip).toBe(true);
    expect(modelRead.refetch).not.toHaveBeenCalled();
  });
});

describe("ManagedChatPage skill preview", () => {
  it.each([
    { origin: "user", child: false },
    { origin: "agent", child: false },
    { origin: "agent", child: true },
  ])("previews a $origin load from its trace row and toggles it closed (child: $child)", ({ origin, child }) => {
    const load: ChatMessage = {
      session_id: "session-1",
      exchange_id: "exchange-1",
      rank: 1,
      timestamp: "2026-10-07T10:00:00Z",
      role: "system",
      channel: "system_note",
      parts: [{ type: "text", text: "Loaded instructions" }],
      metadata: { extras: { skill_load: { name: "meeting-minutes", origin, load_id: "load", child } } },
    };
    chatValue = baseChatValue([load]);
    chatValue.threadMessages = [{ ...renderedTurn, traceMessages: [load] }];
    chatValue.input = "Keep my draft";
    const setInput = vi.fn();
    const handleSend = vi.fn();
    chatValue.setInput = setInput;
    chatValue.handleSend = handleSend;
    previewResult.currentData = {
      skill: { name: "meeting-minutes", description: "Prepare meeting minutes", argument_hint: "[notes]" },
      revision: "snapshot",
      content: "## Minutes\nRead **notes**.",
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() => root.render(<ManagedChatPage />));
      if (origin === "agent") {
        const toggle = container.querySelector<HTMLButtonElement>('button[data-tour="chat-trace"]');
        expect(toggle?.getAttribute("aria-expanded")).toBe("false");
        act(() => toggle!.click());
      }
      const skill = container.querySelector<HTMLButtonElement>('[aria-label="chatbot.skills.loaded: meeting-minutes"]');
      expect(skill?.type).toBe("button");
      act(() => skill!.click());
      expect(skillPreviewQuery).toHaveBeenLastCalledWith(
        { teamId: "team-1", agentInstanceId: "agent-1", skillName: "meeting-minutes" },
        { skip: false, refetchOnMountOrArgChange: true },
      );
      expect(container.querySelector('aside[data-open="true"]')?.textContent).toContain("Prepare meeting minutes");
      expect(container.querySelector("strong")?.textContent).toBe("notes");
      act(() => skill!.click());
      expect(container.textContent).not.toContain("Prepare meeting minutes");
      expect(setInput).not.toHaveBeenCalled();
      expect(handleSend).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
      previewResult.currentData = undefined;
    }
  });

  it("opens the exclusive right-hand panel without sending or changing the selected request", () => {
    chatValue = baseChatValue([]);
    chatValue.input = "/compare-options Keep this request";
    const setInput = vi.fn();
    const handleSend = vi.fn();
    chatValue.setInput = setInput;
    chatValue.handleSend = handleSend;
    previewResult.currentData = {
      skill: { name: "compare-options", description: "Compare alternatives", argument_hint: "[options]" },
      revision: "snapshot",
      content: "---\nname: compare-options\n---\n## Procedure\nRead **evidence**.",
    };
    previewResult.error = undefined;
    previewResult.isFetching = false;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() => root.render(<ManagedChatPage />));
      expect(skillPreviewQuery).toHaveBeenLastCalledWith(
        { teamId: "team-1", agentInstanceId: "agent-1", skillName: "" },
        { skip: true, refetchOnMountOrArgChange: true },
      );
      const skill = container.querySelector<HTMLButtonElement>('[aria-label="chatbot.skills.open"]');
      expect(skill).not.toBeNull();
      expect(skill?.title).toBe("compare-options: Compare");
      expect(container.querySelector('[data-testid="composer"]')?.getAttribute("data-placeholder")).toBe("[options]");
      act(() => skill!.click());
      expect(skillPreviewQuery).toHaveBeenLastCalledWith(
        { teamId: "team-1", agentInstanceId: "agent-1", skillName: "compare-options" },
        { skip: false, refetchOnMountOrArgChange: true },
      );
      expect(container.textContent).not.toContain("chatbot.skills.currentVersion");
      expect(container.querySelector('aside[data-open="true"]')?.getAttribute("data-title-size")).toBe("large");
      expect(container.textContent).toContain("Compare alternatives");
      expect(container.querySelector("strong")?.textContent).toBe("evidence");
      expect(container.textContent).not.toContain("name: compare-options");
      expect(setInput).not.toHaveBeenCalled();
      expect(handleSend).not.toHaveBeenCalled();
      act(() => skill!.click());
      expect(container.textContent).not.toContain("Compare alternatives");
      expect(skillPreviewQuery).toHaveBeenLastCalledWith(
        { teamId: "team-1", agentInstanceId: "agent-1", skillName: "" },
        { skip: true, refetchOnMountOrArgChange: true },
      );
      act(() => skill!.click());
      expect(container.textContent).toContain("Compare alternatives");
      act(() => rail.footerLaunchers.find((launcher) => launcher.key === "full-reasoning")!.onOpen());
      expect(container.textContent).not.toContain("Compare alternatives");
      chatValue.input = "/review ";
      act(() => root.render(<ManagedChatPage />));
      expect(container.querySelector('[data-testid="composer"]')?.getAttribute("data-placeholder")).toBe(
        "chatbot.skills.requestPlaceholder",
      );
      chatValue.input = "";
      act(() => root.render(<ManagedChatPage />));
      expect(container.querySelector('[data-testid="composer"]')?.getAttribute("data-placeholder")).toBe(
        "chatbot.composerPlaceholder",
      );
      expect(setInput).not.toHaveBeenCalled();
      expect(handleSend).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
      previewResult.currentData = undefined;
    }
  });
});

describe("ManagedChatPage historical HITL detail", () => {
  it.each(["unavailable", "unknown"] as const)("retains %s availability when opening the trace", (status) => {
    const common = { session_id: "session-1", exchange_id: "exchange-1", timestamp: "2026-11-04T10:00:00Z" };
    const messages: ChatMessage[] = [
      {
        ...common,
        rank: 1,
        role: "assistant",
        channel: "tool_call",
        parts: [{ type: "tool_call", call_id: "question", name: "ask_user", args: {} }],
      },
      {
        ...common,
        rank: 2,
        role: "system",
        channel: "hitl_request",
        parts: [
          {
            type: "hitl_request",
            question: "Choose",
            choices: [],
            stage: "agent_question",
            occurrence_id: "question",
            resume_status: status,
          },
        ],
      },
    ];
    chatValue = { ...baseChatValue(messages), threadMessages: toThreadMessages(messages, false) };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() => root.render(<ManagedChatPage />));
      const toggle = container.querySelector<HTMLButtonElement>('button[title="rework.chatTrace.show"]');
      if (toggle) act(() => toggle.click());
      const row = container.querySelector<HTMLElement>('[role="button"][data-trace-entry-key="tool:question"]');
      expect(row?.getAttribute("aria-label")).toContain("rework.chatTrace.toolLabels.platform.askUser");
      act(() => row!.click());
      expect(container.querySelector('[data-testid="trace-detail-status"]')?.textContent).toBe(status);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});

describe("ManagedChatPage skill reference preview", () => {
  it.each(["read_skill_file", "read_file"])(
    "opens stored file text from %s by keyboard, replaces the skill and toggles closed without changing the draft",
    (toolName) => {
      const common = { session_id: "session-1", exchange_id: "exchange-1", timestamp: "2026-10-07T10:00:00Z" };
      const call: ChatMessage = {
        ...common,
        rank: 1,
        role: "assistant",
        channel: "tool_call",
        parts: [
          {
            type: "tool_call",
            call_id: "ref",
            name: toolName,
            args:
              toolName === "read_file"
                ? { file_path: "/skills/compare-options/references/model.md", offset: 1, limit: 1 }
                : { name: "compare-options", path: "references/model.md" },
          },
        ],
      };
      const result: ChatMessage = {
        ...common,
        rank: 2,
        role: "tool",
        channel: "tool_result",
        parts: [{ type: "tool_result", call_id: "ref", ok: true, content: "## Stored reference\n**Historical** text" }],
      };
      chatValue = baseChatValue([call, result]);
      chatValue.threadMessages = [{ ...renderedTurn, traceMessages: [call, result] }];
      chatValue.input = "/compare-options Keep draft";
      const setInput = vi.fn();
      chatValue.setInput = setInput;
      const handleSend = vi.fn();
      chatValue.handleSend = handleSend;
      previewResult.currentData = {
        skill: { name: "compare-options", description: "Current skill description" },
        revision: "now",
        content: "Current instructions",
      };
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      try {
        act(() => root.render(<ManagedChatPage />));
        act(() => container.querySelector<HTMLButtonElement>('[aria-label="chatbot.skills.open"]')!.click());
        expect(container.textContent).toContain("Current skill description");
        const toggle = container.querySelector<HTMLButtonElement>('button[data-tour="chat-trace"]');
        expect(toggle?.getAttribute("aria-expanded")).toBe("false");
        act(() => toggle!.click());
        const row = container.querySelector<HTMLElement>('[data-trace-entry-key="tool:ref"]');
        expect(row?.getAttribute("aria-label")).toContain(
          "rework.chatTrace.toolLabels.platform.readSkillFile: references/model.md",
        );
        act(() => row!.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })));
        expect(container.textContent).not.toContain("Current skill description");
        expect(container.querySelector('aside[data-open="true"]')?.textContent).toContain("Historical");
        expect(skillPreviewQuery).toHaveBeenLastCalledWith(
          expect.objectContaining({ skillName: "" }),
          expect.objectContaining({ skip: true }),
        );
        act(() => row!.click());
        expect(container.querySelector('aside[data-open="true"]')).toBeNull();
        expect(setInput).not.toHaveBeenCalled();
        expect(handleSend).not.toHaveBeenCalled();
      } finally {
        act(() => root.unmount());
        container.remove();
        previewResult.currentData = undefined;
      }
    },
  );
});

describe("ManagedChatPage slash prompt sources", () => {
  it("reads the personal commands in a team chat without waiting for the agent's kind", () => {
    bootstrap.activeTeamId = "personal-1";
    chatValue = { ...baseChatValue([]), agentInstance: { template_id: "runtime:agent-1" } };
    commandQueries.mockClear();
    renderToStaticMarkup(<ManagedChatPage />);
    expect(commandQueries.mock.calls.slice(-2)).toEqual([
      [{ teamId: "team-1" }, { skip: false }],
      [{ teamId: "personal-1" }, { skip: false }],
    ]);
    bootstrap.activeTeamId = "team-1";
  });
});

describe("ManagedChatPage prompt token preview", () => {
  it("opens the prompt behind the composer token in the side panel and toggles it closed", () => {
    teamCommands.current = [
      { prompt_id: "p-summary", name: "Résumé", command: "summary", description: "Résumer", emoji: null },
    ];
    fetchedTeam.current = { id: "team-1", name: "Finance" };
    bootstrap.activeTeamId = "personal-1";
    chatValue = baseChatValue([]);
    chatValue.input = "/summary keep this";
    const setInput = vi.fn();
    const handleSend = vi.fn();
    chatValue.setInput = setInput;
    chatValue.handleSend = handleSend;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const panel = () => container.querySelector('aside[data-open="true"]');
    try {
      act(() => root.render(<ManagedChatPage />));
      const token = container.querySelector<HTMLButtonElement>('[data-testid="prompt-token"]')!;
      expect(token.dataset.teamName).toBe("Finance");
      expect(panel()).toBeNull();

      promptPreviewResult.isFetching = true;
      act(() => token.click());
      expect(promptPreviewFetch).toHaveBeenCalledWith({ teamId: "team-1", promptId: "p-summary" });
      expect(panel()?.textContent).toContain("Résumé");
      expect(panel()?.textContent).toContain("/summary");
      expect(panel()?.querySelector('[role="status"]')?.textContent).toBe("chatbot.commandTurn.previewLoading");

      promptPreviewResult.isFetching = false;
      promptPreviewResult.currentData = { text: "Résume le document en trois points." };
      act(() => root.render(<ManagedChatPage />));
      expect(panel()?.querySelector('[role="status"]')).toBeNull();
      // Name, then command, then the instructions.
      expect(panel()?.textContent).toMatch(/Résumé\/summaryRésume le document en trois points\.$/);

      promptPreviewResult.isError = true;
      act(() => root.render(<ManagedChatPage />));
      expect(panel()?.querySelector('[role="status"]')?.textContent).toBe("chatbot.commandTurn.previewError");
      expect(panel()?.textContent).not.toContain("trois points");

      act(() => token.click());
      expect(panel()).toBeNull();
      expect(promptPreviewFetch).toHaveBeenCalledOnce();
      expect(setInput).not.toHaveBeenCalled();
      expect(handleSend).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
      teamCommands.current = [];
      fetchedTeam.current = undefined;
      bootstrap.activeTeamId = "team-1";
      Object.assign(promptPreviewResult, { currentData: undefined, isFetching: false, isError: false });
    }
  });
});

describe("ManagedChatPage with several prompt commands", () => {
  let container: HTMLDivElement;
  let root: Root;
  const panel = () => container.querySelector('aside[data-open="true"]');
  const tokens = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid="prompt-token"]'));

  function mount(input: string) {
    teamCommands.current = [
      { prompt_id: "p-summary", name: "Résumé", command: "summary", description: "Résumer", emoji: null },
      { prompt_id: "p-tone", name: "Ton", command: "tone", description: "Ton formel", emoji: null },
    ];
    chatValue = baseChatValue([]);
    chatValue.input = input;
    chatValue.setInput = vi.fn();
    chatValue.handleSend = vi.fn();
    chatValue.runCommand = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<ManagedChatPage />));
  }

  beforeEach(() => {
    showError.mockClear();
    promptPreviewFetch.mockClear();
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teamCommands.current = [];
    promptRead.current = async () => ({ text: "" });
    Object.assign(promptPreviewResult, { currentData: undefined, isFetching: false, isError: false });
  });

  it("previews the prompt of the activated composer token, and closes on a second click", () => {
    mount("/summary then /tone now");
    expect(tokens().map((token) => token.textContent)).toEqual(["Résumé", "Ton"]);

    act(() => tokens()[1].click());
    expect(promptPreviewFetch).toHaveBeenLastCalledWith({ teamId: "team-1", promptId: "p-tone" });
    expect(panel()?.textContent).toContain("Ton/tone");

    act(() => tokens()[0].click());
    expect(promptPreviewFetch).toHaveBeenLastCalledWith({ teamId: "team-1", promptId: "p-summary" });
    expect(panel()?.textContent).toContain("Résumé/summary");
    expect(panel()?.textContent).not.toContain("/tone");

    act(() => tokens()[0].click());
    expect(panel()).toBeNull();
    expect(promptPreviewFetch).toHaveBeenCalledTimes(2);
    expect(chatValue.runCommand).not.toHaveBeenCalled();
  });

  it.each([
    { status: 404, key: "chatbot.commandMenu.runErrorStale" },
    { status: 500, key: "chatbot.commandMenu.runErrorDetail" },
  ])("names the command that held the message back when its read answers $status", async ({ status, key }) => {
    mount("/summary then /tone now");
    promptRead.current = ({ promptId }) =>
      promptId === "p-tone" ? Promise.reject({ status, data: {} }) : Promise.resolve({ text: "Summarise." });
    await act(async () => composerKeys.send?.());

    expect(showError).toHaveBeenCalledExactlyOnceWith({
      summary: "chatbot.commandMenu.runErrorSummary",
      detail: `${key}:tone`,
    });
    expect(chatValue.runCommand).not.toHaveBeenCalled();
    expect(chatValue.handleSend).not.toHaveBeenCalled();
  });

  it("states the limit when the message holds too many prompt commands", async () => {
    mount(Array.from({ length: 17 }, () => "/summary").join(" ") + " end");
    promptRead.current = async () => ({ text: "Summarise." });
    await act(async () => composerKeys.send?.());

    expect(showError).toHaveBeenCalledExactlyOnceWith({
      summary: "chatbot.commandMenu.runErrorSummary",
      detail: "chatbot.commandMenu.runErrorTooMany:16",
    });
    expect(chatValue.runCommand).not.toHaveBeenCalled();
  });

  it("sends the assembled text of every prompt with its list", async () => {
    mount("/summary then /tone now");
    promptRead.current = async ({ promptId }) => ({ text: promptId === "p-tone" ? "Be formal." : "Summarise." });
    await act(async () => composerKeys.send?.());

    expect(showError).not.toHaveBeenCalled();
    expect(chatValue.runCommand).toHaveBeenCalledExactlyOnceWith({
      text: "Summarise.\n\nthen\n\nBe formal.\n\nnow",
      command: expect.objectContaining({
        command: "summary",
        appended_text: "then\n\nnow",
        prompts: [
          expect.objectContaining({ command: "summary", text_offset: 0, text_length: 10 }),
          expect.objectContaining({ command: "tone", text_offset: 18, text_length: 10 }),
        ],
      }),
    });
  });

  describe("the panel of a sent message", () => {
    const text = "First\n\nSummarise the document.\n\nthen\n\nUse a formal tone.\n\nplease";
    const command = {
      command: "summary",
      prompt_id: "p-summary",
      prompt_name: "Weekly review",
      appended_text: "First\n\nthen\n\nplease",
      draft_text: "First /summary then /tone please",
      draft_command_offset: 6,
      prompts: [
        {
          command: "summary",
          prompt_id: "p-summary",
          prompt_name: "Weekly review",
          draft_offset: 6,
          text_offset: 7,
          text_length: 23,
        },
        {
          command: "tone",
          prompt_id: "p-tone",
          prompt_name: "Formal",
          draft_offset: 20,
          text_offset: 38,
          text_length: 18,
        },
      ],
    };

    it("shows only the text of the activated prompt, under its own name and command", () => {
      mount("");
      act(() => threadProps.openCommandPrompt?.({ text, command, promptIndex: 1 }));
      expect(panel()?.textContent).toMatch(/Formal\/toneUse a formal tone\.$/);
      for (const other of ["First", "then", "please", "Summarise", "Weekly review"])
        expect(panel()?.textContent).not.toContain(other);

      act(() => threadProps.openCommandPrompt?.({ text, command, promptIndex: 0 }));
      expect(panel()?.textContent).toMatch(/Weekly review\/summarySummarise the document\.$/);
      expect(panel()?.textContent).not.toContain("formal tone");
      // The library is never read for a sent message.
      expect(promptPreviewFetch).not.toHaveBeenCalled();
    });

    it("no longer shows the user's words for a single listed prompt", () => {
      mount("");
      const single = {
        command: "summary",
        prompt_name: "Weekly review",
        appended_text: "the report",
        draft_text: "/summary the report",
        draft_command_offset: 0,
        prompts: [
          { command: "summary", prompt_name: "Weekly review", draft_offset: 0, text_offset: 0, text_length: 23 },
        ],
      };
      act(() =>
        threadProps.openCommandPrompt?.({
          text: "Summarise the document.\n\nthe report",
          command: single,
          promptIndex: 0,
        }),
      );
      expect(panel()?.textContent).toMatch(/Weekly review\/summarySummarise the document\.$/);
      expect(panel()?.textContent).not.toContain("the report");
    });

    it("shows the whole sent text for a turn that has no usable list", () => {
      mount("");
      const { prompts: _prompts, ...old } = command;
      act(() => threadProps.openCommandPrompt?.({ text, command: old }));
      expect(panel()?.textContent).toContain("Weekly review/summary");
      expect(panel()?.textContent).toContain("Use a formal tone.");
      expect(panel()?.textContent).toContain("please");

      // A list that does not fit the stored text is ignored the same way.
      act(() => threadProps.openCommandPrompt?.({ text: "short", command, promptIndex: 1 }));
      expect(panel()?.textContent).toMatch(/Weekly review\/summaryshort$/);
    });
  });
});

describe("ManagedChatPage file drop", () => {
  const drop = (target: Element) => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: ["Files"], files: [new File(["x"], "late.pdf")] },
    });
    act(() => {
      target.dispatchEvent(event);
    });
  };

  it("accepts a dropped file, except while a question holds the composer", () => {
    const handleAddAttachments = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const render = (pendingHitl: unknown) => {
      chatValue = {
        ...baseChatValue([]),
        chatControls: [{ capability_id: "document_access", widget: "attach_files", params: {} }],
        handleAddAttachments,
        pendingHitl,
      };
      act(() => root.render(<ManagedChatPage />));
    };
    try {
      render(null);
      drop(container.firstElementChild!);
      expect(handleAddAttachments).toHaveBeenCalledTimes(1);

      render({ session_id: "session-1", exchange_id: "exchange-1", payload: { stage: "agent_question" } });
      drop(container.firstElementChild!);
      expect(handleAddAttachments).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});

describe("ManagedChatPage during a guided tour", () => {
  it("holds sending back until the tour is over", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      for (const active of [true, false]) {
        tour.active = active;
        const handleSend = vi.fn();
        chatValue = { ...baseChatValue([]), input: "Hello", handleSend };
        act(() => root.render(<ManagedChatPage />));

        expect(container.querySelector('[data-testid="composer"]')?.getAttribute("data-send-disabled")).toBe(
          String(active),
        );
        act(() => composerKeys.send?.());
        expect(handleSend).toHaveBeenCalledTimes(active ? 0 : 1);
      }
    } finally {
      tour.active = false;
      act(() => root.unmount());
      container.remove();
    }
  });
});
