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

import { useEffect, useState } from "react";
import {
  fetchAttachmentImagePreview,
  type AttachmentImagePreviewRequest,
} from "@core/utils/fetchAttachmentImagePreview";

interface PreviewRead {
  controller: AbortController;
  result: Promise<string>;
  readers: number;
  objectUrl?: string;
}

export type PreviewReads = Map<string, PreviewRead>;

/** Share one request and object URL between consumers of a private image preview. */
export function useAttachmentPreviewUrl(
  preview: AttachmentImagePreviewRequest | undefined,
  reads: PreviewReads,
  enabled = true,
) {
  const { documentUid, sessionId } = preview ?? {};
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    setUrl(undefined);
    if (!enabled || documentUid === undefined || sessionId === undefined) return;

    const key = `${sessionId}/${documentUid}`;
    let read = reads.get(key);
    if (!read) {
      const controller = new AbortController();
      const current: PreviewRead = {
        controller,
        readers: 0,
        result: fetchAttachmentImagePreview({ documentUid, sessionId }, controller.signal)
          .then((blob) => {
            controller.signal.throwIfAborted();
            current.objectUrl = URL.createObjectURL(blob);
            return current.objectUrl;
          })
          .catch((error: unknown) => {
            if (reads.get(key) === current) reads.delete(key);
            throw error;
          }),
      };
      reads.set(key, current);
      read = current;
    }

    let active = true;
    read.readers += 1;
    void read.result.then(
      (result) => {
        if (active) setUrl(result);
      },
      () => {
        if (active) setUrl(null);
      },
    );
    return () => {
      active = false;
      read.readers -= 1;
      if (read.readers > 0) return;
      if (reads.get(key) === read) reads.delete(key);
      read.controller.abort();
      if (read.objectUrl) URL.revokeObjectURL(read.objectUrl);
    };
  }, [documentUid, sessionId, reads, enabled]);
  if (!enabled) return undefined;
  return preview ? url : null;
}
