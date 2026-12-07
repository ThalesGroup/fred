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
  /** The conversation the file was dropped in. */
  sessionId: string;
  name: string;
  size: number;
  mime: string;
  status: ChatAttachmentStatus;
  isImage: boolean;
  documentUid?: string;
  taskIds: string[];
  error?: string;
}

export interface SessionAttachment {
  attachmentId: string;
  name: string;
  mime?: string;
  sizeBytes?: number;
  summaryMd: string;
  documentUid?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Some browsers and stores supply a generic MIME type for a supported image. */
export const isImageAttachment = ({ mime, name }: Pick<SessionAttachment, "mime" | "name">) =>
  (mime?.startsWith("image/") ?? false) || /\.(png|jpe?g|gif|bmp|svg|webp|ico)$/i.test(name);
