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

// The `team_wiki` capability's UI half: one approval-card renderer.
//
// No side panel and no chat part — the wiki has its own page in the team
// navigation, and what an agent contributes reaches the user through the
// approval gate rather than through a card in the conversation.

import type { CapabilityUiPlugin } from "../types";
import { WikiProposalReview } from "./WikiProposalReview";

export const teamWikiCapability: CapabilityUiPlugin = {
  id: "team_wiki",
  // Keyed by the gated tool's name — the one call a human signs off on.
  hitlRenderers: {
    wiki_submit_proposal: {
      Component: WikiProposalReview,
      presentation: {
        titleKey: "rework.wiki.proposal.approval.title",
        questionKey: "rework.wiki.proposal.approval.question",
        choiceLabelKeys: {
          proceed: "rework.wiki.proposal.approval.confirm",
          cancel: "rework.wiki.proposal.approval.decline",
        },
      },
    },
  },
};

/** Notes share the Wiki proposal protocol, while keeping their own audience. */
export const agentNotesCapability: CapabilityUiPlugin = {
  id: "agent_notes",
  hitlRenderers: {
    agent_notes_submit_proposal: {
      Component: WikiProposalReview,
      presentation: {
        titleKey: "rework.agentNotes.approval.title",
        questionKey: "rework.agentNotes.approval.question",
        choiceLabelKeys: {
          proceed: "rework.agentNotes.approval.confirm",
          cancel: "rework.agentNotes.approval.decline",
        },
      },
    },
  },
};
