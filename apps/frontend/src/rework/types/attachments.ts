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

export type ChatAttachmentStatus = "uploading" | "ready" | "ingesting" | "error";

/** Composer entry point a file came from. */
export type AttachmentSource = "picker" | "drop" | "paste";

export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  mime: string;
  status: ChatAttachmentStatus;
  documentUid?: string;
  error?: string;
  canRetry?: boolean;
  canRemove?: boolean;
  /** Shown after the status, when there is room for more than the name. */
  detail?: string;
}

export interface SessionAttachment {
  sessionId?: string;
  attachmentId: string;
  name: string;
  mime?: string;
  sizeBytes?: number;
  contentId?: string | null;
  previewPath?: string | null;
  /** A missing catalogue entry is deletion only after a successful authoritative list. */
  availability?: "deleted" | "unavailable";
  summaryMd: string;
  status: ChatAttachmentStatus;
  error?: string;
  documentUid?: string;
  createdAt?: string;
  updatedAt?: string;
}
