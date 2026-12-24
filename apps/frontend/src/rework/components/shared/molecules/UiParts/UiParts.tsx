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

import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { CitationLinkChip } from "@shared/molecules/ArtifactLinks/CitationLinkChip";
import { LoadErrorBoundary } from "@shared/molecules/LoadErrorBoundary/LoadErrorBoundary";
import { FaviconIcon } from "@shared/atoms/FaviconIcon/FaviconIcon";
import { hostOf, safeHttpUrl } from "@rework/utils/externalUrl";
import { isSafeRootPath, resolveSourceHref } from "@rework/utils/frontendPath";
import type { RawUiPart } from "@rework/types/parts";
import { latestPartPerObject, rendererForPartKind } from "../../../../features/capabilities/partRendererRegistry";
import styles from "./UiParts.module.css";

const MAX_SOURCE_FAVICONS = 5;

interface UiPartsProps {
  parts: RawUiPart[];
}

/**
 * Render a message's chat parts through the part-renderer registry (#1977).
 * Kinds with no registered renderer are silently skipped — the data stays on
 * `ThreadMessage`, only the visual is absent. Never a crash on unknown kinds.
 * An object updated several times in the message shows one card, its last.
 */
export function UiParts({ parts }: UiPartsProps) {
  const { t } = useTranslation();

  const citations = parts.flatMap((part) => {
    if (part.type !== "link" || part.kind !== "citation" || typeof part.href !== "string") return [];
    const href = isSafeRootPath(part.href) ? resolveSourceHref(part.href) : safeHttpUrl(part.href);
    return href ? [{ href, title: typeof part.title === "string" ? part.title : undefined }] : [];
  });
  const domains = new Map<string, string>();
  for (const { href } of citations) {
    if (isSafeRootPath(href)) continue;
    const host = hostOf(href);
    if (!domains.has(host)) domains.set(host, href);
    if (domains.size === MAX_SOURCE_FAVICONS) break;
  }

  const renderable = latestPartPerObject(parts)
    .filter((part) => part.type !== "link" || part.kind !== "citation")
    .map((part, index) => ({ part, index, Renderer: rendererForPartKind(part.type) }))
    .filter((entry) => entry.Renderer !== undefined);
  if (renderable.length === 0 && citations.length === 0) return null;

  const extraSources = citations.length - MAX_SOURCE_FAVICONS;

  return (
    <div className={styles.parts} aria-label={t("chatbot.uiParts.ariaLabel")}>
      {renderable.map(({ part, index, Renderer }) => {
        const PartRenderer = Renderer!;
        // Code-split renderers (map, chart, ...) suspend only while their chunk loads;
        // one that cannot load or render fails alone, not the whole page.
        return (
          <LoadErrorBoundary
            key={`${part.type}-${index}`}
            fallback={<span role="alert">{t("chatbot.uiParts.partLoadFailed")}</span>}
          >
            <Suspense fallback={<Spinner statusText={t("app.loading.generic")} />}>
              <PartRenderer part={part} />
            </Suspense>
          </LoadErrorBoundary>
        );
      })}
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
                <CitationLinkChip link={link} showDomain={!isSafeRootPath(link.href)} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
