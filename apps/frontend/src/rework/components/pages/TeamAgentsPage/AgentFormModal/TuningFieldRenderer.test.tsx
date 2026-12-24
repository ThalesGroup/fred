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

// Regression: the prompt-field library auto-opens ONLY on the initial empty
// state. Clearing the field while editing (e.g. wiping the system prompt) must
// NOT reopen the library — the user is writing from scratch and can reopen it
// from the "pick from library" button.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedAgentFieldSpec } from "../../../../../slices/legacyControlPlane/legacyControlPlaneOpenApi";
import { TuningFieldRenderer } from "./TuningFieldRenderer";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => {
  // Only the wiki mode options are "translated" — every other key falls through
  // to its defaultValue (or itself), which is what the enum fallback relies on.
  const CATALOG: Record<string, string> = {
    "capability.team_wiki.fields.mode.options.read": "Read only",
    "capability.team_wiki.fields.mode.options.read_write": "Read and propose",
  };
  return {
    useTranslation: () => ({
      t: (key: string, opts?: { defaultValue?: string }) => CATALOG[key] ?? opts?.defaultValue ?? key,
      i18n: { language: "en" },
    }),
  };
});

const fetchPrompt = vi.hoisted(() => vi.fn());
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [] }),
  usePromptCatalogQuery: ({ spaceId }: { spaceId: string }) => ({
    currentData: { items: [{ prompt_id: "p1", space_id: spaceId, display_name: "Prompt 1" }], next_cursor: null },
  }),
  useListPromptCategoriesQuery: () => ({ currentData: { items: [], next_cursor: null } }),
  useLazyGetPromptQuery: () => [fetchPrompt, { isLoading: false }],
}));

// Keep the picker a simple marker so its presence is trivial to assert.
vi.mock("@shared/molecules/PromptPicker/PromptPicker", () => ({
  PromptPicker: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <button data-testid="prompt-picker" onClick={() => onSelect("p1")}>
      Pick
    </button>
  ),
}));

// Stand in for the CodeMirror editor with a textarea: what is under test here
// is which of the two modes the field shows, not how the editor renders.
vi.mock("@shared/molecules/PromptEditor/PromptEditor", () => ({
  PROMPT_EDITOR_ROWS: 15,
  PromptEditor: ({ value, onChange }: { value: string; onChange: (next: string) => void }) => (
    <textarea data-testid="prompt-editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const WIKI_MODE_FIELD = {
  key: "mode",
  type: "string",
  title: "capability.team_wiki.fields.mode.title",
  enum: ["read", "read_write"],
  default: "read",
} as unknown as ManagedAgentFieldSpec;

// Enum values are storage, not copy: a field whose title is an i18n key gets its
// option labels from the same namespace.
const LITERAL_ENUM_FIELD = {
  key: "settings.output_language",
  type: "select",
  title: "Output language",
  enum: ["auto", "fr"],
  default: "auto",
} as unknown as ManagedAgentFieldSpec;

const PROMPT_FIELD = {
  key: "system_prompt",
  type: "prompt",
  title: "System prompt",
  required: false,
} as unknown as ManagedAgentFieldSpec;

let container: HTMLDivElement;
let root: Root;

function renderWithValue(value: string, onChange = vi.fn()) {
  act(() => {
    root.render(
      <TuningFieldRenderer field={PROMPT_FIELD} value={value} onChange={onChange} disabled={false} teamId="t1" />,
    );
  });
}

const pickerShown = () => !!container.querySelector('[data-testid="prompt-picker"]');
const textareaShown = () => !!container.querySelector("textarea");

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("TuningFieldRenderer — prompt library auto-open", () => {
  it("auto-opens the library on the initial EMPTY state", () => {
    renderWithValue("");
    expect(pickerShown()).toBe(true);
    expect(textareaShown()).toBe(false);
  });

  it("shows the textarea (not the library) when the field has a value", () => {
    renderWithValue("Existing prompt");
    expect(textareaShown()).toBe(true);
    expect(pickerShown()).toBe(false);
  });

  it("does NOT reopen the library when the field is cleared by editing", () => {
    // Start with content → textarea (write mode).
    renderWithValue("Existing prompt");
    expect(textareaShown()).toBe(true);

    // User wipes the field in the textarea. Use the native value setter so
    // React's controlled-input value tracker registers the change and fires
    // onChange (a plain `.value = ""` is swallowed by the tracker).
    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      nativeSetter?.call(textarea, "");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // The form re-renders with the now-empty value (as the parent would).
    renderWithValue("");

    // The library must stay closed — the write-mode textarea is still shown.
    expect(pickerShown()).toBe(false);
    expect(textareaShown()).toBe(true);
  });

  it("keeps the library closed across an unmount/remount once emptied (controlled state)", () => {
    // The form owns pickerExplicit so the decision survives a section switch
    // (which unmounts this field). Emptying it reports write mode upward.
    const changes: (boolean | null)[] = [];
    const onPickerExplicitChange = (v: boolean | null) => changes.push(v);

    act(() => {
      root.render(
        <TuningFieldRenderer
          field={PROMPT_FIELD}
          value="Existing prompt"
          onChange={vi.fn()}
          disabled={false}
          teamId="t1"
          pickerExplicit={null}
          onPickerExplicitChange={onPickerExplicitChange}
        />,
      );
    });
    expect(textareaShown()).toBe(true);

    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      nativeSetter?.call(textarea, "");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(changes).toContain(false); // reported write mode to the form

    // Simulate leaving and returning to the Prompts section: unmount, then
    // remount fresh with the persisted pickerExplicit=false and empty value.
    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(
        <TuningFieldRenderer
          field={PROMPT_FIELD}
          value=""
          onChange={vi.fn()}
          disabled={false}
          teamId="t1"
          pickerExplicit={false}
          onPickerExplicitChange={onPickerExplicitChange}
        />,
      );
    });

    expect(pickerShown()).toBe(false);
    expect(textareaShown()).toBe(true);
  });
});

describe("TuningFieldRenderer enum labels", () => {
  const renderField = (field: ManagedAgentFieldSpec, value: unknown) => {
    act(() => {
      root.render(<TuningFieldRenderer field={field} value={value} onChange={vi.fn()} disabled={false} />);
    });
    return container.textContent ?? "";
  };

  it("translates an option through the field's own namespace", () => {
    expect(renderField(WIKI_MODE_FIELD, "read_write")).toContain("Read and propose");
  });

  it("falls back to the raw value when the title is a literal, not a key", () => {
    const text = renderField(LITERAL_ENUM_FIELD, "auto");
    expect(text).toContain("auto");
    expect(text).not.toContain("options.auto");
  });
});

describe("TuningFieldRenderer when the form is read-only", () => {
  // A disabled renderer is what a read-only settings panel is made of. A field
  // type that ignores the flag offers a control whose change nothing can save —
  // the boolean one did, and every Knowledge Base declares one.
  const BOOLEAN_FIELD = {
    key: "fred.suspended",
    type: "boolean",
    title: "Paused",
  } as unknown as ManagedAgentFieldSpec;

  it("disables the switch a boolean field renders", () => {
    act(() => {
      root.render(<TuningFieldRenderer field={BOOLEAN_FIELD} value={false} onChange={vi.fn()} disabled />);
    });

    const toggle = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(toggle).not.toBeNull();
    expect(toggle.disabled).toBe(true);
  });

  it("leaves it usable when the form is not", () => {
    act(() => {
      root.render(<TuningFieldRenderer field={BOOLEAN_FIELD} value={false} onChange={vi.fn()} disabled={false} />);
    });

    expect((container.querySelector('input[type="checkbox"]') as HTMLInputElement).disabled).toBe(false);
  });
});

it("does not insert a prompt fetched for a previous space", async () => {
  let resolve!: (detail: { text: string }) => void;
  const abort = vi.fn();
  fetchPrompt.mockReturnValueOnce({
    abort,
    unwrap: () =>
      new Promise<{ text: string }>((done) => {
        resolve = done;
      }),
  });
  const onChange = vi.fn();
  const render = (teamId: string) =>
    act(() =>
      root.render(
        <TuningFieldRenderer field={PROMPT_FIELD} value="" disabled={false} teamId={teamId} onChange={onChange} />,
      ),
    );
  render("old-space");
  act(() => container.querySelector<HTMLButtonElement>('[data-testid="prompt-picker"]')!.click());
  expect(fetchPrompt).toHaveBeenCalledWith({ spaceId: "old-space", promptId: "p1" }, false);
  render("new-space");
  expect(abort).toHaveBeenCalledOnce();
  await act(async () => resolve({ text: "Old space content" }));
  expect(onChange).not.toHaveBeenCalled();
});
