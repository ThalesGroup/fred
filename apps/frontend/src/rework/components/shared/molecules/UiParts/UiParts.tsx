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
import { CitationLinkChip } from "@shared/molecules/ArtifactLinks/CitationLinkChip";
import { FaviconIcon } from "@shared/atoms/FaviconIcon/FaviconIcon";
import { hostOf, safeHttpUrl } from "@rework/utils/externalUrl";
import type { RawUiPart } from "@rework/types/parts";
import { latestPartPerObject, rendererForPartKind } from "../../../../features/capabilities/partRendererRegistry";
import styles from "./UiParts.module.css";

const MAX_SOURCE_FAVICONS = 5;

interface UiPartsProps {
  parts: RawUiPart[];
  documentSources?: ReactNode;
}

/**
 * Render a message's chat parts through the part-renderer registry (#1977).
 * Kinds with no registered renderer are silently skipped — the data stays on
 * `ThreadMessage`, only the visual is absent. Never a crash on unknown kinds.
 * An object updated several times in the message shows one card, its last.
 */
export function UiParts({ parts, documentSources }: UiPartsProps) {
  const { t } = useTranslation();

  const citations = parts.flatMap((part) => {
    if (part.type !== "link" || part.kind !== "citation" || typeof part.href !== "string") return [];
    const href = safeHttpUrl(part.href);
    return href ? [{ href, title: typeof part.title === "string" ? part.title : undefined }] : [];
  });
  const domains = new Map<string, string>();
  for (const { href } of citations) {
    const host = hostOf(href);
    if (!domains.has(host)) domains.set(host, href);
    if (domains.size === MAX_SOURCE_FAVICONS) break;
  }

  const renderable = latestPartPerObject(parts)
    .filter((part) => part.type !== "link" || part.kind !== "citation")
    .map((part, index) => ({ part, index, Renderer: rendererForPartKind(part.type) }))
    .filter((entry) => entry.Renderer !== undefined);
  const extraSources = citations.length - MAX_SOURCE_FAVICONS;

  return (
    <>
      {citations.length > 0 && (
        <details className={styles.citations}>
          <summary className={styles.citationSummary}>
            <span className={styles.favicons} aria-hidden="true">
              {[...domains].map(([host, href]) => (
                <span key={host} className={styles.favicon}>
                  <FaviconIcon pageUrl={href} size={14} />
                </span>
              ))}
            </span>
            {extraSources > 0 && (
              <span className={styles.citationOverflow} aria-hidden="true">
                +{extraSources}
              </span>
            )}
            <span className={styles.citationLabel}>{t("chatbot.uiParts.sources")}</span>
            <span className={styles.citationCount}>{t("rework.chatTrace.sources", { count: citations.length })}</span>
          </summary>
          <ul className={styles.citationList}>
            {citations.map((link, index) => (
              <li key={index}>
                <CitationLinkChip link={link} showDomain />
              </li>
            ))}
          </ul>
        </details>
      )}
      {documentSources}
      {renderable.length > 0 && (
        <div className={styles.parts} aria-label={t("chatbot.uiParts.ariaLabel")}>
          {renderable.map(({ part, index, Renderer }) => {
            const PartRenderer = Renderer!;
            return <PartRenderer key={`${part.type}-${index}`} part={part} />;
          })}
        </div>
      )}
    </>
  );
}
