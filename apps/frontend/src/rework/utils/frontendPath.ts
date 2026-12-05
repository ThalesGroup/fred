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

/** Plain anchors do not inherit React Router's configured basename. */
export function normalizeBasename(basename: string): string {
  if (basename === "/") return "";
  return basename.endsWith("/") ? basename.slice(0, -1) : basename;
}

export function isSafeRootPath(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//") && !href.includes("\\") && !/\s/.test(href);
}

/** Build an anchor from a canonical UI route, which never includes the basename. */
export function buildFrontendPath(path: string, basename = getConfig().frontend_basename): string {
  return `${normalizeBasename(basename)}${path}`;
}

/** Source links use UI namespaces; API and authenticated download paths stay untouched. */
export function resolveSourceHref(href: string, basename?: string): string {
  const sourcePath = /^\/(?:team|documents)\//;
  if (!isSafeRootPath(href) || !sourcePath.test(href)) return href;
  const base = normalizeBasename(basename ?? getConfig().frontend_basename);
  // A basename can itself be /documents or /team: only strip it when the
  // remainder is still a source route, never from a canonical document path.
  if (base && href.startsWith(`${base}/`) && sourcePath.test(href.slice(base.length))) return href;
  return buildFrontendPath(href, base);
}
