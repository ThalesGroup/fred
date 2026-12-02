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

// UiParts host dispatches every part through the registry, renders
// a capability's card inline, and SKIPS unknown kinds without crashing.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { RawUiPart } from "@rework/types/parts";
import { UiParts } from "./UiParts";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (value: string) => value }),
}));

vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError: () => undefined, showSuccess: () => undefined }),
}));

vi.mock("@shared/atoms/Icon/Icon", () => ({
  default: ({ type }: { type: string }) => <span data-icon={type} />,
}));

vi.mock("@rework/features/capabilities/partRendererRegistry", async (importOriginal) => {
  // Delegate to the real registry (so the frozen `link`/`geo` parts keep their
  // real renderers) and add one stub kind. This file tests the host that
  // dispatches parts through the registry; pinning it to whichever capability
  // ships a pure renderer is how it broke when one was retired.
  const actual = await importOriginal<typeof import("@rework/features/capabilities/partRendererRegistry")>();
  const ProbeCard = ({ part }: { part: { title?: string; body?: string } }) => (
    <div aria-label="probe card">
      <strong>{part.title}</strong>
      <span>{part.body}</span>
    </div>
  );
  return {
    ...actual,
    rendererForPartKind: (kind: string) => (kind === "probe_card" ? ProbeCard : actual.rendererForPartKind(kind)),
  };
});

function render(parts: RawUiPart[]): string {
  return renderToStaticMarkup(<UiParts parts={parts} />);
}

const LINK: RawUiPart = {
  type: "link",
  kind: "download",
  href: "https://example.test/report.pdf",
  file_name: "report.pdf",
};
const CITATION: RawUiPart = { type: "link", kind: "citation", href: "https://example.test/paper", title: "Paper" };
const GEO: RawUiPart = { type: "geo", geojson: { type: "FeatureCollection", features: [{}, {}] } };
const PROBE_CARD: RawUiPart = { type: "probe_card", title: "Probe card", body: "HELLO" };
const UNKNOWN: RawUiPart = { type: "part_kind_from_the_future", payload: "??" };

describe("UiParts", () => {
  it("renders a link part as a download chip", () => {
    const html = render([LINK]);
    expect(html).toContain("report.pdf");
    expect(html).toContain("chatbot.artifactLinks.downloadAria");
  });

  it("renders a geo map through the registry", () => {
    const html = render([GEO]);
    expect(html).toContain('role="region"');
    expect(html).toContain("chatbot.uiParts.geoAria");
    expect(html).toContain("chatbot.uiParts.geoLocations");
  });

  it("keeps a points map and a zone map from the same turn", () => {
    const zone: RawUiPart = {
      type: "geo",
      geojson: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [5.9, 43.1],
                  [5.97, 43.1],
                  [5.93, 43.07],
                  [5.9, 43.1],
                ],
              ],
            },
            properties: { name: "Zone" },
          },
        ],
      },
    };
    const html = render([GEO, zone]);
    expect(html.match(/role="region"/g)).toHaveLength(2);
    expect(html).toContain("Zone");
  });

  it("renders a capability's custom card inline", () => {
    const html = render([PROBE_CARD]);
    expect(html).toContain("Probe card");
    expect(html).toContain("HELLO");
    expect(html).toContain("probe card");
  });

  it("silently skips unknown kinds — no crash, siblings still render", () => {
    const html = render([UNKNOWN, PROBE_CARD]);
    expect(html).toContain("Probe card");
    expect(html).not.toContain("part_kind_from_the_future");
    expect(html).not.toContain("??");
  });

  it("renders nothing when no part has a registered renderer", () => {
    expect(render([UNKNOWN])).toBe("");
    expect(render([])).toBe("");
  });

  it("renders mixed known kinds side by side", () => {
    const html = render([LINK, GEO, PROBE_CARD]);
    expect(html).toContain("report.pdf");
    expect(html).toContain("chatbot.uiParts.geoAria");
    expect(html).toContain("HELLO");
  });

  it("shows one chip per file when the same download comes twice", () => {
    const other: RawUiPart = { ...LINK, href: "https://example.test/other.pdf", file_name: "other.pdf" };
    const html = render([LINK, other, { ...LINK }]);
    expect(html.match(/chatbot\.artifactLinks\.downloadAria/g)).toHaveLength(2);
    expect(html).toContain("other.pdf");
  });

  it("groups citations under one collapsed list with up to five distinct domain icons", () => {
    const otherSites = ["one", "two", "three", "four", "five", "six"].map((host) => ({
      ...CITATION,
      href: `https://${host}.test/paper`,
    }));
    const html = render([
      CITATION,
      { ...CITATION, title: "Paper, section 2" },
      ...otherSites,
      { ...CITATION, href: "file:///private", title: "Unsafe source" },
      LINK,
    ]);
    const summary = html.match(/<summary[^>]*>(.*?)<\/summary>/)?.[1];
    expect(html).toMatch(/<details class="[^"]+">/);
    expect(summary).toContain("chatbot.uiParts.showSources");
    expect(summary).toContain("chatbot.uiParts.hideSources");
    expect(summary).toContain("+3");
    expect(summary?.match(/<img /g)).toHaveLength(5);
    expect(summary?.match(/https:\/\/example.test\/favicon.ico/g)).toHaveLength(1);
    expect(summary).not.toContain("five.test");
    expect(html).toMatch(/<img[^>]*src="https:\/\/five.test\/favicon.ico"/);
    expect(html.match(/chatbot\.artifactLinks\.citationAria/g)).toHaveLength(8);
    expect(html).toContain("Paper, section 2");
    expect(html).toContain("chatbot.artifactLinks.downloadAria");
    expect(html).not.toContain("Unsafe source");
  });

  it("shows the action label without an overflow indicator for five sources", () => {
    const html = render(Array.from({ length: 5 }, () => CITATION));
    const summary = html.match(/<summary[^>]*>(.*?)<\/summary>/)?.[1];
    expect(summary).toContain("chatbot.uiParts.showSources");
    expect(summary).not.toMatch(/>\+\d+</);
  });

  it("keeps a repeated link that is not a download", () => {
    const view: RawUiPart = { ...LINK, kind: "view" };
    const html = render([view, { ...view }]);
    expect(html.match(/chatbot\.artifactLinks\.downloadAria/g)).toHaveLength(2);
  });
});
