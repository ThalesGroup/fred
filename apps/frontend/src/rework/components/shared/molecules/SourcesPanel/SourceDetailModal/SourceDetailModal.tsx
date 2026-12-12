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

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { getSourceProvenance, hasSourceText, sourceName } from "@rework/utils/conversationUtils";
import { FilenameLabel } from "@shared/atoms/FilenameLabel/FilenameLabel";
import { embeddedTitle } from "@shared/molecules/DocumentNameCell/documentNaming";
import type { VectorSearchHit } from "../../../../../../slices/runtime/runtimeOpenApi";
import { MarkdownRenderer } from "../../MarkdownRenderer/MarkdownRenderer";
import { Portal, uiPortalRoot } from "@shared/utils/Portal.tsx";
import { getConfig } from "src/common/config";
import { buildDocumentViewerPath, normalizeBasename } from "../../../../../utils/documentViewerUtils";
import styles from "./SourceDetailModal.module.css";

interface SourceDetailModalProps {
  source: VectorSearchHit;
  index: number;
  onClose: () => void;
}

function resolveSourceHref(source: VectorSearchHit): string | null {
  if (source.type === "wiki_page") {
    if (!source.preview_url || !source.preview_url.startsWith("/") || source.preview_url.startsWith("//")) {
      return null;
    }
    return `${normalizeBasename(getConfig().frontend_basename)}${source.preview_url}`;
  }
  if (!source.uid || source.uid === "Unknown") {
    return null;
  }
  return buildDocumentViewerPath(source);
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
  const score = typeof source.score === "number" ? Math.round(source.score * 100) : null;
  const { title: name, isFileName } = sourceName(source);
  const { folderPaths, isAttachment, repository } = getSourceProvenance(source);
  const hasFolders = folderPaths.length > 0;
  const sourceHref = resolveSourceHref(source);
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
            aria-label={`Source ${index}: ${name}`}
            data-tour={TOUR_ANCHORS.chatSourceDetails}
          >
            <header className={styles.header}>
              <div className={styles.titleRow}>
                <span className={styles.index}>[{index}]</span>
                <h2 className={styles.title} title={name}>
                  {isFileName ? <FilenameLabel name={name} /> : name}
                </h2>
                {score !== null && <span className={styles.score}>{score}%</span>}
              </div>
              <button className={styles.closeBtn} onClick={onClose} aria-label="Close">
                ✕
              </button>
            </header>

            <div className={styles.body}>
              <div className={styles.meta}>
                <MetaRow label="File" value={source.file_name} />
                <MetaRow label={t("chatbot.sourceDetails.title")} value={embeddedTitle(name, source.title)} />
                <MetaRow label="Page" value={source.page} />
                <MetaRow label="Section" value={source.section} />
                <MetaRow label="Type" value={source.mime_type} />
                <MetaRow label="Language" value={source.language} />
                <MetaRow label="Author" value={source.author} />
                {hasFolders && (
                  <MetaRow
                    label={t("chatbot.sourceDetails.folder", { count: folderPaths.length })}
                    value={folderPaths.join("\n")}
                  />
                )}
                {isAttachment && (
                  <MetaRow label={t("chatbot.sourceDetails.source")} value={t("chatbot.sourceDetails.attachment")} />
                )}
                {!hasFolders && !isAttachment && <MetaRow label="Repository" value={repository} />}
              </div>

              {hasSourceText(source.content) && (
                <div className={styles.contentSection}>
                  <p className={styles.contentLabel}>Extract</p>
                  <div className={styles.content}>
                    <MarkdownRenderer text={source.content} />
                  </div>
                </div>
              )}

              {sourceHref && (
                <a className={styles.openDocLink} href={sourceHref} target="_blank" rel="opener">
                  Open document ↗
                </a>
              )}
            </div>
          </div>
        </Portal>
      )}
    </>
  );
}
