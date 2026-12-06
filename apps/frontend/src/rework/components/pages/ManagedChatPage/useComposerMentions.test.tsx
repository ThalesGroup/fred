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

// The `@` menu of the composer (#3799): it lists the agents the current agent
// may ask, and picking one writes its mention in the line.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandMenu } from "@shared/molecules/CommandMenu/CommandMenu";
import { RichInputField } from "@shared/molecules/RichInputField/RichInputField";
import type { MentionableAgent } from "@rework/utils/agentMentions";
import { EditorView } from "@codemirror/view";
import { useComposerCommands } from "./useComposerCommands";
import { useComposerMentions } from "./useComposerMentions";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  usePromptCatalogQuery: () => ({
    data: { items: [], next_cursor: null },
    currentData: { items: [], next_cursor: null },
    isFetching: false,
    isError: false,
    refetch: async () => ({ data: { items: [], next_cursor: null }, isError: false }),
  }),
  useLazyGetPromptQuery: () => [vi.fn()],
}));

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const AGENTS: MentionableAgent[] = [
  { id: "legal", name: "Legal", description: "Checks clauses." },
  { id: "finance", name: "Finance team", description: null },
];

let tokens: ReturnType<typeof useComposerMentions>["tokens"] = [];
let mentioned: ReturnType<typeof useComposerMentions>["mentions"] = [];

function Host({
  agents,
  initial = "",
  inline = false,
}: {
  agents: readonly MentionableAgent[];
  initial?: string;
  inline?: boolean;
}) {
  const [input, setInput] = useState(initial);
  const commands = useComposerCommands({
    teamId: "team-1",
    agentInstanceId: "instance-1",
    input,
    setInput,
    onRunCommand: vi.fn(),
    onSend: vi.fn(),
    onResolveError: vi.fn(),
  });
  const mentions = useComposerMentions({
    agents,
    enabled: true,
    value: commands.composerValue,
    onPick: commands.pickMention,
    trigger: commands.trigger,
  });
  tokens = mentions.tokens;
  mentioned = mentions.mentions;
  return (
    <RichInputField
      value={commands.composerValue}
      onChange={commands.onComposerChange}
      onSend={commands.submit}
      commandTrigger={mentions.trigger}
      inlineSkills={inline ? { tokens: [], mentionTokens: mentions.tokens } : undefined}
      aboveFieldSlot={
        mentions.menu ? (
          <CommandMenu {...mentions.menu} ariaLabel="mentions" />
        ) : commands.menu ? (
          <CommandMenu {...commands.menu} />
        ) : undefined
      }
    />
  );
}

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
let container: HTMLDivElement;
let root: Root;

function render(agents: readonly MentionableAgent[] = AGENTS) {
  act(() => root.render(<Host agents={agents} />));
  act(() => textarea().focus());
}

beforeEach(() => {
  tokens = [];
  mentioned = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function textarea(): HTMLTextAreaElement {
  return container.querySelector("textarea") as HTMLTextAreaElement;
}

function type(text: string, caret = text.length) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(textarea(), text);
    textarea().setSelectionRange(caret, caret);
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string) {
  act(() => {
    textarea().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function labels(): string[] {
  return Array.from(container.querySelectorAll('[role="option"] [class*=rowLabel]')).map(
    (label) => label.textContent ?? "",
  );
}

describe("the mention menu", () => {
  it("lists the callable agents on @, under their own section", () => {
    render();
    type("Ask @");
    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox?.getAttribute("aria-label")).toBe("mentions");
    expect(labels()).toEqual(["@Legal", "@Finance team"]);
    expect(container.textContent).toContain("chatbot.mentions.section");
    expect(textarea().getAttribute("aria-activedescendant")).toBe(container.querySelector('[role="option"]')?.id);
  });

  it("heads the agents of each space with its level, own space first", () => {
    render([
      { id: "draft", name: "Drafter", space: { id: "p", name: "Tender", kind: "project" } },
      { id: "legal", name: "Legal", icon: "gavel", space: { id: "t", name: "Bids", kind: "team" } },
      { id: "brief", name: "Briefer", space: { id: "p", name: "Tender", kind: "project" } },
    ]);
    type("@");
    const groups = Array.from(container.querySelectorAll('[role="group"]'));
    expect(groups.map((group) => group.querySelector("[class*=groupTitle]")?.textContent)).toEqual([
      "chatbot.mentions.groups.project",
      "chatbot.mentions.groups.team",
    ]);
    expect(labels()).toEqual(["@Drafter", "@Briefer", "@Legal"]);
    // Each agent shows its own icon, the generic one when it has none.
    const icons = Array.from(container.querySelectorAll('[role="option"] [class*=rowIcon]'));
    expect(icons.map((icon) => icon.textContent)).toEqual(["support_agent", "support_agent", "gavel"]);
  });

  it("filters on the typed name and ignores an @ inside a word", () => {
    render();
    type("@fin");
    expect(labels()).toEqual(["@Finance team"]);
    type("mail@le");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  it("writes the picked agent in the line, where it is a mention token", () => {
    render();
    type("Ask @le what", 7);
    press("Enter");
    expect(textarea().value).toBe("Ask @Legal what");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(tokens).toEqual([{ kind: "agent", from: 4, to: 10, name: "Legal", description: "Checks clauses." }]);
    expect(mentioned).toEqual([{ kind: "agent", id: "legal" }]);
  });

  it("closes on Escape and leaves the line as typed", () => {
    render();
    type("@");
    press("Escape");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(textarea().value).toBe("@");
  });

  it("offers nothing for an agent without callable agents", () => {
    render([]);
    type("@");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    press("Enter");
    expect(textarea().value).toBe("@");
  });
});

describe("what the line mentions", () => {
  // Names are unique within one space only: a project agent and its team's.
  const TWINS: MentionableAgent[] = [
    { id: "legal-project", name: "Legal", icon: "gavel", space: { id: "p", name: "Tender", kind: "project" } },
    { id: "legal-team", name: "Legal", icon: "description", space: { id: "t", name: "Bids", kind: "team" } },
  ];

  it("mentions the agent picked among two of the same name, each with its own token", () => {
    render(TWINS);
    type("@");
    press("ArrowDown");
    press("Enter");
    expect(textarea().value).toBe("@Legal ");
    expect(mentioned).toEqual([{ kind: "agent", id: "legal-team" }]);
    type("@Legal and @", 12);
    press("Enter");
    expect(textarea().value).toBe("@Legal and @Legal ");
    expect(mentioned).toEqual([
      { kind: "agent", id: "legal-team" },
      { kind: "agent", id: "legal-project" },
    ]);
    expect(tokens.map((token) => [token.from, token.icon])).toEqual([
      [0, "description"],
      [11, "gavel"],
    ]);
  });

  it("mentions nobody for an @Name typed without the menu", () => {
    render();
    type("@Legal what about clause 4?");
    expect(mentioned).toEqual([]);
    expect(tokens).toEqual([]);
  });

  it("follows a pick when text moves it, and drops it once its name is edited", () => {
    render();
    type("@le");
    press("Enter");
    type("Please @Legal ", 7);
    type("Please @Legal what");
    expect(tokens.map((token) => [token.from, token.to])).toEqual([[7, 13]]);
    expect(mentioned).toEqual([{ kind: "agent", id: "legal" }]);
    type("Please @Lgal what", 9);
    type("Please @Legal what", 10);
    expect(tokens).toEqual([]);
    expect(mentioned).toEqual([]);
  });
});

describe("the mention token in the editor", () => {
  it("shows no badge for an @Name nobody picked", () => {
    act(() => root.render(<Host agents={AGENTS} initial="@Legal hi" inline />));
    expect(container.querySelector('[data-kind="agent"]')).toBeNull();
  });

  it("shows a picked agent as a badge and removes it whole with Backspace", () => {
    // Picked in the plain field, then shown in the token editor.
    render();
    type("@le");
    press("Enter");
    type("@Legal hi");
    act(() => root.render(<Host agents={AGENTS} inline />));
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
    expect(view.state.doc.toString()).toBe("@Legal hi");
    const badge = container.querySelector('[data-kind="agent"]');
    expect(badge?.textContent).toBe("auto_awesomeLegal");
    expect(badge?.getAttribute("aria-label")).toBe("chatbot.mentions.badge");
    act(() => view.dispatch({ selection: { anchor: 6 } }));
    act(() => {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }),
      );
    });
    expect(view.state.doc.toString()).toBe("hi");
    expect(container.querySelector('[data-kind="agent"]')).toBeNull();
  });
});
