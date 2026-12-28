// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import type { Document, FailureCode, StorageSummary, Summary } from "../../../slices/controlPlane/controlPlaneOpenApi";
import type {
  DocumentMetadata,
  ResourceTypeStatsEntry,
} from "../../../slices/legacyKnowledgeFlow/knowledgeFlowOpenApi";
import { KeyCloakService } from "../../../security/KeycloakService";
import { handlePlatformAccessResponse } from "../../../common/platformAccess";
import { downloadManyAsZip } from "../../../utils/downloadUtils";
import { managerActor } from "./managerImportRun";

export type ResourceDocument = DocumentMetadata & { managerDocument?: Document; managerProcessing?: Summary };
/** Presentation only: no tags, ingestion results or KF identifiers are synthesized. */
export function presentManagerDocument(document: Document, processing?: Summary): ResourceDocument {
  return {
    managerDocument: document,
    managerProcessing: processing,
    identity: { document_uid: document.id, document_name: document.name, uploaded_by: document.created_by },
    source: { source_type: "push", date_added_to_kb: document.created_at, retrievable: document.retrievable },
    file: { file_size_bytes: document.size, mime_type: document.mime, sha256: document.sha256 },
    processing: {
      profile: processing?.profile,
      stages: {
        raw: "done",
        ...(processing?.status === "succeeded"
          ? {
              preview: "done" as const,
              ...(processing.vectors > 0 ? { vector: "done" as const } : {}),
              ...(processing.rows !== null ? { sql: "done" as const } : {}),
            }
          : {}),
      },
    },
  };
}
const processingFailureKeys = {
  unsupported_input: "unsupported_input",
  access_changed: "access_changed",
  integrity_failure: "integrity_failure",
  extraction_failed: "extraction_failed",
  preview_failed: "preview_failed",
  indexing_failed: "indexing_failed",
  capacity_exceeded: "capacity_exceeded",
  worker_failed: "worker_failed",
  deadline_exceeded: "deadline_exceeded",
  delivery_unknown: "delivery_unknown",
  superseded: "superseded",
} satisfies Record<FailureCode, string>;
/** Only stable server codes are presented; diagnostic payloads never become HTML. */
export function managerProcessingFailure(code: string | null | undefined, t: (key: string) => string) {
  const key =
    code && Object.prototype.hasOwnProperty.call(processingFailureKeys, code)
      ? processingFailureKeys[code as FailureCode]
      : "worker_failed";
  return t(`rework.documentStorage.processingErrors.${key}`);
}
export function managerProcessingErrors(processing: Summary | undefined, t: (key: string) => string) {
  if (processing?.status !== "failed") return undefined;
  return { [processing.stage]: managerProcessingFailure(processing.error_code, t) };
}
export function managerTypeStats(summary?: StorageSummary): ResourceTypeStatsEntry[] | undefined {
  if (!summary) return undefined;
  const buckets = new Map<string, ResourceTypeStatsEntry>();
  for (const row of summary.types) {
    const mime = row.mime.toLowerCase();
    const bucket = mime.includes("pdf")
      ? "pdf"
      : /presentation|powerpoint/.test(mime)
        ? "ppt"
        : /spreadsheet|excel|csv/.test(mime)
          ? "excel"
          : /text|word|document/.test(mime)
            ? "text"
            : "other";
    const value = buckets.get(bucket) ?? { bucket, count: 0, size_bytes: 0 };
    value.count += row.documents;
    value.size_bytes += row.bytes;
    buckets.set(bucket, value);
  }
  return [...buckets.values()];
}
export const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
let downloading = false;

/** Individual and bulk reads share one memory budget and one download slot. */
export async function downloadManagerDocuments(
  files: { document: Pick<Document, "id" | "name" | "size">; filename: string; versionId?: string }[],
  signal?: AbortSignal,
): Promise<void> {
  if (downloading) throw new Error("download_busy");
  const total = files.reduce((sum, { document }) => sum + document.size, 0);
  if (!Number.isSafeInteger(total) || total > MAX_DOWNLOAD_BYTES || files.some(({ document }) => document.size < 0))
    throw new Error("file_too_large");
  downloading = true;
  const actor = managerActor();
  const controller = new AbortController();
  const active = () => {
    if (managerActor() !== actor) controller.abort();
    controller.signal.throwIfAborted();
    signal?.throwIfAborted();
  };
  const requestSignal = AbortSignal.any([controller.signal, ...(signal ? [signal] : []), AbortSignal.timeout(610_000)]);
  try {
    active();
    await downloadManyAsZip(
      files.map(({ document, filename, versionId }) => ({
        filename,
        fetchBlob: async () => {
          active();
          await KeyCloakService.ensureFreshToken(30);
          active();
          const path = versionId ? `/versions/${encodeURIComponent(versionId)}/content` : "/content";
          const response = await fetch(`/control-plane/v1/documents/${encodeURIComponent(document.id)}${path}`, {
            headers: { Authorization: `Bearer ${KeyCloakService.GetToken() ?? ""}` },
            cache: "no-store",
            redirect: "error",
            signal: requestSignal,
          });
          await handlePlatformAccessResponse(response);
          active();
          if (!response.ok) throw new Error(`download_failed_${response.status}`);
          if (
            response.headers.get("content-length") === null ||
            Number(response.headers.get("content-length")) !== document.size
          )
            throw new Error("download_integrity_failure");
          const reader = response.body?.getReader();
          if (!reader) throw new Error("download_integrity_failure");
          const chunks: Uint8Array<ArrayBuffer>[] = [];
          let size = 0;
          try {
            for (;;) {
              active();
              const { value, done } = await reader.read();
              active();
              if (done) break;
              size += value.byteLength;
              if (size > document.size) throw new Error("download_integrity_failure");
              chunks.push(value as Uint8Array<ArrayBuffer>);
            }
          } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
          }
          if (size !== document.size) throw new Error("download_integrity_failure");
          return new Blob(chunks);
        },
      })),
      "resources.zip",
      requestSignal,
      active,
    );
  } finally {
    downloading = false;
  }
}

/** The current version or a kept one, with the same integrity and identity guards as a ZIP. */
export async function downloadManagerDocument(
  document: Pick<Document, "id" | "name" | "size">,
  versionId?: string,
): Promise<void> {
  return downloadManagerDocuments([{ document, filename: document.name, versionId }]);
}
