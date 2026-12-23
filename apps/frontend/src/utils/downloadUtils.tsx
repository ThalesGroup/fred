// Copyright Thales 2025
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

import type { LinkPart } from "../slices/runtime/runtimeOpenApi";
import type { RawUiPart } from "@rework/types/parts";

import { handlePlatformAccessResponse } from "../common/platformAccess";
import JSZip from "jszip";
import { KeyCloakService } from "../security/KeycloakService";

/** Fred APIs are served through the UI's same-origin gateway, including in dev. */
export function sameOriginDownloadUrl(href: string): URL | null {
  try {
    const url = new URL(href, window.location.href);
    return /^(https?:)$/.test(url.protocol) && url.origin === window.location.origin && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

/**
 * Downloads a file by creating a temporary link and clicking it
 */
export const downloadFile = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename || "document";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

/**
 * Authenticated fetch → Blob, without saving — the building block shared by
 * `downloadAuthed` (single file) and `downloadManyAsZip` (bulk: every file
 * needs its own blob before they can be zipped together).
 *
 * Structured artifact URLs still need a destination check before attaching a token.
 */
export const fetchAuthedBlob = async (url: string): Promise<Blob> => {
  const destination = sameOriginDownloadUrl(url);
  if (!destination) throw new Error("Untrusted download destination");
  const response = await fetch(destination.href, {
    headers: { Authorization: `Bearer ${KeyCloakService.GetToken() ?? ""}` },
    // Do not forward credentials to a redirect target, even on the same origin.
    redirect: "error",
  });
  await handlePlatformAccessResponse(response);
  if (!response.ok) {
    throw new Error(`Download failed (${response.status})`);
  }
  return response.blob();
};

/**
 * Authenticated download: fetch a (session-protected) URL with the live Bearer
 * token, then save the response as a blob.
 *
 * This is the single place that turns a protected URL into a saved file; both the
 * Resources file browser and agent-produced artifact links go through it.
 */
export const downloadAuthed = async (url: string, filename: string): Promise<void> => {
  downloadFile(await fetchAuthedBlob(url), filename);
};

export interface DownloadableFile {
  filename: string;
  fetchBlob: () => Promise<Blob>;
}

/** Appends " (2)", " (3)"... before the extension until `used` no longer has the name. */
function uniqueName(filename: string, used: Set<string>): string {
  if (!used.has(filename)) return filename;
  const dot = filename.lastIndexOf(".");
  const base = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : "";
  let n = 2;
  let candidate = `${base} (${n})${ext}`;
  while (used.has(candidate)) {
    n += 1;
    candidate = `${base} (${n})${ext}`;
  }
  return candidate;
}

/**
 * Downloads one file directly; zips 2+ files into a single archive.
 *
 * Client-side only (jszip) — every blob fully round-trips through the
 * browser before zipping, no streaming, no backend involvement. Fine for
 * today's typical selection sizes; revisit with a server-side
 * streaming-zip endpoint if usage shows many/large files being
 * bulk-downloaded regularly (RFC `KNOWLEDGE-WORKSPACE-REWORK-RFC.md` §13.13).
 */
export async function downloadManyAsZip(
  files: DownloadableFile[],
  zipFilename: string,
  signal?: AbortSignal,
): Promise<void> {
  if (files.length === 0) return;
  signal?.throwIfAborted();
  if (files.length === 1) {
    const blob = await files[0].fetchBlob();
    signal?.throwIfAborted();
    downloadFile(blob, files[0].filename);
    return;
  }
  const zip = new JSZip();
  // Read each file into an ArrayBuffer BEFORE adding it. Handing `zip.file` a Blob
  // makes JSZip read it LAZILY during generateAsync, and reading several Blobs
  // there drops all but one entry to 0 bytes (seen on Firefox). A buffer is
  // consumed synchronously, so every entry keeps its bytes.
  const buffers = await Promise.all(files.map(async (f) => (await f.fetchBlob()).arrayBuffer()));
  const usedNames = new Set<string>();
  files.forEach((f, i) => {
    const name = uniqueName(f.filename, usedNames);
    usedNames.add(name);
    zip.file(name, buffers[i]);
  });
  signal?.throwIfAborted();
  const blob = await zip.generateAsync({ type: "blob" });
  signal?.throwIfAborted();
  downloadFile(blob, zipFilename);
}

export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const match = /filename="?([^"]+)"?/.exec(header);
  return match ? match[1] : null;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CONVERSATION_FILE = new RegExp(
  `^/control-plane/v1/spaces/${UUID}/sessions/${UUID}/(?:files/(${UUID})/(?:content|preview)|attachments/(${UUID})/content)$`,
);

/** Match the exact stored reference, never infer download authority from prose. */
export function conversationArtifactForHref(href: string, parts: readonly RawUiPart[]): LinkPart | undefined {
  const url = sameOriginDownloadUrl(href);
  if (!url || url.search || url.hash) return undefined;
  const match = CONVERSATION_FILE.exec(url.pathname);
  const documentId = match?.[1] ?? match?.[2];
  if (!documentId) return undefined;
  const part = parts.find(
    (part) =>
      part.type === "link" &&
      part.kind === "download" &&
      part.document_uid === documentId &&
      typeof part.href === "string" &&
      sameOriginDownloadUrl(part.href)?.href === url.href,
  );
  return part as LinkPart | undefined;
}

