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

// A `ui.visible_when` gate that is itself hidden hides its dependants: a stored
// `bind_libraries` must not show the library picker while team documents is off.
// The optional badge sits right after the capability name.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BetaBadge } from "@shared/atoms/BetaBadge/BetaBadge";
import type { CapabilityCatalogEntry } from "../../../../../../slices/controlPlane/controlPlaneOpenApi";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const configWidgetFor = vi.hoisted(() => vi.fn());
vi.mock("../../../../../features/capabilities/configWidgetRegistry.ts", () => ({ configWidgetFor }));

vi.mock("../TuningFieldRenderer.tsx", () => ({
  TuningFieldRenderer: ({ field }: { field: { key: string } }) => <span>{`field:${field.key}`}</span>,
}));

import { CapabilityCard, CapabilityConfigForm } from "./CapabilityCard";

afterEach(() => configWidgetFor.mockReset());

const FIELDS = [
  { key: "team_documents", type: "boolean", title: "t", default: true },
  { key: "bind_libraries", type: "boolean", title: "b", default: false, ui: { visible_when: "team_documents" } },
  { key: "library_tag_ids", type: "array", title: "l", ui: { visible_when: "bind_libraries" } },
  { key: "rerank", type: "boolean", title: "r", default: false, ui: { group: "retrieval", advanced: true } },
] as NonNullable<CapabilityCatalogEntry["config_fields"]>;

function render(configValues: Record<string, unknown>): string {
  return renderToStaticMarkup(
    <CapabilityConfigForm
      capability={{ id: "document_access" } as CapabilityCatalogEntry}
      configFields={FIELDS}
      configValues={configValues}
      disabled={false}
      assetFiles={{}}
      onConfigChange={() => {}}
      onAssetFileChange={() => {}}
      onBlockingErrorChange={() => {}}
    />,
  );
}

describe("CapabilityConfigForm visible_when", () => {
  it("passes the agent template runtime to capability widgets when catalog entries omit it", () => {
    configWidgetFor.mockReturnValue(({ runtimeId }: { runtimeId?: string }) => <span>{runtimeId}</span>);
    const html = renderToStaticMarkup(
      <CapabilityConfigForm
        capability={{ id: "word_template" } as CapabilityCatalogEntry}
        runtimeId="agent-runtime"
        configFields={
          [
            { key: "template_library", type: "array", title: "Templates", ui: { widget: "word_template_library" } },
          ] as NonNullable<CapabilityCatalogEntry["config_fields"]>
        }
        configValues={{}}
        disabled={false}
        assetFiles={{}}
        onConfigChange={() => {}}
        onAssetFileChange={() => {}}
        onBlockingErrorChange={() => {}}
      />,
    );
    expect(html).toContain("agent-runtime");
  });
  it("renders reranking in the advanced section", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => {
      root.render(
        <CapabilityConfigForm
          capability={{ id: "document_access" } as CapabilityCatalogEntry}
          configFields={FIELDS}
          configValues={{}}
          disabled={false}
          assetFiles={{}}
          onConfigChange={() => {}}
          onAssetFileChange={() => {}}
          onBlockingErrorChange={() => {}}
        />,
      );
    });
    const advanced = container.querySelector("button");
    expect(advanced?.textContent).toContain("rework.teams.formAgent.advancedSettings");
    expect(container.textContent).not.toContain("field:rerank");
    act(() => advanced?.click());
    expect(container.textContent).toContain("field:rerank");
    act(() => root.unmount());
  });
  it("shows the picker while its whole gate chain is on", () => {
    expect(render({ team_documents: true, bind_libraries: true })).toContain("field:library_tag_ids");
  });

  it("hides the picker when its gate is hidden, even if the gate's value is on", () => {
    const html = render({ team_documents: false, bind_libraries: true });
    expect(html).not.toContain("field:bind_libraries");
    expect(html).not.toContain("field:library_tag_ids");
  });
});

describe("CapabilityCard included with the agent", () => {
  it("shows its badge and configuration, and no switch to turn it off", () => {
    const html = renderToStaticMarkup(<CapabilityCard name="Documents" included subForm={<span>config</span>} />);

    expect(html).toContain("rework.teams.formAgent.capabilities.builtIn.badge");
    expect(html).toContain("config");
    expect(html).toContain('data-checked="true"');
    expect(html).not.toContain('type="checkbox"');
  });
});

it.each([{ included: true as const }, { checked: true, disabled: true, onToggle: () => {} }])(
  "explains platform activation on hover for a required capability (%o)",
  (props) => {
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const hoverHeader = () => {
      const name = [...container.querySelectorAll("span")].find((span) => span.textContent === "Slides");
      act(() => name?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
      return document.querySelector('[role="tooltip"]');
    };

    try {
      act(() => root.render(<CapabilityCard name="Slides" {...props} />));
      expect(hoverHeader()).toBeNull();

      act(() => root.render(<CapabilityCard name="Slides" platformDefault {...props} />));
      expect(hoverHeader()?.textContent).toBe("rework.teams.formAgent.capabilities.platformDefaultHint");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  },
);

const renderWithBadge = (badge?: React.ReactNode) =>
  renderToStaticMarkup(
    <CapabilityCard name="Slides" checked={false} disabled={false} onToggle={() => {}} badge={badge} />,
  );

describe("CapabilityCard badge", () => {
  it("renders the badge after the name", () => {
    const html = renderWithBadge(<BetaBadge />);
    expect(html.indexOf("Slides")).toBeLessThan(html.indexOf('aria-label="Beta"'));
  });

  it("renders no badge by default", () => {
    expect(renderWithBadge()).not.toContain('aria-label="Beta"');
  });
});
