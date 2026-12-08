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

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import UploadWarningBanner from "@shared/molecules/UploadWarningBanner/UploadWarningBanner";
import ChatSidePanel from "../ChatSidePanel/ChatSidePanel.tsx";
import { MarkdownPreviewModal } from "../MarkdownPreviewModal/MarkdownPreviewModal";
import { formatBytes as formatBytesUnit } from "@shared/utils/formatBytes";
import { isImageAttachment, type SessionAttachment } from "@rework/types/attachments";
import { AttachmentImagePreview } from "../AttachmentImagePreview/AttachmentImagePreview";
import type { PreviewReads } from "../AttachmentImagePreview/useAttachmentPreviewUrl";
import styles from "./SessionAttachmentsDrawer.module.css";

interface SessionAttachmentsDrawerProps {
  sessionId: string | null;
  open: boolean;
  onClose: () => void;
  attachments: SessionAttachment[];
  pendingCleanup?: readonly Pick<SessionAttachment, "attachmentId" | "name">[];
  isLoading?: boolean;
  readOnly?: boolean;
  onDelete: (attachmentId: string) => void;
}

function formatBytes(value?: number): string | null {
  if (!value || value <= 0) return null;
  return formatBytesUnit(value);
}

function formatTimestamp(value?: string): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleString();
}

export function SessionAttachmentsDrawer({
  sessionId,
  open,
  onClose,
  attachments,
  pendingCleanup = [],
  isLoading = false,
  readOnly = false,
  onDelete,
}: SessionAttachmentsDrawerProps) {
  const { t } = useTranslation();
  const [previewAttachmentId, setPreviewAttachmentId] = useState<string | null>(null);
  const previewReads = useRef<PreviewReads>(new Map());

  useEffect(() => {
    if (!previewAttachmentId) return;
    if (!attachments.some((attachment) => attachment.attachmentId === previewAttachmentId)) {
      setPreviewAttachmentId(null);
    }
  }, [attachments, previewAttachmentId]);

  const previewAttachment = useMemo(
    () => attachments.find((attachment) => attachment.attachmentId === previewAttachmentId) ?? null,
    [attachments, previewAttachmentId],
  );
  const imagePreview =
    sessionId && previewAttachment?.documentUid && isImageAttachment(previewAttachment)
      ? { documentUid: previewAttachment.documentUid, sessionId }
      : null;
  const hasRows = attachments.length > 0 || pendingCleanup.length > 0;

  return (
    <>
      <ChatSidePanel
        open={open}
        onClose={onClose}
        title={t("chatbot.sessionAttachments.title")}
        persistKey="session-attachments-panel"
        fill
      >
        <UploadWarningBanner />
        <div className={styles.list}>
          {/* The user's uploads; the agent's generated deliverables will get their own section. */}
          <h3 className={styles.sectionTitle}>{t("chatbot.sessionAttachments.uploadedSection")}</h3>
          {!hasRows && (
            <div className={styles.empty}>
              {t(isLoading ? "chatbot.sessionAttachments.loading" : "chatbot.sessionAttachments.empty")}
            </div>
          )}
          {attachments.map((attachment) => {
            const sizeLabel = formatBytes(attachment.sizeBytes);
            const timestampLabel = formatTimestamp(attachment.createdAt);
            const metaLabel = [attachment.mime, sizeLabel, timestampLabel].filter(Boolean).join(" · ");
            // A <button> cannot nest another, so the delete control sits beside
            // the preview target instead of inside it.
            return (
              <div key={attachment.attachmentId} className={styles.row}>
                <button
                  type="button"
                  className={styles.rowPreview}
                  onClick={() => setPreviewAttachmentId(attachment.attachmentId)}
                >
                  <span className={styles.rowIcon} aria-hidden>
                    <Icon category="outlined" type="attach_file" />
                  </span>
                  <span className={styles.rowBody}>
                    <span className={styles.rowName} title={attachment.name}>
                      {attachment.name}
                    </span>
                    <span className={styles.rowMeta}>{metaLabel}</span>
                  </span>
                </button>
                {!readOnly && (
                  <span className={styles.rowButtons}>
                    <IconButton
                      variant="icon"
                      size="2xs"
                      icon={{ category: "outlined", type: "delete" }}
                      aria-label={t("chatbot.sessionAttachments.deleteAria", { name: attachment.name })}
                      onClick={() => onDelete(attachment.attachmentId)}
                    />
                  </span>
                )}
              </div>
            );
          })}
          {pendingCleanup.map(({ attachmentId, name }) => (
            <div key={attachmentId} className={styles.row}>
              <span className={styles.rowBody}>
                <span className={styles.rowName} title={name}>
                  {name}
                </span>
                <span className={styles.rowMeta}>{t("chatbot.sessionAttachments.cleanupPending")}</span>
              </span>
              <Button
                size="small"
                color="primary"
                variant="text"
                aria-label={t("chatbot.sessionAttachments.retryCleanupAria", { name })}
                onClick={() => onDelete(attachmentId)}
              >
                {t("chatbot.sessionAttachments.retryCleanup")}
              </Button>
            </div>
          ))}
        </div>
      </ChatSidePanel>
      <MarkdownPreviewModal
        open={previewAttachment != null}
        onClose={() => setPreviewAttachmentId(null)}
        title={previewAttachment?.name ?? t("chatbot.sessionAttachments.filePreviewTitle")}
        subtitle={[
          previewAttachment?.mime,
          formatBytes(previewAttachment?.sizeBytes),
          formatTimestamp(previewAttachment?.createdAt),
        ]
          .filter(Boolean)
          .join(" · ")}
        markdown={previewAttachment?.summaryMd || t("chatbot.sessionAttachments.noSummary")}
      >
        {previewAttachment && imagePreview && (
          <AttachmentImagePreview
            key={`${previewAttachment.attachmentId}/${imagePreview.documentUid}`}
            name={previewAttachment.name}
            preview={imagePreview}
            reads={previewReads.current}
            className={styles.previewImage}
          />
        )}
      </MarkdownPreviewModal>
    </>
  );
}
