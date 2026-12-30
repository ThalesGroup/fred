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

import { getConfig } from "../../common/config";
import { buildFrontendPath } from "./frontendPath";
import type { VectorSearchHit } from "../../slices/runtime/runtimeOpenApi";

type DocumentViewerSource = Pick<VectorSearchHit, "uid"> &
  Partial<Pick<VectorSearchHit, "title" | "file_name" | "author" | "repository" | "citation_url">>;

/**
 * Decode a markdown preview payload that may be plain text or base64-encoded UTF-8.
 *
 * Why this function exists:
 * - knowledge-flow preview responses may arrive as base64 while the UI still needs
 *   to render readable Unicode text in the document viewer
 * - raw `atob()` corrupts non-ASCII content, so the decode must round-trip UTF-8 safely
 *
 * How to use it:
 * - pass the raw API `content` field before storing it in UI state
 * - if the input is not valid base64, the original string is returned unchanged
 *
 * Example:
 * - `setContent(decodeMaybeBase64Utf8(resp?.content ?? ""));`
 */
export function decodeMaybeBase64Utf8(value: string): string {
  try {
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return value;
  }
}

/**
 * Extract the first H1 line from markdown to use as a fallback document title.
 *
 * Why this function exists:
 * - citation-opened documents may not provide a complete title in query params
 * - the viewer still needs a stable human-readable heading when metadata is sparse
 *
 * How to use it:
 * - pass the decoded markdown body after loading succeeds
 * - use the returned value only as a fallback after explicit metadata
 *
 * Example:
 * - `const title = paramTitle ?? extractH1(markdown) ?? uid;`
 */
export function extractH1(markdown: string): string | null {
  const match = /^#\s+(.+)$/m.exec(markdown);
  return match?.[1]?.trim() ?? null;
}

/**
 * Whether a file name denotes a PDF, for choosing a DocumentViewer render strategy.
 *
 * Why this function exists:
 * - `DocumentViewer` picks native PDF rendering vs. markdown extraction purely from
 *   the file's extension — the one signal available at both call sites (chat
 *   citation query params, corpus document metadata)
 *
 * How to use it:
 * - pass the document's real file name (with extension), not its display title
 *
 * Example:
 * - `isPdfFile(doc.identity.document_name) // true for "report.pdf"`
 */
export function isPdfFile(fileName: string | null | undefined): boolean {
  return !!fileName && fileName.toLowerCase().endsWith(".pdf");
}

export function isEmailFile(fileName: string | null | undefined): boolean {
  return !!fileName && /\.(eml|msg)$/i.test(fileName);
}

/** Word and PowerPoint extensions the backend can render as PDF for the viewer. */
const OFFICE_DOCUMENT_SUFFIXES = [".docx", ".doc", ".odt", ".pptx", ".ppt"];

/**
 * Whether a file name denotes an office document the backend renders as PDF.
 *
 * Why this function exists:
 * - browsers cannot display a Word or PowerPoint document, so its "view the file itself" mode goes
 *   through `GET /raw_content/pdf/{uid}`, which converts it once with LibreOffice.
 *   The extension is the one signal available at both viewer call sites
 * - the list is deliberately the same one the backend accepts
 *   (`PDF_RENDERABLE_SUFFIXES` in `content_service.py`): a format listed here but not
 *   there would offer a toggle that 415s
 *
 * How to use it:
 * - pass the document's real file name (with extension), not its display title
 *
 * Example:
 * - `isOfficeDocumentFile("rapport.docx") // true`
 */
export function isOfficeDocumentFile(fileName: string | null | undefined): boolean {
  if (!fileName) return false;
  const lower = fileName.toLowerCase();
  return OFFICE_DOCUMENT_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/** These previews read the original via the authenticated download endpoint. */
export function hasLocalPreview(fileName: string | null | undefined): boolean {
  return isTabularFile(fileName) || /\.txt$/i.test(fileName ?? "");
}

export function hasNativePreview(fileName: string | null | undefined): boolean {
  return isPdfFile(fileName) || isOfficeDocumentFile(fileName) || hasLocalPreview(fileName);
}

/**
 * The URL serving a document as PDF bytes, for the native `PdfStreamingDocumentViewer`.
 *
 * Why this function exists:
 * - a PDF is streamed from storage untouched, while a Word or PowerPoint document has to go
 *   through the rendering endpoint. Resolving that here keeps the format knowledge in
 *   one place instead of leaking it into the PDF viewer component
 *
 * How to use it:
 * - use for PDF and Office documents rendered as PDF
 *
 * Example:
 * - `documentPdfSourceUrl("abc") // "/control-plane/v1/documents/abc/preview?artifact=native"`
 */
export function documentPdfSourceUrl(documentUid: string): string {
  return `/control-plane/v1/documents/${encodeURIComponent(documentUid)}/preview?artifact=native`;
}

export function isTabularFile(fileName: string | null | undefined): boolean {
  return /\.(csv|tsv|xlsx)$/i.test(fileName ?? "");
}

/**
 * Build a basename-aware internal route to the rework document viewer.
 *
 * Why this function exists:
 * - source citations open documents in a new tab via a plain anchor, which does not
 *   automatically inherit the React Router basename
 * - the path must keep working when the frontend is deployed under a subpath
 *
 * How to use it:
 * - pass the source hit that originated from a citation and the configured frontend basename
 * - use the returned string as the anchor `href` for internal document links
 *
 * Example:
 * - `const href = buildDocumentViewerPath(source, getConfig().frontend_basename);`
 */
export function buildDocumentViewerPath(
  source: DocumentViewerSource,
  basename = getConfig().frontend_basename,
): string {
  const params = new URLSearchParams();
  if (source.title) params.set("title", source.title);
  if (source.file_name) params.set("file", source.file_name);
  if (source.author) params.set("author", source.author);
  if (source.repository) params.set("repo", source.repository);

  const query = params.toString();
  const path = buildFrontendPath(`/documents/${encodeURIComponent(source.uid)}`, basename);
  const fragment = source.citation_url?.match(/#.*$/)?.[0] ?? "";
  return `${path}${query ? `?${query}` : ""}${fragment}`;
}

/** Managed source references are routing metadata, not repository display names. */
export function sourceRepositoryLabel(repository: string | null | undefined): string | undefined {
  const label = repository?.trim();
  return !label || label === "manual" || label.startsWith("manager:") ? undefined : label;
}
