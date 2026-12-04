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

// Every element a guided tour points at carries `data-tour="<anchor>"`.
// Tours never use CSS classes or DOM structure, so restyling a page keeps them working.
export const TOUR_ANCHORS = {
  navPanel: "nav-panel",
  navHome: "nav-home",
  navMarketplace: "nav-marketplace",
  navHelp: "nav-help",
  profileMenu: "profile-menu",
  profileTutorial: "profile-tutorial",
  chatComposer: "chat-composer",
  chatActions: "chat-actions",
  chatPanels: "chat-panels",
  chatNewConversation: "chat-new-conversation",
  chatTools: "chat-tools",
  chatReasoning: "chat-reasoning",
  chatTrace: "chat-trace",
  chatTitle: "chat-title",
  chatTitleEditor: "chat-title-editor",
  chatUserMessage: "chat-user-message",
  chatSend: "chat-send",
  chatConversation: "chat-conversation",
  chatTraceDetails: "chat-trace-details",
  chatSourceDetails: "chat-source-details",
  chatAnswer: "chat-answer",
  chatSources: "chat-sources",
  chatCommandMenu: "chat-command-menu",
  chatSelectedPrompt: "chat-selected-prompt",
  chatPromptPreview: "chat-prompt-preview",
  chatSkills: "chat-skills",
  homeTeamList: "home-team-list",
  teamHeader: "team-header",
  personalHeader: "personal-header",
  navAgents: "nav-agents",
  navResources: "nav-resources",
  navPrompts: "nav-prompts",
  navWiki: "nav-wiki",
  conversations: "conversations",
  teamSettings: "team-settings",
  personalUsage: "personal-usage",
  agentsPage: "agents-page",
  agentCreate: "agent-create",
  agentList: "agent-list",
  promptsPage: "prompts-page",
  promptCreate: "prompt-create",
  promptFilters: "prompt-filters",
  wikiTree: "wiki-tree",
  wikiNewPage: "wiki-new-page",
  wikiRules: "wiki-rules",
  wikiReview: "wiki-review",
  personalSpaceEntry: "personal-space-entry",
  agentFormBody: "agent-form-body",
  agentModal: "agent-modal",
  agentGeneral: "agent-general",
  agentPromptsTab: "agent-prompts-tab",
  agentCapabilitiesTab: "agent-capabilities-tab",
  agentCommitmentsTab: "agent-commitments-tab",
  agentSubmit: "agent-submit",
  promptModal: "prompt-modal",
  promptSubmit: "prompt-submit",
  wikiNewPageDialog: "wiki-new-page-dialog",
  wikiEditor: "wiki-editor",
  uploadDrawer: "upload-drawer",
  resourcesPage: "resources-page",
  resourcesNewFolder: "resources-new-folder",
  folderModal: "folder-modal",
  resourcesExplorer: "resources-explorer",
  resourcesUpload: "resources-upload",
  agentTemplates: "agent-templates",
  agentCapabilityTemplate: "agent-capability-template",
  agentCapabilityPack: "agent-capability-pack",
  agentCapabilityPackContents: "agent-capability-pack-contents",
  agentAdvancedCapabilities: "agent-advanced-capabilities",
  agentCapabilityCard: "agent-capability-card",
  agentCapabilityOpen: "agent-capability-open",
  agentCapabilityConfig: "agent-capability-config",
  agentCapabilityDisclosure: "agent-capability-disclosure",
  agentCapabilityAdvanced: "agent-capability-advanced",
  agentCapabilityField: "agent-capability-field",
  agentCapabilityGroup: "agent-capability-group",
  agentCapabilityOptions: "agent-capability-options",
  agentAdvancedCapabilityList: "agent-advanced-capability-list",
  agentAssistant: "agent-assistant",
  agentInstructions: "agent-instructions",
  agentCommitments: "agent-commitments",
  wikiEdit: "wiki-edit",
  agentCapabilities: "agent-capabilities",
  agentTeamDocumentsRequired: "agent-team-documents-required",
  conversationTraces: "conversation-traces",
  conversationTraceResults: "conversation-trace-results",
} as const;

type StaticTourAnchor = (typeof TOUR_ANCHORS)[keyof typeof TOUR_ANCHORS];
export type TourAnchor = StaticTourAnchor | `${AgentCapabilityAnchor}:${string}`;

type AgentCapabilityAnchor = (typeof TOUR_ANCHORS)[
  | "agentCapabilityPack"
  | "agentCapabilityPackContents"
  | "agentCapabilityCard"
  | "agentCapabilityOpen"
  | "agentCapabilityConfig"
  | "agentCapabilityDisclosure"
  | "agentCapabilityAdvanced"
  | "agentCapabilityGroup"
  | "agentCapabilityField"];

export const tourAnchorSelector = (anchor: TourAnchor): string =>
  `[data-tour="${anchor.replace(/["\\\r\n\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `)}"]`;
