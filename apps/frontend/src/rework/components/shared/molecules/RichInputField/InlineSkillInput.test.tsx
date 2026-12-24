import { readTooltip } from "@shared/atoms/Tooltip/Tooltip.testUtils";
// @vitest-environment jsdom
// Copyright Thales 2026 — Licensed under the Apache License, Version 2.0.
import { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { cursorCharLeft, cursorCharRight, selectCharLeft, undo, redo } from "@codemirror/commands";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { usePastedFiles } from "@rework/components/pages/ManagedChatPage/usePastedFiles";
import { useComposerCommands } from "@rework/components/pages/ManagedChatPage/useComposerCommands";
import { CommandMenu } from "../CommandMenu/CommandMenu";
import { RichInputField } from "./RichInputField";
import { findSkillInvocation } from "@rework/utils/skillInvocation";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
const commandCatalog = vi.hoisted(() => ({
  supported: true,
  skills: [{ name: "graph", description: "Create diagrams" }],
}));
vi.mock("src/slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [] }),
  useListPromptCategoriesQuery: () => ({ currentData: { items: [] }, refetch: vi.fn() }),
  usePromptCatalogQuery: () => ({ currentData: { items: [] }, refetch: vi.fn() }),
  useLazyGetPromptQuery: () => [vi.fn()],
}));
// jsdom has no layout engine; interaction assertions do not use geometry.
beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
let root: Root;
let container: HTMLDivElement;
const onSend = vi.fn();
const onOpen = vi.fn();
const onOpenPrompt = vi.fn();
const onChange = vi.fn();
const onFiles = vi.fn();
const recallKey = vi.fn<(event: import("./RichInputField").CommandKeyEvent) => boolean>(() => false);
const onDraftEdit = vi.fn();
const claimKey = vi.fn<(event: import("./RichInputField").CommandKeyEvent) => boolean>(() => false);
function Host({
  disabled = false,
  prompt = false,
  prefix = "/",
  source = "personal",
  teamName,
  inert = false,
  twoPrompts = false,
}: {
  disabled?: boolean;
  prompt?: boolean;
  prefix?: string;
  source?: "personal" | "team";
  teamName?: string;
  inert?: boolean;
  twoPrompts?: boolean;
}) {
  usePastedFiles({ enabled: !disabled, onFiles });
  const [value, setValue] = useState(
    twoPrompts ? "/hello then /bye Notes" : prompt ? `${prefix}hello Notes` : "Before /meeting-minutes after\nAction",
  );
  const bye = value.indexOf("/bye ");
  const token = findSkillInvocation(value, ["meeting-minutes"], true);
  return (
    <RichInputField
      value={value}
      disabled={disabled}
      onChange={(text) => {
        onChange(text);
        setValue(text);
      }}
      onSend={onSend}
      onRecallKeyDown={recallKey}
      showSendButton
      placeholder="[notes]"
      inlineSkills={{
        tokens: token ? [{ ...token, description: "Meeting minutes", onOpen }] : [],
        promptTokens: [
          ...((prompt || twoPrompts) && value.startsWith(`${prefix}hello `)
            ? [
                {
                  from: 0,
                  to: 6,
                  name: "Hello",
                  promptId: "p-hello",
                  promptTeamId: "personal-1",
                  description: "Say hello",
                  source,
                  teamName,
                },
              ]
            : []),
          ...(twoPrompts && bye >= 0
            ? [
                {
                  from: bye,
                  to: bye + 4,
                  name: "Goodbye",
                  promptId: "p-bye",
                  promptTeamId: "team-1",
                  description: "Say goodbye",
                  source: "team" as const,
                  teamName: "Finance",
                },
              ]
            : []),
        ],
        onOpenPrompt: inert ? undefined : onOpenPrompt,
      }}
      commandTrigger={{
        onQueryChange: vi.fn(),
        onFocusChange: vi.fn(),
        onKeyDown: claimKey,
        onDraftEdit,
        listboxId: "commands",
        open: false,
        activeDescendantId: null,
      }}
    />
  );
}
const editor = () => EditorView.findFromDOM(container.querySelector(".cm-content")!)!;
beforeEach(() => {
  vi.clearAllMocks();
  commandCatalog.skills = [{ name: "graph", description: "Create diagrams" }];
  claimKey.mockReset().mockReturnValue(false);
  recallKey.mockReset().mockReturnValue(false);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Host />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("keeps canonical text in the editor while placing the clickable token between surrounding words", () => {
  expect(editor().state.doc.toString()).toBe("Before /meeting-minutes after\nAction");
  expect(editor().contentDOM.getAttribute("aria-label")).toBe("chatbot.composerPlaceholder");
  expect(container.querySelector(".cm-line")?.textContent).toBe("Before meeting-minutes after");
  const badge = container.querySelector<HTMLButtonElement>('[aria-label="chatbot.skills.open"]')!;
  expect(readTooltip(badge)).toBe("meeting-minutes: Meeting minutes");
  // A skill container; the hairline is for sent messages only.
  expect(badge.dataset).toMatchObject({ kind: "skill" });
  expect(badge.dataset.surface).toBeUndefined();
  act(() => badge.click());
  expect(onOpen).toHaveBeenCalledWith("meeting-minutes");
  expect(onSend).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
});
const TOKEN = { from: "Before ".length, to: "Before /meeting-minutes".length };
const pressKey = (key: string) =>
  act(() => {
    editor().contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
it.each([
  ["Backspace", TOKEN.to],
  ["Delete", TOKEN.from],
])("%s next to a token removes it whole, and undo restores it with the request intact", (key, caret) => {
  const token = container.querySelector('[aria-label="chatbot.skills.open"]')!;
  act(() => token.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  act(() => editor().dispatch({ selection: { anchor: caret } }));
  pressKey(key);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  // The token goes with one of the two spaces around it: no double space.
  expect(editor().state.doc.toString()).toBe("Before after\nAction");
  expect(editor().state.selection.main.head).toBe(TOKEN.from);
  expect(container.querySelector('[aria-label="chatbot.skills.open"]')).toBeNull();
  expect(editor().contentDOM.getAttribute("aria-label")).toBe("chatbot.composerPlaceholder");
  act(() => {
    undo(editor());
  });
  expect(editor().state.doc.toString()).toBe("Before /meeting-minutes after\nAction");
  expect(readTooltip(container.querySelector('[aria-label="chatbot.skills.open"]'))).toContain("meeting-minutes");
});
it("reports each edit as the exact span it replaced, before the new text", () => {
  // Removing "Before " and typing over "after": two spans in one transaction.
  act(() =>
    editor().dispatch({
      changes: [
        { from: 0, to: 7 },
        { from: 24, to: 29, insert: "now" },
      ],
    }),
  );
  expect(onDraftEdit).toHaveBeenCalledExactlyOnceWith([
    { from: 0, to: 7, insert: 0 },
    { from: 24, to: 29, insert: 3 },
  ]);
  expect(onChange).toHaveBeenCalledExactlyOnceWith("/meeting-minutes now\nAction");
  expect(onDraftEdit.mock.invocationCallOrder[0]).toBeLessThan(onChange.mock.invocationCallOrder[0]);
});
it("moves the caret and extends a selection over a token in one step", () => {
  const head = () => editor().state.selection.main.head;
  act(() => editor().dispatch({ selection: { anchor: TOKEN.to } }));
  act(() => {
    cursorCharLeft(editor());
  });
  expect(head()).toBe(TOKEN.from);
  act(() => {
    cursorCharRight(editor());
  });
  expect(head()).toBe(TOKEN.to);
  act(() => {
    selectCharLeft(editor());
  });
  expect(editor().state.selection.main).toMatchObject({ from: TOKEN.from, to: TOKEN.to });
  // Backspace away from a token still removes a single character.
  act(() => editor().dispatch({ selection: { anchor: "Before".length } }));
  pressKey("Backspace");
  expect(editor().state.doc.toString()).toBe("Befor /meeting-minutes after\nAction");
  expect(container.querySelector('[aria-label="chatbot.skills.open"]')).not.toBeNull();
});
it("lets the completion handler consume Enter before the editor inserts a newline or sends", () => {
  claimKey.mockImplementation((event) => {
    event.preventDefault();
    return true;
  });
  act(() =>
    editor().contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
  );
  expect(onSend).not.toHaveBeenCalled();
  expect(editor().state.doc.lines).toBe(2);
});
it("sends on Enter and keeps Shift+Enter as a real document newline", () => {
  act(() =>
    editor().contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
  );
  expect(onSend).toHaveBeenCalledOnce();
  act(() =>
    editor().contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }),
    ),
  );
  expect(editor().state.doc.lines).toBe(3);
  expect(onSend).toHaveBeenCalledOnce();
});
it("copies selected underlying invocation text rather than losing the slash with its visual token", () => {
  const setData = vi.fn();
  act(() => {
    editor().dispatch({ selection: { anchor: 7, head: "Before /meeting-minutes".length } });
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { clearData: vi.fn(), setData } });
    editor().contentDOM.dispatchEvent(event);
  });
  expect(setData).toHaveBeenCalledWith("text/plain", "/meeting-minutes");
});
it("keeps arguments as an inline hint for a bare selected invocation", () => {
  act(() =>
    editor().dispatch({
      changes: { from: 0, to: editor().state.doc.length, insert: "/meeting-minutes " },
      selection: { anchor: "/meeting-minutes ".length },
    }),
  );
  expect(container.querySelector(".cm-line")?.textContent).toContain("[notes]");
  act(() => editor().dispatch({ changes: { from: "/meeting-minutes ".length, insert: "Meeting" } }));
  expect(container.querySelector(".cm-line")?.textContent).not.toContain("[notes]");
});
it("blocks editing and sending while disabled", () => {
  act(() => root.render(<Host disabled />));
  expect(editor().state.readOnly).toBe(true);
  expect(editor().contentDOM.getAttribute("contenteditable")).toBe("false");
  act(() =>
    editor().contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
  );
  expect(onSend).not.toHaveBeenCalled();
});

it.each(["partial", "whole"])(
  "pasting a screenshot keeps a %s draft selection intact and attaches the file once",
  (selection) => {
    const original = editor().state.doc.toString();
    const file = new File(["image"], "screenshot.png", { type: "image/png" });
    act(() => {
      editor().dispatch({
        selection:
          selection === "whole"
            ? { anchor: 0, head: editor().state.doc.length }
            : { anchor: "Before /meeting-minutes ".length, head: "Before /meeting-minutes after".length },
      });
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: { files: [file], types: ["Files"], getData: () => "" } });
      editor().contentDOM.dispatchEvent(paste);
      expect(paste.defaultPrevented).toBe(true);
    });
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([file]);
    expect(editor().state.doc.toString()).toBe(original);
    expect(onChange).not.toHaveBeenCalled();
  },
);

it("does not reconfigure the editor when unchanged parent renders recreate token and trigger objects", () => {
  const dispatch = vi.spyOn(editor(), "dispatch");
  for (let index = 0; index < 20; index++) act(() => root.render(<Host />));
  expect(dispatch).not.toHaveBeenCalled();
  expect(editor().state.doc.toString()).toBe("Before /meeting-minutes after\nAction");
  dispatch.mockRestore();
});

it("keeps a prompt command copyable, editable and undoable beneath its visual", () => {
  act(() => {
    root.unmount();
    root = createRoot(container);
    root.render(<Host prompt />);
  });
  const setData = vi.fn();
  act(() => {
    editor().dispatch({ selection: { anchor: 0, head: 6 } });
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { clearData: vi.fn(), setData } });
    editor().contentDOM.dispatchEvent(event);
  });
  expect(setData).toHaveBeenCalledWith("text/plain", "/hello");
  act(() => editor().dispatch({ selection: { anchor: 6 } }));
  pressKey("Backspace");
  expect(editor().state.doc.toString()).toBe("Notes");
  expect(container.querySelector("[data-kind=prompt]")).toBeNull();
  act(() => {
    undo(editor());
  });
  expect(editor().state.doc.toString()).toBe("/hello Notes");
  const prompt = container.querySelector<HTMLElement>("[data-kind=prompt]")!;
  expect(prompt.className).toMatch(/badge/);
  expect(prompt.dataset.surface).toBeUndefined();
  const dispatch = vi.spyOn(editor(), "dispatch");
  act(() => root.render(<Host prompt />));
  expect(dispatch).not.toHaveBeenCalled();
  dispatch.mockRestore();
});

it.each(["/", "$"])("opens the %s prompt preview from its atomic token without sending", (prefix) => {
  const mount = (props: Parameters<typeof Host>[0]) =>
    act(() => {
      root.unmount();
      root = createRoot(container);
      root.render(<Host prompt prefix={prefix} {...props} />);
    });
  const token = () => container.querySelector<HTMLElement>("[data-kind=prompt]")!;
  mount({});
  expect(token().tagName).toBe("BUTTON");
  expect(token().textContent).toBe(`chat${prefix}hello`);
  expect((token() as HTMLButtonElement).type).toBe("button");
  expect(token().className).toMatch(/action/);
  expect(token().getAttribute("aria-label")).toBe("chatbot.commandTurn.open");
  // The hover hint names the source like the menu's section headings.
  expect(readTooltip(token())).toBe("Hello\nchatbot.commandMenu.sections.personal\nSay hello");
  act(() => token().click());
  expect(onOpenPrompt).toHaveBeenCalledExactlyOnceWith({
    promptId: "p-hello",
    promptTeamId: "personal-1",
    name: "Hello",
    prefix,
    command: "hello",
  });
  expect(onSend).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
  act(() => editor().dispatch({ selection: { anchor: 6 } }));
  act(() => {
    cursorCharLeft(editor());
  });
  expect(editor().state.selection.main.head).toBe(0);

  mount({ source: "team", teamName: "Finance" });
  expect(readTooltip(token()).split("\n")[1]).toBe("chatbot.commandMenu.sections.team");
  mount({ source: "team" });
  expect(readTooltip(token()).split("\n")[1]).toBe("chatbot.commandMenu.sections.teamFallback");

  // Without a preview to open the token is not a control.
  mount({ inert: true });
  expect(token().tagName).toBe("SPAN");
  expect(token().getAttribute("role")).toBe("group");
});

it("shows two prompt tokens, each one block with its own hint, label and preview", () => {
  act(() => {
    root.unmount();
    root = createRoot(container);
    root.render(<Host twoPrompts />);
  });
  const tokens = () => Array.from(container.querySelectorAll<HTMLButtonElement>("[data-kind=prompt]"));
  expect(tokens().map((token) => token.textContent)).toEqual(["chat/hello", "chat/bye"]);
  expect(tokens().map((token) => readTooltip(token))).toEqual([
    "Hello\nchatbot.commandMenu.sections.personal\nSay hello",
    "Goodbye\nchatbot.commandMenu.sections.team\nSay goodbye",
  ]);
  expect(tokens().map((token) => token.getAttribute("aria-label"))).toEqual([
    "chatbot.commandTurn.open",
    "chatbot.commandTurn.open",
  ]);

  act(() => tokens()[1].click());
  expect(onOpenPrompt).toHaveBeenLastCalledWith({
    promptId: "p-bye",
    promptTeamId: "team-1",
    name: "Goodbye",
    prefix: "/",
    command: "bye",
  });
  act(() => tokens()[0].click());
  expect(onOpenPrompt).toHaveBeenLastCalledWith(expect.objectContaining({ promptId: "p-hello" }));
  expect(onSend).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();

  // The caret crosses each token in one step.
  act(() => editor().dispatch({ selection: { anchor: 16 } }));
  act(() => {
    cursorCharLeft(editor());
  });
  expect(editor().state.selection.main.head).toBe(12);

  // Typing after the tokens, or before the second one, rebuilds neither.
  const [hello, goodbye] = tokens();
  act(() => editor().dispatch({ changes: { from: editor().state.doc.length, insert: " more" } }));
  act(() => editor().dispatch({ changes: { from: 7, insert: "and " } }));
  expect(editor().state.doc.toString()).toBe("/hello and then /bye Notes more");
  expect(tokens()[0]).toBe(hello);
  expect(tokens()[1]).toBe(goodbye);
  act(() => tokens()[1].click());
  expect(onOpenPrompt).toHaveBeenLastCalledWith(expect.objectContaining({ promptId: "p-bye", command: "bye" }));

  // One Backspace removes the second token whole and leaves the first.
  act(() => editor().dispatch({ selection: { anchor: 20 } }));
  pressKey("Backspace");
  expect(editor().state.doc.toString()).toBe("/hello and then Notes more");
  expect(tokens().map((token) => token.textContent)).toEqual(["chat/hello"]);
});

it("routes modified arrow keys to recall and lets a consumed recall stop the editor", () => {
  recallKey.mockImplementation((event) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
    event.preventDefault();
    return true;
  });
  for (const modifier of ["ctrlKey", "altKey", "metaKey", "shiftKey"] as const) {
    act(() =>
      editor().contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowUp",
          [modifier]: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(recallKey).toHaveBeenLastCalledWith(expect.objectContaining({ [modifier]: true }));
  }
  const event = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
  act(() => editor().contentDOM.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(editor().state.doc.toString()).toBe("Before /meeting-minutes after\nAction");
  expect(onSend).not.toHaveBeenCalled();
});

it("shows the placeholder outside the editable line while the field is empty", () => {
  act(() => editor().dispatch({ changes: { from: 0, to: editor().state.doc.length } }));
  const line = container.querySelector(".cm-line")!;
  expect(line.textContent).toBe("");
  expect(line.querySelector("img, span")).toBeNull();
  const placeholder = container.querySelector<HTMLElement>("[class*=placeholder]")!;
  expect(placeholder.textContent).toBe("[notes]");
  expect(placeholder.getAttribute("aria-hidden")).toBe("true");
  expect(editor().contentDOM.contains(placeholder)).toBe(false);
  expect(editor().contentDOM.getAttribute("aria-placeholder")).toBe("[notes]");
  act(() => editor().dispatch({ changes: { from: 0, insert: "a" } }));
  expect(container.querySelector("[class*=placeholder]")).toBeNull();
});

function mountResetComposer() {
  const runSkill = vi.fn();
  const skillError = vi.fn();
  let rejectRun: () => void;
  let latest: ReturnType<typeof useComposerCommands>;
  function ComposerHost() {
    const [input, setInput] = useState("");
    const [preview, setPreview] = useState(false);
    const openPreview = useCallback(() => setPreview((open) => !open), []);
    const commands = useComposerCommands({
      teamId: "team-1",
      agentInstanceId: "instance-1",
      skillsEnabled: true,
      skillCatalog: {
        ...commandCatalog,
        availability: "available",
        revision: "fixture",
        policy_supported: true,
        skills: commandCatalog.skills.map((s) => ({
          ...s,
          skill_id: s.name,
          space_id: "local",
          space_name: "",
          builtin: false,
          user_invocable: true,
          disable_model_invocation: false,
        })),
      },
      input,
      setInput,
      onRunSkill: (run) => {
        runSkill(run);
        // useManagedChat clears the draft optimistically, then restores it
        // when admission rejects a stale selection from the cached catalog.
        setInput("");
        rejectRun = () => setInput(run.text);
      },
      onSkillError: skillError,
      onRunCommand: vi.fn(),
      onSend: vi.fn(),
      onResolveError: vi.fn(),
    });
    latest = commands;
    return (
      <>
        {preview && <aside>Skill preview</aside>}
        <RichInputField
          value={commands.composerValue}
          onChange={commands.onComposerChange}
          onSend={commands.submit}
          commandTrigger={commands.trigger}
          aboveFieldSlot={commands.menu ? <CommandMenu {...commands.menu} /> : undefined}
          showSendButton
          inlineSkills={{ tokens: commands.selectedSkills.map((token) => ({ ...token, onOpen: openPreview })) }}
        />
      </>
    );
  }
  act(() => {
    root.unmount();
    root = createRoot(container);
    root.render(<ComposerHost />);
  });
  const fill = (text: string) => {
    act(() => editor().dispatch({ selection: { anchor: 0, head: editor().state.doc.length } }));
    act(() =>
      editor().dispatch({
        changes: { from: 0, to: editor().state.doc.length, insert: text },
        selection: { anchor: text.length },
        userEvent: "input.type",
      }),
    );
  };
  return { fill, runSkill, skillError, latest: () => latest, rejectRun: () => rejectRun() };
}

it("restores a rejected skill draft through the controlled composer reset without corrupting command history", () => {
  const { fill, runSkill, skillError, rejectRun, latest } = mountResetComposer();
  fill("/");
  expect(container.querySelector('[role="option"]')).not.toBeNull();
  fill("/graph Test d\u2019aperçu");
  const draft = "/graph Test d'aperçu";
  fill(draft);
  const badge = container.querySelector<HTMLButtonElement>("[data-kind=skill]")!;
  act(() => badge.click());
  expect(container.querySelector("aside")?.textContent).toBe("Skill preview");
  act(() => badge.click());
  expect(container.querySelector("aside")).toBeNull();
  pressKey("Enter");
  expect(runSkill).toHaveBeenCalledExactlyOnceWith({
    text: draft,
    skills: [{ name: "graph", skill_id: "graph", space_id: "local", draft_offset: draft.indexOf("/" + "graph", 0) }],
  });
  expect(editor().state.doc.toString()).toBe("");
  expect(latest().trigger.choices).toEqual([
    { kind: "skill", skillId: "graph", spaceId: "local", name: "graph", from: 0, to: 6, scope: 0 },
  ]);

  // The refreshed catalog now reflects the administrator's opt-out. The
  // failed turn restores canonical text while its old choice is still held.
  commandCatalog.skills = [];
  act(() => rejectRun());
  expect(editor().state.doc.toString()).toBe(draft);
  expect(container.querySelector("[data-kind=skill]")).toBeNull();
  pressKey("Enter");
  expect(skillError).toHaveBeenCalledExactlyOnceWith("unavailable");
  expect(runSkill).toHaveBeenCalledTimes(1);
  expect(editor().state.doc.toString()).toBe(draft);
  act(() => undo(editor()));
  act(() => redo(editor()));
  expect(editor().state.doc.toString()).toBe(draft);
});

it("keeps command-history ranges valid across successive local edits before the controlled parent renders", () => {
  const { fill } = mountResetComposer();
  fill("/graph Explain the process");
  act(() => editor().dispatch({ selection: { anchor: 0, head: editor().state.doc.length } }));
  act(() => {
    editor().dispatch({ changes: { from: 0, to: editor().state.doc.length }, userEvent: "delete.selection" });
    editor().dispatch({ changes: { from: 0, insert: "New draft" }, userEvent: "input.type" });
  });
  expect(editor().state.doc.toString()).toBe("New draft");
  expect(container.querySelector("[data-kind=skill]")).toBeNull();
  act(() => undo(editor()));
  expect(editor().state.doc.toString()).toBe("/graph Explain the process");
  act(() => redo(editor()));
  expect(editor().state.doc.toString()).toBe("New draft");
});
