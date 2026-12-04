// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { handlePlatformAccessResponse } from "../../../../../common/platformAccess";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import type {
  ExportConversationTracesApiResponse,
  ExportConversationTracesRequest,
  ListConversationTracesApiResponse,
  TraceExportMode,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { downloadManyAsZip, filenameFromDisposition, type DownloadableFile } from "../../../../../utils/downloadUtils";

const batchSize = 100;
// ZIP assembly uses browser memory for both the batch archives and the final ZIP.
export const traceExportBundleLimitMiB = 128;
const fallbackFilename = "conversation-traces.zip";

export const traceContentExportModes = [
  "masked_content",
  "shared_content",
] as const satisfies readonly TraceExportMode[];
export type TraceContentExportMode = (typeof traceContentExportModes)[number];

type ExportErrorKey =
  | "exportChanged"
  | "exportTooLarge"
  | "exportBusy"
  | "exportTimeout"
  | "exportError"
  | "exportAllEmpty"
  | "exportAllTooLarge"
  | "exportAllSingleTooLarge"
  | "exportAllSingleTimeout";

export class TraceExportError extends Error {
  constructor(
    readonly key: ExportErrorKey,
    readonly sessionId?: string,
  ) {
    super(key);
  }
}

export function exportErrorKey(error: unknown): ExportErrorKey {
  if (error instanceof TraceExportError) return error.key;
  const status =
    error && typeof error === "object" && "status" in error
      ? error.status === "PARSING_ERROR" && "originalStatus" in error
        ? error.originalStatus
        : error.status
      : undefined;
  switch (status) {
    case 404:
    case 409:
      return "exportChanged";
    case 413:
      return "exportTooLarge";
    case 429:
      return "exportBusy";
    default:
      return "exportError";
  }
}

export async function requestTraceArchive(request: ExportConversationTracesRequest, signal?: AbortSignal) {
  // Binary downloads stay outside the RTK Query cache.
  const response = await fetch("/control-plane/v1/admin/conversation-traces/export", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + (KeyCloakService.GetToken() ?? ""),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
    signal,
  });
  await handlePlatformAccessResponse(response);
  if (response.status === 503) {
    const body: { detail?: string } | null = await response.json().catch(() => null);
    if (body?.detail === "trace_export_timeout") throw new TraceExportError("exportTimeout");
  }
  if (!response.ok) throw new TraceExportError(exportErrorKey(response));
  const blob: ExportConversationTracesApiResponse = await response.blob();
  return {
    blob,
    filename: filenameFromDisposition(response.headers.get("Content-Disposition")) ?? fallbackFilename,
  };
}

/** Collect all matching IDs, then download only after every batch is ready. */
export async function downloadFilteredTraceArchive(
  readPage: (cursor: string | undefined, limit: number) => Promise<ListConversationTracesApiResponse>,
  mode: TraceContentExportMode,
  reportProgress: (done: number, total: number) => void,
  signal: AbortSignal,
) {
  const sessionIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await readPage(cursor, batchSize);
    for (const { session_id: id } of page.conversations) {
      if (sessionIds.has(id)) throw new TraceExportError("exportChanged");
      sessionIds.add(id);
    }
    cursor = page.next_cursor ?? undefined;
    if (cursor) {
      if (seenCursors.has(cursor)) throw new TraceExportError("exportChanged");
      seenCursors.add(cursor);
    }
  } while (cursor);
  if (!sessionIds.size) throw new TraceExportError("exportAllEmpty");
  await downloadTraceArchives([...sessionIds], mode, reportProgress, signal);
}

export async function downloadTraceArchives(
  ids: string[],
  mode: TraceContentExportMode,
  reportProgress: (done: number, total: number) => void,
  signal: AbortSignal,
) {
  const files: DownloadableFile[] = [];
  let totalBytes = 0;
  let done = 0;
  const timestamp = new Date().toISOString().replaceAll(/[-:]|\.\d{3}/g, "");
  const filename = `conversation-traces-${mode === "masked_content" ? "masked" : "full"}-${timestamp}`;
  reportProgress(done, ids.length);

  async function collectBatch(batch: string[]) {
    signal.throwIfAborted();
    let archive: Awaited<ReturnType<typeof requestTraceArchive>>;
    try {
      archive = await requestTraceArchive({ session_ids: batch, mode }, signal);
    } catch (error) {
      const key = exportErrorKey(error);
      if (key !== "exportTooLarge" && key !== "exportTimeout") throw error;
      if (batch.length === 1) {
        throw new TraceExportError(
          key === "exportTimeout" ? "exportAllSingleTimeout" : "exportAllSingleTooLarge",
          batch[0],
        );
      }
      // The service caps turns, evidence bytes and assembly time. Retry each half sequentially.
      const middle = Math.floor(batch.length / 2);
      await collectBatch(batch.slice(0, middle));
      await collectBatch(batch.slice(middle));
      return;
    }
    totalBytes += archive.blob.size;
    if (totalBytes > traceExportBundleLimitMiB * 1024 * 1024) throw new TraceExportError("exportAllTooLarge");
    const part = String(files.length + 1).padStart(3, "0");
    files.push({ filename: `${filename}-part-${part}.zip`, fetchBlob: () => Promise.resolve(archive.blob) });
    done += batch.length;
    reportProgress(done, ids.length);
  }

  for (let start = 0; start < ids.length; start += batchSize) {
    await collectBatch(ids.slice(start, start + batchSize));
  }
  if (files.length === 1) {
    files[0].filename = `${filename}.zip`;
  }
  await downloadManyAsZip(files, `${filename}.zip`, signal);
}
