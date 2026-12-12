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

import { FaviconIcon } from "@shared/atoms/FaviconIcon/FaviconIcon.tsx";
import { RestrictedBadge } from "@shared/atoms/RestrictedBadge/RestrictedBadge.tsx";
import type { Source } from "@rework/types/conversation.ts";
import { useTranslation } from "react-i18next";
import { FilenameLabel } from "@shared/atoms/FilenameLabel/FilenameLabel";
import styles from "./SourceCard.module.css";

interface SourceCardProps {
  source: Source;
  index?: number;
  onClick?: (source: Source) => void;
}

export function SourceCard({ source, index, onClick }: SourceCardProps) {
  const { t } = useTranslation();
  const title = source.title || t("chatbot.sourceDetails.title");
  const origin = source.isAttachment ? t("chatbot.sourceDetails.attachment") : source.domain;
  const inner = (
    <>
      <div className={styles.header}>
        <FaviconIcon faviconUrl={source.faviconUrl} pageUrl={source.url} size={14} />
        {index !== undefined && <span className={styles.index}>{index}</span>}
        {source.restricted && <RestrictedBadge />}
      </div>
      <p className={styles.title} title={title}>
        {source.isFileName ? <FilenameLabel name={title} /> : title}
      </p>
      {origin && <p className={styles.domain}>{origin}</p>}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={`${styles.card} ${styles.clickable}`}
        onClick={() => onClick(source)}
        aria-label={title}
      >
        {inner}
      </button>
    );
  }

  return <div className={styles.card}>{inner}</div>;
}
