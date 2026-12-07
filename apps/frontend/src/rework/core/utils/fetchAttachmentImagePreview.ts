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

import { handlePlatformAccessResponse } from "../../../common/platformAccess";
import { KeyCloakService } from "../../../security/KeycloakService";
import type {
  GetFastPreviewKnowledgeFlowV1FastPreviewDocumentUidGetApiArg,
  GetFastPreviewKnowledgeFlowV1FastPreviewDocumentUidGetApiResponse,
} from "../../../slices/knowledgeFlow/knowledgeFlowOpenApi";

export type AttachmentImagePreviewRequest = Pick<
  GetFastPreviewKnowledgeFlowV1FastPreviewDocumentUidGetApiArg,
  "documentUid" | "sessionId"
>;

/** Read the protected preview as bytes for an <img> without storing a Blob in Redux. */
export async function fetchAttachmentImagePreview(
  { documentUid, sessionId }: AttachmentImagePreviewRequest,
  signal: AbortSignal,
): Promise<GetFastPreviewKnowledgeFlowV1FastPreviewDocumentUidGetApiResponse> {
  await KeyCloakService.ensureFreshToken(30);
  signal.throwIfAborted();
  const params = new URLSearchParams({ session_id: sessionId });
  const url = `/knowledge-flow/v1/fast/preview/${encodeURIComponent(documentUid)}?${params}`;
  const options: RequestInit = {
    cache: "no-store",
    headers: { Authorization: `Bearer ${KeyCloakService.GetToken() ?? ""}` },
    signal,
  };
  let response = await fetch(url, options);
  if (response.status === 503) {
    await new Promise<void>((resolve) => setTimeout(resolve, 350));
    signal.throwIfAborted();
    response = await fetch(url, options);
  }
  await handlePlatformAccessResponse(response);
  const type = response.headers.get("Content-Type")?.split(";", 1)[0];
  if (!response.ok || (type !== "image/jpeg" && type !== "image/png")) throw new Error("Image preview unavailable");
  return response.blob();
}
