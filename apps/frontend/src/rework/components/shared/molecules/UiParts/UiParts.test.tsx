// @vitest-environment happy-dom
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
import { prerender } from "react-dom/static";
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
  // A code-split renderer whose chunk never arrives: its loading state, whatever the test order.
  const { lazy } = await import("react");
  const PendingCard = lazy(() => new Promise<never>(() => {}));
  return {
    ...actual,
    rendererForPartKind: (kind: string) =>
      kind === "probe_card" ? ProbeCard : kind === "pending_card" ? PendingCard : actual.rendererForPartKind(kind),
  };
});

function render(parts: RawUiPart[]): string {
  return renderToStaticMarkup(<UiParts parts={parts} />);
}

/** Render once every code-split renderer (map, chart) has loaded. */
async function renderLoaded(parts: RawUiPart[]): Promise<string> {
  const { prelude } = await prerender(<UiParts parts={parts} />);
  return new Response(prelude).text();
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

describe("UiParts (#1977)", () => {
  it("leaves file actions to the drawer without a duplicate download chip", () => {
    const html = render([LINK]);
    expect(html).not.toContain("report.pdf");
    expect(html).not.toContain("chatbot.artifactLinks.downloadAria");
  });

  it("shows a loading state while a code-split renderer loads", () => {
    const html = render([{ type: "pending_card" }, PROBE_CARD]);
    expect(html).toContain('role="status"');
    expect(html).toContain("app.loading.generic");
    expect(html).toContain("HELLO");
  });

  it("renders a geo map through the registry", async () => {
    const html = await renderLoaded([GEO]);
    expect(html).toContain('role="region"');
    expect(html).toContain("chatbot.uiParts.geoAria");
    expect(html).toContain("chatbot.uiParts.geoLocations");
  });

  it("keeps a points map and a zone map from the same turn", async () => {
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
    const html = await renderLoaded([GEO, zone]);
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

  it("renders mixed known kinds side by side", async () => {
    const html = await renderLoaded([LINK, GEO, PROBE_CARD]);
    expect(html).not.toContain("report.pdf");
    expect(html).toContain("chatbot.uiParts.geoAria");
    expect(html).toContain("HELLO");
  });

  it("keeps every citation, even two of the same page", () => {
    const html = render([CITATION, { ...CITATION, title: "Paper, section 2" }]);
    expect(html.match(/chatbot\.artifactLinks\.citationAria/g)).toHaveLength(2);
  });

  it("keeps archived cards readable without mounting capability writers", () => {
    const html = renderToStaticMarkup(
      <UiParts
        readOnly
        parts={[
          PROBE_CARD,
          LINK,
          {
            type: "writable_document",
            document_id: "archive",
            content_md: "Retained **document**",
            updated_at: "2026-01-01",
          },
        ]}
      />,
    );
    expect(html).not.toContain("probe card");
    expect(html).toContain("report.pdf");
    expect(html).toContain("Retained");
    expect(html).toContain("<strong>document</strong>");
  });
});
