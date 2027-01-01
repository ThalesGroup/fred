import { controlPlaneApi as api } from "./controlPlaneApi";
const injectedRtkApi = api.injectEndpoints({
  endpoints: (build) => ({
    getConversationTraceHistoryAccess: build.query<
      GetConversationTraceHistoryAccessApiResponse,
      GetConversationTraceHistoryAccessApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/conversation-traces/${queryArg.sessionId}/history-access`,
        params: {
          runtime_id: queryArg.runtimeId,
          exchange_id: queryArg.exchangeId,
          after_rank: queryArg.afterRank,
          limit: queryArg.limit,
        },
      }),
    }),
    getConversationTraceHttpAccess: build.query<
      GetConversationTraceHttpAccessApiResponse,
      GetConversationTraceHttpAccessApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/conversation-traces/${queryArg.sessionId}/http-access`,
        params: {
          runtime_id: queryArg.runtimeId,
          exchange_id: queryArg.exchangeId,
          ref: queryArg.ref,
          index: queryArg.index,
          metadata_only: queryArg.metadataOnly,
        },
      }),
    }),
    getConversationTraceMaskedAccess: build.query<
      GetConversationTraceMaskedAccessApiResponse,
      GetConversationTraceMaskedAccessApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/conversation-traces/${queryArg.sessionId}/masked-access`,
        params: {
          runtime_id: queryArg.runtimeId,
          exchange_id: queryArg.exchangeId,
          kind: queryArg.kind,
          ref: queryArg.ref,
        },
      }),
    }),
    getConversationTraceModelAccess: build.query<
      GetConversationTraceModelAccessApiResponse,
      GetConversationTraceModelAccessApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/conversation-traces/${queryArg.sessionId}/model-access`,
        params: {
          runtime_id: queryArg.runtimeId,
          exchange_id: queryArg.exchangeId,
          ref: queryArg.ref,
          index: queryArg.index,
          metadata_only: queryArg.metadataOnly,
        },
      }),
    }),
    getConversationTraceSseAccess: build.query<
      GetConversationTraceSseAccessApiResponse,
      GetConversationTraceSseAccessApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/conversation-traces/${queryArg.sessionId}/sse-access`,
        params: {
          runtime_id: queryArg.runtimeId,
          exchange_id: queryArg.exchangeId,
          ref: queryArg.ref,
          index: queryArg.index,
          metadata_only: queryArg.metadataOnly,
        },
      }),
    }),
    getConversationTraceSseHeaderAccess: build.query<
      GetConversationTraceSseHeaderAccessApiResponse,
      GetConversationTraceSseHeaderAccessApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/conversation-traces/${queryArg.sessionId}/sse-header-access`,
        params: {
          runtime_id: queryArg.runtimeId,
          exchange_id: queryArg.exchangeId,
          ref: queryArg.ref,
          index: queryArg.index,
          metadata_only: queryArg.metadataOnly,
        },
      }),
    }),
    getConversationTraceToolAccess: build.query<
      GetConversationTraceToolAccessApiResponse,
      GetConversationTraceToolAccessApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/conversation-traces/${queryArg.sessionId}/tool-access`,
        params: {
          runtime_id: queryArg.runtimeId,
          exchange_id: queryArg.exchangeId,
          ref: queryArg.ref,
          index: queryArg.index,
          metadata_only: queryArg.metadataOnly,
        },
      }),
    }),
    organizationRegistry: build.query<OrganizationRegistryApiResponse, OrganizationRegistryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/organizations`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    createOrganization: build.mutation<CreateOrganizationApiResponse, CreateOrganizationApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/organizations`,
        method: "POST",
        body: queryArg.createOrganization,
      }),
    }),
    searchOrganizationCandidates: build.query<
      SearchOrganizationCandidatesApiResponse,
      SearchOrganizationCandidatesApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/organizations/candidates`,
        params: {
          query: queryArg.query,
        },
      }),
    }),
    getOrganization: build.query<GetOrganizationApiResponse, GetOrganizationApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/admin/organizations/${queryArg.id}` }),
    }),
    updateOrganization: build.mutation<UpdateOrganizationApiResponse, UpdateOrganizationApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/organizations/${queryArg.id}`,
        method: "PATCH",
        body: queryArg.updateOrganization,
      }),
    }),
    platformUiSettings: build.query<PlatformUiSettingsApiResponse, PlatformUiSettingsApiArg>({
      query: () => ({ url: `/control-plane/v1/admin/platform/ui-settings` }),
    }),
    setPlatformUiSettings: build.mutation<SetPlatformUiSettingsApiResponse, SetPlatformUiSettingsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/platform/ui-settings`,
        method: "PUT",
        body: queryArg.setPlatformUiSettingsRequest,
      }),
    }),
    teamRegistry: build.query<TeamRegistryApiResponse, TeamRegistryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/admin/teams`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    agentAction: build.query<AgentActionApiResponse, AgentActionApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/agent-actions/${queryArg.id}` }),
    }),
    acceptAgentAction: build.mutation<AcceptAgentActionApiResponse, AcceptAgentActionApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/agent-actions/${queryArg.id}/acceptance`, method: "POST" }),
    }),
    refuseAgentAction: build.mutation<RefuseAgentActionApiResponse, RefuseAgentActionApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/agent-actions/${queryArg.id}/refusal`, method: "POST" }),
    }),
    executeStream: build.mutation<ExecuteStreamApiResponse, ExecuteStreamApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/agents/execute/stream`,
        method: "POST",
        body: queryArg.executeRequest,
      }),
    }),
    messages: build.query<MessagesApiResponse, MessagesApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/agents/sessions/${queryArg.sessionId}/messages` }),
    }),
    queryAnalytics: build.query<QueryAnalyticsApiResponse, QueryAnalyticsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/analytics/query`,
        method: "POST",
        body: queryArg.analyticsRequest,
      }),
    }),
    authorizeDocument: build.mutation<AuthorizeDocumentApiResponse, AuthorizeDocumentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/authorize/document`,
        method: "POST",
        body: queryArg.authorizeDocument,
      }),
    }),
    authorizePlatform: build.mutation<AuthorizePlatformApiResponse, AuthorizePlatformApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/authorize/platform`,
        method: "POST",
        body: queryArg.platformCheck,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    authorizeScope: build.mutation<AuthorizeScopeApiResponse, AuthorizeScopeApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/authorize/scope`,
        method: "POST",
        body: queryArg.authorizeScope,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    authorizeSpace: build.mutation<AuthorizeSpaceApiResponse, AuthorizeSpaceApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/authorize/space`,
        method: "POST",
        body: queryArg.spaceCheck,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    bootstrapPlatformAdmin: build.mutation<BootstrapPlatformAdminApiResponse, BootstrapPlatformAdminApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/bootstrap/platform-admin`,
        method: "POST",
        body: queryArg.bootstrapRequest,
      }),
    }),
    capabilityPreparationCleanup: build.query<
      CapabilityPreparationCleanupApiResponse,
      CapabilityPreparationCleanupApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/capability-preparations/cleanup`,
        params: {
          runtime_id: queryArg.runtimeId,
        },
      }),
    }),
    capabilityPreparationWorker: build.query<CapabilityPreparationWorkerApiResponse, CapabilityPreparationWorkerApiArg>(
      {
        query: (queryArg) => ({
          url: `/control-plane/v1/capability-preparations/worker`,
          params: {
            runtime_id: queryArg.runtimeId,
          },
        }),
      },
    ),
    capabilityPreparationContext: build.query<
      CapabilityPreparationContextApiResponse,
      CapabilityPreparationContextApiArg
    >({
      query: (queryArg) => ({ url: `/control-plane/v1/capability-preparations/${queryArg.id}` }),
    }),
    capabilityPreparationCleaned: build.mutation<
      CapabilityPreparationCleanedApiResponse,
      CapabilityPreparationCleanedApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/capability-preparations/${queryArg.id}/cleaned`,
        method: "POST",
      }),
    }),
    capabilityPreparationConfirm: build.mutation<
      CapabilityPreparationConfirmApiResponse,
      CapabilityPreparationConfirmApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/capability-preparations/${queryArg.id}/confirm`,
        method: "POST",
        body: queryArg.resultConfirmation,
      }),
    }),
    capabilityPreparationContent: build.query<
      CapabilityPreparationContentApiResponse,
      CapabilityPreparationContentApiArg
    >({
      query: (queryArg) => ({ url: `/control-plane/v1/capability-preparations/${queryArg.id}/content` }),
    }),
    capabilityPreparationTextAdmission: build.query<
      CapabilityPreparationTextAdmissionApiResponse,
      CapabilityPreparationTextAdmissionApiArg
    >({
      query: (queryArg) => ({ url: `/control-plane/v1/capability-preparations/${queryArg.id}/text-admission` }),
    }),
    deletionStatus: build.query<DeletionStatusApiResponse, DeletionStatusApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/deletions/${queryArg.operationId}` }),
    }),
    cleanup: build.query<CleanupApiResponse, CleanupApiArg>({
      query: () => ({ url: `/control-plane/v1/document-processing/cleanup` }),
    }),
    cleaned: build.mutation<CleanedApiResponse, CleanedApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/cleanup`,
        method: "POST",
        body: queryArg.cleaned,
      }),
    }),
    retrievalWork: build.query<RetrievalWorkApiResponse, RetrievalWorkApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/retrievable/${queryArg.id}`,
        params: {
          operation_id: queryArg.operationId,
        },
      }),
    }),
    confirmRetrievable: build.mutation<ConfirmRetrievableApiResponse, ConfirmRetrievableApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/retrievable/${queryArg.id}`,
        method: "POST",
        body: queryArg.retrievalConfirmation,
      }),
    }),
    abandonRetrieval: build.mutation<AbandonRetrievalApiResponse, AbandonRetrievalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/retrievable/${queryArg.id}/abandon`,
        method: "POST",
        body: queryArg.retrievalAbandon,
      }),
    }),
    retiredCorpora: build.query<RetiredCorporaApiResponse, RetiredCorporaApiArg>({
      query: () => ({ url: `/control-plane/v1/document-processing/vector-reindex/retired` }),
    }),
    retiredCorpusProgress: build.mutation<RetiredCorpusProgressApiResponse, RetiredCorpusProgressApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/vector-reindex/retired`,
        method: "POST",
        body: queryArg.retiredCorpusProgress,
      }),
    }),
    vectorReindexProgress: build.mutation<VectorReindexProgressApiResponse, VectorReindexProgressApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/vector-reindex/${queryArg.id}`,
        method: "POST",
        body: queryArg.reindexProgress,
      }),
    }),
    vectorReindexWork: build.mutation<VectorReindexWorkApiResponse, VectorReindexWorkApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/vector-reindex/${queryArg.id}/claim`,
        method: "POST",
        body: queryArg.claimVectorReindex,
      }),
    }),
    abandon: build.mutation<AbandonApiResponse, AbandonApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/${queryArg.id}/abandon`,
        method: "POST",
        body: queryArg.failure,
      }),
    }),
    claim: build.mutation<ClaimApiResponse, ClaimApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/${queryArg.id}/claim`,
        method: "POST",
        body: queryArg.claim,
      }),
    }),
    commit: build.mutation<CommitApiResponse, CommitApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/${queryArg.id}/commit`,
        method: "POST",
        body: queryArg.commit,
      }),
    }),
    original: build.query<OriginalApiResponse, OriginalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/${queryArg.id}/original`,
        params: {
          generation: queryArg.generation,
        },
      }),
    }),
    vectors: build.mutation<VectorsApiResponse, VectorsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/${queryArg.id}/vectors`,
        method: "POST",
        body: queryArg.vectorPlan,
      }),
    }),
    work: build.query<WorkApiResponse, WorkApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/document-processing/${queryArg.id}/work` }),
    }),
    writes: build.mutation<WritesApiResponse, WritesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/document-processing/${queryArg.id}/writes`,
        method: "POST",
        body: queryArg.writeReceipt,
      }),
    }),
    receipt: build.query<ReceiptApiResponse, ReceiptApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/document-uploads/${queryArg.id}` }),
    }),
    acknowledge: build.mutation<AcknowledgeApiResponse, AcknowledgeApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/document-uploads/${queryArg.id}/acknowledgment`, method: "PUT" }),
    }),
    deleteDocument: build.mutation<DeleteDocumentApiResponse, DeleteDocumentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}`,
        method: "DELETE",
        params: {
          immediate: queryArg.immediate,
        },
      }),
    }),
    renameDocument: build.mutation<RenameDocumentApiResponse, RenameDocumentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}`,
        method: "PATCH",
        body: queryArg.documentRename,
      }),
    }),
    content: build.query<ContentApiResponse, ContentApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/documents/${queryArg.id}/content` }),
    }),
    moveDocument: build.mutation<MoveDocumentApiResponse, MoveDocumentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}/folder`,
        method: "PUT",
        body: queryArg.documentFolder,
      }),
    }),
    preview: build.query<PreviewApiResponse, PreviewApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}/preview`,
        params: {
          artifact: queryArg.artifact,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    history: build.query<HistoryApiResponse, HistoryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}/processing`,
        params: {
          before: queryArg.before,
        },
      }),
    }),
    start: build.mutation<StartApiResponse, StartApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}/processing`,
        method: "POST",
        body: queryArg.start,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
      }),
    }),
    setRetrievable: build.mutation<SetRetrievableApiResponse, SetRetrievableApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}/retrievable`,
        method: "PUT",
        body: queryArg.setRetrievable,
      }),
    }),
    versions: build.query<VersionsApiResponse, VersionsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/documents/${queryArg.id}/versions` }),
    }),
    addVersion: build.mutation<AddVersionApiResponse, AddVersionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}/versions`,
        method: "POST",
        body: queryArg.fileUpload,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
      }),
    }),
    copyVersion: build.mutation<CopyVersionApiResponse, CopyVersionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}/versions/copies`,
        method: "POST",
        body: queryArg.newVersion,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
      }),
    }),
    versionContent: build.query<VersionContentApiResponse, VersionContentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/documents/${queryArg.id}/versions/${queryArg.versionId}/content`,
      }),
    }),
    createFolder: build.mutation<CreateFolderApiResponse, CreateFolderApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/folders`, method: "POST", body: queryArg.createFolder }),
    }),
    deleteFolder: build.mutation<DeleteFolderApiResponse, DeleteFolderApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/folders/${queryArg.id}`,
        method: "DELETE",
        params: {
          empty_only: queryArg.emptyOnly,
        },
      }),
    }),
    renameFolder: build.mutation<RenameFolderApiResponse, RenameFolderApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/folders/${queryArg.id}`,
        method: "PATCH",
        body: queryArg.rename,
      }),
    }),
    upload: build.mutation<UploadApiResponse, UploadApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/folders/${queryArg.id}/documents`,
        method: "POST",
        body: queryArg.fileUpload,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
        params: {
          retry_of: queryArg.retryOf,
          profile: queryArg.profile,
        },
      }),
    }),
    copyDocument: build.mutation<CopyDocumentApiResponse, CopyDocumentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/folders/${queryArg.id}/documents/copies`,
        method: "POST",
        body: queryArg.documentCopy,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
      }),
    }),
    preflight: build.mutation<PreflightApiResponse, PreflightApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/folders/${queryArg.id}/documents/preflight`,
        method: "POST",
        body: queryArg.preflight,
      }),
    }),
    moveFolder: build.mutation<MoveFolderApiResponse, MoveFolderApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/folders/${queryArg.id}/parent`,
        method: "PUT",
        body: queryArg.folderParent,
      }),
    }),
    frontendConfig: build.query<FrontendConfigApiResponse, FrontendConfigApiArg>({
      query: () => ({ url: `/control-plane/v1/frontend/config` }),
    }),
    acceptTerms: build.mutation<AcceptTermsApiResponse, AcceptTermsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/gcu`, method: "POST", body: queryArg.termsRequest }),
    }),
    health: build.query<HealthApiResponse, HealthApiArg>({
      query: () => ({ url: `/control-plane/v1/healthz` }),
    }),
    importBlueprint: build.mutation<ImportBlueprintApiResponse, ImportBlueprintApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/import-export/import`,
        method: "POST",
        body: queryArg.provisioningUpload,
      }),
    }),
    admitTraceTurn: build.mutation<AdmitTraceTurnApiResponse, AdmitTraceTurnApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/internal/runtimes/${queryArg.runtimeId}/conversation-traces/admit`,
        method: "POST",
        body: queryArg.traceAdmissionRequest,
      }),
    }),
    claimTraceStorageCleanup: build.mutation<ClaimTraceStorageCleanupApiResponse, ClaimTraceStorageCleanupApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/internal/runtimes/${queryArg.runtimeId}/conversation-traces/cleanup`,
        method: "POST",
      }),
    }),
    acknowledgeTraceStorageCleanup: build.mutation<
      AcknowledgeTraceStorageCleanupApiResponse,
      AcknowledgeTraceStorageCleanupApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/internal/runtimes/${queryArg.runtimeId}/conversation-traces/cleanup/${queryArg.workId}`,
        method: "PUT",
        body: queryArg.traceStorageCleanupResult,
      }),
    }),
    getTraceOwnerHiddenSessions: build.mutation<
      GetTraceOwnerHiddenSessionsApiResponse,
      GetTraceOwnerHiddenSessionsApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/internal/runtimes/${queryArg.runtimeId}/conversation-traces/owner-hidden`,
        method: "POST",
        body: queryArg.traceOwnerVisibilityRequest,
      }),
    }),
    reconcileTraceAdmission: build.mutation<ReconcileTraceAdmissionApiResponse, ReconcileTraceAdmissionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/internal/runtimes/${queryArg.runtimeId}/conversation-traces/reconcile/${queryArg.segmentId}`,
        method: "PUT",
        body: queryArg.traceAdmissionReconciliation,
      }),
    }),
    finalizeTraceTurn: build.mutation<FinalizeTraceTurnApiResponse, FinalizeTraceTurnApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/internal/runtimes/${queryArg.runtimeId}/conversation-traces/${queryArg.captureId}`,
        method: "PUT",
        body: queryArg.traceFinalization,
      }),
    }),
    settleIncrementalTraceStorage: build.mutation<
      SettleIncrementalTraceStorageApiResponse,
      SettleIncrementalTraceStorageApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/internal/runtimes/${queryArg.runtimeId}/conversation-traces/${queryArg.captureId}/publications/${queryArg.publicationId}`,
        method: "PUT",
        body: queryArg.traceStoragePublication,
      }),
    }),
    reserveTraceStorage: build.mutation<ReserveTraceStorageApiResponse, ReserveTraceStorageApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/internal/runtimes/${queryArg.runtimeId}/conversation-traces/${queryArg.captureId}/reserve`,
        method: "POST",
        body: queryArg.traceStorageReservation,
      }),
    }),
    publish: build.mutation<PublishApiResponse, PublishApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/knowledge-base-definitions/publish`,
        method: "POST",
        body: queryArg.publishDefinitions,
      }),
    }),
    context: build.query<ContextApiResponse, ContextApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/knowledge-base-runs/${queryArg.id}` }),
    }),
    claimKnowledgeBaseRun: build.mutation<ClaimKnowledgeBaseRunApiResponse, ClaimKnowledgeBaseRunApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/knowledge-base-runs/${queryArg.id}/claim`, method: "POST" }),
    }),
    complete: build.mutation<CompleteApiResponse, CompleteApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/knowledge-base-runs/${queryArg.id}/complete`,
        method: "POST",
        body: queryArg.completeRun,
      }),
    }),
    catalogue: build.query<CatalogueApiResponse, CatalogueApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/knowledge-base-runs/${queryArg.id}/documents`,
        params: {
          cursor: queryArg.cursor,
          limit: queryArg.limit,
        },
      }),
    }),
    uploadKnowledgeBaseDocument: build.mutation<
      UploadKnowledgeBaseDocumentApiResponse,
      UploadKnowledgeBaseDocumentApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/knowledge-base-runs/${queryArg.id}/documents`,
        method: "POST",
        body: queryArg.fileUpload,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
        params: {
          source_key: queryArg.sourceKey,
          source_version: queryArg.sourceVersion,
        },
      }),
    }),
    retract: build.mutation<RetractApiResponse, RetractApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/knowledge-base-runs/${queryArg.id}/documents`,
        method: "DELETE",
        params: {
          source_key: queryArg.sourceKey,
        },
      }),
    }),
    outcome: build.query<OutcomeApiResponse, OutcomeApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/knowledge-base-runs/${queryArg.id}/documents/tasks/${queryArg.task}`,
      }),
    }),
    binding: build.query<BindingApiResponse, BindingApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/knowledge-bases/worker`,
        params: {
          runtime_id: queryArg.runtimeId,
          definition_id: queryArg.definitionId,
        },
      }),
    }),
    updateKnowledgeBase: build.mutation<UpdateKnowledgeBaseApiResponse, UpdateKnowledgeBaseApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/knowledge-bases/${queryArg.id}`,
        method: "PATCH",
        body: queryArg.updateInstance,
      }),
    }),
    knowledgeBaseRuns: build.query<KnowledgeBaseRunsApiResponse, KnowledgeBaseRunsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/knowledge-bases/${queryArg.id}/runs` }),
    }),
    startKnowledgeBaseRun: build.mutation<StartKnowledgeBaseRunApiResponse, StartKnowledgeBaseRunApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/knowledge-bases/${queryArg.id}/runs`,
        method: "POST",
        body: queryArg.startRun,
      }),
    }),
    mcpOauthCallback: build.query<McpOauthCallbackApiResponse, McpOauthCallbackApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/mcp-oauth/callback`,
        params: {
          state: queryArg.state,
          code: queryArg.code,
          iss: queryArg.iss,
          error: queryArg.error,
          error_description: queryArg.errorDescription,
          error_uri: queryArg.errorUri,
        },
      }),
    }),
    mcpOauthCredential: build.mutation<McpOauthCredentialApiResponse, McpOauthCredentialApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/mcp-oauth/credentials/${queryArg.connectionId}`,
        method: "POST",
        body: queryArg.credentialRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    me: build.query<MeApiResponse, MeApiArg>({
      query: () => ({ url: `/control-plane/v1/me` }),
    }),
    accessEvents: build.query<AccessEventsApiResponse, AccessEventsApiArg>({
      query: () => ({ url: `/control-plane/v1/me/access-events` }),
    }),
    marketplaceProposalSpaces: build.query<MarketplaceProposalSpacesApiResponse, MarketplaceProposalSpacesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/me/marketplace-proposal-spaces`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    marketplaces: build.query<MarketplacesApiResponse, MarketplacesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/me/marketplaces`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    onboardingStatus: build.query<OnboardingStatusApiResponse, OnboardingStatusApiArg>({
      query: () => ({ url: `/control-plane/v1/me/onboarding` }),
    }),
    applySsoAssignment: build.mutation<ApplySsoAssignmentApiResponse, ApplySsoAssignmentApiArg>({
      query: () => ({ url: `/control-plane/v1/me/organization-assignment`, method: "POST" }),
    }),
    createPersonalSpace: build.mutation<CreatePersonalSpaceApiResponse, CreatePersonalSpaceApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/me/personal-space`,
        method: "POST",
        body: queryArg.createPersonalSpace,
      }),
    }),
    mySpaces: build.query<MySpacesApiResponse, MySpacesApiArg>({
      query: () => ({ url: `/control-plane/v1/me/spaces` }),
    }),
    activeNotices: build.query<ActiveNoticesApiResponse, ActiveNoticesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/notices`,
        params: {
          organization_id: queryArg.organizationId,
          after: queryArg.after,
        },
      }),
    }),
    createNotice: build.mutation<CreateNoticeApiResponse, CreateNoticeApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/notices`,
        method: "POST",
        body: queryArg.noticeWrite,
        params: {
          organization_id: queryArg.organizationId,
          after: queryArg.after,
        },
      }),
    }),
    manageNotices: build.query<ManageNoticesApiResponse, ManageNoticesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/notices/manage`,
        params: {
          organization_id: queryArg.organizationId,
          after: queryArg.after,
        },
      }),
    }),
    updateNotice: build.mutation<UpdateNoticeApiResponse, UpdateNoticeApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/notices/${queryArg.id}`,
        method: "PUT",
        body: queryArg.noticeWrite,
      }),
    }),
    deleteNotice: build.mutation<DeleteNoticeApiResponse, DeleteNoticeApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/notices/${queryArg.id}`, method: "DELETE" }),
    }),
    acknowledgeNotice: build.mutation<AcknowledgeNoticeApiResponse, AcknowledgeNoticeApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/notices/${queryArg.id}/acknowledgement`, method: "PUT" }),
    }),
    organizationAgents: build.query<OrganizationAgentsApiResponse, OrganizationAgentsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/organizations/${queryArg.organizationId}/agents` }),
    }),
    organizationApplications: build.query<OrganizationApplicationsApiResponse, OrganizationApplicationsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/organizations/${queryArg.organizationId}/applications` }),
    }),
    createApplication: build.mutation<CreateApplicationApiResponse, CreateApplicationApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/applications`,
        method: "POST",
        body: queryArg.createApplication,
      }),
    }),
    updateApplication: build.mutation<UpdateApplicationApiResponse, UpdateApplicationApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/applications/${queryArg.applicationId}`,
        method: "PUT",
        body: queryArg.updateApplication,
      }),
    }),
    organizationCapabilities: build.query<OrganizationCapabilitiesApiResponse, OrganizationCapabilitiesApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/organizations/${queryArg.organizationId}/capabilities` }),
    }),
    refreshOrganizationCapabilities: build.mutation<
      RefreshOrganizationCapabilitiesApiResponse,
      RefreshOrganizationCapabilitiesApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/capabilities/${queryArg.sourceId}/refresh`,
        method: "POST",
      }),
    }),
    setOrganizationCapabilityAutoAdd: build.mutation<
      SetOrganizationCapabilityAutoAddApiResponse,
      SetOrganizationCapabilityAutoAddApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/capabilities/${queryArg.sourceId}/${queryArg.capabilityId}/auto-add`,
        method: "PUT",
        body: queryArg.setCapabilityAutoAdd,
      }),
    }),
    organizationCapabilityRevokeImpact: build.query<
      OrganizationCapabilityRevokeImpactApiResponse,
      OrganizationCapabilityRevokeImpactApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/capabilities/${queryArg.sourceId}/${queryArg.capabilityId}/revoke-impact`,
      }),
    }),
    listConversationTraces: build.query<ListConversationTracesApiResponse, ListConversationTracesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces`,
        params: {
          failed_only: queryArg.failedOnly,
          technical_failures_only: queryArg.technicalFailuresOnly,
          completed_only: queryArg.completedOnly,
          outcomes: queryArg.outcomes,
          include_content_policy_blocked: queryArg.includeContentPolicyBlocked,
          team_ids: queryArg.teamIds,
          personal_spaces: queryArg.personalSpaces,
          user_id: queryArg.userId,
          consent: queryArg.consent,
          query: queryArg.query,
          query_outcomes: queryArg.queryOutcomes,
          query_content_policy_blocked: queryArg.queryContentPolicyBlocked,
          since: queryArg.since,
          until: queryArg.until,
          sort: queryArg.sort,
          direction: queryArg.direction,
          limit: queryArg.limit,
          cursor: queryArg.cursor,
          include_total: queryArg.includeTotal,
          selection_only: queryArg.selectionOnly,
        },
      }),
    }),
    flushConversationTraceCaptures: build.mutation<
      FlushConversationTraceCapturesApiResponse,
      FlushConversationTraceCapturesApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/captures`,
        method: "DELETE",
      }),
    }),
    deleteConversationTraces: build.mutation<DeleteConversationTracesApiResponse, DeleteConversationTracesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/delete`,
        method: "POST",
        body: queryArg.deleteConversationTracesRequest,
      }),
    }),
    exportConversationTraces: build.mutation<ExportConversationTracesApiResponse, ExportConversationTracesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/export`,
        method: "POST",
        body: queryArg.exportConversationTracesRequest,
      }),
    }),
    getConversationTraceSettings: build.query<
      GetConversationTraceSettingsApiResponse,
      GetConversationTraceSettingsApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/settings`,
      }),
    }),
    setConversationTraceSettings: build.mutation<
      SetConversationTraceSettingsApiResponse,
      SetConversationTraceSettingsApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/settings`,
        method: "PUT",
        body: queryArg.conversationTraceSettingsUpdate,
      }),
    }),
    listConversationTraceTeams: build.query<ListConversationTraceTeamsApiResponse, ListConversationTraceTeamsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/teams`,
      }),
    }),
    getConversationTrace: build.query<GetConversationTraceApiResponse, GetConversationTraceApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}`,
        params: {
          limit: queryArg.limit,
          cursor: queryArg.cursor,
        },
      }),
    }),
    recordTraceConsent: build.mutation<RecordTraceConsentApiResponse, RecordTraceConsentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/consent`,
        method: "PUT",
        body: queryArg.manualTraceConsentRequest,
      }),
    }),
    listConversationTraceFailures: build.query<
      ListConversationTraceFailuresApiResponse,
      ListConversationTraceFailuresApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/failures`,
      }),
    }),
    getConversationTraceHistory: build.query<GetConversationTraceHistoryApiResponse, GetConversationTraceHistoryApiArg>(
      {
        query: (queryArg) => ({
          url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/history/${queryArg.exchangeId}`,
          params: {
            after_rank: queryArg.afterRank,
            limit: queryArg.limit,
          },
        }),
      },
    ),
    listConversationTraceHttpAttempts: build.query<
      ListConversationTraceHttpAttemptsApiResponse,
      ListConversationTraceHttpAttemptsApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/http/${queryArg.exchangeId}`,
      }),
    }),
    getConversationTraceHttpEvidence: build.query<
      GetConversationTraceHttpEvidenceApiResponse,
      GetConversationTraceHttpEvidenceApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/http/${queryArg.exchangeId}/${queryArg.ref}`,
        params: {
          request_offset: queryArg.requestOffset,
          response_offset: queryArg.responseOffset,
        },
      }),
    }),
    getConversationTraceMaskedEvidence: build.query<
      GetConversationTraceMaskedEvidenceApiResponse,
      GetConversationTraceMaskedEvidenceApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/masked/${queryArg.exchangeId}/${queryArg.kind}`,
        params: {
          ref: queryArg.ref,
          index: queryArg.index,
          after_rank: queryArg.afterRank,
          batch: queryArg.batch,
        },
      }),
    }),
    listConversationTraceModelCalls: build.query<
      ListConversationTraceModelCallsApiResponse,
      ListConversationTraceModelCallsApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/model/${queryArg.exchangeId}`,
      }),
    }),
    getConversationTraceModelEvidence: build.query<
      GetConversationTraceModelEvidenceApiResponse,
      GetConversationTraceModelEvidenceApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/model/${queryArg.exchangeId}/${queryArg.ref}`,
      }),
    }),
    listConversationTraceSpans: build.query<ListConversationTraceSpansApiResponse, ListConversationTraceSpansApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/spans/${queryArg.exchangeId}`,
      }),
    }),
    getConversationTraceSseFramePage: build.query<
      GetConversationTraceSseFramePageApiResponse,
      GetConversationTraceSseFramePageApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/sse-frames/${queryArg.exchangeId}/${queryArg.ref}/${queryArg.page}`,
      }),
    }),
    getConversationTraceSseHeaders: build.query<
      GetConversationTraceSseHeadersApiResponse,
      GetConversationTraceSseHeadersApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/sse-headers/${queryArg.exchangeId}/${queryArg.ref}`,
      }),
    }),
    getConversationTraceSseIndexPage: build.query<
      GetConversationTraceSseIndexPageApiResponse,
      GetConversationTraceSseIndexPageApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/sse-index/${queryArg.exchangeId}/${queryArg.ref}/${queryArg.page}`,
      }),
    }),
    listConversationTraceSseSegments: build.query<
      ListConversationTraceSseSegmentsApiResponse,
      ListConversationTraceSseSegmentsApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/sse/${queryArg.exchangeId}`,
      }),
    }),
    getConversationTraceSseFrame: build.query<
      GetConversationTraceSseFrameApiResponse,
      GetConversationTraceSseFrameApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/sse/${queryArg.exchangeId}/${queryArg.ref}/${queryArg.index}`,
      }),
    }),
    listConversationTraceToolCalls: build.query<
      ListConversationTraceToolCallsApiResponse,
      ListConversationTraceToolCallsApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/tool/${queryArg.exchangeId}`,
      }),
    }),
    getConversationTraceToolEvidence: build.query<
      GetConversationTraceToolEvidenceApiResponse,
      GetConversationTraceToolEvidenceApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/conversation-traces/${queryArg.sessionId}/tool/${queryArg.exchangeId}/${queryArg.ref}`,
      }),
    }),
    organizationKnowledgeBaseServices: build.query<
      OrganizationKnowledgeBaseServicesApiResponse,
      OrganizationKnowledgeBaseServicesApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/knowledge-base-services`,
      }),
    }),
    registerKnowledgeBaseService: build.mutation<
      RegisterKnowledgeBaseServiceApiResponse,
      RegisterKnowledgeBaseServiceApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/knowledge-base-services`,
        method: "POST",
        body: queryArg.registerKnowledgeBaseService,
      }),
    }),
    updateKnowledgeBaseService: build.mutation<UpdateKnowledgeBaseServiceApiResponse, UpdateKnowledgeBaseServiceApiArg>(
      {
        query: (queryArg) => ({
          url: `/control-plane/v1/organizations/${queryArg.organizationId}/knowledge-base-services/${queryArg.runtimeId}`,
          method: "PUT",
          body: queryArg.updateKnowledgeBaseService,
        }),
      },
    ),
    organizationModelPolicy: build.query<OrganizationModelPolicyApiResponse, OrganizationModelPolicyApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/organizations/${queryArg.organizationId}/model-policy` }),
    }),
    replaceOrganizationModelPolicy: build.mutation<
      ReplaceOrganizationModelPolicyApiResponse,
      ReplaceOrganizationModelPolicyApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/model-policy`,
        method: "PUT",
        body: queryArg.replaceModelPolicy,
      }),
    }),
    createModelCatalog: build.mutation<CreateModelCatalogApiResponse, CreateModelCatalogApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/model-sources`,
        method: "POST",
        body: queryArg.createModelCatalog,
      }),
    }),
    updateModelCatalog: build.mutation<UpdateModelCatalogApiResponse, UpdateModelCatalogApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/model-sources/${queryArg.sourceId}`,
        method: "PUT",
        body: queryArg.updateModelCatalog,
      }),
    }),
    deleteModelCatalog: build.mutation<DeleteModelCatalogApiResponse, DeleteModelCatalogApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/model-sources/${queryArg.sourceId}`,
        method: "DELETE",
      }),
    }),
    replaceModelComplements: build.mutation<ReplaceModelComplementsApiResponse, ReplaceModelComplementsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/model-sources/${queryArg.sourceId}/metadata`,
        method: "PUT",
        body: queryArg.replaceModelComplements,
      }),
    }),
    refreshModelSource: build.mutation<RefreshModelSourceApiResponse, RefreshModelSourceApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/model-sources/${queryArg.sourceId}/refresh`,
        method: "POST",
      }),
    }),
    organizationModels: build.query<OrganizationModelsApiResponse, OrganizationModelsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/organizations/${queryArg.organizationId}/models` }),
    }),
    admitReasoningProbe: build.mutation<AdmitReasoningProbeApiResponse, AdmitReasoningProbeApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/models/reasoning-test/runtime`,
        method: "POST",
        body: queryArg.reasoningProbeRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    readResourceActivation: build.query<ReadResourceActivationApiResponse, ReadResourceActivationApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/resource-activation`,
        params: {
          kind: queryArg.kind,
          source_id: queryArg.sourceId,
          resource_id: queryArg.resourceId,
        },
      }),
    }),
    replaceResourceActivation: build.mutation<ReplaceResourceActivationApiResponse, ReplaceResourceActivationApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/resource-activation`,
        method: "PUT",
        body: queryArg.replaceResourceActivation,
      }),
    }),
    listActivationTeams: build.query<ListActivationTeamsApiResponse, ListActivationTeamsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/resource-activation/teams`,
        params: {
          after: queryArg.after,
          name: queryArg.name,
        },
      }),
    }),
    listResourceActivations: build.query<ListResourceActivationsApiResponse, ListResourceActivationsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/resource-activations`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    organizationResources: build.query<OrganizationResourcesApiResponse, OrganizationResourcesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/resources`,
        params: {
          search: queryArg.search,
          page: queryArg.page,
          kind: queryArg.kind,
        },
      }),
    }),
    organizationSupervision: build.query<OrganizationSupervisionApiResponse, OrganizationSupervisionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/supervision`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    teamSupervision: build.query<TeamSupervisionApiResponse, TeamSupervisionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/supervision/teams/${queryArg.teamId}`,
      }),
    }),
    organizationTeams: build.query<OrganizationTeamsApiResponse, OrganizationTeamsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/teams`,
        params: {
          search: queryArg.search,
          page: queryArg.page,
        },
      }),
    }),
    vectorReindexStatus: build.query<VectorReindexStatusApiResponse, VectorReindexStatusApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/organizations/${queryArg.organizationId}/vector-reindex` }),
    }),
    startVectorReindex: build.mutation<StartVectorReindexApiResponse, StartVectorReindexApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/organizations/${queryArg.organizationId}/vector-reindex`,
        method: "POST",
        body: queryArg.startVectorReindex,
      }),
    }),
    powerpointUploadReceipt: build.query<PowerpointUploadReceiptApiResponse, PowerpointUploadReceiptApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/powerpoint-uploads/${queryArg.requestKey}` }),
    }),
    confirmSessionFork: build.mutation<ConfirmSessionForkApiResponse, ConfirmSessionForkApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/session-forks/${queryArg.sessionId}/confirm`,
        method: "POST",
        body: queryArg.forkConfirmation,
      }),
    }),
    copySessionForkFile: build.mutation<CopySessionForkFileApiResponse, CopySessionForkFileApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/session-forks/${queryArg.sessionId}/files`,
        method: "POST",
        body: queryArg.forkFileRequest,
      }),
    }),
    sessionForkContext: build.query<SessionForkContextApiResponse, SessionForkContextApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/session-forks/${queryArg.sessionId}/work`,
        params: {
          attempt_id: queryArg.attemptId,
          include_delegations: queryArg.includeDelegations,
        },
      }),
    }),
    createSpace: build.mutation<CreateSpaceApiResponse, CreateSpaceApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces`, method: "POST", body: queryArg.createSpace }),
    }),
    deleteSpace: build.mutation<DeleteSpaceApiResponse, DeleteSpaceApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}`,
        method: "DELETE",
        params: {
          immediate: queryArg.immediate,
        },
      }),
    }),
    updateTeamParameters: build.mutation<UpdateTeamParametersApiResponse, UpdateTeamParametersApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}`,
        method: "PATCH",
        body: queryArg.teamParameters,
      }),
    }),
    getTeamAvatar: build.query<GetTeamAvatarApiResponse, GetTeamAvatarApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/avatar` }),
    }),
    putTeamAvatar: build.mutation<PutTeamAvatarApiResponse, PutTeamAvatarApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/avatar`,
        method: "PUT",
        body: queryArg.fileUpload,
      }),
    }),
    deleteTeamAvatar: build.mutation<DeleteTeamAvatarApiResponse, DeleteTeamAvatarApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/avatar`, method: "DELETE" }),
    }),
    teamConversationRetention: build.query<TeamConversationRetentionApiResponse, TeamConversationRetentionApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/conversation-retention` }),
    }),
    replaceTeamConversationRetention: build.mutation<
      ReplaceTeamConversationRetentionApiResponse,
      ReplaceTeamConversationRetentionApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/conversation-retention`,
        method: "PUT",
        body: queryArg.replaceConversationRetention,
      }),
    }),
    projectDeletionStatus: build.query<ProjectDeletionStatusApiResponse, ProjectDeletionStatusApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/deletion` }),
    }),
    teamMetadata: build.query<TeamMetadataApiResponse, TeamMetadataApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/discovery` }),
    }),
    teamDocumentActivity: build.query<TeamDocumentActivityApiResponse, TeamDocumentActivityApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/document-activity`,
        params: {
          kind: queryArg.kind,
          status: queryArg.status,
          before: queryArg.before,
          until: queryArg.until,
        },
      }),
    }),
    receipts: build.query<ReceiptsApiResponse, ReceiptsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/document-uploads`,
        params: {
          before: queryArg.before,
          before_key: queryArg.beforeKey,
          limit: queryArg.limit,
        },
      }),
    }),
    entries: build.query<EntriesApiResponse, EntriesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/entries`,
        params: {
          parent_id: queryArg.parentId,
          search: queryArg.search,
          search_all_documents: queryArg.searchAllDocuments,
          order: queryArg.order,
          offset: queryArg.offset,
          limit: queryArg.limit,
        },
      }),
    }),
    joinTeam: build.mutation<JoinTeamApiResponse, JoinTeamApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/join`, method: "POST" }),
    }),
    teamJoinLink: build.query<TeamJoinLinkApiResponse, TeamJoinLinkApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/join-link` }),
    }),
    createTeamJoinLink: build.mutation<CreateTeamJoinLinkApiResponse, CreateTeamJoinLinkApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/join-link`, method: "POST" }),
    }),
    revokeTeamJoinLink: build.mutation<RevokeTeamJoinLinkApiResponse, RevokeTeamJoinLinkApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/join-link`, method: "DELETE" }),
    }),
    spaceMemberCandidates: build.query<SpaceMemberCandidatesApiResponse, SpaceMemberCandidatesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/member-candidates`,
        params: {
          after: queryArg.after,
          search: queryArg.search,
        },
      }),
    }),
    spaceMembers: build.query<SpaceMembersApiResponse, SpaceMembersApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/members`,
        params: {
          after: queryArg.after,
          search: queryArg.search,
        },
      }),
    }),
    removeSpaceMember: build.mutation<RemoveSpaceMemberApiResponse, RemoveSpaceMemberApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/members/${queryArg.user}`,
        method: "DELETE",
      }),
    }),
    teamProjects: build.query<TeamProjectsApiResponse, TeamProjectsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/projects` }),
    }),
    grant: build.mutation<GrantApiResponse, GrantApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/roles/${queryArg.role}/${queryArg.user}`,
        method: "PUT",
      }),
    }),
    revoke: build.mutation<RevokeApiResponse, RevokeApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.id}/roles/${queryArg.role}/${queryArg.user}`,
        method: "DELETE",
      }),
    }),
    summary: build.query<SummaryApiResponse, SummaryApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.id}/storage` }),
    }),
    marketplaceEntries: build.query<MarketplaceEntriesApiResponse, MarketplaceEntriesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/entries`,
        params: {
          after: queryArg.after,
          kind: queryArg.kind,
          sort: queryArg.sort,
          limit: queryArg.limit,
          after_usage_count: queryArg.afterUsageCount,
        },
      }),
    }),
    marketplaceEntry: build.query<MarketplaceEntryApiResponse, MarketplaceEntryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/entries/${queryArg.entryId}`,
      }),
    }),
    installMarketplaceEntry: build.mutation<InstallMarketplaceEntryApiResponse, InstallMarketplaceEntryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/entries/${queryArg.entryId}/installations`,
        method: "POST",
        body: queryArg.installRequest,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
      }),
    }),
    useMarketplacePrompt: build.mutation<UseMarketplacePromptApiResponse, UseMarketplacePromptApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/entries/${queryArg.entryId}/use`,
        method: "POST",
        body: queryArg.marketplacePromptUseRequest,
      }),
    }),
    withdrawMarketplaceEntry: build.mutation<WithdrawMarketplaceEntryApiResponse, WithdrawMarketplaceEntryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/entries/${queryArg.entryId}/withdrawal`,
        method: "PUT",
        body: queryArg.withdrawRequest,
      }),
    }),
    marketplaceProposals: build.query<MarketplaceProposalsApiResponse, MarketplaceProposalsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/proposals`,
        params: {
          after: queryArg.after,
          kind: queryArg.kind,
          state: queryArg.state,
          proposing_space_id: queryArg.proposingSpaceId,
        },
      }),
    }),
    submitMarketplaceProposal: build.mutation<SubmitMarketplaceProposalApiResponse, SubmitMarketplaceProposalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/proposals`,
        method: "POST",
        body: queryArg.submitProposalRequest,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
      }),
    }),
    marketplaceProposal: build.query<MarketplaceProposalApiResponse, MarketplaceProposalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/proposals/${queryArg.proposalId}`,
      }),
    }),
    cancelMarketplaceProposal: build.mutation<CancelMarketplaceProposalApiResponse, CancelMarketplaceProposalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/proposals/${queryArg.proposalId}/cancellation`,
        method: "PUT",
      }),
    }),
    decideMarketplaceProposal: build.mutation<DecideMarketplaceProposalApiResponse, DecideMarketplaceProposalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.marketplaceSpaceId}/marketplace/proposals/${queryArg.proposalId}/decision`,
        method: "PUT",
        body: queryArg.proposalDecisionRequest,
      }),
    }),
    organizationHome: build.query<OrganizationHomeApiResponse, OrganizationHomeApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.organizationId}/home` }),
    }),
    organizationHomeCandidates: build.query<OrganizationHomeCandidatesApiResponse, OrganizationHomeCandidatesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/home-candidates`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    organizationHomeSettings: build.query<OrganizationHomeSettingsApiResponse, OrganizationHomeSettingsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.organizationId}/home-settings` }),
    }),
    setOrganizationHome: build.mutation<SetOrganizationHomeApiResponse, SetOrganizationHomeApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/home-settings`,
        method: "PUT",
        body: queryArg.setOrganizationHomeRequest,
      }),
    }),
    organizationHomeProjects: build.query<OrganizationHomeProjectsApiResponse, OrganizationHomeProjectsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.organizationId}/home/projects` }),
    }),
    inactiveSessions: build.query<InactiveSessionsApiResponse, InactiveSessionsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/inactive-sessions`,
        params: {
          before_updated_at: queryArg.beforeUpdatedAt,
          before_session_id: queryArg.beforeSessionId,
          limit: queryArg.limit,
        },
      }),
    }),
    personalRetention: build.query<PersonalRetentionApiResponse, PersonalRetentionApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.organizationId}/personal-retention` }),
    }),
    setPersonalRetention: build.mutation<SetPersonalRetentionApiResponse, SetPersonalRetentionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/personal-retention`,
        method: "PUT",
        body: queryArg.personalRetention,
      }),
    }),
    getCommonPromptSettings: build.query<GetCommonPromptSettingsApiResponse, GetCommonPromptSettingsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.organizationId}/prompt-settings/common` }),
    }),
    putCommonPromptSettings: build.mutation<PutCommonPromptSettingsApiResponse, PutCommonPromptSettingsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/prompt-settings/common`,
        method: "PUT",
        body: queryArg.setCommonPrompt,
      }),
    }),
    getAssistantSettings: build.query<GetAssistantSettingsApiResponse, GetAssistantSettingsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/prompt-settings/${queryArg.assistant}`,
      }),
    }),
    resetAssistantPrompt: build.mutation<ResetAssistantPromptApiResponse, ResetAssistantPromptApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/prompt-settings/${queryArg.assistant}`,
        method: "DELETE",
      }),
    }),
    patchAssistantSettings: build.mutation<PatchAssistantSettingsApiResponse, PatchAssistantSettingsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/prompt-settings/${queryArg.assistant}`,
        method: "PATCH",
        body: queryArg.patchAssistantSettings,
      }),
    }),
    ssoSettings: build.query<SsoSettingsApiResponse, SsoSettingsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.organizationId}/sso` }),
    }),
    setSsoRule: build.mutation<SetSsoRuleApiResponse, SetSsoRuleApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/sso`,
        method: "PUT",
        body: queryArg.setSsoRule,
      }),
    }),
    setSsoDiscovery: build.mutation<SetSsoDiscoveryApiResponse, SetSsoDiscoveryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.organizationId}/sso/discovery`,
        method: "PUT",
        body: queryArg.setSsoDiscovery,
      }),
    }),
    listAgentInstances: build.query<ListAgentInstancesApiResponse, ListAgentInstancesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    createAgentInstance: build.mutation<CreateAgentInstanceApiResponse, CreateAgentInstanceApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances`,
        method: "POST",
        body: queryArg.createAgentInstanceRequest,
      }),
    }),
    listCallableAgents: build.query<ListCallableAgentsApiResponse, ListCallableAgentsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/callable` }),
    }),
    listInheritedAgentInstances: build.query<ListInheritedAgentInstancesApiResponse, ListInheritedAgentInstancesApiArg>(
      {
        query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/inherited` }),
      },
    ),
    listTeamAgentCandidates: build.query<ListTeamAgentCandidatesApiResponse, ListTeamAgentCandidatesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/inherited/candidates`,
      }),
    }),
    addTeamAgent: build.mutation<AddTeamAgentApiResponse, AddTeamAgentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/inherited/${queryArg.agentInstanceId}`,
        method: "PUT",
      }),
    }),
    removeTeamAgent: build.mutation<RemoveTeamAgentApiResponse, RemoveTeamAgentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/inherited/${queryArg.agentInstanceId}`,
        method: "DELETE",
      }),
    }),
    agentProfiles: build.mutation<AgentProfilesApiResponse, AgentProfilesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/profiles`,
        method: "POST",
        body: queryArg.agentProfilesRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    getAgentInstance: build.query<GetAgentInstanceApiResponse, GetAgentInstanceApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}`,
      }),
    }),
    deleteAgentInstance: build.mutation<DeleteAgentInstanceApiResponse, DeleteAgentInstanceApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}`,
        method: "DELETE",
      }),
    }),
    updateAgentInstance: build.mutation<UpdateAgentInstanceApiResponse, UpdateAgentInstanceApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}`,
        method: "PATCH",
        body: queryArg.updateAgentInstanceRequest,
      }),
    }),
    agentMemory: build.query<AgentMemoryApiResponse, AgentMemoryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}/memory`,
        params: {
          include_forgotten: queryArg.includeForgotten,
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    rememberAgentMemoryNote: build.mutation<RememberAgentMemoryNoteApiResponse, RememberAgentMemoryNoteApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}/memory`,
        method: "POST",
        body: queryArg.rememberAgentMemoryNoteRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    decideAgentMemoryProposal: build.mutation<DecideAgentMemoryProposalApiResponse, DecideAgentMemoryProposalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}/memory/proposals/${queryArg.proposalId}`,
        method: "POST",
        body: queryArg.decideAgentMemoryProposalRequest,
      }),
    }),
    forgetAgentMemoryNote: build.mutation<ForgetAgentMemoryNoteApiResponse, ForgetAgentMemoryNoteApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}/memory/${queryArg.noteId}`,
        method: "DELETE",
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    editAgentMemoryNote: build.mutation<EditAgentMemoryNoteApiResponse, EditAgentMemoryNoteApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}/memory/${queryArg.noteId}`,
        method: "PATCH",
        body: queryArg.rememberAgentMemoryNoteRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    prepareExecution: build.mutation<PrepareExecutionApiResponse, PrepareExecutionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}/prepare-execution`,
        method: "POST",
        params: {
          session_id: queryArg.sessionId,
          model_source_id: queryArg.modelSourceId,
          model_upstream_id: queryArg.modelUpstreamId,
          reasoning: queryArg.reasoning,
          reasoning_effort: queryArg.reasoningEffort,
        },
      }),
    }),
    resolveRuntime: build.query<ResolveRuntimeApiResponse, ResolveRuntimeApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}/runtime`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          conversation: queryArg.conversation,
          model_source_id: queryArg.modelSourceId,
          model_upstream_id: queryArg.modelUpstreamId,
          reasoning: queryArg.reasoning,
          reasoning_effort: queryArg.reasoningEffort,
        },
      }),
    }),
    admitRuntime: build.mutation<AdmitRuntimeApiResponse, AdmitRuntimeApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}/runtime`,
        method: "POST",
        body: queryArg.body,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          conversation: queryArg.conversation,
          model_source_id: queryArg.modelSourceId,
          model_upstream_id: queryArg.modelUpstreamId,
          reasoning: queryArg.reasoning,
          reasoning_effort: queryArg.reasoningEffort,
          resume: queryArg.resume,
        },
      }),
    }),
    transcribeAgentAudio: build.mutation<TranscribeAgentAudioApiResponse, TranscribeAgentAudioApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-instances/${queryArg.agentInstanceId}/transcriptions`,
        method: "POST",
        body: queryArg.dictationUpload,
      }),
    }),
    spaceAgentTemplates: build.query<SpaceAgentTemplatesApiResponse, SpaceAgentTemplatesApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-templates` }),
    }),
    draftAgent: build.mutation<DraftAgentApiResponse, DraftAgentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-templates/${queryArg.templateId}/creation-assistant/draft`,
        method: "POST",
        body: queryArg.agentDraftRequest,
      }),
    }),
    admitAgentDraft: build.mutation<AdmitAgentDraftApiResponse, AdmitAgentDraftApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-templates/${queryArg.templateId}/creation-assistant/runtime`,
        method: "POST",
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    suggestStarterPrompts: build.mutation<SuggestStarterPromptsApiResponse, SuggestStarterPromptsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/agent-templates/${queryArg.templateId}/creation-assistant/starter-prompts`,
        method: "POST",
        body: queryArg.starterPromptsRequest,
      }),
    }),
    spaceApplications: build.query<SpaceApplicationsApiResponse, SpaceApplicationsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/applications` }),
    }),
    spaceCapabilityPolicies: build.query<SpaceCapabilityPoliciesApiResponse, SpaceCapabilityPoliciesApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/capability-policies` }),
    }),
    replaceSpaceCapabilityPolicy: build.mutation<
      ReplaceSpaceCapabilityPolicyApiResponse,
      ReplaceSpaceCapabilityPolicyApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/capability-policies/${queryArg.sourceId}`,
        method: "PUT",
        body: queryArg.replaceSpaceCapabilityPolicy,
      }),
    }),
    getSpaceContext: build.query<GetSpaceContextApiResponse, GetSpaceContextApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/context` }),
    }),
    putSpaceContext: build.mutation<PutSpaceContextApiResponse, PutSpaceContextApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/context`,
        method: "PUT",
        body: queryArg.setSpaceContext,
      }),
    }),
    getSpaceContextChain: build.query<GetSpaceContextChainApiResponse, GetSpaceContextChainApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/context-chain` }),
    }),
    availableKnowledgeBaseDefinitions: build.query<
      AvailableKnowledgeBaseDefinitionsApiResponse,
      AvailableKnowledgeBaseDefinitionsApiArg
    >({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/knowledge-base-definitions` }),
    }),
    spaceKnowledgeBases: build.query<SpaceKnowledgeBasesApiResponse, SpaceKnowledgeBasesApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/knowledge-bases` }),
    }),
    createKnowledgeBase: build.mutation<CreateKnowledgeBaseApiResponse, CreateKnowledgeBaseApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/knowledge-bases`,
        method: "POST",
        body: queryArg.createInstance,
      }),
    }),
    marketplaceInstallation: build.query<MarketplaceInstallationApiResponse, MarketplaceInstallationApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/marketplace-installations/${queryArg.installationId}`,
      }),
    }),
    mcpConnections: build.query<McpConnectionsApiResponse, McpConnectionsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/mcp-connections` }),
    }),
    createMcpConnection: build.mutation<CreateMcpConnectionApiResponse, CreateMcpConnectionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/mcp-connections`,
        method: "POST",
        body: queryArg.createMcpConnection,
      }),
    }),
    updateMcpConnection: build.mutation<UpdateMcpConnectionApiResponse, UpdateMcpConnectionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/mcp-connections/${queryArg.id}`,
        method: "PUT",
        body: queryArg.updateMcpConnection,
      }),
    }),
    publishMcpConnection: build.mutation<PublishMcpConnectionApiResponse, PublishMcpConnectionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/mcp-connections/${queryArg.id}/publish`,
        method: "POST",
        body: queryArg.mcpPublication,
      }),
    }),
    testMcpConnection: build.mutation<TestMcpConnectionApiResponse, TestMcpConnectionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/mcp-connections/${queryArg.id}/test`,
        method: "POST",
        body: queryArg.mcpRevision,
      }),
    }),
    mcpCredentials: build.query<McpCredentialsApiResponse, McpCredentialsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/mcp-credentials` }),
    }),
    listMcpOauthConnections: build.query<ListMcpOauthConnectionsApiResponse, ListMcpOauthConnectionsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/mcp-oauth/connections`,
        params: {
          agent_instance_id: queryArg.agentInstanceId,
        },
      }),
    }),
    startMcpOauthConnection: build.mutation<StartMcpOauthConnectionApiResponse, StartMcpOauthConnectionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/mcp-oauth/connections/${queryArg.connectionId}`,
        method: "POST",
        body: queryArg.mcpOAuthStart,
        params: {
          agent_instance_id: queryArg.agentInstanceId,
        },
      }),
    }),
    disconnectMcpOauthConnection: build.mutation<
      DisconnectMcpOauthConnectionApiResponse,
      DisconnectMcpOauthConnectionApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/mcp-oauth/connections/${queryArg.connectionId}`,
        method: "DELETE",
        params: {
          agent_instance_id: queryArg.agentInstanceId,
        },
      }),
    }),
    replaceSpaceModelPolicy: build.mutation<ReplaceSpaceModelPolicyApiResponse, ReplaceSpaceModelPolicyApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/model-policy`,
        method: "PUT",
        body: queryArg.replaceSpaceModelPolicy,
      }),
    }),
    spaceModels: build.query<SpaceModelsApiResponse, SpaceModelsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/models` }),
    }),
    resolvePowerpointTemplate: build.query<ResolvePowerpointTemplateApiResponse, ResolvePowerpointTemplateApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/powerpoint-template`,
        params: {
          agent_instance_id: queryArg.agentInstanceId,
          runtime_id: queryArg.runtimeId,
        },
      }),
    }),
    uploadPowerpointTemplate: build.mutation<UploadPowerpointTemplateApiResponse, UploadPowerpointTemplateApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/powerpoint-template`,
        method: "PUT",
        body: queryArg.fileUpload,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
        params: {
          agent_instance_id: queryArg.agentInstanceId,
          runtime_id: queryArg.runtimeId,
          template_id: queryArg.templateId,
          expected_file_id: queryArg.expectedFileId,
        },
      }),
    }),
    removePowerpointTemplate: build.mutation<RemovePowerpointTemplateApiResponse, RemovePowerpointTemplateApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/powerpoint-template`,
        method: "DELETE",
        params: {
          agent_instance_id: queryArg.agentInstanceId,
          runtime_id: queryArg.runtimeId,
          expected_file_id: queryArg.expectedFileId,
        },
      }),
    }),
    rerunPowerpointTemplate: build.mutation<RerunPowerpointTemplateApiResponse, RerunPowerpointTemplateApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/powerpoint-template/prepare`,
        method: "POST",
        body: queryArg.powerPointChange,
        params: {
          runtime_id: queryArg.runtimeId,
        },
      }),
    }),
    getPowerpointSettings: build.query<GetPowerpointSettingsApiResponse, GetPowerpointSettingsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/powerpoint-template/settings`,
        params: {
          runtime_id: queryArg.runtimeId,
        },
      }),
    }),
    putPowerpointSettings: build.mutation<PutPowerpointSettingsApiResponse, PutPowerpointSettingsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/powerpoint-template/settings`,
        method: "PUT",
        body: queryArg.powerPointSettingsChange,
        params: {
          runtime_id: queryArg.runtimeId,
        },
      }),
    }),
    downloadPowerpointTemplate: build.query<DownloadPowerpointTemplateApiResponse, DownloadPowerpointTemplateApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/powerpoint-template/${queryArg.fileId}/content`,
        params: {
          agent_instance_id: queryArg.agentInstanceId,
          runtime_id: queryArg.runtimeId,
        },
      }),
    }),
    processGetProject: build.query<ProcessGetProjectApiResponse, ProcessGetProjectApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/process` }),
    }),
    processAssociate: build.mutation<ProcessAssociateApiResponse, ProcessAssociateApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/process`,
        method: "POST",
        body: queryArg.associateProcessRequest,
      }),
    }),
    processAssistantGet: build.query<ProcessAssistantGetApiResponse, ProcessAssistantGetApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/process-assistant`,
        params: {
          process_id: queryArg.processId,
        },
      }),
    }),
    processAssistantCreateConversation: build.mutation<
      ProcessAssistantCreateConversationApiResponse,
      ProcessAssistantCreateConversationApiArg
    >({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/process-assistant/conversations`,
        method: "POST",
        body: queryArg.createProcessConversationRequest,
      }),
    }),
    processAct: build.mutation<ProcessActApiResponse, ProcessActApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/process/actions`,
        method: "POST",
        body: queryArg.processActionRequest,
      }),
    }),
    processOpenActivityPage: build.mutation<ProcessOpenActivityPageApiResponse, ProcessOpenActivityPageApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/process/activities/${queryArg.activityKey}/page`,
        method: "POST",
      }),
    }),
    processApply: build.mutation<ProcessApplyApiResponse, ProcessApplyApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/process/apply`,
        method: "POST",
        body: queryArg.applyProcessRequest,
      }),
    }),
    processPreviewApply: build.mutation<ProcessPreviewApplyApiResponse, ProcessPreviewApplyApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/process/apply/preview`,
        method: "POST",
      }),
    }),
    processAvailable: build.query<ProcessAvailableApiResponse, ProcessAvailableApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/process/available` }),
    }),
    processSaveProjectDraft: build.mutation<ProcessSaveProjectDraftApiResponse, ProcessSaveProjectDraftApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/process/draft`,
        method: "PUT",
        body: queryArg.saveProcessDraftRequest,
      }),
    }),
    processAssignRoles: build.mutation<ProcessAssignRolesApiResponse, ProcessAssignRolesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/process/roles`,
        method: "PUT",
        body: queryArg.assignProcessRolesRequest,
      }),
    }),
    processList: build.query<ProcessListApiResponse, ProcessListApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/processes` }),
    }),
    processCreate: build.mutation<ProcessCreateApiResponse, ProcessCreateApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/processes`,
        method: "POST",
        body: queryArg.createProcessRequest,
      }),
    }),
    processValidate: build.mutation<ProcessValidateApiResponse, ProcessValidateApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/processes/validate`,
        method: "POST",
        body: queryArg.validateProcessRequest,
      }),
    }),
    processGet: build.query<ProcessGetApiResponse, ProcessGetApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/processes/${queryArg.processId}` }),
    }),
    processArchive: build.mutation<ProcessArchiveApiResponse, ProcessArchiveApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/processes/${queryArg.processId}`,
        method: "DELETE",
      }),
    }),
    processSaveDraft: build.mutation<ProcessSaveDraftApiResponse, ProcessSaveDraftApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/processes/${queryArg.processId}/draft`,
        method: "PUT",
        body: queryArg.saveProcessDraftRequest,
      }),
    }),
    processPublish: build.mutation<ProcessPublishApiResponse, ProcessPublishApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/processes/${queryArg.processId}/publish`,
        method: "POST",
        body: queryArg.publishProcessRequest,
      }),
    }),
    listPromptCategories: build.query<ListPromptCategoriesApiResponse, ListPromptCategoriesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompt-categories`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    createPromptCategory: build.mutation<CreatePromptCategoryApiResponse, CreatePromptCategoryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompt-categories`,
        method: "POST",
        body: queryArg.promptCategoryRequest,
      }),
    }),
    deletePromptCategory: build.mutation<DeletePromptCategoryApiResponse, DeletePromptCategoryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompt-categories/${queryArg.categoryId}`,
        method: "DELETE",
      }),
    }),
    renamePromptCategory: build.mutation<RenamePromptCategoryApiResponse, RenamePromptCategoryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompt-categories/${queryArg.categoryId}`,
        method: "PATCH",
        body: queryArg.promptCategoryRequest,
      }),
    }),
    listPrompts: build.query<ListPromptsApiResponse, ListPromptsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompts`,
        params: {
          after: queryArg.after,
        },
      }),
    }),
    createPrompt: build.mutation<CreatePromptApiResponse, CreatePromptApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompts`,
        method: "POST",
        body: queryArg.createPromptRequest,
      }),
    }),
    getPrompt: build.query<GetPromptApiResponse, GetPromptApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompts/${queryArg.promptId}` }),
    }),
    deletePrompt: build.mutation<DeletePromptApiResponse, DeletePromptApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompts/${queryArg.promptId}`,
        method: "DELETE",
      }),
    }),
    updatePrompt: build.mutation<UpdatePromptApiResponse, UpdatePromptApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompts/${queryArg.promptId}`,
        method: "PATCH",
        body: queryArg.updatePromptRequest,
      }),
    }),
    addPromptFavorite: build.mutation<AddPromptFavoriteApiResponse, AddPromptFavoriteApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompts/${queryArg.promptId}/favorite`,
        method: "PUT",
      }),
    }),
    removePromptFavorite: build.mutation<RemovePromptFavoriteApiResponse, RemovePromptFavoriteApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/prompts/${queryArg.promptId}/favorite`,
        method: "DELETE",
      }),
    }),
    listSessions: build.query<ListSessionsApiResponse, ListSessionsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions` }),
    }),
    createSession: build.mutation<CreateSessionApiResponse, CreateSessionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions`,
        method: "POST",
        body: queryArg.createSessionRequest,
      }),
    }),
    searchSessions: build.mutation<SearchSessionsApiResponse, SearchSessionsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/search`,
        method: "POST",
        body: queryArg.conversationSearchRequest,
      }),
    }),
    getSession: build.query<GetSessionApiResponse, GetSessionApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}` }),
    }),
    deleteSession: build.mutation<DeleteSessionApiResponse, DeleteSessionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}`,
        method: "DELETE",
        params: {
          immediate: queryArg.immediate,
        },
      }),
    }),
    updateSession: build.mutation<UpdateSessionApiResponse, UpdateSessionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}`,
        method: "PATCH",
        body: queryArg.updateSessionRequest,
      }),
    }),
    listAttachments: build.query<ListAttachmentsApiResponse, ListAttachmentsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/attachments`,
      }),
    }),
    uploadAttachment: build.mutation<UploadAttachmentApiResponse, UploadAttachmentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/attachments`,
        method: "POST",
        body: queryArg.fileUpload,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
        params: {
          retry_of: queryArg.retryOf,
        },
      }),
    }),
    deleteAttachment: build.mutation<DeleteAttachmentApiResponse, DeleteAttachmentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/attachments/${queryArg.documentId}`,
        method: "DELETE",
      }),
    }),
    downloadAttachment: build.query<DownloadAttachmentApiResponse, DownloadAttachmentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/attachments/${queryArg.documentId}/content`,
      }),
    }),
    createChildSession: build.mutation<CreateChildSessionApiResponse, CreateChildSessionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/children`,
        method: "POST",
        body: queryArg.createChildSessionRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    recordUsage: build.mutation<RecordUsageApiResponse, RecordUsageApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/exchanges/${queryArg.exchangeId}/usage`,
        method: "POST",
        body: queryArg.usageReport,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
      }),
    }),
    listConversationFiles: build.query<ListConversationFilesApiResponse, ListConversationFilesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/files`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          limit: queryArg.limit,
          offset: queryArg.offset,
        },
      }),
    }),
    writeConversationFile: build.mutation<WriteConversationFileApiResponse, WriteConversationFileApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/files`,
        method: "POST",
        body: queryArg.fileUpload,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
        params: {
          path: queryArg.path,
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          expected_content_id: queryArg.expectedContentId,
          source_content_id: queryArg.sourceContentId,
        },
      }),
    }),
    fileWriteTarget: build.query<FileWriteTargetApiResponse, FileWriteTargetApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/files/write-target`,
        params: {
          path: queryArg.path,
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    downloadConversationFile: build.query<DownloadConversationFileApiResponse, DownloadConversationFileApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/files/${queryArg.documentId}/content`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    previewConversationFile: build.query<PreviewConversationFileApiResponse, PreviewConversationFileApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/files/${queryArg.documentId}/preview`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
        },
      }),
    }),
    createSessionFork: build.mutation<CreateSessionForkApiResponse, CreateSessionForkApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/forks`,
        method: "POST",
        body: queryArg.forkSessionRequest,
      }),
    }),
    recordTitle: build.mutation<RecordTitleApiResponse, RecordTitleApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/generated-title`,
        method: "POST",
        body: queryArg.generatedTitle,
      }),
    }),
    recordSessionPromptUses: build.mutation<RecordSessionPromptUsesApiResponse, RecordSessionPromptUsesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/prompt-uses`,
        method: "POST",
        body: queryArg.promptUsesRequest,
      }),
    }),
    getTraceConsent: build.query<GetTraceConsentApiResponse, GetTraceConsentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/trace-consent`,
      }),
    }),
    setTraceConsent: build.mutation<SetTraceConsentApiResponse, SetTraceConsentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/trace-consent`,
        method: "PUT",
        body: queryArg.traceConsentRequest,
      }),
    }),
    revokeTraceConsent: build.mutation<RevokeTraceConsentApiResponse, RevokeTraceConsentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/trace-consent`,
        method: "DELETE",
      }),
    }),
    getTraceIncidentOffer: build.query<GetTraceIncidentOfferApiResponse, GetTraceIncidentOfferApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/trace-incident/${queryArg.errorRef}`,
      }),
    }),
    shareTraceIncident: build.mutation<ShareTraceIncidentApiResponse, ShareTraceIncidentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/trace-incident/${queryArg.errorRef}`,
        method: "PUT",
        body: queryArg.traceConsentRequest,
      }),
    }),
    recordChatStreamStop: build.mutation<RecordChatStreamStopApiResponse, RecordChatStreamStopApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/sessions/${queryArg.sessionId}/trace-stop/${queryArg.segmentId}`,
        method: "PUT",
      }),
    }),
    listSkills: build.query<ListSkillsApiResponse, ListSkillsApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/skills` }),
    }),
    createSkill: build.mutation<CreateSkillApiResponse, CreateSkillApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/skills`,
        method: "POST",
        body: queryArg.createSkill,
      }),
    }),
    skillScope: build.query<SkillScopeApiResponse, SkillScopeApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/skills/scope` }),
    }),
    previewSkill: build.query<PreviewSkillApiResponse, PreviewSkillApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/skills/scope/${queryArg.skillId}` }),
    }),
    getSkill: build.query<GetSkillApiResponse, GetSkillApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/skills/${queryArg.skillId}` }),
    }),
    putSkill: build.mutation<PutSkillApiResponse, PutSkillApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/skills/${queryArg.skillId}`,
        method: "PUT",
        body: queryArg.putSkill,
      }),
    }),
    deleteSkill: build.mutation<DeleteSkillApiResponse, DeleteSkillApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/skills/${queryArg.skillId}`,
        method: "DELETE",
      }),
    }),
    getUserAvatar: build.query<GetUserAvatarApiResponse, GetUserAvatarApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/spaces/${queryArg.spaceId}/users/${queryArg.userId}/avatar` }),
    }),
    wikiAvailability: build.query<WikiAvailabilityApiResponse, WikiAvailabilityApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/availability`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    prepareWikiDocument: build.mutation<PrepareWikiDocumentApiResponse, PrepareWikiDocumentApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/format`,
        method: "POST",
        body: queryArg.prepareWikiDocumentRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    importWiki: build.mutation<ImportWikiApiResponse, ImportWikiApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/import`,
        method: "POST",
        body: queryArg.fileUpload,
        params: {
          preview: queryArg.preview,
        },
      }),
    }),
    wikiPages: build.query<WikiPagesApiResponse, WikiPagesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/pages`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    createWikiPage: build.mutation<CreateWikiPageApiResponse, CreateWikiPageApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/pages`,
        method: "POST",
        body: queryArg.createWikiPageRequest,
      }),
    }),
    wikiPage: build.query<WikiPageApiResponse, WikiPageApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/pages/${queryArg.pageId}`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    deleteWikiPage: build.mutation<DeleteWikiPageApiResponse, DeleteWikiPageApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/pages/${queryArg.pageId}`,
        method: "DELETE",
      }),
    }),
    patchWikiPage: build.mutation<PatchWikiPageApiResponse, PatchWikiPageApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/pages/${queryArg.pageId}`,
        method: "PATCH",
        body: queryArg.updateWikiMetadataRequest,
      }),
    }),
    writeWikiPage: build.mutation<WriteWikiPageApiResponse, WriteWikiPageApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/pages/${queryArg.pageId}/content`,
        method: "PUT",
        body: queryArg.updateWikiContentRequest,
      }),
    }),
    wikiRevisions: build.query<WikiRevisionsApiResponse, WikiRevisionsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/pages/${queryArg.pageId}/revisions`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
          cursor: queryArg.cursor,
        },
      }),
    }),
    restoreWikiRevision: build.mutation<RestoreWikiRevisionApiResponse, RestoreWikiRevisionApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/pages/${queryArg.pageId}/revisions/${queryArg.revisionId}/restore`,
        method: "POST",
      }),
    }),
    wikiProposals: build.query<WikiProposalsApiResponse, WikiProposalsApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/proposals`,
        params: {
          cursor: queryArg.cursor,
        },
      }),
    }),
    proposeWikiEdit: build.mutation<ProposeWikiEditApiResponse, ProposeWikiEditApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/proposals/edit`,
        method: "POST",
        body: queryArg.proposeWikiEditRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    proposeWikiFile: build.mutation<ProposeWikiFileApiResponse, ProposeWikiFileApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/proposals/file`,
        method: "POST",
        body: queryArg.proposeWikiFileRequest,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    proposeWikiPage: build.mutation<ProposeWikiPageApiResponse, ProposeWikiPageApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/proposals/page`,
        method: "POST",
        body: queryArg.proposeWikiPageRequest,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    wikiProposal: build.query<WikiProposalApiResponse, WikiProposalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/proposals/${queryArg.proposalId}`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    withdrawWikiProposal: build.mutation<WithdrawWikiProposalApiResponse, WithdrawWikiProposalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/proposals/${queryArg.proposalId}`,
        method: "DELETE",
      }),
    }),
    acceptWikiProposal: build.mutation<AcceptWikiProposalApiResponse, AcceptWikiProposalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/proposals/${queryArg.proposalId}/accept`,
        method: "POST",
      }),
    }),
    submitWikiProposal: build.mutation<SubmitWikiProposalApiResponse, SubmitWikiProposalApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/proposals/${queryArg.proposalId}/submit`,
        method: "POST",
      }),
    }),
    wikiRevisionFile: build.query<WikiRevisionFileApiResponse, WikiRevisionFileApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/revisions/${queryArg.revisionId}/${queryArg.part}`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    wikiRules: build.query<WikiRulesApiResponse, WikiRulesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/rules`,
        params: {
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    writeWikiRules: build.mutation<WriteWikiRulesApiResponse, WriteWikiRulesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/rules`,
        method: "PUT",
        body: queryArg.updateWikiContentRequest,
      }),
    }),
    wikiSearch: build.query<WikiSearchApiResponse, WikiSearchApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/wiki/search`,
        params: {
          q: queryArg.q,
          type: queryArg["type"],
          tag: queryArg.tag,
          limit: queryArg.limit,
          offset: queryArg.offset,
          person: queryArg.person,
          run: queryArg.run,
          agent: queryArg.agent,
          session_id: queryArg.sessionId,
        },
      }),
    }),
    resolveWordTemplateLibrary: build.query<ResolveWordTemplateLibraryApiResponse, ResolveWordTemplateLibraryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/word-template-library`,
        params: {
          agent_instance_id: queryArg.agentInstanceId,
          runtime_id: queryArg.runtimeId,
        },
      }),
    }),
    saveWordTemplateLibrary: build.mutation<SaveWordTemplateLibraryApiResponse, SaveWordTemplateLibraryApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/word-template-library`,
        method: "PUT",
        body: queryArg.libraryChange,
        params: {
          runtime_id: queryArg.runtimeId,
        },
      }),
    }),
    uploadWordTemplate: build.mutation<UploadWordTemplateApiResponse, UploadWordTemplateApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/spaces/${queryArg.spaceId}/word-template-library/uploads`,
        method: "PUT",
        body: queryArg.fileUpload,
        headers: {
          "Idempotency-Key": queryArg["Idempotency-Key"],
        },
        params: {
          agent_instance_id: queryArg.agentInstanceId,
          runtime_id: queryArg.runtimeId,
          template_id: queryArg.templateId,
          expected_file_id: queryArg.expectedFileId,
          slot: queryArg.slot,
        },
      }),
    }),
    previewTeamJoinLink: build.query<PreviewTeamJoinLinkApiResponse, PreviewTeamJoinLinkApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/team-join-links/${queryArg.token}` }),
    }),
    redeemTeamJoinLink: build.mutation<RedeemTeamJoinLinkApiResponse, RedeemTeamJoinLinkApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/team-join-links/${queryArg.token}`, method: "POST" }),
    }),
    getMyAvatar: build.query<GetMyAvatarApiResponse, GetMyAvatarApiArg>({
      query: () => ({ url: `/control-plane/v1/users/me/avatar` }),
    }),
    putMyAvatar: build.mutation<PutMyAvatarApiResponse, PutMyAvatarApiArg>({
      query: (queryArg) => ({ url: `/control-plane/v1/users/me/avatar`, method: "PUT", body: queryArg.fileUpload }),
    }),
    deleteMyAvatar: build.mutation<DeleteMyAvatarApiResponse, DeleteMyAvatarApiArg>({
      query: () => ({ url: `/control-plane/v1/users/me/avatar`, method: "DELETE" }),
    }),
    getMyContext: build.query<GetMyContextApiResponse, GetMyContextApiArg>({
      query: () => ({ url: `/control-plane/v1/users/me/context` }),
    }),
    putMyContext: build.mutation<PutMyContextApiResponse, PutMyContextApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/users/me/context`,
        method: "PUT",
        body: queryArg.setUserContext,
      }),
    }),
    beginOnboarding: build.mutation<BeginOnboardingApiResponse, BeginOnboardingApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/users/me/onboarding`,
        method: "POST",
        body: queryArg.onboardingRequest,
      }),
    }),
    completeOnboarding: build.mutation<CompleteOnboardingApiResponse, CompleteOnboardingApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/users/me/onboarding/complete`,
        method: "POST",
        body: queryArg.completeOnboardingRequest,
      }),
    }),
    getMyPreferences: build.query<GetMyPreferencesApiResponse, GetMyPreferencesApiArg>({
      query: () => ({ url: `/control-plane/v1/users/me/preferences` }),
    }),
    patchMyPreferences: build.mutation<PatchMyPreferencesApiResponse, PatchMyPreferencesApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/users/me/preferences`,
        method: "PATCH",
        body: queryArg.patchUserPreferences,
      }),
    }),
    listPlatformRoles: build.query<ListPlatformRolesApiResponse, ListPlatformRolesApiArg>({
      query: () => ({ url: `/control-plane/v1/users/platform-roles` }),
    }),
    grantPlatformRole: build.mutation<GrantPlatformRoleApiResponse, GrantPlatformRoleApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/users/${queryArg.user}/platform-roles/${queryArg.role}`,
        method: "PUT",
      }),
    }),
    revokePlatformRole: build.mutation<RevokePlatformRoleApiResponse, RevokePlatformRoleApiArg>({
      query: (queryArg) => ({
        url: `/control-plane/v1/users/${queryArg.user}/platform-roles/${queryArg.role}`,
        method: "DELETE",
      }),
    }),
  }),
  overrideExisting: false,
});
export { injectedRtkApi as controlPlaneApi };
export type GetConversationTraceHistoryAccessApiResponse = /** status 200 undefined */ TraceHistoryAccess;
export type GetConversationTraceHistoryAccessApiArg = {
  sessionId: string;
  runtimeId?: string;
  exchangeId?: string;
  afterRank?: number;
  limit?: number;
};
export type GetConversationTraceHttpAccessApiResponse = /** status 200 undefined */ TraceHttpArtifactAccess;
export type GetConversationTraceHttpAccessApiArg = {
  sessionId: string;
  runtimeId: string;
  exchangeId: string;
  ref: string;
  index?: number;
  metadataOnly?: boolean;
};
export type GetConversationTraceMaskedAccessApiResponse = /** status 200 undefined */ TraceMaskedAccess;
export type GetConversationTraceMaskedAccessApiArg = {
  sessionId: string;
  runtimeId: string;
  exchangeId: string;
  kind: TraceMaskedKind;
  ref?: string;
};
export type GetConversationTraceModelAccessApiResponse = /** status 200 undefined */ TraceModelArtifactAccess;
export type GetConversationTraceModelAccessApiArg = {
  sessionId: string;
  runtimeId: string;
  exchangeId: string;
  ref: string;
  index?: number;
  metadataOnly?: boolean;
};
export type GetConversationTraceSseAccessApiResponse = /** status 200 undefined */ TraceSseArtifactAccess;
export type GetConversationTraceSseAccessApiArg = {
  sessionId: string;
  runtimeId: string;
  exchangeId: string;
  ref: string;
  index?: number;
  metadataOnly?: boolean;
};
export type GetConversationTraceSseHeaderAccessApiResponse = /** status 200 undefined */ TraceSseHeaderAccess;
export type GetConversationTraceSseHeaderAccessApiArg = {
  sessionId: string;
  runtimeId: string;
  exchangeId: string;
  ref: string;
  index?: number;
  metadataOnly?: boolean;
};
export type GetConversationTraceToolAccessApiResponse = /** status 200 undefined */ TraceToolArtifactAccess;
export type GetConversationTraceToolAccessApiArg = {
  sessionId: string;
  runtimeId: string;
  exchangeId: string;
  ref: string;
  index?: number;
  metadataOnly?: boolean;
};
export type OrganizationRegistryApiResponse = /** status 200 undefined */ OrganizationPage;
export type OrganizationRegistryApiArg = {
  /** Exclusive UUID cursor; at most 100 active organizations. */
  after?: string;
};
export type CreateOrganizationApiResponse = /** status 201 undefined */ Space;
export type CreateOrganizationApiArg = {
  createOrganization: CreateOrganization;
};
export type SearchOrganizationCandidatesApiResponse = /** status 200 undefined */ UserSummary[];
export type SearchOrganizationCandidatesApiArg = {
  query: string;
};
export type GetOrganizationApiResponse = /** status 200 undefined */ OrganizationDetail;
export type GetOrganizationApiArg = {
  id: string;
};
export type UpdateOrganizationApiResponse = /** status 200 undefined */ OrganizationDetail;
export type UpdateOrganizationApiArg = {
  id: string;
  updateOrganization: UpdateOrganization;
};
export type PlatformUiSettingsApiResponse = /** status 200 undefined */ PlatformUiSettings;
export type PlatformUiSettingsApiArg = void;
export type SetPlatformUiSettingsApiResponse = /** status 200 undefined */ PlatformUiSettings;
export type SetPlatformUiSettingsApiArg = {
  setPlatformUiSettingsRequest: SetPlatformUiSettingsRequest;
};
export type TeamRegistryApiResponse = /** status 200 Success */ Space[];
export type TeamRegistryApiArg = {
  /** Exclusive UUID cursor; at most 100 non-personal teams, ordered by ID. */
  after?: string;
};
export type AgentActionApiResponse = /** status 200 undefined */ AgentActionView;
export type AgentActionApiArg = {
  id: string;
};
export type AcceptAgentActionApiResponse = /** status 200 undefined */ AgentActionView;
export type AcceptAgentActionApiArg = {
  id: string;
};
export type RefuseAgentActionApiResponse = /** status 200 undefined */ AgentActionView;
export type RefuseAgentActionApiArg = {
  id: string;
};
export type ExecuteStreamApiResponse =
  /** status 200 SSE data frames containing RuntimeEvent JSON; final closes the stream without a sentinel */ RuntimeEvent;
export type ExecuteStreamApiArg = {
  executeRequest: ExecuteRequest;
};
export type MessagesApiResponse = /** status 200 undefined */ ChatMessage[];
export type MessagesApiArg = {
  sessionId: string;
};
export type QueryAnalyticsApiResponse = /** status 200 undefined */ AnalyticsResponse;
export type QueryAnalyticsApiArg = {
  analyticsRequest: AnalyticsRequest;
};
export type AuthorizeDocumentApiResponse = /** status 200 Success */ Allowed;
export type AuthorizeDocumentApiArg = {
  authorizeDocument: AuthorizeDocument;
};
export type AuthorizePlatformApiResponse = /** status 200 Success */ Allowed;
export type AuthorizePlatformApiArg = {
  /** Person asserted by a trusted workload; requires run and agent. */
  person?: string;
  /** Run identifier asserted with person and agent. */
  run?: string;
  /** Agent identifier asserted with person and run; no runtime refresh. */
  agent?: string;
  platformCheck: PlatformCheck;
};
export type AuthorizeScopeApiResponse = /** status 200 Success */ Scope;
export type AuthorizeScopeApiArg = {
  /** Person asserted by a trusted workload; requires run and agent. */
  person?: string;
  /** Run identifier asserted with person and agent. */
  run?: string;
  /** Agent identifier asserted with person and run; no runtime refresh. */
  agent?: string;
  authorizeScope: AuthorizeScope;
};
export type AuthorizeSpaceApiResponse = /** status 200 Success */ Allowed;
export type AuthorizeSpaceApiArg = {
  /** Person asserted by a trusted workload; requires run and agent. */
  person?: string;
  /** Run identifier asserted with person and agent. */
  run?: string;
  /** Agent identifier asserted with person and run; no runtime refresh. */
  agent?: string;
  spaceCheck: SpaceCheck;
};
export type BootstrapPlatformAdminApiResponse = /** status 200 Success */ BootstrapResponse;
export type BootstrapPlatformAdminApiArg = {
  bootstrapRequest: BootstrapRequest;
};
export type CapabilityPreparationCleanupApiResponse = /** status 200 undefined */ string[];
export type CapabilityPreparationCleanupApiArg = {
  runtimeId: string;
};
export type CapabilityPreparationWorkerApiResponse = /** status 200 undefined */ WorkerBinding;
export type CapabilityPreparationWorkerApiArg = {
  runtimeId: string;
};
export type CapabilityPreparationContextApiResponse = /** status 200 undefined */ Work;
export type CapabilityPreparationContextApiArg = {
  id: string;
};
export type CapabilityPreparationCleanedApiResponse = unknown;
export type CapabilityPreparationCleanedApiArg = {
  id: string;
};
export type CapabilityPreparationConfirmApiResponse = unknown;
export type CapabilityPreparationConfirmApiArg = {
  id: string;
  resultConfirmation: ResultConfirmation;
};
export type CapabilityPreparationContentApiResponse = /** status 200 undefined */ string;
export type CapabilityPreparationContentApiArg = {
  id: string;
};
export type CapabilityPreparationTextAdmissionApiResponse = /** status 200 undefined */ InferenceAdmission;
export type CapabilityPreparationTextAdmissionApiArg = {
  id: string;
};
export type DeletionStatusApiResponse = /** status 200 undefined */ Receipt;
export type DeletionStatusApiArg = {
  operationId: string;
};
export type CleanupApiResponse = /** status 200 undefined */ Cleanup[];
export type CleanupApiArg = void;
export type CleanedApiResponse = unknown;
export type CleanedApiArg = {
  cleaned: Cleaned;
};
export type RetrievalWorkApiResponse = /** status 200 undefined */ RetrievalWork;
export type RetrievalWorkApiArg = {
  id: string;
  operationId: string;
};
export type ConfirmRetrievableApiResponse = unknown;
export type ConfirmRetrievableApiArg = {
  id: string;
  retrievalConfirmation: RetrievalConfirmation;
};
export type AbandonRetrievalApiResponse = unknown;
export type AbandonRetrievalApiArg = {
  id: string;
  retrievalAbandon: RetrievalAbandon;
};
export type RetiredCorporaApiResponse = /** status 200 undefined */ RetiredCorpus[];
export type RetiredCorporaApiArg = void;
export type RetiredCorpusProgressApiResponse = unknown;
export type RetiredCorpusProgressApiArg = {
  retiredCorpusProgress: RetiredCorpusProgress;
};
export type VectorReindexProgressApiResponse = /** status 200 undefined */ boolean;
export type VectorReindexProgressApiArg = {
  id: string;
  reindexProgress: ReindexProgress;
};
export type VectorReindexWorkApiResponse = /** status 200 undefined */ VectorReindexWork | null;
export type VectorReindexWorkApiArg = {
  id: string;
  claimVectorReindex: ClaimVectorReindex;
};
export type AbandonApiResponse = /** status 200 undefined */ Summary;
export type AbandonApiArg = {
  id: string;
  failure: Failure;
};
export type ClaimApiResponse = /** status 200 undefined */ Descriptor;
export type ClaimApiArg = {
  id: string;
  claim: Claim;
};
export type CommitApiResponse = /** status 200 undefined */ Summary;
export type CommitApiArg = {
  id: string;
  commit: Commit;
};
export type OriginalApiResponse = /** status 200 undefined */ string;
export type OriginalApiArg = {
  id: string;
  generation: string;
};
export type VectorsApiResponse = unknown;
export type VectorsApiArg = {
  id: string;
  vectorPlan: VectorPlan;
};
export type WorkApiResponse = /** status 200 undefined */ Work;
export type WorkApiArg = {
  id: string;
};
export type WritesApiResponse = unknown;
export type WritesApiArg = {
  id: string;
  writeReceipt: WriteReceipt;
};
export type ReceiptApiResponse = /** status 200 undefined */ UploadReceipt;
export type ReceiptApiArg = {
  /** The upload's `Idempotency-Key` */
  id: string;
};
export type AcknowledgeApiResponse = unknown;
export type AcknowledgeApiArg = {
  /** The upload's `Idempotency-Key` */
  id: string;
};
export type DeleteDocumentApiResponse = /** status 200 undefined */ Receipt | /** status 202 undefined */ Receipt;
export type DeleteDocumentApiArg = {
  id: string;
  /** Request immediate purge for an eligible resource as a platform administrator. */
  immediate?: boolean;
};
export type RenameDocumentApiResponse = unknown;
export type RenameDocumentApiArg = {
  id: string;
  documentRename: DocumentRename;
};
export type ContentApiResponse = /** status 200 undefined */ string;
export type ContentApiArg = {
  id: string;
};
export type MoveDocumentApiResponse = unknown;
export type MoveDocumentApiArg = {
  id: string;
  documentFolder: DocumentFolder;
};
export type PreviewApiResponse = /** status 200 undefined */ MetadataPreview | /** status 206 undefined */ string;
export type PreviewApiArg = {
  id: string;
  /** native, raw, metadata, or a relative path from the published manifest. */
  artifact?: string;
  /** Required for a conversation attachment; ownership is checked server-side. */
  sessionId?: string;
};
export type HistoryApiResponse = /** status 200 undefined */ Summary[];
export type HistoryApiArg = {
  id: string;
  /** Cursor: `id` of the last attempt read. */
  before?: string | null;
};
export type StartApiResponse = /** status 200 undefined */ Summary;
export type StartApiArg = {
  /** Stored document */
  id: string;
  /** Caller-chosen request UUID; replaying it is safe */
  "Idempotency-Key": string;
  start: Start;
};
export type SetRetrievableApiResponse = /** status 200 undefined */ Document;
export type SetRetrievableApiArg = {
  id: string;
  setRetrievable: SetRetrievable;
};
export type VersionsApiResponse = /** status 200 undefined */ DocumentVersion[];
export type VersionsApiArg = {
  id: string;
};
export type AddVersionApiResponse = /** status 200 Replay of a stored request key */
  | UploadReceipt
  | /** status 201 Stored */ UploadReceipt;
export type AddVersionApiArg = {
  id: string;
  /** Caller-chosen request UUID; replaying it is safe */
  "Idempotency-Key": string;
  fileUpload: FileUpload;
};
export type CopyVersionApiResponse = /** status 200 Replay of a stored request key */
  | UploadReceipt
  | /** status 201 Stored */ UploadReceipt;
export type CopyVersionApiArg = {
  id: string;
  /** Caller-chosen request UUID; replaying it is safe */
  "Idempotency-Key": string;
  newVersion: NewVersion;
};
export type VersionContentApiResponse = /** status 200 undefined */ string;
export type VersionContentApiArg = {
  id: string;
  versionId: string;
};
export type CreateFolderApiResponse = /** status 201 Success */ Folder;
export type CreateFolderApiArg = {
  createFolder: CreateFolder;
};
export type DeleteFolderApiResponse = /** status 200 Already purged */
  | Receipt
  | /** status 202 Retired; physical cleanup is asynchronous */ Receipt;
export type DeleteFolderApiArg = {
  id: string;
  /** Refuse retirement if any live child folder remains; live documents and pending uploads always prevent retirement */
  emptyOnly?: boolean;
};
export type RenameFolderApiResponse = unknown;
export type RenameFolderApiArg = {
  id: string;
  rename: Rename;
};
export type UploadApiResponse = /** status 200 Replay of a stored request key; the receipt is its last attempt's */
  | UploadReceipt
  | /** status 201 Stored */ UploadReceipt;
export type UploadApiArg = {
  /** Destination folder */
  id: string;
  /** Caller-chosen request UUID; replaying it is safe */
  "Idempotency-Key": string;
  /** Request key of a failed upload of the same file to the same folder */
  retryOf?: string;
  /** Processing profile; omit to store only */
  profile?: Profile;
  fileUpload: FileUpload;
};
export type CopyDocumentApiResponse =
  /** status 200 Replay of a stored request key; the receipt is its last attempt's */
    | UploadReceipt
    | /** status 201 Copied */ UploadReceipt;
export type CopyDocumentApiArg = {
  /** Destination folder */
  id: string;
  /** Caller-chosen request UUID; replaying it is safe */
  "Idempotency-Key": string;
  documentCopy: DocumentCopy;
};
export type PreflightApiResponse = /** status 200 undefined */ PreflightResult;
export type PreflightApiArg = {
  /** Destination folder */
  id: string;
  preflight: Preflight;
};
export type MoveFolderApiResponse = unknown;
export type MoveFolderApiArg = {
  id: string;
  folderParent: FolderParent;
};
export type FrontendConfigApiResponse = /** status 200 undefined */ FrontendConfig;
export type FrontendConfigApiArg = void;
export type AcceptTermsApiResponse = unknown;
export type AcceptTermsApiArg = {
  termsRequest: TermsRequest;
};
export type HealthApiResponse = /** status 200 undefined */ Health;
export type HealthApiArg = void;
export type ImportBlueprintApiResponse = /** status 200 Success */ Report;
export type ImportBlueprintApiArg = {
  provisioningUpload: ProvisioningUpload;
};
export type AdmitTraceTurnApiResponse = /** status 200 undefined */ TraceAdmission | null;
export type AdmitTraceTurnApiArg = {
  runtimeId: string;
  traceAdmissionRequest: TraceAdmissionRequest;
};
export type ClaimTraceStorageCleanupApiResponse = /** status 200 undefined */ TraceStorageCleanup | null;
export type ClaimTraceStorageCleanupApiArg = {
  runtimeId: string;
};
export type AcknowledgeTraceStorageCleanupApiResponse = unknown;
export type AcknowledgeTraceStorageCleanupApiArg = {
  runtimeId: string;
  workId: string;
  traceStorageCleanupResult: TraceStorageCleanupResult;
};
export type GetTraceOwnerHiddenSessionsApiResponse = /** status 200 undefined */ string[];
export type GetTraceOwnerHiddenSessionsApiArg = {
  runtimeId: string;
  traceOwnerVisibilityRequest: TraceOwnerVisibilityRequest;
};
export type ReconcileTraceAdmissionApiResponse = unknown;
export type ReconcileTraceAdmissionApiArg = {
  runtimeId: string;
  segmentId: string;
  traceAdmissionReconciliation: TraceAdmissionReconciliation;
};
export type FinalizeTraceTurnApiResponse = unknown;
export type FinalizeTraceTurnApiArg = {
  runtimeId: string;
  captureId: string;
  traceFinalization: TraceFinalization;
};
export type SettleIncrementalTraceStorageApiResponse = unknown;
export type SettleIncrementalTraceStorageApiArg = {
  runtimeId: string;
  captureId: string;
  publicationId: string;
  traceStoragePublication: TraceStoragePublication;
};
export type ReserveTraceStorageApiResponse = /** status 200 undefined */ TraceStorageReservationState;
export type ReserveTraceStorageApiArg = {
  runtimeId: string;
  captureId: string;
  traceStorageReservation: TraceStorageReservation;
};
export type PublishApiResponse = unknown;
export type PublishApiArg = {
  publishDefinitions: PublishDefinitions;
};
export type ContextApiResponse = /** status 200 undefined */ KnowledgeBaseRun;
export type ContextApiArg = {
  id: string;
};
export type ClaimKnowledgeBaseRunApiResponse = /** status 200 undefined */ KnowledgeBaseRun;
export type ClaimKnowledgeBaseRunApiArg = {
  id: string;
};
export type CompleteApiResponse = unknown;
export type CompleteApiArg = {
  id: string;
  completeRun: CompleteRun;
};
export type CatalogueApiResponse = /** status 200 undefined */ Catalogue;
export type CatalogueApiArg = {
  id: string;
  cursor?: string;
  limit?: number;
};
export type UploadKnowledgeBaseDocumentApiResponse = /** status 200 undefined */
  | KnowledgeBaseDocumentReceipt
  | /** status 202 undefined */ KnowledgeBaseDocumentReceipt;
export type UploadKnowledgeBaseDocumentApiArg = {
  id: string;
  "Idempotency-Key": string;
  sourceKey: string;
  sourceVersion: string;
  fileUpload: FileUpload;
};
export type RetractApiResponse = unknown;
export type RetractApiArg = {
  id: string;
  sourceKey: string;
};
export type OutcomeApiResponse = /** status 200 undefined */ KnowledgeBaseDocumentReceipt;
export type OutcomeApiArg = {
  id: string;
  task: string;
};
export type BindingApiResponse = /** status 200 undefined */ KnowledgeBaseWorkerBinding;
export type BindingApiArg = {
  runtimeId: string;
  definitionId: string;
};
export type UpdateKnowledgeBaseApiResponse = /** status 200 undefined */ KnowledgeBaseInstance;
export type UpdateKnowledgeBaseApiArg = {
  id: string;
  updateInstance: UpdateInstance;
};
export type KnowledgeBaseRunsApiResponse = /** status 200 undefined */ KnowledgeBaseRun[];
export type KnowledgeBaseRunsApiArg = {
  id: string;
};
export type StartKnowledgeBaseRunApiResponse = /** status 202 undefined */ KnowledgeBaseRun;
export type StartKnowledgeBaseRunApiArg = {
  id: string;
  startRun: StartRun;
};
export type McpOauthCallbackApiResponse = unknown;
export type McpOauthCallbackApiArg = {
  /** One-use browser-bound callback state */
  state: string;
  code?: string;
  iss?: string;
  /** Provider error code; ignored and never reflected */
  error?: string;
  /** Ignored; never reflected */
  errorDescription?: string;
  /** Ignored; never followed or reflected */
  errorUri?: string;
};
export type McpOauthCredentialApiResponse = /** status 200 undefined */ CredentialReply;
export type McpOauthCredentialApiArg = {
  connectionId: string;
  person: string;
  run: string;
  agent: string;
  credentialRequest: CredentialRequest;
};
export type MeApiResponse = /** status 200 Success */ Me;
export type MeApiArg = void;
export type AccessEventsApiResponse = /** status 200 Permission refresh hints for the signed-in person */ string;
export type AccessEventsApiArg = void;
export type MarketplaceProposalSpacesApiResponse = /** status 200 undefined */ ProposalSpacePage;
export type MarketplaceProposalSpacesApiArg = {
  after?: string;
};
export type MarketplacesApiResponse = /** status 200 undefined */ MarketplacePage;
export type MarketplacesApiArg = {
  after?: string;
};
export type OnboardingStatusApiResponse = /** status 200 undefined */ OnboardingStatus;
export type OnboardingStatusApiArg = void;
export type ApplySsoAssignmentApiResponse = /** status 200 undefined */ SsoAssignment;
export type ApplySsoAssignmentApiArg = void;
export type CreatePersonalSpaceApiResponse = /** status 200 Existing personal space */
  | Space
  | /** status 201 Created personal space */ Space;
export type CreatePersonalSpaceApiArg = {
  createPersonalSpace: CreatePersonalSpace;
};
export type MySpacesApiResponse = /** status 200 Success */ MySpace[];
export type MySpacesApiArg = void;
export type ActiveNoticesApiResponse = /** status 200 undefined */ NoticePage;
export type ActiveNoticesApiArg = {
  /** Omit for platform notices only. */
  organizationId?: string;
  after?: string;
};
export type CreateNoticeApiResponse = /** status 201 undefined */ Notice;
export type CreateNoticeApiArg = {
  /** Omit for platform notices only. */
  organizationId?: string;
  after?: string;
  noticeWrite: NoticeWrite;
};
export type ManageNoticesApiResponse = /** status 200 undefined */ NoticePage;
export type ManageNoticesApiArg = {
  /** Omit for platform notices only. */
  organizationId?: string;
  after?: string;
};
export type UpdateNoticeApiResponse = /** status 200 undefined */ Notice;
export type UpdateNoticeApiArg = {
  id: string;
  noticeWrite: NoticeWrite;
};
export type DeleteNoticeApiResponse = unknown;
export type DeleteNoticeApiArg = {
  id: string;
};
export type AcknowledgeNoticeApiResponse = unknown;
export type AcknowledgeNoticeApiArg = {
  id: string;
};
export type OrganizationAgentsApiResponse = /** status 200 undefined */ AgentEnablement[];
export type OrganizationAgentsApiArg = {
  organizationId: string;
};
export type OrganizationApplicationsApiResponse = /** status 200 undefined */ Application[];
export type OrganizationApplicationsApiArg = {
  organizationId: string;
};
export type CreateApplicationApiResponse = /** status 201 undefined */ Application;
export type CreateApplicationApiArg = {
  organizationId: string;
  createApplication: CreateApplication;
};
export type UpdateApplicationApiResponse = /** status 200 undefined */ Application;
export type UpdateApplicationApiArg = {
  organizationId: string;
  applicationId: string;
  updateApplication: UpdateApplication;
};
export type OrganizationCapabilitiesApiResponse = /** status 200 undefined */ CapabilityInventory[];
export type OrganizationCapabilitiesApiArg = {
  organizationId: string;
};
export type RefreshOrganizationCapabilitiesApiResponse = unknown;
export type RefreshOrganizationCapabilitiesApiArg = {
  organizationId: string;
  sourceId: string;
};
export type SetOrganizationCapabilityAutoAddApiResponse = unknown;
export type SetOrganizationCapabilityAutoAddApiArg = {
  organizationId: string;
  sourceId: string;
  capabilityId: string;
  setCapabilityAutoAdd: SetCapabilityAutoAdd;
};
export type OrganizationCapabilityRevokeImpactApiResponse =
  /** status 200 Instances usable now that disabling this offer would stop */ AffectedAgentInstance[];
export type OrganizationCapabilityRevokeImpactApiArg = {
  organizationId: string;
  sourceId: string;
  capabilityId: string;
};
export type ListConversationTracesApiResponse = /** status 200 undefined */ ConversationTraceCatalog;
export type ListConversationTracesApiArg = {
  organizationId: string;
  failedOnly?: boolean;
  technicalFailuresOnly?: boolean;
  completedOnly?: boolean;
  outcomes?: string[];
  includeContentPolicyBlocked?: boolean;
  teamIds?: string[];
  personalSpaces?: boolean;
  userId?: string;
  consent?: TraceConsentFilter;
  query?: string;
  queryOutcomes?: string[];
  queryContentPolicyBlocked?: boolean;
  since?: string;
  until?: string;
  sort?: TraceCatalogSort;
  direction?: string;
  limit?: number;
  cursor?: string;
  includeTotal?: boolean;
  selectionOnly?: boolean;
};
export type FlushConversationTraceCapturesApiResponse = /** status 200 undefined */ DeleteConversationTracesResult;
export type FlushConversationTraceCapturesApiArg = {
  organizationId: string;
};
export type DeleteConversationTracesApiResponse = /** status 200 undefined */ DeleteConversationTracesResult;
export type DeleteConversationTracesApiArg = {
  organizationId: string;
  deleteConversationTracesRequest: DeleteConversationTracesRequest;
};
export type ExportConversationTracesApiResponse = /** status 200 undefined */ string;
export type ExportConversationTracesApiArg = {
  organizationId: string;
  exportConversationTracesRequest: ExportConversationTracesRequest;
};
export type GetConversationTraceSettingsApiResponse = /** status 200 undefined */ ConversationTraceSettings;
export type GetConversationTraceSettingsApiArg = {
  organizationId: string;
};
export type SetConversationTraceSettingsApiResponse = /** status 200 undefined */ ConversationTraceSettings;
export type SetConversationTraceSettingsApiArg = {
  organizationId: string;
  conversationTraceSettingsUpdate: ConversationTraceSettingsUpdate;
};
export type ListConversationTraceTeamsApiResponse = /** status 200 undefined */ TraceTeamOption[];
export type ListConversationTraceTeamsApiArg = {
  organizationId: string;
};
export type GetConversationTraceApiResponse = /** status 200 undefined */ ConversationTraceDetail;
export type GetConversationTraceApiArg = {
  organizationId: string;
  sessionId: string;
  limit?: number;
  cursor?: string;
};
export type RecordTraceConsentApiResponse = /** status 200 undefined */ TraceConsentState;
export type RecordTraceConsentApiArg = {
  organizationId: string;
  sessionId: string;
  manualTraceConsentRequest: ManualTraceConsentRequest;
};
export type ListConversationTraceFailuresApiResponse = /** status 200 undefined */ TraceCatalogTurnFailure[];
export type ListConversationTraceFailuresApiArg = {
  organizationId: string;
  sessionId: string;
};
export type GetConversationTraceHistoryApiResponse = /** status 200 undefined */ TraceHistoryTranscript;
export type GetConversationTraceHistoryApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
  afterRank?: number;
  limit?: number;
};
export type ListConversationTraceHttpAttemptsApiResponse = /** status 200 undefined */ TraceHttpAttempt[];
export type ListConversationTraceHttpAttemptsApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
};
export type GetConversationTraceHttpEvidenceApiResponse = /** status 200 undefined */ TraceHttpEvidence;
export type GetConversationTraceHttpEvidenceApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
  ref: string;
  requestOffset?: number;
  responseOffset?: number;
};
export type GetConversationTraceMaskedEvidenceApiResponse = /** status 200 undefined */ TraceMaskedEvidence;
export type GetConversationTraceMaskedEvidenceApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
  kind: TraceMaskedKind;
  ref?: string;
  index?: number;
  afterRank?: number;
  batch?: boolean;
};
export type ListConversationTraceModelCallsApiResponse = /** status 200 undefined */ TraceModelCall[];
export type ListConversationTraceModelCallsApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
};
export type GetConversationTraceModelEvidenceApiResponse = /** status 200 undefined */ TraceModelEvidence;
export type GetConversationTraceModelEvidenceApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
  ref: string;
};
export type ListConversationTraceSpansApiResponse = /** status 200 undefined */ OtlpTraceSpan[];
export type ListConversationTraceSpansApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
};
export type GetConversationTraceSseFramePageApiResponse = /** status 200 undefined */ TraceSseFramePage;
export type GetConversationTraceSseFramePageApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
  ref: string;
  page: number;
};
export type GetConversationTraceSseHeadersApiResponse = /** status 200 undefined */ TraceSseHeaders;
export type GetConversationTraceSseHeadersApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
  ref: string;
};
export type GetConversationTraceSseIndexPageApiResponse = /** status 200 undefined */ TraceSseFrameIndexPage;
export type GetConversationTraceSseIndexPageApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
  ref: string;
  page: number;
};
export type ListConversationTraceSseSegmentsApiResponse = /** status 200 undefined */ TraceSseSegment[];
export type ListConversationTraceSseSegmentsApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
};
export type GetConversationTraceSseFrameApiResponse = /** status 200 undefined */ TraceSseFrame;
export type GetConversationTraceSseFrameApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
  ref: string;
  index: number;
};
export type ListConversationTraceToolCallsApiResponse = /** status 200 undefined */ TraceToolCall[];
export type ListConversationTraceToolCallsApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
};
export type GetConversationTraceToolEvidenceApiResponse = /** status 200 undefined */ TraceToolEvidence;
export type GetConversationTraceToolEvidenceApiArg = {
  organizationId: string;
  sessionId: string;
  exchangeId: string;
  ref: string;
};
export type OrganizationKnowledgeBaseServicesApiResponse = /** status 200 undefined */ KnowledgeBaseService[];
export type OrganizationKnowledgeBaseServicesApiArg = {
  organizationId: string;
};
export type RegisterKnowledgeBaseServiceApiResponse = /** status 201 undefined */ KnowledgeBaseService;
export type RegisterKnowledgeBaseServiceApiArg = {
  organizationId: string;
  registerKnowledgeBaseService: RegisterKnowledgeBaseService;
};
export type UpdateKnowledgeBaseServiceApiResponse = /** status 200 undefined */ KnowledgeBaseService;
export type UpdateKnowledgeBaseServiceApiArg = {
  organizationId: string;
  runtimeId: string;
  updateKnowledgeBaseService: UpdateKnowledgeBaseService;
};
export type OrganizationModelPolicyApiResponse = /** status 200 undefined */ OrganizationModelPolicy;
export type OrganizationModelPolicyApiArg = {
  organizationId: string;
};
export type ReplaceOrganizationModelPolicyApiResponse = /** status 200 undefined */ OrganizationModelPolicy;
export type ReplaceOrganizationModelPolicyApiArg = {
  organizationId: string;
  replaceModelPolicy: ReplaceModelPolicy;
};
export type CreateModelCatalogApiResponse = /** status 201 undefined */ string;
export type CreateModelCatalogApiArg = {
  organizationId: string;
  createModelCatalog: CreateModelCatalogWrite;
};
export type UpdateModelCatalogApiResponse = unknown;
export type UpdateModelCatalogApiArg = {
  organizationId: string;
  sourceId: string;
  updateModelCatalog: UpdateModelCatalogWrite;
};
export type DeleteModelCatalogApiResponse = unknown;
export type DeleteModelCatalogApiArg = {
  organizationId: string;
  sourceId: string;
};
export type ReplaceModelComplementsApiResponse = /** status 200 undefined */ ModelMetadata;
export type ReplaceModelComplementsApiArg = {
  organizationId: string;
  sourceId: string;
  replaceModelComplements: ReplaceModelComplements;
};
export type RefreshModelSourceApiResponse = unknown;
export type RefreshModelSourceApiArg = {
  organizationId: string;
  sourceId: string;
};
export type OrganizationModelsApiResponse = /** status 200 undefined */ OrganizationModelInventory;
export type OrganizationModelsApiArg = {
  organizationId: string;
};
export type AdmitReasoningProbeApiResponse = /** status 200 undefined */ ReasoningProbeAdmission;
export type AdmitReasoningProbeApiArg = {
  organizationId: string;
  person: string;
  run: string;
  agent: string;
  reasoningProbeRequest: ReasoningProbeRequest;
};
export type ReadResourceActivationApiResponse = /** status 200 undefined */ ResourceActivation;
export type ReadResourceActivationApiArg = {
  organizationId: string;
  kind: ResourceKind;
  sourceId: string;
  resourceId: string;
};
export type ReplaceResourceActivationApiResponse = /** status 200 undefined */ ResourceActivation;
export type ReplaceResourceActivationApiArg = {
  organizationId: string;
  replaceResourceActivation: ReplaceResourceActivation;
};
export type ListActivationTeamsApiResponse = /** status 200 undefined */ ActivationTeams;
export type ListActivationTeamsApiArg = {
  organizationId: string;
  after?: string;
  name?: string;
};
export type ListResourceActivationsApiResponse = /** status 200 undefined */ ResourceActivations;
export type ListResourceActivationsApiArg = {
  organizationId: string;
  after?: string;
};
export type OrganizationResourcesApiResponse = /** status 200 undefined */ ResourceDirectoryPage;
export type OrganizationResourcesApiArg = {
  organizationId: string;
  search?: string;
  page?: number;
  kind?: DiscoverableResourceKind;
};
export type OrganizationSupervisionApiResponse = /** status 200 undefined */ OrganizationSupervision;
export type OrganizationSupervisionApiArg = {
  organizationId: string;
  /** Exclusive team UUID cursor; does not filter organization totals */
  after?: string;
};
export type TeamSupervisionApiResponse = /** status 200 undefined */ TeamSupervisionDetail;
export type TeamSupervisionApiArg = {
  organizationId: string;
  teamId: string;
};
export type OrganizationTeamsApiResponse = /** status 200 undefined */ TeamDirectoryPage;
export type OrganizationTeamsApiArg = {
  organizationId: string;
  search?: string;
  page?: number;
};
export type VectorReindexStatusApiResponse = /** status 200 undefined */ VectorReindex | null;
export type VectorReindexStatusApiArg = {
  organizationId: string;
};
export type StartVectorReindexApiResponse = /** status 200 undefined */ VectorReindex;
export type StartVectorReindexApiArg = {
  organizationId: string;
  startVectorReindex: StartVectorReindex;
};
export type PowerpointUploadReceiptApiResponse = /** status 200 undefined */ PowerPointFile;
export type PowerpointUploadReceiptApiArg = {
  requestKey: string;
};
export type ConfirmSessionForkApiResponse = unknown;
export type ConfirmSessionForkApiArg = {
  sessionId: string;
  forkConfirmation: ForkConfirmation;
};
export type CopySessionForkFileApiResponse = /** status 200 undefined */ ForkFile;
export type CopySessionForkFileApiArg = {
  sessionId: string;
  forkFileRequest: ForkFileRequest;
};
export type SessionForkContextApiResponse = /** status 200 undefined */ ForkWork;
export type SessionForkContextApiArg = {
  sessionId: string;
  attemptId: string;
  includeDelegations?: boolean;
};
export type CreateSpaceApiResponse = /** status 201 Success */ Space;
export type CreateSpaceApiArg = {
  createSpace: CreateSpace;
};
export type DeleteSpaceApiResponse = /** status 200 Already completed */
  | Receipt
  | /** status 202 Durably accepted */ Receipt;
export type DeleteSpaceApiArg = {
  id: string;
  /** Request immediate purge for an eligible resource as a platform administrator. */
  immediate?: boolean;
};
export type UpdateTeamParametersApiResponse = /** status 200 undefined */ Space;
export type UpdateTeamParametersApiArg = {
  id: string;
  teamParameters: TeamParameters;
};
export type GetTeamAvatarApiResponse = /** status 200 undefined */ string;
export type GetTeamAvatarApiArg = {
  id: string;
};
export type PutTeamAvatarApiResponse = unknown;
export type PutTeamAvatarApiArg = {
  id: string;
  fileUpload: FileUpload;
};
export type DeleteTeamAvatarApiResponse = unknown;
export type DeleteTeamAvatarApiArg = {
  id: string;
};
export type TeamConversationRetentionApiResponse = /** status 200 undefined */ ConversationRetention;
export type TeamConversationRetentionApiArg = {
  id: string;
};
export type ReplaceTeamConversationRetentionApiResponse = /** status 200 undefined */ ConversationRetention;
export type ReplaceTeamConversationRetentionApiArg = {
  id: string;
  replaceConversationRetention: ReplaceConversationRetention;
};
export type ProjectDeletionStatusApiResponse = /** status 200 undefined */ Receipt;
export type ProjectDeletionStatusApiArg = {
  id: string;
};
export type TeamMetadataApiResponse = /** status 200 undefined */ DiscoverableTeam;
export type TeamMetadataApiArg = {
  id: string;
};
export type TeamDocumentActivityApiResponse = /** status 200 undefined */ DocumentActivityPage;
export type TeamDocumentActivityApiArg = {
  id: string;
  kind?: ActivityKind;
  status?: ActivityStatus;
  /** Opaque keyset cursor, never an offset. Keep `until` and filters when paging. */
  before?: string;
  /** Fixed upper creation bound. Polling updates outcomes without new rows pushing
    a terminal outcome off the page. Omit to start a new view including newer work. */
  until?: string;
};
export type ReceiptsApiResponse = /** status 200 undefined */ UploadReceipt[];
export type ReceiptsApiArg = {
  id: string;
  /** Cursor: `created_at` of the last receipt read; requires `before_key` */
  before?: string;
  /** Cursor: `request_key` of the last receipt read */
  beforeKey?: string;
  /** 1..200, default 50 */
  limit?: number;
};
export type EntriesApiResponse = /** status 200 undefined */ Directory;
export type EntriesApiArg = {
  id: string;
  parentId?: string;
  /** Literal case-insensitive substring; at most 255 characters. */
  search?: string;
  /** Search source documents across the space; requires a nonempty search and no parent_id. Defaults to false. */
  searchAllDocuments?: boolean;
  order?: EntryOrder;
  offset?: number;
  limit?: number;
};
export type JoinTeamApiResponse = unknown;
export type JoinTeamApiArg = {
  id: string;
};
export type TeamJoinLinkApiResponse = /** status 200 undefined */ TeamJoinLink | null;
export type TeamJoinLinkApiArg = {
  id: string;
};
export type CreateTeamJoinLinkApiResponse = /** status 200 undefined */ TeamJoinLink;
export type CreateTeamJoinLinkApiArg = {
  id: string;
};
export type RevokeTeamJoinLinkApiResponse = unknown;
export type RevokeTeamJoinLinkApiArg = {
  id: string;
};
export type SpaceMemberCandidatesApiResponse = /** status 200 undefined */ SpaceMembers;
export type SpaceMemberCandidatesApiArg = {
  id: string;
  after?: string;
  search?: string;
};
export type SpaceMembersApiResponse = /** status 200 undefined */ SpaceMembers;
export type SpaceMembersApiArg = {
  id: string;
  after?: string;
  search?: string;
};
export type RemoveSpaceMemberApiResponse = unknown;
export type RemoveSpaceMemberApiArg = {
  id: string;
  user: string;
};
export type TeamProjectsApiResponse = /** status 200 undefined */ ProjectCard[];
export type TeamProjectsApiArg = {
  id: string;
};
export type GrantApiResponse = unknown;
export type GrantApiArg = {
  id: string;
  role: Role;
  user: string;
};
export type RevokeApiResponse = unknown;
export type RevokeApiArg = {
  id: string;
  role: Role;
  user: string;
};
export type SummaryApiResponse = /** status 200 undefined */ StorageSummary;
export type SummaryApiArg = {
  id: string;
};
export type MarketplaceEntriesApiResponse = /** status 200 undefined */ MarketplaceEntryPage;
export type MarketplaceEntriesApiArg = {
  marketplaceSpaceId: string;
  after?: string;
  kind?: MarketplaceKind;
  sort?: CatalogueSort;
  limit?: number;
  afterUsageCount?: number;
};
export type MarketplaceEntryApiResponse = /** status 200 undefined */ MarketplaceEntryDetail;
export type MarketplaceEntryApiArg = {
  marketplaceSpaceId: string;
  entryId: string;
};
export type InstallMarketplaceEntryApiResponse = /** status 200 undefined */ InstallationReceipt;
export type InstallMarketplaceEntryApiArg = {
  marketplaceSpaceId: string;
  entryId: string;
  "Idempotency-Key": string;
  installRequest: InstallRequest;
};
export type UseMarketplacePromptApiResponse = unknown;
export type UseMarketplacePromptApiArg = {
  marketplaceSpaceId: string;
  entryId: string;
  marketplacePromptUseRequest: MarketplacePromptUseRequest;
};
export type WithdrawMarketplaceEntryApiResponse = unknown;
export type WithdrawMarketplaceEntryApiArg = {
  marketplaceSpaceId: string;
  entryId: string;
  withdrawRequest: WithdrawRequest;
};
export type MarketplaceProposalsApiResponse = /** status 200 undefined */ ProposalPage;
export type MarketplaceProposalsApiArg = {
  marketplaceSpaceId: string;
  after?: string;
  kind?: MarketplaceKind;
  state?: ProposalState;
  proposingSpaceId?: string;
};
export type SubmitMarketplaceProposalApiResponse = /** status 200 undefined */ MarketplaceProposal;
export type SubmitMarketplaceProposalApiArg = {
  marketplaceSpaceId: string;
  "Idempotency-Key": string;
  submitProposalRequest: SubmitProposalRequest;
};
export type MarketplaceProposalApiResponse = /** status 200 undefined */ MarketplaceProposal;
export type MarketplaceProposalApiArg = {
  marketplaceSpaceId: string;
  proposalId: string;
};
export type CancelMarketplaceProposalApiResponse = /** status 200 undefined */ ProposalSummary;
export type CancelMarketplaceProposalApiArg = {
  marketplaceSpaceId: string;
  proposalId: string;
};
export type DecideMarketplaceProposalApiResponse = /** status 200 undefined */ ProposalSummary;
export type DecideMarketplaceProposalApiArg = {
  marketplaceSpaceId: string;
  proposalId: string;
  proposalDecisionRequest: ProposalDecisionRequest;
};
export type OrganizationHomeApiResponse = /** status 200 undefined */ HomeShowcase;
export type OrganizationHomeApiArg = {
  organizationId: string;
};
export type OrganizationHomeCandidatesApiResponse = /** status 200 undefined */ HomeAgentPage;
export type OrganizationHomeCandidatesApiArg = {
  organizationId: string;
  after?: string;
};
export type OrganizationHomeSettingsApiResponse = /** status 200 undefined */ OrganizationHomeSettings;
export type OrganizationHomeSettingsApiArg = {
  organizationId: string;
};
export type SetOrganizationHomeApiResponse = unknown;
export type SetOrganizationHomeApiArg = {
  organizationId: string;
  setOrganizationHomeRequest: SetOrganizationHomeRequest;
};
export type OrganizationHomeProjectsApiResponse = /** status 200 undefined */ ProjectProgress[];
export type OrganizationHomeProjectsApiArg = {
  organizationId: string;
};
export type InactiveSessionsApiResponse = /** status 200 undefined */ InactiveSessionPage;
export type InactiveSessionsApiArg = {
  organizationId: string;
  beforeUpdatedAt?: string;
  beforeSessionId?: string;
  limit?: number;
};
export type PersonalRetentionApiResponse = /** status 200 undefined */ PersonalRetention;
export type PersonalRetentionApiArg = {
  organizationId: string;
};
export type SetPersonalRetentionApiResponse = unknown;
export type SetPersonalRetentionApiArg = {
  organizationId: string;
  personalRetention: PersonalRetention;
};
export type GetCommonPromptSettingsApiResponse = /** status 200 undefined */ CommonPromptSettings;
export type GetCommonPromptSettingsApiArg = {
  organizationId: string;
};
export type PutCommonPromptSettingsApiResponse = unknown;
export type PutCommonPromptSettingsApiArg = {
  organizationId: string;
  setCommonPrompt: SetCommonPrompt;
};
export type GetAssistantSettingsApiResponse = /** status 200 undefined */ AssistantSettings;
export type GetAssistantSettingsApiArg = {
  organizationId: string;
  assistant: "creation-assistant" | "process-assistant";
};
export type ResetAssistantPromptApiResponse = unknown;
export type ResetAssistantPromptApiArg = {
  organizationId: string;
  assistant: "creation-assistant" | "process-assistant";
};
export type PatchAssistantSettingsApiResponse = unknown;
export type PatchAssistantSettingsApiArg = {
  organizationId: string;
  assistant: "creation-assistant" | "process-assistant";
  patchAssistantSettings: PatchAssistantSettings;
};
export type SsoSettingsApiResponse = /** status 200 undefined */ SsoSettings;
export type SsoSettingsApiArg = {
  organizationId: string;
};
export type SetSsoRuleApiResponse = unknown;
export type SetSsoRuleApiArg = {
  organizationId: string;
  setSsoRule: SetSsoRule;
};
export type SetSsoDiscoveryApiResponse = unknown;
export type SetSsoDiscoveryApiArg = {
  organizationId: string;
  setSsoDiscovery: SetSsoDiscovery;
};
export type ListAgentInstancesApiResponse = /** status 200 undefined */ AgentInstancePage;
export type ListAgentInstancesApiArg = {
  spaceId: string;
  /** Previous page cursor */
  after?: string;
};
export type CreateAgentInstanceApiResponse = /** status 201 undefined */ ManagedAgentInstanceSummary;
export type CreateAgentInstanceApiArg = {
  spaceId: string;
  createAgentInstanceRequest: CreateAgentInstanceRequest;
};
export type ListCallableAgentsApiResponse = /** status 200 undefined */ AgentProfile[];
export type ListCallableAgentsApiArg = {
  spaceId: string;
};
export type ListInheritedAgentInstancesApiResponse = /** status 200 undefined */ InheritedAgentInstances;
export type ListInheritedAgentInstancesApiArg = {
  spaceId: string;
};
export type ListTeamAgentCandidatesApiResponse = /** status 200 undefined */ InheritedAgentInstances;
export type ListTeamAgentCandidatesApiArg = {
  spaceId: string;
};
export type AddTeamAgentApiResponse = unknown;
export type AddTeamAgentApiArg = {
  spaceId: string;
  agentInstanceId: string;
};
export type RemoveTeamAgentApiResponse = unknown;
export type RemoveTeamAgentApiArg = {
  spaceId: string;
  agentInstanceId: string;
};
export type AgentProfilesApiResponse = /** status 200 undefined */ AgentProfile[];
export type AgentProfilesApiArg = {
  spaceId: string;
  person: string;
  run: string;
  agent: string;
  agentProfilesRequest: AgentProfilesRequest;
};
export type GetAgentInstanceApiResponse = /** status 200 undefined */ ManagedAgentInstanceSummary;
export type GetAgentInstanceApiArg = {
  spaceId: string;
  agentInstanceId: string;
};
export type DeleteAgentInstanceApiResponse = unknown;
export type DeleteAgentInstanceApiArg = {
  spaceId: string;
  agentInstanceId: string;
};
export type UpdateAgentInstanceApiResponse = /** status 200 undefined */ ManagedAgentInstanceSummary;
export type UpdateAgentInstanceApiArg = {
  spaceId: string;
  agentInstanceId: string;
  updateAgentInstanceRequest: UpdateAgentInstanceRequest;
};
export type AgentMemoryApiResponse = /** status 200 undefined */ AgentMemory;
export type AgentMemoryApiArg = {
  spaceId: string;
  agentInstanceId: string;
  /** Also return recent history */
  includeForgotten?: boolean;
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
};
export type RememberAgentMemoryNoteApiResponse = /** status 200 The same active note already exists */
  | AgentMemoryNote
  | /** status 201 An editor's note, active now */ AgentMemoryNote
  | /** status 202 Anyone else's note, waiting for an editor of the agent */ AgentMemoryProposal;
export type RememberAgentMemoryNoteApiArg = {
  spaceId: string;
  agentInstanceId: string;
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
  rememberAgentMemoryNoteRequest: RememberAgentMemoryNoteRequest;
};
export type DecideAgentMemoryProposalApiResponse =
  /** status 200 Decided, or already decided the same way */ AgentMemoryProposal;
export type DecideAgentMemoryProposalApiArg = {
  spaceId: string;
  agentInstanceId: string;
  proposalId: string;
  decideAgentMemoryProposalRequest: DecideAgentMemoryProposalRequest;
};
export type ForgetAgentMemoryNoteApiResponse =
  /** status 202 Anyone else's removal, waiting for an editor of the agent */ AgentMemoryProposal;
export type ForgetAgentMemoryNoteApiArg = {
  spaceId: string;
  agentInstanceId: string;
  noteId: string;
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
};
export type EditAgentMemoryNoteApiResponse =
  /** status 200 The replacing note, or the same note when its content is unchanged */
    | AgentMemoryNote
    | /** status 202 Anyone else's edit, waiting for an editor of the agent */ AgentMemoryProposal;
export type EditAgentMemoryNoteApiArg = {
  spaceId: string;
  agentInstanceId: string;
  noteId: string;
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
  rememberAgentMemoryNoteRequest: RememberAgentMemoryNoteRequest;
};
export type PrepareExecutionApiResponse = /** status 200 undefined */ ExecutionPreparation;
export type PrepareExecutionApiArg = {
  spaceId: string;
  agentInstanceId: string;
  /** Registered conversation to verify before routing. */
  sessionId?: string;
  /** Requested model source; supply together with model_upstream_id. */
  modelSourceId?: string;
  /** Requested upstream model; never an authorization. */
  modelUpstreamId?: string;
  /** Requested reasoning, exclusive with reasoning_effort. */
  reasoning?: boolean;
  /** Explicit effort for the selected offer, or none to disable reasoning. Exclusive with reasoning. An unsupported level is reported in model_error. */
  reasoningEffort?: RequestedReasoningEffort;
};
export type ResolveRuntimeApiResponse = /** status 200 undefined */ RuntimeBinding;
export type ResolveRuntimeApiArg = {
  spaceId: string;
  agentInstanceId: string;
  /** Canonical person; only a trusted delegated call may supply this assertion. */
  person?: string;
  /** Run identifier; required together with person and agent. */
  run?: string;
  /** Delegated agent instance UUID; must match agent_instance_id. */
  agent?: string;
  /** Registered conversation; checked before loading history. */
  conversation?: string;
  /** Requested source; never authority. */
  modelSourceId?: string;
  /** Requested model; supply with source. */
  modelUpstreamId?: string;
  /** Requested reasoning subject to policy. */
  reasoning?: boolean;
  /** Explicit effort supported by the admitted offer, or none to disable reasoning. Exclusive with reasoning; unsupported effort returns 409. */
  reasoningEffort?: RequestedReasoningEffort;
};
export type AdmitRuntimeApiResponse = /** status 200 undefined */ RuntimeBinding;
export type AdmitRuntimeApiArg = {
  spaceId: string;
  agentInstanceId: string;
  person: string;
  run: string;
  agent: string;
  conversation?: string;
  modelSourceId?: string;
  modelUpstreamId?: string;
  reasoning?: boolean;
  /** Explicit effort supported by the admitted offer, or none to disable reasoning. Exclusive with reasoning; unsupported effort returns 409. */
  reasoningEffort?: RequestedReasoningEffort;
  resume?: boolean;
  body: PromptUsesRequest | null;
};
export type TranscribeAgentAudioApiResponse = /** status 200 undefined */ DictationTranscript;
export type TranscribeAgentAudioApiArg = {
  spaceId: string;
  agentInstanceId: string;
  dictationUpload: DictationUpload;
};
export type SpaceAgentTemplatesApiResponse = /** status 200 undefined */ AgentTemplateSummary[];
export type SpaceAgentTemplatesApiArg = {
  spaceId: string;
};
export type DraftAgentApiResponse = /** status 200 undefined */ AgentDraftResult;
export type DraftAgentApiArg = {
  spaceId: string;
  templateId: string;
  agentDraftRequest: AgentDraftRequest;
};
export type AdmitAgentDraftApiResponse = /** status 200 undefined */ AgentDraftAdmission;
export type AdmitAgentDraftApiArg = {
  spaceId: string;
  templateId: string;
  person: string;
  run: string;
  agent: string;
};
export type SuggestStarterPromptsApiResponse = /** status 200 undefined */ StarterPromptsResult;
export type SuggestStarterPromptsApiArg = {
  spaceId: string;
  templateId: string;
  starterPromptsRequest: StarterPromptsRequest;
};
export type SpaceApplicationsApiResponse = /** status 200 undefined */ SpaceApplication[];
export type SpaceApplicationsApiArg = {
  spaceId: string;
};
export type SpaceCapabilityPoliciesApiResponse = /** status 200 undefined */ SpaceCapabilityPolicy[];
export type SpaceCapabilityPoliciesApiArg = {
  spaceId: string;
};
export type ReplaceSpaceCapabilityPolicyApiResponse = unknown;
export type ReplaceSpaceCapabilityPolicyApiArg = {
  spaceId: string;
  sourceId: string;
  replaceSpaceCapabilityPolicy: ReplaceSpaceCapabilityPolicy;
};
export type GetSpaceContextApiResponse = /** status 200 undefined */ SpaceContext;
export type GetSpaceContextApiArg = {
  spaceId: string;
};
export type PutSpaceContextApiResponse = unknown;
export type PutSpaceContextApiArg = {
  spaceId: string;
  setSpaceContext: SetSpaceContext;
};
export type GetSpaceContextChainApiResponse = /** status 200 undefined */ SpaceContextSection[];
export type GetSpaceContextChainApiArg = {
  spaceId: string;
};
export type AvailableKnowledgeBaseDefinitionsApiResponse =
  /** status 200 undefined */ AvailableKnowledgeBaseDefinition[];
export type AvailableKnowledgeBaseDefinitionsApiArg = {
  spaceId: string;
};
export type SpaceKnowledgeBasesApiResponse = /** status 200 undefined */ KnowledgeBaseInstance[];
export type SpaceKnowledgeBasesApiArg = {
  spaceId: string;
};
export type CreateKnowledgeBaseApiResponse = /** status 201 undefined */ KnowledgeBaseInstance;
export type CreateKnowledgeBaseApiArg = {
  spaceId: string;
  createInstance: CreateInstance;
};
export type MarketplaceInstallationApiResponse = /** status 200 undefined */ InstallationReceipt;
export type MarketplaceInstallationApiArg = {
  spaceId: string;
  installationId: string;
};
export type McpConnectionsApiResponse = /** status 200 undefined */ McpConnectionView[];
export type McpConnectionsApiArg = {
  spaceId: string;
};
export type CreateMcpConnectionApiResponse = /** status 201 undefined */ McpConnectionView;
export type CreateMcpConnectionApiArg = {
  spaceId: string;
  createMcpConnection: CreateMcpConnection;
};
export type UpdateMcpConnectionApiResponse = /** status 200 undefined */ McpConnectionView;
export type UpdateMcpConnectionApiArg = {
  spaceId: string;
  id: string;
  updateMcpConnection: UpdateMcpConnection;
};
export type PublishMcpConnectionApiResponse = /** status 200 undefined */ McpConnectionView;
export type PublishMcpConnectionApiArg = {
  spaceId: string;
  id: string;
  mcpPublication: McpPublication;
};
export type TestMcpConnectionApiResponse = /** status 200 undefined */ McpConnectionView;
export type TestMcpConnectionApiArg = {
  spaceId: string;
  id: string;
  mcpRevision: McpRevision;
};
export type McpCredentialsApiResponse = /** status 200 undefined */ McpCredentialReference[];
export type McpCredentialsApiArg = {
  spaceId: string;
};
export type ListMcpOauthConnectionsApiResponse = /** status 200 undefined */ McpOAuthConnection[];
export type ListMcpOauthConnectionsApiArg = {
  spaceId: string;
  agentInstanceId?: string;
};
export type StartMcpOauthConnectionApiResponse = /** status 200 undefined */ McpOAuthRedirect;
export type StartMcpOauthConnectionApiArg = {
  spaceId: string;
  connectionId: string;
  agentInstanceId?: string;
  mcpOAuthStart: McpOAuthStart;
};
export type DisconnectMcpOauthConnectionApiResponse = unknown;
export type DisconnectMcpOauthConnectionApiArg = {
  spaceId: string;
  connectionId: string;
  agentInstanceId?: string;
};
export type ReplaceSpaceModelPolicyApiResponse = unknown;
export type ReplaceSpaceModelPolicyApiArg = {
  spaceId: string;
  replaceSpaceModelPolicy: ReplaceSpaceModelPolicy;
};
export type SpaceModelsApiResponse = /** status 200 undefined */ SpaceModels;
export type SpaceModelsApiArg = {
  spaceId: string;
};
export type ResolvePowerpointTemplateApiResponse = /** status 200 undefined */ PowerPointResolution;
export type ResolvePowerpointTemplateApiArg = {
  spaceId: string;
  agentInstanceId?: string;
  runtimeId?: string;
};
export type UploadPowerpointTemplateApiResponse = /** status 200 undefined */ PowerPointFile;
export type UploadPowerpointTemplateApiArg = {
  spaceId: string;
  agentInstanceId?: string;
  runtimeId?: string;
  /** Only for a new draft instance */
  templateId?: string;
  /** Current own attachment; omit only if absent */
  expectedFileId?: string;
  "Idempotency-Key": string;
  fileUpload: FileUpload;
};
export type RemovePowerpointTemplateApiResponse = unknown;
export type RemovePowerpointTemplateApiArg = {
  spaceId: string;
  agentInstanceId?: string;
  runtimeId?: string;
  expectedFileId?: string;
};
export type RerunPowerpointTemplateApiResponse = unknown;
export type RerunPowerpointTemplateApiArg = {
  spaceId: string;
  runtimeId: string;
  powerPointChange: PowerPointChange;
};
export type GetPowerpointSettingsApiResponse = /** status 200 undefined */ PowerPointSettings;
export type GetPowerpointSettingsApiArg = {
  spaceId: string;
  runtimeId: string;
};
export type PutPowerpointSettingsApiResponse = unknown;
export type PutPowerpointSettingsApiArg = {
  spaceId: string;
  runtimeId: string;
  powerPointSettingsChange: PowerPointSettingsChange;
};
export type DownloadPowerpointTemplateApiResponse = /** status 200 undefined */ string;
export type DownloadPowerpointTemplateApiArg = {
  spaceId: string;
  fileId: string;
  agentInstanceId?: string;
  runtimeId?: string;
};
export type ProcessGetProjectApiResponse = /** status 200 undefined */ ProjectProcess;
export type ProcessGetProjectApiArg = {
  spaceId: string;
};
export type ProcessAssociateApiResponse = /** status 201 undefined */ ProjectProcess;
export type ProcessAssociateApiArg = {
  spaceId: string;
  associateProcessRequest: AssociateProcessRequest;
};
export type ProcessAssistantGetApiResponse = /** status 200 undefined */ ProcessAssistant;
export type ProcessAssistantGetApiArg = {
  spaceId: string;
  /** The team process; omitted in a project, or for a team process not created yet. */
  processId?: string;
};
export type ProcessAssistantCreateConversationApiResponse = /** status 200 undefined */
  | ProcessConversation
  | /** status 201 undefined */ ProcessConversation;
export type ProcessAssistantCreateConversationApiArg = {
  spaceId: string;
  createProcessConversationRequest: CreateProcessConversationRequest;
};
export type ProcessActApiResponse = /** status 200 undefined */ ProjectProcess;
export type ProcessActApiArg = {
  spaceId: string;
  processActionRequest: ProcessActionRequest;
};
export type ProcessOpenActivityPageApiResponse = /** status 200 undefined */ ProjectProcess;
export type ProcessOpenActivityPageApiArg = {
  spaceId: string;
  activityKey: string;
};
export type ProcessApplyApiResponse = /** status 200 undefined */ ProjectProcess;
export type ProcessApplyApiArg = {
  spaceId: string;
  applyProcessRequest: ApplyProcessRequest;
};
export type ProcessPreviewApplyApiResponse = /** status 200 undefined */ ProcessApplyPreview;
export type ProcessPreviewApplyApiArg = {
  spaceId: string;
};
export type ProcessAvailableApiResponse = /** status 200 undefined */ AvailableProcess[];
export type ProcessAvailableApiArg = {
  spaceId: string;
};
export type ProcessSaveProjectDraftApiResponse = /** status 200 undefined */ ProcessDraftSaved;
export type ProcessSaveProjectDraftApiArg = {
  spaceId: string;
  saveProcessDraftRequest: SaveProcessDraftRequest;
};
export type ProcessAssignRolesApiResponse = /** status 200 undefined */ ProjectProcess;
export type ProcessAssignRolesApiArg = {
  spaceId: string;
  assignProcessRolesRequest: AssignProcessRolesRequest;
};
export type ProcessListApiResponse = /** status 200 undefined */ ProcessSummary[];
export type ProcessListApiArg = {
  spaceId: string;
};
export type ProcessCreateApiResponse = /** status 201 undefined */ ProcessDetail;
export type ProcessCreateApiArg = {
  spaceId: string;
  createProcessRequest: CreateProcessRequest;
};
export type ProcessValidateApiResponse = /** status 200 undefined */ ProcessValidation;
export type ProcessValidateApiArg = {
  spaceId: string;
  validateProcessRequest: ValidateProcessRequest;
};
export type ProcessGetApiResponse = /** status 200 undefined */ ProcessDetail;
export type ProcessGetApiArg = {
  spaceId: string;
  processId: string;
};
export type ProcessArchiveApiResponse = unknown;
export type ProcessArchiveApiArg = {
  spaceId: string;
  processId: string;
};
export type ProcessSaveDraftApiResponse = /** status 200 undefined */ ProcessDraftSaved;
export type ProcessSaveDraftApiArg = {
  spaceId: string;
  processId: string;
  saveProcessDraftRequest: SaveProcessDraftRequest;
};
export type ProcessPublishApiResponse = /** status 200 undefined */ ProcessDetail;
export type ProcessPublishApiArg = {
  spaceId: string;
  processId: string;
  publishProcessRequest: PublishProcessRequest;
};
export type ListPromptCategoriesApiResponse = /** status 200 undefined */ PromptCategoryPage;
export type ListPromptCategoriesApiArg = {
  spaceId: string;
  after?: string;
};
export type CreatePromptCategoryApiResponse = /** status 201 undefined */ PromptCategory;
export type CreatePromptCategoryApiArg = {
  spaceId: string;
  promptCategoryRequest: PromptCategoryRequest;
};
export type DeletePromptCategoryApiResponse = unknown;
export type DeletePromptCategoryApiArg = {
  spaceId: string;
  categoryId: string;
};
export type RenamePromptCategoryApiResponse = /** status 200 undefined */ PromptCategory;
export type RenamePromptCategoryApiArg = {
  spaceId: string;
  categoryId: string;
  promptCategoryRequest: PromptCategoryRequest;
};
export type ListPromptsApiResponse = /** status 200 undefined */ PromptPage;
export type ListPromptsApiArg = {
  spaceId: string;
  /** Exclusive logical_name cursor from next_cursor. Omit for the first page; at most 100 entries per page. */
  after?: string;
};
export type CreatePromptApiResponse = /** status 201 undefined */ Prompt;
export type CreatePromptApiArg = {
  spaceId: string;
  createPromptRequest: CreatePromptRequest;
};
export type GetPromptApiResponse = /** status 200 undefined */ Prompt;
export type GetPromptApiArg = {
  spaceId: string;
  promptId: string;
};
export type DeletePromptApiResponse = unknown;
export type DeletePromptApiArg = {
  spaceId: string;
  promptId: string;
};
export type UpdatePromptApiResponse = /** status 200 undefined */ Prompt;
export type UpdatePromptApiArg = {
  spaceId: string;
  promptId: string;
  updatePromptRequest: UpdatePromptRequest;
};
export type AddPromptFavoriteApiResponse = unknown;
export type AddPromptFavoriteApiArg = {
  spaceId: string;
  promptId: string;
};
export type RemovePromptFavoriteApiResponse = unknown;
export type RemovePromptFavoriteApiArg = {
  spaceId: string;
  promptId: string;
};
export type ListSessionsApiResponse = /** status 200 undefined */ SessionDetails[];
export type ListSessionsApiArg = {
  spaceId: string;
};
export type CreateSessionApiResponse = /** status 200 undefined */
  | SessionDetails
  | /** status 201 undefined */ SessionDetails;
export type CreateSessionApiArg = {
  spaceId: string;
  createSessionRequest: CreateSessionRequest;
};
export type SearchSessionsApiResponse = /** status 200 undefined */ ConversationSearchResponse;
export type SearchSessionsApiArg = {
  spaceId: string;
  conversationSearchRequest: ConversationSearchRequest;
};
export type GetSessionApiResponse = /** status 200 undefined */ SessionDetails;
export type GetSessionApiArg = {
  spaceId: string;
  sessionId: string;
};
export type DeleteSessionApiResponse = /** status 200 undefined */ Receipt | /** status 202 undefined */ Receipt;
export type DeleteSessionApiArg = {
  spaceId: string;
  sessionId: string;
  /** Request immediate purge for an eligible resource as a platform administrator. */
  immediate?: boolean;
};
export type UpdateSessionApiResponse = /** status 200 undefined */ SessionDetails;
export type UpdateSessionApiArg = {
  spaceId: string;
  sessionId: string;
  updateSessionRequest: UpdateSessionRequest;
};
export type ListAttachmentsApiResponse = /** status 200 undefined */ Attachment[];
export type ListAttachmentsApiArg = {
  spaceId: string;
  sessionId: string;
};
export type UploadAttachmentApiResponse = /** status 200 Replay of a stored request key */
  | UploadReceipt
  | /** status 201 Stored */ UploadReceipt;
export type UploadAttachmentApiArg = {
  spaceId: string;
  /** The caller's conversation */
  sessionId: string;
  /** Caller-chosen request UUID; replaying it is safe */
  "Idempotency-Key": string;
  /** Request key of a failed upload of the same file to the same conversation */
  retryOf?: string;
  fileUpload: FileUpload;
};
export type DeleteAttachmentApiResponse = /** status 200 undefined */ Receipt | /** status 202 undefined */ Receipt;
export type DeleteAttachmentApiArg = {
  spaceId: string;
  sessionId: string;
  documentId: string;
};
export type DownloadAttachmentApiResponse = /** status 200 undefined */ string;
export type DownloadAttachmentApiArg = {
  spaceId: string;
  sessionId: string;
  documentId: string;
};
export type CreateChildSessionApiResponse = /** status 200 undefined */
  | SessionDetails
  | /** status 201 undefined */ SessionDetails;
export type CreateChildSessionApiArg = {
  spaceId: string;
  /** Caller conversation */
  sessionId: string;
  person: string;
  run: string;
  /** Caller agent instance UUID */
  agent: string;
  createChildSessionRequest: CreateChildSessionRequest;
};
export type RecordUsageApiResponse = unknown;
export type RecordUsageApiArg = {
  /** Caller-chosen consumption report UUID; required and unique per run */
  "Idempotency-Key": string;
  /** Space of the conversation, which pays for every turn in it, a delegated agent's included (#3799) */
  spaceId: string;
  sessionId: string;
  /** Turn identifier, without surrounding whitespace or control characters */
  exchangeId: string;
  usageReport: UsageReport;
};
export type ListConversationFilesApiResponse = /** status 200 undefined */ ConversationFile[];
export type ListConversationFilesApiArg = {
  spaceId: string;
  sessionId: string;
  person?: string;
  run?: string;
  agent?: string;
  limit?: number;
  offset?: number;
};
export type WriteConversationFileApiResponse = /** status 200 undefined */ FileWrite;
export type WriteConversationFileApiArg = {
  spaceId: string;
  sessionId: string;
  path: string;
  person: string;
  run: string;
  agent: string;
  expectedContentId?: string;
  sourceContentId?: string;
  "Idempotency-Key": string;
  fileUpload: FileUpload;
};
export type FileWriteTargetApiResponse = /** status 200 undefined */ FileWriteTarget;
export type FileWriteTargetApiArg = {
  spaceId: string;
  sessionId: string;
  path: string;
  person: string;
  run: string;
  agent: string;
};
export type DownloadConversationFileApiResponse = unknown;
export type DownloadConversationFileApiArg = {
  spaceId: string;
  sessionId: string;
  documentId: string;
  person?: string;
  run?: string;
  agent?: string;
};
export type PreviewConversationFileApiResponse = unknown;
export type PreviewConversationFileApiArg = {
  spaceId: string;
  sessionId: string;
  documentId: string;
  person?: string;
  run?: string;
  agent?: string;
};
export type CreateSessionForkApiResponse = /** status 200 undefined */
  | SessionDetails
  | /** status 202 undefined */ SessionDetails;
export type CreateSessionForkApiArg = {
  spaceId: string;
  /** Source conversation */
  sessionId: string;
  forkSessionRequest: ForkSessionRequest;
};
export type RecordTitleApiResponse = unknown;
export type RecordTitleApiArg = {
  spaceId: string;
  sessionId: string;
  generatedTitle: GeneratedTitle;
};
export type RecordSessionPromptUsesApiResponse = unknown;
export type RecordSessionPromptUsesApiArg = {
  spaceId: string;
  sessionId: string;
  promptUsesRequest: PromptUsesRequest;
};
export type GetTraceConsentApiResponse = /** status 200 undefined */ TraceConsentState;
export type GetTraceConsentApiArg = {
  spaceId: string;
  sessionId: string;
};
export type SetTraceConsentApiResponse = /** status 200 undefined */ TraceConsentState;
export type SetTraceConsentApiArg = {
  spaceId: string;
  sessionId: string;
  traceConsentRequest: TraceConsentRequest;
};
export type RevokeTraceConsentApiResponse = unknown;
export type RevokeTraceConsentApiArg = {
  spaceId: string;
  sessionId: string;
};
export type GetTraceIncidentOfferApiResponse = /** status 200 undefined */ TraceIncidentOffer;
export type GetTraceIncidentOfferApiArg = {
  spaceId: string;
  sessionId: string;
  errorRef: string;
};
export type ShareTraceIncidentApiResponse = /** status 200 undefined */ TraceConsentState;
export type ShareTraceIncidentApiArg = {
  spaceId: string;
  sessionId: string;
  errorRef: string;
  traceConsentRequest: TraceConsentRequest;
};
export type RecordChatStreamStopApiResponse = unknown;
export type RecordChatStreamStopApiArg = {
  spaceId: string;
  sessionId: string;
  segmentId: string;
};
export type ListSkillsApiResponse = /** status 200 undefined */ SpaceSkill[];
export type ListSkillsApiArg = {
  spaceId: string;
};
export type CreateSkillApiResponse = unknown;
export type CreateSkillApiArg = {
  spaceId: string;
  createSkill: CreateSkill;
};
export type SkillScopeApiResponse = /** status 200 undefined */ SkillCatalog;
export type SkillScopeApiArg = {
  spaceId: string;
};
export type PreviewSkillApiResponse = /** status 200 undefined */ SkillDetail;
export type PreviewSkillApiArg = {
  spaceId: string;
  skillId: string;
};
export type GetSkillApiResponse = /** status 200 undefined */ PutSkill;
export type GetSkillApiArg = {
  spaceId: string;
  skillId: string;
};
export type PutSkillApiResponse = unknown;
export type PutSkillApiArg = {
  spaceId: string;
  skillId: string;
  putSkill: PutSkill;
};
export type DeleteSkillApiResponse = unknown;
export type DeleteSkillApiArg = {
  spaceId: string;
  skillId: string;
};
export type GetUserAvatarApiResponse = /** status 200 undefined */ string;
export type GetUserAvatarApiArg = {
  spaceId: string;
  userId: string;
};
export type WikiAvailabilityApiResponse = /** status 200 undefined */ WikiAvailability;
export type WikiAvailabilityApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
  spaceId: string;
};
export type PrepareWikiDocumentApiResponse = /** status 200 undefined */ WikiFormat;
export type PrepareWikiDocumentApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  spaceId: string;
  /** The bound conversation of a delegated call */
  sessionId?: string;
  prepareWikiDocumentRequest: PrepareWikiDocumentRequest;
};
export type ImportWikiApiResponse = /** status 200 undefined */ WikiImportReport;
export type ImportWikiApiArg = {
  spaceId: string;
  /** Defaults to true: validate without writing. Send false to publish the complete branch. */
  preview?: boolean;
  fileUpload: FileUpload;
};
export type WikiPagesApiResponse = /** status 200 undefined */ WikiPageTree;
export type WikiPagesApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
  spaceId: string;
};
export type CreateWikiPageApiResponse = /** status 201 undefined */ WikiPageDetail;
export type CreateWikiPageApiArg = {
  spaceId: string;
  createWikiPageRequest: CreateWikiPageRequest;
};
export type WikiPageApiResponse = /** status 200 undefined */ WikiPageDetail;
export type WikiPageApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
  spaceId: string;
  /** Stable page slug */
  pageId: string;
};
export type DeleteWikiPageApiResponse = unknown;
export type DeleteWikiPageApiArg = {
  spaceId: string;
  pageId: string;
};
export type PatchWikiPageApiResponse = /** status 200 undefined */ WikiPageSummary;
export type PatchWikiPageApiArg = {
  spaceId: string;
  pageId: string;
  updateWikiMetadataRequest: UpdateWikiMetadataRequest;
};
export type WriteWikiPageApiResponse = /** status 200 undefined */ WikiPageDetail;
export type WriteWikiPageApiArg = {
  spaceId: string;
  pageId: string;
  updateWikiContentRequest: UpdateWikiContentRequest;
};
export type WikiRevisionsApiResponse = /** status 200 undefined */ WikiRevisionList;
export type WikiRevisionsApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
  spaceId: string;
  pageId: string;
  cursor?: string;
};
export type RestoreWikiRevisionApiResponse = /** status 200 undefined */ WikiPageDetail;
export type RestoreWikiRevisionApiArg = {
  spaceId: string;
  pageId: string;
  revisionId: string;
};
export type WikiProposalsApiResponse =
  /** status 200 Pending proposals: all for an editor, otherwise the caller's */ WikiProposalList;
export type WikiProposalsApiArg = {
  spaceId: string;
  cursor?: string;
};
export type ProposeWikiEditApiResponse =
  /** status 201 Draft for a delegated call; pending, or accepted for an editor */ WikiProposal;
export type ProposeWikiEditApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  spaceId: string;
  /** The bound conversation of a delegated call */
  sessionId?: string;
  proposeWikiEditRequest: ProposeWikiEditRequest;
};
export type ProposeWikiFileApiResponse = /** status 200 Replay of a stored request key */
  | WikiProposal
  | /** status 201 Draft for a delegated call; pending, or accepted for an editor */ WikiProposal;
export type ProposeWikiFileApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  spaceId: string;
  sessionId: string;
  /** Caller-chosen request UUID; replaying it is safe */
  "Idempotency-Key": string;
  proposeWikiFileRequest: ProposeWikiFileRequest;
};
export type ProposeWikiPageApiResponse =
  /** status 201 Draft for a delegated call; pending, or accepted for an editor */ WikiProposal;
export type ProposeWikiPageApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  spaceId: string;
  /** The bound conversation of a delegated call */
  sessionId?: string;
  proposeWikiPageRequest: ProposeWikiPageRequest;
};
export type WikiProposalApiResponse = /** status 200 undefined */ WikiProposal;
export type WikiProposalApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
  spaceId: string;
  proposalId: string;
};
export type WithdrawWikiProposalApiResponse = unknown;
export type WithdrawWikiProposalApiArg = {
  spaceId: string;
  proposalId: string;
};
export type AcceptWikiProposalApiResponse = /** status 200 undefined */ WikiProposal;
export type AcceptWikiProposalApiArg = {
  spaceId: string;
  proposalId: string;
};
export type SubmitWikiProposalApiResponse = /** status 200 `pending`, or `published` for an editor */ WikiProposal;
export type SubmitWikiProposalApiArg = {
  spaceId: string;
  proposalId: string;
};
export type WikiRevisionFileApiResponse = unknown;
export type WikiRevisionFileApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
  spaceId: string;
  revisionId: string;
  part: "content" | "preview";
};
export type WikiRulesApiResponse = /** status 200 undefined */ WikiPageDetail;
export type WikiRulesApiArg = {
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
  spaceId: string;
};
export type WriteWikiRulesApiResponse = /** status 200 undefined */ WikiPageDetail;
export type WriteWikiRulesApiArg = {
  spaceId: string;
  updateWikiContentRequest: UpdateWikiContentRequest;
};
export type WikiSearchApiResponse = /** status 200 undefined */ WikiSearchResult;
export type WikiSearchApiArg = {
  spaceId: string;
  q: string;
  type?: string;
  tag?: string;
  limit?: number;
  offset?: number;
  person?: string;
  run?: string;
  agent?: string;
  sessionId?: string;
};
export type ResolveWordTemplateLibraryApiResponse = /** status 200 undefined */ Library;
export type ResolveWordTemplateLibraryApiArg = {
  spaceId: string;
  agentInstanceId?: string;
  runtimeId?: string;
};
export type SaveWordTemplateLibraryApiResponse = unknown;
export type SaveWordTemplateLibraryApiArg = {
  spaceId: string;
  runtimeId?: string;
  libraryChange: LibraryChange;
};
export type UploadWordTemplateApiResponse = /** status 200 undefined */ PowerPointFile;
export type UploadWordTemplateApiArg = {
  spaceId: string;
  agentInstanceId?: string;
  runtimeId?: string;
  templateId?: string;
  expectedFileId?: string;
  slot: number;
  "Idempotency-Key": string;
  fileUpload: FileUpload;
};
export type PreviewTeamJoinLinkApiResponse = /** status 200 undefined */ TeamJoinPreview;
export type PreviewTeamJoinLinkApiArg = {
  token: string;
};
export type RedeemTeamJoinLinkApiResponse = /** status 200 undefined */ TeamJoinPreview;
export type RedeemTeamJoinLinkApiArg = {
  token: string;
};
export type GetMyAvatarApiResponse = /** status 200 undefined */ string;
export type GetMyAvatarApiArg = void;
export type PutMyAvatarApiResponse = unknown;
export type PutMyAvatarApiArg = {
  fileUpload: FileUpload;
};
export type DeleteMyAvatarApiResponse = unknown;
export type DeleteMyAvatarApiArg = void;
export type GetMyContextApiResponse = /** status 200 undefined */ UserContext;
export type GetMyContextApiArg = void;
export type PutMyContextApiResponse = unknown;
export type PutMyContextApiArg = {
  setUserContext: SetUserContext;
};
export type BeginOnboardingApiResponse = /** status 200 undefined */ OnboardingResponse;
export type BeginOnboardingApiArg = {
  onboardingRequest: OnboardingRequest;
};
export type CompleteOnboardingApiResponse = /** status 200 undefined */ OnboardingResponse;
export type CompleteOnboardingApiArg = {
  completeOnboardingRequest: CompleteOnboardingRequest;
};
export type GetMyPreferencesApiResponse = /** status 200 undefined */ UserPreferences;
export type GetMyPreferencesApiArg = void;
export type PatchMyPreferencesApiResponse = /** status 200 undefined */ UserPreferences;
export type PatchMyPreferencesApiArg = {
  patchUserPreferences: PatchUserPreferences;
};
export type ListPlatformRolesApiResponse = /** status 200 Success */ Grant[];
export type ListPlatformRolesApiArg = void;
export type GrantPlatformRoleApiResponse = unknown;
export type GrantPlatformRoleApiArg = {
  user: string;
  role: PlatformRole;
};
export type RevokePlatformRoleApiResponse = unknown;
export type RevokePlatformRoleApiArg = {
  user: string;
  role: PlatformRole;
};
export type TraceHistoryBoundary = {
  exchange_id: string;
  first_rank: number;
  last_rank: number;
  started_at: string;
  turn_number: number;
};
export type TraceHistoryAccess = {
  captured_rank?: number | null;
  cutoff?: TraceHistoryBoundary | null;
  grant_id?: string | null;
  local_content_access?: boolean;
  owner_id: string;
};
export type ErrorBody = {
  code: string;
  detail: string;
};
export type TraceHttpCompleteness = "complete" | "partial" | "unavailable";
export type TraceHttpFailureStage = "response_headers" | "response_body" | "http_status";
export type TraceHttpAttempt = {
  attempt: number;
  call_id: string;
  completeness: TraceHttpCompleteness;
  duration_ms: number;
  failure_stage?: TraceHttpFailureStage | null;
  model?: string | null;
  observed_through_rank?: number | null;
  ref: string;
  release?: string | null;
  request_bytes: number;
  response_bytes: number;
  status?: number | null;
  tool_ref?: string | null;
  upstream_id?: string | null;
};
export type TraceHttpArtifactAccess = {
  attempt: TraceHttpAttempt;
  grant_id?: string | null;
  local_content_access?: boolean;
};
export type TraceMaskedAccess = {
  highest_rank?: number | null;
  outgoing?: boolean;
  owner_id: string;
  remote_tool?: boolean;
};
export type TraceMaskedKind = "http" | "model" | "sse" | "sse-headers" | "tool" | "history";
export type TraceModelArtifactAccess = {
  grant_id?: string | null;
  local_content_access?: boolean;
  observed_through_rank?: number | null;
  owner_id: string;
};
export type TraceSseArtifactAccess = {
  grant_id?: string | null;
  index: number;
  local_content_access?: boolean;
};
export type TraceSseHeaderAccess = {
  grant_id?: string | null;
  local_content_access?: boolean;
};
export type TraceToolArtifactAccess = {
  grant_id?: string | null;
  local_content_access?: boolean;
  observed_through_rank?: number | null;
};
export type SpaceKind = "organization" | "team" | "project" | "personal";
export type Space = {
  /** Team or project purpose, absent until its owner describes it. */
  description: string | null;
  id: string;
  kind: SpaceKind;
  name: string;
  parent_id: string | null;
  /** Ancestors then self: the search scope. A personal space's path is itself. */
  path: string[];
  personal_owner: string | null;
};
export type OrganizationPage = {
  items: Space[];
  next_cursor?: string | null;
};
export type CreateOrganization = {
  additional_admin_usernames?: string[];
  admin_username: string;
  name: string;
  owner_username: string;
};
export type UserSummary = {
  avatar_image_url?: string | null;
  email?: string | null;
  first_name?: string | null;
  id: string;
  last_name?: string | null;
  username?: string | null;
};
export type OrganizationDetail = {
  admins: UserSummary[];
  organization: Space;
  owners: UserSummary[];
};
export type UpdateOrganization = {
  add_admin_usernames?: string[];
  admin_username?: string | null;
  name?: string | null;
  owner_username?: string | null;
  remove_admin_ids?: string[];
};
export type PlatformUiSettings = {
  default_theme?: string | null;
  hidden_themes: string[];
  onboarding_tour_enabled: boolean;
  updated_at: string;
  updated_by?: string | null;
  updated_by_name?: string | null;
};
export type SetPlatformUiSettingsRequest = {
  default_theme?: string | null;
  hidden_themes?: string[] | null;
  onboarding_tour_enabled?: boolean | null;
};
export type AgentActionFailure = {
  /** `forbidden`, `not_found`, `invalid`, `quota_exceeded`, `name_conflict`, `conflict`,
    `knowledge_base_managed`, `content_changed`, `draft_not_found`, `extension_changed`,
    `file_too_large`, `upload_timeout`, `interrupted`, `process_refused`,
    `processing_active`, `retrieval_pending`, `version_pending`, `folder_not_empty`,
    `upload_pending`, or
    another error code of the operation. */
  code: string;
  message: string;
};
export type AgentActionKind =
  | "folder.create"
  | "document.copy"
  | "document.version"
  | "document.rename"
  | "folder.rename"
  | "document.move"
  | "folder.move"
  | "document.delete"
  | "folder.delete"
  | "process.link_deliverable"
  | "process.change";
export type FilledDeliverable = {
  activity_name?: string | null;
  /** The number of the phase or activity that produces it, e.g. `1.2`: the second
    activity of phase 1. None for a checkpoint's deliverable or a document the
    project brings. */
  activity_number?: string | null;
  /** The checkpoint that produces it, such as its minutes. */
  checkpoint_name?: string | null;
  deliverable_key: string;
  deliverable_name: string;
};
export type AgentActionFolder = {
  /** None for the top level. */
  id?: string | null;
  /** From the top level, e.g. `Réunions/2027`; empty for the top level. */
  path: string;
};
export type AgentActionLink = {
  activity_name?: string | null;
  /** The activity's number, e.g. `1.2`: the second activity of phase 1. */
  activity_number?: string | null;
  /** The checkpoint producing it, such as its minutes. */
  checkpoint_name?: string | null;
  deliverable_key: string;
  deliverable_name: string;
  /** The document linked to the deliverable when proposed, which the link replaces. */
  replaces?: string | null;
};
export type ActionKind =
  | "start_activity"
  | "finish_activity"
  | "skip_activity"
  | "reopen_activity"
  | "decide_go"
  | "decide_go_with_conditions"
  | "decide_no_go"
  | "reopen_checkpoint"
  | "link_deliverable";
export type CheckpointDecisionRequest = {
  /** Required for `decide_go_with_conditions`. */
  conditions?: string | null;
  /** The day the committee decided; never after today. */
  decided_on: string;
};
export type ProposedAction = {
  /** finish_activity, reopen_activity, decide_go, decide_go_with_conditions or decide_no_go. */
  action: ActionKind;
  comment?: string | null;
  decision?: CheckpointDecisionRequest | null;
  /** Stable activity or checkpoint key, not its position. */
  target: string;
};
export type ReviewedAction = {
  name: string;
  request: ProposedAction;
};
export type ProcessCorpusPlan = {
  folders_created: number;
  folders_renamed: number;
  pages_created: number;
  pages_renamed: number;
};
export type AgentSpec = {
  /** One paragraph saying precisely what the process expects from this agent: its
    role and phases, its inputs, its deliverables and their form, tone and
    constraints, who uses it and the main risks. Process apply writes the agent's
    instructions, description and Engagement from it. */
  brief?: string | null;
  /** Explicit instructions; they win over the ones written from `brief`. */
  instructions?: string | null;
  key: string;
  knowledge?: string | null;
  /** One sentence, shown when a person confirms the creation. */
  mission: string;
  name: string;
  skills?: string[];
  /** Logical name of an existing agent of the team, used instead of creating one:
    process apply adds that agent to the project. Never with `brief`. */
  team_agent?: string | null;
};
export type ApplyChange = {
  message: string;
  /** Stable change kind, e.g. `activity_added` or `decided_checkpoint_changed`. */
  rule: string;
  /** Phase, activity, deliverable or agent key; `.` for the process itself. */
  target: string;
};
export type ApplyPlan = {
  /** Agents the process specifies; each is created unless the person removes it. */
  agents_to_create: AgentSpec[];
  /** Applied without consequence on the work in progress. */
  direct: ApplyChange[];
  /** Existing team agents the process names (`team_agent`); each is added to the project. */
  team_agents?: AgentSpec[];
  /** Listed in the confirmation dialog with their consequences. Nothing blocks an
    application: a process guides its project, the work done stays. */
  to_confirm: ApplyChange[];
};
export type ProcessApplyPreview = {
  /** What the application does to the project's Resources folders and Wiki pages. */
  corpus: ProcessCorpusPlan;
  draft_revision: number;
  plan: ApplyPlan;
  state_revision: number;
};
export type ProcessOperation =
  | {
      op: "set";
      path: string;
      value: object;
    }
  | {
      before?: string | null;
      op: "add";
      path: string;
      value: object;
    }
  | {
      op: "remove";
      path: string;
    }
  | {
      before?: string | null;
      op: "move";
      path: string;
      to?: string | null;
    }
  | {
      after: string;
      before?: string[] | null;
      op: "add_checkpoint";
      value: object;
    };
export type ProcessReview = {
  actions: ReviewedAction[];
  application?: ProcessApplyPreview | null;
  operations: ProcessOperation[];
};
export type AgentActionSourceKind =
  | "document"
  | "attachment"
  | "produced"
  | "written"
  | "word_template"
  | "workspace_file";
export type AgentActionSource = {
  kind: AgentActionSourceKind;
  name: string;
  size?: number | null;
};
export type AgentActionSpace = {
  id: string;
  kind: SpaceKind;
  name: string;
};
export type AgentActionPreview = {
  /** The project process deliverables a deleted document fills: once it is deleted,
    they are no longer linked. */
  deliverables?: FilledDeliverable[];
  destination?: AgentActionFolder | null;
  /** The parent of a new, renamed, moved or deleted folder, a copy's destination, or
    the folder of the document the action is about. */
  folder: AgentActionFolder;
  link?: AgentActionLink | null;
  /** The new folder's name, the copy's, or the current name of the document or folder
    the action is about. */
  name: string;
  /** The name a rename gives. */
  new_name?: string | null;
  /** The name a copy gets because `name` was taken when proposed. */
  numbered_name?: string | null;
  process?: ProcessReview | null;
  /** Whether a copy or a version is processed for search. */
  processed?: boolean | null;
  source?: AgentActionSource | null;
  /** The conversation's space, where the action writes. */
  space: AgentActionSpace;
  /** The subfolders a folder's deletion removes with it. */
  subfolders?: number | null;
  /** The current version of the document a deletion or a version replaces. */
  version?: string | null;
};
export type AgentActionResult = {
  /** The copy, or the versioned document. */
  document_id?: string | null;
  /** The created or moved folder, or the copy's, versioned or moved document's folder. */
  folder_id?: string | null;
  /** The created folder's or the document's final name. */
  name?: string | null;
  /** That folder's path from the top level. */
  path?: string | null;
};
export type AgentActionStatus = "proposed" | "executing" | "done" | "failed" | "refused" | "abandoned" | "expired";
export type AgentActionView = {
  /** The agent that proposed it, named as it was then. */
  agent_name: string;
  /** Whether accepting again retries a failed execution: only after a transient failure
    (work under way, a transfer cut short); any other failure is final. */
  can_retry: boolean;
  /** After it, an undecided proposal is expired and a failed one cannot be retried. */
  expires_at: string;
  failure?: AgentActionFailure | null;
  id: string;
  kind: AgentActionKind;
  preview: AgentActionPreview;
  result?: AgentActionResult | null;
  status: AgentActionStatus;
};
export type ToolFailureCode = "unexpected";
export type ToolFailure = {
  code: ToolFailureCode;
};
export type SearchHit = {
  chunk_kind?: string | null;
  content: string;
  file_name?: string | null;
  page?: number | null;
  score: number;
  section?: string | null;
  title: string;
  uid: string;
  [key: string]: any;
};
export type RuntimeEvent =
  | {
      kind: "thought_start";
      phase: string;
      sequence: number;
      source: string;
      thought_id: string;
    }
  | {
      delta: string;
      kind: "thought_delta";
      sequence: number;
      thought_id: string;
    }
  | {
      kind: "thought_end";
      sequence: number;
      thought_id: string;
    }
  | {
      arguments: {
        [key: string]: any;
      };
      call_id: string;
      kind: "tool_call";
      sequence: number;
      tool_name: string;
    }
  | {
      call_id: string;
      content: string;
      failure?: ToolFailure | null;
      kind: "tool_result";
      latency_ms: number;
      sequence: number;
      tool_name: string;
    }
  | {
      kind: "status";
      sequence: number;
      status: string;
    }
  | {
      delta: string;
      kind: "assistant_delta";
      sequence: number;
    }
  | {
      kind: "execution_error";
      message: string;
      sequence: number;
    }
  | {
      kind: "session_title";
      sequence: number;
      session_id: string;
    }
  | {
      content: string;
      finish_reason: string;
      kind: "final";
      sequence: number;
      sources: SearchHit[];
    };
export type PromptUse = {
  occurrence_id: string;
  prompt_id: string;
};
export type ExecuteRequest = {
  agent_id?: string | null;
  agent_instance_id?: string | null;
  input?: string;
  prompt_uses?: PromptUse[];
  runtime_context?:
    | {
        [key: string]: any;
      }
    | {
        [key: string]: any;
      };
  session_id?: string | null;
  [key: string]: any;
};
export type ChatMetadata = {
  sources: SearchHit[];
};
export type MessagePart =
  | {
      text: string;
      type: "text";
    }
  | {
      args: {
        [key: string]: any;
      };
      call_id: string;
      name: string;
      type: "tool_call";
    }
  | {
      call_id: string;
      content: string;
      failure?: ToolFailure | null;
      type: "tool_result";
    };
export type ChatMessage = {
  channel: string;
  exchange_id: string;
  metadata: ChatMetadata;
  parts: MessagePart[];
  rank: number;
  role: string;
  session_id: string;
  timestamp: string;
};
export type CalculationPrecision = "exact" | "rounded" | "estimated" | "mixed";
export type CollectionCompleteness = "unknown";
export type AnalyticsAvailability =
  | "retained_conversations"
  | "unavailable_after_purge"
  | "unavailable_incomplete_activity"
  | "unavailable_source";
export type AnalyticsInterval = "hour" | "day" | "week";
export type AnalyticsCalendar = {
  exclude_holidays?: boolean;
  exclude_weekends?: boolean;
};
export type ConsumptionMeasure =
  | "activity.median_usage_days"
  | "activity.median_days_per_week"
  | "activity.mean_daily_active"
  | "activity.daily_usage_share"
  | "activity.median_turns_per_conversation"
  | "activity.failure_rate"
  | "activity.single_turn_rate"
  | "activity.retained_conversations_per_creator_median"
  | "activity.retained_conversations_top_decile_share"
  | "activity.creators_1"
  | "activity.creators_2_3"
  | "activity.creators_4_10"
  | "activity.creators_11_30"
  | "activity.creators_31_plus"
  | "inventory.enabled_agents"
  | "inventory.retained_agents_created"
  | "inventory.agents_published"
  | "inventory.documents_added"
  | "tools.agents_used"
  | "tools.active_users"
  | "tools.attempts"
  | "tools.successes"
  | "tools.failures"
  | "tools.cancelled"
  | "tools.awaiting_human"
  | "tools.failure_rate"
  | "usage.input_tokens"
  | "usage.output_tokens"
  | "usage.cache_read_tokens"
  | "usage.cache_creation_tokens"
  | "usage.total_tokens"
  | "usage.recorded_exchanges"
  | "usage.cost_eur"
  | "usage.co2e_grams"
  | "usage.energy_kwh"
  | "skills.user_loads"
  | "skills.agent_loads"
  | "skills.total_loads"
  | "activity.retained_conversations"
  | "activity.completed_turns"
  | "activity.agents_used"
  | "activity.active_users"
  | "activity.observed_conversations"
  | "activity.failed_turns"
  | "activity.single_turn_conversations";
export type AnalyticsUnit =
  | "day"
  | "ratio"
  | "document"
  | "attempt"
  | "token"
  | "exchange"
  | "eur"
  | "gramco2e"
  | "kwh"
  | "load"
  | "conversation"
  | "turn"
  | "agent"
  | "user";
export type AnalyticsValueType = "integer" | "decimal";
export type AnalyticsMeasure = {
  calculation: CalculationPrecision;
  id: ConsumptionMeasure;
  unit: AnalyticsUnit;
  value_type: AnalyticsValueType;
};
export type AnalyticsDimensions =
  | {
      kind: "total";
    }
  | {
      kind: "tool";
      name: string;
    }
  | {
      kind: "capability";
      name: string;
    }
  | {
      kind: "skill";
      name: string;
    }
  | {
      kind: "time";
      /** UTC bucket start; the first bucket may precede since, but counts are clipped to the period. */
      start: string;
    }
  | {
      agent_instance_id: string;
      /** Current/retained session name (consumption), latest observed name (turns), or null. Never an identity key. */
      display_name: string | null;
      kind: "agent";
      space_id: string;
    }
  | {
      kind: "space";
      space_id: string;
    }
  | {
      kind: "model";
      model_source_id: string;
      upstream_model_id: string;
    };
export type EstimateCoverage = "complete" | "partial" | "unavailable";
export type AnalyticsEstimate = {
  coverage: EstimateCoverage;
  /** At least one model used the catalog's explicitly configured default factors. */
  fallback: boolean;
  value: string | null;
};
export type AnalyticsRow = {
  dimensions: AnalyticsDimensions;
  /** Estimated decimal values are separate from exact counters. Null is never zero. */
  estimates?: {
    [key: string]: AnalyticsEstimate;
  };
  /** Decimal strings for matching facts; per-measure metadata distinguishes exact integers/medians
    from ratios truncated to six fractional digits. Collection completeness is separate.
    Availability declares the retained-conversation scope and any unavailable source or purged interval.
    Absence is unavailable, never zero. No user or conversation identities are returned. */
  values: {
    [key: string]: string;
  };
};
export type AnalyticsTimezone = "UTC";
export type AnalyticsResult = {
  /** Per-measure restrictions. Missing values are unavailable, never zero. */
  availability?: {
    [key: string]: AnalyticsAvailability;
  };
  bucket?: AnalyticsInterval | null;
  /** UTC dates, French national holidays (metropole, excluding local additions). */
  calendar?: AnalyticsCalendar;
  measures: AnalyticsMeasure[];
  rows: AnalyticsRow[];
  since: string;
  timezone: AnalyticsTimezone;
  /** Rankings may be truncated; SQL totals and estimates cover all recorded facts. */
  truncated: boolean;
  until: string;
};
export type AnalyticsResponse = {
  /** Batch summary; precision is also declared per measure. */
  calculation: CalculationPrecision;
  collection_completeness: CollectionCompleteness;
  /** All results share one authorized read-only SQL snapshot. */
  results: {
    [key: string]: AnalyticsResult;
  };
};
export type AnalyticsGrouping = "time" | "agent" | "model" | "skill" | "space" | "tool" | "capability";
export type AnalyticsScope =
  | {
      kind: "self";
      organization_id: string;
    }
  | {
      id: string;
      kind: "space";
    };
export type AnalyticsPeriod = {
  bucket?: AnalyticsInterval | null;
  /** UTC dates, French national holidays (metropole, excluding local additions). */
  calendar?: AnalyticsCalendar;
  /** Inclusive instant with offset. Maximum duration: 366 days. */
  since: string;
  timezone: AnalyticsTimezone;
  /** Exclusive instant with offset. */
  until: string;
};
export type AnalyticsQuery = {
  /** Consumption: total/time/agent/model; catalogues: total; turns: total/time/agent (self also space); skills: total/skill; tools: total/tool/capability. */
  group_by?: AnalyticsGrouping[];
  /** Rankings only, default 100. Descending tokens, loads or turns, then stable identity. */
  limit?: number | null;
  measures: ConsumptionMeasure[];
  name: string;
  scope: AnalyticsScope;
  time: AnalyticsPeriod;
};
export type AnalyticsRequest = {
  queries: AnalyticsQuery[];
};
export type Allowed = {
  allowed: boolean;
};
export type Permission = "read" | "write" | "manage";
export type AuthorizeDocument = {
  document_id: string;
  permission: Permission;
};
export type PlatformPermission =
  | "list_all_teams"
  | "delete_team"
  | "delete_space"
  | "rescue_team_owner"
  | "edit_agent_class_path"
  | "observe_platform"
  | "administer_users"
  | "manage_platform"
  | "manage_capabilities"
  | "edit_platform_prompt";
export type PlatformCheck = {
  permission: PlatformPermission;
};
export type Scope = {
  space_id: string;
  /** Filter for chunks and metadata: `space_id` must be one of these. The space and its
    ancestors, never descendants: a team conversation never sees its projects' content.
    A personal space's scope is itself. */
  space_ids: string[];
};
export type CorpusLevel = "organization" | "team" | "project";
export type AuthorizeScope = {
  /** Keep only spaces of these kinds; omitted keeps every level. Never adds a space. */
  levels?: CorpusLevel[] | null;
  space_id: string;
};
export type SpacePermission =
  | "read"
  | "select_workspace"
  | "write"
  | "manage"
  | "run_evaluations"
  | "manage_evaluation_corpus"
  | "read_conversations_for_evaluation"
  | "read_usage"
  | "administer_organization"
  | "observe_organization"
  | "create_personal_space";
export type SpaceCheck = {
  permission: SpacePermission;
  space_id: string;
};
export type BootstrapResponse = {
  user_id: string;
  username: string;
};
export type BootstrapRequest = {
  token: string;
};
export type WorkerBinding = {
  installation_id: string;
  task_queue: string;
};
export type Work = {
  agent_instance_id: string | null;
  capability_id: string;
  config: object;
  configuration_revision: number | null;
  file_id: string;
  filename: string;
  installation_id: string;
  preparation_id: string;
  runtime_id: string;
  sha256: string;
  size: number;
  space_id: string;
  state: string;
};
export type ResultConfirmation = {
  error?: string | null;
  reference?: string | null;
};
export type ModelAuthKind = "none" | "api_key" | "entra";
export type ModelAuth = {
  client_id?: string | null;
  /** Name of the header carrying a gateway key, with any kind. */
  gateway_key_header?: string | null;
  kind: ModelAuthKind;
  scope?: string | null;
  /** Required with kind `entra`, forbidden otherwise, like `client_id` and `scope`. */
  tenant_id?: string | null;
};
export type ModelDialect = "openai" | "openai_compatible" | "mistral";
export type ModelRoute = "standard" | "azure_deployment";
export type ModelWire = "openai_chat" | "openai_responses" | "rerank";
export type ModelConnection = {
  /** Separately approved canonical root; never derived from a discovery URL. */
  api_root: string;
  api_version?: string | null;
  auth: ModelAuth;
  /** Source-bound workload provisioning reference; never a credential value. */
  credential_binding: string;
  dialect: ModelDialect;
  route: ModelRoute;
  wire: ModelWire;
};
export type ModelOfferKey = {
  source_id: string;
  upstream_model_id: string;
};
export type ReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type EffectiveModelOptions = {
  /** Validated model parameters, excluding the typed generation options above. */
  extra_body?: {
    [key: string]: any;
  };
  max_tokens?: number | null;
  reasoning_effort?: ReasoningEffort | null;
  temperature?: number | null;
  top_p?: number | null;
};
export type ModelSelectionSource = "user_choice" | "instance_recommendation" | "default" | "withdrawal_fallback";
export type InferenceSelection = {
  key: ModelOfferKey;
  options: EffectiveModelOptions;
  policy_revision: number;
  snapshot_revision: number;
  source: ModelSelectionSource;
  source_revision: number;
};
export type InferenceAdmission = {
  connection: ModelConnection;
  /** Physical corpus namespace, only for document embedding admissions. */
  corpus_generation?: string | null;
  /** AES-GCM envelope bound to this source and destination, never a clear token.
    Trusted workloads open it using their deployment's catalogue key. It is
    not an execution grant and does not replace the admission above. */
  encrypted_credential?: string | null;
  selection: InferenceSelection;
};
export type Status = "queued" | "running" | "retrying" | "blocked" | "completed";
export type TargetKind = "organization" | "team" | "project" | "personal" | "document" | "folder" | "session";
export type Receipt = {
  actor_subject: string;
  completed_at?: string | null;
  documents_deleted: number;
  due_at: string;
  error_code?: string | null;
  folders_deleted: number;
  id: string;
  organization_id: string;
  requested_at: string;
  rule_id?: string | null;
  spaces_deleted: number;
  status: Status;
  target_id: string;
  target_kind: TargetKind;
  target_parent_id?: string | null;
};
export type Cleanup = {
  batch: number;
  chunks: number;
  corpus_generation?: string | null;
  cursor: number;
  generation: string;
  output_prefix: string;
  preserve_objects: boolean;
  protected_ordinals: number[];
  purge_document: boolean;
  rebuilding_corpus_generation?: string | null;
  work: Work;
};
export type Cleaned = {
  corpus_generation?: string | null;
  cursor: number;
  generation: string;
  next_cursor: number;
  objects_empty: boolean;
  purge_document?: boolean;
  rebuilding_corpus_generation?: string | null;
  work: Work;
};
export type Artifact = {
  path: string;
  sha256: string;
  size: number;
};
export type Manifest = {
  artifacts: Artifact[];
  chunks: number;
  generation: string;
  rows?: number | null;
  vector_ordinals: number[];
  vectors: number;
};
export type ProjectionPhase = "ready" | "writing" | "applied" | "failed";
export type RetrievalWork = {
  confirmed: boolean;
  corpus_generation?: string | null;
  document_id: string;
  folder_path: string;
  manifest: Manifest;
  operation_id: string;
  /** The document's organization, whose corpus holds its vectors. */
  organization_id: string;
  phase: ProjectionPhase;
  retrievable: boolean;
  /** Monotone document-local order enforced atomically by the projection store. */
  retrieval_revision: number;
  /** The document's current space and folder path (`/<id>/…/`, empty for an
    attachment), which its chunks carry for search to narrow candidates. */
  space_id: string;
};
export type RetrievalStep = "claim" | "applied" | "confirm";
export type RetrievalConfirmation = {
  operation_id: string;
  retrievable: boolean;
  step: RetrievalStep;
};
export type RetrievalAbandon = {
  operation_id: string;
};
export type RetiredCorpus = {
  corpus_generation?: string | null;
  organization_id: string;
};
export type RetiredCorpusProgress = {
  complete: boolean;
  corpus_generation?: string | null;
  organization_id: string;
};
export type ReindexProgress = {
  document_id: string;
  execution_id: string;
  finished: boolean;
  lease: string;
  offset: number;
  succeeded: boolean;
};
export type ReindexDocument = {
  artifact: Artifact;
  document_id: string;
  folder_path?: string | null;
  generation: string;
  prefix: string;
  retrievable: boolean;
  session_id?: string | null;
  space_id: string;
};
export type VectorReindexWork = {
  admission: InferenceAdmission;
  document: ReindexDocument;
  execution_id: string;
  id: string;
  lease: string;
  offset: number;
  organization_id: string;
};
export type ClaimVectorReindex = {
  execution_id: string;
};
export type Profile = "fast" | "medium" | "rich";
export type Stage = "queued" | "preparation" | "extraction" | "indexing" | "done";
export type ProcessingStatus = "pending" | "running" | "succeeded" | "failed";
export type Summary = {
  /** Published text chunks; set on success. */
  chunks: number;
  /** When the attempt became `succeeded` or `failed`. */
  completed_at?: string | null;
  created_at: string;
  document_id: string;
  /** Last reported `FailureCode`; final once `failed`. */
  error_code?: string | null;
  /** Attempt ID; pass it as `retry_of` to retry a failed attempt. */
  id: string;
  profile: Profile;
  /** Failed attempt this one retries. */
  retry_of?: string | null;
  /** Increases with every recorded change, so a poller can skip unchanged attempts. */
  revision: number;
  /** Table rows, for a tabular document. */
  rows?: number | null;
  stage: Stage;
  status: ProcessingStatus;
  /** Published search vectors; set on success. */
  vectors: number;
};
export type FailureCode =
  | "unsupported_input"
  | "access_changed"
  | "integrity_failure"
  | "extraction_failed"
  | "preview_failed"
  | "indexing_failed"
  | "capacity_exceeded"
  | "worker_failed"
  | "deadline_exceeded"
  | "delivery_unknown"
  | "superseded";
export type Failure = {
  code: FailureCode;
  generation?: string | null;
  stage: Stage;
  work: Work;
};
export type StageModels = {
  embedding: InferenceAdmission | null;
  vision: InferenceAdmission | null;
};
export type Predecessor = {
  manifest: Manifest;
  prefix: string;
};
export type Descriptor = {
  actor: string;
  committed?: Manifest | null;
  expires_at: string;
  file: any;
  folder_id: string | null;
  folder_path: string | null;
  generation: string;
  max_artifacts: number;
  max_chunks: number;
  max_output_bytes: number;
  mime: string;
  /** Models admitted for this stage under the organization's policy; empty when the
    descriptor replays a committed stage, which runs no inference. */
  models: StageModels;
  name: string;
  organization_id: string;
  output_prefix: string;
  predecessor?: Predecessor | null;
  profile_settings: any;
  session_id: string | null;
  size: number;
  space_id: string;
  stage: Stage;
  work: Work;
};
export type Claim = {
  activity_id: string;
  attempt: number;
  execution_id: string;
  stage: Stage;
  work: Work;
};
export type Commit = {
  manifest: Manifest;
  stage: Stage;
  work: Work;
};
export type VectorPlan = {
  count: number;
  generation: string;
  work: Work;
};
export type WriteReceipt = {
  completed: boolean;
  generation: string;
  work: Work;
  workspace?: boolean;
  write_id: string;
};
export type UploadKind = "upload" | "copy";
export type UploadStatus = "pending" | "stored" | "failed";
export type UploadReceipt = {
  /** When the receipt was dismissed or superseded. */
  acknowledged_at?: string | null;
  /** When the upload became `stored` or `failed`. */
  completed_at?: string | null;
  /** Set once `stored`: the stored bytes, the document's first version or a new one. */
  content_id?: string | null;
  created_at: string;
  /** The new document once `stored`; for a version, the document it targets, whatever
    its status. */
  document_id?: string | null;
  /** Failure code when `failed`. */
  error_code?: string | null;
  /** Destination folder; null for a conversation attachment. */
  folder_id: string | null;
  kind: UploadKind;
  /** MIME type reported by the client; metadata, not verified. */
  mime: string;
  /** NFC-normalized filename. */
  name: string;
  processing?: Summary | null;
  processing_profile?: Profile | null;
  /** The `Idempotency-Key` that identifies this receipt. */
  request_key: string;
  /** Destination conversation; null for a drive upload. */
  session_id: string | null;
  /** Hex SHA-256 of the received bytes. */
  sha256: string;
  /** Bytes received. */
  size: number;
  space_id: string;
  status: UploadStatus;
  /** Request key of the retry that replaced this failed upload. */
  successor_key?: string | null;
};
export type DocumentRename = {
  /** The new filename, with the same extension; a name equal to the current one changes nothing. */
  name: string;
};
export type DocumentFolder = {
  /** A folder of the document's space; its current folder changes nothing. */
  folder_id: string;
};
export type EmailHeaders = {
  cc: string[];
  in_reply_to?: string | null;
  message_id?: string | null;
  to: string[];
};
export type PreviewExtensions = {
  email?: EmailHeaders | null;
};
export type ExtractedFacts = {
  author?: string | null;
  created?: string | null;
  title?: string | null;
};
export type MetadataPreview = {
  extensions?: PreviewExtensions | null;
  identity: ExtractedFacts;
};
export type Start = {
  profile: Profile;
  /** Failed attempt to retry; required once the document has any attempt. */
  retry_of?: string | null;
};
export type Document = {
  created_at: string;
  created_by: string;
  folder_id: string | null;
  id: string;
  mime: string;
  name: string;
  retrievable: boolean;
  retrievable_pending: boolean;
  sha256: string;
  size: number;
  space_id: string;
};
export type SetRetrievable = {
  retrievable: boolean;
};
export type DocumentVersion = {
  /** When it was stored. */
  added_at: string;
  /** The person who added it. */
  added_by: string;
  /** Their display name, when the directory knows them. */
  added_by_name?: string | null;
  /** The agent whose action the person accepted to add it, named as it was then. */
  agent_name?: string | null;
  current: boolean;
  /** Names the version to download or restore. */
  id: string;
  /** Until when a previous version stays retrievable; none for the current one. */
  kept_until?: string | null;
  mime: string;
  sha256: string;
  size: number;
};
export type FileUpload = {
  /** The file; its multipart filename becomes the document name. */
  file: Blob;
};
export type Draft =
  | {
      document_id: string;
      kind: "writable_document";
      /** SHA-256 of the saved Markdown the person saw; the export must still match it. */
      sha256?: string | null;
    }
  | {
      kind: "word_template";
    }
  | {
      kind: "workspace_file";
      path: string;
      /** SHA-256 of the bytes the person saw; the file must still match it. */
      sha256?: string | null;
    };
export type NewVersion = {
  draft?: Draft | null;
  /** The version this one replaces, as the caller saw it current: the request is
    refused with `content_changed` when the document has another current version. */
  replaces?: string | null;
  /** One of the caller's conversations, holding the attachment, produced file or draft. */
  session_id?: string | null;
  /** A drive document the caller can read in the document's organization or, with
    `session_id`, an attachment or produced file of that conversation. The document
    itself, and only it, with `version_id`, restores one of its previous versions. */
  source_document_id?: string | null;
  /** One of the source document's kept versions; defaults to its current one. */
  version_id?: string | null;
};
export type Folder = {
  created_at: string;
  id: string;
  name: string;
  parent_id: string | null;
  path: string;
  space_id: string;
};
export type CreateFolder = {
  name: string;
  parent_id?: string | null;
  space_id: string;
};
export type Rename = {
  name: string;
};
export type DocumentCopy = {
  draft?: Draft | null;
  /** The copy's name, with the source's extension; defaults to the source's name.
    A name taken in the folder gets the first free number: `name (2).ext`. */
  name?: string | null;
  profile?: Profile | null;
  /** One of the caller's conversations, holding the attachment, produced file or draft. */
  session_id?: string | null;
  /** The document to copy: a drive document the caller can read in the destination's
    organization or, with `session_id`, an attachment or produced file of that conversation. */
  source_document_id?: string | null;
};
export type TypeUsage = {
  bytes: number;
  documents: number;
  /** Reported MIME type, or `other`. */
  mime: string;
};
export type StorageSummary = {
  /** Total size of those documents. */
  bytes: number;
  /** Documents in this space alone. */
  documents: number;
  /** Largest accepted file. */
  max_file_bytes: number;
  /** Whether processing can be requested. */
  processing_enabled: boolean;
  /** Quota shared by the space and, for a team, its projects. */
  quota_bytes: number;
  /** Bytes reserved by uploads in progress, also counted against the quota. */
  reserved_bytes: number;
  /** Usage by reported MIME type: the 20 largest, then `other`. */
  types: TypeUsage[];
  uploads_enabled: boolean;
  /** Published bytes counted against that quota. */
  used_bytes: number;
};
export type PreflightResult = {
  /** Requested names already stored or being uploaded in the folder. */
  conflicts: string[];
  storage: StorageSummary;
};
export type Candidate = {
  /** Filename as it will be uploaded. */
  name: string;
  /** Size in bytes. */
  size: number;
};
export type Preflight = {
  /** 1..200 files to check. */
  files: Candidate[];
};
export type FolderParent = {
  /** A folder of the same space, or null for its top level; the current parent changes
    nothing. */
  parent_id?: string | null;
};
export type PublicUiSettings = {
  default_theme?: string | null;
  hidden_themes: string[];
  onboarding_tour_enabled: boolean;
};
export type PublicAuth = {
  client_id: string;
  enabled: boolean;
  provider: string;
  realm_url: string;
  roles_claim?: string[] | null;
  uid_claim: string;
};
export type FrontendConfig = {
  gcu_version?: string | null;
  onboarding_tour_enabled: boolean;
  organization_assignment_enabled: boolean;
  root_bootstrap_completed: boolean;
  root_bootstrap_required: boolean;
  sso_discovery_enabled: boolean;
  ui_themes: PublicUiSettings;
  user_auth: PublicAuth;
};
export type TermsRequest = {
  version: string;
};
export type Health = {
  status: string;
};
export type Report = {
  grants_acknowledged: number;
  identities_created: number;
  identities_resolved: number;
  /** Declared prompts absent by logical name, created with their category. */
  prompts_created: number;
  /** Existing prompts left unchanged, including their category and text. */
  prompts_kept: number;
  /** Declared skills absent from their space, created by this import. */
  skills_created: number;
  /** Declared skills already present by name; never replaced, even if edited. */
  skills_kept: number;
  spaces_reconciled: number;
};
export type ProvisioningUpload = {
  file: Blob;
};
export type TraceAdmission = {
  capture_id: string;
  segment_id?: string | null;
  stream_offset_ms?: number;
  streaming_blocks?: boolean;
};
export type TraceAdmissionRequest = {
  agent_instance_id: string;
  exchange_id: string;
  history_rank: number;
  session_id: string;
  user_id: string;
};
export type TraceStorageCleanup = {
  id: string;
  lease: string;
  measure?: boolean;
  refs: string[];
  session_id: string;
};
export type TraceStorageCleanupResult = {
  lease: string;
  measured?:
    | {
        [key: string]: number;
      }
    | {
        [key: string]: number;
      };
  success?: boolean;
};
export type TraceOwnerVisibilityRequest = {
  session_ids: string[];
  user_id: string;
};
export type TraceCheckpointStatus = "persisted" | "not_observed" | "unconfigured" | "unknown";
export type TraceFailureCategory =
  | "http_5xx"
  | "http_429"
  | "http_400"
  | "http_other_4xx"
  | "stream_interrupted"
  | "timeout_or_connection"
  | "context_limit"
  | "tool_or_capability"
  | "internal_or_unknown"
  | "content_policy_blocked";
export type TraceOutcome = "completed" | "failed" | "paused" | "unknown";
export type TraceFinalizationFacts = {
  call_ids?: string[];
  checkpoint_status: TraceCheckpointStatus;
  content_policy_blocked?: boolean;
  discarded?: boolean;
  duration_ms: number;
  failure_category?: TraceFailureCategory | null;
  outcome: TraceOutcome;
  span_id?: string | null;
  support_error_ref?: string | null;
  trace_id?: string | null;
  turn_number?: number | null;
};
export type TraceAdmissionReconciliation = {
  admission: TraceAdmissionRequest;
  facts: TraceFinalizationFacts;
};
export type TraceDegradation = "capacity" | "queue" | "storage";
export type TraceModelIndex = {
  call_id: string;
  completeness: TraceHttpCompleteness;
  model?: string | null;
  observed_invalid_tools?: string[];
  observed_through_rank?: number | null;
  ref: string;
  related_tools?: string[];
};
export type OtlpTraceStringValue = {
  stringValue: string;
};
export type OtlpTraceAttribute = {
  key: string;
  value: OtlpTraceStringValue;
};
export type OtlpTraceSpan = {
  attributes?: OtlpTraceAttribute[];
  endTimeUnixNano: string;
  name: string;
  parentSpanId: string;
  spanId: string;
  startTimeUnixNano: string;
  traceId: string;
};
export type TraceSseAvailability = "captured" | "empty" | "partial" | "unavailable";
export type TraceSseEnding =
  | "completed"
  | "failed"
  | "paused"
  | "closed"
  | "timeout"
  | "watchdog_timeout"
  | "truncated"
  | "transport_error"
  | "http_rejected"
  | "not_sse";
export type TraceSseRelay = {
  counts_ms: {
    [key: string]: number;
  };
  pair_count: number;
};
export type TraceSseLane = {
  availability: TraceSseAvailability;
  end_ms: number;
  ending: TraceSseEnding;
  frame_count: number;
  headers_available?: boolean;
  headers_ms?: number | null;
  last_event_ms?: number | null;
  longest_gap?: number[] | null;
  page_starts_ms?: number[];
  ref: string;
  relay?: TraceSseRelay | null;
  started_ms: number;
};
export type TraceSseSegment = {
  observed_through_rank?: number | null;
  outgoing?: TraceSseLane | null;
  provider: TraceSseLane[];
};
export type TraceStoragePublication = {
  publication_id: string;
  stored: {
    [key: string]: number;
  };
  uncertain: string[];
};
export type TraceToolModelLink = {
  call_id: string;
  relation: string;
};
export type TraceToolOutcome = "success" | "error" | "paused" | "cancelled";
export type TraceToolSource = "native" | "mcp" | "knowledge_flow";
export type TraceToolCall = {
  attempt: number;
  call_id?: string | null;
  completeness: TraceHttpCompleteness;
  duration_ms: number;
  http_attempts?: TraceHttpAttempt[];
  model_calls?: TraceToolModelLink[];
  observed_through_rank?: number | null;
  outcome: TraceToolOutcome;
  ref: string;
  source: TraceToolSource;
  tool_name?: string | null;
};
export type TraceFinalization = {
  call_ids?: string[];
  checkpoint_status: TraceCheckpointStatus;
  content_policy_blocked?: boolean;
  degradation?: TraceDegradation | null;
  discarded?: boolean;
  duration_ms: number;
  evidence_pending?: boolean;
  failure_category?: TraceFailureCategory | null;
  http_attempts?: TraceHttpAttempt[];
  http_incomplete?: boolean;
  model_calls?: TraceModelIndex[];
  otel_spans?: OtlpTraceSpan[];
  outcome: TraceOutcome;
  recording_complete?: boolean | null;
  segment_id?: string | null;
  span_id?: string | null;
  sse?: TraceSseSegment | null;
  storage?: TraceStoragePublication | null;
  support_error_ref?: string | null;
  tool_calls?: TraceToolCall[];
  trace_id?: string | null;
  turn_number?: number | null;
};
export type TraceStorageReservationState = "reserved" | "capacity" | "unavailable" | "fenced";
export type TraceStorageReservation = {
  incremental?: boolean;
  objects: {
    [key: string]: number;
  };
  publication_id: string;
  segment_id?: string | null;
};
export type FieldUiHints = {
  advanced?: boolean;
  group?: string | null;
  hide?: boolean;
  markdown?: boolean;
  max_lines?: number | null;
  multiline?: boolean;
  placeholder?: string | null;
  textarea?: boolean;
  visible_when?: string | null;
  widget?: string | null;
};
export type FieldSpec = {
  default?: any;
  default_by_lang?:
    | {
        [key: string]: string;
      }
    | {
        [key: string]: string;
      };
  description?: string | null;
  description_by_lang?:
    | {
        [key: string]: string;
      }
    | {
        [key: string]: string;
      };
  enum?: string[] | null;
  item_type?: string | null;
  key: string;
  max?: number | null;
  min?: number | null;
  pattern?: string | null;
  required?: boolean;
  title?: string;
  type: string;
  ui?: FieldUiHints;
};
export type KnowledgeBaseConfiguration = {
  fields: FieldSpec[];
};
export type Definition = {
  config_schema: KnowledgeBaseConfiguration;
  description: string;
  icon?: string;
  id: string;
  name: string;
  version: string;
};
export type PublishDefinitions = {
  definitions: Definition[];
  runtime_id: string;
};
export type KnowledgeBaseRun = {
  config: object;
  credential_refs: object;
  deadline_at: string;
  definition_id: string;
  error_code?: string | null;
  folder_id: string;
  id: string;
  instance_id: string;
  profile: string;
  result?: object | null;
  runtime_id: string;
  space_id: string;
  state: string;
};
export type CompleteRun = {
  error_code?: string | null;
  result: any;
};
export type SourceDocument = {
  current_version?: string | null;
  document_id?: string | null;
  error_code?: string | null;
  pending_version?: string | null;
  processing?: Summary | null;
  source_key: string;
};
export type Catalogue = {
  items: SourceDocument[];
  next_cursor?: string | null;
};
export type KnowledgeBaseDocumentReceipt = {
  document_id: string;
  error_code?: string | null;
  state: ProcessingStatus;
  task_id: string;
};
export type KnowledgeBaseWorkerBinding = {
  installation_id: string;
  task_queue: string;
};
export type KnowledgeBaseInstance = {
  config: object;
  config_schema: KnowledgeBaseConfiguration;
  created_at: string;
  credential_refs: object;
  definition_description: string;
  definition_id: string;
  definition_name: string;
  folder_id: string;
  id: string;
  interval_seconds?: number | null;
  name: string;
  paused: boolean;
  profile: string;
  space_id: string;
};
export type UpdateInstance = {
  interval_seconds?: number | null;
  paused: boolean;
};
export type StartRun = {
  request_key: string;
};
export type CredentialReply = {
  access_token: string;
  expires_at: string;
};
export type CredentialRequest = {
  configuration_id: string;
  grant_id: string;
  rejected_access_token?: string | null;
};
export type PlatformRole = "platform_admin" | "platform_observer" | "feature_manager" | "prompt_editor";
export type UploadWarningSeverity = "info" | "warning" | "error" | "success";
export type UploadWarning = {
  messages: {
    [key: string]: string;
  };
  severity: UploadWarningSeverity;
};
export type Me = {
  platform_roles: PlatformRole[];
  upload_warning?: UploadWarning | null;
  user_id: string;
  username: string;
};
export type MarketplaceKind = "prompt" | "skill" | "agent";
export type ProposalSpace = Space & {
  marketplace_space_ids: string[];
  /** Ordinary resource placement in this writable space, for proposal and installation pickers. */
  resource_kinds: MarketplaceKind[];
};
export type ProposalSpacePage = {
  items: ProposalSpace[];
  next_cursor: string | null;
};
export type Marketplace = {
  name: string;
  space_id: string;
};
export type MarketplacePage = {
  items: Marketplace[];
  next_cursor: string | null;
};
export type Acceptance = {
  accepted_at: string;
  version: string;
};
export type PersonalExpiry = {
  /** Null for one's own space. Organization admins see only aggregate counts. */
  admin_count?: number | null;
  expires_at: string;
  organization: string;
};
export type OnboardingStatus = {
  acceptance?: Acceptance | null;
  admitted: boolean;
  gcu_version?: string | null;
  personal_expiries?: PersonalExpiry[];
  root_bootstrap_required: boolean;
  user_id: string;
  username: string;
};
export type SsoAssignment = {
  organization_id?: string | null;
};
export type CreatePersonalSpace = {
  organization_id: string;
};
export type Role = "member" | "editor" | "owner" | "analyst" | "organization_admin" | "organization_observer";
export type MySpace = Space & {
  /** A project following a business process: its overview shows it and is its
    landing page. Always false for other kinds. */
  has_process: boolean;
  organization_id: string;
  /** Effective space permissions for navigation. Each operation still checks authorization. */
  permissions?: SpacePermission[];
  /** Roles held directly on this space. */
  roles: Role[];
  /** Whether this space may be selected as the working context. */
  selectable: boolean;
};
export type NoticeSeverity = "info" | "warning" | "error";
export type Notice = {
  body: string;
  created_at: string;
  ends_at: string;
  id: string;
  organization_id: string | null;
  severity: NoticeSeverity;
  starts_at: string;
};
export type NoticePage = {
  items: Notice[];
  next_cursor: string | null;
};
export type NoticeWrite = {
  body: string;
  ends_at: string;
  severity: NoticeSeverity;
  starts_at: string;
};
export type AgentCapabilityKind = "agent";
export type AgentScopePolicy = "admin_gated";
export type AgentEnablement = {
  default_capability_ids: string[];
  default_on: boolean;
  description: string;
  icon: string;
  id: string;
  kind: AgentCapabilityKind;
  name: string;
  public_version?: string | null;
  runtime_id: string;
  source_id: string;
  team_scope: AgentScopePolicy;
  version: string;
};
export type ApplicationMetadata = {
  description: string;
  description_by_lang?: {
    [key: string]: string;
  };
  display_name: string;
  display_name_by_lang?: {
    [key: string]: string;
  };
  icon: string;
  version?: string;
};
export type Application = ApplicationMetadata & {
  api_base_url?: string | null;
  capability_id: string;
  enabled: boolean;
  entry_permission: SpacePermission;
  id: string;
  logical_name: string;
  organization_id: string;
  revision: number;
  source_id: string;
  ui_base_url: string;
};
export type CreateApplication = ApplicationMetadata & {
  api_base_url?: string | null;
  entry_permission?: SpacePermission;
  logical_name: string;
  ui_base_url: string;
};
export type UpdateApplication = ApplicationMetadata & {
  api_base_url?: string | null;
  entry_permission: SpacePermission;
  expected_revision: number;
  ui_base_url: string;
};
export type CapabilityFieldType =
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
export type CapabilityFieldDescription = {
  description?: string | null;
  description_by_lang?: {
    [key: string]: string;
  };
  item_type?: CapabilityFieldType | null;
  key: string;
  max?: number | null;
  min?: number | null;
  required?: boolean;
  scope_private?: boolean | null;
  title: string;
  type: CapabilityFieldType;
};
export type CapabilityExecutionModel = "react" | "graph";
export type PodCapabilityKind = "tool" | "application" | "knowledge_base";
export type PodCapabilityDescriptor = {
  config_fields?: CapabilityFieldDescription[];
  description: string;
  description_by_lang?: {
    [key: string]: string;
  };
  execution_models?: CapabilityExecutionModel[];
  icon: string;
  id: string;
  kind?: PodCapabilityKind;
  name: string;
  name_by_lang?: {
    [key: string]: string;
  };
  public_version?: string | null;
  runtime_id?: string | null;
  source_id?: string | null;
  supports_default_activation?: boolean;
  team_settings_fields?: CapabilityFieldDescription[];
  version: string;
};
export type OfferOrigin = "pod" | "managed_mcp" | "application" | "knowledge_base";
export type AffectedAgentInstance = {
  agent_instance_id: string;
  display_name: string;
  /** Display name of a personal space's owner; null for other spaces. */
  owner_name: string | null;
  space_id: string;
  space_kind: SpaceKind;
  space_name: string;
};
export type CapabilityInventoryOffer = {
  /** Native offer present in its snapshot, or managed connection ready for execution. */
  advertised: boolean;
  /** Immutable application key from the registry; absent for other origins. */
  application_logical_name?: string | null;
  auto_add: boolean;
  capability_id: string;
  /** Enabled for every space of this organization. */
  default_on: boolean;
  descriptor: PodCapabilityDescriptor;
  origin: OfferOrigin;
  /** Browser route derived from the platform-approved pod ingress. */
  route_base_url?: string | null;
  runtime_id?: string | null;
  source_id: string;
  /** Instances that select this offer and may no longer use it. */
  unusable_instances: AffectedAgentInstance[];
  version: string;
};
export type CatalogObservationState = "not_observed" | "observed" | "unavailable";
export type PodTemplateCapability = {
  capability_id: string;
  default_selected: boolean;
  source_agent_id: string;
};
export type CapabilityInventory = {
  capabilities: CapabilityInventoryOffer[];
  checked_at?: string | null;
  enabled: boolean;
  observation: CatalogObservationState;
  observed_at?: string | null;
  origin: OfferOrigin;
  runtime_id?: string | null;
  source_id: string;
  /** Links from the last successful snapshot, all scoped to this runtime. */
  template_capabilities: PodTemplateCapability[];
};
export type SetCapabilityAutoAdd = {
  auto_add: boolean;
};
export type TraceContentAccess = "masked" | "shared" | "local";
export type TraceAvailability = "metadata_only" | "captured" | "partial" | "history_only";
export type TraceChatStreamEnd = "stop_requested" | "disconnected";
export type ConversationTraceSummary = {
  access: TraceContentAccess;
  agent_display_name: string;
  availability: TraceAvailability;
  chat_stream_end?: TraceChatStreamEnd | null;
  content_policy_http_statuses: (number | null)[];
  failure_category?: TraceFailureCategory | null;
  has_active_consent: boolean;
  has_diagnostics: boolean;
  last_error_at?: string | null;
  latest_started_at: string;
  outcome: TraceOutcome;
  outcomes: string[];
  recorded_turn_count: number;
  session_id: string;
  space_kind: SpaceKind;
  support_error_ref?: string | null;
  team_id: string;
  team_name: string;
  title?: string | null;
  user_display_name?: string | null;
  user_id?: string | null;
  username?: string | null;
};
export type TraceCatalogSelectionEntry = {
  access: TraceContentAccess;
  session_id: string;
};
export type ConversationTraceCatalog = {
  conversations: ConversationTraceSummary[];
  next_cursor?: string | null;
  offset?: number | null;
  selection?: TraceCatalogSelectionEntry[] | null;
  total?: number | null;
};
export type TraceConsentFilter = "all" | "shared" | "masked";
export type TraceCatalogSort = "last_error" | "latest" | "title" | "user" | "team" | "outcome" | "consent";
export type DeleteConversationTracesResult = {
  removed: number;
};
export type DeleteConversationTracesRequest = {
  session_ids: string[];
};
export type TraceExportMode = "metadata_only" | "masked_content" | "shared_content";
export type ExportConversationTracesRequest = {
  mode: TraceExportMode;
  session_ids: string[];
};
export type ConversationTraceSettings = {
  degradation_reason?: TraceDegradation | null;
  degraded: boolean;
  enabled: boolean;
  reserved_bytes: number;
  retention_days: number;
  sampling_percent: number;
  storage_cap_bytes: number;
  used_bytes: number;
};
export type ConversationTraceSettingsUpdate = {
  enabled?: boolean | null;
  retention_days?: number | null;
  sampling_percent?: number | null;
  storage_cap_bytes?: number | null;
};
export type TraceTeamOption = {
  name: string;
  team_id: string;
};
export type TraceReportedFailure = {
  content_policy_http_status?: number | null;
  failure_category?: TraceFailureCategory | null;
  support_error_ref: string;
};
export type ConversationTraceTurn = {
  access: TraceContentAccess;
  availability: TraceAvailability;
  call_ids: string[];
  capture_status?: string | null;
  chat_stream_end?: TraceChatStreamEnd | null;
  checkpoint_status: TraceCheckpointStatus;
  content_policy_http_status?: number | null;
  degradation_reason?: TraceDegradation | null;
  duration_ms?: number | null;
  exchange_id: string;
  failure_category?: TraceFailureCategory | null;
  outcome: TraceOutcome;
  reported_failures?: TraceReportedFailure[];
  retained_cutoff?: TraceHistoryBoundary | null;
  span_id?: string | null;
  started_at: string;
  support_error_ref?: string | null;
  trace_id?: string | null;
  turn_number?: number | null;
};
export type ConversationTraceDetail = {
  agent_description?: string | null;
  agent_display_name: string;
  agent_instance_id?: string | null;
  agent_kind?: string | null;
  agent_role?: string | null;
  can_renew_title_consent?: boolean;
  consent_cutoff?: TraceHistoryBoundary | null;
  consent_version?: string | null;
  has_failed_turn: boolean;
  next_cursor?: string | null;
  session_id: string;
  space_kind: SpaceKind;
  team_avatar_image_url?: string | null;
  team_id: string;
  team_name?: string | null;
  title?: string | null;
  turns: ConversationTraceTurn[];
  user_avatar_image_url?: string | null;
  user_display_name?: string | null;
  user_email?: string | null;
  user_first_name?: string | null;
  user_id?: string | null;
};
export type TraceConsentGrant = {
  cutoff: TraceHistoryBoundary;
  grant_id: string;
};
export type TraceConsentState = {
  available_cutoff?: TraceHistoryBoundary | null;
  consent?: TraceConsentGrant | null;
  consent_version?: string | null;
  history_unavailable?: boolean;
};
export type ManualTraceConsentRequest = {
  exchange_id: string;
  expected_version?: string | null;
  last_rank: number;
  /** Reference to the consent obtained outside Fred; never returned in diagnostics. */
  source_note: string;
};
export type TraceCatalogTurnFailure = {
  exchange_id: string;
  http_status?: number | null;
  outcome: string;
  turn_number?: number | null;
};
export type TraceHistoryPart = {
  text?: string | null;
  type: string;
  [key: string]: any;
};
export type TraceHistoryMessage = {
  channel: string;
  exchange_id: string;
  metadata: any;
  parts: TraceHistoryPart[];
  rank: number;
  role: string;
  session_id: string;
  timestamp: string;
};
export type TraceHistoryTranscript = {
  available: boolean;
  messages: TraceHistoryMessage[];
  next_rank?: number | null;
};
export type TraceHttpReplayScheme = "bearer" | "azure_apim" | "unknown";
export type TraceApimKeyHeader = "Ocp-Apim-Subscription-Key" | "TrustNest-Apim-Subscription-Key";
export type TraceHttpReplayAuth = {
  requires_bearer?: boolean;
  scheme: TraceHttpReplayScheme;
  subscription_header?: TraceApimKeyHeader | null;
};
export type TraceHttpBody = {
  complete: boolean;
  data: string;
  decoded?: boolean;
  encoding: string;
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
  version: number;
};
export type TraceMaskedPathPart = string | number;
export type TraceMaskedValueType = "object" | "array" | "string" | "boolean" | "number" | "null";
export type TraceMaskedField = {
  invalid_json?: boolean | null;
  key: string;
  parent: TraceMaskedPathPart[];
  position: number;
  value_type: TraceMaskedValueType;
};
export type TraceMaskedDocument = {
  annotations?: TraceMaskedField[];
  data: any;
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
export type TraceModelCall = {
  call_id: string;
  completeness: TraceHttpCompleteness;
  model?: string | null;
  observed_through_rank?: number | null;
  ref: string;
};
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
  original_id: string;
  replacement_id?: any;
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
  turn_number?: number | null;
};
export type TraceModelOutputState = "complete" | "partial" | "absent" | "unavailable";
export type TraceModelEvidence = {
  input?: TraceModelSnapshot | null;
  matched_results?: {
    [key: string]: any;
  }[];
  normalization?: TraceNormalization[];
  origins?: TraceModelOrigin[];
  output?: TraceModelSnapshot | null;
  output_state: TraceModelOutputState;
  version: number;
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
  encoding: string;
};
export type TraceToolEvidence = {
  input?: any;
  model_result?:
    | {
        [key: string]: any;
      }
    | {
        [key: string]: any;
      };
  output?: any;
  partial?: boolean;
  version: number;
};
export type KnowledgeBaseService = {
  audience: string;
  client_id: string;
  credential_bindings: string[];
  issuer: string;
  organization_id: string;
  revision: number;
  runtime_id: string;
};
export type RegisterKnowledgeBaseService = {
  audience: string;
  client_id: string;
  credential_bindings?: string[];
  issuer: string;
  runtime_id: string;
};
export type UpdateKnowledgeBaseService = {
  credential_bindings: string[];
  expected_revision: number;
};
export type OrganizationModelPolicy = {
  created_at?: string | null;
  created_by?: string | null;
  creation_assistant?: ModelOfferKey | null;
  default?: ModelOfferKey | null;
  embedding?: ModelOfferKey | null;
  /** Set by the first indexing: the corpus keeps this embedding model. */
  embedding_locked: boolean;
  fallback?: ModelOfferKey | null;
  organization_id: string;
  /** Enabled offers derived from organization resource activations. */
  permitted: ModelOfferKey[];
  reranker?: ModelOfferKey | null;
  /** Zero means no saved selection policy. Activations remain independent. */
  revision: number;
  title?: ModelOfferKey | null;
  transcription?: ModelOfferKey | null;
  updated_at?: string | null;
  updated_by?: string | null;
  vision?: ModelOfferKey | null;
};
export type ReplaceModelPolicy = {
  creation_assistant: ModelOfferKey | null;
  default: ModelOfferKey | null;
  embedding: ModelOfferKey | null;
  expected_revision: number;
  fallback: ModelOfferKey | null;
  reranker: ModelOfferKey | null;
  title: ModelOfferKey | null;
  transcription?: ModelOfferKey | null;
  vision: ModelOfferKey | null;
};
export type SingleModelUse = "chat" | "embedding" | "audio_transcription";
export type SingleModel = {
  id: string;
  usage: SingleModelUse;
};
export type CreateModelCatalog = {
  /** Explicitly approved inference root, independent of the catalogue URL. */
  api_root: string;
  dialect: ModelDialect;
  /** Optional models.dev provider ID. Omit to derive it from the source hostname. */
  metadata_provider?: string | null;
  model?: SingleModel | null;
  /** Defaults to true when omitted. */
  models_dev_enabled?: boolean | null;
  name: string;
  platform_terms_url?: string | null;
  /** Catalogue discovery URL. Supply either this or one declared model. */
  url?: string | null;
  wire: ModelWire;
};
export type CreateModelCatalogWrite = {
  /** Explicitly approved inference root, independent of the catalogue URL. */
  api_root: string;
  dialect: ModelDialect;
  /** Optional models.dev provider ID. Omit to derive it from the source hostname. */
  metadata_provider?: string | null;
  model?: SingleModel | null;
  /** Defaults to true when omitted. */
  models_dev_enabled?: boolean | null;
  name: string;
  platform_terms_url?: string | null;
  /** Write-only: the public inventory never returns this value. */
  token: string;
  /** Catalogue discovery URL. Supply either this or one declared model. */
  url?: string | null;
  wire: ModelWire;
};
export type ModelGenerationWire = {
  upstream_model_id: string;
  wire?: ModelWire | null;
};
export type UpdateModelCatalog = {
  expected_revision: number;
  /** Omit to keep the value; null restores hostname-based detection. */
  metadata_provider?: string | null;
  model_wire?: ModelGenerationWire | null;
  /** Omit to keep the synchronization setting. */
  models_dev_enabled?: boolean | null;
  name: string;
  /** Omit to keep the configured link. Null removes it. */
  platform_terms_url?: string | null;
  wire?: ModelWire | null;
};
export type UpdateModelCatalogWrite = {
  expected_revision: number;
  /** Omit to keep the value; null restores hostname-based detection. */
  metadata_provider?: string | null;
  model_wire?: ModelGenerationWire | null;
  /** Omit to keep the synchronization setting. */
  models_dev_enabled?: boolean | null;
  name: string;
  /** Omit to keep the configured link. Null removes it. */
  platform_terms_url?: string | null;
  /** Omit to keep the existing token. A rotation retains the same provider
    account/namespace; another account must be registered as another catalogue. */
  token?: string | null;
  wire?: ModelWire | null;
};
export type ChatProvenance = "source_guarantee" | "api_metadata";
export type ModelLicense = {
  name?: string | null;
  url?: string | null;
};
export type ModelMetadata = {
  /** Accepts a recorded audio file for transcription. Realtime alone is insufficient. */
  audio_transcription?: boolean | null;
  chat?: boolean | null;
  chat_provenance?: ChatProvenance | null;
  context_window_tokens?: number | null;
  display_name?: string | null;
  /** Explicit embedding aptitude from provider, source attestation or a complement; never chat. */
  embedding?: boolean | null;
  license?: ModelLicense | null;
  max_input_tokens?: number | null;
  max_output_tokens?: number | null;
  /** Each known property's origin: provider, models_dev or manual. */
  provenance?: {
    [key: string]: string;
  };
  /** Bounded, provider-reported capabilities for catalogue descriptions only.
    They never grant eligibility for an inference endpoint. */
  provider_capabilities?: {
    [key: string]: boolean;
  };
  /** Source-reported aptitude; absent means unknown, not unsupported. */
  reasoning?: boolean | null;
  reasoning_default?: string | null;
  reasoning_efforts?: string[] | null;
  reasoning_replay?: string | null;
  reasoning_required?: boolean | null;
  /** Format read from assistant responses. */
  reasoning_transport?: string | null;
  /** Format written into subsequent requests. Defaults to the read format if writable. */
  reasoning_write_transport?: string | null;
  /** Organization-owned chat defaults. Discovery never imports provider-supplied request bodies. */
  request_parameters?:
    | {
        [key: string]: any;
      }
    | {
        [key: string]: any;
      };
  rerank?: boolean | null;
  structured_output?: boolean | null;
  tool_calling?: boolean | null;
  /** Source-reported image input; absent means unknown, not unsupported. */
  vision?: boolean | null;
};
export type ReplaceModelComplements = {
  expected_revision: number;
  upstream_model_id: string;
  /** An omitted field follows detection. Null explicitly records an unknown value.
    Provider-confirmed technical fields are locked. The display name can
    always be customized. An empty object resets all. */
  values: {
    [key: string]: any;
  };
};
export type ModelObservation = {
  checked_at?: string | null;
  enabled: boolean;
  /** `models_dev_unavailable` may accompany an otherwise successful provider observation. */
  error_code?: string | null;
  last_success_at?: string | null;
  snapshot_revision: number;
  snapshot_source_revision?: number | null;
  source_id: string;
  source_revision: number;
  state: string;
};
export type ModelUseOptions = {
  chat: boolean;
  embedding: boolean;
  rerank: boolean;
  transcription: boolean;
  unverified: boolean;
  vision: boolean;
};
export type StoredModelOffer = {
  advertised: boolean;
  detected_metadata: ModelMetadata;
  first_seen_at: string;
  last_seen_at: string;
  metadata: ModelMetadata;
  metadata_complements: any;
  metadata_revision: number;
  /** Server-calculated eligibility to authorize an advertised provider offer. */
  selectable: boolean;
  source_id: string;
  upstream_model_id: string;
  uses?: ModelUseOptions;
  /** Effective generation API, including any organization override. */
  wire: ModelWire;
  withdrawn_at?: string | null;
};
export type ModelInventory = {
  /** Public connection settings only; credentials and bindings stay private. */
  api_root: string;
  dialect: ModelDialect;
  managed: boolean;
  metadata_provider?: string | null;
  models_dev_enabled: boolean;
  name: string;
  observation: ModelObservation;
  offers: StoredModelOffer[];
  platform_terms_url?: string | null;
  url?: string | null;
  wire: ModelWire;
};
export type OrganizationModelInventory = {
  /** Only this organization's choices; none is a proof of executability. */
  policy: OrganizationModelPolicy;
  /** Same-origin ingress of the first enabled public chat pod, if configured. */
  reasoning_test_url?: string | null;
  /** Assigned source observations. Presence/chat/discovery are independent of permission. */
  sources: ModelInventory[];
};
export type ReasoningProbeAdmission = {
  inference: InferenceAdmission;
  metadata: ModelMetadata;
  organization_id: string;
  run_id: string;
  subject_id: string;
};
export type ReasoningProbeRequest = {
  connection_only?: boolean;
  key: ModelOfferKey;
  metadata_revision: number;
  snapshot_revision: number;
  source_revision: number;
  values: {
    [key: string]: any;
  };
};
export type ResourceKind = "capability" | "model" | "agent";
export type ResourceTarget = {
  kind: ResourceKind;
  resource_id: string;
  source_id: string;
};
export type TeamScope = "all" | "selected";
export type ResourceActivation = {
  enabled: boolean;
  personal_enabled: boolean;
  personal_supported: boolean;
  revision: number;
  target: ResourceTarget;
  team_ids: string[];
  team_scope: TeamScope;
};
export type ReplaceResourceActivation = {
  enabled: boolean;
  expected_revision: number;
  personal_enabled: boolean;
  target: ResourceTarget;
  team_ids: string[];
  team_scope: TeamScope;
};
export type ActivationTeam = {
  id: string;
  name: string;
};
export type ActivationTeams = {
  next_cursor?: string | null;
  teams: ActivationTeam[];
};
export type ResourceActivations = {
  items: ResourceActivation[];
  next_cursor?: string | null;
};
export type DiscoverableResourceKind = "prompt" | "skill" | "agent";
export type DiscoverableResource = {
  can_read: boolean;
  description?: string | null;
  display_name: string;
  kind: DiscoverableResourceKind;
  resource_id: string;
  space_id: string;
  space_kind: SpaceKind;
  space_name: string;
};
export type ResourceDirectoryPage = {
  items: DiscoverableResource[];
  total: number;
};
export type DocumentCounts = {
  /** Logical original bytes recorded in SQL, not physical storage usage. */
  bytes: number;
  documents: number;
};
export type RoleAssignments = {
  /** Direct (user, space, role) tuples. */
  assignments: number;
  role: Role;
};
export type ProcessingCount = {
  documents: number;
  stage: Stage;
  status: ProcessingStatus;
};
export type PublicationCounts = {
  /** Committed manifest counts; no OpenSearch presence check. */
  chunks: number;
  datasets_with_unknown_rows: number;
  documents: number;
  known_rows: number;
  /** Published datasets/*.parquet artifacts, not SQL tables. */
  tabular_datasets: number;
  /** Null when at least one dataset has no attributable row count. */
  total_rows: number | null;
  vectors: number;
};
export type SupervisionCounts = {
  active: DocumentCounts;
  /** Roles with no direct attribution are omitted (zero). */
  direct_roles: RoleAssignments[];
  /** Union of direct subjects; never sum role columns or child distinct counts. */
  distinct_users: number;
  failed_documents: number;
  /** Remaining SQL documents retired directly or through their owning space. */
  pending_purge: DocumentCounts;
  /** Latest attempt per active document. Missing status/stage pairs mean zero. */
  processing: ProcessingCount[];
  published: PublicationCounts;
};
export type TeamSupervision = {
  /** Includes the team's projects; organization roles are excluded. */
  counts: SupervisionCounts;
  id: string;
  name: string;
};
export type SupervisionTeamsPage = {
  items: TeamSupervision[];
  next_cursor: string | null;
};
export type OrganizationSupervision = {
  active_teams: number;
  /** Collection bounds, not an atomic snapshot of all displayed data. */
  collection_finished_at: string;
  collection_started_at: string;
  organization_direct: SupervisionCounts;
  organization_id: string;
  /** All personal spaces aggregated; no personal identity or space is exposed. */
  personal_total: SupervisionCounts;
  /** UUID ascending, at most 100 teams. Totals never depend on this page. */
  teams: SupervisionTeamsPage;
  teams_total: SupervisionCounts;
  totals: SupervisionCounts;
};
export type TeamSupervisionDetail = {
  collection_finished_at: string;
  collection_started_at: string;
  organization_id: string;
  team: TeamSupervision;
};
export type TeamJoiningMode = "invite_only" | "open";
export type SpaceOwner = {
  display_name: string;
  id: string;
};
export type TeamVisibility = "hidden" | "visible";
export type DiscoverableTeam = {
  can_join: boolean;
  description?: string | null;
  id: string;
  /** Any direct role: every role holder is a member. */
  is_member: boolean;
  joining_mode: TeamJoiningMode;
  /** Distinct subjects holding any direct role. */
  member_count: number;
  name: string;
  /** Direct owners in total; `owners` describes at most four of them. */
  owner_count: number;
  /** Resolved after SQL; an owner the directory cannot describe is omitted. The id
    is the subject the space-scoped user avatar route expects. */
  owners: SpaceOwner[];
  visibility: TeamVisibility;
};
export type TeamDirectoryPage = {
  items: DiscoverableTeam[];
  total: number;
};
export type VectorReindex = {
  cleanup_pending: boolean;
  completed: number;
  completed_at?: string | null;
  created_at: string;
  embedding: ModelOfferKey;
  error_code?: string | null;
  id: string;
  status: string;
  total: number;
};
export type StartVectorReindex = {
  embedding: ModelOfferKey;
  expected_policy_revision: number;
  /** Stable request identity; resubmit the failed operation's ID to resume. */
  id: string;
};
export type PowerPointFileStatus = "pending" | "stored" | "retired";
export type PowerPointFile = {
  agent_instance_id: string | null;
  capability_id: string;
  cleaned_at: string | null;
  error_code: string | null;
  id: string;
  mime: string;
  name: string;
  published_at: string | null;
  request_key: string;
  runtime_id: string | null;
  sha256: string;
  size: number;
  slot: number;
  space_id: string;
  /** Stored means attached in CP, not prepared or activated in the pod. */
  status: PowerPointFileStatus;
};
export type ForkConfirmation = {
  attempt_id: string;
  /** Null attests the COMPLETE preparation, not just a runtime checkpoint copy. */
  error?: string | null;
  warnings?: string[];
};
export type ForkFileStatus = "copied" | "unavailable";
export type ForkFile = {
  source_content_id: string;
  source_document_id: string;
  source_primary_content_id?: string | null;
  /** `copied` or `unavailable`; storage failures remain retryable HTTP errors. */
  status: ForkFileStatus;
  target_content_id?: string | null;
  target_document_id?: string | null;
  target_path?: string | null;
  target_primary_content_id?: string | null;
  target_primary_document_id?: string | null;
  unavailable_code?: string | null;
};
export type ForkFileRequest = {
  attempt_id: string;
  /** A retained delegate result authorizes only files of this source exchange. */
  parent_exchange_id?: string | null;
  source_content_id: string;
  source_document_id: string;
};
export type Readiness = {
  file_warnings: string[];
  files_error: string | null;
  files_ready: boolean;
};
export type ForkDelegation = {
  agent_instance_id: string;
  parent_exchange_id: string;
  session_id: string;
  template_id: string;
};
export type ForkState = "pending" | "ready" | "failed";
export type ForkWork = Readiness & {
  agent_configuration_revision: number;
  agent_instance_id: string;
  attempt_id: string;
  delegations: ForkDelegation[];
  installation_id: string;
  runtime_id: string;
  session_id: string;
  source_exchange_id: string;
  source_session_id: string;
  space_id: string;
  state: ForkState;
  subject_id: string;
  template_id: string;
};
export type CreateSpaceMember = {
  /** Owner, editor, analyst or member. */
  roles: Role[];
  user: string;
};
export type CreateSpace = {
  /** Absent follows the inherited value; zero is immediate purge eligibility. */
  conversation_retention_seconds?: number | null;
  /** Required for a project. */
  description?: string | null;
  joining_mode?: TeamJoiningMode | null;
  kind: SpaceKind;
  /** Initial members, at least one owner, each a member of the parent.
    Creation grants the caller nothing unless listed. */
  members: CreateSpaceMember[];
  name: string;
  parent_id: string;
  visibility?: TeamVisibility | null;
};
export type TeamParameters = {
  description?: string | null;
  joining_mode?: TeamJoiningMode | null;
  name?: string | null;
  visibility?: TeamVisibility | null;
};
export type ConversationRetention = {
  /** NULL inherits; zero is immediate purge eligibility. */
  configured_seconds: number | null;
  effective_seconds: number;
  /** True when `inherited_seconds` is the parent team's configured value. */
  inherited_from_team: boolean;
  /** The parent team's configured value for a project, otherwise the policy. */
  inherited_seconds: number;
  organization_ceiling_seconds: number | null;
};
export type ReplaceConversationRetention = {
  /** NULL restores inheritance; zero requests immediate eligibility. */
  configured_seconds: number | null;
};
export type ActivityKind = "upload" | "processing" | "document_deletion" | "folder_deletion";
export type ActivityStatus = "pending" | "running" | "succeeded" | "failed" | "retrying" | "blocked";
export type DocumentActivity = {
  completed_at?: string | null;
  created_at: string;
  due_at?: string | null;
  error_code?: string | null;
  id: string;
  kind: ActivityKind;
  /** Current name where retained; deletion receipts deliberately retain only identity. */
  name?: string | null;
  profile?: string | null;
  retry_of?: string | null;
  stage?: string | null;
  status: ActivityStatus;
  target_id?: string | null;
};
export type DocumentActivityPage = {
  items: DocumentActivity[];
  next_cursor?: string | null;
  until: string;
};
export type Entry =
  | {
      data: Folder;
      kind: "folder";
    }
  | {
      data: Document;
      kind: "document";
    };
export type Directory = {
  /** For listed documents added from a conversation: its agent's name at that time. */
  agents: {
    [key: string]: string;
  };
  ancestors: Folder[];
  can_write: boolean;
  /** For listed documents linked to the project's process: the deliverables they fill,
    which deleting them leaves not linked. */
  deliverables: {
    [key: string]: FilledDeliverable[];
  };
  /** Paths of the returned documents' folders, only for a search across the space. */
  folder_paths?:
    | {
        [key: string]: string;
      }
    | {
        [key: string]: string;
      };
  items: Entry[];
  limit: number;
  offset: number;
  processing: {
    [key: string]: Summary;
  };
  processing_enabled: boolean;
  total: number;
  /** Display names of the listed documents' `created_by`; unknown users are absent. */
  uploaders: {
    [key: string]: string;
  };
  /** The listed folders that hold at least one folder, so a tree opens only those. */
  with_subfolders: string[];
};
export type EntryOrder = "name_asc" | "name_desc" | "created_asc" | "created_desc" | "size_asc" | "size_desc";
export type TeamJoinLink = {
  expires_at: string;
  token: string;
};
export type RemovalBlocked = "forbidden" | "last_owner" | "child_roles";
export type SpaceMember = {
  /** When the person joined the managed space; absent for a candidate who has not. */
  joined_at?: string | null;
  removal_blocked?: RemovalBlocked | null;
  /** Roles on the managed space, also for candidates from its parent. */
  roles: Role[];
  user: UserSummary;
};
export type SpaceMembers = {
  items: SpaceMember[];
  next_cursor: string | null;
};
export type ProjectCard = DiscoverableTeam & {
  agent_count: number;
  created_at: string;
  /** Resource documents: conversation files and outputs excluded. */
  document_count: number;
  /** Latest conversation, wiki or resource change; none for an untouched project. */
  last_activity_at?: string | null;
  /** Wiki pages, without the rules page and attached files. */
  wiki_page_count: number;
};
export type MarketplaceEntrySummary = {
  can_withdraw: boolean;
  description: string;
  display_name: string;
  entry_id: string;
  kind: MarketplaceKind;
  marketplace_space_id: string;
  origin_name: string;
  package_hash: string;
  proposal_id: string;
  publication_version: number;
  published_at: string;
  /** Total source-prompt uses, including public copies. Zero for other kinds. */
  usage_count: number;
};
export type MarketplaceEntryPage = {
  items: MarketplaceEntrySummary[];
  next_cursor: string | null;
  /** Present with next_cursor only when ordered by usage. */
  next_usage_count: number | null;
};
export type CatalogueSort = "usage";
export type PromptPackage = {
  description?: string | null;
  display_name: string;
  logical_name: string;
  tags: string[];
  text: string;
};
export type SkillPackage = {
  files: {
    [key: string]: string;
  };
  name: string;
};
export type FileMetadata = {
  mime: string;
  name: string;
  sha256: string;
  size: number;
};
export type MarketplaceFile = FileMetadata & {
  document_id: string;
};
export type ExportedCapability = {
  config: {
    [key: string]: any;
  };
  /** Frozen configuration files owned by the marketplace, indexed by the pod's asset key. */
  files: {
    [key: string]: MarketplaceFile;
  };
  schema_version: string;
};
export type ModelOptions = {
  max_tokens?: number | null;
  temperature?: number | null;
  top_p?: number | null;
};
export type AgentPackage = {
  capabilities: {
    [key: string]: ExportedCapability;
  };
  description?: string | null;
  display_name: string;
  logical_name: string;
  model_options: ModelOptions;
  recommended_model?: ModelOfferKey | null;
  role: string;
  runtime_id: string;
  /** Absent in packages exported before starter prompts existed. */
  starter_prompts?: string[];
  /** Absent in older packages: on when they carry no starter prompt. */
  starter_prompts_auto?: boolean | null;
  template_agent_id: string;
  /** Only fields certified exportable by the owning pod, never opaque saved tuning. */
  tuning_field_values: {
    [key: string]: any;
  };
  usage_statement: string;
};
export type MarketplacePackage =
  | {
      content: PromptPackage;
      kind: "prompt";
    }
  | {
      content: SkillPackage;
      kind: "skill";
    }
  | {
      content: AgentPackage;
      kind: "agent";
    };
export type MarketplaceEntryDetail = MarketplaceEntrySummary & {
  package: MarketplacePackage;
};
export type InstallationReceipt = {
  entry_id: string;
  installation_id: string;
  installed_at: string;
  kind: MarketplaceKind;
  package_hash: string;
  proposal_id: string;
  resource_exists: boolean;
  resource_id: string;
  space_id: string;
};
export type InstallOptions =
  | {
      category_id?: string | null;
      kind: "prompt";
      logical_name: string;
    }
  | {
      kind: "skill";
    }
  | {
      display_name: string;
      kind: "agent";
      logical_name?: string | null;
    };
export type InstallRequest = {
  destination_space_id: string;
  options: InstallOptions;
  proposal_id: string;
};
export type MarketplacePromptUseRequest = {
  proposal_id: string;
};
export type WithdrawRequest = {
  expected_publication_version: number;
};
export type ProposalActions = {
  can_cancel: boolean;
  can_decide: boolean;
};
export type ProposalState = "pending" | "approved" | "rejected" | "cancelled";
export type ProposalSummary = {
  actions: ProposalActions;
  decided_at?: string | null;
  decided_by?: string | null;
  decision_reason?: string | null;
  description: string;
  display_name: string;
  entry_id: string;
  kind: MarketplaceKind;
  marketplace_space_id: string;
  origin_name: string;
  package_hash: string;
  proposal_id: string;
  proposing_space_id?: string | null;
  /** Current catalogue version, independent of this proposal's terminal decision. */
  publication_version: number;
  published_proposal_id?: string | null;
  state: ProposalState;
  submitted_at: string;
  submitted_by: string;
};
export type ProposalPage = {
  items: ProposalSummary[];
  next_cursor: string | null;
};
export type MarketplaceProposal = ProposalSummary & {
  package: MarketplacePackage;
};
export type SubmitProposalRequest = {
  /** Absent creates an independent entry. Set explicitly for a replacement proposal. */
  entry_id?: string | null;
  /** Prompt updated_at, skill revision, or agent configuration_revision as a string. */
  expected_revision: string;
  kind: MarketplaceKind;
  source_resource_id: string;
  source_space_id: string;
};
export type ProposalDecisionRequest = {
  approve: boolean;
  expected_publication_version: number;
  reason?: string | null;
};
export type HomeAgent = {
  agent_instance_id: string;
  description?: string | null;
  display_name: string;
  role: string;
  space_id: string;
  space_name: string;
  template_id: string;
};
export type FeaturedHomeAgent = {
  agent: HomeAgent;
  badge?: string | null;
  highlights: string[];
};
export type HomeLayout = "classic" | "advanced";
export type HomeShowcase = {
  ask_agent?: HomeAgent | null;
  featured: FeaturedHomeAgent[];
  layout: HomeLayout;
  recent_agents: HomeAgent[];
  show_responsible_ai: boolean;
  show_trends: boolean;
};
export type HomeAgentPage = {
  items: HomeAgent[];
  next_cursor: string | null;
};
export type AdminHomeAgent = {
  agent?: HomeAgent | null;
  agent_instance_id: string;
  badge?: string | null;
  highlights: string[];
};
export type OrganizationHomeSettings = {
  ask_agent?: AdminHomeAgent | null;
  featured: AdminHomeAgent[];
  layout: HomeLayout;
  show_responsible_ai: boolean;
  show_trends: boolean;
  updated_at?: string | null;
  updated_by?: string | null;
};
export type FeaturedAgentEntry = {
  agent_instance_id: string;
  badge?: string | null;
  highlights: string[];
};
export type SetOrganizationHomeRequest = {
  ask_agent_instance_id?: string | null;
  featured: FeaturedAgentEntry[];
  layout: HomeLayout;
  show_responsible_ai?: boolean | null;
  show_trends?: boolean | null;
};
export type ProcessStatus = "running" | "done" | "no_go";
export type ProjectProgress = {
  /** In that phase, the first activity in progress, else the first neither done nor
    skipped; none for a phase without activities. */
  activity_name: string | null;
  /** The project's latest process event. */
  changed_at: string;
  /** The first undecided checkpoint holding that work, else, with no activity
    left, the first undecided one of that phase (between phases once none is left). */
  pending_checkpoint_name: string | null;
  phase_count: number;
  /** Its position in the process, from 1. */
  phase_index: number | null;
  /** The first phase owed, in process order, neither done nor skipped; none once
    every phase is. */
  phase_name: string | null;
  process_name: string;
  /** Leaves (activities, and phases without any) done or skipped, from 0 to 1. */
  progress: number;
  /** The project; its process page is the project's overview. */
  space_id: string;
  space_name: string;
  status: ProcessStatus;
};
export type InactiveSession = {
  agent_display_name: string;
  agent_instance_id: string;
  session_id: string;
  space_id: string;
  title?: string | null;
  updated_at: string;
};
export type InactiveSessionCursor = {
  session_id: string;
  updated_at: string;
};
export type InactiveSessionPage = {
  items: InactiveSession[];
  next_cursor: InactiveSessionCursor | null;
  /** Every inactive conversation of the person here, all pages together. */
  total: number;
};
export type PersonalRetention = {
  /** Zero disables expiry. Otherwise allow at least one full week of notice. */
  days: number;
};
export type RuntimePromptDefaults = {
  creation_assistant_prompt?: string | null;
  creation_assistant_prompt_revised_at?: string | null;
  platform_instructions?: string | null;
  platform_prompt?: string | null;
  runtime_id: string;
  source_unavailable: boolean;
};
export type CommonPromptSettings = {
  defaults: RuntimePromptDefaults[];
  text: string | null;
  updated_at?: string | null;
  updated_by?: string | null;
};
export type SetCommonPrompt = {
  text: string;
};
export type ModelDiagnostic =
  | "unknown_offer"
  | "not_permitted"
  | "source_disabled"
  | "source_revision_unobserved"
  | "discovery_unavailable"
  | "withdrawn"
  | "chat_not_established"
  | "options_exceed_known_limit";
export type RuntimeModelOffer = {
  /** Necessary known facts only; local support, credentials and connectivity remain unproven. */
  candidate: boolean;
  diagnostics: ModelDiagnostic[];
  key: ModelOfferKey;
  metadata?: ModelMetadata | null;
  observation?: ModelObservation | null;
  permitted: boolean;
  /** New selection writes additionally require successful current discovery (M2). */
  selectable: boolean;
  uses?: ModelUseOptions | null;
};
export type RuntimeModels = {
  default: ModelOfferKey | null;
  /** Union of permitted keys and retained recommendation/default/fallback references. */
  offers: RuntimeModelOffer[];
  options: ModelOptions;
  policy: OrganizationModelPolicy;
  /** Local preference for models that support reasoning. */
  reasoning_default_on: ModelOfferKey[];
  recommendation?: ModelOfferKey | null;
};
export type AssistantSettings = {
  builtin_revised_at: string | null;
  /** Instructions shipped by the platform itself, when the runtimes do not own them. */
  builtin_text: string | null;
  defaults: RuntimePromptDefaults[];
  missing_language_placeholder: boolean;
  model: ModelOfferKey | null;
  models: RuntimeModels;
  reasoning: boolean;
  text: string | null;
  text_updated_at?: string | null;
  text_updated_by?: string | null;
  updated_at?: string | null;
  updated_by?: string | null;
};
export type PatchAssistantSettings = {
  model?: ModelOfferKey | null;
  reasoning?: boolean | null;
  /** Omitted: preserve; null: runtime default; string: save verbatim and date the text. */
  text?: string | null;
};
export type SsoDiscovery = {
  claim: string;
  known_values: string[];
};
export type SsoCondition = {
  claim: string;
  expected_value: string;
};
export type SsoRule = {
  conditions: SsoCondition[];
  match_any: boolean;
};
export type SsoSettings = {
  claims: string[];
  discovery: SsoDiscovery[];
  rule?: SsoRule | null;
};
export type SetSsoRule = {
  rule?: SsoRule | null;
};
export type SetSsoDiscovery = {
  claim: string;
  enabled: boolean;
};
export type AgentInstanceStatus = "enabled" | "disabled";
export type ManagedAgentInstanceSummary = {
  agent_instance_id: string;
  capability_config: {
    [key: string]: {
      [key: string]: any;
    };
  };
  configuration_revision: number;
  created_at: string;
  created_by: string;
  created_by_name?: string | null;
  description?: string | null;
  discoverable: boolean;
  display_name: string;
  logical_name: string;
  model_options?: ModelOptions | null;
  preparation_error: string | null;
  preparation_state: string;
  recommended_model?: ModelOfferKey | null;
  role: string;
  selected_capability_ids?: string[] | null;
  /** Canonical names of selected managed MCP offers, including withdrawn offers. */
  selected_capability_names?: {
    [key: string]: string;
  };
  source_agent_id: string;
  source_runtime_id: string;
  space_id: string;
  starter_prompts: string[];
  /** The creation assistant rewrites the starter prompts when the agent is saved. */
  starter_prompts_auto: boolean;
  /** Operator state only, not runtime availability. */
  status: AgentInstanceStatus;
  template_id: string;
  tuning_field_values: {
    [key: string]: any;
  };
  updated_at: string;
  updated_by: string;
  updated_by_name?: string | null;
  usage_statement: string;
  /** Null until a person reviews the Engagement; the agent cannot be enabled before. */
  usage_validated_at: string | null;
  /** The person who reviewed the Engagement; null with a review time means the
    agent predates the review. */
  usage_validated_by: string | null;
  usage_validated_by_name?: string | null;
};
export type AgentInstancePage = {
  /** Authorized instances in immutable logical-name order; at most 100 rows. */
  items: ManagedAgentInstanceSummary[];
  /** Follow until null. Pages are current reads, not a snapshot. */
  next_cursor: string | null;
};
export type FileChange = {
  expected_file_id?: string | null;
  /** A staged CP receipt for this exact space, logical pod and instance; null removes. */
  file_id?: string | null;
};
export type TuningScalar = string | number | boolean;
export type TuningValue =
  | TuningScalar
  | TuningScalar[]
  | {
      [key: string]: TuningScalar;
    };
export type LibraryEntry = {
  file_id: string;
  label: string;
};
export type LibraryChange = {
  expected_file_ids: string[];
  files: LibraryEntry[];
};
export type CreateAgentInstanceRequest = {
  /** Values for capabilities neither manually selected nor required are ignored. */
  capability_config_values?:
    | {
        [key: string]: {
          [key: string]: any;
        };
      }
    | {
        [key: string]: {
          [key: string]: any;
        };
      };
  /** Omitted/null inherits template defaults; [] selects no optional capabilities. */
  capability_ids?: string[] | null;
  description?: string | null;
  /** Unique within the space, ignoring case. Surrounding whitespace is trimmed. */
  display_name: string;
  /** Immutable space-local reference, independent of the mutable display label.
    Omitted/null generates "agent-" followed by the new instance UUID's 32 hex digits.
    Explicit references are preserved; collisions return 409 agent_name_conflict. */
  logical_name?: string | null;
  model_options?: ModelOptions | null;
  powerpoint?: FileChange | null;
  recommended_model?: ModelOfferKey | null;
  role?: string | null;
  /** Up to 3 suggestions shown under a new conversation's composer.
    Each is trimmed, empty entries are dropped, and each keeps at most 200 characters. */
  starter_prompts?: string[] | null;
  /** Starter prompts written by the creation assistant from the agent's
    instructions. Omitted means on when no starter prompt is given. */
  starter_prompts_auto?: boolean | null;
  /** Canonical UUID returned by this space's template catalog. */
  template_id: string;
  /** All values must match TuningValue before unknown keys are ignored.
    Known values must also match the pod's FieldSpecs. */
  tuning_field_values?:
    | {
        [key: string]: TuningValue;
      }
    | {
        [key: string]: TuningValue;
      };
  usage_statement: string;
  /** True when the author reviewed the Engagement text: the agent is created enabled
    and the author recorded as its reviewer. Otherwise it is created disabled. */
  usage_validated?: boolean | null;
  word_template?: LibraryChange | null;
};
export type AgentProfile = {
  agent_instance_id: string;
  /** Catalog names of the connectors the agent reaches: asking it gives indirect use of them.
    Always empty on the runtime profiles route, which only describes agents to a model. */
  connector_names: string[];
  description: string | null;
  display_name: string;
  /** What the agent does, set by its editor; the display name when unset. */
  role: string;
  runtime_id: string;
  /** The agent's own space: the calling space or one of its ancestors. */
  space_id: string;
  space_kind: SpaceKind;
  space_name: string;
};
export type InheritedAgentInstances = {
  /** Enabled instances of readable ancestor spaces, nearest ancestor first; at most 100 rows.
    A project lists only the team agents it added. */
  items: ManagedAgentInstanceSummary[];
};
export type AgentProfilesRequest = {
  /** The agents to describe, at most 200; empty for every agent callable from the space. */
  agent_instance_ids: string[];
};
export type UpdateAgentInstanceRequest = {
  /** Omitted keeps config for an unchanged selection; null resets selected config. */
  capability_config_values?:
    | {
        [key: string]: {
          [key: string]: any;
        };
      }
    | {
        [key: string]: {
          [key: string]: any;
        };
      };
  /** Omitted keeps selection; null resolves current defaults; [] selects none. */
  capability_ids?: string[] | null;
  /** An empty string is an explicit description. */
  description?: string | null;
  /** Omitted/null preserves the choice. Personal instances stay private. */
  discoverable?: boolean | null;
  /** Omitted/null metadata leaves the saved value unchanged.
    A new display name must remain unique within the space, ignoring case. */
  display_name?: string | null;
  model_options?: ModelOptions | null;
  powerpoint?: FileChange | null;
  recommended_model?: ModelOfferKey | null;
  role?: string | null;
  /** Omitted keeps the saved list; [] clears it; same rules as on creation. */
  starter_prompts?: string[] | null;
  /** Omitted keeps the saved mode. */
  starter_prompts_auto?: boolean | null;
  status?: AgentInstanceStatus | null;
  /** Omitted keeps values; null/{} clears them; an object replaces known values. */
  tuning_field_values?:
    | {
        [key: string]: TuningValue;
      }
    | {
        [key: string]: TuningValue;
      };
  usage_statement?: string | null;
  /** True records the caller as the Engagement's reviewer, at the server time;
    false withdraws the review and disables the agent. A changed
    `usage_statement` without true clears the review and disables the agent.
    Enabling an agent whose Engagement is not reviewed is refused with 409. */
  usage_validated?: boolean | null;
  word_template?: LibraryChange | null;
};
export type AgentMemoryNote = {
  content: string;
  created_at: string;
  /** Who said it: for an approved proposal, its proposer. */
  created_by: string;
  created_by_name: string | null;
  /** Null when the note was added from the agent settings. */
  created_session_id: string | null;
  /** Null while the note is active. */
  forgotten_at: string | null;
  forgotten_by: string | null;
  forgotten_by_name: string | null;
  note_id: string;
  /** Creation date of the first version: the active list keeps edited notes in place. */
  origin_created_at: string;
  /** The note this one replaced; null for a note created from scratch. */
  revises_note_id: string | null;
};
export type AgentMemoryProposalDecision = "approved" | "rejected" | "withdrawn";
export type AgentMemoryProposalKind = "remember" | "edit" | "forget";
export type AgentMemoryProposal = {
  /** The proposed text of a remember or an edit. */
  content: string | null;
  decided_at: string | null;
  decided_by: string | null;
  decided_by_name: string | null;
  decision: AgentMemoryProposalDecision | null;
  kind: AgentMemoryProposalKind;
  /** The note an edit or a forget targets. */
  note_id: string | null;
  proposal_id: string;
  proposed_at: string;
  proposed_by: string;
  proposed_by_name: string | null;
  proposed_session_id: string | null;
  /** The note an approved remember or edit resulted in. */
  result_note_id: string | null;
};
export type AgentMemory = {
  /** Active notes oldest first by original creation, then (on request) the most recently forgotten first. */
  notes: AgentMemoryNote[];
  /** Pending proposals oldest first, then (on request) the most recently decided first. */
  proposals: AgentMemoryProposal[];
};
export type RememberAgentMemoryNoteRequest = {
  /** Trimmed before storage. */
  content: string;
};
export type DecideAgentMemoryProposalRequest = {
  decision: AgentMemoryProposalDecision;
};
export type ChatControlDescriptor = {
  capability_id: string;
  params?:
    | {
        [key: string]: any;
      }
    | {
        [key: string]: any;
      };
  widget: string;
};
export type ExecutionTransport = "sse";
export type ModelPreparationErrorCode =
  | "selection_missing"
  | "offer_unknown"
  | "offer_forbidden"
  | "offer_unavailable"
  | "fallback_unavailable"
  | "reasoning_effort_unsupported";
export type ModelPreparationError = {
  code: ModelPreparationErrorCode;
  message: string;
};
export type PreparationModelOffer = {
  candidate: boolean;
  diagnostics: ModelDiagnostic[];
  key: ModelOfferKey;
  metadata: ModelMetadata | null;
  permitted: boolean;
  reasoning_default_on: boolean;
  /** Effective explicit levels, weakest first; an empty list disables the control. */
  reasoning_efforts: ReasoningEffort[];
  /** The available offer supports the reasoning control. */
  reasoning_enabled: boolean;
  selectable: boolean;
  /** Display name of the catalogue supplying this model. */
  source_name?: string | null;
  /** This selectable offer has no reported usage. Choosing it attempts the requested use. */
  unverified_usage?: boolean;
};
export type PreparationModels = {
  default: ModelOfferKey | null;
  fallback: ModelOfferKey | null;
  offers: PreparationModelOffer[];
  options: ModelOptions;
  recommendation: ModelOfferKey | null;
};
export type SkillAvailability = "available" | "disabled" | "unavailable";
export type PackageSummary = {
  argument_hint?: string | null;
  builtin: boolean;
  description: string;
  disable_model_invocation: boolean;
  name: string;
  user_invocable: boolean;
};
export type SkillSummary = PackageSummary & {
  skill_id: string;
  space_id: string;
  space_name: string;
};
export type SkillCatalog = {
  availability: SkillAvailability;
  policy_supported: boolean;
  revision: string;
  skills: SkillSummary[];
  supported: boolean;
};
export type ExecutionPreparation = {
  agent_configuration_revision: number;
  agent_instance_id: string;
  /** Browser-reachable router of each selected capability that ships one. */
  capability_base_urls: {
    [key: string]: string;
  };
  chat_controls: ChatControlDescriptor[];
  /** Dictation routes to the organization's permitted transcription model for this space. */
  dictation_available: boolean;
  execute_stream_url: string;
  execute_url: string | null;
  execution_transport: ExecutionTransport;
  inference: InferenceSelection | null;
  max_chat_input_chars: number | null;
  /** RFC 6570 Level 1 template; null when this runtime has no durable history. */
  messages_url_template: string | null;
  model_choice: ModelOfferKey | null;
  model_error: ModelPreparationError | null;
  models: PreparationModels;
  runtime_id: string;
  skill_detail_url_template?: string | null;
  skills?: SkillCatalog | null;
  space_id: string;
  /** Durable resume support advertised by the owning runtime; false when absent. */
  supports_hitl: boolean;
  supports_streaming: boolean;
  supports_ui_parts: boolean;
};
export type RequestedReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type RuntimeAgent = {
  /** Saved tuning with only selected capability envelopes, model offers and invocation options.
    No refresh from the catalog; inactive capability settings remain in storage. */
  configuration: any;
  configuration_revision: number;
  configuration_updated_at: string;
  /** Trusted instance display name captured with the admitted execution binding. */
  display_name: string;
  instance_id: string;
  runtime_id: string;
  /** Organization-qualified template identity, distinct from the registry key. */
  template_id: string;
  template_key: string;
};
export type RuntimeAttachment = {
  content_id: string;
  document_id: string;
  mime: string;
  name: string;
};
export type OAuthFlow = "authorization_code" | "id_jag";
export type McpAuthentication =
  | {
      kind: "none";
    }
  | {
      client_id: string;
      credential_binding?: string | null;
      flow: OAuthFlow;
      issuer: string;
      kind: "oauth";
      scopes?: string[];
    }
  | {
      credential_binding: string;
      kind: "bearer";
    }
  | {
      credential_binding: string;
      header: string;
      kind: "api_key";
    };
export type McpConfiguration = {
  allow_insecure_http?: boolean;
  authentication: McpAuthentication;
  url: string;
};
export type OAuthGrantReference = {
  configuration_id: string;
  grant_id: string;
};
export type McpTool = {
  annotations?: any;
  description?: string | null;
  input_schema: any;
  name: string;
  output_schema?: any;
};
export type McpBinding =
  | {
      capability_id: string;
      configuration: McpConfiguration;
      connection_id: string;
      display_name: string;
      kind: "connection";
      oauth_grant?: OAuthGrantReference | null;
      revision: number;
      tools: McpTool[];
    }
  | {
      kind: "knowledge_flow_tabular";
      url: string;
    };
export type RuntimeSpace = {
  id: string;
  kind: SpaceKind;
  /** Canonical organization attachment, not inherited document scope for personal spaces. */
  organization_id: string | null;
  project_id: string | null;
  team_id: string | null;
};
export type SpaceContextSection = {
  kind: SpaceKind;
  name: string;
  space_id: string;
  text: string | null;
};
export type TitleAdmission = {
  attempt_id: string;
  inference: InferenceAdmission;
};
export type RuntimeBinding = {
  agent: RuntimeAgent;
  /** Present only when the agent belongs to an ancestor of `space` (a project's
    team). The agent runs in `space`, which holds the conversation, its files and
    history and gives the context; the agent's own resources, such as its memory,
    and its own documents are reached through its space. */
  agent_space_id?: string | null;
  attachments: RuntimeAttachment[];
  /** The readable conversation space and ancestors, fixed at admission.
    Document publication and lifecycle stay live. */
  authorized_space_ids: string[];
  conversation_id: string | null;
  inference?: InferenceAdmission | null;
  mcp_bindings: McpBinding[];
  models: RuntimeModels;
  /** Organization common text fixed at admission. Null uses the runtime default. */
  platform_prompt: string | null;
  run_id: string | null;
  skill_files?:
    | {
        [key: string]: string;
      }
    | {
        [key: string]: string;
      };
  skills?: SkillCatalog | null;
  /** Where the agent runs: the conversation's space. */
  space: RuntimeSpace;
  /** Business contexts fixed at admission, organization first. Follows the
    conversation's space and names every level once one has a context.
    Omitted when no level has a context. */
  space_contexts?: SpaceContextSection[];
  subject_id: string;
  title?: TitleAdmission | null;
  /** The acting person's own context, fixed at admission; absent when unset. */
  user_context?: string | null;
};
export type PromptUsesRequest = {
  prompt_uses?: PromptUse[];
};
export type DictationTranscript = {
  text: string;
};
export type DictationUpload = {
  file: Blob;
  /** ISO 639-1 code of the speaker's language, such as `fr`. Without it the model guesses. */
  language?: string | null;
};
export type AgentTemplateStatus = "available" | "dependency_unavailable";
export type AgentTemplateSummary = {
  /** Native and compatible managed offers, including configuration descriptors. */
  available_capabilities: {
    [key: string]: any;
  }[];
  capabilities: string[];
  category: string;
  /** Editable destination for a creation draft; absent when the template is ineligible. */
  creation_assistant_prompt_key?: string | null;
  default_capability_ids: string[];
  /** Pod-owned FieldSpecs, including localized defaults and UI hints, unchanged. */
  default_tuning_fields: {
    [key: string]: any;
  }[];
  description: string;
  description_by_lang?:
    | {
        [key: string]: string;
      }
    | {
        [key: string]: string;
      };
  display_name: string;
  /** Current pod input limit, absent when not advertised. */
  max_chat_input_chars?: number | null;
  public_version?: string | null;
  /** Organization-required native tools for this template in the current space. */
  required_capability_ids: string[];
  source_agent_id: string;
  source_runtime_id: string;
  status: AgentTemplateStatus;
  supports_capabilities: boolean;
  /** Complete conversation preparation, including independent files and resource copies. */
  supports_conversation_fork: boolean;
  /** Owning pod advertises durable, single-use human-interrupt resume support. */
  supports_hitl: boolean;
  supports_managed_mcp: boolean;
  tags: string[];
  team_instantiable: boolean;
  template_id: string;
};
export type AgentDraftResult = {
  capability_ids: string[];
  description?: string | null;
  name?: string | null;
  role?: string | null;
  system_prompt: string;
  /** Proposed Engagement text (`usage_statement`), for the agent's security review. */
  usage_statement?: string | null;
};
export type AgentDraftCapabilityCandidate = {
  description?: string;
  id: string;
  name: string;
};
export type AgentDraftRequest = {
  agent_name?: string | null;
  agent_role?: string | null;
  capabilities?: AgentDraftCapabilityCandidate[];
  description: string;
  language?: string;
};
export type AgentDraftAdmission = {
  capability_ids: string[];
  creation_prompt?: string | null;
  inference: InferenceAdmission;
  prompt_key: string;
  run_id: string;
  runtime_id: string;
  space: RuntimeSpace;
  subject_id: string;
  template_id: string;
  template_key: string;
};
export type StarterPromptsResult = {
  starter_prompts: string[];
};
export type StarterPromptsRequest = {
  agent_description?: string | null;
  agent_name?: string | null;
  /** The capabilities the agent has turned on, named in the author's language. */
  capabilities?: AgentDraftCapabilityCandidate[];
  /** The author's interface language; the prompts are written in it. */
  language?: string;
  /** The agent's instructions as edited, saved or not. */
  system_prompt: string;
};
export type SpaceApplication = ApplicationMetadata & {
  api_path?: string | null;
  capability_id: string;
  entry_permission: SpacePermission;
  id: string;
  logical_name: string;
  source_id: string;
  ui_path: string;
};
export type LocalOffer = {
  advertised: boolean;
  capability_id: string;
  descriptor: PodCapabilityDescriptor;
  parent_permitted: boolean;
  permitted: boolean;
};
export type SpaceCapabilityPolicy = {
  offers: LocalOffer[];
  origin: OfferOrigin;
  permitted_ids: string[];
  reachable: boolean;
  restricted: boolean;
  revision: number;
  runtime_id?: string | null;
  source_enabled: boolean;
  source_id: string;
};
export type ReplaceSpaceCapabilityPolicy = {
  expected_revision: number;
  permitted_ids: string[];
  restricted: boolean;
};
export type SpaceContext = {
  /** Null until the space Owner writes a context. */
  text: string | null;
  updated_at: string | null;
  updated_by: string | null;
};
export type SetSpaceContext = {
  /** Trimmed on save; blank text removes the context. */
  text: string;
};
export type AvailableKnowledgeBaseDefinition = {
  credential_bindings: string[];
  definition: Definition;
  runtime_id: string;
};
export type CreateInstance = {
  config: any;
  credential_refs?: {
    [key: string]: string;
  };
  definition_id: string;
  interval_seconds?: number | null;
  name: string;
  paused?: boolean;
  profile: string;
};
export type McpToolChanges = {
  added: string[];
  modified: string[];
  removed: string[];
};
export type McpConnectionView = {
  /** Instances in the owning organization that select this connection. */
  affected_instance_count: number;
  available: boolean;
  capability_id: string;
  checked_at?: string | null;
  configuration: McpConfiguration;
  description: string;
  display_name: string;
  enabled: boolean;
  error_code?: string | null;
  id: string;
  last_success_at?: string | null;
  logical_name: string;
  observation_revision?: number | null;
  observation_state: string;
  observed_by?: string | null;
  observed_tools: McpTool[];
  published_revision?: number | null;
  published_tools: McpTool[];
  revision: number;
  space_id: string;
  tool_changes?: McpToolChanges | null;
};
export type CreateMcpConnection = {
  configuration: McpConfiguration;
  description: string;
  display_name: string;
  logical_name: string;
};
export type UpdateMcpConnection = {
  configuration: McpConfiguration;
  description: string;
  display_name: string;
  enabled: boolean;
  expected_revision: number;
};
export type McpPublication = {
  expected_checked_at: string;
  expected_revision: number;
};
export type McpRevision = {
  expected_revision: number;
};
export type McpCredentialReference = {
  available: boolean;
  client_id?: string | null;
  credential_binding: string;
  issuer?: string | null;
  url: string;
};
export type McpOAuthConnection = {
  connected: boolean;
  connection_id: string;
  display_name: string;
  flow: OAuthFlow;
};
export type McpOAuthRedirect = {
  authorization_url: string;
};
export type McpOAuthStart = {
  return_path: string;
};
export type ReplaceSpaceModelPolicy = {
  default: ModelOfferKey | null;
  disabled: ModelOfferKey[];
  expected_revision: number;
  reasoning_default_on: ModelOfferKey[];
};
export type SpaceModelPolicy = {
  default: ModelOfferKey | null;
  disabled: ModelOfferKey[];
  /** Preference only; organization permission and reported aptitude still apply. */
  reasoning_default_on: ModelOfferKey[];
  revision: number;
};
export type SpaceModels = {
  inherited_default: ModelOfferKey | null;
  /** Public catalogue projection: no connection, credential or ancestor role. */
  models: RuntimeModels;
  parent_permitted: ModelOfferKey[];
  policy: SpaceModelPolicy;
};
export type PowerPointSource = "agent" | "organization" | "builtin";
export type PowerPointResolution = {
  activation_ready: boolean;
  /** Opaque reference owned by the capability on the resolved logical pod. */
  analysis_reference: string | null;
  file: PowerPointFile | null;
  preparation_error: string | null;
  preparation_state: string;
  /** agent, organization, or builtin; no configurable platform default. */
  source: PowerPointSource;
};
export type PowerPointChange = {
  /** Compare-and-swap: omit only when no own file is currently attached. */
  expected_file_id?: string | null;
};
export type PowerPointSettings = {
  config: object;
  current: PowerPointResolution;
  replacement: PowerPointResolution | null;
};
export type PowerPointSettingsChange = {
  config: object;
  expected_file_id?: string | null;
};
export type AgentOrigin = "organization" | "team" | "project" | "process";
export type ResolvedAgent = {
  agent_instance_id: string | null;
  /** The agent exists but waits, disabled, for its Engagement to be
    validated; `missing` is also true and the id points to its page. */
  awaiting_validation: boolean;
  description: string | null;
  display_name: string | null;
  /** Not usable here now (unknown, disabled, unreadable or awaiting its
    Engagement review); the activity stays doable without it. */
  missing: boolean;
  origin: AgentOrigin | null;
  /** As written in the YAML, e.g. `team/analyste-ao`. */
  reference: string;
  /** The agent's short role line, as on its card; none for an agent still to create. */
  role: string | null;
  /** The space holding the agent, whose Agents page shows it. */
  space_id: string | null;
};
export type Severity = "error" | "warning";
export type ProcessDiagnostic = {
  /** 1-based line of the path in the YAML text, when it exists there. */
  line: number | null;
  message: string;
  /** Key path such as `phases[1].activities[0].inputs[0]`; `.` for the document. */
  path: string;
  rule: string;
  severity: Severity;
  /** Closest valid values, for an unknown reference. */
  suggestions: string[];
};
export type WorkFolders = {
  /** A leaf's deliverables folder: `Livrables` or `Deliverables`. None for a parent. */
  deliverables_folder_id: string | null;
  folder_id: string;
  /** A leaf's inputs folder: `Entrants` or `Inputs`. None for a parent. */
  inputs_folder_id: string | null;
};
export type ProcessFolders = {
  /** Checkpoint key -> the folder of its deliverables. */
  checkpoints?: {
    [key: string]: string;
  };
  /** The folder holding the checkpoints' folders, once one has deliverables. */
  decisions_folder_id: string | null;
  /** Phase or activity key -> its folders; keys are unique across the process. */
  work?: {
    [key: string]: WorkFolders;
  };
};
export type ProcessEventEntry = {
  actor: string;
  at: string;
  comment: string | null;
  id: string;
  kind: string;
  target: string | null;
};
export type LinkedDocument = {
  id: string;
  name: string;
};
export type DenialReason = "role_required" | "decider_required";
export type ActionDenial = {
  reason: DenialReason;
  /** The deciding role keys. */
  roles: string[];
};
export type DeniedAction = {
  action: ActionKind;
  denial: ActionDenial;
};
export type CheckpointRecord = {
  comment: string | null;
  /** What a Go with conditions asks for. */
  conditions: string | null;
  /** The day the committee decided, `YYYY-MM-DD`. */
  decided_on: string;
  /** The person who recorded the decision. */
  recorded_by: string;
};
export type CheckpointStatus = "pending" | "go" | "go_with_conditions" | "no_go";
export type CheckpointView = {
  actions: ActionKind[];
  denied: DeniedAction[];
  key: string;
  /** Checkpoints not decided Go that hold its decision, in process order: those
    locking the work holding it, and those it comes after through `needs`. */
  locked_by: string[];
  /** Its `requires` not linked yet, except those of a skipped leaf: shown to the
    committee, never in its way. */
  missing: string[];
  record: CheckpointRecord | null;
  status: CheckpointStatus;
};
export type DeliverableView = {
  document_id: string | null;
  /** True for an expected document coming from outside. */
  expected: boolean;
  /** Listed in `completion.deliverables`, or every deliverable without completion. */
  is_final: boolean;
  key: string;
};
export type InputView = {
  /** It can be worked from now: an expected document linked, a deliverable linked
    and its leaf done or its checkpoint decided. A `document:` input is available while it lives. */
  available: boolean;
  document_id: string | null;
  /** `expected:<key>`, `deliverable:<key>` or `document:<id>`. */
  reference: string;
};
export type ProcessWorkStatus = "todo" | "in_progress" | "done" | "skipped";
export type WorkView = {
  /** What the person can do on a leaf now: any member who can write can. A parent
    has none: its status comes from its activities. */
  actions: ActionKind[];
  /** The numbers of the activities beside it it comes after (its `needs`): the
    order the work is meant to follow, never a lock. */
  after: string[];
  /** The documents a leaf works from: its declared `inputs`, available or not, else
    every available one (see `work_inputs`). None for a parent. */
  inputs: InputView[];
  key: string;
  /** Checkpoints it is behind, not decided Go nor Go with conditions, in process
    order: between phases before its phase, and between activities before it or a
    work above it. While any is listed it is locked with all the work below it. */
  locked_by: string[];
  /** `1`, `1.2`, `1.2.1`: its place in the process, in YAML order. */
  number: string;
  /** Its required activities done or skipped and its checkpoints decided, and how
    many it has of both; 0 and 0 for a leaf. */
  required_done: number;
  required_total: number;
  status: ProcessWorkStatus;
};
export type ProcessView = {
  /** Every checkpoint: between phases first, then between activities in process order. */
  checkpoints: CheckpointView[];
  /** First phase in progress, else the first phase to do that comes after work done. */
  current_phase: string | null;
  deliverables: DeliverableView[];
  /** Phases done or skipped. */
  phases_done: number;
  /** Phases owed: an optional phase nobody started is not. */
  phases_total: number;
  status: ProcessStatus;
  /** Every phase and activity, depth first in process order. */
  work: WorkView[];
};
export type ProcessWikiPages = {
  root_page_id: string | null;
  /** Phase or activity key -> its page. */
  work?: {
    [key: string]: string;
  };
};
export type ProjectProcess = {
  /** Agents advised by the applied revision. */
  agents: ResolvedAgent[];
  applied_revision: number;
  applied_yaml: string;
  /** Validation of the draft, plus warnings for unavailable agents and deciding
    roles without a member. */
  draft_diagnostics: ProcessDiagnostic[];
  /** The draft text differs from the applied revision. */
  draft_differs: boolean;
  draft_revision: number;
  draft_valid: boolean;
  draft_yaml: string;
  /** The process's Resources folders that still exist, by phase or activity key and
    by checkpoint key. */
  folders: ProcessFolders;
  /** Latest 50 events, newest first. */
  journal: ProcessEventEntry[];
  /** Names of the documents linked to deliverables that still exist here. */
  linked_documents: LinkedDocument[];
  role_assignments: {
    [key: string]: string[];
  };
  source_definition_id: string | null;
  source_version: number | null;
  state_revision: number;
  status: ProcessStatus;
  /** Statuses derived from the applied revision and the stored facts. */
  view: ProcessView;
  /** The process's Wiki pages that still exist, by phase or activity key. */
  wiki_pages: ProcessWikiPages;
};
export type ProcessSource = {
  /** A published team version: give `definition_id` and `version`. */
  definition_id?: string | null;
  version?: number | null;
  /** Or the project's own process text, valid in project scope. */
  yaml?: string | null;
};
export type AssociateProcessRequest = {
  /** Keys of `agents` to create as project agents; the others are dropped. */
  create_agents?: string[];
  role_assignments?: {
    [key: string]: string[];
  };
  source: ProcessSource;
};
export type ProcessAssistant = {
  /** The organization's process assistant; its instructions are not shown. */
  agent: ManagedAgentInstanceSummary;
  /** The person's latest conversation about this draft, to resume. */
  session_id: string | null;
};
export type ProcessConversation = {
  session_id: string;
};
export type CreateProcessConversationRequest = {
  /** The team process; omitted in a project. */
  process_id?: string | null;
  /** Chosen by the chat before its first turn, like any conversation; a retry
    with the same identifier returns the same conversation. */
  session_id: string;
};
export type ProcessActionRequest = {
  action: ActionKind;
  /** Required for `decide_no_go` and `reopen_checkpoint`. */
  comment?: string | null;
  decision?: CheckpointDecisionRequest | null;
  /** For `link_deliverable`, a document of this project; omitted removes the link. */
  document_id?: string | null;
  expected_state_revision: number;
  /** Idempotency key: a retry with the same id returns the current process. */
  request_id: string;
  /** Leaf (an activity, or a phase without activities), checkpoint or deliverable key. */
  target?: string | null;
};
export type ApplyProcessRequest = {
  base_revision: number;
  /** Keys of `agents` to create as project agents; the others are dropped. */
  create_agents?: string[];
  expected_corpus: ProcessCorpusPlan;
  expected_plan: ApplyPlan;
  /** Revision and visible consequences accepted from the preview; stale input returns 409. */
  expected_state_revision: number;
};
export type ProcessRole = {
  description?: string | null;
  /** What the role does and answers for, in Markdown: see `Work::guidance`. */
  guidance?: string | null;
  key: string;
  name: string;
};
export type AvailableProcess = {
  /** Agents the process specifies, proposed for creation in the project. */
  agents: AgentSpec[];
  /** Roles that decide at a checkpoint; one left without a member waits for an assignee. */
  deciding_roles: string[];
  definition_id: string;
  description: string | null;
  key: string;
  name: string;
  phases_count: number;
  roles: ProcessRole[];
  team_id: string;
  team_name: string;
  /** Latest published version. */
  version: number;
  yaml: string;
};
export type ProcessDraftSaved = {
  diagnostics: ProcessDiagnostic[];
  draft_revision: number;
  draft_valid: boolean;
};
export type SaveProcessDraftRequest = {
  /** The revision this text was based on; a stale one returns 409. */
  base_revision: number;
  yaml: string;
};
export type AssignProcessRolesRequest = {
  /** Replace holders of the supplied roles only; omitted roles stay unchanged.
    An empty list clears that role. Holders must be project writers. */
  role_assignments: {
    [key: string]: string[];
  };
};
export type ProcessSummary = {
  /** Distinct agents advised by activities. */
  agents_count: number;
  description: string | null;
  /** The draft text differs from the latest published version (true before any). */
  draft_changed_since_publish: boolean;
  draft_valid: boolean;
  id: string;
  /** From the last valid draft. */
  key: string | null;
  latest_version: number | null;
  name: string;
  phases_count: number;
  /** Projects associated with one of its versions. */
  projects_count: number;
  updated_at: string;
};
export type ProcessVersionSummary = {
  published_at: string;
  published_by: string;
  version: number;
};
export type ProcessDetail = {
  /** Agents advised by the draft, resolved in the team. */
  agents: ResolvedAgent[];
  description: string | null;
  /** Validation of the draft, plus a warning per advised agent unavailable here. */
  diagnostics: ProcessDiagnostic[];
  draft_revision: number;
  draft_valid: boolean;
  draft_yaml: string;
  id: string;
  key: string | null;
  name: string;
  published_yaml: string | null;
  updated_at: string;
  /** Newest first. */
  versions: ProcessVersionSummary[];
};
export type CreateProcessRequest = {
  /** Omitted: an empty draft. */
  yaml?: string | null;
};
export type ProcessValidation = {
  diagnostics: ProcessDiagnostic[];
  valid: boolean;
};
export type ProcessScope = "team" | "project";
export type ValidateProcessRequest = {
  scope: ProcessScope;
  yaml: string;
};
export type PublishProcessRequest = {
  base_revision: number;
};
export type PromptCategory = {
  id: string;
  name: string;
  space_id: string;
};
export type PromptCategoryPage = {
  items: PromptCategory[];
  /** Exclusive UUID cursor. Follow until null before displaying category filters. */
  next_cursor: string | null;
};
export type PromptCategoryRequest = {
  /** NFC-normalized, trimmed, nonblank, without control characters. */
  name: string;
};
export type PromptMetadata = {
  category_id: string | null;
  created_at: string;
  created_by: string;
  description: string | null;
  discoverable: boolean;
  display_name: string;
  /** Immutable space-local identity. The slash command is "/" + logical_name. */
  logical_name: string;
  prompt_id: string;
  space_id: string;
  tags: string[];
  updated_at: string;
  updated_by: string;
};
export type PromptSummary = PromptMetadata & {
  is_favorite: boolean;
  /** First 240 characters, selected in PostgreSQL without fetching the full body. */
  text_preview: string;
};
export type PromptPage = {
  /** At most 100 entries, ordered by immutable logical_name in ASCII order. */
  items: PromptSummary[];
  /** Pass as `after` until null, including for search, pickers and command menus.
    Pages are not a snapshot; restart to include concurrent inserts before the cursor. */
  next_cursor: string | null;
};
export type Prompt = PromptMetadata & {
  is_favorite: boolean;
  /** Current full text, preserved verbatim. */
  text: string;
};
export type CreatePromptRequest = {
  /** Optional category belonging to this same space. */
  category_id?: string | null;
  /** Omitted/null means no description. NUL characters are rejected. */
  description?: string | null;
  /** NFC-normalized and trimmed, nonblank, without control characters. */
  display_name: string;
  /** Immutable; "skill" is reserved. Invalid names are rejected, never normalized. */
  logical_name: string;
  /** Up to 20 nonblank labels, each at most 64 characters. NFC-normalized and deduplicated. */
  tags?: string[];
  /** Nonblank text, preserved verbatim. NUL is rejected. */
  text: string;
};
export type UpdatePromptRequest = {
  /** Omitted keeps the category; null removes it. */
  category_id?: string | null;
  /** Omitted keeps the value; null clears it; a string replaces it (including ""). */
  description?: string | null;
  /** Omitted/null keeps the choice. Personal resources cannot be discoverable. */
  discoverable?: boolean | null;
  /** Omitted/null keeps the value. Supplied strings follow creation's label rules. */
  display_name?: string | null;
  /** Omitted/null keeps tags; [] clears them. */
  tags?: string[] | null;
  /** Omitted/null keeps the value; a nonblank string replaces it verbatim. */
  text?: string | null;
};
export type ForkDetails = {
  error: string | null;
  source_exchange_id: string;
  source_session_id: string;
  state: ForkState;
  warnings: string[];
};
export type SessionDetails = {
  agent_configuration_changed: boolean;
  agent_configuration_revision: number;
  agent_deleted: boolean;
  agent_disabled: boolean;
  /** Current name, or the registration snapshot after instance removal. */
  agent_display_name: string;
  agent_instance_id: string;
  /** Space owning the agent: this conversation's space or an ancestor's (a project's
    team). The agent always runs in the conversation's space. */
  agent_space_id: string;
  created_at: string;
  fork: ForkDetails | null;
  /** Public history destination, independent of instance/template execution state.
    Null if this runtime has no enabled, platform-approved public route. */
  messages_url: string | null;
  /** Caller conversation of a delegated call; null for a conversation the person started. */
  parent_session_id: string | null;
  runtime_id: string;
  session_id: string;
  space_id: string;
  template_id: string;
  title: string | null;
  updated_at: string;
};
export type CreateSessionRequest = {
  agent_configuration_revision: number;
  agent_instance_id: string;
  /** Frontend-generated identifier, retained verbatim. */
  session_id: string;
  title?: string | null;
};
export type ConversationSearchCursor = {
  created_at: string;
  session_id: string;
};
export type ConversationSearchRole = "user" | "assistant";
export type ConversationSearchMatch = {
  excerpt: string;
  matching_messages: number;
  message_rank: number;
  message_timestamp: string;
  role: ConversationSearchRole;
  session_id: string;
};
export type ConversationSearchResult = ConversationSearchMatch & {
  agent_display_name: string;
  agent_instance_id: string;
  title: string | null;
};
export type ConversationSearchResponse = {
  history_unavailable: boolean;
  next_page: ConversationSearchCursor | null;
  results: ConversationSearchResult[];
  timed_out: boolean;
};
export type ConversationSearchRequest = {
  before?: ConversationSearchCursor | null;
  limit?: number | null;
  query: string;
};
export type UpdateSessionRequest = {
  /** Omitted/null keeps the current title; an empty string explicitly clears it. */
  title?: string | null;
  /** Last observed activity. Monotonic, capped at server time; omission keeps activity. */
  updated_at?: string | null;
};
export type Attachment = {
  created_at: string;
  document_id: string;
  /** MIME type reported by the client; metadata, not verified. */
  mime: string;
  /** NFC-normalized filename, unique within the conversation. */
  name: string;
  /** Fixed generated image artifact present in the published generation, if any. */
  preview_path: string | null;
  processing: Summary | null;
  /** Documentary eligibility at read time, independent of capability enablement or a running turn. */
  ready: boolean;
  size: number;
};
export type CreateChildSessionRequest = {
  /** Callee agent instance of this space or of one of its ancestors (a project's
    team); the child conversation stays in this space and records the callee's. */
  agent_instance_id: string;
  /** Caller exchange that made the call. */
  parent_exchange_id: string;
  /** Runtime-chosen identifier, derived from the parent exchange and tool call so a
    retried call returns the same conversation. */
  session_id: string;
  /** Set at creation: a child conversation never claims a generated title. */
  title: string;
};
export type ModelUsage = {
  cache_creation_tokens: number;
  cache_read_tokens: number;
  input_tokens: number;
  /** Source identifier of the Weaver catalogue offer; retained after its removal. */
  model_source_id: string;
  output_tokens: number;
  /** Upstream model identifier, 1 to 256 UTF-8 bytes, without surrounding whitespace. */
  upstream_model_id: string;
};
export type UsageReport = {
  /** Complete set of distinct offers consumed during this report (one run); order is irrelevant. */
  models: ModelUsage[];
  /** Time of consumption; at most five minutes ahead of server time. */
  occurred_at: string;
};
export type ConversationFile = {
  content_id: string;
  document_id: string;
  mime: string;
  name: string;
  path: string;
  preview_content_id?: string | null;
  sha256: string;
  size: number;
  updated_at: string;
};
export type FileWrite = {
  content_id: string;
  document_id: string;
};
export type FileWriteTarget = {
  /** Null means create; a write must submit this value unchanged after rendering. */
  current_content_id?: string | null;
};
export type ForkSessionRequest = {
  session_id: string;
  source_exchange_id: string;
};
export type GeneratedTitle = {
  agent_instance_id: string;
  attempt_id: string;
  subject_id: string;
  title: string;
};
export type TraceConsentRequest = {
  exchange_id: string;
  expected_version?: string | null;
  last_rank: number;
};
export type TraceIncidentOffer = {
  capture_available: boolean;
  consent_cutoff?: TraceHistoryBoundary | null;
  consent_version?: string | null;
  cutoff: TraceHistoryBoundary;
  reported: boolean;
};
export type SpaceSkill = {
  discoverable: boolean;
  name: string;
  revision: string;
  skill_id: string;
  space_id: string;
  summary: PackageSummary;
};
export type BTreeMap = {
  [key: string]: string;
};
export type CreateSkill = {
  files: BTreeMap;
  name: string;
};
export type SkillDetail = {
  content: string;
  revision: string;
  skill: SkillSummary;
};
export type PutSkill = {
  /** Omitted/null preserves the saved choice. Personal packages stay private. */
  discoverable?: boolean | null;
  expected_revision?: string | null;
  files: BTreeMap;
};
export type WikiAvailability = {
  /** Human publication authority, independent of the agent writing mode. */
  can_publish: boolean;
  enabled: boolean;
};
export type WikiFreshness = "unspecified" | "fresh" | "stale" | "malformed";
export type WikiSource = {
  author?: string | null;
  id?: string | null;
  last_modified?: string | null;
  resource: string;
  title?: string | null;
};
export type WikiTrust = "unverified";
export type WikiVerification = {
  at: string;
  by: string;
};
export type WikiFormat = {
  aliases: string[];
  body_md: string;
  description?: string | null;
  freshness: WikiFreshness;
  /** Exact source prefix, including delimiters and line endings. Never rebuild YAML from fields. */
  frontmatter_prefix: string;
  page_type: string;
  read_when?: string | null;
  sources: WikiSource[];
  stale_after?: string | null;
  tags: string[];
  trust: WikiTrust;
  /** Publication is not content confirmation. Empty until confirmations exist. */
  verified: WikiVerification[];
};
export type WikiPropertiesPatch = {
  description?: string | null;
  page_type?: string | null;
  tags?: string[] | null;
};
export type PrepareWikiDocumentRequest = {
  content_md: string;
  properties?: WikiPropertiesPatch | null;
};
export type WikiImportPage = {
  parent_path?: string | null;
  path: string;
  title: string;
};
export type WikiImportReport = {
  pages: WikiImportPage[];
  /** Absent for a preview; navigate here only after a committed import. */
  root_slug?: string | null;
};
export type WikiPageSummary = {
  agent_instance_id?: string | null;
  /** The current revision's agent name, as seen in the source conversation. */
  agent_name?: string | null;
  /** Display name of author_user_id, resolved after releasing the transaction. */
  author_name?: string | null;
  /** Author of the current revision, distinct from its publisher or last metadata editor. */
  author_user_id?: string | null;
  /** Catalogue identity and digest of an available, currently published Wiki file copy.
    Null for ordinary pages. Neither field grants access to the private original. */
  document_id?: string | null;
  kind: string;
  /** A file entry's media type and size; null for pages. */
  mime?: string | null;
  page_id: string;
  parent_page_id?: string | null;
  position: number;
  sha256?: string | null;
  size?: number | null;
  slug: string;
  title: string;
  updated_at?: string | null;
  updated_by: string;
  updated_by_name?: string | null;
};
export type WikiPageTree = {
  pages: WikiPageSummary[];
};
export type WikiPageDetail = {
  content_md: string;
  format?: WikiFormat | null;
  /** Why stored ordinary text has no format view (`path: message`); `content_md`
    stays the readable source and the next write must conform. */
  format_error?: string | null;
  /** A file entry's bytes are read through `/wiki/revisions/{revision_id}/content`,
    its PDF preview, when one was copied with it, through `/preview`. */
  has_preview: boolean;
  page: WikiPageSummary;
  revision_id?: string | null;
};
export type CreateWikiPageRequest = {
  content_md?: string;
  parent_page_id?: string | null;
  position?: number;
  title: string;
};
export type UpdateWikiMetadataRequest = {
  move_to_root?: boolean;
  parent_page_id?: string | null;
  position?: number | null;
  title?: string | null;
};
export type WikiConflict = {
  current_content_md: string;
  current_format?: WikiFormat | null;
  current_revision_id?: string | null;
  detail: string;
};
export type UpdateWikiContentRequest = {
  base_revision_id?: string | null;
  content_md: string;
};
export type WikiRevisionSummary = {
  agent_instance_id?: string | null;
  agent_name?: string | null;
  author_user_id: string;
  created_at: string;
  reviewed_at?: string | null;
  reviewed_by?: string | null;
  revision_id: string;
  status: string;
};
export type WikiRevisionList = {
  authors: {
    [key: string]: string;
  };
  contents: {
    [key: string]: string;
  };
  next_cursor?: string | null;
  revisions: WikiRevisionSummary[];
};
export type WikiProposal = {
  agent_instance_id?: string | null;
  agent_name?: string | null;
  author_user_id: string;
  base_revision_id?: string | null;
  content_md: string;
  created_at: string;
  /** Immutable base text shown in the proposal diff, including after publication. */
  current_content_md: string;
  has_preview: boolean;
  /** `page` (new page), `edit` (page text) or `file` (a new file, or a new version
    of the file named by `slug`). */
  kind: string;
  /** The frozen copy of a file proposal; null for pages. */
  mime?: string | null;
  /** The entry changed, or a sibling took the name, since the proposal: not acceptable. */
  outdated: boolean;
  parent_slug?: string | null;
  proposal_id: string;
  size?: number | null;
  slug?: string | null;
  /** `draft` (awaits its author in the conversation), `pending` (awaits an editor)
    or `published`. A refused or withdrawn proposal no longer exists. */
  status: string;
  title: string;
};
export type WikiProposalList = {
  authors: {
    [key: string]: string;
  };
  next_cursor?: string | null;
  proposals: WikiProposal[];
};
export type ProposeWikiEditRequest = {
  base_revision_id: string;
  content_md: string;
  slug: string;
};
export type ProposeWikiFileRequest = {
  base_revision_id?: string | null;
  /** Create or use a page with this name under parent_slug, on confirmation.
    Editors only. The page and the first successful file appear together. */
  destination_title?: string | null;
  /** Exactly one source: a conversation's attachment or output, or a draft. */
  document_id?: string | null;
  draft?: Draft | null;
  /** The content the person read; without it, the content current at the request. */
  expected_content_id?: string | null;
  parent_slug?: string | null;
  slug?: string | null;
  title?: string | null;
};
export type ProposeWikiPageRequest = {
  content_md: string;
  parent_slug?: string | null;
  title: string;
};
export type WikiSearchHit = {
  description?: string | null;
  /** Contextual excerpt, at most 300 characters; PostgreSQL may strip source HTML tags.
    Display as text, never HTML or Markdown. */
  excerpt: string;
  page_id: string;
  page_type: string;
  slug: string;
  title: string;
};
export type WikiSearchResult = {
  hits: WikiSearchHit[];
  /** Candidate position; continue only with this value. No snapshot across writes. */
  next_offset?: number | null;
  /** The 200 candidate ceiling was reached; refine the query. */
  truncated: boolean;
};
export type LibraryFile = {
  file: PowerPointFile;
  label: string;
  preparation_error?: string | null;
  preparation_state: string;
};
export type Library = {
  activation_ready: boolean;
  files: LibraryFile[];
  own_file_ids: string[];
  source: PowerPointSource;
};
export type TeamJoinPreview = {
  team_id: string;
  team_name: string;
};
export type UserContext = {
  /** Null until the person writes a context. */
  text: string | null;
  updated_at: string | null;
};
export type SetUserContext = {
  /** Trimmed on save; blank text removes the context. */
  text: string;
};
export type OnboardingOffer = "none" | "starter" | "discover" | "tutorial-menu";
export type OnboardingResponse = {
  offer: OnboardingOffer;
};
export type OnboardingRequest = {
  automatic: boolean;
  discover_tour_ids?: string[];
  tutorial_menu_hint?: boolean;
};
export type CompleteOnboardingRequest = {
  completed_tours?:
    | {
        [key: string]: number;
      }
    | {
        [key: string]: number;
      };
  skipped: boolean;
};
export type AgentSort = "name" | "created_at:desc" | "updated_at:desc";
export type Language = "en" | "fr";
export type TeamSortMode = "recent" | "alpha";
export type ThemeMode = "light" | "dark" | "system";
export type UserPreferences = {
  agent_sort: AgentSort;
  completed_tours: {
    [key: string]: number;
  };
  initialized: boolean;
  language?: Language | null;
  sidebar_collapsed: boolean;
  team_sort_mode: TeamSortMode;
  theme_mode: ThemeMode;
  ui_theme_id?: string | null;
};
export type PatchUserPreferences = {
  agent_sort?: AgentSort | null;
  completed_tours?:
    | {
        [key: string]: number;
      }
    | {
        [key: string]: number;
      };
  language?: Language | null;
  sidebar_collapsed?: boolean | null;
  team_sort_mode?: TeamSortMode | null;
  theme_mode?: ThemeMode | null;
  ui_theme_id?: string | null;
};
export type Grant = {
  role: PlatformRole;
  user_id: string;
};
export const {
  useGetConversationTraceHistoryAccessQuery,
  useLazyGetConversationTraceHistoryAccessQuery,
  useGetConversationTraceHttpAccessQuery,
  useLazyGetConversationTraceHttpAccessQuery,
  useGetConversationTraceMaskedAccessQuery,
  useLazyGetConversationTraceMaskedAccessQuery,
  useGetConversationTraceModelAccessQuery,
  useLazyGetConversationTraceModelAccessQuery,
  useGetConversationTraceSseAccessQuery,
  useLazyGetConversationTraceSseAccessQuery,
  useGetConversationTraceSseHeaderAccessQuery,
  useLazyGetConversationTraceSseHeaderAccessQuery,
  useGetConversationTraceToolAccessQuery,
  useLazyGetConversationTraceToolAccessQuery,
  useOrganizationRegistryQuery,
  useLazyOrganizationRegistryQuery,
  useCreateOrganizationMutation,
  useSearchOrganizationCandidatesQuery,
  useLazySearchOrganizationCandidatesQuery,
  useGetOrganizationQuery,
  useLazyGetOrganizationQuery,
  useUpdateOrganizationMutation,
  usePlatformUiSettingsQuery,
  useLazyPlatformUiSettingsQuery,
  useSetPlatformUiSettingsMutation,
  useTeamRegistryQuery,
  useLazyTeamRegistryQuery,
  useAgentActionQuery,
  useLazyAgentActionQuery,
  useAcceptAgentActionMutation,
  useRefuseAgentActionMutation,
  useExecuteStreamMutation,
  useMessagesQuery,
  useLazyMessagesQuery,
  useQueryAnalyticsQuery,
  useLazyQueryAnalyticsQuery,
  useAuthorizeDocumentMutation,
  useAuthorizePlatformMutation,
  useAuthorizeScopeMutation,
  useAuthorizeSpaceMutation,
  useBootstrapPlatformAdminMutation,
  useCapabilityPreparationCleanupQuery,
  useLazyCapabilityPreparationCleanupQuery,
  useCapabilityPreparationWorkerQuery,
  useLazyCapabilityPreparationWorkerQuery,
  useCapabilityPreparationContextQuery,
  useLazyCapabilityPreparationContextQuery,
  useCapabilityPreparationCleanedMutation,
  useCapabilityPreparationConfirmMutation,
  useCapabilityPreparationContentQuery,
  useLazyCapabilityPreparationContentQuery,
  useCapabilityPreparationTextAdmissionQuery,
  useLazyCapabilityPreparationTextAdmissionQuery,
  useDeletionStatusQuery,
  useLazyDeletionStatusQuery,
  useCleanupQuery,
  useLazyCleanupQuery,
  useCleanedMutation,
  useRetrievalWorkQuery,
  useLazyRetrievalWorkQuery,
  useConfirmRetrievableMutation,
  useAbandonRetrievalMutation,
  useRetiredCorporaQuery,
  useLazyRetiredCorporaQuery,
  useRetiredCorpusProgressMutation,
  useVectorReindexProgressMutation,
  useVectorReindexWorkMutation,
  useAbandonMutation,
  useClaimMutation,
  useCommitMutation,
  useOriginalQuery,
  useLazyOriginalQuery,
  useVectorsMutation,
  useWorkQuery,
  useLazyWorkQuery,
  useWritesMutation,
  useReceiptQuery,
  useLazyReceiptQuery,
  useAcknowledgeMutation,
  useDeleteDocumentMutation,
  useRenameDocumentMutation,
  useContentQuery,
  useLazyContentQuery,
  useMoveDocumentMutation,
  usePreviewQuery,
  useLazyPreviewQuery,
  useHistoryQuery,
  useLazyHistoryQuery,
  useStartMutation,
  useSetRetrievableMutation,
  useVersionsQuery,
  useLazyVersionsQuery,
  useAddVersionMutation,
  useCopyVersionMutation,
  useVersionContentQuery,
  useLazyVersionContentQuery,
  useCreateFolderMutation,
  useDeleteFolderMutation,
  useRenameFolderMutation,
  useUploadMutation,
  useCopyDocumentMutation,
  usePreflightMutation,
  useMoveFolderMutation,
  useFrontendConfigQuery,
  useLazyFrontendConfigQuery,
  useAcceptTermsMutation,
  useHealthQuery,
  useLazyHealthQuery,
  useImportBlueprintMutation,
  useAdmitTraceTurnMutation,
  useClaimTraceStorageCleanupMutation,
  useAcknowledgeTraceStorageCleanupMutation,
  useGetTraceOwnerHiddenSessionsMutation,
  useReconcileTraceAdmissionMutation,
  useFinalizeTraceTurnMutation,
  useSettleIncrementalTraceStorageMutation,
  useReserveTraceStorageMutation,
  usePublishMutation,
  useContextQuery,
  useLazyContextQuery,
  useClaimKnowledgeBaseRunMutation,
  useCompleteMutation,
  useCatalogueQuery,
  useLazyCatalogueQuery,
  useUploadKnowledgeBaseDocumentMutation,
  useRetractMutation,
  useOutcomeQuery,
  useLazyOutcomeQuery,
  useBindingQuery,
  useLazyBindingQuery,
  useUpdateKnowledgeBaseMutation,
  useKnowledgeBaseRunsQuery,
  useLazyKnowledgeBaseRunsQuery,
  useStartKnowledgeBaseRunMutation,
  useMcpOauthCallbackQuery,
  useLazyMcpOauthCallbackQuery,
  useMcpOauthCredentialMutation,
  useMeQuery,
  useLazyMeQuery,
  useAccessEventsQuery,
  useLazyAccessEventsQuery,
  useMarketplaceProposalSpacesQuery,
  useLazyMarketplaceProposalSpacesQuery,
  useMarketplacesQuery,
  useLazyMarketplacesQuery,
  useOnboardingStatusQuery,
  useLazyOnboardingStatusQuery,
  useApplySsoAssignmentMutation,
  useCreatePersonalSpaceMutation,
  useMySpacesQuery,
  useLazyMySpacesQuery,
  useActiveNoticesQuery,
  useLazyActiveNoticesQuery,
  useCreateNoticeMutation,
  useManageNoticesQuery,
  useLazyManageNoticesQuery,
  useUpdateNoticeMutation,
  useDeleteNoticeMutation,
  useAcknowledgeNoticeMutation,
  useOrganizationAgentsQuery,
  useLazyOrganizationAgentsQuery,
  useOrganizationApplicationsQuery,
  useLazyOrganizationApplicationsQuery,
  useCreateApplicationMutation,
  useUpdateApplicationMutation,
  useOrganizationCapabilitiesQuery,
  useLazyOrganizationCapabilitiesQuery,
  useRefreshOrganizationCapabilitiesMutation,
  useSetOrganizationCapabilityAutoAddMutation,
  useOrganizationCapabilityRevokeImpactQuery,
  useLazyOrganizationCapabilityRevokeImpactQuery,
  useListConversationTracesQuery,
  useLazyListConversationTracesQuery,
  useFlushConversationTraceCapturesMutation,
  useDeleteConversationTracesMutation,
  useExportConversationTracesMutation,
  useGetConversationTraceSettingsQuery,
  useLazyGetConversationTraceSettingsQuery,
  useSetConversationTraceSettingsMutation,
  useListConversationTraceTeamsQuery,
  useLazyListConversationTraceTeamsQuery,
  useGetConversationTraceQuery,
  useLazyGetConversationTraceQuery,
  useRecordTraceConsentMutation,
  useListConversationTraceFailuresQuery,
  useLazyListConversationTraceFailuresQuery,
  useGetConversationTraceHistoryQuery,
  useLazyGetConversationTraceHistoryQuery,
  useListConversationTraceHttpAttemptsQuery,
  useLazyListConversationTraceHttpAttemptsQuery,
  useGetConversationTraceHttpEvidenceQuery,
  useLazyGetConversationTraceHttpEvidenceQuery,
  useGetConversationTraceMaskedEvidenceQuery,
  useLazyGetConversationTraceMaskedEvidenceQuery,
  useListConversationTraceModelCallsQuery,
  useLazyListConversationTraceModelCallsQuery,
  useGetConversationTraceModelEvidenceQuery,
  useLazyGetConversationTraceModelEvidenceQuery,
  useListConversationTraceSpansQuery,
  useLazyListConversationTraceSpansQuery,
  useGetConversationTraceSseFramePageQuery,
  useLazyGetConversationTraceSseFramePageQuery,
  useGetConversationTraceSseHeadersQuery,
  useLazyGetConversationTraceSseHeadersQuery,
  useGetConversationTraceSseIndexPageQuery,
  useLazyGetConversationTraceSseIndexPageQuery,
  useListConversationTraceSseSegmentsQuery,
  useLazyListConversationTraceSseSegmentsQuery,
  useGetConversationTraceSseFrameQuery,
  useLazyGetConversationTraceSseFrameQuery,
  useListConversationTraceToolCallsQuery,
  useLazyListConversationTraceToolCallsQuery,
  useGetConversationTraceToolEvidenceQuery,
  useLazyGetConversationTraceToolEvidenceQuery,
  useOrganizationKnowledgeBaseServicesQuery,
  useLazyOrganizationKnowledgeBaseServicesQuery,
  useRegisterKnowledgeBaseServiceMutation,
  useUpdateKnowledgeBaseServiceMutation,
  useOrganizationModelPolicyQuery,
  useLazyOrganizationModelPolicyQuery,
  useReplaceOrganizationModelPolicyMutation,
  useCreateModelCatalogMutation,
  useUpdateModelCatalogMutation,
  useDeleteModelCatalogMutation,
  useReplaceModelComplementsMutation,
  useRefreshModelSourceMutation,
  useOrganizationModelsQuery,
  useLazyOrganizationModelsQuery,
  useAdmitReasoningProbeMutation,
  useReadResourceActivationQuery,
  useLazyReadResourceActivationQuery,
  useReplaceResourceActivationMutation,
  useListActivationTeamsQuery,
  useLazyListActivationTeamsQuery,
  useListResourceActivationsQuery,
  useLazyListResourceActivationsQuery,
  useOrganizationResourcesQuery,
  useLazyOrganizationResourcesQuery,
  useOrganizationSupervisionQuery,
  useLazyOrganizationSupervisionQuery,
  useTeamSupervisionQuery,
  useLazyTeamSupervisionQuery,
  useOrganizationTeamsQuery,
  useLazyOrganizationTeamsQuery,
  useVectorReindexStatusQuery,
  useLazyVectorReindexStatusQuery,
  useStartVectorReindexMutation,
  usePowerpointUploadReceiptQuery,
  useLazyPowerpointUploadReceiptQuery,
  useConfirmSessionForkMutation,
  useCopySessionForkFileMutation,
  useSessionForkContextQuery,
  useLazySessionForkContextQuery,
  useCreateSpaceMutation,
  useDeleteSpaceMutation,
  useUpdateTeamParametersMutation,
  useGetTeamAvatarQuery,
  useLazyGetTeamAvatarQuery,
  usePutTeamAvatarMutation,
  useDeleteTeamAvatarMutation,
  useTeamConversationRetentionQuery,
  useLazyTeamConversationRetentionQuery,
  useReplaceTeamConversationRetentionMutation,
  useProjectDeletionStatusQuery,
  useLazyProjectDeletionStatusQuery,
  useTeamMetadataQuery,
  useLazyTeamMetadataQuery,
  useTeamDocumentActivityQuery,
  useLazyTeamDocumentActivityQuery,
  useReceiptsQuery,
  useLazyReceiptsQuery,
  useEntriesQuery,
  useLazyEntriesQuery,
  useJoinTeamMutation,
  useTeamJoinLinkQuery,
  useLazyTeamJoinLinkQuery,
  useCreateTeamJoinLinkMutation,
  useRevokeTeamJoinLinkMutation,
  useSpaceMemberCandidatesQuery,
  useLazySpaceMemberCandidatesQuery,
  useSpaceMembersQuery,
  useLazySpaceMembersQuery,
  useRemoveSpaceMemberMutation,
  useTeamProjectsQuery,
  useLazyTeamProjectsQuery,
  useGrantMutation,
  useRevokeMutation,
  useSummaryQuery,
  useLazySummaryQuery,
  useMarketplaceEntriesQuery,
  useLazyMarketplaceEntriesQuery,
  useMarketplaceEntryQuery,
  useLazyMarketplaceEntryQuery,
  useInstallMarketplaceEntryMutation,
  useUseMarketplacePromptMutation,
  useWithdrawMarketplaceEntryMutation,
  useMarketplaceProposalsQuery,
  useLazyMarketplaceProposalsQuery,
  useSubmitMarketplaceProposalMutation,
  useMarketplaceProposalQuery,
  useLazyMarketplaceProposalQuery,
  useCancelMarketplaceProposalMutation,
  useDecideMarketplaceProposalMutation,
  useOrganizationHomeQuery,
  useLazyOrganizationHomeQuery,
  useOrganizationHomeCandidatesQuery,
  useLazyOrganizationHomeCandidatesQuery,
  useOrganizationHomeSettingsQuery,
  useLazyOrganizationHomeSettingsQuery,
  useSetOrganizationHomeMutation,
  useOrganizationHomeProjectsQuery,
  useLazyOrganizationHomeProjectsQuery,
  useInactiveSessionsQuery,
  useLazyInactiveSessionsQuery,
  usePersonalRetentionQuery,
  useLazyPersonalRetentionQuery,
  useSetPersonalRetentionMutation,
  useGetCommonPromptSettingsQuery,
  useLazyGetCommonPromptSettingsQuery,
  usePutCommonPromptSettingsMutation,
  useGetAssistantSettingsQuery,
  useLazyGetAssistantSettingsQuery,
  useResetAssistantPromptMutation,
  usePatchAssistantSettingsMutation,
  useSsoSettingsQuery,
  useLazySsoSettingsQuery,
  useSetSsoRuleMutation,
  useSetSsoDiscoveryMutation,
  useListAgentInstancesQuery,
  useLazyListAgentInstancesQuery,
  useCreateAgentInstanceMutation,
  useListCallableAgentsQuery,
  useLazyListCallableAgentsQuery,
  useListInheritedAgentInstancesQuery,
  useLazyListInheritedAgentInstancesQuery,
  useListTeamAgentCandidatesQuery,
  useLazyListTeamAgentCandidatesQuery,
  useAddTeamAgentMutation,
  useRemoveTeamAgentMutation,
  useAgentProfilesMutation,
  useGetAgentInstanceQuery,
  useLazyGetAgentInstanceQuery,
  useDeleteAgentInstanceMutation,
  useUpdateAgentInstanceMutation,
  useAgentMemoryQuery,
  useLazyAgentMemoryQuery,
  useRememberAgentMemoryNoteMutation,
  useDecideAgentMemoryProposalMutation,
  useForgetAgentMemoryNoteMutation,
  useEditAgentMemoryNoteMutation,
  usePrepareExecutionMutation,
  useResolveRuntimeQuery,
  useLazyResolveRuntimeQuery,
  useAdmitRuntimeMutation,
  useTranscribeAgentAudioMutation,
  useSpaceAgentTemplatesQuery,
  useLazySpaceAgentTemplatesQuery,
  useDraftAgentMutation,
  useAdmitAgentDraftMutation,
  useSuggestStarterPromptsMutation,
  useSpaceApplicationsQuery,
  useLazySpaceApplicationsQuery,
  useSpaceCapabilityPoliciesQuery,
  useLazySpaceCapabilityPoliciesQuery,
  useReplaceSpaceCapabilityPolicyMutation,
  useGetSpaceContextQuery,
  useLazyGetSpaceContextQuery,
  usePutSpaceContextMutation,
  useGetSpaceContextChainQuery,
  useLazyGetSpaceContextChainQuery,
  useAvailableKnowledgeBaseDefinitionsQuery,
  useLazyAvailableKnowledgeBaseDefinitionsQuery,
  useSpaceKnowledgeBasesQuery,
  useLazySpaceKnowledgeBasesQuery,
  useCreateKnowledgeBaseMutation,
  useMarketplaceInstallationQuery,
  useLazyMarketplaceInstallationQuery,
  useMcpConnectionsQuery,
  useLazyMcpConnectionsQuery,
  useCreateMcpConnectionMutation,
  useUpdateMcpConnectionMutation,
  usePublishMcpConnectionMutation,
  useTestMcpConnectionMutation,
  useMcpCredentialsQuery,
  useLazyMcpCredentialsQuery,
  useListMcpOauthConnectionsQuery,
  useLazyListMcpOauthConnectionsQuery,
  useStartMcpOauthConnectionMutation,
  useDisconnectMcpOauthConnectionMutation,
  useReplaceSpaceModelPolicyMutation,
  useSpaceModelsQuery,
  useLazySpaceModelsQuery,
  useResolvePowerpointTemplateQuery,
  useLazyResolvePowerpointTemplateQuery,
  useUploadPowerpointTemplateMutation,
  useRemovePowerpointTemplateMutation,
  useRerunPowerpointTemplateMutation,
  useGetPowerpointSettingsQuery,
  useLazyGetPowerpointSettingsQuery,
  usePutPowerpointSettingsMutation,
  useDownloadPowerpointTemplateQuery,
  useLazyDownloadPowerpointTemplateQuery,
  useProcessGetProjectQuery,
  useLazyProcessGetProjectQuery,
  useProcessAssociateMutation,
  useProcessAssistantGetQuery,
  useLazyProcessAssistantGetQuery,
  useProcessAssistantCreateConversationMutation,
  useProcessActMutation,
  useProcessOpenActivityPageMutation,
  useProcessApplyMutation,
  useProcessPreviewApplyMutation,
  useProcessAvailableQuery,
  useLazyProcessAvailableQuery,
  useProcessSaveProjectDraftMutation,
  useProcessAssignRolesMutation,
  useProcessListQuery,
  useLazyProcessListQuery,
  useProcessCreateMutation,
  useProcessValidateMutation,
  useProcessGetQuery,
  useLazyProcessGetQuery,
  useProcessArchiveMutation,
  useProcessSaveDraftMutation,
  useProcessPublishMutation,
  useListPromptCategoriesQuery,
  useLazyListPromptCategoriesQuery,
  useCreatePromptCategoryMutation,
  useDeletePromptCategoryMutation,
  useRenamePromptCategoryMutation,
  useListPromptsQuery,
  useLazyListPromptsQuery,
  useCreatePromptMutation,
  useGetPromptQuery,
  useLazyGetPromptQuery,
  useDeletePromptMutation,
  useUpdatePromptMutation,
  useAddPromptFavoriteMutation,
  useRemovePromptFavoriteMutation,
  useListSessionsQuery,
  useLazyListSessionsQuery,
  useCreateSessionMutation,
  useSearchSessionsMutation,
  useGetSessionQuery,
  useLazyGetSessionQuery,
  useDeleteSessionMutation,
  useUpdateSessionMutation,
  useListAttachmentsQuery,
  useLazyListAttachmentsQuery,
  useUploadAttachmentMutation,
  useDeleteAttachmentMutation,
  useDownloadAttachmentQuery,
  useLazyDownloadAttachmentQuery,
  useCreateChildSessionMutation,
  useRecordUsageMutation,
  useListConversationFilesQuery,
  useLazyListConversationFilesQuery,
  useWriteConversationFileMutation,
  useFileWriteTargetQuery,
  useLazyFileWriteTargetQuery,
  useDownloadConversationFileQuery,
  useLazyDownloadConversationFileQuery,
  usePreviewConversationFileQuery,
  useLazyPreviewConversationFileQuery,
  useCreateSessionForkMutation,
  useRecordTitleMutation,
  useRecordSessionPromptUsesMutation,
  useGetTraceConsentQuery,
  useLazyGetTraceConsentQuery,
  useSetTraceConsentMutation,
  useRevokeTraceConsentMutation,
  useGetTraceIncidentOfferQuery,
  useLazyGetTraceIncidentOfferQuery,
  useShareTraceIncidentMutation,
  useRecordChatStreamStopMutation,
  useListSkillsQuery,
  useLazyListSkillsQuery,
  useCreateSkillMutation,
  useSkillScopeQuery,
  useLazySkillScopeQuery,
  usePreviewSkillQuery,
  useLazyPreviewSkillQuery,
  useGetSkillQuery,
  useLazyGetSkillQuery,
  usePutSkillMutation,
  useDeleteSkillMutation,
  useGetUserAvatarQuery,
  useLazyGetUserAvatarQuery,
  useWikiAvailabilityQuery,
  useLazyWikiAvailabilityQuery,
  usePrepareWikiDocumentMutation,
  useImportWikiMutation,
  useWikiPagesQuery,
  useLazyWikiPagesQuery,
  useCreateWikiPageMutation,
  useWikiPageQuery,
  useLazyWikiPageQuery,
  useDeleteWikiPageMutation,
  usePatchWikiPageMutation,
  useWriteWikiPageMutation,
  useWikiRevisionsQuery,
  useLazyWikiRevisionsQuery,
  useRestoreWikiRevisionMutation,
  useWikiProposalsQuery,
  useLazyWikiProposalsQuery,
  useProposeWikiEditMutation,
  useProposeWikiFileMutation,
  useProposeWikiPageMutation,
  useWikiProposalQuery,
  useLazyWikiProposalQuery,
  useWithdrawWikiProposalMutation,
  useAcceptWikiProposalMutation,
  useSubmitWikiProposalMutation,
  useWikiRevisionFileQuery,
  useLazyWikiRevisionFileQuery,
  useWikiRulesQuery,
  useLazyWikiRulesQuery,
  useWriteWikiRulesMutation,
  useWikiSearchQuery,
  useLazyWikiSearchQuery,
  useResolveWordTemplateLibraryQuery,
  useLazyResolveWordTemplateLibraryQuery,
  useSaveWordTemplateLibraryMutation,
  useUploadWordTemplateMutation,
  usePreviewTeamJoinLinkQuery,
  useLazyPreviewTeamJoinLinkQuery,
  useRedeemTeamJoinLinkMutation,
  useGetMyAvatarQuery,
  useLazyGetMyAvatarQuery,
  usePutMyAvatarMutation,
  useDeleteMyAvatarMutation,
  useGetMyContextQuery,
  useLazyGetMyContextQuery,
  usePutMyContextMutation,
  useBeginOnboardingMutation,
  useCompleteOnboardingMutation,
  useGetMyPreferencesQuery,
  useLazyGetMyPreferencesQuery,
  usePatchMyPreferencesMutation,
  useListPlatformRolesQuery,
  useLazyListPlatformRolesQuery,
  useGrantPlatformRoleMutation,
  useRevokePlatformRoleMutation,
} = injectedRtkApi;
