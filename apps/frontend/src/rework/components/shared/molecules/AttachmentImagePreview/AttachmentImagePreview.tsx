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

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { AttachmentImagePreviewRequest } from "@core/utils/fetchAttachmentImagePreview";
import { useAttachmentPreviewUrl, type PreviewReads } from "./useAttachmentPreviewUrl";
import styles from "./AttachmentImagePreview.module.css";

interface AttachmentImagePreviewProps {
  name: string;
  preview?: AttachmentImagePreviewRequest;
  deleted?: boolean;
  reads: PreviewReads;
  className: string;
}

export function AttachmentImagePreview({
  name,
  preview,
  deleted = false,
  reads,
  className,
}: AttachmentImagePreviewProps) {
  const { t } = useTranslation();
  const url = useAttachmentPreviewUrl(preview, reads, !deleted);
  const [broken, setBroken] = useState(false);
  const unavailable = url === null || broken;
  const statusKey = deleted
    ? "chatbot.sentImageAttachments.deleted"
    : unavailable
      ? "chatbot.sentImageAttachments.unavailable"
      : "chatbot.sentImageAttachments.loading";

  return url && !broken ? (
    <img className={className} src={url} alt={name} onError={() => setBroken(true)} />
  ) : (
    <p className={styles.status} role="status">
      {(deleted || unavailable) && <Icon type="broken_image" />}
      <span>{t(statusKey)}</span>
    </p>
  );
}
