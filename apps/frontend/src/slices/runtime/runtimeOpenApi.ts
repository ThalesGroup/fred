import { runtimeApi as api } from "./runtimeApi";
const injectedRtkApi = api.injectEndpoints({
  endpoints: (build) => ({
    listAgentsPodV1AgentsGet: build.query<ListAgentsPodV1AgentsGetApiResponse, ListAgentsPodV1AgentsGetApiArg>({
      query: () => ({ url: `/pod/v1/agents` }),
    }),
    getAuditEventsPodV1AgentsAuditEventsGet: build.query<
      GetAuditEventsPodV1AgentsAuditEventsGetApiResponse,
      GetAuditEventsPodV1AgentsAuditEventsGetApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/audit-events`,
        params: {
          limit: queryArg.limit,
        },
      }),
    }),
    evaluateChatControlsPodV1AgentsCapabilitiesChatControlsPost: build.mutation<
      EvaluateChatControlsPodV1AgentsCapabilitiesChatControlsPostApiResponse,
      EvaluateChatControlsPodV1AgentsCapabilitiesChatControlsPostApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/capabilities/chat-controls`,
        method: "POST",
        body: queryArg.chatControlsRequest,
      }),
    }),
    evaluateCapabilityReadinessPodV1AgentsCapabilitiesReadinessPost: build.mutation<
      EvaluateCapabilityReadinessPodV1AgentsCapabilitiesReadinessPostApiResponse,
      EvaluateCapabilityReadinessPodV1AgentsCapabilitiesReadinessPostApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/capabilities/readiness`,
        method: "POST",
        body: queryArg.readinessRequest,
      }),
    }),
    copyCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdCopyConfigPost: build.mutation<
      CopyCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdCopyConfigPostApiResponse,
      CopyCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdCopyConfigPostApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/capabilities/${queryArg.capabilityId}/copy-config`,
        method: "POST",
        body: queryArg.capabilityConfigCopyRequest,
      }),
    }),
    exportCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdExportConfigPost: build.mutation<
      ExportCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdExportConfigPostApiResponse,
      ExportCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdExportConfigPostApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/capabilities/${queryArg.capabilityId}/export-config`,
        method: "POST",
        body: queryArg.capabilityConfigExportRequest,
      }),
    }),
    validateCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdValidateConfigPost: build.mutation<
      ValidateCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdValidateConfigPostApiResponse,
      ValidateCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdValidateConfigPostApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/capabilities/${queryArg.capabilityId}/validate-config`,
        method: "POST",
      }),
    }),
    listCheckpointThreadsPodV1AgentsCheckpointsGet: build.query<
      ListCheckpointThreadsPodV1AgentsCheckpointsGetApiResponse,
      ListCheckpointThreadsPodV1AgentsCheckpointsGetApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/checkpoints`,
        params: {
          limit: queryArg.limit,
        },
      }),
    }),
    getCheckpointStorageStatsPodV1AgentsCheckpointsStatsGet: build.query<
      GetCheckpointStorageStatsPodV1AgentsCheckpointsStatsGetApiResponse,
      GetCheckpointStorageStatsPodV1AgentsCheckpointsStatsGetApiArg
    >({
      query: () => ({ url: `/pod/v1/agents/checkpoints/_stats` }),
    }),
    deleteCheckpointThreadPodV1AgentsCheckpointsSessionIdDelete: build.mutation<
      DeleteCheckpointThreadPodV1AgentsCheckpointsSessionIdDeleteApiResponse,
      DeleteCheckpointThreadPodV1AgentsCheckpointsSessionIdDeleteApiArg
    >({
      query: (queryArg) => ({ url: `/pod/v1/agents/checkpoints/${queryArg.sessionId}`, method: "DELETE" }),
    }),
    getCheckpointThreadPodV1AgentsCheckpointsSessionIdGet: build.query<
      GetCheckpointThreadPodV1AgentsCheckpointsSessionIdGetApiResponse,
      GetCheckpointThreadPodV1AgentsCheckpointsSessionIdGetApiArg
    >({
      query: (queryArg) => ({ url: `/pod/v1/agents/checkpoints/${queryArg.sessionId}` }),
    }),
    conversationContext: build.mutation<ConversationContextApiResponse, ConversationContextApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/context`,
        method: "POST",
        body: queryArg.conversationContextRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    draftAgentPodV1AgentsCreationAssistantDraftPost: build.mutation<
      DraftAgentPodV1AgentsCreationAssistantDraftPostApiResponse,
      DraftAgentPodV1AgentsCreationAssistantDraftPostApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/creation-assistant/draft`,
        method: "POST",
        body: queryArg.agentDraftPodRequest,
      }),
    }),
    evaluateAgent: build.mutation<EvaluateAgentApiResponse, EvaluateAgentApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/evaluate`,
        method: "POST",
        body: queryArg.runtimeExecuteRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    executeAgent: build.mutation<ExecuteAgentApiResponse, ExecuteAgentApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/execute`,
        method: "POST",
        body: queryArg.runtimeExecuteRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    executeAgentStream: build.mutation<ExecuteAgentStreamApiResponse, ExecuteAgentStreamApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/execute/stream`,
        method: "POST",
        body: queryArg.runtimeExecuteRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    getKpiTurnsPodV1AgentsKpiTurnsGet: build.query<
      GetKpiTurnsPodV1AgentsKpiTurnsGetApiResponse,
      GetKpiTurnsPodV1AgentsKpiTurnsGetApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/kpi-turns`,
        params: {
          limit: queryArg.limit,
        },
      }),
    }),
    getMcpCatalogPodV1AgentsMcpCatalogGet: build.query<
      GetMcpCatalogPodV1AgentsMcpCatalogGetApiResponse,
      GetMcpCatalogPodV1AgentsMcpCatalogGetApiArg
    >({
      query: () => ({ url: `/pod/v1/agents/mcp-catalog` }),
    }),
    listMcpOauthConnections: build.query<ListMcpOauthConnectionsApiResponse, ListMcpOauthConnectionsApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/mcp-oauth/connections`,
        params: {
          team_id: queryArg.teamId,
          agent_instance_id: queryArg.agentInstanceId,
        },
      }),
    }),
    disconnectMcpOauthConnection: build.mutation<
      DisconnectMcpOauthConnectionApiResponse,
      DisconnectMcpOauthConnectionApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/mcp-oauth/connections/${queryArg.serverId}`,
        method: "DELETE",
        params: {
          team_id: queryArg.teamId,
          agent_instance_id: queryArg.agentInstanceId,
        },
      }),
    }),
    startMcpOauthConnection: build.mutation<StartMcpOauthConnectionApiResponse, StartMcpOauthConnectionApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/mcp-oauth/connections/${queryArg.serverId}`,
        method: "POST",
        body: queryArg.mcpoAuthStart,
        params: {
          team_id: queryArg.teamId,
          agent_instance_id: queryArg.agentInstanceId,
        },
      }),
    }),
    getModelsCatalogPodV1AgentsModelsCatalogGet: build.query<
      GetModelsCatalogPodV1AgentsModelsCatalogGetApiResponse,
      GetModelsCatalogPodV1AgentsModelsCatalogGetApiArg
    >({
      query: () => ({ url: `/pod/v1/agents/models-catalog` }),
    }),
    getDiscoveredModelDetailPodV1AgentsModelsCatalogDetailGet: build.query<
      GetDiscoveredModelDetailPodV1AgentsModelsCatalogDetailGetApiResponse,
      GetDiscoveredModelDetailPodV1AgentsModelsCatalogDetailGetApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/models-catalog/detail`,
        params: {
          source_id: queryArg.sourceId,
          model_id: queryArg.modelId,
        },
      }),
    }),
    refreshModelsCatalogPodV1AgentsModelsCatalogRefreshPost: build.mutation<
      RefreshModelsCatalogPodV1AgentsModelsCatalogRefreshPostApiResponse,
      RefreshModelsCatalogPodV1AgentsModelsCatalogRefreshPostApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/models-catalog/refresh`,
        method: "POST",
        body: queryArg.modelCatalogRefreshRequest,
      }),
    }),
    getPlatformPromptFilePodV1AgentsPlatformPromptGet: build.query<
      GetPlatformPromptFilePodV1AgentsPlatformPromptGetApiResponse,
      GetPlatformPromptFilePodV1AgentsPlatformPromptGetApiArg
    >({
      query: () => ({ url: `/pod/v1/agents/platform-prompt` }),
    }),
    getRuntimePlatformSkills: build.query<GetRuntimePlatformSkillsApiResponse, GetRuntimePlatformSkillsApiArg>({
      query: () => ({ url: `/pod/v1/agents/platform-skills` }),
    }),
    listSessionsPodV1AgentsSessionsGet: build.query<
      ListSessionsPodV1AgentsSessionsGetApiResponse,
      ListSessionsPodV1AgentsSessionsGetApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions`,
        params: {
          user_id: queryArg.userId,
        },
      }),
    }),
    deleteSessionHistoryPodV1AgentsSessionsSessionIdDelete: build.mutation<
      DeleteSessionHistoryPodV1AgentsSessionsSessionIdDeleteApiResponse,
      DeleteSessionHistoryPodV1AgentsSessionsSessionIdDeleteApiArg
    >({
      query: (queryArg) => ({ url: `/pod/v1/agents/sessions/${queryArg.sessionId}`, method: "DELETE" }),
    }),
    deleteSessionFilesystemPodV1AgentsSessionsSessionIdFilesystemDelete: build.mutation<
      DeleteSessionFilesystemPodV1AgentsSessionsSessionIdFilesystemDeleteApiResponse,
      DeleteSessionFilesystemPodV1AgentsSessionsSessionIdFilesystemDeleteApiArg
    >({
      query: (queryArg) => ({ url: `/pod/v1/agents/sessions/${queryArg.sessionId}/filesystem`, method: "DELETE" }),
    }),
    getSessionMessagesPodV1AgentsSessionsSessionIdMessagesGet: build.query<
      GetSessionMessagesPodV1AgentsSessionsSessionIdMessagesGetApiResponse,
      GetSessionMessagesPodV1AgentsSessionsSessionIdMessagesGetApiArg
    >({
      query: (queryArg) => ({ url: `/pod/v1/agents/sessions/${queryArg.sessionId}/messages` }),
    }),
    steerActiveTurnPodV1AgentsSessionsSessionIdSteerPost: build.mutation<
      SteerActiveTurnPodV1AgentsSessionsSessionIdSteerPostApiResponse,
      SteerActiveTurnPodV1AgentsSessionsSessionIdSteerPostApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/steer`,
        method: "POST",
        body: queryArg.runtimeExecuteRequest,
        params: {
          message_id: queryArg.messageId,
        },
      }),
    }),
    getTraceHistoryBoundary: build.query<GetTraceHistoryBoundaryApiResponse, GetTraceHistoryBoundaryApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-history-boundary`,
        params: {
          exchange_id: queryArg.exchangeId,
        },
      }),
    }),
    getTraceHistoryIncident: build.query<GetTraceHistoryIncidentApiResponse, GetTraceHistoryIncidentApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-history-incident/${queryArg.supportErrorRef}`,
      }),
    }),
    listTraceHistoryTurns: build.query<ListTraceHistoryTurnsApiResponse, ListTraceHistoryTurnsApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-history-turns`,
        params: {
          limit: queryArg.limit,
          after_rank: queryArg.afterRank,
          after_exchange: queryArg.afterExchange,
          exchange_id: queryArg.exchangeId,
          latest_only: queryArg.latestOnly,
        },
      }),
    }),
    getTraceHistoryTranscript: build.query<GetTraceHistoryTranscriptApiResponse, GetTraceHistoryTranscriptApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-history-turns/${queryArg.exchangeId}`,
        params: {
          after_rank: queryArg.afterRank,
          limit: queryArg.limit,
        },
      }),
    }),
    getTraceHttpEvidence: build.query<GetTraceHttpEvidenceApiResponse, GetTraceHttpEvidenceApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-http/${queryArg.exchangeId}/${queryArg.ref}`,
        params: {
          request_offset: queryArg.requestOffset,
          response_offset: queryArg.responseOffset,
        },
      }),
    }),
    getTraceMaskedEvidence: build.query<GetTraceMaskedEvidenceApiResponse, GetTraceMaskedEvidenceApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-masked/${queryArg.exchangeId}/${queryArg.kind}`,
        params: {
          ref: queryArg.ref,
          index: queryArg.index,
          after_rank: queryArg.afterRank,
          batch: queryArg.batch,
        },
      }),
    }),
    getTraceModelEvidence: build.query<GetTraceModelEvidenceApiResponse, GetTraceModelEvidenceApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-model/${queryArg.exchangeId}/${queryArg.ref}`,
      }),
    }),
    getTraceSseFramePage: build.query<GetTraceSseFramePageApiResponse, GetTraceSseFramePageApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-sse-frames/${queryArg.exchangeId}/${queryArg.ref}/${queryArg.page}`,
        params: {
          outgoing_payload: queryArg.outgoingPayload,
        },
      }),
    }),
    getTraceSseHeaders: build.query<GetTraceSseHeadersApiResponse, GetTraceSseHeadersApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-sse-headers/${queryArg.exchangeId}/${queryArg.ref}`,
      }),
    }),
    getTraceSseIndexPage: build.query<GetTraceSseIndexPageApiResponse, GetTraceSseIndexPageApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-sse-index/${queryArg.exchangeId}/${queryArg.ref}/${queryArg.page}`,
      }),
    }),
    getTraceSseFrame: build.query<GetTraceSseFrameApiResponse, GetTraceSseFrameApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-sse/${queryArg.exchangeId}/${queryArg.ref}/${queryArg.index}`,
      }),
    }),
    getTraceToolEvidence: build.query<GetTraceToolEvidenceApiResponse, GetTraceToolEvidenceApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/sessions/${queryArg.sessionId}/trace-tool/${queryArg.exchangeId}/${queryArg.ref}`,
      }),
    }),
    getRuntimeInstanceSkills: build.query<GetRuntimeInstanceSkillsApiResponse, GetRuntimeInstanceSkillsApiArg>({
      query: (queryArg) => ({
        url: `/pod/v1/agents/skills`,
        params: {
          agent_instance_id: queryArg.agentInstanceId,
          team_id: queryArg.teamId,
          metadata_version: queryArg.metadataVersion,
        },
      }),
    }),
    getRuntimeInstanceSkillDetail: build.query<
      GetRuntimeInstanceSkillDetailApiResponse,
      GetRuntimeInstanceSkillDetailApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/skills/${queryArg.skillName}`,
        params: {
          agent_instance_id: queryArg.agentInstanceId,
          team_id: queryArg.teamId,
          metadata_version: queryArg.metadataVersion,
        },
      }),
    }),
    listAgentTemplatesPodV1AgentsTemplatesGet: build.query<
      ListAgentTemplatesPodV1AgentsTemplatesGetApiResponse,
      ListAgentTemplatesPodV1AgentsTemplatesGetApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/templates`,
        params: {
          include_non_public: queryArg.includeNonPublic,
        },
      }),
    }),
    listWebResearchActivityPodV1AgentsWebResearchActivityGet: build.query<
      ListWebResearchActivityPodV1AgentsWebResearchActivityGetApiResponse,
      ListWebResearchActivityPodV1AgentsWebResearchActivityGetApiArg
    >({
      query: (queryArg) => ({
        url: `/pod/v1/agents/web-research/activity`,
        params: {
          user_id: queryArg.userId,
          limit: queryArg.limit,
        },
      }),
    }),
    eraseWebResearchActivityPodV1AgentsWebResearchActivityUsersUserIdDelete: build.mutation<
      EraseWebResearchActivityPodV1AgentsWebResearchActivityUsersUserIdDeleteApiResponse,
      EraseWebResearchActivityPodV1AgentsWebResearchActivityUsersUserIdDeleteApiArg
    >({
      query: (queryArg) => ({ url: `/pod/v1/agents/web-research/activity/users/${queryArg.userId}`, method: "DELETE" }),
    }),
  }),
  overrideExisting: false,
});
export { injectedRtkApi as runtimeApi };
export type ListAgentsPodV1AgentsGetApiResponse = /** status 200 Successful Response */ string[];
export type ListAgentsPodV1AgentsGetApiArg = void;
export type GetAuditEventsPodV1AgentsAuditEventsGetApiResponse =
  /** status 200 Successful Response */ AuditEventRecord[];
export type GetAuditEventsPodV1AgentsAuditEventsGetApiArg = {
  limit?: number;
};
export type EvaluateChatControlsPodV1AgentsCapabilitiesChatControlsPostApiResponse =
  /** status 200 Successful Response */ ChatControlsResponse;
export type EvaluateChatControlsPodV1AgentsCapabilitiesChatControlsPostApiArg = {
  chatControlsRequest: ChatControlsRequest;
};
export type EvaluateCapabilityReadinessPodV1AgentsCapabilitiesReadinessPostApiResponse =
  /** status 200 Successful Response */ ReadinessResponse;
export type EvaluateCapabilityReadinessPodV1AgentsCapabilitiesReadinessPostApiArg = {
  readinessRequest: ReadinessRequest;
};
export type CopyCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdCopyConfigPostApiResponse =
  /** status 200 Successful Response */ CapabilityConfigCopyResult;
export type CopyCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdCopyConfigPostApiArg = {
  capabilityId: string;
  capabilityConfigCopyRequest: CapabilityConfigCopyRequest;
};
export type ExportCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdExportConfigPostApiResponse =
  /** status 200 Successful Response */ CapabilityConfigExportResult;
export type ExportCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdExportConfigPostApiArg = {
  capabilityId: string;
  capabilityConfigExportRequest: CapabilityConfigExportRequest;
};
export type ValidateCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdValidateConfigPostApiResponse =
  /** status 200 Successful Response */ StoredCapabilityConfig;
export type ValidateCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdValidateConfigPostApiArg = {
  capabilityId: string;
};
export type ListCheckpointThreadsPodV1AgentsCheckpointsGetApiResponse =
  /** status 200 Successful Response */ CheckpointThreadSummary[];
export type ListCheckpointThreadsPodV1AgentsCheckpointsGetApiArg = {
  limit?: number;
};
export type GetCheckpointStorageStatsPodV1AgentsCheckpointsStatsGetApiResponse =
  /** status 200 Successful Response */ CheckpointStorageStats;
export type GetCheckpointStorageStatsPodV1AgentsCheckpointsStatsGetApiArg = void;
export type DeleteCheckpointThreadPodV1AgentsCheckpointsSessionIdDeleteApiResponse =
  /** status 200 Successful Response */ {
    [key: string]: number;
  };
export type DeleteCheckpointThreadPodV1AgentsCheckpointsSessionIdDeleteApiArg = {
  sessionId: string;
};
export type GetCheckpointThreadPodV1AgentsCheckpointsSessionIdGetApiResponse =
  /** status 200 Successful Response */ CheckpointThreadDetail;
export type GetCheckpointThreadPodV1AgentsCheckpointsSessionIdGetApiArg = {
  sessionId: string;
};
export type ConversationContextApiResponse = /** status 200 Successful Response */ ConversationContextUsage;
export type ConversationContextApiArg = {
  person?: string | null;
  run?: string | null;
  agent?: string | null;
  conversationContextRequest: ConversationContextRequest;
};
export type DraftAgentPodV1AgentsCreationAssistantDraftPostApiResponse =
  /** status 200 Successful Response */ AgentDraftResult;
export type DraftAgentPodV1AgentsCreationAssistantDraftPostApiArg = {
  agentDraftPodRequest: AgentDraftPodRequest;
};
export type EvaluateAgentApiResponse = /** status 200 Successful Response */ EvalTrace;
export type EvaluateAgentApiArg = {
  person?: string | null;
  run?: string | null;
  agent?: string | null;
  runtimeExecuteRequest: RuntimeExecuteRequest;
};
export type ExecuteAgentApiResponse = /** status 200 Successful Response */
  | (
      | ({
          kind: "assistant_delta";
        } & AssistantDeltaRuntimeEvent)
      | ({
          kind: "awaiting_human";
        } & AwaitingHumanRuntimeEvent)
      | ({
          kind: "content_policy_explanation";
        } & ContentPolicyExplanationRuntimeEvent)
      | ({
          kind: "execution_error";
        } & RuntimeErrorEvent)
      | ({
          kind: "execution_interrupted";
        } & ExecutionInterruptedRuntimeEvent)
      | ({
          kind: "final";
        } & FinalRuntimeEvent)
      | ({
          kind: "node_error";
        } & NodeErrorRuntimeEvent)
      | ({
          kind: "session_title";
        } & SessionTitleRuntimeEvent)
      | ({
          kind: "status";
        } & StatusRuntimeEvent)
      | ({
          kind: "steered_user_message";
        } & SteeredUserMessageRuntimeEvent)
      | ({
          kind: "thought_delta";
        } & ThoughtDeltaEvent)
      | ({
          kind: "thought_end";
        } & ThoughtEndEvent)
      | ({
          kind: "thought_start";
        } & ThoughtStartEvent)
      | ({
          kind: "tool_call";
        } & ToolCallRuntimeEvent)
      | ({
          kind: "tool_result";
        } & ToolResultRuntimeEvent)
      | ({
          kind: "turn_persisted";
        } & TurnPersistedEvent)
    )
  | RuntimeErrorPayload;
export type ExecuteAgentApiArg = {
  person?: string | null;
  run?: string | null;
  agent?: string | null;
  runtimeExecuteRequest: RuntimeExecuteRequest;
};
export type ExecuteAgentStreamApiResponse = /** status 200 Successful Response */ any;
export type ExecuteAgentStreamApiArg = {
  person?: string | null;
  run?: string | null;
  agent?: string | null;
  runtimeExecuteRequest: RuntimeExecuteRequest;
};
export type GetKpiTurnsPodV1AgentsKpiTurnsGetApiResponse = /** status 200 Successful Response */ KpiTurnRecord[];
export type GetKpiTurnsPodV1AgentsKpiTurnsGetApiArg = {
  limit?: number;
};
export type GetMcpCatalogPodV1AgentsMcpCatalogGetApiResponse = /** status 200 Successful Response */ McpCatalogResponse;
export type GetMcpCatalogPodV1AgentsMcpCatalogGetApiArg = void;
export type ListMcpOauthConnectionsApiResponse = /** status 200 Successful Response */ McpoAuthConnection[];
export type ListMcpOauthConnectionsApiArg = {
  teamId: string;
  agentInstanceId: string;
};
export type DisconnectMcpOauthConnectionApiResponse = unknown;
export type DisconnectMcpOauthConnectionApiArg = {
  serverId: string;
  teamId: string;
  agentInstanceId: string;
};
export type StartMcpOauthConnectionApiResponse = /** status 200 Successful Response */ McpoAuthRedirect;
export type StartMcpOauthConnectionApiArg = {
  serverId: string;
  teamId: string;
  agentInstanceId: string;
  mcpoAuthStart: McpoAuthStart;
};
export type GetModelsCatalogPodV1AgentsModelsCatalogGetApiResponse =
  /** status 200 Successful Response */ ModelCatalogResponse;
export type GetModelsCatalogPodV1AgentsModelsCatalogGetApiArg = void;
export type GetDiscoveredModelDetailPodV1AgentsModelsCatalogDetailGetApiResponse =
  /** status 200 Successful Response */ {
    [key: string]: any;
  };
export type GetDiscoveredModelDetailPodV1AgentsModelsCatalogDetailGetApiArg = {
  sourceId: string;
  modelId: string;
};
export type RefreshModelsCatalogPodV1AgentsModelsCatalogRefreshPostApiResponse =
  /** status 200 Successful Response */ ModelCatalogResponse;
export type RefreshModelsCatalogPodV1AgentsModelsCatalogRefreshPostApiArg = {
  modelCatalogRefreshRequest: ModelCatalogRefreshRequest;
};
export type GetPlatformPromptFilePodV1AgentsPlatformPromptGetApiResponse =
  /** status 200 Successful Response */ PlatformPromptFileResponse;
export type GetPlatformPromptFilePodV1AgentsPlatformPromptGetApiArg = void;
export type GetRuntimePlatformSkillsApiResponse = /** status 200 Successful Response */ SkillCatalog;
export type GetRuntimePlatformSkillsApiArg = void;
export type ListSessionsPodV1AgentsSessionsGetApiResponse = /** status 200 Successful Response */ string[];
export type ListSessionsPodV1AgentsSessionsGetApiArg = {
  userId?: string | null;
};
export type DeleteSessionHistoryPodV1AgentsSessionsSessionIdDeleteApiResponse = /** status 200 Successful Response */ {
  [key: string]: number;
};
export type DeleteSessionHistoryPodV1AgentsSessionsSessionIdDeleteApiArg = {
  sessionId: string;
};
export type DeleteSessionFilesystemPodV1AgentsSessionsSessionIdFilesystemDeleteApiResponse =
  /** status 200 Successful Response */ ConversationFilesystemPurgeResponse;
export type DeleteSessionFilesystemPodV1AgentsSessionsSessionIdFilesystemDeleteApiArg = {
  sessionId: string;
};
export type GetSessionMessagesPodV1AgentsSessionsSessionIdMessagesGetApiResponse =
  /** status 200 Successful Response */ ChatMessage[];
export type GetSessionMessagesPodV1AgentsSessionsSessionIdMessagesGetApiArg = {
  sessionId: string;
};
export type SteerActiveTurnPodV1AgentsSessionsSessionIdSteerPostApiResponse =
  /** status 202 Successful Response */ ChatMessage;
export type SteerActiveTurnPodV1AgentsSessionsSessionIdSteerPostApiArg = {
  sessionId: string;
  messageId: string;
  runtimeExecuteRequest: RuntimeExecuteRequest;
};
export type GetTraceHistoryBoundaryApiResponse = /** status 200 Successful Response */ TraceHistoryBoundary | null;
export type GetTraceHistoryBoundaryApiArg = {
  sessionId: string;
  exchangeId?: string | null;
};
export type GetTraceHistoryIncidentApiResponse = /** status 200 Successful Response */ TraceHistoryIncident | null;
export type GetTraceHistoryIncidentApiArg = {
  sessionId: string;
  supportErrorRef: string;
};
export type ListTraceHistoryTurnsApiResponse = /** status 200 Successful Response */ TraceHistoryBoundary[];
export type ListTraceHistoryTurnsApiArg = {
  sessionId: string;
  limit?: number;
  afterRank?: number;
  afterExchange?: string;
  exchangeId?: string | null;
  latestOnly?: boolean;
};
export type GetTraceHistoryTranscriptApiResponse = /** status 200 Successful Response */ TraceHistoryTranscript;
export type GetTraceHistoryTranscriptApiArg = {
  sessionId: string;
  exchangeId: string;
  afterRank?: number;
  limit?: number;
};
export type GetTraceHttpEvidenceApiResponse = /** status 200 Successful Response */ TraceHttpEvidence;
export type GetTraceHttpEvidenceApiArg = {
  sessionId: string;
  exchangeId: string;
  ref: string;
  requestOffset?: number;
  responseOffset?: number;
};
export type GetTraceMaskedEvidenceApiResponse = /** status 200 Successful Response */ TraceMaskedEvidence;
export type GetTraceMaskedEvidenceApiArg = {
  sessionId: string;
  exchangeId: string;
  kind: TraceMaskedKind;
  ref?: string | null;
  index?: number;
  afterRank?: number;
  batch?: boolean;
};
export type GetTraceModelEvidenceApiResponse = /** status 200 Successful Response */ TraceModelEvidence;
export type GetTraceModelEvidenceApiArg = {
  sessionId: string;
  exchangeId: string;
  ref: string;
};
export type GetTraceSseFramePageApiResponse = /** status 200 Successful Response */ TraceSseFramePage;
export type GetTraceSseFramePageApiArg = {
  sessionId: string;
  exchangeId: string;
  ref: string;
  page: number;
  outgoingPayload?: boolean;
};
export type GetTraceSseHeadersApiResponse = /** status 200 Successful Response */ TraceSseHeaders;
export type GetTraceSseHeadersApiArg = {
  sessionId: string;
  exchangeId: string;
  ref: string;
};
export type GetTraceSseIndexPageApiResponse = /** status 200 Successful Response */ TraceSseFrameIndexPage;
export type GetTraceSseIndexPageApiArg = {
  sessionId: string;
  exchangeId: string;
  ref: string;
  page: number;
};
export type GetTraceSseFrameApiResponse = /** status 200 Successful Response */ TraceSseFrame;
export type GetTraceSseFrameApiArg = {
  sessionId: string;
  exchangeId: string;
  ref: string;
  index: number;
};
export type GetTraceToolEvidenceApiResponse = /** status 200 Successful Response */ TraceToolEvidence;
export type GetTraceToolEvidenceApiArg = {
  sessionId: string;
  exchangeId: string;
  ref: string;
};
export type GetRuntimeInstanceSkillsApiResponse = /** status 200 Successful Response */ SkillCatalog;
export type GetRuntimeInstanceSkillsApiArg = {
  agentInstanceId: string;
  teamId: string;
  metadataVersion?: number;
};
export type GetRuntimeInstanceSkillDetailApiResponse = /** status 200 Successful Response */ SkillDetail;
export type GetRuntimeInstanceSkillDetailApiArg = {
  skillName: string;
  agentInstanceId: string;
  teamId: string;
  metadataVersion?: number;
};
export type ListAgentTemplatesPodV1AgentsTemplatesGetApiResponse =
  /** status 200 Successful Response */ AgentTemplateSummary[];
export type ListAgentTemplatesPodV1AgentsTemplatesGetApiArg = {
  includeNonPublic?: boolean;
};
export type ListWebResearchActivityPodV1AgentsWebResearchActivityGetApiResponse =
  /** status 200 Successful Response */ WebResearchActivity[];
export type ListWebResearchActivityPodV1AgentsWebResearchActivityGetApiArg = {
  userId?: string | null;
  limit?: number;
};
export type EraseWebResearchActivityPodV1AgentsWebResearchActivityUsersUserIdDeleteApiResponse =
  /** status 200 Successful Response */ {
    [key: string]: number;
  };
export type EraseWebResearchActivityPodV1AgentsWebResearchActivityUsersUserIdDeleteApiArg = {
  userId: string;
};
export type AuditEventRecord = {
  agent_id?: string | null;
  agent_instance_id?: string | null;
  audit_event: string;
  team_id?: string | null;
  ts: string;
  user_id?: string;
};
export type ValidationError = {
  ctx?: object;
  input?: any;
  loc: (string | number)[];
  msg: string;
  type: string;
};
export type HttpValidationError = {
  detail?: ValidationError[];
};
export type ChatControlItem = {
  params?: {
    [key: string]: any;
  } | null;
  widget: string;
};
export type ChatControlsResult = {
  capability_id: string;
  controls?: ChatControlItem[];
  error?: string | null;
  manifest_version?: string;
};
export type ChatControlsResponse = {
  results?: ChatControlsResult[];
};
export type StoredCapabilityConfig = {
  config?: {
    [key: string]: any;
  };
  schema_version: string;
};
export type ChatControlsRequestItem = {
  capability_id: string;
  config_envelope?: StoredCapabilityConfig | null;
};
export type ChatControlsRequest = {
  items?: ChatControlsRequestItem[];
};
export type ReadinessResult = {
  capability_id: string;
  detail?: string | null;
  state: "ready" | "pending" | "failed";
};
export type ReadinessResponse = {
  results?: ReadinessResult[];
};
export type ReadinessRequestItem = {
  capability_id: string;
  stored: StoredCapabilityConfig;
};
export type ReadinessRequest = {
  agent_instance_id: string;
  items?: ReadinessRequestItem[];
  team_id?: string | null;
};
export type PreparationCopyAsset = {
  content_base64: string;
  filename: string;
  slot_key: string;
};
export type CapabilityConfigCopyResult = {
  config?: {
    [key: string]: any;
  };
  notices?: string[];
  preparation_assets?: PreparationCopyAsset[];
  schema_version: string;
};
export type CapabilityConfigCopyRequest = {
  /** Configuration files by asset key, base64-encoded. When set, the pod reads the files from here instead of the source agent instance, so a copy can be prepared from an exported snapshot. */
  asset_files?: {
    [key: string]: string;
  } | null;
  config: StoredCapabilityConfig;
  preparation_assets?: PreparationCopyAsset[] | null;
  source_agent_instance_id: string;
  source_team_id: string;
  target_agent_instance_id: string;
  target_team_id: string;
};
export type CapabilityConfigExportResult = {
  config?: {
    [key: string]: any;
  };
  files?: {
    [key: string]: string;
  };
  schema_version: string;
};
export type CapabilityConfigExportRequest = {
  agent_instance_id: string;
  config: StoredCapabilityConfig;
  preparation_assets?: PreparationCopyAsset[] | null;
  team_id: string;
};
export type CheckpointThreadSummary = {
  blob_bytes_total: number;
  blob_count: number;
  checkpoint_bytes_total: number;
  checkpoint_count: number;
  first_created_at: string | null;
  latest_created_at: string | null;
  pending_write_count: number;
  session_id: string;
};
export type CheckpointStorageStats = {
  blob_bytes_approx: number;
  blob_count: number;
  checkpoint_bytes_approx: number;
  checkpoint_count: number;
  pending_write_count: number;
  thread_count: number;
};
export type CheckpointEntry = {
  checkpoint_bytes: number;
  checkpoint_id: string;
  created_at: string | null;
  metadata: {
    [key: string]: any;
  };
  node_names: string[];
  parent_checkpoint_id: string | null;
  pending_write_count: number;
  source: string | null;
  step: number | null;
};
export type CheckpointThreadDetail = {
  checkpoints: CheckpointEntry[];
  session_id: string;
};
export type ConversationContextUsage = {
  compaction_after_rank?: number | null;
  input_budget_tokens: number;
  outcome?: "measured" | "compacted" | "already_compact";
  used_tokens: number;
};
export type ConversationContextRequest = {
  agent_instance_id: string;
  chat_default_profile_id?: string | null;
  chat_profile_id?: string | null;
  compact?: boolean;
  session_id?: string | null;
  team_id: string;
};
export type AgentDraftResult = {
  /** Recommended capabilities, always a subset of the request's. */
  capability_ids?: string[];
  /** One sentence; None when the model gave none. */
  description?: string | null;
  name?: string | null;
  role?: string | null;
  system_prompt: string;
};
export type AgentDraftCapabilityCandidate = {
  description?: string;
  id: string;
  name: string;
};
export type AgentDraftPodRequest = {
  agent_name?: string | null;
  agent_role?: string | null;
  capabilities?: AgentDraftCapabilityCandidate[];
  /** The user's own words: role, mission, audience, constraints. */
  description: string;
  /** UI language (BCP 47, e.g. 'fr', 'en'); the prompt is written in it. */
  language?: string;
  team_id: string;
};
export type EvalStep = {
  arguments?: {
    [key: string]: any;
  } | null;
  call_id?: string | null;
  content?: string | null;
  error_message?: string | null;
  is_error?: boolean | null;
  kind: string;
  node_id?: string | null;
  tool_name?: string | null;
};
export type EvalTrace = {
  agent_id: string;
  agent_tags?: string[];
  error?: string | null;
  finish_reason?: string | null;
  input: string;
  latency_ms: number;
  model_name?: string | null;
  output?: string | null;
  retrieval_context?: string[];
  session_id: string;
  steps?: EvalStep[];
  token_usage?: {
    [key: string]: number;
  } | null;
  tools_called?: string[];
};
export type ConversationTurn = {
  agent_name?: string | null;
  agent_response: string;
  user_message: string;
};
export type TurnAttachment = {
  attachment_id: string;
  mime?: string | null;
  name: string;
};
export type TurnCommandPrompt = {
  command: string;
  draft_offset: number;
  prompt_id?: string | null;
  prompt_name?: string | null;
  text_length: number;
  text_offset: number;
};
export type TurnCommand = {
  appended_text?: string;
  command: string;
  draft_command_offset?: number | null;
  draft_text?: string | null;
  prompt_id?: string | null;
  prompt_name?: string | null;
  prompts?: TurnCommandPrompt[] | null;
};
export type SkillInvocation = {
  name: string;
};
export type RuntimeContext = {
  access_token?: string | null;
  access_token_expires_at?: number | null;
  agent_instance_id?: string | null;
  /** Whether this interactive conversation offers the agent's ask_user tool. True mounts it, False disables it for new turns, and None means no interactive control was offered. */
  ask_user?: boolean | null;
  attachments?: TurnAttachment[] | null;
  attachments_markdown?: string | null;
  /** Set on a conversation's first turn: the runtime then generates a short title from this turn's input and streams it as a `session_title` event. Later renames belong to the user. */
  auto_title?: boolean | null;
  /** Team-chosen default chat model profile id, resolved by control-plane from the team's TeamRoutingPolicy at prepare-execution and forwarded unchanged for the rest of the session — same channel as context_prompt_text, not re-fetched per turn. Applied by RoutedChatModelFactory only when no static models_catalog.yaml agent_profile_overrides entry matches — the static YAML override remains an ops-level override this can never beat. */
  chat_default_profile_id?: string | null;
  /** The user's per-conversation chat model choice: a chat profile id picked in the composer and sent on every turn. Client-forwarded, so the pod accepts it only if the profile is a known chat profile whose model is in `usable_model_ids` and not in `team_disabled_model_ids`; otherwise it is ignored and logged. Ranks below the platform binding and the pod's per-agent override, above the instance recommendation and the team default. */
  chat_profile_id?: string | null;
  command?: TurnCommand | null;
  context_prompt_text?: string | null;
  correlation_id?: string | null;
  deep_search?: boolean | null;
  exchange_id?: string | null;
  execution_action?: ("execute" | "resume") | null;
  include_corpus_scope?: boolean | null;
  include_session_scope?: boolean | null;
  language?: string | null;
  /** The user's per-question reasoning choice (REASON-01 level 4, `MODEL-REASONING-ENABLEMENT-RFC.md` §7), set by the composer toggle. Travels per turn on this context exactly like `search_policy`/`search_rag_scope` — reasoning is a property of the model call, not a tool, so it is a platform chat option and NOT a capability's `turn_options` slice.
    
    Only `True` reasons, and only on a model within `reasoning_enabled_model_ids` (a ceiling this cannot raise). `False` and `None` both mean no reasoning: callers that send nothing (OpenAI-compatible, evaluation) never reason by accident. Kept `bool | None` for wire compatibility. */
  reasoning?: boolean | null;
  /** kind="model" capability ids whose reasoning a platform admin has switched ON (`MODEL-REASONING-ENABLEMENT-RFC.md` §5, REASON-01), resolved by control-plane at prepare-execution and forwarded unchanged for the rest of the session — same channel and same 'not re-fetched per turn' contract as chat_default_profile_id above. GLOBAL, not per team: this is an activation ('does this model run with reasoning'), not a permission — per-team model authorization is the separate, untouched `usable_model_ids` (§5.1/§5.4).
    
    OFF BY DEFAULT, and this is a real semantic difference from `usable_model_ids`: there, `None` means 'unrestricted'; here `None` and `[]` mean the same thing as any absent id — reasoning does NOT run. A model reasons only by being named in this list (§5.6). RoutedChatModelFactory enforces it by STRIPPING the reasoning settings at client construction (§5.6.2).
    
    As BOUND on a managed instance turn, this is the platform list resolved server-side on the runtime binding; a turn without a managed instance binds an empty list. No agent-level setting narrows it. */
  reasoning_enabled_model_ids?: string[] | null;
  refresh_token?: string | null;
  search_policy?: ("strict" | "hybrid" | "semantic") | null;
  search_rag_scope?: ("corpus_only" | "hybrid" | "general_only") | null;
  selected_chat_context_ids?: string[] | null;
  selected_document_libraries_ids?: string[] | null;
  selected_document_uids?: string[] | null;
  session_id?: string | null;
  skill?: SkillInvocation | null;
  skills?: SkillInvocation[] | null;
  team_id?: string | null;
  template_agent_id?: string | null;
  trace_id?: string | null;
  user_email?: string | null;
  user_id?: string | null;
  user_name?: string | null;
};
export type RuntimeExecuteRequest =
  | {
      /** Direct template agent_id. For internal/dev use only. */
      agent_id?: string | null;
      /** Managed agent instance ID (preferred). The pod authorizes the caller (Keycloak JWT + OpenFGA) on runtime_context.team_id. */
      agent_instance_id: string | null;
      /** Optional tuning value overrides for direct template execution (agent_id mode). Ignored when agent_instance_id is set. Intended for CLI and dev tooling — not for production frontend calls. */
      inline_tuning?: {
        [key: string]:
          | string
          | number
          | number
          | boolean
          | (string | number | number | boolean)[]
          | {
              [key: string]: string | number | number | boolean;
            };
      } | null;
      /** User turn input. Ignored when resume_payload is set (HITL resume). */
      input?: string;
      /** LangGraph's own Interrupt.id for the HITL occurrence being resumed (ReAct and Graph agents). Echoed back verbatim from the AwaitingHumanRuntimeEvent.request.interrupt_id the frontend received, and validated against the currently pending interrupt. */
      interrupt_id?: string | null;
      /** Answer to an ExecutionInterruptedRuntimeEvent: 'continue' resumes the unfinished Graph execution at its pending step (input must be empty); 'restart' runs this input as a new turn. */
      interrupted_action?: ("continue" | "restart") | null;
      /** Echoed from ExecutionInterruptedRuntimeEvent.interruption_id; required with interrupted_action='continue' and valid only there. */
      interruption_id?: string | null;
      /** Prior conversation turns forwarded by the calling agent. Used to seed memory in sub-agents invoked via context.invoke_agent(). Graph sub-agents receive history through build_turn_state; ReAct sub-agents receive it as a leading SystemMessage. */
      invocation_turns?: ConversationTurn[];
      /** Identifier of one HITL pause within a LangGraph interrupt. Echoed back from HumanInputRequest.occurrence_id when present and valid only on a resume request. */
      occurrence_id?: string | null;
      /** Identity of a previously submitted in-thread message starting its ordinary turn. */
      pending_message_id?: string | null;
      /** HITL resume data returned by the user after an AwaitingHumanRuntimeEvent. When set, input is ignored and the graph resumes from its checkpointed state. */
      resume_payload?: any | null;
      /** Per-request execution context carrying per-turn user retrieval selections (library IDs, search policy, context prompt text) and user auth delegation. Group A identity fields (user_id, team_id, session_id): for managed execution the pod authorizes the caller against OpenFGA on team_id, so team_id MUST be set. Group B auth fields (access_token, refresh_token) are required when the runtime calls knowledge-flow backend on behalf of the user. */
      runtime_context: RuntimeContext | null;
      /** Session identifier for multi-turn continuity. Keep stable across turns. */
      session_id?: string | null;
      /** Per-capability typed chat-time values, keyed by capability id. Each slice is validated at turn start against the owning capability's TurnOptionsModel; an unknown capability id or an invalid slice is a typed 422 (RFC §3.5). The envelope is generic — the key is the discriminator — but every leaf is a typed model exported to OpenAPI, so each composer widget writes into turn_options[capability_id]. */
      turn_options?: {
        [key: string]: {
          [key: string]: any;
        };
      };
    }
  | {
      /** Direct template agent_id. For internal/dev use only. */
      agent_id: string | null;
      /** Managed agent instance ID (preferred). The pod authorizes the caller (Keycloak JWT + OpenFGA) on runtime_context.team_id. */
      agent_instance_id?: string | null;
      /** Optional tuning value overrides for direct template execution (agent_id mode). Ignored when agent_instance_id is set. Intended for CLI and dev tooling — not for production frontend calls. */
      inline_tuning?: {
        [key: string]:
          | string
          | number
          | number
          | boolean
          | (string | number | number | boolean)[]
          | {
              [key: string]: string | number | number | boolean;
            };
      } | null;
      /** User turn input. Ignored when resume_payload is set (HITL resume). */
      input?: string;
      /** LangGraph's own Interrupt.id for the HITL occurrence being resumed (ReAct and Graph agents). Echoed back verbatim from the AwaitingHumanRuntimeEvent.request.interrupt_id the frontend received, and validated against the currently pending interrupt. */
      interrupt_id?: string | null;
      /** Answer to an ExecutionInterruptedRuntimeEvent: 'continue' resumes the unfinished Graph execution at its pending step (input must be empty); 'restart' runs this input as a new turn. */
      interrupted_action?: ("continue" | "restart") | null;
      /** Echoed from ExecutionInterruptedRuntimeEvent.interruption_id; required with interrupted_action='continue' and valid only there. */
      interruption_id?: string | null;
      /** Prior conversation turns forwarded by the calling agent. Used to seed memory in sub-agents invoked via context.invoke_agent(). Graph sub-agents receive history through build_turn_state; ReAct sub-agents receive it as a leading SystemMessage. */
      invocation_turns?: ConversationTurn[];
      /** Identifier of one HITL pause within a LangGraph interrupt. Echoed back from HumanInputRequest.occurrence_id when present and valid only on a resume request. */
      occurrence_id?: string | null;
      /** Identity of a previously submitted in-thread message starting its ordinary turn. */
      pending_message_id?: string | null;
      /** HITL resume data returned by the user after an AwaitingHumanRuntimeEvent. When set, input is ignored and the graph resumes from its checkpointed state. */
      resume_payload?: any | null;
      /** Per-request execution context carrying per-turn user retrieval selections (library IDs, search policy, context prompt text) and user auth delegation. Group A identity fields (user_id, team_id, session_id): for managed execution the pod authorizes the caller against OpenFGA on team_id, so team_id MUST be set. Group B auth fields (access_token, refresh_token) are required when the runtime calls knowledge-flow backend on behalf of the user. */
      runtime_context?: RuntimeContext | null;
      /** Session identifier for multi-turn continuity. Keep stable across turns. */
      session_id?: string | null;
      /** Per-capability typed chat-time values, keyed by capability id. Each slice is validated at turn start against the owning capability's TurnOptionsModel; an unknown capability id or an invalid slice is a typed 422 (RFC §3.5). The envelope is generic — the key is the discriminator — but every leaf is a typed model exported to OpenAPI, so each composer widget writes into turn_options[capability_id]. */
      turn_options?: {
        [key: string]: {
          [key: string]: any;
        };
      };
    };
export type AssistantDeltaRuntimeEvent = {
  delta: string;
  kind?: "assistant_delta";
  rank?: number | null;
  sequence?: number;
};
export type HumanChoiceOption = {
  default?: boolean;
  description?: string | null;
  id: string;
  label: string;
};
export type PendingToolCall = {
  args_preview?: string;
  tool_call_id?: string;
  tool_name: string;
};
export type HumanInputRequest = {
  choices?: HumanChoiceOption[];
  free_text?: boolean;
  interrupt_id?: string | null;
  metadata?: {
    [key: string]: string | number | number | boolean | null;
  };
  occurrence_id?: string | null;
  pending_calls?: PendingToolCall[];
  question?: string | null;
  stage?: string | null;
  title?: string | null;
};
export type VectorSearchHit = {
  author?: string | null;
  /** Position of the chunk inside its source document, used to restore document order */
  chunk_index?: number | null;
  /** content (default, real ingested prose/data) or 'dataset_pointer' (a discovery pointer to a structured dataset, never citable as a source) or 'markdown_table' (a Markdown table kept whole or split on row boundaries). */
  chunk_kind?: string | null;
  citation_url?: string | null;
  confidential?: boolean | null;
  content: string;
  created?: string | null;
  embedding_model?: string | null;
  file_name?: string | null;
  file_path?: string | null;
  has_visual_evidence?: boolean | null;
  language?: string | null;
  license?: string | null;
  mime_type?: string | null;
  modified?: string | null;
  page?: number | null;
  preview_at_url?: string | null;
  preview_url?: string | null;
  pull_location?: string | null;
  rank?: number | null;
  repo_url?: string | null;
  repository?: string | null;
  retrieval_session_id?: string | null;
  retrieved_at?: string | null;
  /** Similarity score from vector search */
  score: number;
  section?: string | null;
  slide_id?: number | null;
  slide_image_uri?: string | null;
  tag_full_paths?: string[];
  tag_ids?: string[];
  tag_names?: string[];
  title: string;
  token_count?: number | null;
  /** File type/category */
  type?: string | null;
  /** Document UID */
  uid: string;
  vector_index?: string | null;
  viewer_fragment?: string | null;
};
export type ChartPart = {
  /** View: bar/bar_horizontal for category comparison; bar_stacked for parts of totals; line/area for ordered trends; area_stacked for cumulative trends; pie/donut for a few shares; scatter for numeric x/y correlation; radar for category profiles; radial_bar for ranked nonnegative values; funnel for ordered stages; treemap for relative sizes; composed for a bar series plus line series; table for details. Histogram bins use bar. */
  chart_type:
    | "bar"
    | "bar_horizontal"
    | "bar_stacked"
    | "line"
    | "area"
    | "area_stacked"
    | "pie"
    | "donut"
    | "scatter"
    | "radar"
    | "radial_bar"
    | "funnel"
    | "treemap"
    | "composed"
    | "table";
  /** For grouped bars in long-form rows, the column naming each bar group. */
  group_key?: string | null;
  /** Actual rows returned by a data tool, with JSON scalar values. */
  rows: {
    [key: string]: string | number | number | boolean | null;
  }[];
  title: string;
  type?: "chart";
  x_key?: string | null;
  y_keys?: string[];
};
export type GeoPart = {
  fit_bounds?: boolean;
  geojson: {
    [key: string]: any;
  };
  popup_property?: string | null;
  style?: {
    [key: string]: any;
  } | null;
  type?: "geo";
};
export type LinkKind = "citation" | "download" | "external" | "dashboard" | "related" | "view";
export type LinkPart = {
  document_uid?: string | null;
  file_name?: string | null;
  href?: string | null;
  kind?: LinkKind;
  mime?: string | null;
  rel?: string | null;
  source_id?: string | null;
  title?: string | null;
  type?: "link";
};
export type AwaitingHumanRuntimeEvent = {
  context_tokens?: number | null;
  kind?: "awaiting_human";
  model_name?: string | null;
  pause_metadata_rank?: number | null;
  rank?: number | null;
  request: HumanInputRequest;
  sequence?: number;
  sources?: VectorSearchHit[];
  token_usage?: {
    [key: string]: number;
  } | null;
  ui_parts?: (
    | ({
        type: "chart";
      } & ChartPart)
    | ({
        type: "geo";
      } & GeoPart)
    | ({
        type: "link";
      } & LinkPart)
  )[];
};
export type ContentPolicyExplanationRuntimeEvent = {
  explanation: "review_sharing" | "contact_support";
  kind?: "content_policy_explanation";
  rank?: number | null;
  sequence?: number;
  support_error_ref: string;
};
export type ContentPolicyContext = {
  evaluated_inputs?: (
    | "system_instructions"
    | "current_message"
    | "conversation_history"
    | "tool_results"
    | "model_input"
  )[];
  related_document_uids?: string[];
  system_instructions_are_origin?: boolean;
  tool_name?: string | null;
};
export type ContentNotice = {
  categories?: (
    | "hate"
    | "harassment"
    | "self_harm"
    | "sexual"
    | "violence"
    | "dangerous"
    | "protected_material_code"
    | "protected_material_text"
    | "privacy"
    | "prompt_attack"
    | "blocklist"
    | "illicit"
    | "health"
    | "financial"
    | "legal"
  )[];
  code?: "content_policy_blocked";
  kind: "prompt_blocked" | "output_filtered" | "model_refusal" | "content_blocked";
  origin?: ("user_message" | "tool") | null;
};
export type RuntimeStopReason = "authority_lost" | "cancelled" | "delegation_unavailable";
export type TraceFailureCategory =
  | "content_policy_blocked"
  | "http_5xx"
  | "http_429"
  | "http_400"
  | "http_other_4xx"
  | "stream_interrupted"
  | "timeout_or_connection"
  | "context_limit"
  | "tool_or_capability"
  | "internal_or_unknown";
export type RuntimeErrorEvent = {
  content_context?: ContentPolicyContext | null;
  content_notice?: ContentNotice | null;
  content_policy_reason?: "thales_data_protection" | null;
  kind?: "execution_error";
  message: string;
  rank?: number | null;
  reason?: RuntimeStopReason | null;
  sequence?: number;
  support_error_ref?: string | null;
  trace_failure_category?: TraceFailureCategory | null;
};
export type ExecutionInterruptedRuntimeEvent = {
  interruption_id: string;
  kind?: "execution_interrupted";
  rank?: number | null;
  request: HumanInputRequest;
  sequence?: number;
};
export type FinishReason = "stop" | "length" | "content_filter" | "tool_calls" | "error" | "other";
export type FinalRuntimeEvent = {
  content?: string;
  context_tokens?: number | null;
  /** Server-assigned exchange ID of a managed reply. */
  exchange_id?: string | null;
  finish_reason?: FinishReason | null;
  kind?: "final";
  model_name?: string | null;
  rank?: number | null;
  sequence?: number;
  sources?: VectorSearchHit[];
  token_usage?: {
    [key: string]: number;
  } | null;
  ui_parts?: (
    | ({
        type: "chart";
      } & ChartPart)
    | ({
        type: "geo";
      } & GeoPart)
    | ({
        type: "link";
      } & LinkPart)
  )[];
};
export type NodeErrorRuntimeEvent = {
  error_message: string;
  kind?: "node_error";
  node_id: string;
  rank?: number | null;
  routed_to: string;
  sequence?: number;
};
export type SessionTitleRuntimeEvent = {
  kind?: "session_title";
  rank?: number | null;
  sequence?: number;
  title: string;
};
export type SkillLoadAttribution = {
  agent_id: string;
  builtin?: boolean;
  child?: boolean;
  child_id?: string | null;
  load_id: string;
  name: string;
  origin: "user" | "agent";
  /** The actual instruction read did not prove full-file coverage. */
  partial?: boolean;
  revision: string;
};
export type StatusRuntimeEvent = {
  detail?: string | null;
  kind?: "status";
  rank?: number | null;
  sequence?: number;
  skill_load?: SkillLoadAttribution | null;
  status: string;
};
export type SteeredUserMessageRuntimeEvent = {
  content: string;
  kind?: "steered_user_message";
  message_id: string;
  rank?: number | null;
  sequence?: number;
};
export type ThoughtDeltaEvent = {
  delta: string;
  kind?: "thought_delta";
  rank?: number | null;
  sequence?: number;
  thought_id: string;
};
export type ThoughtEndEvent = {
  conclusion?: string | null;
  duration_ms?: number | null;
  kind?: "thought_end";
  rank?: number | null;
  sequence?: number;
  thought_id: string;
};
export type ThoughtStartEvent = {
  kind?: "thought_start";
  phase: "planning" | "tool_use" | "observation" | "reflection" | "synthesis";
  rank?: number | null;
  sequence?: number;
  source?: "authored" | "model_native";
  thought_id: string;
  title?: string | null;
};
export type ToolCallRuntimeEvent = {
  arguments?: {
    [key: string]: any;
  };
  call_id: string;
  kind?: "tool_call";
  rank?: number | null;
  sequence?: number;
  tool_name: string;
};
export type ToolResultRuntimeEvent = {
  call_id: string;
  content?: string;
  is_error?: boolean;
  kind?: "tool_result";
  latency_ms?: number | null;
  rank?: number | null;
  sequence?: number;
  sources?: VectorSearchHit[];
  tool_name?: string | null;
  ui_parts?: (
    | ({
        type: "chart";
      } & ChartPart)
    | ({
        type: "geo";
      } & GeoPart)
    | ({
        type: "link";
      } & LinkPart)
  )[];
};
export type TurnPersistedEvent = {
  exchange_id?: string | null;
  kind?: "turn_persisted";
  rank?: number | null;
  sequence?: number;
  session_id: string;
};
export type RuntimeErrorPayload = {
  error: string;
};
export type KpiTurnRecord = {
  exchange_id: string;
  finish_reason?: string;
  input_tokens?: number | null;
  is_error: boolean;
  model_name?: string | null;
  output_tokens?: number | null;
  runtime_id?: string | null;
  session_id: string | null;
  team_id?: string | null;
  template_agent_id?: string | null;
  tool_count?: number;
  total_ms: number;
  ts: string;
  user_id: string;
};
export type McpCatalogEntry = {
  description?: string | null;
  enabled: boolean;
  id: string;
  name: string;
  transport?: string | null;
};
export type McpCatalogResponse = {
  servers: McpCatalogEntry[];
};
export type McpoAuthConnection = {
  connected: boolean;
  flow: "authorization_code" | "id_jag";
  name: string;
  server_id: string;
};
export type McpoAuthRedirect = {
  authorization_url: string;
};
export type McpoAuthStart = {
  return_path: string;
};
export type ModelDiscoveryAdvertisement = {
  discovered_model_ids?: string[];
  effective_url: string;
  source_id: string;
  yaml_url: string;
};
export type ModelBindingSettings = {
  azure_ad_client_id?: string | null;
  azure_ad_client_scope?: string | null;
  azure_apim_base_url?: string | null;
  azure_apim_resource_path?: string | null;
  azure_endpoint?: string | null;
  azure_openai_api_version?: string | null;
  azure_tenant_id?: string | null;
  base_url?: string | null;
  location?: string | null;
  max_retries?: number | null;
  max_tokens?: number | null;
  model_family?: ("mistral" | "llama" | "anthropic" | "claude") | null;
  project?: string | null;
  reasoning_effort?: string | null;
  request_timeout?: number | null;
  stream_usage?: boolean | null;
  streaming?: boolean | null;
  temperature?: number | null;
  top_p?: number | null;
};
export type ModelBinding = {
  name: string;
  provider: "anthropic" | "azure-apim" | "azure-openai" | "ollama" | "openai" | "vertex-ai" | "vertex-ai-model-garden";
  settings?: ModelBindingSettings;
};
export type ModelCatalogEntry = {
  capabilities?: string[];
  chat_capability_verified?: boolean;
  chat_profile_ids?: string[];
  context_window_tokens?: number | null;
  description?: string | null;
  display_name?: string | null;
  id: string;
  max_input_tokens?: number | null;
  max_output_tokens?: number | null;
  name: string;
  platform_binding?: ModelBinding | null;
  profile_ids?: string[];
  provider: string;
  reasoning_efforts?: {
    [key: string]: ("low" | "medium" | "high")[];
  };
  thinking_profile_ids?: string[];
};
export type ModelCatalogResponse = {
  active_revision?: number;
  agent_chat_profile_overrides?: {
    [key: string]: string;
  };
  default_chat_profile_id?: string | null;
  discovered_model_ids?: string[];
  discovery_effective_url?: string | null;
  discovery_source_id?: string | null;
  discovery_sources?: ModelDiscoveryAdvertisement[];
  discovery_yaml_url?: string | null;
  models: ModelCatalogEntry[];
  preparation_token?: string | null;
};
export type ModelCatalogRefreshRequest = {
  models_url?: string | null;
  preparation_token?: string | null;
  prepare?: boolean;
  revision?: number | null;
  rollback_token?: string | null;
  source_id?: string | null;
};
export type PlatformPromptFileResponse = {
  creation_assistant_prompt: string;
  creation_assistant_prompt_revised_at: string;
  platform_instructions: string;
  platform_prompt: string;
};
export type SkillSummary = {
  argument_hint?: string | null;
  builtin?: boolean;
  description: string;
  disable_model_invocation?: boolean;
  name: string;
  user_invocable?: boolean;
};
export type SkillCatalog = {
  policy_supported?: boolean;
  revision?: string;
  skills?: SkillSummary[];
  supported?: boolean;
};
export type ConversationFilesystemPurgeResponse = {
  purged: boolean;
};
export type Channel =
  | "final"
  | "plan"
  | "thought"
  | "observation"
  | "tool_call"
  | "tool_result"
  | "error"
  | "system_note"
  | "hitl_request"
  | "hitl_response";
export type CommandPromptDescriptor = {
  command: string;
  draft_offset: number;
  prompt_id?: string | null;
  prompt_name?: string | null;
  text_length: number;
  text_offset: number;
  [key: string]: any;
};
export type CommandDescriptor = {
  appended_text?: string;
  command: string;
  draft_command_offset?: number | null;
  draft_text?: string | null;
  prompt_id?: string | null;
  prompt_name?: string | null;
  prompts?: CommandPromptDescriptor[] | null;
  [key: string]: any;
};
export type ChatTokenUsage = {
  cache_creation_tokens?: number;
  cache_read_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
};
export type ChatMetadata = {
  agent_id?: string | null;
  command?: CommandDescriptor | null;
  content_context?: ContentPolicyContext | null;
  content_notice?: ContentNotice | null;
  content_policy_explanation?: ("review_sharing" | "contact_support") | null;
  content_policy_reason?: "thales_data_protection" | null;
  context_compacted_after?: boolean | null;
  context_compaction?: "automatic" | null;
  context_tokens?: number | null;
  finish_reason?: FinishReason | null;
  latency_ms?: number | null;
  model?: string | null;
  sources?: VectorSearchHit[];
  support_error_ref?: string | null;
  token_usage?: ChatTokenUsage | null;
  trace_failure_category?: TraceFailureCategory | null;
  ui_parts?: {
    [key: string]: any;
  }[];
  [key: string]: any;
};
export type CodePart = {
  code: string;
  language?: string | null;
  type?: "code";
};
export type HitlChoiceRecord = {
  id: string;
  label: string;
};
export type HitlPendingCallRecord = {
  args_preview?: string;
  tool_call_id?: string;
  tool_name: string;
};
export type HitlRequestPart = {
  choices: HitlChoiceRecord[];
  free_text?: boolean;
  interrupt_id?: string | null;
  occurrence_id?: string | null;
  pending_calls?: HitlPendingCallRecord[];
  question: string;
  /** Read-time availability; absent in stored history and older runtimes. */
  resume_status?: ("pending" | "unavailable" | "unknown") | null;
  stage?: string | null;
  title?: string | null;
  type?: "hitl_request";
};
export type HitlResponsePart = {
  choice_id?: string | null;
  label?: string | null;
  occurrence_id?: string | null;
  skipped?: boolean;
  text?: string | null;
  type?: "hitl_response";
};
export type ImageUrlPart = {
  alt?: string | null;
  type?: "image_url";
  url: string;
};
export type TextPart = {
  text: string;
  type?: "text";
};
export type ToolCallPart = {
  args: {
    [key: string]: any;
  };
  call_id: string;
  name: string;
  type?: "tool_call";
};
export type ToolResultPart = {
  call_id: string;
  content: string;
  latency_ms?: number | null;
  ok?: boolean | null;
  type?: "tool_result";
};
export type Role = "user" | "assistant" | "tool" | "system";
export type ChatMessage = {
  channel: Channel;
  exchange_id: string;
  metadata?: ChatMetadata;
  parts: (
    | ({
        type: "code";
      } & CodePart)
    | ({
        type: "hitl_request";
      } & HitlRequestPart)
    | ({
        type: "hitl_response";
      } & HitlResponsePart)
    | ({
        type: "image_url";
      } & ImageUrlPart)
    | ({
        type: "text";
      } & TextPart)
    | ({
        type: "tool_call";
      } & ToolCallPart)
    | ({
        type: "tool_result";
      } & ToolResultPart)
  )[];
  rank: number;
  role: Role;
  session_id: string;
  timestamp: string;
};
export type TraceHistoryBoundary = {
  exchange_id: string;
  first_rank: number;
  last_rank: number;
  started_at: string;
  turn_number: number;
};
export type TraceHistoryIncident = {
  content_policy_blocked?: boolean;
  cutoff: TraceHistoryBoundary;
  failure_category?: TraceFailureCategory | null;
  support_error_ref: string;
};
export type TraceHistoryTranscript = {
  available: boolean;
  messages: ChatMessage[];
  next_rank?: number | null;
};
export type TraceHttpReplayAuth = {
  requires_bearer?: boolean;
  scheme: "bearer" | "azure_apim" | "unknown";
  subscription_header?: ("Ocp-Apim-Subscription-Key" | "TrustNest-Apim-Subscription-Key") | null;
};
export type TraceHttpBody = {
  complete: boolean;
  data: string;
  decoded?: boolean;
  encoding?: "base64";
  next_offset?: number | null;
  offset?: number | null;
  total_bytes?: number | null;
};
export type TraceHttpEvidence = {
  bearer_replay?: boolean | null;
  method: string;
  replay_auth?: TraceHttpReplayAuth | null;
  replay_requires_url?: boolean;
  request_body?: TraceHttpBody | null;
  request_headers: {
    [key: string]: string;
  };
  response_body?: TraceHttpBody | null;
  response_headers: {
    [key: string]: string;
  };
  target: string;
  version?: 1;
};
export type TraceMaskedField = {
  invalid_json?: boolean | null;
  key: string;
  parent: (string | number)[];
  position: number;
  value_type: "object" | "array" | "string" | "boolean" | "number" | "null";
};
export type JsonValue = any;
export type TraceMaskedDocument = {
  annotations?: TraceMaskedField[];
  data: JsonValue;
  unavailable?: boolean;
};
export type TraceMaskedHttpEndpoint = {
  bearer_replay?: boolean;
  method: string;
  path_masked?: boolean;
  replay_auth?: TraceHttpReplayAuth | null;
  replay_requires_url?: boolean;
  target: string;
};
export type TraceMaskedEvidence = {
  documents: {
    [key: string]: TraceMaskedDocument;
  };
  http_endpoint?: TraceMaskedHttpEndpoint | null;
  next_rank?: number | null;
};
export type TraceMaskedKind = "http" | "model" | "sse" | "sse-headers" | "tool" | "history";
export type TraceModelSnapshot = {
  messages: {
    [key: string]: any;
  }[];
  partial?: boolean;
  tools?: {
    [key: string]: any;
  }[];
};
export type TraceNormalizationRewrite = {
  choice_index: number;
  frame_index?: number | null;
  original_id?: "null";
  replacement_id?: null;
  tool_call_id?: string | null;
  tool_index: number;
};
export type TraceNormalizationStatus = "skipped" | "unchanged" | "corrected" | "unavailable";
export type TraceNormalization = {
  attempt_ref: string;
  partial?: boolean;
  rewrites: TraceNormalizationRewrite[];
  status: TraceNormalizationStatus;
};
export type TraceModelOrigin = {
  call_id: string;
  exchange_id: string;
  history_rank: number;
  turn_number: number | null;
};
export type TraceModelOutputState = "complete" | "partial" | "absent" | "unavailable";
export type TraceModelEvidence = {
  input: TraceModelSnapshot | null;
  matched_results?: {
    [key: string]: any;
  }[];
  normalization?: TraceNormalization[];
  origins?: TraceModelOrigin[];
  output: TraceModelSnapshot | null;
  output_state: TraceModelOutputState;
  version?: 1;
};
export type TraceSseKind = "text" | "reasoning" | "tool" | "status" | "done" | "error" | "other";
export type TraceSseEvent = {
  at_ms: number;
  kind: TraceSseKind;
  offset?: number | null;
  size: number;
};
export type TraceSseFramePage = {
  frames: TraceSseEvent[];
  raw_data?: string | null;
  start_index: number;
};
export type TraceSseHeaders = {
  headers: {
    [key: string]: string;
  };
};
export type TraceSseFrameMarker = {
  at_ms: number;
  kind: TraceSseKind;
};
export type TraceSseFrameIndexPage = {
  frames: TraceSseFrameMarker[];
  start_index: number;
};
export type TraceSseFrame = {
  data: string;
  encoding?: "base64";
};
export type TraceToolEvidence = {
  input?: any;
  model_result?: {
    [key: string]: any;
  } | null;
  output?: any;
  partial?: boolean;
  version?: 1;
};
export type SkillDetail = {
  content: string;
  revision: string;
  skill: SkillSummary;
};
export type AssetSlot = {
  accepted_types: string[];
  key: string;
  max_count?: number | null;
  min_count?: number;
};
export type UiHints = {
  /** Renders the field inside the form's collapsed 'Advanced settings' disclosure instead of the main section. Display-only. */
  advanced?: boolean;
  group?: string | null;
  hide?: boolean;
  markdown?: boolean;
  max_lines?: number;
  multiline?: boolean;
  placeholder?: string | null;
  textarea?: boolean;
  /** Key of a sibling field in the same form: this field is only shown while that sibling's effective value (current input or its declared default) is truthy. Display-only — the value is kept, and backends must not rely on the field being hidden. */
  visible_when?: string | null;
  /** Names a frontend form widget to render this field instead of the type-derived default input. Resolved first against the owning capability plugin's `configWidgets` (custom widgets, AGENT-CAPABILITY-RFC §9 item 4, #1903), then against stock widgets — known stock ids: 'document_libraries' (library/document tree picker for an array of library tag ids). Unknown ids fall back to the default input, so older frontends degrade gracefully. */
  widget?: string | null;
};
export type FieldSpec = {
  default?:
    | string
    | number
    | number
    | boolean
    | (string | number | number | boolean)[]
    | {
        [key: string]: string | number | number | boolean;
      }
    | null;
  default_by_lang?: {
    [key: string]: string;
  } | null;
  description?: string | null;
  description_by_lang?: {
    [key: string]: string;
  } | null;
  enum?: string[] | null;
  item_type?:
    | (
        | "string"
        | "text"
        | "text-multiline"
        | "number"
        | "integer"
        | "boolean"
        | "select"
        | "array"
        | "object"
        | "prompt"
        | "secret"
        | "url"
      )
    | null;
  key: string;
  max?: number | null;
  min?: number | null;
  pattern?: string | null;
  required?: boolean;
  scope_private?: boolean | null;
  title: string;
  type:
    | "string"
    | "text"
    | "text-multiline"
    | "number"
    | "integer"
    | "boolean"
    | "select"
    | "array"
    | "object"
    | "prompt"
    | "secret"
    | "url";
  ui?: UiHints;
};
export type PreparationSpec = {
  activation_field?: string | null;
  asset_sha256_field?: string | null;
  asset_slots?: string[];
  config_fields?: string[] | null;
  gates_readiness?: boolean;
  max_attempts?: number;
  max_input_bytes?: number;
  min_assets?: number;
  parallel_assets?: boolean;
  public_config_fields?: string[];
  rules_version: string;
  timeout_seconds?: number;
};
export type TeamScopePolicy = "default_on" | "admin_gated";
export type CapabilityCatalogEntry = {
  assets?: AssetSlot[];
  config_fields?: FieldSpec[];
  default_capability_ids?: string[];
  /** i18n key */
  description: string;
  execution_models?: ("react" | "graph")[];
  /** Material Symbols name; see CapabilityManifest.icon */
  icon: string;
  id: string;
  kind?: "tool" | "agent" | "model" | "app" | "knowledge_base";
  model_capabilities?: string[];
  model_chat_capability_verified?: boolean;
  model_chat_profile_ids?: string[];
  model_context_window_tokens?: number | null;
  model_discovery_source_id?: string | null;
  model_display_name?: string | null;
  model_max_input_tokens?: number | null;
  model_max_output_tokens?: number | null;
  model_platform_binding?: ModelBinding | null;
  model_profile_ids?: string[];
  model_reasoning_efforts?: {
    [key: string]: ("low" | "medium" | "high")[];
  };
  model_runtime_ids?: string[];
  model_thinking_profile_ids?: string[];
  /** i18n key */
  name: string;
  preparation?: PreparationSpec | null;
  public_version?: string | null;
  route_base_url?: string | null;
  runtime_id?: string | null;
  source_id?: string | null;
  supports_default_activation?: boolean;
  team_scope?: TeamScopePolicy;
  team_settings_fields?: FieldSpec[];
  version: string;
};
export type ClientAuthMode = "user_token" | "no_token" | "delegated" | "oauth";
export type McpoAuthConfiguration = {
  client_id: string;
  client_secret_env?: string | null;
  flow?: "authorization_code" | "id_jag";
  issuer: string;
  scopes?: string[];
};
export type McpServerSettings = {
  oauth?: McpoAuthConfiguration | null;
};
export type McpServerConfiguration = {
  /** Non-negotiable behavioral instructions enforced whenever this server is active. The runtime appends them to the effective system prompt after any operator override. */
  agent_instructions?: string | null;
  /** Args to give the command as a list. */
  args?: string[] | null;
  /** Client authentication mode. */
  auth_mode?: ClientAuthMode;
  /** Command to run for stdio transport. */
  command?: string | null;
  /** User-facing configuration options declared by this server. Rendered in the agent form beneath the server's activation checkbox. Values flow into RuntimeContext as tuning field values at execution time. */
  config_fields?: FieldSpec[];
  /** react-i18next key for the description of the MCP server. */
  description?: string | null;
  /** If false, this MCP server is ignored. */
  enabled?: boolean;
  /** Environment variables to give the MCP server */
  env?: {
    [key: string]: string;
  } | null;
  id: string;
  /** react-i18next key for the name of the MCP server. */
  name: string;
  /** Short, plain-English phrase completing 'Tools for {title}:' in the ReAct system prompt's grouped tool list (e.g. 'tabular action', 'document search'). Unlike `name`/`description`, this is NOT an i18n key — it is rendered directly into the model-facing system prompt, never through the frontend. Falls back to the raw catalog `id` when unset. */
  prompt_group_title?: string | null;
  settings?: McpServerSettings;
  /** How long (in seconds) the client will wait for a new event before disconnecting */
  sse_read_timeout?: number | null;
  /** Team scoping of the capability this server becomes (#1988): admin_gated (default) requires a platform admin to enable the server per team; default_on makes it usable by every team. */
  team_scope?: TeamScopePolicy;
  /** MCP server transport: sse, stdio, websocket or streamable_http. */
  transport?: ("sse" | "stdio" | "websocket" | "streamable_http") | null;
  /** URL and endpoint of the MCP server */
  url?: string | null;
};
export type AgentTuning = {
  /** Per-capability stored config keyed by capability id. Each slice is the pod-validated envelope returned by validate_config, persisted verbatim — opaque to control-plane, validated against the capability's StoredConfigModel at agent-assembly time (lazy upgrade_config on schema_version mismatch, RFC §3.9). */
  capability_config?: {
    [key: string]: StoredCapabilityConfig;
  };
  /** The agent's mandatory description for the UI. */
  description: string;
  fields?: FieldSpec[];
  /** The chat profile this instance's conversations start on, set by the agent's editor. `None` follows the team default, including later changes to it. Ranks above the team default and below the user's per-conversation choice; the pod ignores it when its model is not usable by the team or is team-disabled. */
  recommended_chat_profile_id?: string | null;
  /** The agent's mandatory role for discovery. */
  role: string;
  /** Capability selection. None follows the template selection and [] clears the selection. Managed runtime bindings can contribute inherited tools separately. Validated against the capabilities the instance's bound pod advertises. */
  selected_capability_ids?: string[] | null;
  tags?: string[];
  /** User-set agent tuning values keyed by FieldSpec.key, forwarded from control-plane. This surface is reserved for agent-authored fields such as prompts.* and settings.*. */
  values?: {
    [key: string]:
      | string
      | number
      | number
      | boolean
      | (string | number | number | boolean)[]
      | {
          [key: string]: string | number | number | boolean;
        };
  };
};
export type ExecutionCategory = "graph" | "react" | "deep" | "proxy";
export type AgentTemplateSummary = {
  available_capabilities?: CapabilityCatalogEntry[];
  available_mcp_servers?: McpServerConfiguration[];
  default_capability_ids?: string[];
  default_tuning: AgentTuning;
  description: string;
  description_by_lang?: {
    [key: string]: string;
  } | null;
  kind: ExecutionCategory;
  max_chat_input_chars: number;
  supports_capabilities?: boolean;
  template_agent_id: string;
  title: string;
};
export type WebResearchActivity = {
  agent_instance_id: string | null;
  correlation_id: string;
  created_at: string;
  duration_ms: number | null;
  error_code: string | null;
  expires_at: string;
  final_url: string | null;
  operation: string;
  outcome: string;
  query: string | null;
  request_id: string;
  result_count: number | null;
  session_id: string | null;
  team_id: string | null;
  url: string | null;
  user_id: string;
};
export const {
  useListAgentsPodV1AgentsGetQuery,
  useLazyListAgentsPodV1AgentsGetQuery,
  useGetAuditEventsPodV1AgentsAuditEventsGetQuery,
  useLazyGetAuditEventsPodV1AgentsAuditEventsGetQuery,
  useEvaluateChatControlsPodV1AgentsCapabilitiesChatControlsPostMutation,
  useEvaluateCapabilityReadinessPodV1AgentsCapabilitiesReadinessPostMutation,
  useCopyCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdCopyConfigPostMutation,
  useExportCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdExportConfigPostMutation,
  useValidateCapabilityConfigPodV1AgentsCapabilitiesCapabilityIdValidateConfigPostMutation,
  useListCheckpointThreadsPodV1AgentsCheckpointsGetQuery,
  useLazyListCheckpointThreadsPodV1AgentsCheckpointsGetQuery,
  useGetCheckpointStorageStatsPodV1AgentsCheckpointsStatsGetQuery,
  useLazyGetCheckpointStorageStatsPodV1AgentsCheckpointsStatsGetQuery,
  useDeleteCheckpointThreadPodV1AgentsCheckpointsSessionIdDeleteMutation,
  useGetCheckpointThreadPodV1AgentsCheckpointsSessionIdGetQuery,
  useLazyGetCheckpointThreadPodV1AgentsCheckpointsSessionIdGetQuery,
  useConversationContextMutation,
  useDraftAgentPodV1AgentsCreationAssistantDraftPostMutation,
  useEvaluateAgentMutation,
  useExecuteAgentMutation,
  useExecuteAgentStreamMutation,
  useGetKpiTurnsPodV1AgentsKpiTurnsGetQuery,
  useLazyGetKpiTurnsPodV1AgentsKpiTurnsGetQuery,
  useGetMcpCatalogPodV1AgentsMcpCatalogGetQuery,
  useLazyGetMcpCatalogPodV1AgentsMcpCatalogGetQuery,
  useListMcpOauthConnectionsQuery,
  useLazyListMcpOauthConnectionsQuery,
  useDisconnectMcpOauthConnectionMutation,
  useStartMcpOauthConnectionMutation,
  useGetModelsCatalogPodV1AgentsModelsCatalogGetQuery,
  useLazyGetModelsCatalogPodV1AgentsModelsCatalogGetQuery,
  useGetDiscoveredModelDetailPodV1AgentsModelsCatalogDetailGetQuery,
  useLazyGetDiscoveredModelDetailPodV1AgentsModelsCatalogDetailGetQuery,
  useRefreshModelsCatalogPodV1AgentsModelsCatalogRefreshPostMutation,
  useGetPlatformPromptFilePodV1AgentsPlatformPromptGetQuery,
  useLazyGetPlatformPromptFilePodV1AgentsPlatformPromptGetQuery,
  useGetRuntimePlatformSkillsQuery,
  useLazyGetRuntimePlatformSkillsQuery,
  useListSessionsPodV1AgentsSessionsGetQuery,
  useLazyListSessionsPodV1AgentsSessionsGetQuery,
  useDeleteSessionHistoryPodV1AgentsSessionsSessionIdDeleteMutation,
  useDeleteSessionFilesystemPodV1AgentsSessionsSessionIdFilesystemDeleteMutation,
  useGetSessionMessagesPodV1AgentsSessionsSessionIdMessagesGetQuery,
  useLazyGetSessionMessagesPodV1AgentsSessionsSessionIdMessagesGetQuery,
  useSteerActiveTurnPodV1AgentsSessionsSessionIdSteerPostMutation,
  useGetTraceHistoryBoundaryQuery,
  useLazyGetTraceHistoryBoundaryQuery,
  useGetTraceHistoryIncidentQuery,
  useLazyGetTraceHistoryIncidentQuery,
  useListTraceHistoryTurnsQuery,
  useLazyListTraceHistoryTurnsQuery,
  useGetTraceHistoryTranscriptQuery,
  useLazyGetTraceHistoryTranscriptQuery,
  useGetTraceHttpEvidenceQuery,
  useLazyGetTraceHttpEvidenceQuery,
  useGetTraceMaskedEvidenceQuery,
  useLazyGetTraceMaskedEvidenceQuery,
  useGetTraceModelEvidenceQuery,
  useLazyGetTraceModelEvidenceQuery,
  useGetTraceSseFramePageQuery,
  useLazyGetTraceSseFramePageQuery,
  useGetTraceSseHeadersQuery,
  useLazyGetTraceSseHeadersQuery,
  useGetTraceSseIndexPageQuery,
  useLazyGetTraceSseIndexPageQuery,
  useGetTraceSseFrameQuery,
  useLazyGetTraceSseFrameQuery,
  useGetTraceToolEvidenceQuery,
  useLazyGetTraceToolEvidenceQuery,
  useGetRuntimeInstanceSkillsQuery,
  useLazyGetRuntimeInstanceSkillsQuery,
  useGetRuntimeInstanceSkillDetailQuery,
  useLazyGetRuntimeInstanceSkillDetailQuery,
  useListAgentTemplatesPodV1AgentsTemplatesGetQuery,
  useLazyListAgentTemplatesPodV1AgentsTemplatesGetQuery,
  useListWebResearchActivityPodV1AgentsWebResearchActivityGetQuery,
  useLazyListWebResearchActivityPodV1AgentsWebResearchActivityGetQuery,
  useEraseWebResearchActivityPodV1AgentsWebResearchActivityUsersUserIdDeleteMutation,
} = injectedRtkApi;
