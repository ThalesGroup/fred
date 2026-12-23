// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import type {
  AgentTemplateSummary,
  ManagedAgentInstanceSummary,
  MySpace,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";

export const SPACE_A = "00000000-0000-0000-0000-000000000001";
export const SPACE_B = "00000000-0000-0000-0000-000000000002";
export const TEMPLATE: AgentTemplateSummary = {
  template_id: "00000000-0000-0000-0000-000000000003",
  source_runtime_id: "pod",
  source_agent_id: "custom",
  display_name: "Custom",
  description: "Template description",
  status: "available",
  category: "assistant",
  tags: [],
  capabilities: [],
  default_capability_ids: [],
  required_capability_ids: [],
  available_capabilities: [],
  supports_capabilities: true,
  supports_managed_mcp: true,
  supports_hitl: true,
  supports_conversation_fork: false,
  team_instantiable: true,
  default_tuning_fields: [
    { key: "temperature", type: "number", title: "Temperature", default: 0.8 },
    { key: "prompt", type: "prompt", title: "Prompt", default: "CATALOG DEFAULT", ui: { group: "Prompts" } },
  ],
};
export const INSTANCE: ManagedAgentInstanceSummary = {
  configuration_revision: 1,
  discoverable: false,
  preparation_state: "ready",
  preparation_error: null,
  agent_instance_id: "00000000-0000-0000-0000-000000000004",
  space_id: SPACE_A,
  template_id: TEMPLATE.template_id,
  source_runtime_id: "pod",
  source_agent_id: "custom",
  logical_name: "saved-agent",
  display_name: "Saved Agent",
  role: "Analyst",
  description: "Saved description",
  usage_statement: "Internal use",
  usage_validated_at: "2026-10-25T10:00:00Z",
  usage_validated_by: "author",
  starter_prompts: [],
  starter_prompts_auto: true,
  status: "enabled",
  tuning_field_values: { temperature: 0, prompt: "SAVED PROMPT", hidden: { retained: true } },
  selected_capability_ids: null,
  capability_config: { legacy: { schema_version: 7, config: { preserve: true } } },
  created_at: "2026-10-25T10:00:00Z",
  updated_at: "2026-10-25T10:00:00Z",
  created_by: "author",
  updated_by: "author",
};
export const SPACES: MySpace[] = [SPACE_A, SPACE_B].map((id, index) => ({
  selectable: true,
  id,
  name: index ? "Personal" : "Team",
  kind: index ? "personal" : "team",
  parent_id: null,
  path: [id],
  description: null,
  personal_owner: index ? "reader" : null,
  organization_id: "org",
  roles: ["member"],
  has_process: false,
}));
