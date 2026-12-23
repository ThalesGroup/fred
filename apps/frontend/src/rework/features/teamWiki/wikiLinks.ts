// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { WikiPageSummary } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { buildFrontendPath, resolveSourceHref } from "../../utils/frontendPath";

/** Resolve only this published Wiki's links, including MarkdownRenderer's prefixed paths. */
export function wikiLinkTarget(
  href: string | undefined,
  sourceId: string,
  pages: readonly WikiPageSummary[],
  basename?: string,
): { slug: string; hash: string } | null {
  if (!href || href.startsWith("#")) return null;
  const prefix = buildFrontendPath(`/team/${encodeURIComponent(sourceId)}/wiki/`, basename);
  const resolved = resolveSourceHref(href, basename);
  const relative = resolved.startsWith(prefix) ? resolved.slice(prefix.length) : href.replace(/^\.\//, "");
  let slug: string;
  try {
    slug = decodeURIComponent(relative.split(/[?#]/)[0]).replace(/\.md$/, "");
  } catch {
    return null;
  }
  if (!pages.some((page) => page.slug === slug)) return null;
  const hashIndex = relative.indexOf("#");
  return { slug, hash: hashIndex < 0 ? "" : relative.slice(hashIndex) };
}
