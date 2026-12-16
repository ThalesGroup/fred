// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  configChange: vi.fn(),
  assetChange: vi.fn(),
  blockingChange: vi.fn(),
  platformQuery: vi.fn(),
  preparations: vi.fn(),
  platformSelection: undefined as
    | undefined
    | {
        active?: {
          assets: { asset_id: string; filename: string; sha256: string; size: number; slot_key: string }[];
          public_config?: { template_labels: string[] };
        };
        candidate?: { assets: { filename: string }[] };
      },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { filename?: string; reason?: string }) =>
      key + (values?.filename ?? values?.reason ?? ""),
  }),
}));
vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "Assistant" }),
}));
vi.mock("./WordTemplatePreparationStatus", () => ({ WordTemplatePreparationStatus: () => null }));
vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useGetTeamAgentPreparationsControlPlaneV1TeamsTeamIdAgentInstancesAgentInstanceIdPreparationsGetQuery: () =>
    h.preparations(),
  useGetPlatformCapabilityPreparationControlPlaneV1PlatformCapabilityPreparationsRuntimeIdCapabilityIdSlotKeyGetQuery: (
    ...args: unknown[]
  ) => {
    h.platformQuery(...args);
    return { currentData: h.platformSelection, isLoading: false, isError: false };
  },
}));
import { WordTemplateLibraryForm } from "./WordTemplateLibraryForm";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;

const existing = {
  template_key: "old-key",
  label: "Old template",
  filename: "Original_template.docx",
  parts_summary: { kept: true },
};
function render(library: unknown[] = [existing], assetFiles: Record<string, File[]> = {}, savedLibrary?: unknown[]) {
  act(() =>
    root.render(
      <WordTemplateLibraryForm
        capabilityId="word_template"
        runtimeId="runtime"
        disabled={false}
        configValues={{ template_library: library }}
        savedConfigValues={savedLibrary ? { template_library: savedLibrary } : undefined}
        assetFiles={assetFiles}
        onConfigChange={h.configChange}
        onAssetFileChange={h.assetChange}
        onBlockingErrorChange={h.blockingChange}
      />,
    ),
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  h.configChange.mockClear();
  h.assetChange.mockClear();
  h.blockingChange.mockClear();
  h.platformQuery.mockClear();
  h.preparations.mockReturnValue({});
  h.platformSelection = undefined;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("WordTemplateLibraryForm", () => {
  it.each([
    ["a", "B.docx"],
    ["b", "B.docx"],
    ["a", "legacy.docx"],
  ])("marks the blocked entry with sibling hash %s and stored name %s", (hash, storedName) => {
    const good = { ...existing, sha256: hash };
    const bad = { ...existing, label: "Second", template_key: "key-b", filename: "B.docx", sha256: "b" };
    h.preparations.mockReturnValue({
      currentData: {
        items: [
          {
            capability_id: "word_template",
            state: "failed",
            assets: [
              { asset_id: "id-b", filename: storedName, sha256: "b" },
              { asset_id: "id-a", filename: good.filename, sha256: hash },
            ],
            blocked_asset: { asset_id: "id-b", reason: "thales_data_protection", notice: { kind: "content_blocked" } },
          },
        ],
      },
    });
    render([good, bad]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("removeBlocked");
    const rows = container.querySelectorAll("li");
    expect(rows[0].textContent).not.toContain("dataProtection");
    expect(rows[1].textContent).toContain("dataProtection");
    expect(h.blockingChange).toHaveBeenLastCalledWith(expect.stringContaining("removeBlocked"));
    render([good]);
    expect(h.blockingChange).toHaveBeenLastCalledWith(null);
    expect(container.textContent).not.toContain("dataProtection");
  });

  it("does not move the rejected file's reason to an identical sibling after a view switch", () => {
    const good = { ...existing, sha256: "a" };
    const bad = { ...good, template_key: "key-b", label: "Other" };
    h.preparations.mockReturnValue({
      currentData: {
        items: [
          {
            capability_id: "word_template",
            state: "failed",
            assets: ["a", "b"].map((asset_id) => ({ asset_id, filename: good.filename, sha256: "a" })),
            blocked_assets: [{ asset_id: "a", notice: { kind: "prompt_blocked" } }],
          },
        ],
      },
    });
    // The rejected first row was removed before this widget mounted.
    render([bad], {}, [good, bad]);
    expect(container.textContent).not.toContain("blocked.prompt_blocked");
    expect(h.blockingChange).toHaveBeenLastCalledWith(null);
  });

  it("keeps the right reason on each blocked row until every rejected original is removed", () => {
    const b = { ...existing, template_key: "key-b", filename: "B.docx", label: "B", sha256: "b" };
    const c = { ...existing, template_key: "key-c", filename: "C.docx", label: "C", sha256: "c" };
    h.preparations.mockReturnValue({
      currentData: {
        items: [
          {
            capability_id: "word_template",
            state: "failed",
            assets: [
              { asset_id: "b", filename: b.filename, sha256: "b" },
              { asset_id: "c", filename: c.filename, sha256: "c" },
            ],
            blocked_assets: [
              { asset_id: "c", notice: { kind: "prompt_blocked" } },
              { asset_id: "b", reason: "thales_data_protection", notice: { kind: "content_blocked" } },
            ],
          },
        ],
      },
    });
    render([existing, b, c]);
    const rows = container.querySelectorAll("li");
    expect(rows[0].textContent).not.toContain("blocked.");
    expect(rows[1].textContent).toContain("blocked.dataProtection");
    expect(rows[2].textContent).toContain("blocked.prompt_blocked");
    render([existing, c]);
    expect(container.textContent).not.toContain("blocked.dataProtection");
    expect(container.querySelectorAll("li")[1].textContent).toContain("blocked.prompt_blocked");
    expect(h.blockingChange).toHaveBeenLastCalledWith(expect.stringContaining("removeBlocked"));
    render([existing]);
    expect(h.blockingChange).toHaveBeenLastCalledWith(null);
  });

  it("shows a blocking library error without opening the editor", () => {
    render([existing, { template_key: "other-key", label: "Old template" }]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "capability.word_template.form.duplicateLabel",
    );
  });

  it("updates the agent form from the inline list", () => {
    render();
    expect(container.querySelector('[data-color="info"]')).toBeNull();
    expect(container.textContent).toContain("Original_template.docx");
    const remove = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="capability.word_template.form.removeAria"]')!;
    act(() => remove().click());
    expect(h.configChange).toHaveBeenCalledWith("template_library", []);
    expect(h.assetChange).toHaveBeenCalledWith("word_template_library", null);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("adds multiple files to the form and preserves the existing template", () => {
    render();
    const files = [new File(["one"], "First.docx"), new File(["two"], "Second.docx")];
    const input = container.querySelector<HTMLInputElement>('[aria-label="capability.word_template.form.uploadAria"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: files });
    act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(h.configChange).toHaveBeenCalledWith("template_library", [
      existing,
      { label: "First" },
      { label: "Second" },
    ]);
    expect(h.assetChange).toHaveBeenCalledWith("word_template_library", files);
    render([existing, { label: "First" }, { label: "Second" }], { word_template_library: files });
    expect(container.textContent).toContain("First.docx");
    expect(container.textContent).toContain("Second.docx");
  });

  it("shows only active platform templates as read-only when the agent has none", () => {
    h.platformSelection = {
      active: {
        assets: [
          { asset_id: "one", filename: "First.docx", sha256: "a", size: 1, slot_key: "word_template_library" },
          { asset_id: "two", filename: "Second.docx", sha256: "b", size: 1, slot_key: "word_template_library" },
        ],
        public_config: { template_labels: ["Annual report", "Project plan"] },
      },
      candidate: { assets: [{ filename: "Pending.docx" }] },
    };
    render([]);
    expect(container.querySelectorAll('[data-color="info"]')).toHaveLength(1);
    expect(container.textContent).toContain("capability.word_template.form.platformDescription");
    expect(container.textContent).toContain("capability.word_template.form.platformTitle");
    expect(container.textContent).toContain("Annual report");
    expect(container.textContent).toContain("Project plan");
    expect(container.textContent).not.toContain("Pending.docx");
    expect(container.querySelector('[aria-label="capability.word_template.form.removeAria"]')).toBeNull();
    expect(container.querySelector('[aria-label="capability.word_template.form.editOne"]')).toBeNull();
    expect(h.platformQuery).toHaveBeenCalledWith(
      { runtimeId: "runtime", capabilityId: "word_template", slotKey: "word_template_library" },
      expect.objectContaining({ skip: false }),
    );
  });

  it("allows an agent library to replace a full platform library", () => {
    h.platformSelection = {
      active: {
        assets: Array.from({ length: 8 }, (_, index) => ({
          asset_id: `platform-${index}`,
          filename: `Platform-${index}.docx`,
          sha256: String(index),
          size: 1,
          slot_key: "word_template_library",
        })),
      },
    };
    render([]);
    const input = container.querySelector<HTMLInputElement>('[aria-label="capability.word_template.form.uploadAria"]')!;
    expect(input.disabled).toBe(false);
    const file = new File(["one"], "Own.docx");
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(h.configChange).toHaveBeenCalledWith("template_library", [{ label: "Own" }]);
    render([{ label: "Own" }]);
    expect(container.textContent).toContain("Own");
    expect(container.textContent).not.toContain("Platform-0.docx");
    expect(h.platformQuery).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ skip: true }));
  });
});
