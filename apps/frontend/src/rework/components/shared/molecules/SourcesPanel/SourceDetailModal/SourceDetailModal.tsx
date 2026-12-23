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
import IconButton from "@shared/atoms/IconButton/IconButton";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import type { Source } from "@rework/types/conversation";
import { ArtifactLinkChip } from "../../ArtifactLinks/ArtifactLinkChip";
import { MarkdownRenderer } from "../../MarkdownRenderer/MarkdownRenderer";
import { Portal, uiPortalRoot } from "@shared/utils/Portal.tsx";
import { buildDocumentViewerPath } from "../../../../../utils/documentViewerUtils";
import { getSourceProvenance, hasSourceText } from "@rework/utils/conversationUtils";
import { embeddedTitle } from "../../DocumentNameCell/documentNaming";
import { FilenameLabel } from "@shared/atoms/FilenameLabel/FilenameLabel";
import styles from "./SourceDetailModal.module.css";

interface SourceDetailModalProps {
  source: Source;
  index: number;
  onClose: () => void;
}

function MetaRow({ label, value }: { label: string; value: string | number | null | undefined }) {
  if (typeof value !== "number" && !hasSourceText(value)) return null;
  return (
    <div className={styles.metaRow}>
      <span className={styles.metaLabel}>{label}</span>
      <span className={styles.metaValue}>{value}</span>
    </div>
  );
}

export function SourceDetailModal({ source, index, onClose }: SourceDetailModalProps) {
  const { t } = useTranslation();
  const { hit, reference } = source;
  const fileName = hit?.file_name ?? reference?.file_name;
  const title = source.title || t("chatbot.sourceDetails.title");
  const { folderPaths, repository } = hit ? getSourceProvenance(hit) : { folderPaths: [], repository: undefined };
  const href = hit?.unavailable
    ? undefined
    : reference
      ? source.url
      : hit && hit.uid !== "Unknown"
        ? buildDocumentViewerPath(hit)
        : undefined;
  const score = typeof source.score === "number" ? Math.round(source.score * 100) : null;
  const originRef = useRef<HTMLSpanElement>(null);
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => setPortalRoot(uiPortalRoot(originRef.current)), []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  return (
    <>
      <span ref={originRef} hidden aria-hidden="true" />
      {portalRoot && (
        <Portal id="modal-portal" root={portalRoot}>
          <div className={styles.overlay} onClick={onClose} aria-hidden="true" />
          <div
            className={styles.modal}
            role="dialog"
            aria-modal="true"
            aria-label={t("chatbot.sourceDetails.sourceLabel", { index, title })}
            data-tour={TOUR_ANCHORS.chatSourceDetails}
          >
            <header className={styles.header}>
              <div className={styles.titleRow}>
                <span className={styles.index}>[{index}]</span>
                <h2 className={styles.title} title={title}>
                  {source.isFileName ? <FilenameLabel name={title} /> : title}
                </h2>
                {score !== null && <span className={styles.score}>{score}%</span>}
              </div>
              <IconButton
                variant="icon"
                size="small"
                icon={{ category: "outlined", type: "close" }}
                onClick={onClose}
                aria-label={t("common.close")}
              />
            </header>

            <div className={styles.body}>
              <div className={styles.meta}>
                <MetaRow label={t("chatbot.sourceDetails.file")} value={fileName} />
                {source.isFileName && (
                  <MetaRow
                    label={t("chatbot.sourceDetails.documentTitle")}
                    value={embeddedTitle(hit?.title ?? reference?.title, fileName)}
                  />
                )}
                {source.isAttachment && (
                  <MetaRow label={t("chatbot.sourceDetails.origin")} value={t("chatbot.sourceDetails.attachment")} />
                )}
                {folderPaths.map((path, i) => (
                  <MetaRow key={`${path}-${i}`} label={t("chatbot.sourceDetails.folder")} value={path} />
                ))}
                <MetaRow label={t("chatbot.sourceDetails.page")} value={hit?.page} />
                <MetaRow label={t("chatbot.sourceDetails.section")} value={hit?.section} />
                <MetaRow label={t("chatbot.sourceDetails.type")} value={hit?.mime_type ?? reference?.mime} />
                <MetaRow label={t("chatbot.sourceDetails.language")} value={hit?.language} />
                <MetaRow label={t("chatbot.sourceDetails.author")} value={hit?.author} />
                <MetaRow label={t("chatbot.sourceDetails.repository")} value={repository} />
              </div>

              {hasSourceText(hit?.content) && (
                <div className={styles.contentSection}>
                  <p className={styles.contentLabel}>{t("chatbot.sourceDetails.extract")}</p>
                  <div className={styles.content}>
                    <MarkdownRenderer text={hit?.content} />
                  </div>
                </div>
              )}

              {hit?.unavailable && <p>{t("chatbot.sourceDetails.unavailable")}</p>}
              {href &&
                (reference?.kind === "download" ? (
                  <ArtifactLinkChip link={reference} />
                ) : (
                  <a className={styles.openDocLink} href={href} target="_blank" rel="opener">
                    {t("chatbot.sourceDetails.openDocument")} ↗
                  </a>
                ))}
            </div>
          </div>
        </Portal>
      )}
    </>
  );
}
