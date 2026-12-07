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

import { useState } from "react";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useDecideAgentMemoryProposalMutation } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { AgentMemoryProposal } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./MemoryNoteTile.module.css";

type Decision = "approved" | "rejected";

/** An editor's decision on a member's proposal, with the failure explained.
 * `decide` resolves to whether the decision was saved. */
export function useMemoryProposalDecision(scope: { spaceId: string; agentInstanceId: string }) {
  const { t } = useTranslation();
  const { showError } = useToast();
  const [decideProposal] = useDecideAgentMemoryProposalMutation();
  const [deciding, setDeciding] = useState<string | null>(null);

  const decide = async (proposal: AgentMemoryProposal, decision: Decision) => {
    setDeciding(proposal.proposal_id);
    try {
      await decideProposal({
        ...scope,
        proposalId: proposal.proposal_id,
        decideAgentMemoryProposalRequest: { decision },
      }).unwrap();
      return true;
    } catch (error) {
      const code = (error as { data?: { code?: string } } | undefined)?.data?.code;
      showError({
        summary: t(
          code === "memory_full"
            ? "capability.memory.manage.full"
            : code === "memory_note_forgotten"
              ? "capability.memory.proposal.stale"
              : "capability.memory.proposal.decideFailed",
        ),
      });
      return false;
    } finally {
      setDeciding(null);
    }
  };

  return { decide, deciding };
}

/** Approve and reject buttons of one pending proposal. */
export function MemoryProposalDecisionButtons({
  proposal,
  deciding,
  onDecide,
}: {
  proposal: AgentMemoryProposal;
  deciding: string | null;
  onDecide: (proposal: AgentMemoryProposal, decision: Decision) => void;
}) {
  const { t } = useTranslation();
  return (
    <span className={styles.actions}>
      <IconButton
        variant="filled"
        size="medium"
        color="error"
        icon={{ category: "outlined", type: "close" }}
        title={t("capability.memory.proposal.reject")}
        disabled={deciding !== null}
        onClick={() => onDecide(proposal, "rejected")}
      />
      <IconButton
        variant="filled"
        size="medium"
        color="success"
        icon={{ category: "outlined", type: "check" }}
        title={t("capability.memory.proposal.approve")}
        data-note-id={proposal.proposal_id}
        data-note-action="approve"
        disabled={deciding !== null && deciding !== proposal.proposal_id}
        loading={deciding === proposal.proposal_id}
        onClick={() => onDecide(proposal, "approved")}
      />
    </span>
  );
}
