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

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { relativeTime } from "@rework/features/tasks/taskLabels";
import type { AgentMemoryProposal } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./MemoryNoteTile.module.css";

/** One pending change to the memory: what it would do, who proposed it and
 * when, and optional actions. `target` is the text of the note an edit or a
 * removal concerns, when still known. */
export function MemoryProposalTile({
  proposal,
  target,
  children,
}: {
  proposal: AgentMemoryProposal;
  target?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const user = proposal.proposed_by_name ?? t("rework.mcp.authorUnavailable");
  const content = proposal.kind === "forget" ? target : proposal.content;
  return (
    <li className={styles.note}>
      <span className={styles.body}>
        {content && <span className={styles.content}>{content}</span>}
        {proposal.kind === "edit" && target && (
          <span className={styles.meta}>{t("capability.memory.proposal.previous", { content: target })}</span>
        )}
        <span className={styles.meta}>
          {t(`capability.memory.proposal.by.${proposal.kind}`, { user })}
          {` · ${relativeTime(Date.parse(proposal.proposed_at), t)}`}
        </span>
      </span>
      {children}
    </li>
  );
}
