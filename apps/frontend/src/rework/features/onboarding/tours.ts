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

import type { AgentTemplateSummary } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { CAPABILITY_SETTINGS_FEATURE, capabilitySettingsSteps } from "./capabilitySettingsGuide";
import type { IconType } from "@shared/utils/Type";
import {
  CAP_DOCUMENT_ACCESS,
  CAP_TEAM_WIKI,
  DOC_ACCESS_ATTACHMENTS,
  DOC_ACCESS_TEAM_DOCUMENTS,
  TOOL_PACK_SECTIONS,
  type ToolPackIncludedCapability,
} from "@components/pages/TeamAgentsPage/AgentFormModal/toolPacks";
import { TOUR_ANCHORS, type TourAnchor } from "./tourAnchors";

export type TourSide = "top" | "right" | "bottom" | "left";

/** "starter" tours play on their own at first sign-in; "discover" ones only from the tutorial dialog. */
export type TourGroup = "starter" | "discover";

export interface TourStep {
  /** Use the highlighted item's title, with the step's own body. */
  titleKey?: string;
  /** A description supplied by the capability catalogue. */
  bodyKey?: string;
  /** Keep action steps keyboard-accessible on the highlighted control. */
  focusAnchor?: boolean;
  /** Detail texts shown when their id is listed by the highlighted element. */
  details?: readonly { id: string; labelKey: string; bodyKey: string }[];
  /** i18n key segment: texts live at `rework.onboarding.<tourId>.<key>.{title,body}`. */
  key: string;
  /** No anchor: a centred popover. A missing or hidden anchor skips the step. */
  anchor?: TourAnchor;
  side?: TourSide;
  /** Help Center page (`<section>/<page>`) linked as "Learn more". */
  helpPage?: string;
  /** Moves on when the user clicks the anchor; the popover then only offers the close cross. */
  clickToContinue?: boolean;
  /** The anchor appears after an earlier click (a dialog opening): wait for it. */
  waitFor?: boolean;
  /** Moves on once the user has typed this text into the anchor (e.g. "/"). */
  typeToContinue?: string;
  /** Resolved when reached, and skipped at once if its anchor is not there (no waiting). */
  lazy?: boolean;
  /** Shown and scrollable, with clicks held back until after the tour. */
  lookOnly?: boolean;
  /** Other controls that stay usable alongside the highlighted target. */
  allowedAnchors?: TourAnchor[];
  /** Moves on once the user closes the anchor by completing it (a form validated): no Next. */
  continueWhenGone?: boolean;
  /** Lets the user return to the preceding step while an action step is highlighted. */
  showPrevious?: boolean;
  /** Moves on once one of these anchors appears after a section change. */
  continueWhenShown?: TourAnchor | TourAnchor[];
  /** Offers Next once continueWhenShown is visible, or at any time with "always". */
  showNext?: boolean | "always";
  /** Next clicks the visible tab after the selected one. */
  nextClick?: TourAnchor | TourAnchor[];
  /** Keeps Next disabled while this blocker is visible. */
  nextBlockedBy?: TourAnchor;
  /** A lazy step only appears while this section is open. */
  onlyWhenShown?: TourAnchor;
  /** Section content that keeps this step in sync when the user returns to an earlier tab. */
  section?: TourAnchor;
  /** A sample file under `public/tutorial/`, offered as a download button in the popover. */
  download?: string;
  /** Reads this step's texts from another tour (`rework.onboarding.<textFrom>.<key>`). */
  textFrom?: string;
  /** Lets the user send freely or only with the demo prompt and its example text. */
  allowSend?: boolean | "withDemoPrompt";
  /** Places the waiting card outside the highlighted chat messages. */
  waitBesideChat?: boolean;
  /** Leaves the keyboard focus where it is (the composer), so what the user is typing
   * keeps its menu open instead of losing focus to the popover; nothing scrolls either. */
  keepFocus?: boolean;
  /** Example values to copy into the form: `<base>.suggest.<field>.{label,value}`. */
  suggestions?: string[];
  /** Decided when the tour starts, from what is on screen: false drops the step. */
  when?: (onScreen: (anchor: TourAnchor) => boolean) => boolean;
}

export interface TourDefinition {
  /** Stored in the user's `completed_tours` preference: never rename a shipped id. */
  id: string;
  /** Bump when the tour changes enough to be shown again to users who saw it. */
  version: number;
  steps: TourStep[];
  /** Listed in the tutorial dialog under this tab, with `rework.onboarding.<id>.{label,summary}`. */
  group?: TourGroup;
  /** Material icon of the tour's row in the tutorial dialog. */
  icon?: IconType;
  /** Anchor that marks the tour's page; without it the tour plays anywhere (centred start). */
  page?: TourAnchor;
  /** Listed only when the personal space offers this capability id, or all of these (see usePersonalSpaceFeatures). */
  requiresFeature?: string | string[];
  /** Guides the user across pages: navigating keeps it running instead of ending it. */
  spansPages?: boolean;
  /** i18n key telling where the tour can run, shown while its page is not on screen. */
  whereKey?: string;
  /** i18n key of the last step's button; defaults to `rework.onboarding.done`. */
  doneKey?: string;
  /** Hides the counter for simple navigation guidance. */
  hideProgress?: boolean;
  /** Focuses highlighted controls so they can be activated by keyboard. */
  focusTarget?: boolean;
}

const IN_A_CONVERSATION = "rework.onboarding.where.chat";

export const WELCOME_TOUR: TourDefinition = {
  id: "welcome",
  version: 1,
  group: "starter",
  icon: "map",
  steps: [
    { key: "intro", helpPage: "getting-started/first-steps" },
    { key: "panel", anchor: TOUR_ANCHORS.navPanel, side: "right" },
    { key: "home", anchor: TOUR_ANCHORS.navHome, side: "right" },
    { key: "marketplace", anchor: TOUR_ANCHORS.navMarketplace, side: "right" },
    { key: "help", anchor: TOUR_ANCHORS.navHelp, side: "right" },
    { key: "profile", anchor: TOUR_ANCHORS.profileMenu, side: "right" },
  ],
};

export const CHAT_TOUR: TourDefinition = {
  id: "chat",
  version: 1,
  group: "starter",
  icon: "chat",
  page: TOUR_ANCHORS.chatComposer,
  whereKey: IN_A_CONVERSATION,
  steps: [
    { key: "composer", anchor: TOUR_ANCHORS.chatComposer, side: "top", helpPage: "getting-started/first-conversation" },
    { key: "actions", anchor: TOUR_ANCHORS.chatActions, side: "top" },
    { key: "panels", anchor: TOUR_ANCHORS.chatPanels, side: "left" },
    { key: "newConversation", anchor: TOUR_ANCHORS.chatNewConversation, side: "bottom" },
  ],
};

export const ADVANCED_CHAT_TOUR: TourDefinition = {
  id: "advanced-chat",
  version: 4,
  group: "discover",
  icon: "auto_awesome",
  page: TOUR_ANCHORS.chatComposer,
  whereKey: IN_A_CONVERSATION,
  steps: [
    {
      key: "typeSlash",
      anchor: TOUR_ANCHORS.chatComposer,
      side: "top",
      typeToContinue: "/",
      keepFocus: true,
      helpPage: "features/commands",
    },
    {
      key: "menu",
      anchor: TOUR_ANCHORS.chatCommandMenu,
      side: "right",
      waitFor: true,
      keepFocus: true,
    },
    {
      key: "skill",
      anchor: TOUR_ANCHORS.chatCommandMenu,
      side: "right",
      lazy: true,
      onlyWhenShown: TOUR_ANCHORS.chatSkills,
      continueWhenGone: true,
      keepFocus: true,
    },
    { key: "send", anchor: TOUR_ANCHORS.chatComposer, side: "top", keepFocus: true },
    { key: "attachments", anchor: TOUR_ANCHORS.chatActions, side: "top" },
    { key: "sentImages", anchor: TOUR_ANCHORS.chatSentImages, side: "bottom", lazy: true, lookOnly: true },
    { key: "tools", anchor: TOUR_ANCHORS.chatTools, side: "top" },
    { key: "reasoning", anchor: TOUR_ANCHORS.chatReasoning, side: "top" },
    { key: "trace", anchor: TOUR_ANCHORS.chatTrace, side: "bottom", helpPage: "features/chat" },
    {
      key: "title",
      anchor: TOUR_ANCHORS.chatTitle,
      side: "bottom",
      continueWhenShown: TOUR_ANCHORS.chatTitleEditor,
      showPrevious: true,
      showNext: "always",
    },
  ],
};

// Where a path starts from decides which navigation steps it needs.
type OnScreen = (anchor: TourAnchor) => boolean;
type PageCheck = (onScreen: OnScreen) => boolean;
const inPersonalSpace: PageCheck = (onScreen) =>
  onScreen(TOUR_ANCHORS.personalHeader) && onScreen(TOUR_ANCHORS.navAgents);
const inTeam: PageCheck = (onScreen) => onScreen(TOUR_ANCHORS.teamHeader);
const onHome: PageCheck = (onScreen) => onScreen(TOUR_ANCHORS.personalSpaceEntry);

/**
 * Steps leading, from anywhere, into the personal space, then to its `page` (reached by
 * `nav`) when given. Entering the space lands on its agents.
 */
function toPersonalSpace(target?: { page: TourAnchor; nav: TourAnchor }): TourStep[] {
  const steps: TourStep[] = [
    {
      key: "goHome",
      anchor: TOUR_ANCHORS.navHome,
      side: "right",
      clickToContinue: true,
      when: (onScreen) => !onHome(onScreen) && !inPersonalSpace(onScreen),
    },
    {
      key: "openPersonal",
      anchor: TOUR_ANCHORS.personalSpaceEntry,
      side: "right",
      waitFor: true,
      clickToContinue: true,
      when: (onScreen) => !inPersonalSpace(onScreen),
    },
  ];
  if (!target) return steps;
  const { page, nav } = target;
  return [
    ...steps,
    {
      key: "openPage",
      anchor: nav,
      side: "right",
      waitFor: true,
      clickToContinue: true,
      when: (onScreen) =>
        !(inPersonalSpace(onScreen) && onScreen(page)) && (inPersonalSpace(onScreen) || nav !== TOUR_ANCHORS.navAgents),
    },
  ];
}

export const TEAM_TOUR: TourDefinition = {
  id: "team",
  version: 2,
  group: "discover",
  icon: "groups",
  spansPages: true,
  steps: [
    {
      key: "goHome",
      anchor: TOUR_ANCHORS.navHome,
      side: "right",
      clickToContinue: true,
      when: (onScreen) => !onHome(onScreen) && !inTeam(onScreen),
    },
    {
      key: "openTeam",
      anchor: TOUR_ANCHORS.homeTeamList,
      side: "right",
      waitFor: true,
      continueWhenShown: TOUR_ANCHORS.teamHeader,
      when: (onScreen) => !inTeam(onScreen),
    },
    {
      key: "header",
      anchor: TOUR_ANCHORS.teamHeader,
      side: "right",
      waitFor: true,
      helpPage: "features/teams-and-permissions",
    },
    { key: "agents", anchor: TOUR_ANCHORS.navAgents, side: "right", lazy: true },
    { key: "resources", anchor: TOUR_ANCHORS.navResources, side: "right", lazy: true },
    { key: "prompts", anchor: TOUR_ANCHORS.navPrompts, side: "right", lazy: true },
    { key: "wiki", anchor: TOUR_ANCHORS.navWiki, side: "right", lazy: true },
    { key: "conversations", anchor: TOUR_ANCHORS.conversations, side: "right", lazy: true },
    { key: "settings", anchor: TOUR_ANCHORS.teamSettings, side: "right", lazy: true },
  ],
};

export const PERSONAL_SPACE_TOUR: TourDefinition = {
  id: "personal-space",
  version: 2,
  group: "discover",
  icon: "person",
  spansPages: true,
  steps: [
    ...toPersonalSpace(),
    {
      key: "header",
      anchor: TOUR_ANCHORS.personalHeader,
      side: "right",
      waitFor: true,
      helpPage: "getting-started/first-steps",
    },
    { key: "agents", anchor: TOUR_ANCHORS.navAgents, side: "right", lazy: true },
    { key: "resources", anchor: TOUR_ANCHORS.navResources, side: "right", lazy: true },
    { key: "prompts", anchor: TOUR_ANCHORS.navPrompts, side: "right", lazy: true },
    { key: "usage", anchor: TOUR_ANCHORS.personalUsage, side: "right", lazy: true },
  ],
};

// Shared with the agent-creation tour: same screens, same words.
const AGENT_TEXTS = "create-agent";
const AGENT_SECTION_TABS: TourAnchor[] = [
  TOUR_ANCHORS.agentPromptsTab,
  TOUR_ANCHORS.agentCapabilitiesTab,
  TOUR_ANCHORS.agentCommitmentsTab,
];

/**
 * Agent creation, from the agents page: the user fills each section of the form and
 * moves on by opening the next tab, then clicks Create. `own` is the tour whose
 * texts and example values fill the form (a document agent for the RAG tour).
 */
function agentCreationSteps(own: string, { withAssistant = true } = {}): TourStep[] {
  const shared = own === AGENT_TEXTS ? undefined : AGENT_TEXTS;
  return [
    {
      key: "create",
      textFrom: shared,
      anchor: TOUR_ANCHORS.agentCreate,
      side: "bottom",
      waitFor: true,
      clickToContinue: true,
    },
    {
      key: "template",
      textFrom: shared,
      anchor: TOUR_ANCHORS.agentTemplates,
      side: "top",
      waitFor: true,
      clickToContinue: true,
    },
    {
      key: "general",
      anchor: TOUR_ANCHORS.agentFormBody,
      section: TOUR_ANCHORS.agentGeneral,
      side: "left",
      waitFor: true,
      suggestions: ["name", "role", "description"],
      // Any later section counts: a template may have no Prompts or no Capabilities tab.
      continueWhenShown: [
        TOUR_ANCHORS.agentInstructions,
        TOUR_ANCHORS.agentCapabilities,
        TOUR_ANCHORS.agentCommitments,
      ],
      nextClick: AGENT_SECTION_TABS,
    },
    {
      key: "instructions",
      anchor: TOUR_ANCHORS.agentFormBody,
      section: TOUR_ANCHORS.agentInstructions,
      side: "left",
      lazy: true,
      onlyWhenShown: TOUR_ANCHORS.agentInstructions,
      suggestions: ["instructions"],
      continueWhenShown: [TOUR_ANCHORS.agentCapabilities, TOUR_ANCHORS.agentCommitments],
      nextClick: AGENT_SECTION_TABS,
    },
    {
      key: "capabilities",
      anchor: TOUR_ANCHORS.agentFormBody,
      section: TOUR_ANCHORS.agentCapabilities,
      helpPage: "features/capabilities",
      side: "left",
      lazy: true,
      onlyWhenShown: TOUR_ANCHORS.agentCapabilities,
      continueWhenShown: TOUR_ANCHORS.agentCommitments,
      nextClick: AGENT_SECTION_TABS,
      nextBlockedBy: own === "rag" ? TOUR_ANCHORS.agentTeamDocumentsRequired : undefined,
    },
    ...(withAssistant
      ? [
          {
            key: "assistant",
            textFrom: shared,
            anchor: TOUR_ANCHORS.agentAssistant,
            side: "top",
            waitFor: true,
            lookOnly: true,
          } satisfies TourStep,
        ]
      : []),
    {
      key: "commitments",
      anchor: TOUR_ANCHORS.agentModal,
      section: TOUR_ANCHORS.agentCommitments,
      side: "left",
      waitFor: true,
      suggestions: ["usage"],
    },
    {
      key: "submit",
      anchor: TOUR_ANCHORS.agentSubmit,
      section: TOUR_ANCHORS.agentCommitments,
      side: "bottom",
      lazy: true,
      continueWhenGone: true,
      showPrevious: true,
    },
  ];
}

/** A whole path, from anywhere, to a first agent in the personal space. */
export const CREATE_AGENT_TOUR: TourDefinition = {
  id: "create-agent",
  version: 6,
  group: "discover",
  icon: "smart_toy",
  spansPages: true,
  steps: [
    { key: "intro", helpPage: "features/agents" },
    ...toPersonalSpace({ page: TOUR_ANCHORS.agentsPage, nav: TOUR_ANCHORS.navAgents }),
    ...agentCreationSteps(AGENT_TEXTS),
  ],
};

const CHAT_INSPECTION_PANELS = [
  TOUR_ANCHORS.chatPromptPreview,
  TOUR_ANCHORS.chatTraceDetails,
  TOUR_ANCHORS.chatSourceDetails,
];

function finishChatDemo(allowSend: NonNullable<TourStep["allowSend"]>): TourStep[] {
  return [
    {
      key: "sendMessage",
      textFrom: "rag",
      anchor: TOUR_ANCHORS.chatSend,
      side: "top",
      lazy: true,
      allowSend,
      allowedAnchors: [TOUR_ANCHORS.chatPromptPreview],
      continueWhenShown: TOUR_ANCHORS.chatUserMessage,
      showPrevious: true,
    },
    {
      key: "waitAnswer",
      textFrom: "rag",
      anchor: TOUR_ANCHORS.chatConversation,
      waitFor: true,
      keepFocus: true,
      waitBesideChat: true,
      allowedAnchors: CHAT_INSPECTION_PANELS,
      continueWhenShown: TOUR_ANCHORS.chatAnswer,
    },
  ];
}

/** A whole path, from anywhere, to a first prompt in the personal space, then a test. */
export const PROMPTS_TOUR: TourDefinition = {
  id: "prompts",
  version: 4,
  group: "discover",
  icon: "edit_note",
  spansPages: true,
  steps: [
    { key: "intro", helpPage: "features/prompts" },
    ...toPersonalSpace({ page: TOUR_ANCHORS.promptsPage, nav: TOUR_ANCHORS.navPrompts }),
    { key: "create", anchor: TOUR_ANCHORS.promptCreate, side: "bottom", waitFor: true, clickToContinue: true },
    {
      key: "form",
      anchor: TOUR_ANCHORS.promptModal,
      side: "left",
      waitFor: true,
      helpPage: "features/commands",
      suggestions: ["name", "command", "description", "text"],
    },
    {
      key: "submit",
      anchor: TOUR_ANCHORS.promptSubmit,
      side: "top",
      lazy: true,
      continueWhenGone: true,
      showPrevious: true,
    },
    { key: "goAgents", anchor: TOUR_ANCHORS.navAgents, side: "right", waitFor: true, clickToContinue: true },
    {
      key: "openAgent",
      anchor: TOUR_ANCHORS.agentList,
      side: "top",
      waitFor: true,
      continueWhenShown: TOUR_ANCHORS.chatComposer,
    },
    {
      key: "typeSlash",
      anchor: TOUR_ANCHORS.chatComposer,
      side: "bottom",
      waitFor: true,
      keepFocus: true,
      allowedAnchors: [TOUR_ANCHORS.chatCommandMenu],
      continueWhenShown: [TOUR_ANCHORS.chatCommandMenu, TOUR_ANCHORS.chatSelectedPrompt],
    },
    {
      key: "selectPrompt",
      anchor: TOUR_ANCHORS.chatComposer,
      side: "bottom",
      waitFor: true,
      keepFocus: true,
      allowedAnchors: [TOUR_ANCHORS.chatCommandMenu, TOUR_ANCHORS.chatPromptPreview],
      continueWhenShown: TOUR_ANCHORS.chatSelectedPrompt,
      showNext: "always",
    },
    {
      key: "sendExample",
      anchor: TOUR_ANCHORS.chatComposer,
      side: "top",
      waitFor: true,
      keepFocus: true,
      allowSend: "withDemoPrompt",
      allowedAnchors: [TOUR_ANCHORS.chatPromptPreview],
      suggestions: ["example"],
      continueWhenShown: TOUR_ANCHORS.chatUserMessage,
      showNext: "always",
      showPrevious: true,
    },
    ...finishChatDemo("withDemoPrompt"),
    {
      key: "answer",
      anchor: TOUR_ANCHORS.chatAnswer,
      side: "top",
      waitFor: true,
      lookOnly: true,
      allowedAnchors: CHAT_INSPECTION_PANELS,
    },
  ],
};

/** A whole path, from anywhere, to a first page of the personal space's wiki. */
export const WIKI_TOUR: TourDefinition = {
  id: "wiki",
  version: 4,
  group: "discover",
  icon: "book_2",
  requiresFeature: CAP_TEAM_WIKI,
  spansPages: true,
  steps: [
    { key: "intro" },
    ...toPersonalSpace({ page: TOUR_ANCHORS.wikiTree, nav: TOUR_ANCHORS.navWiki }),
    { key: "tree", anchor: TOUR_ANCHORS.wikiTree, side: "right", waitFor: true },
    { key: "newPage", anchor: TOUR_ANCHORS.wikiNewPage, side: "right", waitFor: true, clickToContinue: true },
    {
      key: "title",
      anchor: TOUR_ANCHORS.wikiNewPageDialog,
      side: "bottom",
      waitFor: true,
      suggestions: ["title"],
      continueWhenGone: true,
    },
    { key: "edit", anchor: TOUR_ANCHORS.wikiEdit, side: "bottom", waitFor: true, clickToContinue: true },
    {
      key: "content",
      anchor: TOUR_ANCHORS.wikiEditor,
      side: "left",
      waitFor: true,
      suggestions: ["content"],
      continueWhenGone: true,
    },
    { key: "rules", anchor: TOUR_ANCHORS.wikiRules, side: "right", waitFor: true },
  ],
};

const notInAFolder = (onScreen: OnScreen) => !onScreen(TOUR_ANCHORS.resourcesUpload);

/**
 * Consulting documents: the intro sets RAG (resources an agent searches) against an
 * attachment (one conversation); the tour then walks through RAG.
 */
export const RAG_TOUR: TourDefinition = {
  id: "rag",
  version: 8,
  group: "discover",
  icon: "description",
  requiresFeature: CAP_DOCUMENT_ACCESS,
  spansPages: true,
  steps: [
    { key: "intro", helpPage: "guides/build-rag-assistant" },
    { key: "download", download: "aurora-station-discoveries.md" },
    ...toPersonalSpace({ page: TOUR_ANCHORS.resourcesPage, nav: TOUR_ANCHORS.navResources }),
    {
      key: "newFolder",
      anchor: TOUR_ANCHORS.resourcesNewFolder,
      side: "bottom",
      waitFor: true,
      clickToContinue: true,
      when: notInAFolder,
    },
    {
      key: "folderName",
      anchor: TOUR_ANCHORS.folderModal,
      side: "right",
      waitFor: true,
      suggestions: ["name"],
      continueWhenGone: true,
      when: notInAFolder,
    },
    {
      key: "openFolder",
      anchor: TOUR_ANCHORS.resourcesExplorer,
      side: "top",
      waitFor: true,
      continueWhenShown: TOUR_ANCHORS.resourcesUpload,
      when: notInAFolder,
    },
    { key: "upload", anchor: TOUR_ANCHORS.resourcesUpload, side: "bottom", waitFor: true, clickToContinue: true },
    { key: "drop", anchor: TOUR_ANCHORS.uploadDrawer, side: "right", waitFor: true, continueWhenGone: true },
    { key: "processing" },
    { key: "goAgents", anchor: TOUR_ANCHORS.navAgents, side: "right", waitFor: true, clickToContinue: true },
    ...agentCreationSteps("rag", { withAssistant: false }),
    {
      key: "openAgent",
      anchor: TOUR_ANCHORS.agentList,
      side: "top",
      waitFor: true,
      continueWhenShown: TOUR_ANCHORS.chatComposer,
    },
    {
      key: "ask",
      anchor: TOUR_ANCHORS.chatComposer,
      side: "top",
      waitFor: true,
      keepFocus: true,
      allowSend: true,
      suggestions: ["question"],
      continueWhenShown: TOUR_ANCHORS.chatUserMessage,
      showNext: "always",
    },
    ...finishChatDemo(true),
    // Shown, not usable yet: the walkthrough ends before the user explores the answer.
    {
      key: "answer",
      anchor: TOUR_ANCHORS.chatAnswer,
      side: "top",
      waitFor: true,
      lookOnly: true,
      allowedAnchors: CHAT_INSPECTION_PANELS,
    },
    {
      key: "sources",
      anchor: TOUR_ANCHORS.chatSources,
      side: "top",
      lazy: true,
      lookOnly: true,
      allowedAnchors: CHAT_INSPECTION_PANELS,
    },
    {
      key: "trace",
      anchor: TOUR_ANCHORS.chatTrace,
      side: "bottom",
      lazy: true,
      lookOnly: true,
      allowedAnchors: CHAT_INSPECTION_PANELS,
    },
  ],
};

/** Shown after a skipped starter tour: where to replay the tutorial. Not listed anywhere. */
export const REPLAY_HINT: TourDefinition = {
  id: "replay-hint",
  version: 1,
  doneKey: "rework.onboarding.gotIt",
  steps: [{ key: "profile", anchor: TOUR_ANCHORS.profileMenu, side: "right" }],
};

export const TUTORIAL_MENU_HINT: TourDefinition = {
  id: "tutorial-menu",
  version: 1,
  page: TOUR_ANCHORS.profileMenu,
  hideProgress: true,
  focusTarget: true,
  steps: [
    {
      key: "profile",
      anchor: TOUR_ANCHORS.profileMenu,
      side: "right",
      continueWhenShown: TOUR_ANCHORS.profileTutorial,
    },
    {
      key: "tutorial",
      anchor: TOUR_ANCHORS.profileTutorial,
      side: "right",
      waitFor: true,
      clickToContinue: true,
    },
  ],
};

/** Played in order at first sign-in: a tour only starts once every tour before it is done. */
export const STARTER_TOURS: readonly TourDefinition[] = [WELCOME_TOUR, CHAT_TOUR];

export const CONVERSATION_TRACES_FEATURE = "conversation-traces";

const CONVERSATION_TRACES_TOUR: TourDefinition = {
  id: "conversation-traces",
  version: 1,
  group: "discover",
  icon: "find_in_page",
  page: TOUR_ANCHORS.conversationTraces,
  requiresFeature: CONVERSATION_TRACES_FEATURE,
  whereKey: "rework.onboarding.where.conversationTraces",
  steps: [{ key: "outcomes", anchor: TOUR_ANCHORS.conversationTraceResults, side: "top", lookOnly: true }],
};

export const CAPABILITY_PACKS_FEATURE = "capability-packs";

const capabilityPacks = TOOL_PACK_SECTIONS.flatMap(({ packs }) => packs);
const attachmentMemberIds = new Set(
  capabilityPacks
    .find(({ documentSource }) => documentSource === DOC_ACCESS_ATTACHMENTS)
    ?.includes.map(({ capabilityId }) => capabilityId),
);
const teamMembers =
  capabilityPacks.find(({ documentSource }) => documentSource === DOC_ACCESS_TEAM_DOCUMENTS)?.includes ?? [];
const documentTools = [
  ...teamMembers.filter(({ capabilityId }) => attachmentMemberIds.has(capabilityId)),
  ...teamMembers.filter(({ capabilityId }) => !attachmentMemberIds.has(capabilityId)),
];

function packToolDetails(members: readonly ToolPackIncludedCapability[]): TourStep["details"] {
  return members.map(({ capabilityId, labelKey }) => ({
    id: capabilityId,
    labelKey:
      capabilityId === CAP_DOCUMENT_ACCESS ? "rework.onboarding.capability-packs.documentTools.search" : labelKey,
    bodyKey: `rework.onboarding.capability-packs.details.${capabilityId}`,
  }));
}

export const CAPABILITY_PACKS_TOUR: TourDefinition = {
  id: CAPABILITY_PACKS_FEATURE,
  version: 1,
  group: "discover",
  icon: "extension",
  requiresFeature: CAPABILITY_PACKS_FEATURE,
  spansPages: true,
  hideProgress: true,
  steps: [
    { key: "intro", helpPage: "features/capabilities" },
    ...toPersonalSpace({ page: TOUR_ANCHORS.agentsPage, nav: TOUR_ANCHORS.navAgents }),
    {
      key: "create",
      textFrom: "create-agent",
      anchor: TOUR_ANCHORS.agentCreate,
      side: "bottom",
      waitFor: true,
      clickToContinue: true,
    },
    {
      key: "template",
      anchor: TOUR_ANCHORS.agentCapabilityTemplate,
      side: "right",
      waitFor: true,
      clickToContinue: true,
    },
    {
      key: "capabilities",
      anchor: TOUR_ANCHORS.agentCapabilitiesTab,
      side: "bottom",
      waitFor: true,
      clickToContinue: true,
    },
    ...capabilityPacks.flatMap((pack): TourStep[] => {
      const packAnchor = `${TOUR_ANCHORS.agentCapabilityPack}:${pack.id}` as const;
      const step: TourStep = {
        key: `packs.${pack.id}`,
        titleKey: pack.titleKey,
        anchor: pack.documentSource ? TOUR_ANCHORS.agentDocumentPacks : packAnchor,
        side: "left",
        lazy: true,
        lookOnly: true,
        ...(pack.documentSource ? { allowedAnchors: [packAnchor] } : { details: packToolDetails(pack.includes) }),
      };
      if (pack.documentSource !== DOC_ACCESS_TEAM_DOCUMENTS) return [step];
      return [
        step,
        {
          key: "documentTools",
          anchor: TOUR_ANCHORS.agentDocumentPacks,
          side: "left",
          lazy: true,
          lookOnly: true,
          details: packToolDetails(documentTools),
        },
      ];
    }),
    {
      key: "advanced",
      anchor: TOUR_ANCHORS.agentAdvancedCapabilities,
      side: "left",
      lazy: true,
      helpPage: "features/capabilities",
    },
  ],
};

export const CAPABILITY_SETTINGS_TOUR: TourDefinition = {
  id: CAPABILITY_SETTINGS_FEATURE,
  version: 1,
  group: "discover",
  icon: "tune",
  requiresFeature: CAPABILITY_SETTINGS_FEATURE,
  spansPages: true,
  hideProgress: true,
  steps: [
    { key: "intro", helpPage: "features/capabilities" },
    ...toPersonalSpace({ page: TOUR_ANCHORS.agentsPage, nav: TOUR_ANCHORS.navAgents }).map(
      (step): TourStep => ({ ...step, textFrom: CAPABILITY_PACKS_FEATURE }),
    ),
    {
      key: "create",
      textFrom: "create-agent",
      anchor: TOUR_ANCHORS.agentCreate,
      side: "bottom",
      waitFor: true,
      clickToContinue: true,
    },
    {
      key: "template",
      anchor: TOUR_ANCHORS.agentTemplates,
      side: "right",
      waitFor: true,
      continueWhenShown: TOUR_ANCHORS.agentCapabilitiesTab,
    },
    {
      key: "capabilities",
      textFrom: CAPABILITY_PACKS_FEATURE,
      anchor: TOUR_ANCHORS.agentCapabilitiesTab,
      side: "bottom",
      waitFor: true,
      clickToContinue: true,
    },
    {
      key: "advanced",
      anchor: TOUR_ANCHORS.agentAdvancedCapabilities,
      side: "left",
      waitFor: true,
      continueWhenShown: TOUR_ANCHORS.agentAdvancedCapabilityList,
      nextClick: TOUR_ANCHORS.agentAdvancedCapabilities,
      focusAnchor: true,
    },
    { key: "finish", anchor: TOUR_ANCHORS.agentAdvancedCapabilities, side: "left", lazy: true, lookOnly: true },
  ],
};

export function prepareCapabilitySettingsTour(templates: readonly AgentTemplateSummary[]): TourDefinition {
  const { steps } = CAPABILITY_SETTINGS_TOUR;
  return {
    ...CAPABILITY_SETTINGS_TOUR,
    steps: [...steps.slice(0, -1), ...capabilitySettingsSteps(templates), ...steps.slice(-1)],
  };
}

const INITIAL_DISCOVER_TOURS: readonly TourDefinition[] = [
  ADVANCED_CHAT_TOUR,
  TEAM_TOUR,
  PERSONAL_SPACE_TOUR,
  CREATE_AGENT_TOUR,
  RAG_TOUR,
  PROMPTS_TOUR,
  WIKI_TOUR,
];

/** Add subsequent tours here so existing accounts get a one-time Discover offer. */
export const NEW_DISCOVER_TOURS: readonly TourDefinition[] = [
  CONVERSATION_TRACES_TOUR,
  CAPABILITY_PACKS_TOUR,
  CAPABILITY_SETTINGS_TOUR,
];

export const DISCOVER_TOURS: readonly TourDefinition[] = [...INITIAL_DISCOVER_TOURS, ...NEW_DISCOVER_TOURS];

export function isOffered(tour: TourDefinition, features: ReadonlySet<string>, loaded: boolean): boolean {
  if (!tour.requiresFeature) return true;
  const required = Array.isArray(tour.requiresFeature) ? tour.requiresFeature : [tour.requiresFeature];
  return loaded && required.every((feature) => features.has(feature));
}

export const LISTED_TOURS: readonly TourDefinition[] = [...STARTER_TOURS, ...DISCOVER_TOURS];

export const findTour = (id: string): TourDefinition | undefined => LISTED_TOURS.find((tour) => tour.id === id);
