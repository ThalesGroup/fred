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

import type {
  ChatControlDescriptor,
  ModelOfferKey,
  OrganizationModelPolicy,
  PreparationModels,
  PreparationModelOffer,
  ReplaceModelPolicy,
} from "../../../slices/controlPlane/controlPlaneOpenApi";

import type { RuntimeContext } from "../../../slices/runtime/runtimeOpenApi";

export type ComposerReasoningEffort = NonNullable<RuntimeContext["reasoning_effort"]>;

// A lossless UI key, never a profile or a model name inferred from a label.
export const modelChoiceKey = (key: ModelOfferKey): string => JSON.stringify([key.source_id, key.upstream_model_id]);

export function modelPolicyUpdate(
  policy: OrganizationModelPolicy,
  change: Partial<Omit<ReplaceModelPolicy, "expected_revision">>,
): ReplaceModelPolicy {
  return {
    expected_revision: policy.revision,
    default: policy.default ?? null,
    fallback: policy.fallback ?? null,
    title: policy.title ?? null,
    creation_assistant: policy.creation_assistant ?? null,
    embedding: policy.embedding ?? null,
    vision: policy.vision ?? null,
    reranker: policy.reranker ?? null,
    // Omitted transcription preserves the saved choice on the server.
    ...change,
  };
}

export function parseModelChoice(value: string): ModelOfferKey {
  const key: unknown = JSON.parse(value);
  if (!Array.isArray(key) || key.length !== 2 || key.some((part) => typeof part !== "string" || !part)) {
    throw new Error("The saved model choice must be selected again");
  }
  return { source_id: key[0], upstream_model_id: key[1] };
}
export function recommendedModelRow(models: PreparationModels | undefined): PreparationModelOffer | undefined {
  const key = models?.recommendation ?? models?.default;
  return key ? models?.offers.find((row) => modelChoiceKey(row.key) === modelChoiceKey(key)) : undefined;
}
export function currentModelRow(
  models: PreparationModels | undefined,
  choice: string | null,
): PreparationModelOffer | undefined {
  return choice ? models?.offers.find((row) => modelChoiceKey(row.key) === choice) : recommendedModelRow(models);
}
export function offersReasoning(
  controls: readonly ChatControlDescriptor[],
  models: PreparationModels | undefined,
  choice: string | null,
): boolean {
  const offer = currentModelRow(models, choice);
  return (
    offer?.reasoning_enabled === true &&
    offer.reasoning_efforts.length > 0 &&
    controls.some((control) => control.widget === "reasoning_toggle")
  );
}
/** Resolve a saved choice against the current preparation, including after a model refresh. */
export function effectiveReasoningEffort(
  offer: PreparationModelOffer | undefined,
  choice: ComposerReasoningEffort | null,
): ComposerReasoningEffort {
  if (!offer?.reasoning_enabled || !offer.reasoning_efforts.length) return "none";
  const levels = offer.reasoning_efforts;
  if (choice && choice !== "none" && levels.includes(choice)) return choice;
  if (!offer.metadata?.reasoning_required && (choice === "none" || !offer.reasoning_default_on)) return "none";
  // Preparation orders the allowed levels from weakest to strongest.
  return levels.find((level) => level === offer.metadata?.reasoning_default) ?? levels[levels.length - 1];
}

export function offerModelName(offer: PreparationModelOffer): string {
  return offer.metadata?.display_name ?? offer.key.upstream_model_id;
}

export function offerLabel(offer: PreparationModelOffer): string {
  const modelName = offerModelName(offer);
  return offer.source_name ? `${modelName} (${offer.source_name})` : modelName;
}

export function reportedUsageFirst<T>(models: T[], unverified: (model: T) => boolean | undefined): T[] {
  return [...models].sort((a, b) => Number(!!unverified(a)) - Number(!!unverified(b)));
}

export function modelUsageNotice(unverified: boolean | undefined, tooltip: string) {
  return unverified ? { icon: { category: "outlined", type: "info" } as const, tooltip } : {};
}
