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

import { activityNumbers, type ProcessDefinition } from "@rework/components/pages/ProcessPages/processYaml";

/** What `propose_deliverable_link` asks, read from the gate's argument preview. */
export interface DeliverableLinkArgs {
  /** The activity by its number ("1.2") or its key. */
  activity: string;
  deliverable: string;
  documentId: string;
}

/** The proposal named for a person: activity number and names from the applied process. */
export interface ResolvedDeliverableLink {
  number: string;
  activityName: string;
  deliverableKey: string;
  deliverableName: string;
}

/** The three short arguments always survive the preview's 1 200-character cut. */
export function linkArgsFrom(preview: string | undefined): DeliverableLinkArgs | null {
  if (!preview) return null;
  try {
    const args = JSON.parse(preview) as Record<string, unknown>;
    const { activity, deliverable, document_id } = args;
    if (typeof activity !== "string" || typeof deliverable !== "string" || typeof document_id !== "string") {
      return null;
    }
    return { activity: activity.trim(), deliverable: deliverable.trim(), documentId: document_id };
  } catch {
    return null;
  }
}

/** Finds the activity by number or key, and the deliverable among its own, as the server does. */
export function resolveDeliverableLink(
  definition: ProcessDefinition,
  args: DeliverableLinkArgs,
): ResolvedDeliverableLink | null {
  const numbers = activityNumbers(definition);
  for (const phase of definition.phases) {
    for (const activity of phase.activities) {
      const number = numbers.get(activity.key) ?? "";
      if (activity.key !== args.activity && number !== args.activity) continue;
      const deliverable = activity.deliverables.find((entry) => entry.key === args.deliverable);
      if (!deliverable) return null;
      return {
        number,
        activityName: activity.name,
        deliverableKey: deliverable.key,
        deliverableName: deliverable.name,
      };
    }
  }
  return null;
}
