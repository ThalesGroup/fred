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

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePreviewQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { InlineDrawer } from "@shared/molecules/InlineDrawer/InlineDrawer";
import {
  DocumentViewer,
  DocumentViewerModeToggle,
  type ViewMode,
} from "@shared/organisms/DocumentViewer/DocumentViewer";
import { extractH1, hasNativePreview, isEmailFile, sourceRepositoryLabel } from "../../../utils/documentViewerUtils";
import styles from "./DocumentViewerPage.module.css";

export default function DocumentViewerPage() {
  const { t } = useTranslation();
  const { uid } = useParams<{ uid: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const [infoOpen, setInfoOpen] = useState(false);
  const [derivedTitle, setDerivedTitle] = useState<string | null>(null);
  const [view, setView] = useState<ViewMode>("file");

  // Drop the previous document's derived title as soon as the route targets a
  // new one, so a stale H1 never lingers while the new document's fetch is
  // still in flight (it's only ever a fallback — recomputed once `onLoaded`
  // fires again for the current `uid`).
  useEffect(() => {
    setDerivedTitle(null);
    setView("file");
  }, [uid]);

  const paramTitle = searchParams.get("title")?.trim() || null;
  const paramFile = searchParams.get("file")?.trim() || null;
  const paramAuthor = searchParams.get("author");
  const paramRepo = sourceRepositoryLabel(searchParams.get("repo"));
  const { currentData: metadata } = usePreviewQuery(
    { id: uid ?? "", artifact: "metadata" },
    { skip: !uid || !!paramTitle || !!paramFile },
  );
  const identity = useMemo(() => {
    try {
      const facts = typeof metadata === "string" ? JSON.parse(metadata) : metadata;
      return {
        title: typeof facts?.identity?.title === "string" ? facts.identity.title.trim() || null : null,
        file: typeof facts?.identity?.document_name === "string" ? facts.identity.document_name.trim() || null : null,
      };
    } catch {
      return null;
    }
  }, [metadata]);
  const fileName = paramFile ?? identity?.file;
  const hasModes = hasNativePreview(fileName) || isEmailFile(fileName);

  if (!uid) return null;

  const title =
    (isEmailFile(fileName) ? fileName : null) ??
    paramTitle ??
    identity?.title ??
    derivedTitle ??
    fileName ??
    t("chatbot.sourceDetails.title");

  const handleBack = () => {
    if (window.history.length <= 1) {
      window.close();
    } else {
      navigate(-1);
    }
  };

  const hasInfo = !!(paramTitle || fileName || paramAuthor || paramRepo);

  return (
    <div className={styles.page}>
      <header className={styles.topBar}>
        <IconButton
          variant="icon"
          size="small"
          icon={{ category: "outlined", type: "arrow_back" }}
          aria-label={t("rework.back")}
          onClick={handleBack}
        />
        <span className={styles.title}>{title}</span>
        {/* A citation opens the document itself, but the cited text lives in the
            markdown extraction — so the reader always needs a way back to it,
            including when the render endpoint is unavailable. */}
        {hasModes && <DocumentViewerModeToggle view={view} onChange={setView} fileName={fileName} />}
        {hasInfo && (
          <IconButton
            variant="icon"
            size="small"
            icon={{ category: "outlined", type: "info" }}
            aria-label={t("chatbot.sourceDetails.information")}
            onClick={() => setInfoOpen(true)}
          />
        )}
      </header>

      <div className={styles.body}>
        <main className={styles.content}>
          <DocumentViewer
            documentUid={uid}
            fileName={fileName}
            view={hasModes ? view : undefined}
            onMarkdownLoaded={(c) => setDerivedTitle(extractH1(c))}
          />
        </main>
      </div>

      <InlineDrawer open={infoOpen} onClose={() => setInfoOpen(false)} title={t("chatbot.sourceDetails.information")}>
        <dl className={styles.metaList}>
          {paramTitle && <MetaItem label={t("chatbot.sourceDetails.documentTitle")} value={paramTitle} />}
          {fileName && <MetaItem label={t("chatbot.sourceDetails.file")} value={fileName} />}
          {paramAuthor && <MetaItem label={t("chatbot.sourceDetails.author")} value={paramAuthor} />}
          {paramRepo && <MetaItem label={t("chatbot.sourceDetails.repository")} value={paramRepo} />}
        </dl>
      </InlineDrawer>
    </div>
  );
}

function MetaItem({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.metaItem}>
      <dt className={styles.metaLabel}>{label}</dt>
      <dd className={styles.metaValue}>{value}</dd>
    </div>
  );
}
