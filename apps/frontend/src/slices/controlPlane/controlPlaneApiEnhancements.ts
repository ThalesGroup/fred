// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { FetchArgs, FetchBaseQueryMeta, FetchBaseQueryError, QueryReturnValue } from "@reduxjs/toolkit/query";
import {
  controlPlaneApi,
  type PromptSummary,
  type HomeAgent,
  type OrganizationHomeCandidatesApiArg,
  type MarketplaceEntrySummary,
  type MarketplaceEntryPage,
  type MarketplaceEntriesApiArg,
  type ProposalSummary,
  type MarketplaceProposalsApiArg,
  type Marketplace,
  type ProposalSpace,
  type MarketplaceProposalSpacesApiArg,
  type MarketplacesApiArg,
  type ListPromptsApiArg,
  type ListPromptCategoriesApiArg,
  type ManagedAgentInstanceSummary,
  type PromptCategory,
  type OrganizationDetail,
  type Allowed,
  type SpaceCheck,
  type AgentActionKind,
  type ResourceActivation,
  type ListResourceActivationsApiArg,
} from "./controlPlaneOpenApi";

import { watchAccessEvents } from "./accessEvents";
import { KeyCloakService } from "../../security/KeycloakService";

async function readAvatar(response: Response) {
  if (!response.ok) return response.json();
  if (response.status === 204) return "";
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// All avatar owners use the same authenticated binary transport and serializable cache.
function avatarQuery<Arg>(query: (arg: Arg) => string | FetchArgs) {
  return (arg: Arg): FetchArgs => {
    const request = query(arg);
    return { ...(typeof request === "string" ? { url: request } : request), responseHandler: readAvatar };
  };
}

type CatalogDefinition = typeof controlPlaneApi.endpoints.listPrompts.Types.QueryDefinition;
type CatalogPage<Item> = { items: Item[]; next_cursor: string | null };

// One bounded traversal for space resource catalogs. No partial success.
function catalogQuery<
  Item,
  Args extends { after?: string; sort?: string } = ListPromptsApiArg,
  Page extends CatalogPage<Item> = CatalogPage<Item>,
>(
  query: (args: Args) => ReturnType<NonNullable<CatalogDefinition["query"]>>,
  key: (item: Item) => string,
): (
  args: Args,
  api: Parameters<NonNullable<CatalogDefinition["queryFn"]>>[1],
  extra: Parameters<NonNullable<CatalogDefinition["queryFn"]>>[2],
  baseQuery: Parameters<NonNullable<CatalogDefinition["queryFn"]>>[3],
) => Promise<QueryReturnValue<Page, FetchBaseQueryError>> {
  return async (args, api, _extra, baseQuery) => {
    const items = new Map<string, Item>();
    let after = args.after;
    const deadline = Date.now() + 60_000;
    // Allow all 3 x 4096 organization activation decisions (123 pages of 100).
    // Keep growing catalogs bounded; reaching the limit never publishes partial data.
    for (let page = 0; page < 128; page++) {
      if (api.signal.aborted) return { error: { status: "CUSTOM_ERROR", error: "aborted" } };
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { error: { status: "TIMEOUT_ERROR", error: "resource_catalog_timeout" } };
      const request = query({ ...args, after });
      // One budget for the page, including token refresh and its HTTP retry.
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<Awaited<ReturnType<typeof baseQuery>>>((resolve) => {
        timer = setTimeout(
          () => {
            controller.abort(new DOMException("resource_catalog_timeout", "TimeoutError"));
            resolve({ error: { status: "TIMEOUT_ERROR", error: "resource_catalog_timeout" } });
          },
          Math.min(15_000, remaining),
        );
      });
      try {
        const result = await Promise.race([
          baseQuery({
            ...(typeof request === "string" ? { url: request } : request),
            signal: AbortSignal.any([api.signal, controller.signal]),
          }),
          timeout,
        ]);
        if (Date.now() >= deadline) return { error: { status: "TIMEOUT_ERROR", error: "resource_catalog_timeout" } };
        if (result.error) return { error: result.error };
        const data = result.data as Page;
        // Ranking is applied by the owner before limit; Home requests one ranked page.
        if (args.sort === "usage") return { data };
        for (const prompt of data.items) items.set(key(prompt), prompt);
        if (data.next_cursor === null) return { data: { ...data, items: [...items.values()], next_cursor: null } };
        if (after !== undefined && data.next_cursor <= after) break;
        after = data.next_cursor;
      } finally {
        clearTimeout(timer);
      }
    }
    return { error: { status: "CUSTOM_ERROR", error: "resource_catalog_incomplete" } };
  };
}

const wikiTags = (_result: unknown, _error: unknown, { spaceId }: { spaceId: string }) => [
  { type: "Wiki" as const, id: spaceId },
];

// One memory per agent instance; a change from the chat card or the agent form
// refreshes both.
const agentMemoryTags = (_result: unknown, _error: unknown, { agentInstanceId }: { agentInstanceId: string }) => [
  { type: "AgentMemory" as const, id: agentInstanceId },
];

const marketplaceTags = (_result: unknown, _error: unknown, { marketplaceSpaceId }: { marketplaceSpaceId: string }) => [
  { type: "MarketplaceContent" as const, id: marketplaceSpaceId },
];

type MarketplaceMutationContext = Pick<
  Parameters<
    NonNullable<(typeof controlPlaneApi.endpoints.decideMarketplaceProposal.Types.MutationDefinition)["onQueryStarted"]>
  >[1],
  "dispatch" | "getState"
> & { queryFulfilled: Promise<unknown> };

// RTK's delayed tag invalidation can wait behind unrelated long-running requests.
// Refresh the visible catalogue after the command, and after any older read finishes.
async function refreshMarketplace(
  { marketplaceSpaceId }: { marketplaceSpaceId: string },
  { dispatch, getState, queryFulfilled }: MarketplaceMutationContext,
) {
  const actor = KeyCloakService.GetSessionIdentity();
  try {
    await queryFulfilled;
  } catch {
    /* A lost response can still have committed. */
  }
  if (actor !== KeyCloakService.GetSessionIdentity()) return;
  const state = getState() as Parameters<typeof controlPlaneApi.util.selectCachedArgsForQuery>[0];
  await Promise.all([
    ...controlPlaneApi.util
      .selectCachedArgsForQuery(state, "marketplaceEntries")
      .filter(
        (args) =>
          args.marketplaceSpaceId === marketplaceSpaceId &&
          (!("__cpSessionIdentity" in args) || args.__cpSessionIdentity === actor),
      )
      .map(async (args) => {
        await dispatch(controlPlaneApi.util.getRunningQueryThunk("marketplaceEntries", args));
        if (actor === KeyCloakService.GetSessionIdentity()) {
          const request = dispatch(controlPlaneApi.endpoints.marketplaceEntries.initiate(args, { forceRefetch: true }));
          try {
            await request;
          } finally {
            request.unsubscribe();
          }
        }
      }),
    ...controlPlaneApi.util
      .selectCachedArgsForQuery(state, "marketplaceProposals")
      .filter(
        (args) =>
          args.marketplaceSpaceId === marketplaceSpaceId &&
          (!("__cpSessionIdentity" in args) || args.__cpSessionIdentity === actor),
      )
      .map(async (args) => {
        await dispatch(controlPlaneApi.util.getRunningQueryThunk("marketplaceProposals", args));
        if (actor === KeyCloakService.GetSessionIdentity()) {
          const request = dispatch(
            controlPlaneApi.endpoints.marketplaceProposals.initiate(args, { forceRefetch: true }),
          );
          try {
            await request;
          } finally {
            request.unsubscribe();
          }
        }
      }),
  ]);
}

function invalidateTraceConsentChange(_result: unknown, error: unknown, { sessionId }: { sessionId: string }) {
  const consent = { type: "ConversationTraceConsent" as const, id: sessionId };
  // The server may have committed the change before its response was lost.
  return error ? [consent] : [consent, "ConversationTraceCatalog" as const];
}

const mcpInvalidates = (_result: unknown, _error: unknown, { spaceId }: { spaceId: string }) =>
  [
    { type: "McpConnections", id: spaceId },
    "McpOAuthConnections",
    { type: "OrganizationCapabilities", id: spaceId },
    { type: "OrganizationAgents", id: spaceId },
    "AgentTemplates",
    "SpaceCapabilityPolicies",
  ] as const;

// What each write to a space's documents and folders changes, whether the person makes it
// or accepts an agent's proposal of it: accepting a card refreshes what the matching
// mutation does.
const WRITES = {
  "folder.create": ["Folders"],
  "folder.rename": ["Folders"],
  "folder.move": ["Folders", "Documents"],
  "folder.delete": ["Folders", "KnowledgeBases"],
  "document.copy": ["Documents", "DocumentUploads"],
  "document.version": ["Documents", "DocumentUploads"],
  "document.rename": ["Documents"],
  "document.move": ["Documents"],
  "document.delete": ["Documents"],
  "process.link_deliverable": ["ProjectProcess"],
  "process.change": ["ProjectProcess", "Wiki", "Folders"],
} as const satisfies Record<AgentActionKind, readonly string[]>;

const membershipTags = [
  "MySpaces",
  "SpaceAccess",
  "Marketplaces",
  "MarketplaceContent",
  "SpaceMembers",
  "TeamDirectory",
] as const;

// A change to another person does not normally change the current session.
// Recheck the actor after a refusal or an uncertain result. Always reconcile the
// roster at the end of a batch, including successful grants before a conflict.
function memberChangeTags(
  _result: unknown,
  error: FetchBaseQueryError | undefined,
  { id, user, deferRoster }: { id: string; user: string; deferRoster?: boolean },
) {
  const self = KeyCloakService.GetUserId?.();
  if (!self || user === self || (error && error.status !== 409 && error.status !== 422)) {
    return [...membershipTags, "TeamAvatar"] as const;
  }
  return deferRoster
    ? []
    : ([{ type: "SpaceMembers", id }, { type: "MemberDependency", id: user }, "TeamDirectory"] as const);
}

// The generator types binary fields as Blob, but sends the enclosing object as
// JSON. Adapt only the transport; URL, method, arguments and result stay generated.
export const enhancedControlPlaneApi = controlPlaneApi.enhanceEndpoints({
  addTagTypes: [
    "SsoSettings",
    "PersonalRetention",
    "AccessIdentity",
    "MemberDependency",
    "Notices",
    "SpaceContext",
    "SpaceContextChain",
    "UserContext",
    "PlatformUiSettings",
    "PlatformRoles",
    "ConversationTraceConsent",
    "ConversationTraceCatalog",
    "OrganizationHome",
    "Applications",
    "KnowledgeBases",
    "KnowledgeBaseServices",
    "KnowledgeBaseRuns",
    "UserAvatar",
    "TeamAvatar",
    "TeamDirectory",
    "SpaceMembers",
    "MySpaces",
    "OrganizationRegistry",
    "SpaceAccess",
    "Folders",
    "Documents",
    "DocumentUploads",
    "OrganizationAgents",
    "ResourceActivations",
    "OrganizationCapabilities",
    "OrganizationModels",
    "SpaceModels",
    "OrganizationPrompts",
    "AgentInstances",
    "Prompts",
    "MarketplaceContent",
    "Skills",
    "Marketplaces",
    "PromptCategories",
    "AgentTemplates",
    "Sessions",
    "InactiveSessions",
    "Attachments",
    "Wiki",
    "AgentMemory",
    "McpConnections",
    "McpOAuthConnections",
    "SpaceCapabilityPolicies",
    "Processes",
    "ProjectProcess",
    "AgentActions",
  ],
  endpoints: {
    activeNotices(endpoint) {
      const query = endpoint.query!;
      endpoint.query = undefined;
      endpoint.queryFn = catalogQuery<
        import("./controlPlaneOpenApi").Notice,
        import("./controlPlaneOpenApi").ActiveNoticesApiArg
      >(query, (notice) => notice.id);
      endpoint.providesTags = ["Notices", "MySpaces"];
      endpoint.keepUnusedDataFor = 0;
    },
    manageNotices: { providesTags: ["Notices", "MySpaces"], keepUnusedDataFor: 0 },
    createNotice: { invalidatesTags: (_result, error) => (error ? [] : ["Notices"]) },
    updateNotice: { invalidatesTags: (_result, error) => (error ? [] : ["Notices"]) },
    deleteNotice: { invalidatesTags: (_result, error) => (error ? [] : ["Notices"]) },
    acknowledgeNotice: { invalidatesTags: (_result, error) => (error ? [] : ["Notices"]) },
    // Team process list: creating, publishing or archiving changes its rows.
    processList: { providesTags: (_result, _error, { spaceId }) => [{ type: "Processes", id: spaceId }] },
    processGet: { providesTags: (_result, _error, { processId }) => [{ type: "Processes", id: processId }] },
    processCreate: {
      invalidatesTags: (_result, error, { spaceId }) => (error ? [] : [{ type: "Processes", id: spaceId }]),
    },
    // A saved draft changes the row's draft state. The detail is loaded once by
    // the editor and kept in sync from the save answers, so it is not refetched.
    processSaveDraft: {
      invalidatesTags: (_result, error, { spaceId }) => (error ? [] : [{ type: "Processes", id: spaceId }]),
    },
    processPublish: {
      invalidatesTags: (_result, error, { spaceId, processId }) =>
        error
          ? []
          : [
              { type: "Processes", id: spaceId },
              { type: "Processes", id: processId },
            ],
    },
    processArchive: {
      invalidatesTags: (_result, error, { spaceId, processId }) =>
        error
          ? []
          : [
              { type: "Processes", id: spaceId },
              { type: "Processes", id: processId },
            ],
    },
    // A project's process, refreshed for every reader once it changes. Its draft
    // saves are not listed: the editor keeps the draft from the save answers and
    // reloads it when it opens.
    processGetProject: {
      providesTags: (_result, _error, { spaceId }) => [{ type: "ProjectProcess", id: spaceId }],
    },
    processAct: {
      invalidatesTags: (_result, error, { spaceId }) => (error ? [] : [{ type: "ProjectProcess", id: spaceId }]),
    },
    processAssignRoles: {
      invalidatesTags: (_result, error, { spaceId }) => (error ? [] : [{ type: "ProjectProcess", id: spaceId }]),
    },
    // A project's process: associating counts in its team's list and gives the
    // project its overview (`has_process` in memberships); both associating and
    // applying may create `process/` agents in the project, and its Resources
    // folders and Wiki pages.
    processAssociate: {
      invalidatesTags: (_result, error, { spaceId }) =>
        error
          ? []
          : [
              "Processes",
              "MySpaces",
              { type: "ProjectProcess", id: spaceId },
              { type: "AgentInstances", id: spaceId },
              { type: "Wiki", id: spaceId },
              "Folders",
            ],
    },
    processApply: {
      invalidatesTags: (_result, error, { spaceId }) =>
        error
          ? []
          : [
              { type: "ProjectProcess", id: spaceId },
              { type: "AgentInstances", id: spaceId },
              { type: "Wiki", id: spaceId },
              "Folders",
            ],
    },
    // Creates the activity's page in the project wiki.
    processOpenActivityPage: {
      invalidatesTags: (_result, error, { spaceId }) =>
        error
          ? []
          : [
              { type: "ProjectProcess", id: spaceId },
              { type: "Wiki", id: spaceId },
            ],
    },
    platformUiSettings: { providesTags: ["PlatformUiSettings"] },
    setPlatformUiSettings: { invalidatesTags: (_result, error) => (error ? [] : ["PlatformUiSettings"]) },
    getTraceConsent: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    setTraceConsent: {
      invalidatesTags: (_result, error, { sessionId }) =>
        error ? [] : [{ type: "ConversationTraceConsent", id: sessionId }, "ConversationTraceCatalog"],
    },
    recordTraceConsent: {
      invalidatesTags: invalidateTraceConsentChange,
    },
    revokeTraceConsent: {
      invalidatesTags: invalidateTraceConsentChange,
    },
    getTraceIncidentOffer: {
      keepUnusedDataFor: 30,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    shareTraceIncident: {
      invalidatesTags: invalidateTraceConsentChange,
    },
    listConversationTraces: {
      providesTags: ["ConversationTraceCatalog"],
    },
    deleteConversationTraces: {
      invalidatesTags: (_result, error, { deleteConversationTracesRequest }) =>
        error
          ? []
          : [
              "ConversationTraceCatalog",
              ...deleteConversationTracesRequest.session_ids.map((id) => ({
                type: "ConversationTraceConsent" as const,
                id,
              })),
            ],
    },
    flushConversationTraceCaptures: {
      invalidatesTags: (_result, error) => (error ? [] : ["ConversationTraceCatalog", "ConversationTraceConsent"]),
    },
    getConversationTraceMaskedEvidence: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    getConversationTraceSseIndexPage: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    listConversationTraceFailures: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    listConversationTraceHttpAttempts: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    listConversationTraceModelCalls: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    listConversationTraceToolCalls: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    listConversationTraceSpans: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    listConversationTraceSseSegments: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    getConversationTrace: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    getConversationTraceHistory: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    getConversationTraceHttpEvidence: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },

    getConversationTraceSseFrame: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    getConversationTraceSseFramePage: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },

    getConversationTraceSseHeaders: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    getConversationTraceToolEvidence: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },
    getConversationTraceModelEvidence: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { sessionId }) => [{ type: "ConversationTraceConsent", id: sessionId }],
    },

    organizationResources: { keepUnusedDataFor: 0, providesTags: ["TeamDirectory"] },
    organizationHome: {
      providesTags: (_r, _e, { organizationId }) => [
        { type: "OrganizationHome", id: organizationId },
        "AgentInstances",
        "MySpaces",
        "OrganizationAgents",
      ],
      keepUnusedDataFor: 0,
    },
    // Projects of the home page: refreshed whenever one of their processes moves.
    organizationHomeProjects: {
      providesTags: (result) => [
        ...(result ?? []).map((project) => ({ type: "ProjectProcess" as const, id: project.space_id })),
        "MySpaces",
      ],
      keepUnusedDataFor: 0,
    },
    ssoSettings: {
      providesTags: (_r, _e, { organizationId }) => [{ type: "SsoSettings", id: organizationId }],
      keepUnusedDataFor: 0,
    },
    personalRetention: {
      providesTags: (_r, _e, { organizationId }) => [{ type: "PersonalRetention", id: organizationId }],
      keepUnusedDataFor: 0,
    },
    setPersonalRetention: {
      invalidatesTags: (_r, error, { organizationId }) =>
        error ? [] : [{ type: "PersonalRetention", id: organizationId }, "AccessIdentity"],
      extraOptions: { retryUnauthorized: false },
    },
    setSsoDiscovery: {
      invalidatesTags: (_r, error, { organizationId }) => (error ? [] : [{ type: "SsoSettings", id: organizationId }]),
      extraOptions: { retryUnauthorized: false },
    },
    setSsoRule: {
      invalidatesTags: (_r, error, { organizationId }) => (error ? [] : [{ type: "SsoSettings", id: organizationId }]),
      extraOptions: { retryUnauthorized: false },
    },
    organizationHomeSettings: {
      providesTags: (_r, _e, { organizationId }) => [
        { type: "OrganizationHome", id: organizationId },
        "AgentInstances",
        "MySpaces",
        "OrganizationAgents",
      ],
      keepUnusedDataFor: 0,
    },
    organizationHomeCandidates(endpoint) {
      const query = endpoint.query!;
      endpoint.query = undefined;
      endpoint.queryFn = catalogQuery<HomeAgent, OrganizationHomeCandidatesApiArg>(
        query,
        (agent) => agent.agent_instance_id,
      );
      endpoint.providesTags = ["AgentInstances", "MySpaces", "OrganizationAgents"];
      endpoint.keepUnusedDataFor = 0;
    },
    setOrganizationHome: {
      invalidatesTags: (_r, _e, { organizationId }) => [{ type: "OrganizationHome", id: organizationId }],
      extraOptions: { retryUnauthorized: false },
    },
    organizationKnowledgeBaseServices: { providesTags: ["KnowledgeBaseServices"] },
    registerKnowledgeBaseService: {
      invalidatesTags: ["KnowledgeBaseServices", "OrganizationCapabilities"],
      extraOptions: { retryUnauthorized: false },
    },
    updateKnowledgeBaseService: {
      invalidatesTags: ["KnowledgeBaseServices", "KnowledgeBases"],
      extraOptions: { retryUnauthorized: false },
    },
    availableKnowledgeBaseDefinitions: {
      providesTags: ["KnowledgeBases", "OrganizationCapabilities", "SpaceCapabilityPolicies"],
    },
    spaceKnowledgeBases: { providesTags: ["KnowledgeBases"], keepUnusedDataFor: 0 },
    createKnowledgeBase: { invalidatesTags: ["KnowledgeBases", "Folders"], extraOptions: { retryUnauthorized: false } },
    updateKnowledgeBase: { invalidatesTags: ["KnowledgeBases"], extraOptions: { retryUnauthorized: false } },
    knowledgeBaseRuns: { providesTags: ["KnowledgeBaseRuns"], keepUnusedDataFor: 0 },
    startKnowledgeBaseRun: { invalidatesTags: ["KnowledgeBaseRuns"], extraOptions: { retryUnauthorized: false } },
    organizationApplications: { providesTags: ["Applications"] },
    spaceApplications: { providesTags: ["Applications"], keepUnusedDataFor: 0 },
    createApplication: {
      invalidatesTags: ["Applications", "OrganizationCapabilities", "SpaceCapabilityPolicies"],
      extraOptions: { retryUnauthorized: false },
    },
    updateApplication: {
      invalidatesTags: ["Applications", "OrganizationCapabilities", "SpaceCapabilityPolicies"],
      extraOptions: { retryUnauthorized: false },
    },
    teamDocumentActivity(endpoint) {
      // A hung poll must not prevent reconnect convergence; retain no old pages
      // once their team/view is left. URL and contract remain generated.
      endpoint.keepUnusedDataFor = 0;
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        return { ...(typeof request === "string" ? { url: request } : request), timeout: 15_000 };
      };
    },
    getMyAvatar(endpoint) {
      endpoint.providesTags = ["UserAvatar"];
      endpoint.keepUnusedDataFor = 0;
      endpoint.query = avatarQuery(endpoint.query!);
    },
    getUserAvatar(endpoint) {
      endpoint.providesTags = ["UserAvatar"];
      endpoint.keepUnusedDataFor = 0;
      endpoint.query = avatarQuery(endpoint.query!);
    },
    putMyAvatar(endpoint) {
      endpoint.extraOptions = { retryUnauthorized: false };
      endpoint.invalidatesTags = ["UserAvatar"];
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        const body = new FormData();
        body.append("file", args.fileUpload.file);
        return { ...(typeof request === "string" ? { url: request } : request), body, timeout: 120_000 };
      };
    },
    deleteMyAvatar: { invalidatesTags: ["UserAvatar"], extraOptions: { retryUnauthorized: false } },
    getTeamAvatar(endpoint) {
      endpoint.providesTags = (_result, _error, { id }) => [{ type: "TeamAvatar", id }];
      endpoint.keepUnusedDataFor = 0;
      endpoint.query = avatarQuery(endpoint.query!);
    },
    putTeamAvatar(endpoint) {
      endpoint.extraOptions = { retryUnauthorized: false };
      endpoint.invalidatesTags = (_result, _error, { id }) => [{ type: "TeamAvatar", id }];
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        const body = new FormData();
        body.append("file", args.fileUpload.file);
        return { ...(typeof request === "string" ? { url: request } : request), body, timeout: 120_000 };
      };
    },
    deleteTeamAvatar: {
      invalidatesTags: (_result, _error, { id }) => [{ type: "TeamAvatar", id }],
      extraOptions: { retryUnauthorized: false },
    },
    spaceCapabilityPolicies: {
      providesTags: (_result, _error, { spaceId }) => [{ type: "SpaceCapabilityPolicies", id: spaceId }],
    },
    listMcpOauthConnections: {
      providesTags: ["McpOAuthConnections"],
      keepUnusedDataFor: 0,
    },
    startMcpOauthConnection: { extraOptions: { retryUnauthorized: false } },
    disconnectMcpOauthConnection: {
      invalidatesTags: ["McpOAuthConnections"],
      extraOptions: { retryUnauthorized: false },
    },
    mcpConnections: { providesTags: (_result, _error, { spaceId }) => [{ type: "McpConnections", id: spaceId }] },
    createMcpConnection: {
      invalidatesTags: mcpInvalidates,
      extraOptions: { retryUnauthorized: false },
    },
    updateMcpConnection: {
      invalidatesTags: mcpInvalidates,
      extraOptions: { retryUnauthorized: false },
    },
    testMcpConnection: {
      invalidatesTags: mcpInvalidates,
      extraOptions: { retryUnauthorized: false },
    },
    publishMcpConnection: {
      invalidatesTags: mcpInvalidates,
      extraOptions: { retryUnauthorized: false },
    },
    wikiAvailability: { providesTags: ["Wiki", "OrganizationCapabilities", "AgentTemplates"] },
    replaceSpaceCapabilityPolicy: {
      invalidatesTags: ["Wiki", "Applications", "SpaceCapabilityPolicies"],
      extraOptions: { retryUnauthorized: false },
    },
    wikiPages: { providesTags: wikiTags },
    importWiki(endpoint) {
      endpoint.extraOptions = { retryUnauthorized: false };
      endpoint.invalidatesTags = (_result, _error, args) =>
        args.preview === false ? wikiTags(_result, _error, args) : [];
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        const body = new FormData();
        body.append("file", args.fileUpload.file);
        return { ...(typeof request === "string" ? { url: request } : request), body, timeout: 120_000 };
      };
    },
    proposeWikiFile: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    wikiPage: { providesTags: wikiTags },
    wikiRules: { providesTags: wikiTags },
    wikiRevisions: { providesTags: wikiTags },
    wikiProposals: { providesTags: wikiTags, keepUnusedDataFor: 0 },
    wikiProposal: { providesTags: wikiTags, keepUnusedDataFor: 0 },
    createWikiPage: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    writeWikiPage: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    writeWikiRules: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    patchWikiPage: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    deleteWikiPage: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    restoreWikiRevision: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    acceptWikiProposal: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    submitWikiProposal: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    withdrawWikiProposal: { invalidatesTags: wikiTags, extraOptions: { retryUnauthorized: false } },
    agentMemory: { providesTags: agentMemoryTags },
    rememberAgentMemoryNote: { invalidatesTags: agentMemoryTags, extraOptions: { retryUnauthorized: false } },
    editAgentMemoryNote: { invalidatesTags: agentMemoryTags, extraOptions: { retryUnauthorized: false } },
    forgetAgentMemoryNote: { invalidatesTags: agentMemoryTags, extraOptions: { retryUnauthorized: false } },
    decideAgentMemoryProposal: { invalidatesTags: agentMemoryTags, extraOptions: { retryUnauthorized: false } },
    organizationTeams: { providesTags: ["TeamDirectory"], keepUnusedDataFor: 0 },
    teamMetadata: { providesTags: ["TeamDirectory"], keepUnusedDataFor: 0 },
    teamProjects: { providesTags: ["TeamDirectory", "MySpaces"], keepUnusedDataFor: 0 },
    joinTeam: {
      invalidatesTags: ["TeamDirectory", "MySpaces", "SpaceMembers", "SpaceAccess", "Marketplaces"],
      extraOptions: { retryUnauthorized: false },
    },
    me: { providesTags: ["AccessIdentity"] },
    onboardingStatus: { providesTags: ["AccessIdentity"] },
    listPlatformRoles: { providesTags: ["PlatformRoles"] },
    grantPlatformRole: {
      invalidatesTags: (_result, error) => (error ? [] : ["PlatformRoles", "AccessIdentity"]),
      extraOptions: { retryUnauthorized: false },
    },
    revokePlatformRole: {
      invalidatesTags: (_result, error) => (error ? [] : ["PlatformRoles", "AccessIdentity"]),
      extraOptions: { retryUnauthorized: false },
    },
    mySpaces: { providesTags: ["MySpaces"] },
    accessEvents(endpoint) {
      // The generated endpoint owns the path. Streaming lasts for the subscription.
      const request = endpoint.query!();
      const url = typeof request === "string" ? request : request.url;
      endpoint.keepUnusedDataFor = 0;
      endpoint.query = undefined;
      endpoint.queryFn = () => ({ data: "" });
      endpoint.onCacheEntryAdded = (_, { dispatch, getState, cacheEntryRemoved }) =>
        watchAccessEvents(url, cacheEntryRemoved, () => {
          const identity = KeyCloakService.GetSessionIdentity();
          const running = dispatch(enhancedControlPlaneApi.util.getRunningQueriesThunk());
          dispatch(enhancedControlPlaneApi.util.invalidateTags(["AccessIdentity", ...membershipTags]));
          // Pending mutations delay tags. Recheck access now, or after a GET already
          // in flight, retaining normal invalidation for final reconciliation.
          for (const name of ["me", "onboardingStatus", "mySpaces", "activeNotices", "manageNotices"] as const) {
            for (const args of enhancedControlPlaneApi.util.selectCachedArgsForQuery(getState(), name)) {
              if (
                args &&
                "__cpSessionIdentity" in args &&
                args.__cpSessionIdentity !== KeyCloakService.GetSessionIdentity()
              )
                continue;
              const pending = dispatch(enhancedControlPlaneApi.util.getRunningQueryThunk(name, args));
              const refetch = () => {
                if (
                  identity === KeyCloakService.GetSessionIdentity() &&
                  !dispatch(enhancedControlPlaneApi.util.getRunningQueryThunk(name, args))
                )
                  dispatch(enhancedControlPlaneApi.util.prefetch(name, args, { force: true }));
              };
              if (!pending) refetch();
              else if (running.includes(pending)) void pending.then(refetch);
            }
          }
        });
    },
    teamJoinLink: { keepUnusedDataFor: 0, providesTags: (_r, _e, { id }) => [{ type: "SpaceMembers", id }] },
    createTeamJoinLink: {
      invalidatesTags: (_r, _e, { id }) => [{ type: "SpaceMembers", id }],
      extraOptions: { retryUnauthorized: false },
    },
    revokeTeamJoinLink: {
      invalidatesTags: (_r, _e, { id }) => [{ type: "SpaceMembers", id }],
      extraOptions: { retryUnauthorized: false },
    },
    previewTeamJoinLink: { keepUnusedDataFor: 0 },
    redeemTeamJoinLink: {
      invalidatesTags: ["MySpaces", "SpaceMembers", "SpaceAccess", "TeamDirectory"],
      extraOptions: { retryUnauthorized: false },
    },
    updateTeamParameters: {
      invalidatesTags: (_result, _error, { id }) => ["MySpaces", "TeamDirectory", { type: "TeamAvatar", id }],
      extraOptions: { retryUnauthorized: false },
    },
    createSpace: {
      // Initial members' child roles block their removal from the parent roster.
      invalidatesTags: ["MySpaces", "TeamDirectory", "SpaceAccess", "SpaceMembers"],
      extraOptions: { retryUnauthorized: false },
    },
    spaceMembers: {
      keepUnusedDataFor: 0,
      // Child membership can change removal eligibility on a parent's open roster.
      providesTags: (result, _error, { id }) => [
        { type: "SpaceMembers", id },
        ...(result?.items ?? []).map(({ user }) => ({ type: "MemberDependency" as const, id: user.id })),
      ],
    },
    spaceMemberCandidates: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { id }) => [{ type: "SpaceMembers", id }, "TeamDirectory"],
    },
    grant: { extraOptions: { retryUnauthorized: false }, invalidatesTags: memberChangeTags },
    removeSpaceMember: { extraOptions: { retryUnauthorized: false }, invalidatesTags: memberChangeTags },
    revoke: { extraOptions: { retryUnauthorized: false }, invalidatesTags: memberChangeTags },
    // All three consumers need the complete catalog. Keep its pages in one RTK
    // result, never a component store. A failed page publishes no partial list.
    marketplaces(endpoint) {
      endpoint.keepUnusedDataFor = 0;
      endpoint.providesTags = ["Marketplaces"];
      endpoint.queryFn = catalogQuery<Marketplace, MarketplacesApiArg>(
        endpoint.query!,
        (marketplace) => marketplace.space_id,
      );
      Object.assign(endpoint, { query: undefined });
    },
    marketplaceProposalSpaces(endpoint) {
      endpoint.keepUnusedDataFor = 0;
      endpoint.providesTags = ["Marketplaces", "SpaceAccess"];
      endpoint.queryFn = catalogQuery<ProposalSpace, MarketplaceProposalSpacesApiArg>(
        endpoint.query!,
        (space) => space.id,
      );
      Object.assign(endpoint, { query: undefined });
    },
    marketplaceEntries(endpoint) {
      endpoint.keepUnusedDataFor = 0;
      endpoint.providesTags = marketplaceTags;
      endpoint.queryFn = catalogQuery<MarketplaceEntrySummary, MarketplaceEntriesApiArg, MarketplaceEntryPage>(
        endpoint.query!,
        (entry) => entry.entry_id,
      );
      Object.assign(endpoint, { query: undefined });
    },
    marketplaceProposals(endpoint) {
      endpoint.keepUnusedDataFor = 0;
      endpoint.providesTags = marketplaceTags;
      endpoint.queryFn = catalogQuery<ProposalSummary, MarketplaceProposalsApiArg>(
        endpoint.query!,
        (proposal) => proposal.proposal_id,
      );
      Object.assign(endpoint, { query: undefined });
    },
    marketplaceEntry: { keepUnusedDataFor: 0, providesTags: marketplaceTags },
    marketplaceProposal: { keepUnusedDataFor: 0, providesTags: marketplaceTags },
    useMarketplacePrompt: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: marketplaceTags,
    },
    submitMarketplaceProposal: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: marketplaceTags,
      onQueryStarted: refreshMarketplace,
    },
    decideMarketplaceProposal: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: marketplaceTags,
      onQueryStarted: refreshMarketplace,
    },
    cancelMarketplaceProposal: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: marketplaceTags,
      onQueryStarted: refreshMarketplace,
    },
    withdrawMarketplaceEntry: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: marketplaceTags,
      onQueryStarted: refreshMarketplace,
    },
    installMarketplaceEntry: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { installRequest }) => [
        { type: "Prompts", id: installRequest.destination_space_id },
        { type: "Skills", id: installRequest.destination_space_id },
        { type: "AgentInstances", id: installRequest.destination_space_id },
      ],
    },
    marketplaceInstallation: { keepUnusedDataFor: 0, providesTags: ["Prompts", "Skills", "AgentInstances"] },
    skillScope: { providesTags: ["Skills"] },
    listSkills: { providesTags: (_result, _error, { spaceId }) => [{ type: "Skills", id: spaceId }] },
    getSkill: { providesTags: (_result, _error, { spaceId }) => [{ type: "Skills", id: spaceId }] },
    putSkill: { invalidatesTags: (_result, _error, { spaceId }) => [{ type: "Skills", id: spaceId }, "TeamDirectory"] },
    deleteSkill: {
      invalidatesTags: (_result, _error, { spaceId }) => [{ type: "Skills", id: spaceId }, "TeamDirectory"],
    },
    createSkill: { invalidatesTags: (_result, _error, { spaceId }) => [{ type: "Skills", id: spaceId }] },
    listPrompts(endpoint) {
      const query = endpoint.query!;
      endpoint.keepUnusedDataFor = 0;
      endpoint.providesTags = (_result, _error, { spaceId }) => [{ type: "Prompts", id: spaceId }];
      endpoint.queryFn = catalogQuery<PromptSummary, ListPromptsApiArg>(query, (prompt) => prompt.prompt_id);
      // RTK must use queryFn; every page still uses the generated request builder.
      Object.assign(endpoint, { query: undefined });
      endpoint.onCacheEntryAdded = async (args, { cacheEntryRemoved, dispatch, getCacheEntry }) => {
        await cacheEntryRemoved;
        const request = dispatch(controlPlaneApi.util.getRunningQueryThunk("listPrompts", args));
        if (getCacheEntry().isUninitialized) request?.abort();
      };
    },
    listPromptCategories(endpoint) {
      const query = catalogQuery<PromptCategory, ListPromptCategoriesApiArg>(
        endpoint.query!,
        (category) => category.id,
      );
      endpoint.keepUnusedDataFor = 0;
      endpoint.providesTags = (_result, _error, { spaceId }) => [{ type: "PromptCategories", id: spaceId }];
      endpoint.queryFn = async (...args) => {
        const result = await query(...args);
        result.data?.items.sort((a, b) => a.name.localeCompare(b.name));
        return result;
      };
      Object.assign(endpoint, { query: undefined });
      endpoint.onCacheEntryAdded = async (args, { cacheEntryRemoved, dispatch, getCacheEntry }) => {
        await cacheEntryRemoved;
        const request = dispatch(controlPlaneApi.util.getRunningQueryThunk("listPromptCategories", args));
        if (getCacheEntry().isUninitialized) request?.abort();
      };
    },
    createPromptCategory: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { spaceId }) => [{ type: "PromptCategories", id: spaceId }],
    },
    renamePromptCategory: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { spaceId }) => [{ type: "PromptCategories", id: spaceId }],
    },
    deletePromptCategory: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { spaceId }) => [
        { type: "PromptCategories", id: spaceId },
        { type: "Prompts", id: spaceId },
      ],
    },
    getPrompt(endpoint) {
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        return { ...(typeof request === "string" ? { url: request } : request), timeout: 30_000 };
      };
      endpoint.keepUnusedDataFor = 0;
      endpoint.providesTags = (_result, _error, { spaceId, promptId }) => [
        { type: "Prompts", id: `${spaceId}:${promptId}` },
      ];
    },
    addPromptFavorite: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId, promptId }) =>
        error
          ? []
          : [
              { type: "Prompts", id: spaceId },
              { type: "Prompts", id: `${spaceId}:${promptId}` },
            ],
    },
    removePromptFavorite: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId, promptId }) =>
        error
          ? []
          : [
              { type: "Prompts", id: spaceId },
              { type: "Prompts", id: `${spaceId}:${promptId}` },
            ],
    },
    createPrompt: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId }) => (error ? [] : [{ type: "Prompts", id: spaceId }]),
    },
    updatePrompt: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId, promptId }) =>
        error
          ? []
          : ["TeamDirectory", { type: "Prompts", id: spaceId }, { type: "Prompts", id: `${spaceId}:${promptId}` }],
    },
    deletePrompt: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId, promptId }) =>
        error
          ? []
          : ["TeamDirectory", { type: "Prompts", id: spaceId }, { type: "Prompts", id: `${spaceId}:${promptId}` }],
    },
    listAttachments: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { spaceId, sessionId }) => [
        { type: "Attachments", id: `${spaceId}:${sessionId}` },
      ],
    },
    uploadPowerpointTemplate(endpoint) {
      endpoint.extraOptions = { retryUnauthorized: false };
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        const body = new FormData();
        body.append("file", args.fileUpload.file);
        return { ...(typeof request === "string" ? { url: request } : request), body, timeout: 120_000 };
      };
    },
    uploadWordTemplate(endpoint) {
      endpoint.extraOptions = { retryUnauthorized: false };
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        const body = new FormData();
        body.append("file", args.fileUpload.file);
        return { ...(typeof request === "string" ? { url: request } : request), body, timeout: 120_000 };
      };
    },
    uploadAttachment(endpoint) {
      endpoint.extraOptions = { retryUnauthorized: false };
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        const body = new FormData();
        body.append("file", args.fileUpload.file);
        return { ...(typeof request === "string" ? { url: request } : request), body, timeout: 2_000_000 };
      };
      endpoint.transformErrorResponse = (error, meta) => ({
        ...error,
        retryAfter: (meta as FetchBaseQueryMeta | undefined)?.response?.headers.get("Retry-After"),
      });
    },
    deleteAttachment: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId, sessionId }) =>
        error ? [] : [{ type: "Attachments", id: `${spaceId}:${sessionId}` }],
    },
    inactiveSessions: {
      providesTags: ["InactiveSessions"],
      keepUnusedDataFor: 0,
    },
    listSessions: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { spaceId }) => [{ type: "Sessions", id: spaceId }],
    },
    getSession: {
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { spaceId, sessionId }) => [{ type: "Sessions", id: `${spaceId}:${sessionId}` }],
    },
    createSessionFork: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { spaceId, forkSessionRequest }) => [
        { type: "Sessions", id: spaceId },
        { type: "Sessions", id: `${spaceId}:${forkSessionRequest.session_id}` },
      ],
    },
    createSession: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId }) => (error ? [] : [{ type: "Sessions", id: spaceId }]),
    },
    updateSession: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId, sessionId }) =>
        error
          ? []
          : [
              { type: "Sessions", id: spaceId },
              { type: "Sessions", id: `${spaceId}:${sessionId}` },
            ],
    },
    deleteSession: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId, sessionId }) =>
        error
          ? []
          : [
              { type: "Sessions", id: spaceId },
              "InactiveSessions",
              { type: "Wiki", id: spaceId },
              { type: "ConversationTraceConsent", id: sessionId },
              "ConversationTraceCatalog",
            ],
    },

    listAgentInstances(endpoint) {
      endpoint.keepUnusedDataFor = 0;
      endpoint.providesTags = (_result, _error, { spaceId }) => [{ type: "AgentInstances", id: spaceId }];
      endpoint.queryFn = catalogQuery<ManagedAgentInstanceSummary>(
        endpoint.query!,
        (instance) => instance.agent_instance_id,
      );
      Object.assign(endpoint, { query: undefined });
      endpoint.onCacheEntryAdded = async (args, { cacheEntryRemoved, dispatch, getCacheEntry }) => {
        await cacheEntryRemoved;
        const request = dispatch(controlPlaneApi.util.getRunningQueryThunk("listAgentInstances", args));
        if (getCacheEntry().isUninitialized) request?.abort();
      };
    },
    // Agents callable from a space (#3799): its own and its ancestors', read fresh by each picker.
    listCallableAgents: { keepUnusedDataFor: 0 },
    listInheritedAgentInstances: { keepUnusedDataFor: 0, providesTags: ["AgentInstances"] },
    // A project's team agents: adding or removing one refreshes every agent list.
    listTeamAgentCandidates: { keepUnusedDataFor: 0, providesTags: ["AgentInstances"] },
    addTeamAgent: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error) => (error ? [] : ["AgentInstances"]),
    },
    removeTeamAgent: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error) => (error ? [] : ["AgentInstances"]),
    },
    getAgentInstance: {
      providesTags: (_result, _error, { spaceId, agentInstanceId }) => [
        { type: "AgentInstances", id: `${spaceId}:${agentInstanceId}` },
      ],
    },
    spaceAgentTemplates: {
      providesTags: (_result, _error, { spaceId }) => [{ type: "AgentTemplates", id: spaceId }],
    },
    createAgentInstance: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId }) => (error ? [] : [{ type: "AgentInstances", id: spaceId }]),
    },
    updateAgentInstance: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId, agentInstanceId }) =>
        error
          ? []
          : [
              "TeamDirectory",
              { type: "AgentInstances", id: spaceId },
              { type: "AgentInstances", id: `${spaceId}:${agentInstanceId}` },
            ],
    },
    deleteAgentInstance: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId, agentInstanceId }) =>
        error
          ? []
          : [
              "TeamDirectory",
              { type: "AgentInstances", id: spaceId },
              { type: "AgentInstances", id: `${spaceId}:${agentInstanceId}` },
            ],
    },
    getSpaceContext: {
      providesTags: (_result, _error, { spaceId }) => [{ type: "SpaceContext", id: spaceId }],
    },
    // A level's edit reaches every chain below it, so every cached chain is refreshed.
    getSpaceContextChain: { providesTags: ["SpaceContextChain"] },
    putSpaceContext: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { spaceId }) =>
        error ? [] : [{ type: "SpaceContext", id: spaceId }, "SpaceContextChain"],
    },
    getMyContext: { providesTags: ["UserContext"] },
    putMyContext: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error) => (error ? [] : ["UserContext"]),
    },
    getCommonPromptSettings: {
      providesTags: (_result, _error, { organizationId }) => [{ type: "OrganizationPrompts", id: organizationId }],
    },
    putCommonPromptSettings: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { organizationId }) =>
        error ? [] : [{ type: "OrganizationPrompts", id: organizationId }],
    },
    getAssistantSettings: {
      providesTags: (_result, _error, { organizationId }) => [
        { type: "OrganizationPrompts", id: organizationId },
        { type: "OrganizationModels", id: organizationId },
      ],
    },
    patchAssistantSettings: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { organizationId }) =>
        error ? [] : [{ type: "OrganizationPrompts", id: organizationId }],
    },
    resetAssistantPrompt: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { organizationId }) =>
        error ? [] : [{ type: "OrganizationPrompts", id: organizationId }],
    },
    draftAgent: { extraOptions: { retryUnauthorized: false } },
    processAssistantCreateConversation: { extraOptions: { retryUnauthorized: false } },
    suggestStarterPrompts: { extraOptions: { retryUnauthorized: false } },
    organizationModels: {
      providesTags: (_result, _error, { organizationId }) => [{ type: "OrganizationModels", id: organizationId }],
    },
    spaceModels: { providesTags: ["SpaceModels"] },
    replaceSpaceModelPolicy: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error) => (error ? [] : ["SpaceModels", "OrganizationModels", "AgentInstances"]),
    },
    organizationModelPolicy: {
      providesTags: (_result, _error, { organizationId }) => [{ type: "OrganizationModels", id: organizationId }],
    },
    replaceOrganizationModelPolicy: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { organizationId }) => [
        { type: "OrganizationModels", id: organizationId },
        "SpaceModels",
      ],
    },
    refreshModelSource: {
      extraOptions: { retryUnauthorized: false },
      // A failed discovery also updates its observation; inventories share sources.
      invalidatesTags: ["OrganizationModels"],
    },
    createModelCatalog: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { organizationId }) => [{ type: "OrganizationModels", id: organizationId }],
    },
    updateModelCatalog: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { organizationId }) => [{ type: "OrganizationModels", id: organizationId }],
    },
    deleteModelCatalog: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { organizationId }) => [
        { type: "OrganizationModels", id: organizationId },
        { type: "ResourceActivations", id: organizationId },
      ],
    },
    replaceModelComplements: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { organizationId }) => [
        { type: "OrganizationModels", id: organizationId },
        "SpaceModels",
      ],
    },
    startVectorReindex: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, _error, { organizationId }) => [{ type: "OrganizationModels", id: organizationId }],
    },
    vectorReindexStatus: {
      providesTags: (_result, _error, { organizationId }) => [{ type: "OrganizationModels", id: organizationId }],
    },
    listResourceActivations(endpoint) {
      endpoint.providesTags = (_result, _error, { organizationId }) => [
        { type: "ResourceActivations", id: organizationId },
      ];
      const query = endpoint.query!;
      endpoint.query = undefined;
      endpoint.queryFn = catalogQuery<ResourceActivation, ListResourceActivationsApiArg>(query, (item) =>
        JSON.stringify(item.target),
      );
    },
    listActivationTeams: { providesTags: ["TeamDirectory"], keepUnusedDataFor: 0 },
    readResourceActivation: {
      providesTags: (_result, _error, { organizationId }) => [{ type: "ResourceActivations", id: organizationId }],
    },
    replaceResourceActivation: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: (_result, error, { organizationId }) =>
        error
          ? []
          : [
              { type: "ResourceActivations", id: organizationId },
              { type: "OrganizationAgents", id: organizationId },
              { type: "OrganizationCapabilities", id: organizationId },
              { type: "OrganizationModels", id: organizationId },
              "Applications",
              "SpaceModels",
              "SpaceCapabilityPolicies",
              "AgentTemplates",
              "AgentInstances",
            ],
    },
    organizationAgents: {
      providesTags: (_result, _error, arg) => [{ type: "OrganizationAgents", id: arg.organizationId }],
    },
    organizationCapabilities: {
      providesTags: (_result, _error, arg) => [{ type: "OrganizationCapabilities", id: arg.organizationId }],
    },
    refreshOrganizationCapabilities: {
      extraOptions: { retryUnauthorized: false },
      // A failed refresh also records the pod as unavailable; pods are shared by organizations.
      invalidatesTags: ["OrganizationCapabilities", "AgentTemplates", "AgentInstances"],
    },
    setOrganizationCapabilityAutoAdd: {
      invalidatesTags: (_result, _error, arg) => [
        { type: "OrganizationCapabilities", id: arg.organizationId },
        "Applications",
        "SpaceCapabilityPolicies",
        "AgentTemplates",
        "AgentInstances",
      ],
      extraOptions: { retryUnauthorized: false },
    },
    entries: { providesTags: ["Folders", "Documents"] },
    summary: { providesTags: ["Documents"] },
    receipts: { providesTags: ["DocumentUploads"] },
    receipt: { providesTags: ["DocumentUploads"] },
    acknowledge: { invalidatesTags: ["DocumentUploads"], extraOptions: { retryUnauthorized: false } },
    setRetrievable(endpoint) {
      endpoint.invalidatesTags = ["Documents"];
      endpoint.extraOptions = { retryUnauthorized: false };
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        return { ...(typeof request === "string" ? { url: request } : request), timeout: 90_000 };
      };
    },
    start: { invalidatesTags: ["Documents", "DocumentUploads"], extraOptions: { retryUnauthorized: false } },
    preview(endpoint) {
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        return {
          ...(typeof request === "string" ? { url: request } : request),
          responseHandler: "text",
          timeout: 30_000,
        };
      };
    },
    upload(endpoint) {
      endpoint.extraOptions = { retryUnauthorized: false };
      endpoint.invalidatesTags = ["Documents", "DocumentUploads"];
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        const body = new FormData();
        body.append("file", args.fileUpload.file);
        return { ...(typeof request === "string" ? { url: request } : request), body, timeout: 2_000_000 };
      };
    },
    organizationRegistry: { providesTags: ["OrganizationRegistry"] },
    deleteSpace: {
      extraOptions: { retryUnauthorized: false },
      invalidatesTags: [
        "ResourceActivations",
        "OrganizationRegistry",
        "MySpaces",
        "TeamDirectory",
        "SpaceAccess",
        "SpaceMembers",
        "Marketplaces",
      ],
    },
    createOrganization: { extraOptions: { retryUnauthorized: false } },
    updateOrganization: {
      extraOptions: { retryUnauthorized: false },
      // Patch the cached registry pages in place: a refetch would replace the rows, and the
      // edit button that opened the dialog with them, so focus could not return to it.
      async onQueryStarted({ id }, { dispatch, getState, queryFulfilled }) {
        let detail: OrganizationDetail;
        try {
          detail = (await queryFulfilled).data;
        } catch {
          return;
        }
        // The returned detail is what was committed: a reopened edit must not start from an older copy.
        void dispatch(controlPlaneApi.util.upsertQueryData("getOrganization", { id }, detail));
        const saved = detail.organization;
        const state = getState() as Parameters<typeof controlPlaneApi.util.selectCachedArgsForQuery>[0];
        for (const args of controlPlaneApi.util.selectCachedArgsForQuery(state, "organizationRegistry")) {
          dispatch(
            controlPlaneApi.util.updateQueryData("organizationRegistry", args, (draft) => {
              const index = draft.items.findIndex((item) => item.id === saved.id);
              if (index >= 0) draft.items[index] = saved;
            }),
          );
        }
      },
    },
    createFolder: { extraOptions: { retryUnauthorized: false }, invalidatesTags: WRITES["folder.create"] },
    renameFolder: { extraOptions: { retryUnauthorized: false }, invalidatesTags: WRITES["folder.rename"] },
    deleteDocument: { extraOptions: { retryUnauthorized: false }, invalidatesTags: WRITES["document.delete"] },
    renameDocument: { extraOptions: { retryUnauthorized: false }, invalidatesTags: WRITES["document.rename"] },
    copyDocument: { extraOptions: { retryUnauthorized: false }, invalidatesTags: WRITES["document.copy"] },
    moveDocument: { extraOptions: { retryUnauthorized: false }, invalidatesTags: WRITES["document.move"] },
    moveFolder: { extraOptions: { retryUnauthorized: false }, invalidatesTags: WRITES["folder.move"] },
    versions: { providesTags: ["Documents"], keepUnusedDataFor: 0 },
    addVersion(endpoint) {
      endpoint.extraOptions = { retryUnauthorized: false };
      endpoint.invalidatesTags = WRITES["document.version"];
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        const body = new FormData();
        body.append("file", args.fileUpload.file);
        return { ...(typeof request === "string" ? { url: request } : request), body, timeout: 2_000_000 };
      };
    },
    copyVersion: { extraOptions: { retryUnauthorized: false }, invalidatesTags: WRITES["document.version"] },
    // The card and its prompt read one proposal; a decision changes it, and an accepted one
    // what the person's own write of the same kind changes.
    agentAction: { providesTags: (_result, _error, { id }) => [{ type: "AgentActions", id }] },
    acceptAgentAction: {
      invalidatesTags: (result, _error, { id }) => [
        { type: "AgentActions", id },
        ...(result ? WRITES[result.kind] : []),
      ],
    },
    refuseAgentAction: { invalidatesTags: (_result, _error, { id }) => [{ type: "AgentActions", id }] },
    deleteFolder: { extraOptions: { retryUnauthorized: false }, invalidatesTags: WRITES["folder.delete"] },
    createPersonalSpace: {
      extraOptions: { retryUnauthorized: false },
    },
    bootstrapPlatformAdmin: { extraOptions: { retryUnauthorized: false } },
    transcribeAgentAudio(endpoint) {
      endpoint.extraOptions = { retryUnauthorized: false };
      const query = endpoint.query!;
      endpoint.query = (args) => {
        const request = query(args);
        const body = new FormData();
        const { file, language } = args.dictationUpload;
        if (language) body.append("language", language);
        body.append("file", file);
        return { ...(typeof request === "string" ? { url: request } : request), body, timeout: 110_000 };
      };
    },
    importBlueprint(endpoint) {
      // Bearer expiry can follow committed provisioning writes: replay is explicit.
      endpoint.extraOptions = { retryUnauthorized: false };
      const generatedQuery = endpoint.query!;
      endpoint.query = (args) => {
        const request = generatedQuery(args);
        const body = new FormData();
        body.append("file", args.provisioningUpload.file);
        return { ...(typeof request === "string" ? { url: request } : request), body };
      };
    },
  },
});

export const {
  useRecordTraceConsentMutation,
  useGetConversationTraceHistoryQuery,
  useGetTraceConsentQuery,
  useRevokeTraceConsentMutation,
  useSetTraceConsentMutation,
  useShareTraceIncidentMutation,

  usePlatformUiSettingsQuery,
  useSetPlatformUiSettingsMutation,
  useOrganizationResourcesQuery,
  useOrganizationHomeQuery,
  useOrganizationHomeProjectsQuery,
  useOrganizationHomeSettingsQuery,
  useOrganizationHomeCandidatesQuery,
  useSetOrganizationHomeMutation,
  useWikiAvailabilityQuery,
  useWikiPagesQuery,
  useImportWikiMutation,
  useProposeWikiFileMutation,
  useWikiPageQuery,
  useLazyWikiPageQuery,
  useWikiRulesQuery,
  useWikiRevisionsQuery,
  useWikiProposalQuery,
  useWikiProposalsQuery,
  useCreateWikiPageMutation,
  useWriteWikiPageMutation,
  useWriteWikiRulesMutation,
  usePatchWikiPageMutation,
  usePrepareWikiDocumentMutation,
  useDeleteWikiPageMutation,
  useSubmitWikiProposalMutation,
  useAcceptWikiProposalMutation,
  useWithdrawWikiProposalMutation,
  useRestoreWikiRevisionMutation,
  useAgentMemoryQuery,
  useRememberAgentMemoryNoteMutation,
  useEditAgentMemoryNoteMutation,
  useForgetAgentMemoryNoteMutation,
  useDecideAgentMemoryProposalMutation,
  useUploadWordTemplateMutation,
  useResolveWordTemplateLibraryQuery,
  useSaveWordTemplateLibraryMutation,
  useUploadPowerpointTemplateMutation,
  useRemovePowerpointTemplateMutation,
  useResolvePowerpointTemplateQuery,
  useSpaceMembersQuery,
  useSpaceMemberCandidatesQuery,
  useGrantMutation,
  useRevokeMutation,
  useMarketplacesQuery,
  useMarketplaceProposalSpacesQuery,
  useMarketplaceEntriesQuery,
  useMarketplaceEntryQuery,
  useMarketplaceProposalsQuery,
  useMarketplaceProposalQuery,
  useUseMarketplacePromptMutation,
  useSubmitMarketplaceProposalMutation,
  useDecideMarketplaceProposalMutation,
  useCancelMarketplaceProposalMutation,
  useWithdrawMarketplaceEntryMutation,
  useInstallMarketplaceEntryMutation,
  useMarketplaceInstallationQuery,
  useListPromptsQuery: usePromptCatalogQuery,
  useListPromptCategoriesQuery,
  useCreatePromptCategoryMutation,
  useRenamePromptCategoryMutation,
  useDeletePromptCategoryMutation,
  useGetPromptQuery,
  useLazyGetPromptQuery,
  useCreatePromptMutation,
  useAddPromptFavoriteMutation,
  useRemovePromptFavoriteMutation,
  useUpdatePromptMutation,
  useDeletePromptMutation,
  useListAttachmentsQuery,
  useDeleteAttachmentMutation,
  useOrganizationKnowledgeBaseServicesQuery,
  useRegisterKnowledgeBaseServiceMutation,
  useUpdateKnowledgeBaseServiceMutation,
  useAvailableKnowledgeBaseDefinitionsQuery,
  useSpaceKnowledgeBasesQuery,
  useCreateKnowledgeBaseMutation,
  useUpdateKnowledgeBaseMutation,
  useKnowledgeBaseRunsQuery,
  useStartKnowledgeBaseRunMutation,
  useOrganizationApplicationsQuery,
  useSpaceApplicationsQuery,
  useCreateApplicationMutation,
  useUpdateApplicationMutation,
  useInactiveSessionsQuery,
  useLazyListSessionsQuery,
  useLazyListAgentInstancesQuery,
  useListSessionsQuery,
  useGetSessionQuery,
  useCreateSessionMutation,
  useCreateSessionForkMutation,
  useUpdateSessionMutation,
  useDeleteSessionMutation,
  usePrepareExecutionMutation,
  useTranscribeAgentAudioMutation,
  useListAgentInstancesQuery,
  useSpaceModelsQuery,
  useReplaceSpaceModelPolicyMutation,
  useSpaceCapabilityPoliciesQuery,
  useReplaceSpaceCapabilityPolicyMutation,
  useListCallableAgentsQuery,
  useListInheritedAgentInstancesQuery,
  useListTeamAgentCandidatesQuery,
  useAddTeamAgentMutation,
  useRemoveTeamAgentMutation,
  useGetAgentInstanceQuery,
  useCreateAgentInstanceMutation,
  useUpdateAgentInstanceMutation,
  useDeleteAgentInstanceMutation,
  useSpaceAgentTemplatesQuery,
  useOrganizationSupervisionQuery,
  useTeamSupervisionQuery,
  useGetAssistantSettingsQuery,
  usePatchAssistantSettingsMutation,
  useResetAssistantPromptMutation,
  useDraftAgentMutation,
  useSuggestStarterPromptsMutation,
  useGetCommonPromptSettingsQuery,
  usePutCommonPromptSettingsMutation,
  useGetSpaceContextQuery,
  useGetSpaceContextChainQuery,
  usePutSpaceContextMutation,
  useGetMyContextQuery,
  usePutMyContextMutation,
  useOrganizationModelsQuery,
  useOrganizationModelPolicyQuery,
  useReplaceOrganizationModelPolicyMutation,
  useRefreshModelSourceMutation,
  useCreateModelCatalogMutation,
  useUpdateModelCatalogMutation,
  useDeleteModelCatalogMutation,
  useReplaceModelComplementsMutation,
  useStartVectorReindexMutation,
  useVectorReindexStatusQuery,
  useOrganizationAgentsQuery,
  useOrganizationCapabilitiesQuery,
  useMcpConnectionsQuery,
  useListMcpOauthConnectionsQuery,
  useStartMcpOauthConnectionMutation,
  useDisconnectMcpOauthConnectionMutation,
  useMcpCredentialsQuery,
  useCreateMcpConnectionMutation,
  useUpdateMcpConnectionMutation,
  useTestMcpConnectionMutation,
  usePublishMcpConnectionMutation,
  useRefreshOrganizationCapabilitiesMutation,
  useSetOrganizationCapabilityAutoAddMutation,
  useListResourceActivationsQuery,
  useReadResourceActivationQuery,
  useReplaceResourceActivationMutation,
  useListActivationTeamsQuery,
  useLazyOrganizationCapabilityRevokeImpactQuery,
  useStartMutation,
  useSetRetrievableMutation,
  useLazyPreviewQuery,
  usePreviewQuery,
  useEntriesQuery,
  useLazyEntriesQuery,
  useSummaryQuery,
  usePreflightMutation,
  useImportBlueprintMutation,
  useOrganizationRegistryQuery,
  useDeleteSpaceMutation,
  useSearchOrganizationCandidatesQuery,
  useCreateOrganizationMutation,
  useGetOrganizationQuery,
  useUpdateOrganizationMutation,
  useCreateFolderMutation,
  useRenameFolderMutation,
  useDeleteFolderMutation,
  useDeleteDocumentMutation,
  useRenameDocumentMutation,
  useCopyDocumentMutation,
  useMoveDocumentMutation,
  useMoveFolderMutation,
  useVersionsQuery,
  useAddVersionMutation,
  useCopyVersionMutation,
  useAgentActionQuery,
  useAcceptAgentActionMutation,
  useRefuseAgentActionMutation,
  useMeQuery,
  useListPlatformRolesQuery,
  useGrantPlatformRoleMutation,
  useRevokePlatformRoleMutation,
  useGetTeamAvatarQuery,
  usePutTeamAvatarMutation,
  useDeleteTeamAvatarMutation,
  useRemoveSpaceMemberMutation,

  useTeamDocumentActivityQuery,
  useGetMyAvatarQuery,
  useGetUserAvatarQuery,
  usePutMyAvatarMutation,
  useDeleteMyAvatarMutation,
  useOrganizationTeamsQuery,
  useTeamMetadataQuery,
  useTeamProjectsQuery,
  useJoinTeamMutation,
  useAccessEventsQuery,
  useMySpacesQuery,
  useUpdateTeamParametersMutation,
  useCreateSpaceMutation,
  useTeamJoinLinkQuery,
  useCreateTeamJoinLinkMutation,
  useRevokeTeamJoinLinkMutation,
  usePreviewTeamJoinLinkQuery,
  useRedeemTeamJoinLinkMutation,
  useCreatePersonalSpaceMutation,
  useOnboardingStatusQuery,
  useApplySsoAssignmentMutation,
  useAcceptTermsMutation,
  useBootstrapPlatformAdminMutation,
  useProcessListQuery,
  useProcessCreateMutation,
  useProcessArchiveMutation,
  useProcessGetQuery,
  useLazyProcessGetQuery,
  useProcessAssistantGetQuery,
  useProcessAssistantCreateConversationMutation,
  useProcessSaveDraftMutation,
  useProcessPublishMutation,
  useProcessValidateMutation,
  useProcessAvailableQuery,
  useProcessGetProjectQuery,
  useProcessAssociateMutation,
  useProcessSaveProjectDraftMutation,
  useProcessPreviewApplyMutation,
  useProcessApplyMutation,
  useProcessActMutation,
  useProcessAssignRolesMutation,
  useProcessOpenActivityPageMutation,
  useActiveNoticesQuery,
  useManageNoticesQuery,
  useCreateNoticeMutation,
  useUpdateNoticeMutation,
  useDeleteNoticeMutation,
  useAcknowledgeNoticeMutation,
} = enhancedControlPlaneApi;

// authorizeSpace as a query: the last answer stays cached through rechecks and page changes.
export const { useSpaceAccessQuery } = enhancedControlPlaneApi.injectEndpoints({
  endpoints: (build) => ({
    spaceAccess: build.query<Allowed, SpaceCheck>({
      keepUnusedDataFor: 600,
      providesTags: ["SpaceAccess"],
      queryFn: async (spaceCheck, { dispatch }) => {
        const answer = await dispatch(
          enhancedControlPlaneApi.endpoints.authorizeSpace.initiate({ spaceCheck }, { track: false }),
        );
        return "error" in answer ? { error: answer.error as FetchBaseQueryError } : { data: answer.data };
      },
    }),
  }),
});
