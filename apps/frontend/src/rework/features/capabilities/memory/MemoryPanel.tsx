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

import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import ChatSidePanel from "@shared/molecules/ChatSidePanel/ChatSidePanel";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { useAgentMemoryQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useChatAgentScope } from "./useChatAgentScope";
import { MemoryNoteTile } from "./MemoryNoteTile";
import { MemoryProposalTile } from "./MemoryProposalTile";
import { MemoryProposalDecisionButtons, useMemoryProposalDecision } from "./MemoryProposalDecision";
import styles from "./MemoryPanel.module.css";

interface MemoryPanelProps {
  open: boolean;
  onClose: () => void;
  draftAgentSpaceId?: string;
}

/** The chat agent's memory: the changes members proposed, then the notes the
 * agent uses. Notes are read-only here (editors manage them in the agent
 * settings); an editor can approve or reject a proposal from here too. */
export function MemoryPanel({ open, onClose, draftAgentSpaceId }: MemoryPanelProps) {
  const { t } = useTranslation();
  const {
    spaceId,
    agentInstanceId,
    readOnly,
    isError: scopeError,
    refetch: refetchScope,
  } = useChatAgentScope(draftAgentSpaceId);
  const scope = { spaceId: spaceId ?? "", agentInstanceId: agentInstanceId ?? "" };
  // Fetched once opened. Same cache entry as the chat cards, which refetch it
  // when the agent writes a note: the open panel follows.
  const { currentData, isLoading, isError, refetch } = useAgentMemoryQuery(
    { ...scope, includeForgotten: true },
    { skip: !open || !spaceId || !agentInstanceId, refetchOnMountOrArgChange: true },
  );
  // Shown to editors only; the server still decides.
  const { offered: editor } = useSpaceAccess(open && !readOnly ? spaceId : undefined, "write");
  const { decide, deciding } = useMemoryProposalDecision(scope);
  const notes = currentData?.notes.filter((note) => !note.forgotten_at) ?? [];
  const pending = currentData?.proposals.filter((proposal) => !proposal.decision) ?? [];
  const noteText = (noteId: string | null) => currentData?.notes.find((note) => note.note_id === noteId)?.content;

  return (
    <ChatSidePanel open={open} onClose={onClose} title={t("capability.memory.name")} persistKey="memory-panel">
      {spaceId && readOnly && <span className={styles.empty}>{t("capability.memory.readOnly")}</span>}
      {(!spaceId && scopeError) || (isError && !currentData) ? (
        <>
          <span className={styles.empty}>{t("capability.memory.manage.loadFailed")}</span>
          <div>
            <Button
              color="primary"
              variant="text"
              size="small"
              onClick={() => void (spaceId ? refetch() : refetchScope())}
            >
              {t("capability.memory.manage.retry")}
            </Button>
          </div>
        </>
      ) : !spaceId || isLoading ? (
        <Spinner size={20} statusText={t("capability.memory.manage.loading")} />
      ) : (
        <div className={styles.sections}>
          {pending.length > 0 && (
            <div className={styles.group}>
              <span className={styles.groupTitle}>{t("capability.memory.proposal.panelTitle")}</span>
              <ul className={styles.list} aria-label={t("capability.memory.proposal.pendingAria")}>
                {pending.map((proposal) => (
                  <MemoryProposalTile
                    key={proposal.proposal_id}
                    proposal={proposal}
                    target={noteText(proposal.note_id)}
                  >
                    {!readOnly && editor ? (
                      <MemoryProposalDecisionButtons
                        proposal={proposal}
                        deciding={deciding}
                        onDecide={(entry, decision) => void decide(entry, decision)}
                      />
                    ) : (
                      <StatusBadge label={t("capability.memory.proposal.pending")} tone="tertiary" />
                    )}
                  </MemoryProposalTile>
                ))}
              </ul>
            </div>
          )}
          <div className={styles.group}>
            <span className={styles.groupTitle}>{t("capability.memory.manage.title")}</span>
            {notes.length === 0 ? (
              <span className={styles.empty}>{t("capability.memory.manage.empty")}</span>
            ) : (
              <ul className={styles.list} aria-label={t("capability.memory.manage.listAria")}>
                {notes.map((note) => (
                  <MemoryNoteTile key={note.note_id} note={note} />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </ChatSidePanel>
  );
}
