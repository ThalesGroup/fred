// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import type { DocumentMetadata } from "../../../slices/legacyKnowledgeFlow/knowledgeFlowOpenApi";
import type { DocumentPreviewTarget } from "@shared/molecules/DocumentPreviewDrawer/DocumentPreviewDrawer";

/** Shared preview availability and target, independent of document write commands. */
export function useDocumentPreview() {
  const { t } = useTranslation();
  const { showInfo } = useToast();
  const [previewTarget, setPreviewTarget] = useState<DocumentPreviewTarget | null>(null);
  const preview = useCallback(
    (doc: DocumentMetadata) => {
      const manager = "managerDocument" in doc;
      const previewReady =
        doc.processing?.stages?.preview === "done" ||
        (manager && doc.identity.document_name.toLowerCase().endsWith(".pdf"));

      if (!previewReady) {
        showInfo?.({
          summary: t("documentLibrary.previewNotReadySummary"),
          detail: t("documentLibrary.previewNotReadyDetail"),
        });
        return;
      }

      // fileName carries the real extension (identity.document_name), not the
      // display title — DocumentViewer needs it to pick the PDF vs. markdown
      // render strategy (FRONT-13).
      setPreviewTarget({
        documentUid: doc.identity.document_uid,
        fileName: doc.identity.document_name,
      });
    },
    [showInfo, t],
  );
  const closePreview = useCallback(() => setPreviewTarget(null), []);
  return { preview, previewTarget, closePreview };
}
