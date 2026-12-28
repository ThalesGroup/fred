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

// The open dialog needs a live DOM for range events and focus handoff.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReasoningChip } from "./ReasoningChip";
import type { ChatControlDescriptor, PreparationModels } from "../../../slices/controlPlane/controlPlaneOpenApi";
import type { ChatTurnControlComposerState } from "./types";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@shared/atoms/Icon/Icon.tsx", () => ({
  default: ({ type }: { type: string }) => <i data-icon={type} />,
}));

function reasoningControl(): ChatControlDescriptor {
  return { capability_id: "platform", widget: "reasoning_toggle", params: { default: false } };
}
function composerState(over: Partial<ChatTurnControlComposerState> = {}): ChatTurnControlComposerState {
  return {
    teamId: "fredlab",
    onAttach: () => undefined,
    documentSelection: null,
    searchPolicy: "hybrid",
    onSearchPolicyChange: () => undefined,
    ragScope: "hybrid",
    onRagScopeChange: () => undefined,
    reasoningEffort: "none",
    onReasoningEffortChange: () => undefined,
    ...over,
  } as ChatTurnControlComposerState;
}
const first = { source_id: "source-a", upstream_model_id: "same/model" };
const second = { source_id: "source-b", upstream_model_id: "same/model" };
const models: PreparationModels = {
  recommendation: first,
  default: second,
  fallback: null,
  options: { temperature: 0.4, max_tokens: 300 },
  offers: [first, second].map((key) => ({
    key,
    source_name: key.source_id === "source-a" ? "Catalogue A" : "Catalogue B",
    candidate: true,
    selectable: true,
    permitted: true,
    reasoning_enabled: true,
    reasoning_efforts: key === first ? ["minimal", "low", "medium", "high", "xhigh", "max"] : ["high"],
    reasoning_default_on: false,
    diagnostics: [],
    metadata: { display_name: "Shared model" },
  })),
};
let container: HTMLDivElement;
let root: Root;

function mount(
  composer: ChatTurnControlComposerState,
  effectiveModel: PreparationModels = models,
  extra: { chatProfileId?: string | null; onChatProfileChange?: (id: string) => void; disabled?: boolean } = {},
) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  function Composer() {
    const [reasoningEffort, setReasoningEffort] = useState(composer.reasoningEffort);
    return (
      <ReasoningChip
        chatControls={[reasoningControl()]}
        composer={{
          ...composer,
          reasoningEffort,
          onReasoningEffortChange: (value) => {
            composer.onReasoningEffortChange(value);
            setReasoningEffort(value);
          },
        }}
        effectiveModel={effectiveModel}
        {...extra}
      />
    );
  }
  act(() => root.render(<Composer />));
}

function openDialog() {
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    trigger.click();
  });
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  return trigger;
}

function dialogButton(label: string) {
  return container.querySelector<HTMLButtonElement>(
    `[role="dialog"] button[aria-label="chatbot.composerSettings.${label}"]`,
  )!;
}

function menuButtons() {
  return [...container.querySelectorAll('[role="option"]')] as HTMLElement[];
}

function slider() {
  return container.querySelector<HTMLInputElement>('[role="dialog"] input[type="range"]')!;
}

function moveSlider(index: number) {
  const input = slider();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(index));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function escape() {
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Weaver model menu", () => {
  it("keeps same-name offers from different sources distinct and sends the composite key", () => {
    const onChatProfileChange = vi.fn();
    mount(composerState(), models, { onChatProfileChange });
    openDialog();
    expect(dialogButton("reasoningModelsSection").textContent).toContain("Catalogue A");
    act(() => dialogButton("reasoningModelsSection").click());
    const rows = menuButtons();
    expect(rows.some((row) => row.textContent?.includes("Catalogue A"))).toBe(true);
    const other = rows.find((row) => row.textContent?.includes("Catalogue B"))!;
    act(() => other.click());
    expect(onChatProfileChange).toHaveBeenCalledWith(JSON.stringify([second.source_id, second.upstream_model_id]));
  });
  it("previews a drag from the selected row, cancels on Escape and commits only on release", () => {
    const onChatProfileChange = vi.fn();
    mount(composerState(), models, { onChatProfileChange });
    const trigger = openDialog();
    expect(trigger.hasAttribute("aria-describedby")).toBe(false);
    act(() => dialogButton("reasoningModelsSection").click());
    const [active, other] = menuButtons();
    const list = active.parentElement!;
    list.setPointerCapture = vi.fn();
    list.getBoundingClientRect = () => new DOMRect(0, 0, 260, 80);
    active.getBoundingClientRect = () => new DOMRect(0, 0, 260, 32);
    other.getBoundingClientRect = () => new DOMRect(0, 32, 260, 48);
    const pointer = (type: string, clientY: number) => {
      act(() => {
        active.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, clientY }));
      });
    };
    pointer("pointerdown", 16);
    pointer("pointermove", 54);
    expect(active.getAttribute("aria-selected")).toBe("true");
    expect(other.hasAttribute("data-preview")).toBe(true);
    expect(list.style.getPropertyValue("--row-offset")).toBe("40px");
    escape();
    pointer("pointerup", 54);
    expect(other.hasAttribute("data-preview")).toBe(false);
    expect(menuButtons()).toHaveLength(2);
    pointer("pointerdown", 16);
    pointer("pointermove", 56);
    expect(onChatProfileChange).not.toHaveBeenCalled();
    pointer("pointerup", 56);
    expect(onChatProfileChange).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify([second.source_id, second.upstream_model_id]),
    );
    expect(menuButtons()).toHaveLength(2);
  });
  it("does not substitute the recommendation for a missing explicit choice", () => {
    mount(composerState(), models, { chatProfileId: JSON.stringify(["retired", "Retired model"]) });
    expect(container.textContent).toContain("Retired model");
    expect(container.textContent).not.toContain("Shared model");
    expect(container.querySelector("[data-unavailable]")).not.toBeNull();
  });
  it("excludes unselectable offers from new choices without changing the retained reference", () => {
    mount(
      composerState(),
      { ...models, offers: models.offers.map((offer) => ({ ...offer, selectable: offer.key === first })) },
      { onChatProfileChange: vi.fn() },
    );
    openDialog();
    act(() => dialogButton("reasoningModelsSection").click());
    expect(menuButtons()).toHaveLength(1);
    expect(menuButtons()[0].textContent).toContain("Catalogue A");
  });
  it("maps each native range position to the prepared effort without closing the dialog", () => {
    const onReasoningEffortChange = vi.fn();
    mount(composerState({ reasoningEffort: "low", onReasoningEffortChange }));
    const trigger = openDialog();
    expect(trigger.getAttribute("aria-label")).toContain("reasoningEffort.low");
    expect(menuButtons()).toHaveLength(0);
    expect(container.querySelectorAll('input[type="range"]')).toHaveLength(1);
    expect(slider().getAttribute("aria-label")).toBe("chatbot.composerSettings.reasoningEffortSection");
    expect(slider().min).toBe("0");
    expect(slider().max).toBe("6");
    expect(slider().value).toBe("2");
    const levels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
    for (const [index, effort] of levels.entries()) {
      moveSlider(index);
      expect(onReasoningEffortChange).toHaveBeenLastCalledWith(effort);
      expect(slider().getAttribute("aria-valuetext")).toBe(`chatbot.composerSettings.reasoningEffort.${effort}`);
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
    }
    expect(trigger.getAttribute("aria-label")).toContain("reasoningEffort.max");
  });
  it("returns from the model list to the slider on Escape, then restores focus to the trigger", () => {
    mount(composerState(), models, { onChatProfileChange: vi.fn() });
    const trigger = openDialog();
    expect(document.activeElement).toBe(slider());
    act(() => dialogButton("reasoningModelsSection").click());
    expect(menuButtons()).toHaveLength(2);
    escape();
    expect(menuButtons()).toHaveLength(0);
    expect(document.activeElement).toBe(slider());
    escape();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it("offers only the selected model's levels and lets the user disable optional reasoning", () => {
    const onReasoningEffortChange = vi.fn();
    mount(composerState({ reasoningEffort: "high", onReasoningEffortChange }), models, {
      chatProfileId: JSON.stringify([second.source_id, second.upstream_model_id]),
    });
    openDialog();
    expect(slider().max).toBe("1");
    expect(slider().value).toBe("1");
    moveSlider(0);
    expect(onReasoningEffortChange).toHaveBeenCalledExactlyOnceWith("none");
  });
  it("starts at the weakest permitted level when reasoning is mandatory and resets to the model default", () => {
    const onReasoningEffortChange = vi.fn();
    mount(composerState({ reasoningEffort: "max", onReasoningEffortChange }), {
      ...models,
      offers: [
        {
          ...models.offers[0],
          reasoning_efforts: ["low", "medium", "max"],
          metadata: { reasoning_required: true, reasoning_default: "medium" },
        },
      ],
    });
    openDialog();
    expect(slider().max).toBe("2");
    moveSlider(0);
    expect(onReasoningEffortChange).toHaveBeenLastCalledWith("low");
    act(() => dialogButton("resetReasoningEffort").click());
    expect(onReasoningEffortChange).toHaveBeenLastCalledWith("medium");
    expect(slider().value).toBe("1");
  });
  it("keeps a single mandatory effort read-only even when the raw catalogue lists other levels", () => {
    mount(composerState({ reasoningEffort: "medium" }), {
      ...models,
      offers: [
        {
          ...models.offers[0],
          reasoning_efforts: ["medium"],
          metadata: { reasoning_required: true, reasoning_efforts: ["low", "medium", "xhigh"] },
        },
      ],
    });
    openDialog();
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(slider()).toBeNull();
    expect(dialog.textContent).toContain("reasoningEffort.medium");
  });
  it("does not open the panel while a response is streaming", () => {
    mount(composerState(), models, { disabled: true });
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    expect(trigger.disabled).toBe(true);
    act(() => trigger.click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
  it("still lets the user pick a model when no effort is available", () => {
    mount(
      composerState(),
      { ...models, offers: models.offers.map((offer) => ({ ...offer, reasoning_efforts: [] })) },
      { onChatProfileChange: vi.fn() },
    );
    openDialog();
    expect(slider()).toBeNull();
    expect(container.textContent).toContain("reasoningEffortNone");
    expect(menuButtons()).toHaveLength(2);
    escape();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
});
