// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentActionView } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  view: undefined as Partial<AgentActionView> | undefined,
  registers: true,
  decide: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
// The prompt takes its labels and choices from the proposal; the card carries the choice out.
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useAgentActionQuery: () => ({ currentData: state.view }),
}));
vi.mock("@rework/features/agentActions/AgentActionCard", () => ({
  AgentActionCard: ({ actionId, onDecide }: { actionId: string; onDecide?: (decide: unknown) => void }) => {
    useEffect(() => {
      if (state.registers) onDecide?.(state.decide);
    }, [onDecide]);
    return <span>card:{actionId}</span>;
  },
}));

import { HitlPrompt } from "./HitlPrompt";

const prompt = {
  session_id: "session-1",
  exchange_id: "exchange-1",
  payload: {
    stage: "agent_action",
    occurrence_id: "action-1",
    title: "Confirm the agent's action",
    question: "The agent asks to make this change in your space.",
    choices: [
      { id: "proceed", label: "Approve" },
      { id: "cancel", label: "Refuse" },
    ],
    pending_calls: [{ tool_call_id: "call-1", tool_name: "save_to_folder" }],
  },
};

let container: HTMLDivElement;
let root: Root;
const onAnswer = vi.fn();

async function render(view: Partial<AgentActionView> | undefined) {
  state.view = view;
  await act(async () => root.render(<HitlPrompt event={prompt} onAnswer={onAnswer} />));
}

const buttons = () => [...container.querySelectorAll("button")].map((button) => button.textContent ?? "");

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onAnswer.mockReset();
  state.decide.mockReset();
  state.registers = true;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("shows the proposal's card with its kind's words, never approval for the conversation", async () => {
  await render({ kind: "document.copy", status: "proposed", can_retry: false });
  expect(container.textContent).toContain("card:action-1");
  expect(container.textContent).toContain("rework.agentActions.document.copy.title");
  expect(buttons()).toEqual(["1rework.agentActions.document.copy.accept", "2rework.agentActions.refuse"]);
  expect(container.textContent).not.toContain("chatbot.approveForConversation");
});

it("resumes the run only once the card carried the choice out", async () => {
  await render({ kind: "folder.create", status: "proposed", can_retry: false });
  state.decide.mockResolvedValue(false);
  await act(async () => container.querySelector("button")!.click());
  expect(state.decide).toHaveBeenCalledWith("proceed", true);
  expect(onAnswer).not.toHaveBeenCalled();
  state.decide.mockResolvedValue(true);
  await act(async () => container.querySelector("button")!.click());
  expect(onAnswer).toHaveBeenCalledWith("proceed");
});

it("offers a retry after a failure, and only closing once accepting can no longer act", async () => {
  await render({ kind: "document.copy", status: "failed", can_retry: true });
  expect(buttons()[0]).toContain("rework.agentActions.retry");
  for (const status of ["expired", "done", "refused", "abandoned", "failed"] as const) {
    await render({ kind: "document.copy", status, can_retry: false });
    expect(buttons()).toEqual(["1common.close"]);
  }
});

it("never resumes the run on a choice the card has not taken yet", async () => {
  state.registers = false;
  await render({ kind: "folder.create", status: "proposed", can_retry: false });
  await act(async () => container.querySelector("button")!.click());
  await act(async () => container.querySelectorAll("button")[1].click());
  expect(onAnswer).not.toHaveBeenCalled();
});

it("asks for a deletion in the critical style: keeping comes first and stands out, deleting does not", async () => {
  const classes = () => [...container.querySelectorAll("button")].map((button) => button.className);
  await render({ kind: "folder.delete", status: "proposed", can_retry: false });
  expect(buttons()).toEqual(["1rework.agentActions.refuse", "2rework.agentActions.folder.delete.accept"]);
  expect(classes()[0]).toMatch(/keepChoice/);
  expect(classes()[1]).toMatch(/destructiveChoice/);
  // Each choice is read with the line naming what it deletes.
  const described = [...container.querySelectorAll("button")].map((b) => b.getAttribute("aria-describedby"));
  expect(described[0]).toBeTruthy();
  expect(new Set(described).size).toBe(1);
  // The first number key keeps.
  state.decide.mockResolvedValue(true);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "1" })));
  expect(onAnswer).toHaveBeenCalledWith("cancel");
  await render({ kind: "document.rename", status: "proposed", can_retry: false });
  expect(buttons()[0]).toBe("1rework.agentActions.document.rename.accept");
  expect(classes()[0]).toMatch(/acceptChoice/);
  expect(classes()[1]).toMatch(/refuseChoice/);
});

it("requires a deliberate choice on a process card and offers the review tour", async () => {
  await render({ kind: "process.change", status: "proposed", can_retry: false });
  expect(buttons()).toEqual(["rework.agentActions.refuse", "rework.agentActions.process.change.accept"]);
  const choices = container.querySelector('[data-tour="process-choices"]')!;
  expect(choices.querySelectorAll("button")).toHaveLength(2);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "2" })));
  expect(state.decide).not.toHaveBeenCalled();
  state.decide.mockResolvedValue(true);
  await act(async () => choices.querySelectorAll("button")[1].click());
  expect(onAnswer).toHaveBeenCalledWith("proceed");
});
