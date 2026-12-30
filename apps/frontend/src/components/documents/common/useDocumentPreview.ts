// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { hasLocalPreview, isPdfFile } from "@rework/utils/documentViewerUtils";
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
      const fileName = doc.identity.document_name;
      const previewReady =
        doc.processing?.stages?.preview === "done" || (manager && (isPdfFile(fileName) || hasLocalPreview(fileName)));

      if (!previewReady) {
        showInfo?.({
          summary: t("documentLibrary.previewNotReadySummary"),
          detail: t("documentLibrary.previewNotReadyDetail"),
        });
        return;
      }

      setPreviewTarget({ documentUid: doc.identity.document_uid, fileName });
    },
    [showInfo, t],
  );
  const closePreview = useCallback(() => setPreviewTarget(null), []);
  return { preview, previewTarget, closePreview };
}
