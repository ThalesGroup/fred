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
import type { Source } from "@rework/types/conversation";
import { RestrictedBadge } from "@shared/atoms/RestrictedBadge/RestrictedBadge";
import { FilenameLabel } from "@shared/atoms/FilenameLabel/FilenameLabel";
import { hasSourceText } from "@rework/utils/conversationUtils";
import styles from "./SourceCard.module.css";

interface SourceCardProps {
  source: Source;
  index: number;
  active?: boolean;
  onSelect?: (source: Source) => void;
}

export function SourceCard({ source, index, active = false, onSelect }: SourceCardProps) {
  const { t } = useTranslation();
  const title = source.title || t("chatbot.sourceDetails.title");
  const origin = source.isAttachment ? t("chatbot.sourceDetails.attachment") : source.domain;
  const score = typeof source.score === "number" ? Math.round(source.score * 100) : null;

  return (
    <div
      className={`${styles.card} ${active ? styles.active : ""}`}
      role={onSelect ? "button" : undefined}
      tabIndex={onSelect ? 0 : undefined}
      aria-label={t("chatbot.sourceDetails.sourceLabel", { index, title })}
      onClick={onSelect ? () => onSelect(source) : undefined}
      onKeyDown={onSelect ? (e) => (e.key === "Enter" || e.key === " ") && onSelect(source) : undefined}
    >
      <div className={styles.header}>
        <span className={styles.index}>[{index}]</span>
        <span className={styles.title} title={title}>
          {source.isFileName ? <FilenameLabel name={title} /> : title}
        </span>
        {source.restricted && <RestrictedBadge />}
        {score !== null && <span className={styles.score}>{score}%</span>}
      </div>
      {origin && <p className={styles.origin}>{origin}</p>}
      {hasSourceText(source.hit?.content) && <p className={styles.excerpt}>{source.hit?.content}</p>}
    </div>
  );
}
