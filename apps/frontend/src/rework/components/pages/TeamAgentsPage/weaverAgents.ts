// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { TFunction } from "i18next";
import type {
  CreateAgentInstanceRequest,
  ManagedAgentInstanceSummary,
  MySpace,
  UpdateAgentInstanceRequest,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { AgentFormPayload } from "./AgentFormModal/AgentFormModal";

export function resolveAgentSpace(spaces: MySpace[] | undefined, routeId: string | undefined) {
  // Navigation uses canonical ids. Only the established personal alias is resolved by context.
  const space = spaces?.find((item) => (routeId === "personal" ? item.kind === "personal" : item.id === routeId));
  return space && (space.kind === "team" || space.kind === "project" || space.kind === "personal") ? space : undefined;
}

export function agentErrorText(error: unknown, t: TFunction): string {
  const code = (error as { data?: { code?: string } } | null)?.data?.code;
  if (code === "agent_capability_unavailable") return t("rework.weaverAgents.errors.capabilityUnavailable");
  if (code === "agent_engagement_not_validated") return t("rework.weaverAgents.errors.engagementNotValidated");
  const status = (error as { status?: number | string } | null)?.status;
  const key =
    typeof status === "number"
      ? ({ 401: "unauthorized", 403: "forbidden", 404: "notFound", 409: "conflict", 422: "validation" }[status] ??
        (status >= 500 ? "server" : "unexpected"))
      : status === "FETCH_ERROR" || status === "TIMEOUT_ERROR"
        ? "network"
        : "unexpected";
  const detail = (error as { data?: { detail?: unknown } } | null)?.data?.detail;
  return t(`rework.weaverAgents.errors.${key}`) + (status === 422 && typeof detail === "string" ? ` ${detail}` : "");
}

export function createAgentRequest(payload: AgentFormPayload): CreateAgentInstanceRequest {
  return {
    template_id: payload.templateId,
    display_name: payload.displayName,
    role: payload.role || undefined,
    description: payload.description,
    usage_statement: payload.usageStatement,
    usage_validated: payload.usageValidated,
    starter_prompts: payload.starterPrompts,
    starter_prompts_auto: payload.starterPromptsAuto,
    tuning_field_values: payload.tuningFieldValues as CreateAgentInstanceRequest["tuning_field_values"],
    capability_ids: payload.selectedCapabilityIds,
    capability_config_values: payload.capabilityConfigValues,
    recommended_model: payload.recommendedModel ?? undefined,
  };
}

/** Only an agent whose Engagement a person reviewed can be enabled. */
export function engagementValidated(instance: Pick<ManagedAgentInstanceSummary, "usage_validated_at">) {
  return !!instance.usage_validated_at;
}

export function hasTuningChanges(
  values: ManagedAgentInstanceSummary["tuning_field_values"],
  saved: ManagedAgentInstanceSummary["tuning_field_values"],
) {
  return values !== saved && JSON.stringify(values) !== JSON.stringify(saved);
}

/** Same ids, in any order. */
export function capabilitySelectionChanged(next: string[], previous: string[]) {
  return next.length !== previous.length || next.some((id) => !previous.includes(id));
}

export function updateAgentRequest(
  payload: AgentFormPayload,
  saved: ManagedAgentInstanceSummary,
): UpdateAgentInstanceRequest {
  const request: UpdateAgentInstanceRequest = {};
  if (JSON.stringify(payload.recommendedModel) !== JSON.stringify(saved.recommended_model ?? null)) {
    request.recommended_model = payload.recommendedModel;
  }
  if (payload.displayName !== saved.display_name) request.display_name = payload.displayName;
  if (payload.role !== saved.role) request.role = payload.role;
  if (payload.description !== (saved.description ?? "")) request.description = payload.description;
  if (payload.discoverable !== undefined && payload.discoverable !== saved.discoverable)
    request.discoverable = payload.discoverable;
  if (payload.usageStatement !== saved.usage_statement) request.usage_statement = payload.usageStatement;
  // A changed text needs a new review in the same save, or the server clears it.
  if (request.usage_statement !== undefined || payload.usageValidated !== engagementValidated(saved))
    request.usage_validated = payload.usageValidated;
  if (JSON.stringify(payload.starterPrompts) !== JSON.stringify(saved.starter_prompts))
    request.starter_prompts = payload.starterPrompts;
  if (payload.starterPromptsAuto !== saved.starter_prompts_auto)
    request.starter_prompts_auto = payload.starterPromptsAuto;
  // The form retains the saved objects until edited. Omission preserves opaque values
  // and settings the current backend cannot yet change.
  if (hasTuningChanges(payload.tuningFieldValues, saved.tuning_field_values)) {
    request.tuning_field_values = payload.tuningFieldValues as UpdateAgentInstanceRequest["tuning_field_values"];
  }
  // As in Swift, a template with an inventory resubmits its selection for pod validation.
  if (
    payload.templateHasCapabilities ||
    capabilitySelectionChanged(payload.selectedCapabilityIds, saved.selected_capability_ids ?? [])
  ) {
    request.capability_ids = payload.selectedCapabilityIds;
    request.capability_config_values = payload.capabilityConfigValues;
  }
  return request;
}
