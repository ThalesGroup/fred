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

/** Simple-view packs map user-facing switches to the agent's capability selection.
 * The two document packs each turn on one `document_access` source.
 */

/** One line in a pack's expandable "included capabilities" list. */
export interface ToolPackIncludedCapability {
  /** Backend capability id, checked against the team's `available_capabilities`
   *  to render the admin-enabled (success) / not-enabled (error) badge. */
  capabilityId: string;
  /** i18n key for the display label. Reuses the capability's own existing name
   *  key (set in the #2220 copy pass) — no duplicated strings. */
  labelKey: string;
}

export interface ToolPack {
  /** Stable UI-only pack id (not a backend id). */
  id: string;
  /** Material Symbols icon name (rendered 48px, on-surface). */
  icon: string;
  titleKey: string;
  descriptionKey: string;
  /** Capabilities shown in the pack's expandable list, each with an admin-status
   *  badge. Display only — activation is driven by the fields below. */
  includes: ToolPackIncludedCapability[];
  /** Capability ids selected by this pack when available to the team. */
  enablesCapabilityIds: string[];
  /** The `document_access` source this pack turns on. */
  documentSource?: DocumentSource;
}

export interface ToolPackSection {
  /** Stable UI-only section id. */
  id: string;
  titleKey: string;
  packs: ToolPack[];
}

// --- Backend capability ids these packs map onto (verified against the runtime
//     manifests). Named constants so a rename surfaces here
//     rather than in scattered string literals; also consumed by toolPackLogic. ---
export const CAP_DOCUMENT_ACCESS = "document_access";
export const CAP_DOCUMENT_SUMMARIZE = "document_summarize";
// A corpus search mode, not a reading tool: Knowledge Flow runs it over the
// corpus targets and never the conversation's attachments, so only the Team
// documents pack grants it.
export const CAP_DOCUMENT_SIMILARITY = "document_similarity";
// Writes in the conversation's space, each one after the person's approval.
export const CAP_DOCUMENT_ORGANIZATION = "document_organization";
// Native capability: selection and configuration use this stable ID.
export const CAP_TABULAR = "mcp-knowledge-flow-mcp-tabular";
export const CAP_WRITABLE_DOCUMENT = "writable_document";
export const CAP_WORD_TEMPLATE = "word_template";
export const CAP_PPT_FILLER = "ppt_filler";
export const CAP_PPT_BUILDER = "ppt_builder";
export const CAP_HTML_ARTIFACT = "html_artifact";
export const CAP_SPREADSHEET = "spreadsheet";
export const CAP_AGENT_DELEGATION = "agent_delegation";

// Both document packs grant the reading tools; Advanced keeps separate toggles.
export const CAP_DOCUMENT_VERBATIM = "document_verbatim";
export const CAP_DOCUMENT_EXTRACT = "document_extract";
export const CAP_TEAM_WIKI = "team_wiki";
export const CAP_MEMORY = "memory";
export const CAP_BUSINESS_PROCESS = "business_process";
export const CAP_PROJECT_PROCESS = "project_process";

/** Capabilities shown with a Beta badge; hard-coded until they declare their own maturity. */
export const BETA_CAPABILITY_IDS: ReadonlySet<string> = new Set([
  CAP_PPT_BUILDER,
  CAP_SPREADSHEET,
  CAP_WORD_TEMPLATE,
  CAP_BUSINESS_PROCESS,
  CAP_PROJECT_PROCESS,
]);

/** `document_access` source keys, one per document pack. */
export const DOC_ACCESS_ATTACHMENTS = "attachments";
export const DOC_ACCESS_TEAM_DOCUMENTS = "team_documents";
export type DocumentSource = typeof DOC_ACCESS_ATTACHMENTS | typeof DOC_ACCESS_TEAM_DOCUMENTS;

const CAP_WEB_RESEARCH = "web_research";
const PACK_TEAM_WIKI = "team_wiki";

const SHARED_DOCUMENT_INCLUDES: ToolPackIncludedCapability[] = [
  { capabilityId: CAP_DOCUMENT_ACCESS, labelKey: "capability.document_access.name" },
  { capabilityId: CAP_DOCUMENT_SUMMARIZE, labelKey: "capability.document_summarize.name" },
];
const READING_INCLUDES: ToolPackIncludedCapability[] = [
  { capabilityId: CAP_DOCUMENT_VERBATIM, labelKey: "capability.document_verbatim.name" },
  { capabilityId: CAP_DOCUMENT_EXTRACT, labelKey: "capability.document_extract.name" },
];
const SIMILARITY_INCLUDE: ToolPackIncludedCapability = {
  capabilityId: CAP_DOCUMENT_SIMILARITY,
  labelKey: "capability.document_similarity.name",
};
const ATTACHMENTS_INCLUDES = [...SHARED_DOCUMENT_INCLUDES, ...READING_INCLUDES];
const TEAM_DOCUMENTS_INCLUDES = [...SHARED_DOCUMENT_INCLUDES, SIMILARITY_INCLUDE, ...READING_INCLUDES];
// The space's documents can also be organized: only this pack grants it, not packs reusing its reading tools.
const TEAM_DOCUMENTS_PACK_INCLUDES: ToolPackIncludedCapability[] = [
  ...TEAM_DOCUMENTS_INCLUDES,
  { capabilityId: CAP_DOCUMENT_ORGANIZATION, labelKey: "capability.document_organization.name" },
];

export const TOOL_PACK_SECTIONS: ToolPackSection[] = [
  {
    id: "data_knowledge",
    titleKey: "rework.teams.formAgent.capabilities.sections.dataKnowledge",
    packs: [
      {
        id: DOC_ACCESS_ATTACHMENTS,
        icon: "attach_file",
        titleKey: "rework.teams.formAgent.capabilities.packs.attachments.title",
        descriptionKey: "rework.teams.formAgent.capabilities.packs.attachments.description",
        includes: ATTACHMENTS_INCLUDES,
        enablesCapabilityIds: ATTACHMENTS_INCLUDES.map((entry) => entry.capabilityId),
        documentSource: DOC_ACCESS_ATTACHMENTS,
      },
      {
        id: DOC_ACCESS_TEAM_DOCUMENTS,
        icon: "database",
        titleKey: "rework.teams.formAgent.capabilities.packs.teamDocuments.title",
        descriptionKey: "rework.teams.formAgent.capabilities.packs.teamDocuments.description",
        includes: TEAM_DOCUMENTS_PACK_INCLUDES,
        enablesCapabilityIds: TEAM_DOCUMENTS_PACK_INCLUDES.map((entry) => entry.capabilityId),
        documentSource: DOC_ACCESS_TEAM_DOCUMENTS,
      },
      {
        id: CAP_WEB_RESEARCH,
        icon: "travel_explore",
        titleKey: "capability.web_research.name",
        descriptionKey: "capability.web_research.description",
        includes: [{ capabilityId: CAP_WEB_RESEARCH, labelKey: "capability.web_research.name" }],
        enablesCapabilityIds: [CAP_WEB_RESEARCH],
      },
      {
        id: CAP_TABULAR,
        icon: "table_chart",
        titleKey: "mcp.servers.tabular.name",
        descriptionKey: "mcp.servers.tabular.description",
        includes: [{ capabilityId: CAP_TABULAR, labelKey: "mcp.servers.tabular.name" }],
        enablesCapabilityIds: [CAP_TABULAR],
      },
      {
        // Same icon as the wiki's own entry in the team navigation panel, so the
        // pack and the thing it grants access to read as one feature.
        id: PACK_TEAM_WIKI,
        icon: "book_2",
        titleKey: "rework.teams.formAgent.capabilities.packs.teamWiki.title",
        descriptionKey: "rework.teams.formAgent.capabilities.packs.teamWiki.description",
        includes: [{ capabilityId: CAP_TEAM_WIKI, labelKey: "capability.team_wiki.name" }],
        enablesCapabilityIds: [CAP_TEAM_WIKI],
      },
      {
        id: CAP_BUSINESS_PROCESS,
        icon: "fact_check",
        titleKey: "capability.business_process.name",
        descriptionKey: "capability.business_process.description",
        includes: [
          { capabilityId: CAP_BUSINESS_PROCESS, labelKey: "capability.business_process.name" },
          ...TEAM_DOCUMENTS_INCLUDES,
          { capabilityId: CAP_TEAM_WIKI, labelKey: "capability.team_wiki.name" },
        ],
        enablesCapabilityIds: [
          CAP_BUSINESS_PROCESS,
          ...TEAM_DOCUMENTS_INCLUDES.map((entry) => entry.capabilityId),
          CAP_TEAM_WIKI,
        ],
      },
      {
        id: CAP_PROJECT_PROCESS,
        icon: "account_tree",
        titleKey: "capability.project_process.name",
        descriptionKey: "capability.project_process.description",
        includes: [{ capabilityId: CAP_PROJECT_PROCESS, labelKey: "capability.project_process.name" }],
        enablesCapabilityIds: [CAP_PROJECT_PROCESS],
      },
      {
        // Pack id = capability id, so the form shows the capability's own settings under the switch.
        id: CAP_MEMORY,
        icon: "neurology",
        titleKey: "capability.memory.name",
        descriptionKey: "rework.teams.formAgent.capabilities.packs.memory.description",
        includes: [{ capabilityId: CAP_MEMORY, labelKey: "capability.memory.name" }],
        enablesCapabilityIds: [CAP_MEMORY],
      },
    ],
  },
  {
    id: "document_production",
    titleKey: "rework.teams.formAgent.capabilities.sections.documentProduction",
    packs: [
      {
        id: "word_document",
        icon: "description",
        titleKey: "capability.writable_document.name",
        descriptionKey: "capability.writable_document.description",
        includes: [{ capabilityId: CAP_WRITABLE_DOCUMENT, labelKey: "capability.writable_document.name" }],
        enablesCapabilityIds: [CAP_WRITABLE_DOCUMENT],
      },
      {
        // A second Word engine (fills the team's own .docx templates). Its own
        // pack, not part of "word_document": one switch turning both on would
        // hand the agent two overlapping sets of document tools.
        id: "word_template",
        icon: "article",
        titleKey: "rework.teams.formAgent.capabilities.packs.wordTemplate.title",
        descriptionKey: "rework.teams.formAgent.capabilities.packs.wordTemplate.description",
        includes: [{ capabilityId: CAP_WORD_TEMPLATE, labelKey: "capability.word_template.name" }],
        enablesCapabilityIds: [CAP_WORD_TEMPLATE],
      },
      {
        id: "powerpoint_document",
        icon: "slideshow",
        titleKey: "rework.teams.formAgent.capabilities.packs.powerpointDocument.title",
        descriptionKey: "rework.teams.formAgent.capabilities.packs.powerpointDocument.description",
        includes: [{ capabilityId: CAP_PPT_FILLER, labelKey: "capability.ppt_filler.name" }],
        enablesCapabilityIds: [CAP_PPT_FILLER],
      },
      {
        id: "presentation_builder",
        icon: "co_present",
        titleKey: "rework.teams.formAgent.capabilities.packs.presentationBuilder.title",
        descriptionKey: "rework.teams.formAgent.capabilities.packs.presentationBuilder.description",
        includes: [{ capabilityId: CAP_PPT_BUILDER, labelKey: "capability.ppt_builder.name" }],
        enablesCapabilityIds: [CAP_PPT_BUILDER],
      },
      {
        id: "spreadsheet",
        icon: "table_chart",
        titleKey: "rework.teams.formAgent.capabilities.packs.spreadsheet.title",
        descriptionKey: "rework.teams.formAgent.capabilities.packs.spreadsheet.description",
        includes: [{ capabilityId: CAP_SPREADSHEET, labelKey: "capability.spreadsheet.name" }],
        enablesCapabilityIds: [CAP_SPREADSHEET],
      },
      {
        id: "web_page",
        icon: "code",
        titleKey: "rework.teams.formAgent.capabilities.packs.webPage.title",
        descriptionKey: "rework.teams.formAgent.capabilities.packs.webPage.description",
        includes: [{ capabilityId: CAP_HTML_ARTIFACT, labelKey: "capability.html_artifact.name" }],
        enablesCapabilityIds: [CAP_HTML_ARTIFACT],
      },
    ],
  },
  {
    id: "orchestration",
    titleKey: "rework.teams.formAgent.capabilities.sections.orchestration",
    packs: [
      {
        id: CAP_AGENT_DELEGATION,
        icon: "hub",
        titleKey: "capability.agent_delegation.name",
        descriptionKey: "capability.agent_delegation.description",
        includes: [{ capabilityId: CAP_AGENT_DELEGATION, labelKey: "capability.agent_delegation.name" }],
        enablesCapabilityIds: [CAP_AGENT_DELEGATION],
      },
    ],
  },
];
