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

// Capability UI plugin contract (AGENT-CAPABILITY-RFC §9).
//
// One plugin object per capability, one shared registration edit (index.ts).
// The frontend mirror of the backend capability registry: each record key is
// resolved by its host slot at render time; unknown keys/kinds are silently
// skipped so a frontend build older than a pod never crashes on new parts.

import type { ComponentType, ReactNode } from "react";
import type { ThunkDispatch, UnknownAction } from "@reduxjs/toolkit";
import type { IconType } from "@shared/utils/Type";
import type { RawUiPart } from "@rework/types/parts";
import type { HumanInputRequest, PendingToolCall } from "../../../slices/runtime/runtimeOpenApi";
import type { SearchPolicyName } from "../../../slices/legacyKnowledgeFlow/knowledgeFlowOpenApi";

export interface UiPartRendererProps {
  /** The raw part; renderers narrow it to their generated type. */
  part: RawUiPart;
}

/** The object a part shows (a document id, a file href), or undefined when it has none. */
export type UiPartIdentity = (part: RawUiPart) => string | undefined;

/** Renders ONE chat part of the kind it is registered under. */
export type UiPartRenderer = ComponentType<UiPartRendererProps>;

export interface CapabilitySidePanelProps {
  /** The capability this panel belongs to (`manifest.id`). */
  capabilityId: string;
  /** Close the side-panel column (host owns open state). */
  onClose: () => void;
  /** Shared drawer controls rendered before close in panes with their own header. */
  headerActions?: ReactNode;
}

/**
 * A capability side panel (RFC §9 item 3) — mounted in the chat page's reserved
 * right column when its owning capability is active in the session.
 */
export type CapabilitySidePanel = ComponentType<CapabilitySidePanelProps>;

/** One side panel's declaration: what to mount, and how to launch it. */
export interface CapabilitySidePanelSpec {
  /** The component mounted in the reserved right column. */
  Component: CapabilitySidePanel;
  /** Glyph of the panel's launcher in the floating rail. */
  icon: IconType;
  /** Optional surface color for this panel's drawer. */
  background?: string;
  /**
   * Does this panel have anything to show for the OPEN conversation? Two things
   * read it, and both are the host's business, not the capability's: a false
   * answer hides the launcher (a button onto an empty panel is noise), and it
   * gates restoring a panel the user left open in this conversation. Answer
   * false while the content is still on its way — the host waits rather than
   * concluding there is none. Omitted means "always offer it". Called from its
   * own component, so a capability going in or out of a session never shifts
   * hook order.
   */
  useHasContent?: () => boolean;
  /**
   * This panel renders its own title band (and its own close button, from the
   * `onClose` it receives), so the host drops the drawer's. Two stacked title
   * rows - the drawer naming the panel, the pane naming the artefact - said the
   * same thing twice and ate the top of the column.
   */
  ownsHeader?: boolean;
}

/** The RAG-scope closed set (RuntimeContext `search_rag_scope`, RFC §3.3). */
export type RagScopeName = "corpus_only" | "hybrid" | "general_only";

/**
 * Shared composer state threaded to every mounted chat-turn control (RFC §9
 * item 2). This is the same per-session state `SearchConfig` drove before its
 * rows were extracted into the stock kit (CAPAB-01 #1976) — the values keep
 * traveling to the pod via their canonical contract. The combined document
 * selection belongs to the composer and travels only in document_access turn_options.
 */
export interface ChatTurnControlComposerState {
  /** Scopes the document/library picker's queries. */
  teamId: string;
  /** Opens the native file picker (composer attachment flow). */
  onAttach: () => void;
  documentSelection:
    | import("@shared/molecules/DocumentLibraryScopePicker/documentLibrarySelection").DocumentLibrarySelection
    | null;
  /**
   * Opens the right-side document-scope panel (#2259). The `document_scope`
   * tune-menu row calls this instead of expanding its own inline popover; the
   * page owns the panel's open state (single push-drawer slot).
   */
  onOpenDocumentScopePanel?: () => void;
  /**
   * Opens the right-side prompt-library panel. The composer's prompt row calls
   * this instead of expanding an anchored sub-menu; the page owns the panel's
   * open state (single push-drawer slot).
   */
  onOpenPromptLibraryPanel?: () => void;
  searchPolicy: SearchPolicyName;
  onSearchPolicyChange: (value: SearchPolicyName) => void;
  ragScope: RagScopeName;
  onRagScopeChange: (value: RagScopeName) => void;
  /**
   * Per-question reasoning activation (REASON-01 level 4,
   * MODEL-REASONING-ENABLEMENT-RFC.md §7 + §15). Travels on `RuntimeContext`
   * exactly like `searchPolicy`/`ragScope` above — reasoning is not a
   * capability, so it has no typed `turn_options` slice to belong to. On/off
   * only: the effort a reasoning turn runs with is the ops-authored
   * `reasoning_effort` of the routed model profile, never a user pick.
   */
  reasoning: boolean;
  onReasoningChange: (value: boolean) => void;
  askUser: boolean;
  onAskUserChange: (value: boolean) => void;
}

export interface CapabilityChatTurnControlProps<TParams = Record<string, unknown>> {
  /** This control's resolved params (`ChatControlDescriptor.params`, RFC §3.3). */
  params: TParams;
  /** Shared composer state — see `ChatTurnControlComposerState`. */
  composer: ChatTurnControlComposerState;
  /** True when this control's own row/submenu is expanded. The host (the
   * composer control slot) tracks one open control at a time, exactly as the
   * former `SearchConfig`'s single `openMenu` state did. */
  open: boolean;
  /** Toggle this control's open state; the host closes any other open control. */
  onToggleOpen: () => void;
  /** Close the whole composer popover shell, e.g. after triggering an action. */
  onRequestClose?: () => void;
}

/**
 * A composer chat-turn control (RFC §9 item 2) — mounted in the composer
 * control slot for every `ChatControlDescriptor` the session's active
 * capabilities resolve to, in prep-returned order.
 */
export type CapabilityChatTurnControl<TParams = Record<string, unknown>> = ComponentType<
  CapabilityChatTurnControlProps<TParams>
>;

/**
 * One slot's staged upload: a single `File`, or - for a slot whose
 * `AssetSlot.max_count` allows several - an ordered list, sent as repeated
 * multipart entries in that order.
 */
export type StagedAssetFile = File | File[];

export interface CapabilityConfigWidgetProps {
  /** The capability this widget configures (`manifest.id`). */
  capabilityId: string;
  /** The runtime providing this capability, for shared capability settings. */
  runtimeId?: string;
  /** The team the agent is being created/edited for (scopes any lookups). */
  teamId?: string;
  /**
   * The instance being edited. Absent while an agent is being CREATED — a
   * widget that reads stored state must treat that as "nothing stored yet".
   */
  agentInstanceId?: string;
  /** The instance's saved display name, for naming anything it hands back. */
  agentDisplayName?: string;
  disabled: boolean;
  /** This capability's current config values (the stored-config `config` object). */
  configValues: Record<string, unknown>;
  /** Patch one config value (same contract as `TuningFieldRenderer.onChange`). */
  onConfigChange: (key: string, value: unknown) => void;
  /** Pending asset files for this capability, keyed by `AssetSlot.key` (#1903). */
  assetFiles: Record<string, StagedAssetFile | undefined>;
  /** Stage (or clear with `null`) one slot's file(s) for the multipart save. */
  onAssetFileChange: (slotKey: string, file: StagedAssetFile | null) => void;
  /**
   * Report a save-blocking problem for this capability (`null` = none). The
   * form disables Save while any ACTIVE capability reports one — how a widget
   * enforces e.g. "the template is mandatory" before the backend's 422.
   */
  onBlockingErrorChange: (message: string | null) => void;
}

/**
 * A custom agent-creation form widget (RFC §9 item 4, #1903) — rendered inside
 * the capability's card INSTEAD of the generic metadata-driven renderer, for
 * the config field(s) whose `ui.widget` names it.
 */
export type CapabilityConfigWidget = ComponentType<CapabilityConfigWidgetProps>;

/** Where a chat attachment landed, handed to `CapabilityUiPlugin.onChatAttachment`. */
export interface ChatAttachmentContext {
  capabilityId: string;
  /** The capability's ingress-relative base URL (`selectCapabilityBaseUrl`). */
  baseUrl: string;
  teamId: string;
  sessionId: string;
  /** Dispatches the capability's generated API calls (bearer and refresh included). */
  dispatch: ThunkDispatch<unknown, unknown, UnknownAction>;
}

/**
 * Called once per file the user attaches in a chat where the capability is
 * ACTIVE, alongside the normal attachment ingestion. Best-effort: a rejection
 * is logged and never fails the attachment itself. The platform keeps no
 * attachment bytes, so this is how a capability keeps what it needs (for
 * example images its agent may later place in a document).
 *
 * It may return a `ChatAttachmentForget`, called when the user removes that
 * file from the chat, so the capability's copy goes with it.
 */
export type ChatAttachmentForget = () => Promise<void>;
export type CapabilityChatAttachmentHandler = (
  file: File,
  context: ChatAttachmentContext,
) => Promise<ChatAttachmentForget | void>;

export interface CapabilityHitlRendererProps {
  /** The gated call, as the approval prompt carries it. */
  call: PendingToolCall;
  /** Facts the capability declared for this call (the approval's `metadata`),
   * present only when it is the approval's single gated call. */
  metadata?: HumanInputRequest["metadata"];
  /**
   * Registers what the person's choice does with their own token before the run
   * resumes (`undefined` unregisters). Resolving false keeps the card open.
   * Preflight only checks canonical state; every card must pass before writes.
   */
  onDecide?: (decide: ((choiceId: string, preflight?: boolean) => Promise<boolean>) | undefined) => void;
}

/**
 * Extra content shown inside the approval card for ONE gated tool.
 *
 * The gate itself carries almost nothing — a tool name and an argument preview
 * truncated to 1 200 characters — so a capability whose approval needs real
 * context (what a proposed wiki edit would actually change) contributes a
 * renderer that fetches it. It renders above the accept/reject buttons and
 * never replaces them: the decision stays the platform's. A tool with a
 * renderer is judged on each call, so it is never approved for the whole
 * conversation.
 */
export interface CapabilityHitlRendererSpec {
  Component: ComponentType<CapabilityHitlRendererProps>;
  /** Copy for a single declared call. Batches and unknown choices keep the
   * platform copy; labels replace generic descriptions without changing IDs. */
  presentation?: {
    titleKey: string;
    questionKey: string;
    choiceLabelKeys: Record<string, string>;
  };
}

export interface CapabilityPlatformPanelProps {
  /** This capability's row of the admin catalogue. */
  capability: { id: string; name: string; description?: string | null };
  /** Explicit offer scope: neither routes nor caches are keyed by capability alone. */
  organizationId: string;
  runtimeId: string;
  baseUrl: string | null;
  /** The organization write permission, checked by Control Plane. */
  canManage: boolean;
}

/**
 * Platform-wide settings of a capability, opened from its row in Admin >
 * Features. Only capabilities with platform state of their own declare one.
 */
export type CapabilityPlatformPanel = ComponentType<CapabilityPlatformPanelProps>;

/** Access to a capability's conversation content. The capability owns
 * listing and actions; the shared drawer only presents the returned entries. */
export interface CapabilityConversationFiles {
  title: string;
  loading: boolean;
  error?: unknown;
  errorLabel: string;
  emptyLabel: string;
  retry?: () => void;
  items: {
    id: string;
    name: string;
    modified?: string | null;
    mime?: string;
    actions: ReactNode;
    remove?: () => Promise<void>;
    /** Preparation belongs to the source owner; the Wiki owns publication. */
    prepareWikiShare?: () => Promise<import("../../../slices/controlPlane/controlPlaneOpenApi").ProposeWikiFileRequest>;
  }[];
}

export interface CapabilityUiPlugin {
  /** Backend capability id (`manifest.id`), e.g. "demo_echo". */
  id: string;
  /** Read by the conversation drawer in an isolated hook boundary. */
  useConversationFiles?: (sessionId: string) => CapabilityConversationFiles;
  /**
   * Chat-part renderers keyed by part `type` (#1977). Keys must not collide
   * with builtin kinds (link, geo) or another plugin — the backend registry
   * fails pod boot on duplicate kinds; the frontend mirror keeps first-wins
   * and warns.
   */
  partRenderers?: Record<string, UiPartRenderer>;
  /**
   * The object each part kind shows, keyed by part `type`. A message renders one
   * card per object, its last version. Kinds without an entry are never merged.
   */
  partIdentities?: Record<string, UiPartIdentity>;
  /**
   * Agent-creation form widgets keyed by `ui.widget` id (RFC §9 item 4,
   * #1903). A config field whose `ui.widget` resolves here renders through the
   * plugin widget; unknown ids fall back to the generic renderer.
   */
  configWidgets?: Record<string, CapabilityConfigWidget>;
  /**
   * Composer chat-turn controls keyed by `ChatControlDescriptor.widget` id
   * (RFC §9 item 2). Capabilities with dynamic ids (MCP servers, id = the
   * plain catalog server id) cannot each ship a plugin folder — they resolve
   * through the capability-agnostic stock kit fallback instead
   * (`chatTurnControlRegistry.ts`).
   */
  chatTurnControls?: Record<string, CapabilityChatTurnControl>;
  /**
   * Side panels keyed by `SidePanelSpec.widget` id (RFC §9 item 3). The host
   * mounts every panel a session's active capabilities declare, in the reserved
   * right column; unknown widget ids never occur here (the plugin IS the
   * declaration) but the host skips capabilities with no plugin entry.
   */
  sidePanels?: Record<string, CapabilitySidePanelSpec>;
  /**
   * Approval-card content keyed by GATED TOOL NAME (WIKI-04). Tool names are
   * unique across capabilities — the backend assembler refuses a collision at
   * turn assembly — so one flat map resolves them, the same shape as the
   * side-panel and config-widget registries.
   */
  hitlRenderers?: Record<string, CapabilityHitlRendererSpec>;
  /** See `CapabilityChatAttachmentHandler`. */
  onChatAttachment?: CapabilityChatAttachmentHandler;
  /** Platform-wide settings panel, opened from Admin > Features. */
  platformPanel?: CapabilityPlatformPanel;
}
