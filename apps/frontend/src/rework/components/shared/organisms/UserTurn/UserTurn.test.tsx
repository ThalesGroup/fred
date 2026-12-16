// @vitest-environment happy-dom
import { readTooltip } from "@shared/atoms/Tooltip/Tooltip.testUtils";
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

// #2359: the user turn's copy affordance is the SAME one as the assistant
// turn's (#2336) — `ActionBar`, content_copy → check, 2s revert. These tests
// pin the parts that made the two diverge in the first place: the icon flip,
// the timing, and the silent-failure contract inherited from the deleted
// useCopyToClipboard hook.

import { act, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assemblePromptTurn, selectedSkillText } from "@rework/utils/skillInvocation";
import { useAssistantCopyInterception } from "@hooks/useAssistantCopyInterception";
import { UserTurn } from "./UserTurn";
import { SkillBadge } from "@shared/molecules/SkillBadge/SkillBadge";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      key === "chatbot.skills.catalog.meeting-minutes.title"
        ? "Compte rendu de réunion"
        : (options?.defaultValue ?? key),
  }),
}));

// Image transport is covered by ManagerPreviewImage; this suite checks its place in the turn.
vi.mock("@shared/organisms/DocumentViewer/ManagerPreviewImage", () => ({
  ManagerPreviewImage: ({
    documentUid,
    sessionId,
    src,
    alt,
  }: {
    documentUid: string;
    sessionId?: string;
    src?: string;
    alt?: string;
  }) => <img data-document={documentUid} data-session={sessionId} data-artifact={src} alt={alt} />,
}));

const writeText = vi.fn<(text: string) => Promise<void>>();

let container: HTMLDivElement;
let root: Root;

function CopyRegion({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null!);
  useAssistantCopyInterception(ref);
  return <div ref={ref}>{children}</div>;
}

function render(ui: React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<CopyRegion>{ui}</CopyRegion>);
  });
}

/** The action's icon glyph, read the way ActionBar renders it. */
function iconOf(button: HTMLButtonElement): string {
  return button.querySelector(".material-symbols-outlined")?.textContent ?? "";
}

function buttons(): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll("[role=toolbar] button"));
}

/** Copy is always the last action in the bar; edit, when present, precedes it. */
function copyButton(): HTMLButtonElement {
  const all = buttons();
  const button = all[all.length - 1];
  if (!button) throw new Error("no copy button rendered");
  return button;
}

async function click(button: HTMLButtonElement) {
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(globalThis.navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.useRealTimers();
});

it("shows a quiet pending clock that can retry when the turn is idle", async () => {
  const retry = vi.fn();
  render(<UserTurn text="New instruction" steeringState="pending" onRetryPending={retry} />);
  const clock = container.querySelector<HTMLButtonElement>('button[aria-label="chatbot.steering.retry"]');
  expect(clock?.textContent).toContain("schedule");
  await click(clock!);
  expect(retry).toHaveBeenCalledTimes(1);
});

it("shows no delivery indicator once the message is incorporated", () => {
  render(<UserTurn text="New instruction" />);
  expect(container.querySelector('[role="status"][aria-label="chatbot.steering.pending"]')).toBeNull();
  expect(container.querySelector('button[aria-label="chatbot.steering.retry"]')).toBeNull();
});

it("anchors real user messages for the guided conversation", () => {
  render(<UserTurn text="Question" turnId="turn-1" />);
  expect(container.querySelector(`[data-tour="${TOUR_ANCHORS.chatUserMessage}"]`)).not.toBeNull();
  act(() =>
    root.render(
      <CopyRegion>
        <UserTurn text="System reply" />
      </CopyRegion>,
    ),
  );
  expect(container.querySelector(`[data-tour="${TOUR_ANCHORS.chatUserMessage}"]`)).toBeNull();
});

describe("UserTurn copy affordance (#2359)", () => {
  it.each(["forward", "backward"].flatMap((direction) => ["/", "$"].map((prefix) => ({ direction, prefix }))))(
    "copies a $direction selection with $prefix across user and assistant messages with native separators and canonical skills",
    ({ direction, prefix }) => {
      render(
        <>
          <UserTurn
            text={`Before ${prefix}meeting-minutes after`}
            skillName="meeting-minutes"
            skillInvocations={[{ name: "meeting-minutes", skill_id: "meeting-minutes", space_id: "local" }]}
            builtinSkillIds={["meeting-minutes"]}
          />
          <div data-copyable-content>
            <p>Compte rendu de réunion is a heading</p>
          </div>
          <div data-skill-message>
            <SkillBadge name="meeting-minutes" builtin /> More
          </div>
        </>,
      );
      const bodies = container.querySelectorAll("[data-skill-message]");
      const selection = document.getSelection()!;
      const range = document.createRange();
      range.setStart(bodies[0].firstChild!, 0);
      range.setEnd(bodies[1].lastChild!, 5);
      selection.removeAllRanges();
      selection.addRange(range);
      if (direction === "backward")
        selection.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
      const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
      const nativeText = new Map([
        [
          "Before Compte rendu de réunion afterCompte rendu de réunion is a headingCompte rendu de réunion More",
          "Before Compte rendu de réunion after\n\nCompte rendu de réunion is a heading\n\nCompte rendu de réunion More",
        ],
        ["Before ", "Before "],
        ["Compte rendu de réunion", "Compte rendu de réunion"],
        [
          "Before Compte rendu de réunion afterCompte rendu de réunion is a heading",
          "Before Compte rendu de réunion after\n\nCompte rendu de réunion is a heading\n\n",
        ],
      ]);
      const serialize = vi.spyOn(selection, "toString").mockImplementation(() => {
        const raw = selection.getRangeAt(0).toString();
        const native = nativeText.get(raw);
        if (native === undefined) throw new Error(`Unexpected native selection: ${raw}`);
        return native;
      });
      try {
        const setData = vi.fn();
        const copy = new Event("copy", { bubbles: true, cancelable: true });
        Object.defineProperty(copy, "clipboardData", { value: { setData } });
        bodies[0].dispatchEvent(copy);
        expect(copy.defaultPrevented).toBe(true);
        expect(setData).toHaveBeenCalledWith(
          "text/plain",
          `Before ${prefix}meeting-minutes after\n\nCompte rendu de réunion is a heading\n\n/meeting-minutes More`,
        );
        expect(selection.anchorNode).toBe(anchorNode);
        expect(selection.anchorOffset).toBe(anchorOffset);
        expect(selection.focusNode).toBe(focusNode);
        expect(selection.focusOffset).toBe(focusOffset);
      } finally {
        serialize.mockRestore();
        selection.removeAllRanges();
      }
    },
  );
  it.each(["summary", "mermaid"])(
    "restores mixed legacy /%s history without exposing the expanded prompt",
    async (command) => {
      const onOpenCommand = vi.fn();
      const onOpenSkill = vi.fn();
      const onEdit = vi.fn();
      const descriptor = {
        command,
        prompt_id: "legacy-prompt",
        appended_text: "Before /mermaid middle /verify-answer after",
      };
      const draft = `/${command} ${descriptor.appended_text}`;
      render(
        <UserTurn
          text="PRIVATE EXPANDED PROMPT Before /mermaid middle /verify-answer after"
          command={descriptor}
          skillNames={["mermaid", "verify-answer"]}
          skillInvocations={["mermaid", "verify-answer"].map((name) => ({ name, skill_id: name, space_id: "local" }))}
          onOpenCommand={onOpenCommand}
          onOpenSkill={onOpenSkill}
          onEdit={onEdit}
        />,
      );
      const body = container.querySelector("[data-skill-message]")!;
      expect(body.textContent).toBe(`chat/${command} Before mermaid middle verify-answer after`);
      expect(container.textContent).not.toContain("PRIVATE EXPANDED PROMPT");
      expect(body.querySelectorAll("[data-skill-name]")).toHaveLength(2);
      expect(
        Array.from(body.querySelectorAll<HTMLElement>("[data-surface=bubble]")).map((badge) => badge.dataset.kind),
      ).toEqual(["prompt", "skill", "skill"]);
      await click(body.querySelector("button[class*=command]") as HTMLButtonElement);
      expect(onOpenCommand).toHaveBeenCalledWith({
        text: "PRIVATE EXPANDED PROMPT Before /mermaid middle /verify-answer after",
        command: descriptor,
      });
      await click(body.querySelector("button[class*=badge]") as HTMLButtonElement);
      expect(onOpenSkill).toHaveBeenCalledWith("mermaid");
      const range = document.createRange();
      range.selectNodeContents(body);
      expect(selectedSkillText(range, container)).toBe(draft);
      await click(copyButton());
      expect(writeText).toHaveBeenCalledWith(draft);
      await click(buttons()[0]);
      expect(onEdit).toHaveBeenCalledWith(draft);
    },
  );
  it("renders a skill badge with the request and copies a reusable invocation", async () => {
    render(
      <UserTurn
        text={"Notes\nAction"}
        skillName="meeting-minutes"
        skillInvocations={[{ name: "meeting-minutes", skill_id: "meeting-minutes", space_id: "local" }]}
      />,
    );
    expect(container.querySelector('[role="group"]')?.textContent).toContain("meeting-minutes");
    expect(container.querySelector("[class*=skillTurn]")?.textContent).toBe("meeting-minutes Notes\nAction");
    expect(container.querySelector('[aria-label="chatbot.skills.remove"]')).toBeNull();
    await click(copyButton());
    expect(writeText).toHaveBeenCalledWith("/meeting-minutes Notes\nAction");
  });

  it("renders and copies a bare selected invocation without duplicate command text", async () => {
    render(<UserTurn text="/skill verify-answer" skillName="verify-answer" />);
    expect(container.querySelector('[role="group"]')?.textContent).toContain("verify-answer");
    expect(container.querySelector("p")).toBeNull();
    expect(container.textContent).not.toContain("/skill verify-answer");
    await click(copyButton());
    expect(writeText).toHaveBeenCalledWith("/verify-answer");
  });

  it("keeps an inline token at its stored position for selection-copy, full copy and editing", async () => {
    const onEdit = vi.fn();
    render(
      <UserTurn
        text={"Before /meeting-minutes after\nAction"}
        skillName="meeting-minutes"
        skillInvocations={[{ name: "meeting-minutes", skill_id: "meeting-minutes", space_id: "local" }]}
        onEdit={onEdit}
      />,
    );
    const body = container.querySelector("[class*=skillTurn]")!;
    expect(body.textContent).toBe("Before meeting-minutes after\nAction");
    expect(body.firstChild?.textContent).toBe("Before ");
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(body.querySelector('[role="group"]')!);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe("meeting-minutes");
    expect(selectedSkillText(range, container)).toBe("/meeting-minutes");
    const setData = vi.fn();
    const copy = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copy, "clipboardData", { value: { setData } });
    body.querySelector("[data-skill-name]")!.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain", "/meeting-minutes");
    range.selectNodeContents(body);
    expect(selectedSkillText(range, container)).toBe("Before /meeting-minutes after\nAction");
    // Copy restores the canonical command independently of its displayed label.
    range.selectNodeContents(body.querySelector("[data-skill-name]")!);
    expect(selectedSkillText(range, container)).toBe("/meeting-minutes");
    range.selectNodeContents(body.firstChild!);
    expect(selectedSkillText(range, container)).toBeNull();
    // A selection extending into another message uses native serialization.
    range.selectNodeContents(container);
    expect(selectedSkillText(range, container)).toBeNull();
    selection.removeAllRanges();
    await click(copyButton());
    expect(writeText).toHaveBeenCalledWith("Before /meeting-minutes after\nAction");
    await click(buttons()[0]);
    expect(onEdit).toHaveBeenCalledWith("Before /meeting-minutes after\nAction");
  });

  it.each(["review", "review_long--", "_"].flatMap((command) => ["/", "$"].map((prefix) => ({ command, prefix }))))(
    "keeps the prompt $prefix$command in mixed history, copy, editing and preview",
    async ({ command, prefix }) => {
      const draft = `Before $review middle ${prefix}${command} after /mermaid Notes`;
      const onEdit = vi.fn();
      const onOpenSkill = vi.fn();
      const onOpenCommand = vi.fn();
      render(
        <UserTurn
          text="assembled prompt"
          skillNames={["review", "mermaid"]}
          skillInvocations={["review", "mermaid"].map((name) => ({ name, skill_id: name, space_id: "local" }))}
          command={{ command, prompt_id: "p-review", draft_text: draft, draft_command_offset: 22 }}
          onEdit={onEdit}
          onOpenSkill={onOpenSkill}
          onOpenCommand={onOpenCommand}
        />,
      );
      const body = container.querySelector("[data-skill-message]")!;
      expect(body.textContent).toBe(`Before review middle chat${prefix}${command} after mermaid Notes`);
      expect(body.querySelectorAll("[data-skill-name]")).toHaveLength(2);
      const prompt = body.querySelector("button[class*=command]") as HTMLButtonElement;
      await click(prompt);
      expect(onOpenCommand).toHaveBeenCalledOnce();
      await click(body.querySelector("button[class*=badge]") as HTMLButtonElement);
      expect(onOpenSkill).toHaveBeenCalledWith("review");
      const range = document.createRange();
      range.selectNodeContents(prompt);
      expect(selectedSkillText(range, container)).toBe(`${prefix}${command}`);
      range.setStartBefore(prompt);
      range.setEnd(body, body.childNodes.length);
      expect(selectedSkillText(range, container)).toBe(`${prefix}${command} after /mermaid Notes`);
      range.selectNodeContents(body);
      expect(selectedSkillText(range, container)).toBe(draft);
      await click(copyButton());
      expect(writeText).toHaveBeenCalledWith(draft);
      await click(buttons()[buttons().length - 2]!);
      expect(onEdit).toHaveBeenCalledWith(draft);
    },
  );

  describe("a turn listing several prompt commands", () => {
    const draft = "First /summary then /tone please /verify-answer";
    const sent = assemblePromptTurn(draft, [
      { command: "summary", promptId: "p-s", promptName: "Summary", from: 6, to: 14, text: "Summarise the document." },
      { command: "tone", promptId: "p-t", promptName: "Tone", from: 20, to: 25, text: "Use a formal tone." },
    ]);
    const promptBadges = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("[data-skill-message] button[class*=command]"));

    it("shows one badge per prompt at its position, with the skill badge, and never the prompt text", () => {
      render(<UserTurn text={sent.text} command={sent.command} skillNames={["verify-answer"]} />);
      const body = container.querySelector("[data-skill-message]")!;
      expect(body.textContent).toBe("First chat/summary then chat/tone please verify-answer");
      expect(
        Array.from(body.querySelectorAll<HTMLElement>("[data-surface=bubble]")).map((badge) => badge.dataset.kind),
      ).toEqual(["prompt", "prompt", "skill"]);
      expect(promptBadges().map((badge) => badge.getAttribute("aria-label"))).toEqual([
        "chatbot.commandTurn.open",
        "chatbot.commandTurn.open",
      ]);
      expect(container.textContent).not.toContain("Summarise the document.");
      expect(container.textContent).not.toContain("Use a formal tone.");
    });

    it("opens each badge with its own place in the list", async () => {
      const onOpenCommand = vi.fn();
      render(<UserTurn text={sent.text} command={sent.command} onOpenCommand={onOpenCommand} />);
      await click(promptBadges()[1]);
      expect(onOpenCommand).toHaveBeenLastCalledWith({ text: sent.text, command: sent.command, promptIndex: 1 });
      await click(promptBadges()[0]);
      expect(onOpenCommand).toHaveBeenLastCalledWith({ text: sent.text, command: sent.command, promptIndex: 0 });
    });

    it("copies and edits the typed line", async () => {
      const onEdit = vi.fn();
      render(<UserTurn text={sent.text} command={sent.command} skillNames={["verify-answer"]} onEdit={onEdit} />);
      await click(copyButton());
      expect(writeText).toHaveBeenCalledWith(draft);
      await click(buttons()[0]);
      expect(onEdit).toHaveBeenCalledWith(draft);
      const range = document.createRange();
      range.selectNodeContents(container.querySelector("[data-skill-message]")!);
      expect(selectedSkillText(range, container)).toBe(draft);
    });

    it("shows the same command twice as two badges", () => {
      const line = "/summary of A, /summary of B";
      const twice = assemblePromptTurn(line, [
        { command: "summary", promptId: "p-s", promptName: "Summary", from: 0, to: 8, text: "Summarise." },
        { command: "summary", promptId: "p-s", promptName: "Summary", from: 15, to: 23, text: "Summarise." },
      ]);
      render(<UserTurn text={twice.text} command={twice.command} />);
      expect(container.querySelector("[data-skill-message]")!.textContent).toBe("chat/summary of A, chat/summary of B");
    });

    it("renders from the single fields when the list does not fit the stored text", async () => {
      const onOpenCommand = vi.fn();
      const command = {
        ...sent.command,
        prompts: sent.command.prompts!.map((entry) => ({ ...entry, text_offset: entry.text_offset + 500 })),
      };
      render(<UserTurn text={sent.text} command={command} onOpenCommand={onOpenCommand} />);
      expect(container.querySelector("[data-skill-message]")!.textContent).toBe(
        "First chat/summary then /tone please /verify-answer",
      );
      expect(promptBadges()).toHaveLength(1);
      await click(promptBadges()[0]);
      expect(onOpenCommand).toHaveBeenCalledWith({ text: sent.text, command });
      expect(onOpenCommand.mock.calls[0][0].promptIndex).toBeUndefined();
    });

    it("renders a turn stored with the single fields only as one badge", () => {
      const { prompts: _prompts, ...single } = sent.command;
      render(<UserTurn text={sent.text} command={single} />);
      expect(container.querySelector("[data-skill-message]")!.textContent).toBe(
        "First chat/summary then /tone please /verify-answer",
      );
    });
  });

  it("leaves an unattributed skill mention as ordinary text", () => {
    render(<UserTurn text="/skill verify-answer" />);
    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(container.querySelector("p")?.textContent).toBe("/skill verify-answer");
  });

  it("opens the skill from a stored user message without copying or editing its request", async () => {
    const onOpenSkill = vi.fn();
    render(
      <UserTurn
        text="Notes"
        skillName="meeting-minutes"
        skillInvocations={[{ name: "meeting-minutes", skill_id: "meeting-minutes", space_id: "local" }]}
        skillDescription="Prepare meeting minutes"
        onOpenSkill={onOpenSkill}
      />,
    );
    expect(readTooltip(container.querySelector<HTMLButtonElement>('[aria-label="chatbot.skills.open"]'))).toBe(
      "meeting-minutes: Prepare meeting minutes",
    );
    await click(container.querySelector<HTMLButtonElement>('[aria-label="chatbot.skills.open"]')!);
    expect(onOpenSkill).toHaveBeenCalledOnce();
    expect(onOpenSkill).toHaveBeenCalledWith("meeting-minutes");
    expect(container.querySelector("[class*=skillTurn]")?.textContent).toBe("meeting-minutes Notes");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("preserves the selection when a skill turn is edited", async () => {
    const onEdit = vi.fn();
    render(
      <UserTurn
        text="Notes"
        skillName="meeting-minutes"
        skillInvocations={[{ name: "meeting-minutes", skill_id: "meeting-minutes", space_id: "local" }]}
        onEdit={onEdit}
      />,
    );
    await click(buttons()[0]);
    expect(onEdit).toHaveBeenCalledWith("/meeting-minutes Notes");
  });

  it("renders only the copy action when no onEdit is supplied", () => {
    render(<UserTurn text="hello" />);
    expect(buttons()).toHaveLength(1);
    expect(iconOf(copyButton())).toBe("content_copy");
    expect(copyButton().getAttribute("aria-label")).toBe("chatbot.copyMessage.tooltip");
  });

  it("renders the edit action ahead of copy when onEdit is supplied", () => {
    const onEdit = vi.fn();
    render(<UserTurn text="hello" onEdit={onEdit} />);

    const [edit] = buttons();
    expect(buttons()).toHaveLength(2);
    expect(iconOf(edit)).toBe("edit");

    edit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onEdit).toHaveBeenCalledWith("hello");
  });

  it("copies the message text and flips the button to a check for 2s", async () => {
    render(<UserTurn text="the question" />);

    await click(copyButton());
    expect(writeText).toHaveBeenCalledWith("the question");
    expect(iconOf(copyButton())).toBe("check");
    expect(copyButton().getAttribute("aria-label")).toBe("chatbot.copyMessage.copied");

    // Still confirming just before the 2s mark — same timing as AssistantTurn.
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(iconOf(copyButton())).toBe("check");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(iconOf(copyButton())).toBe("content_copy");
  });

  it("restarts the full 2s window on a second click instead of letting the first timer cut it short", async () => {
    render(<UserTurn text="hello" />);

    await click(copyButton());
    act(() => {
      vi.advanceTimersByTime(1900);
    });

    // Second click 1.9s in: the first click's timer must not fire 100ms later.
    await click(copyButton());
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(iconOf(copyButton())).toBe("check");

    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(iconOf(copyButton())).toBe("content_copy");
  });

  it("drops the pending revert on unmount rather than setting state on a dead turn", async () => {
    render(<UserTurn text="hello" />);
    await click(copyButton());

    act(() => {
      root.unmount();
    });
    // Assert BEFORE advancing: letting the timer fire would zero the count
    // either way and the test would pass without the cleanup effect.
    expect(vi.getTimerCount()).toBe(0);
    expect(() => vi.advanceTimersByTime(2000)).not.toThrow();

    // afterEach unmounts again; re-mount so it has a live root to tear down.
    render(<UserTurn text="hello" />);
  });

  it("stays silent when the clipboard write fails — the icon not flipping IS the feedback", async () => {
    writeText.mockRejectedValue(new Error("not allowed"));
    render(<UserTurn text="hello" />);

    await click(copyButton());
    expect(iconOf(copyButton())).toBe("content_copy");
  });

  // On a non-secure origin navigator.clipboard is undefined outright, so what
  // has to stay harmless is the property *access* — `.catch()` never sees a
  // synchronous TypeError. React swallows a throwing handler and reports it,
  // so neither the click nor a `.resolves.not.toThrow()` assertion observes
  // it; the reported error is what this pins.
  it("stays silent when navigator.clipboard is absent entirely", async () => {
    Object.defineProperty(globalThis.navigator, "clipboard", { value: undefined, configurable: true });
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<UserTurn text="hello" />);

    await click(copyButton());

    expect(reported).not.toHaveBeenCalled();
    expect(iconOf(copyButton())).toBe("content_copy");
    reported.mockRestore();
  });
});

describe("UserTurn attachments", () => {
  it("shows read-only file chips and the image gallery in the bubble above the message text", async () => {
    render(
      <UserTurn
        text="Summarise these"
        attachments={[
          { attachmentId: "a-1", name: "brief.pdf", mime: "application/pdf", summaryMd: "", status: "ready" },
          {
            attachmentId: "a-2",
            documentUid: "a-2",
            contentId: "image-content",
            sessionId: "conversation",
            name: "photo.png",
            mime: "image/png",
            previewPath: "image-preview.png",
            summaryMd: "",
            status: "ready",
          },
        ]}
      />,
    );
    const list = container.querySelector("ul[aria-label='chatbot.attachmentChip.ariaLabel']")!;
    const items = Array.from(list.querySelectorAll("li"));
    expect(items.map((item) => readTooltip(item.querySelector("[aria-describedby]")))).toEqual(["brief.pdf"]);
    expect(items.map((item) => item.querySelector(".material-symbols-outlined")?.textContent)).toEqual([
      "picture_as_pdf",
    ]);
    const gallery = container.querySelector<HTMLButtonElement>(
      'button[aria-label="chatbot.sessionAttachments.openImages"]',
    )!;
    const image = gallery.querySelector("img")!;
    expect(image.alt).toBe("photo.png");
    expect(image.dataset).toMatchObject({ document: "a-2", session: "conversation", artifact: "image-preview.png" });
    expect(list.querySelector("button")).toBeNull();
    const text = Array.from(container.querySelectorAll("p, [data-skill-message]")).find((node) =>
      node.textContent?.includes("Summarise these"),
    )!;
    expect(list.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(gallery.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Both stay inside the bubble; only the image opens an inspection dialog.
    expect(list.parentElement!.contains(text)).toBe(true);
    expect(list.parentElement!.contains(gallery)).toBe(true);
    expect(
      Array.from(list.querySelectorAll("[data-appearance]")).map((chip) => chip.getAttribute("data-appearance")),
    ).toEqual(["tonal"]);
    await click(gallery);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toBe("photo.png");
    await click(
      Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent === "common.close",
      )!,
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps legacy attachment labels as read-only chips without inferring an image preview", () => {
    render(
      <UserTurn
        text="Earlier message"
        attachments={[
          { attachmentId: "a-1", name: "brief.pdf", summaryMd: "", status: "ready" },
          { attachmentId: "a-2", name: "photo.png", summaryMd: "", status: "ready" },
        ]}
      />,
    );
    const list = container.querySelector("ul[aria-label='chatbot.attachmentChip.ariaLabel']")!;
    expect(
      Array.from(list.querySelectorAll("li")).map((item) => readTooltip(item.querySelector("[aria-describedby]"))),
    ).toEqual(["brief.pdf", "photo.png"]);
    expect(list.querySelector("button")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('button[aria-label="chatbot.sessionAttachments.openImages"]')).toBeNull();
  });

  it("renders no chip row when the turn carries no attachments", () => {
    render(<UserTurn text="Hello" />);
    expect(container.querySelector("ul")).toBeNull();
  });
});

describe("UserTurn agent mentions", () => {
  const agents = [
    { id: "legal", name: "Legal", description: "Checks clauses." },
    { id: "finance", name: "Finance", description: null },
  ];

  it("shows each mentioned agent as a badge inside the text", () => {
    render(
      <UserTurn
        text="@Legal, what about Finance?"
        mentions={[{ kind: "agent", id: "legal" }]}
        mentionableAgents={agents}
      />,
    );
    const badges = container.querySelectorAll('[data-kind="agent"]');
    expect(Array.from(badges).map((badge) => badge.textContent)).toEqual(["auto_awesomeLegal"]);
    expect(badges[0].getAttribute("aria-label")).toBe("chatbot.mentions.badge");
    expect(container.querySelector("[data-skill-message]")?.textContent).toBe("auto_awesomeLegal, what about Finance?");
  });

  it("shows the mentioned agent when another callable agent has the same name", () => {
    render(
      <UserTurn
        text="@Legal, check this"
        mentions={[{ kind: "agent", id: "legal-team" }]}
        mentionableAgents={[
          { id: "legal-project", name: "Legal", icon: "gavel" },
          { id: "legal-team", name: "Legal", icon: "description" },
        ]}
      />,
    );
    const badges = container.querySelectorAll('[data-kind="agent"]');
    expect(Array.from(badges).map((badge) => badge.textContent)).toEqual(["descriptionLegal"]);
  });

  it("keeps plain text for an agent it cannot name or that was not mentioned", () => {
    render(
      <UserTurn text="@Legal and @Finance" mentions={[{ kind: "agent", id: "gone" }]} mentionableAgents={agents} />,
    );
    expect(container.querySelector('[data-kind="agent"]')).toBeNull();
    expect(container.textContent).toContain("@Legal and @Finance");
  });
});
