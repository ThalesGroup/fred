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

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import {
  useAgentMemoryQuery,
  useDecideAgentMemoryProposalMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { MemoryNotePartData } from "./types";
import { useChatAgentScope } from "./useChatAgentScope";
import styles from "./MemoryNoteCard.module.css";

/** A change the person could only propose: it waits for an editor of the
 * agent, who approves or rejects it in the agent settings. The card follows
 * that decision and lets the person withdraw the proposal meanwhile. */
export function MemoryProposalCard({
  part,
  proposalId,
  focusStatus = false,
}: {
  part: MemoryNotePartData;
  proposalId: string;
  focusStatus?: boolean;
}) {
  const { t } = useTranslation();
  const { showError } = useToast();
  const { spaceId, agentInstanceId, readOnly } = useChatAgentScope();
  const scope = spaceId && agentInstanceId ? { spaceId, agentInstanceId } : undefined;
  // Same cache entry as the memory panel and the other cards.
  const { currentData } = useAgentMemoryQuery(
    { spaceId: spaceId ?? "", agentInstanceId: agentInstanceId ?? "", includeForgotten: true },
    { skip: !scope, refetchOnMountOrArgChange: true },
  );
  const stored = currentData?.proposals.find((proposal) => proposal.proposal_id === proposalId);
  const [decide, { isLoading: withdrawing }] = useDecideAgentMemoryProposalMutation();
  const [withdrawn, setWithdrawn] = useState(false);
  const decision = withdrawn ? "withdrawn" : stored?.decision;
  const statusRef = useRef<HTMLSpanElement>(null);

  // The button unmounts once it succeeds: focus moves to the status that replaces it.
  useEffect(() => {
    if (withdrawn || focusStatus) statusRef.current?.focus();
  }, [withdrawn, focusStatus]);

  const withdraw = async () => {
    if (!scope || readOnly) return;
    try {
      await decide({ ...scope, proposalId, decideAgentMemoryProposalRequest: { decision: "withdrawn" } }).unwrap();
      setWithdrawn(true);
    } catch {
      showError({ summary: t("capability.memory.card.proposal.withdrawFailed") });
    }
  };

  const kind = part.proposal_kind ?? "remember";
  return (
    <div className={styles.card} role="note" aria-label={t("capability.memory.name")}>
      <span className={styles.icon} aria-hidden>
        <Icon category="outlined" type="neurology" />
      </span>
      <span className={styles.text} ref={statusRef} role="status" tabIndex={-1}>
        {decision
          ? t(`capability.memory.card.proposal.${decision}`, {
              content: part.content,
              user: stored?.decided_by_name ?? t("rework.mcp.authorUnavailable"),
            })
          : stored
            ? t(`capability.memory.card.proposal.pending.${kind}`, { content: part.content })
            : t("capability.memory.card.proposal.unavailable", { content: part.content })}
      </span>
      {!readOnly && stored && !decision && scope && (
        <Button color="primary" variant="text" size="small" disabled={withdrawing} onClick={() => void withdraw()}>
          {t("capability.memory.card.undo")}
        </Button>
      )}
    </div>
  );
}
