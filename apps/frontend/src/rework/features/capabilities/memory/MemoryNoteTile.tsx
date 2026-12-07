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
import type { AgentMemoryNote } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./MemoryNoteTile.module.css";

/** One active note: its text, who wrote it and when, and optional actions. */
export function MemoryNoteTile({ note, children }: { note: AgentMemoryNote; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <li className={styles.note}>
      <span className={styles.body}>
        <span className={styles.content}>{note.content}</span>
        <span className={styles.meta}>
          {t(note.revises_note_id ? "capability.memory.manage.editedBy" : "capability.memory.manage.addedBy", {
            user: note.created_by_name ?? t("rework.mcp.authorUnavailable"),
          })}
          {` · ${relativeTime(Date.parse(note.created_at), t)}`}
        </span>
      </span>
      {children}
    </li>
  );
}
