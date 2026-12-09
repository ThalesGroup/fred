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

// The `options` slot is the per-pack config surface (e.g. the PowerPoint
// template upload): it must render only while the pack is active, so an
// inactive pack never mounts its options (whose effects would otherwise, for
// ppt_filler, register a Save-blocking "template required" error for a pack the
// user hasn't even turned on).

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ToolPack } from "../toolPacks";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ToolPackCard } from "./ToolPackCard";

const pack: ToolPack = {
  id: "powerpoint_document",
  icon: "slideshow",
  titleKey: "pack.title",
  descriptionKey: "pack.description",
  includes: [],
  enablesCapabilityIds: ["ppt_filler"],
};

function render(checked: boolean): string {
  return renderToStaticMarkup(
    <ToolPackCard
      pack={pack}
      checked={checked}
      disabled={false}
      availableIds={new Set(["ppt_filler"])}
      activeIds={new Set(checked ? ["ppt_filler"] : [])}
      onToggle={() => {}}
      options={<div data-testid="pack-options">options</div>}
    />,
  );
}

describe("ToolPackCard options slot", () => {
  it("renders the options only when the pack is active", () => {
    expect(render(false)).not.toContain("pack-options");
    expect(render(true)).toContain("pack-options");
  });
});

describe("ToolPackCard compact header", () => {
  const withIncluded: ToolPack = {
    ...pack,
    includes: [
      { capabilityId: "ppt_filler", labelKey: "cap.ppt" },
      { capabilityId: "missing_cap", labelKey: "cap.missing" },
    ],
  };

  const html = renderToStaticMarkup(
    <ToolPackCard
      pack={withIncluded}
      checked={false}
      disabled={false}
      availableIds={new Set(["ppt_filler"])}
      activeIds={new Set()}
      onToggle={() => {}}
    />,
  );

  it("makes the card body the pack switch and keeps the expand zone apart", () => {
    const body = html.slice(html.indexOf('role="switch"'), html.indexOf("</button>"));
    expect(html).toContain('aria-checked="false"');
    expect(body).not.toContain("aria-expanded");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("cap.ppt");
  });

  it("flags a capability the admin has not enabled as a description of the switch", () => {
    expect(html).toMatch(/role="switch"[^>]*aria-describedby=/);
    expect(html).toContain("rework.teams.formAgent.capabilities.included.missing");
    expect(html).not.toContain('aria-label="rework.teams.formAgent.capabilities.included.missing"');
  });

  it("names the expand button after its pack", () => {
    expect(html).toContain('aria-label="rework.teams.formAgent.capabilities.included.expandLabel"');
  });
});

describe("ToolPackCard beta badge", () => {
  const markup = (enablesCapabilityIds: string[]) =>
    renderToStaticMarkup(
      <ToolPackCard
        pack={{ ...pack, enablesCapabilityIds }}
        checked={false}
        disabled={false}
        availableIds={new Set(enablesCapabilityIds)}
        activeIds={new Set()}
        onToggle={() => {}}
      />,
    );

  it("shows Beta next to the title of a pack enabling a beta capability", () => {
    expect(markup(["ppt_builder"])).toContain('aria-label="Beta"');
    expect(markup(["word_template"])).toContain('aria-label="Beta"');
    expect(markup(["business_process"])).toContain('aria-label="Beta"');
  });

  it("shows no badge for other packs", () => {
    expect(markup(["ppt_filler"])).not.toContain('aria-label="Beta"');
  });
});
