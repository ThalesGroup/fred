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

// Renderers for the frozen base `UiPart` kinds (link, geo).
// Capability kinds come from plugins.

import type { LinkPart } from "../../../slices/runtime/runtimeOpenApi";
import { lazy } from "react";
import { useTranslation } from "react-i18next";
import { CitationLinkChip } from "@shared/molecules/ArtifactLinks/CitationLinkChip";
import type { UiPartIdentity, UiPartRenderer, UiPartRendererProps } from "./types";

// Split out: Leaflet and ECharts load with the first map or chart, not with
// the application. UiParts renders each part inside a Suspense boundary.
const GeoPartRenderer = lazy(async () => ({ default: (await import("./geo/GeoPartRenderer")).GeoPartRenderer }));
const ChartPartRenderer = lazy(async () => ({ default: (await import("./chartPartRenderer")).ChartPartRenderer }));

// Citations open the third-party page directly; every other kind is a Fred file.
function LinkPartRenderer({ part }: UiPartRendererProps) {
  const { t } = useTranslation();
  const link = part as unknown as LinkPart;
  if (link.kind === "download" && !link.href) {
    return (
      <span>
        {link.file_name || link.title || t("chatbot.artifactLinks.fallbackName")} (
        {t("chatbot.artifactLinks.unavailable")})
      </span>
    );
  }
  return link.kind === "citation" ? <CitationLinkChip link={link} /> : null;
}

/**
 * A download chip is about its file: the same href twice in a message is one chip.
 * Other links, citations first, may legitimately repeat an href and are never merged.
 */
export const builtinPartIdentities: Record<string, UiPartIdentity> = {
  link: (part) => (part.kind === "download" && typeof part.href === "string" ? part.href : undefined),
};

/** Registry seed for the frozen base kinds; plugin kinds must not collide. */
export const builtinPartRenderers: Record<string, UiPartRenderer> = {
  link: LinkPartRenderer,
  geo: GeoPartRenderer,
  chart: ChartPartRenderer,
};
