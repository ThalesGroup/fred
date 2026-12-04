// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { VectorSearchHit } from "../../../../../slices/runtime/runtimeOpenApi";

export function forkResources(sources: VectorSearchHit[], localDocumentIds: ReadonlySet<string>) {
  const hiddenCitations = new Set<number>();
  for (const [index, source] of sources.entries()) {
    if (source.file_path !== "fast_ingest" || !localDocumentIds.has(source.uid)) continue;
    hiddenCitations.add(index + 1);
  }
  function omitResource(href: string): boolean {
    if (/^(?:sandbox:|attachment:|file:)/i.test(href)) return true;
    let path: string;
    try {
      path = decodeURIComponent(new URL(href, "https://fred.invalid").pathname);
    } catch {
      return false;
    }
    const document = /\/(?:documents|markdown|raw_content(?:\/(?:stream|pdf))?)\/([^/]+)(?:\/|$)/.exec(path);
    return (
      (document != null && localDocumentIds.has(document[1])) ||
      /\/(?:conversation-attachments|session-attachments|conversation-files)\//i.test(path) ||
      /\/fs\/(?:download|preview)\/(?:.*\/)?(?:outputs|scratchpad|\.deep|sessions|attachments)\//i.test(path)
    );
  }
  return { hiddenCitations, omitResource };
}
