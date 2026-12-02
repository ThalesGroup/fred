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

// The name is checked when the field is left, not on Create: a taken name
// shows under the field and keeps Create disabled until it changes.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTour, stopTour } from "@rework/features/onboarding/runTour";
import { RAG_TOUR } from "@rework/features/onboarding/tours";
import type { CapabilitySelectionState } from "./toolPackLogic";
import type {
  AgentTemplateSummary,
  ManagedAgentInstanceSummary,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
// Model reads are outside these form interaction tests; keep them isolated from Redux.
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements.ts", () => ({
  useTeamRoutingPolicyQuery: () => ({ currentData: undefined, isError: false }),
  useAvailableModelProfilesQuery: () => ({ currentData: undefined, isError: false }),
}));
vi.mock("../../../../../hooks/useFrontendProperties.ts", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "Agent" }),
}));
vi.mock("@shared/organisms/SettingsModal/SettingsModal.tsx", () => ({
  default: ({
    children,
    actions,
    onClose,
  }: {
    children: React.ReactNode;
    actions: React.ReactNode;
    onClose: () => void;
  }) => (
    <div>
      <button data-testid="modal-close" onClick={onClose} />
      {children}
      <footer>{actions}</footer>
    </div>
  ),
}));
vi.mock("./TemplateBrowser/TemplateBrowser.tsx", () => ({
  TemplateBrowser: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <button data-testid="pick-template" onClick={() => onSelect("tpl")} />
  ),
}));
// Keep the required usage statement fillable so only name validation blocks Create.
vi.mock("./AgentFormBody.tsx", () => ({
  AgentFormBody: (props: {
    displayName: string;
    usageStatement: string;
    onUsageStatementChange: (v: string) => void;
    nameTaken?: boolean;
    onDisplayNameChange: (v: string) => void;
    onDisplayNameBlur?: () => void;
    onCapabilitySelectionReplace: (next: CapabilitySelectionState) => void;
  }) => (
    <div>
      <input
        data-testid="name"
        value={props.displayName}
        onChange={(e) => props.onDisplayNameChange(e.target.value)}
        onBlur={props.onDisplayNameBlur}
      />
      <input
        data-testid="usage"
        value={props.usageStatement}
        onChange={(e) => props.onUsageStatementChange(e.target.value)}
      />
      <button
        data-testid="team-documents-on"
        onClick={() =>
          props.onCapabilitySelectionReplace({
            selectedCapabilityIds: ["document_access"],
            capabilityConfigValues: { document_access: { team_documents: true } },
          })
        }
      />
      <button
        data-testid="team-documents-off"
        onClick={() =>
          props.onCapabilitySelectionReplace({
            selectedCapabilityIds: ["document_access"],
            capabilityConfigValues: { document_access: { team_documents: false } },
          })
        }
      />
      {props.nameTaken && <p data-testid="taken">taken</p>}
    </div>
  ),
}));

import AgentFormModal from "./AgentFormModal";

const TEMPLATE = {
  template_id: "tpl",
  display_name: "Analyst",
  default_tuning_fields: [],
  available_capabilities: [{ id: "document_access" }],
} as unknown as AgentTemplateSummary;

const onSubmit = vi.fn(async () => undefined);
let container: HTMLDivElement;
let root: Root;

function render(props: {
  mode: "create" | "edit";
  takenNames: Set<string>;
  editInstance?: ManagedAgentInstanceSummary;
  onClose?: () => void;
  onSubmit?: () => Promise<void>;
  isSubmitting?: boolean;
}) {
  act(() => {
    root.render(
      <AgentFormModal
        isOpen
        isSubmitting={false}
        templates={[TEMPLATE]}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        {...props}
      />,
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  onSubmit.mockClear();
});

const nameInput = () => container.querySelector('[data-testid="name"]') as HTMLInputElement;
const submitButton = () => container.querySelector("footer button:last-of-type") as HTMLButtonElement;
const isTaken = () => container.querySelector('[data-testid="taken"]') !== null;

function type(value: string, input = nameInput()) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function fillUsage() {
  type("Internal team use.", container.querySelector('[data-testid="usage"]') as HTMLInputElement);
}

function leaveField() {
  act(() => {
    nameInput().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

describe("agent form name check", () => {
  it("keeps Cancel and modal close unavailable while creation is pending", async () => {
    let resolveSubmit: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      resolveSubmit = resolve;
    });
    const onClose = vi.fn();
    const submit = vi.fn(() => pending);
    render({ mode: "create", takenNames: new Set(), onClose, onSubmit: submit });
    fillUsage();

    act(() => submitButton().click());
    expect(submit).toHaveBeenCalledOnce();
    const cancel = [...container.querySelectorAll("footer button")].find(
      (button) => button.textContent === "rework.cancel",
    ) as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    act(() => {
      cancel.click();
      (container.querySelector('[data-testid="modal-close"]') as HTMLButtonElement).click();
    });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => resolveSubmit());
    expect(cancel.disabled).toBe(false);
    act(() => cancel.click());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("warns on leaving the field, not while typing, and keeps Create disabled", () => {
    render({ mode: "create", takenNames: new Set(["writer"]) });
    fillUsage();

    type("  WRITER");
    expect(isTaken()).toBe(false);
    expect(submitButton().disabled).toBe(false);

    leaveField();
    expect(isTaken()).toBe(true);
    expect(submitButton().disabled).toBe(true);

    type("Writer 2");
    leaveField();
    expect(isTaken()).toBe(false);
    expect(submitButton().disabled).toBe(false);
  });

  it("flags a template name already used in the team as soon as the form opens on it", () => {
    render({ mode: "create", takenNames: new Set(["analyst"]) });
    fillUsage();

    expect(isTaken()).toBe(true);
    expect(submitButton().disabled).toBe(true);
  });

  it("shows a name the server refused once the page adds it to the taken names", () => {
    render({ mode: "create", takenNames: new Set() });
    fillUsage();
    expect(isTaken()).toBe(false);

    render({ mode: "create", takenNames: new Set(["analyst"]) });

    expect(isTaken()).toBe(true);
    expect(nameInput().value).toBe("Analyst");
  });
});

it("blocks creating an agent in the RAG tour while Team documents is off", async () => {
  const tour = { ...RAG_TOUR, steps: RAG_TOUR.steps.slice(0, 1) };
  const selectTeamDocuments = (enabled: boolean) =>
    act(() =>
      container.querySelector<HTMLButtonElement>(`[data-testid="team-documents-${enabled ? "on" : "off"}"]`)?.click(),
    );

  render({ mode: "create", takenNames: new Set() });
  fillUsage();
  expect(submitButton().disabled).toBe(false);
  try {
    act(() => {
      startTour(tour, { t: (key) => key, onFinish: vi.fn() });
    });
    expect(submitButton().disabled).toBe(true);

    selectTeamDocuments(true);
    expect(submitButton().disabled).toBe(false);
    selectTeamDocuments(false);
    expect(submitButton().disabled).toBe(true);
    act(() => submitButton().click());
    expect(onSubmit).not.toHaveBeenCalled();

    selectTeamDocuments(true);
    await act(async () => submitButton().click());
    expect(onSubmit).toHaveBeenCalledOnce();
  } finally {
    act(() => stopTour(RAG_TOUR.id));
  }
});
