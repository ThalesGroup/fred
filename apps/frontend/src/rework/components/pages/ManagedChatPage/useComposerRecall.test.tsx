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

import { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandMenu } from "@shared/molecules/CommandMenu/CommandMenu";
import { RichInputField, type CommandChoice } from "@shared/molecules/RichInputField/RichInputField";
import type { ThreadMessage } from "@rework/types/thread";
import type { CommandDescriptor } from "../../../../slices/runtime/runtimeOpenApi";
import { promptSummaryFixture } from "../PromptsPage/weaverPromptFixtures";
import { useComposerCommands } from "./useComposerCommands";
import { recallLinesOf, useComposerRecall } from "./useComposerRecall";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const PROMPTS = [
  promptSummaryFixture({
    prompt_id: "p-search",
    display_name: "Recherche",
    logical_name: "search",
    description: "Chercher",
  }),
  promptSummaryFixture({
    prompt_id: "p-summary",
    display_name: "Résumé",
    logical_name: "summary",
    description: "Résumer",
  }),
];

vi.mock("../../../../slices/legacyControlPlane/legacyControlPlaneOpenApi", () => ({
  useGetAgentInstanceSkillsQuery: () => ({ currentData: { supported: true, skills: [] } }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [] }),
  useListPromptCategoriesQuery: () => ({ currentData: { items: [] }, refetch: vi.fn() }),
  usePromptCatalogQuery: (_args: unknown, options: { skip: boolean }) => ({
    currentData: options.skip ? undefined : { items: PROMPTS, next_cursor: null },
    isFetching: false,
    isError: false,
  }),
  useLazyGetPromptQuery: () => [vi.fn()],
}));

let counter = 0;
function turn(role: ThreadMessage["role"], text: string, command?: CommandDescriptor): ThreadMessage {
  counter += 1;
  return {
    id: `m-${counter}`,
    role,
    text,
    isStreaming: false,
    traceMessages: [],
    sources: [],
    uiParts: [],
    command: command ?? null,
  };
}

function summaryCommand(appended?: string): CommandDescriptor {
  return {
    command: "summary",
    prompt_id: "p-summary",
    prompt_name: "Résumé",
    ...(appended ? { appended_text: appended } : {}),
  } as CommandDescriptor;
}

let messages: ThreadMessage[] = [];
let latestChoices: readonly CommandChoice[] = [];
/** The restored choices, reduced to what identifies each one. */
const restoredChoices = () =>
  latestChoices.map((choice) => ({
    kind: choice.kind,
    name: choice.name,
    promptId: choice.kind === "prompt" ? choice.promptId : undefined,
    from: choice.from,
  }));
let disabled = false;

// Wired the way ManagedChatPage wires it: the menu first, then the recall.
function Host() {
  const [input, setInput] = useState("");
  const [focusEndRequestId, setFocusEndRequestId] = useState(0);
  const commands = useComposerCommands({
    teamId: "team-1",
    input,
    setInput,
    onRunCommand: vi.fn(),
    onSend: vi.fn(),
    onResolveError: vi.fn(),
  });
  latestChoices = commands.trigger.choices ?? [];
  const { dismiss } = commands;
  const onRecall = useCallback(
    (line: string, message?: ThreadMessage) => {
      dismiss(line, message);
      setInput(line);
      setFocusEndRequestId((n) => n + 1);
    },
    [dismiss],
  );
  const recallKeyDown = useComposerRecall({
    messages,
    input,
    menuOpen: commands.trigger.open,
    disabled,
    onRecall,
  });
  return (
    <RichInputField
      value={commands.composerValue}
      onChange={commands.onComposerChange}
      onSend={commands.submit}
      commandTrigger={commands.trigger}
      onRecallKeyDown={recallKeyDown}
      aboveFieldSlot={commands.menu ? <CommandMenu {...commands.menu} /> : undefined}
      focusEndRequestId={focusEndRequestId}
      disabled={disabled}
    />
  );
}

let container: HTMLDivElement;
let root: Root;

function mount() {
  act(() => {
    root.render(<Host />);
  });
}

beforeEach(() => {
  messages = [
    turn("user", "Summarize the report"),
    turn("assistant", "Here is the summary."),
    turn("user", "Translate it to French"),
    turn("assistant", "Voici la traduction."),
  ];
  disabled = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mount();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

function textarea(): HTMLTextAreaElement {
  return container.querySelector("textarea") as HTMLTextAreaElement;
}

function type(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(textarea(), text);
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    textarea().dispatchEvent(event);
  });
  return event;
}

function menuOpen(): boolean {
  return container.querySelector('[role="listbox"]') !== null;
}

describe("recallLinesOf", () => {
  it("lists user turns newest first, skipping answers, empty turns and consecutive repeats", () => {
    const lines = recallLinesOf([
      turn("user", "a"),
      turn("assistant", "answer"),
      turn("user", "b"),
      turn("user", "b"),
      turn("user", "  "),
      turn("hitl_response", "Yes"),
      turn("user", "a"),
    ]);

    expect(lines).toEqual(["a", "b", "a"]);
  });

  it("rebuilds a command turn as the line that was typed", () => {
    const lines = recallLinesOf([
      turn("user", "Résume le document en :", summaryCommand()),
      turn("user", "Résume le document en :\n\nfocus on risks", summaryCommand("focus on risks")),
    ]);

    expect(lines).toEqual(["/summary focus on risks", "/summary"]);
  });
});

it("recalls canonical mixed drafts and legacy skill selections without exposing prompt bodies", () => {
  const draft = "  Before /meeting-minutes /summary after  ";
  expect(
    recallLinesOf([
      {
        ...turn("user", "Expanded instructions", { ...summaryCommand("after"), draft_text: draft }),
        skillNames: ["meeting-minutes"],
      },
    ]),
  ).toEqual([draft]);
  expect(recallLinesOf([{ ...turn("user", "Notes"), skillName: "meeting-minutes" }])).toEqual([
    "/meeting-minutes Notes",
  ]);
});

it("keeps identical drafts with different selected prompt identities available in recall", () => {
  const line = "/summary Notes";
  expect(
    recallLinesOf([
      turn("user", "Team body", { ...summaryCommand(), prompt_id: "team", draft_text: line }),
      turn("user", "Personal body", { ...summaryCommand(), prompt_id: "personal", draft_text: line }),
    ]),
  ).toEqual([line, line]);
});

describe("recalling sent messages in the composer", () => {
  it("recalls the last message with the caret at the end", () => {
    const event = press("ArrowUp");

    expect(event.defaultPrevented).toBe(true);
    expect(textarea().value).toBe("Translate it to French");
    expect(textarea().selectionStart).toBe("Translate it to French".length);
  });

  it("goes back and forth, and empties the composer past the newest", () => {
    press("ArrowUp");
    press("ArrowUp");
    expect(textarea().value).toBe("Summarize the report");
    press("ArrowDown");
    expect(textarea().value).toBe("Translate it to French");
    press("ArrowDown");
    expect(textarea().value).toBe("");
  });

  it("stays on the oldest message", () => {
    press("ArrowUp");
    press("ArrowUp");
    const event = press("ArrowUp");

    expect(event.defaultPrevented).toBe(true);
    expect(textarea().value).toBe("Summarize the report");
  });

  it("does nothing with no sent message, or ArrowDown in an empty composer", () => {
    expect(press("ArrowDown").defaultPrevented).toBe(false);

    messages = [];
    mount();
    expect(press("ArrowUp").defaultPrevented).toBe(false);
    expect(textarea().value).toBe("");
  });

  it("hands the arrows back to the caret once the recalled text is edited", () => {
    press("ArrowUp");
    type("Translate it to French please");

    expect(press("ArrowUp").defaultPrevented).toBe(false);
    expect(textarea().value).toBe("Translate it to French please");
  });

  it("leaves a typed draft alone", () => {
    type("A new question");

    expect(press("ArrowUp").defaultPrevented).toBe(false);
    expect(textarea().value).toBe("A new question");
  });

  it("ignores the arrows with a modifier held", () => {
    for (const modifier of ["shiftKey", "ctrlKey", "altKey", "metaKey"] as const) {
      expect(press("ArrowUp", { [modifier]: true }).defaultPrevented).toBe(false);
    }
    expect(textarea().value).toBe("");
  });

  it("recalls nothing from a disabled composer", () => {
    disabled = true;
    mount();

    press("ArrowUp");
    expect(textarea().value).toBe("");
  });

  it("leaves the arrows to an open command menu", () => {
    type("/");
    press("ArrowUp");

    expect(menuOpen()).toBe(true);
    expect(textarea().value).toBe("/");
  });
});

describe("recalling a message that listed several prompt commands", () => {
  const line = "/summary then /search now";
  const listed = (first: string, second: string): CommandDescriptor => ({
    command: "summary",
    prompt_id: first,
    draft_text: line,
    draft_command_offset: 0,
    prompts: [
      { command: "summary", prompt_id: first, draft_offset: 0, text_offset: 0, text_length: 5 },
      { command: "search", prompt_id: second, draft_offset: 14, text_offset: 13, text_length: 5 },
    ],
  });
  const body = "Sum A\n\nthen\n\nFind B\n\nnow";

  it("keeps the same line recallable once per set of prompts, and collapses a true repetition", () => {
    expect(
      recallLinesOf([
        turn("user", body, listed("p-summary", "p-search")),
        turn("user", body, listed("p-summary", "personal-search")),
        turn("user", body, listed("p-summary", "personal-search")),
      ]),
    ).toEqual([line, line]);
  });

  it("restores every prompt as a choice bound to the prompt it was sent with", () => {
    messages = [turn("user", body, listed("p-summary", "p-search"))];
    mount();
    press("ArrowUp");

    expect(textarea().value).toBe(line);
    expect(menuOpen()).toBe(false);
    expect(restoredChoices()).toEqual([
      { kind: "prompt", name: "summary", promptId: "p-summary", from: 0 },
      { kind: "prompt", name: "search", promptId: "p-search", from: 14 },
    ]);
  });

  it("restores the single prompt of a turn stored without the list", () => {
    const { prompts: _prompts, ...single } = listed("p-summary", "p-search");
    messages = [turn("user", body, single)];
    mount();
    press("ArrowUp");

    expect(textarea().value).toBe(line);
    expect(restoredChoices()).toEqual([{ kind: "prompt", name: "summary", promptId: "p-summary", from: 0 }]);
  });
});

describe("recalling a command message", () => {
  beforeEach(() => {
    messages = [
      turn("user", "Summarize the report"),
      turn("user", "Résume le document en :\n\nfocus on risks", summaryCommand("focus on risks")),
      turn("user", "Résume le document en :", summaryCommand()),
    ];
    mount();
  });

  it("recalls the typed line, not the expanded prompt", () => {
    press("ArrowUp");
    expect(textarea().value).toBe("/summary");
    press("ArrowUp");
    expect(textarea().value).toBe("/summary focus on risks");
  });

  it("keeps the menu shut on a recalled command and goes on browsing", () => {
    press("ArrowUp");
    expect(menuOpen()).toBe(false);

    press("ArrowUp");
    press("ArrowUp");
    expect(textarea().value).toBe("Summarize the report");
  });

  it("never renders the menu while browsing past a command, even for a frame", () => {
    // Mutation records, not a DOM read: a flashed menu is gone again by the end.
    const observer = new MutationObserver(() => undefined);
    observer.observe(container, { childList: true, subtree: true });

    press("ArrowUp");
    press("ArrowUp");
    press("ArrowUp");
    press("ArrowDown");
    const added = observer.takeRecords().flatMap((record) => Array.from(record.addedNodes));
    observer.disconnect();
    const flashed = added.some((node) => {
      const el = node as Element;
      return !!el.matches?.('[role="listbox"]') || !!el.querySelector?.('[role="listbox"]');
    });

    expect(textarea().value).toBe("/summary focus on risks");
    expect(flashed).toBe(false);
  });

  it("opens the menu once the recalled command is edited", () => {
    press("ArrowUp");
    type("/summar");

    expect(menuOpen()).toBe(true);
    type("/summary");
    expect(menuOpen()).toBe(true);
  });
});

it("keeps equal text with different mentioned identities available for recall", () => {
  const first = { ...turn("user", "@Legal hi"), mentions: [{ kind: "agent", id: "project" }] };
  const second = { ...turn("user", "@Legal hi"), mentions: [{ kind: "agent", id: "team" }] };
  expect(recallLinesOf([first, second])).toEqual(["@Legal hi", "@Legal hi"]);
});
