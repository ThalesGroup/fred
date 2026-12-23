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

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { InlineDrawer } from "@shared/molecules/InlineDrawer/InlineDrawer";
import { TourSuggestions, type TourSuggestionsContent } from "./TourSuggestions";
import {
  buildTourSteps,
  captureTourPrompt,
  explanationOnScreen,
  isTourDemoPrompt,
  nextStepOnScreen,
  startTour,
  stopTour,
  useTourBlocksSend,
} from "./runTour";
import { TOUR_ANCHORS } from "./tourAnchors";
import { CREATE_AGENT_TOUR, PROMPTS_TOUR, RAG_TOUR, TUTORIAL_MENU_HINT, type TourDefinition } from "./tours";

const writeRichClipboard = vi.hoisted(() => vi.fn());
vi.mock("@rework/utils/clipboardUtils", () => ({ writeRichClipboard }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tour: TourDefinition = {
  id: "demo",
  version: 1,
  steps: [
    { key: "intro", helpPage: "getting-started/first-steps" },
    { key: "home", anchor: TOUR_ANCHORS.navHome },
    { key: "help", anchor: TOUR_ANCHORS.navHelp },
    { key: "profile", anchor: TOUR_ANCHORS.profileMenu },
  ],
};

const t = (key: string, values?: Record<string, string>) => (values?.site ? `${key}<${values.site}>` : key);

function place(anchor: string, visible: boolean, tag = "button"): HTMLElement {
  const element = document.createElement(tag);
  element.dataset.tour = anchor;
  // jsdom lays nothing out: a visible element is one with a client rect.
  element.getClientRects = () => (visible ? [new DOMRect(0, 0, 10, 10)] : []) as unknown as DOMRectList;
  document.body.appendChild(element);
  return element;
}

afterEach(() => {
  document.body.innerHTML = "";
  writeRichClipboard.mockReset();
});

describe("buildTourSteps", () => {
  it("skips missing and hidden anchors and keeps centred steps", () => {
    const home = place(TOUR_ANCHORS.navHome, true);
    place(TOUR_ANCHORS.navHelp, false);

    const steps = buildTourSteps(tour, { t });

    expect(steps.map((step) => step.popover?.title)).toEqual([
      "rework.onboarding.demo.intro.title",
      "rework.onboarding.demo.home.title",
    ]);
    expect(steps[0].element).toBeUndefined();
    expect(steps[1].element).toBe(home);
  });

  it("escapes texts and links the Help Center page", () => {
    const steps = buildTourSteps(tour, {
      t,
      values: { site: "<b>Acme</b>" },
      helpHref: (page) => `/app/help/en/${page}`,
    });

    expect(steps[0].popover?.title).toBe("rework.onboarding.demo.intro.title&#60;&#60;b&#62;Acme&#60;/b&#62;&#62;");
    expect(steps[0].popover?.description).toContain('href="/app/help/en/getting-started/first-steps"');
    expect(steps[0].popover?.description).toContain("rework.onboarding.learnMore");
  });
});

describe("guided steps", () => {
  const agentFormTour: TourDefinition = {
    id: "create-agent",
    version: 1,
    steps: CREATE_AGENT_TOUR.steps.filter((step) =>
      ["general", "instructions", "capabilities", "commitments", "submit"].includes(step.key),
    ),
  };
  const guided: TourDefinition = {
    id: "guided",
    version: 1,
    steps: [
      { key: "create", anchor: TOUR_ANCHORS.agentCreate, clickToContinue: true },
      { key: "form", anchor: TOUR_ANCHORS.agentFormBody, waitFor: true },
      { key: "submit", anchor: TOUR_ANCHORS.agentModal, waitFor: true },
      { key: "after", anchor: TOUR_ANCHORS.navHome },
    ],
  };

  it("lets a RAG user advance to Send or send directly from the composer", () => {
    vi.useFakeTimers();
    const ragQuestion: TourDefinition = {
      id: "rag",
      version: 1,
      steps: RAG_TOUR.steps.filter((step) => ["ask", "sendMessage", "waitAnswer", "answer"].includes(step.key)),
    };
    const steps = buildTourSteps(ragQuestion, { t });
    expect(steps.map((step) => step.popover?.showButtons)).toEqual([
      ["next", "close"],
      ["previous", "close"],
      ["close"],
      ["next", "close"],
    ]);
    const moveNext = vi.fn();
    const nudge = vi.fn();
    const instance = { isActive: () => true, getActiveIndex: () => 0, moveNext, nudge };

    steps[0].popover?.onNextClick?.(undefined, steps[0], { driver: instance } as never);
    expect(nudge).not.toHaveBeenCalled();
    expect(moveNext).toHaveBeenCalledOnce();

    steps[0].onHighlighted?.(undefined, steps[0], { driver: instance, index: 0 } as never);
    place(TOUR_ANCHORS.chatUserMessage, true);
    vi.advanceTimersByTime(200);
    expect(moveNext).toHaveBeenCalledTimes(2);

    const waiting = { ...instance, getActiveIndex: () => 2 };
    steps[2].onHighlighted?.(undefined, steps[2], { driver: waiting, index: 2 } as never);
    vi.advanceTimersByTime(200);
    expect(moveNext).toHaveBeenCalledTimes(2);
    place(TOUR_ANCHORS.chatAnswer, true);
    vi.advanceTimersByTime(200);
    expect(moveNext).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it("waits for what the click opens and moves on when the user clicks", () => {
    place(TOUR_ANCHORS.agentCreate, true);
    place(TOUR_ANCHORS.navHome, true);

    const steps = buildTourSteps(guided, { t });

    expect(steps).toHaveLength(4);
    expect(steps[0].advanceOn).toBe("click");
    expect(typeof steps[1].element).toBe("function");
    expect(steps[1].waitForElement).toBeGreaterThan(0);
  });

  it("offers copyable suggestions; action steps only offer the close cross", () => {
    const form: TourDefinition = {
      id: "form",
      version: 1,
      steps: [
        { key: "name", suggestions: ["name"] },
        { key: "type", anchor: TOUR_ANCHORS.chatComposer, typeToContinue: "/", waitFor: true, keepFocus: true },
        { key: "submit", anchor: TOUR_ANCHORS.agentModal, clickToContinue: true, waitFor: true },
        { key: "optional", anchor: TOUR_ANCHORS.chatSkills, lazy: true },
        { key: "look", anchor: TOUR_ANCHORS.agentAssistant, waitFor: true, lookOnly: true },
        { key: "end" },
      ],
    };
    const [name, type, submit, optional, look, end] = buildTourSteps(form, { t });

    expect(name.popover?.description).toContain("data-tour-suggestions");
    expect(type.popover?.showButtons).toEqual(["close"]);
    expect(type.advanceOn).toMatchObject({ event: "input" });
    // Typing "/" opens a menu that closes if the popover takes the focus.
    expect(type.focus).toBe("none");
    expect(type.scrollIntoView).toBe(false);
    expect(submit.focus).toBeUndefined();
    expect(submit.popover?.showButtons).toEqual(["close"]);
    expect(submit.advanceOn).toBe("click");
    expect(optional.skipMissingElement).toBe(true);
    expect(look.disableActiveInteraction).toBe("clicks");
    expect(submit.disableActiveInteraction).toBeUndefined();
    // Only the real last step reads "Done": driver.js would guess it from targets not on screen yet.
    expect(name.popover?.doneBtnText).toBe("rework.onboarding.next");
    expect(end.popover?.doneBtnText).toBeUndefined();
  });

  it("drops the steps whose start condition is false for the current page", () => {
    place(TOUR_ANCHORS.navHome, true);
    const path: TourDefinition = {
      id: "path",
      version: 1,
      steps: [
        { key: "goHome", anchor: TOUR_ANCHORS.navHome, when: (onScreen) => !onScreen(TOUR_ANCHORS.navHome) },
        { key: "next", anchor: TOUR_ANCHORS.navHome, when: (onScreen) => onScreen(TOUR_ANCHORS.navHome) },
      ],
    };

    expect(buildTourSteps(path, { t }).map((step) => step.popover?.title)).toEqual([
      "rework.onboarding.path.next.title",
    ]);
  });

  it("drops the waiting steps when the click they wait on cannot happen", () => {
    place(TOUR_ANCHORS.navHome, true);

    const steps = buildTourSteps(guided, { t });

    expect(steps.map((step) => step.popover?.title)).toEqual(["rework.onboarding.guided.after.title"]);
  });

  it("moves each agent form section with Next, then highlights Create without submitting", () => {
    const formBody = place(TOUR_ANCHORS.agentFormBody, true);
    place(TOUR_ANCHORS.agentModal, true);
    const prompts = place(TOUR_ANCHORS.agentPromptsTab, true);
    const capabilities = place(TOUR_ANCHORS.agentCapabilitiesTab, true);
    const commitments = place(TOUR_ANCHORS.agentCommitmentsTab, true);
    const submit = place(TOUR_ANCHORS.agentSubmit, true);
    const steps = buildTourSteps(agentFormTour, { t });
    expect(steps).toHaveLength(5);
    expect(steps.map((step) => step.popover?.showButtons)).toEqual([
      ["next", "close"],
      ["next", "close"],
      ["next", "close"],
      ["next", "close"],
      ["previous", "close"],
    ]);
    expect(steps[3].popover?.doneBtnText).toBe("rework.onboarding.next");
    expect(steps[3].popover?.onNextClick).toBeUndefined();
    expect((steps[4].element as () => Element)()).toBe(submit);
    expect(steps[1].skipMissingElement).toBe(true);
    expect((steps[1].element as () => Element)()).toBeUndefined();
    place(TOUR_ANCHORS.agentInstructions, true);
    expect((steps[1].element as () => Element)()).toBe(formBody);

    const clicks = [prompts, capabilities, commitments].map((element) => vi.spyOn(element, "click"));
    const submitClick = vi.spyOn(submit, "click");
    const nudge = vi.fn();
    const next = (index: number) =>
      steps[index].popover?.onNextClick?.(undefined, steps[index], { driver: { nudge } } as never);
    next(0);
    prompts.setAttribute("aria-checked", "true");
    next(1);
    prompts.setAttribute("aria-checked", "false");
    capabilities.setAttribute("aria-checked", "true");
    next(2);
    clicks.forEach((click) => expect(click).toHaveBeenCalledTimes(1));
    expect(submitClick).not.toHaveBeenCalled();

    capabilities.setAttribute("aria-checked", "false");
    prompts.setAttribute("aria-checked", "true");
    next(2);
    expect(clicks[1]).toHaveBeenCalledTimes(2);

    prompts.remove();
    next(0);
    expect(clicks[1]).toHaveBeenCalledTimes(3);

    expect(nudge).not.toHaveBeenCalled();
  });

  it("finishes the Create step only after the form closes", () => {
    vi.useFakeTimers();
    place(TOUR_ANCHORS.agentFormBody, true);
    place(TOUR_ANCHORS.agentModal, true);
    const submit = place(TOUR_ANCHORS.agentSubmit, true);
    const steps = buildTourSteps(agentFormTour, { t });
    const moveNext = vi.fn();
    const instance = { isActive: () => true, getActiveIndex: () => 4, moveNext, moveTo: vi.fn() };

    steps[4].onHighlighted?.(submit, steps[4], { driver: instance, index: 4 } as never);
    vi.advanceTimersByTime(600);
    expect(moveNext).not.toHaveBeenCalled();
    submit.remove();
    vi.advanceTimersByTime(600);
    expect(moveNext).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("advances when Create is clicked directly from Commitments", () => {
    vi.useFakeTimers();
    const modal = place(TOUR_ANCHORS.agentModal, true);
    place(TOUR_ANCHORS.agentFormBody, true);
    const submit = place(TOUR_ANCHORS.agentSubmit, true);
    const steps = buildTourSteps(agentFormTour, { t });
    const moveNext = vi.fn();
    const instance = { isActive: () => true, getActiveIndex: () => 3, moveNext, moveTo: vi.fn() };

    steps[3].onHighlighted?.(modal, steps[3], { driver: instance, index: 3 } as never);
    submit.remove();
    modal.remove();
    vi.advanceTimersByTime(600);
    expect(moveNext).toHaveBeenCalledOnce();
    expect((steps[4].element as () => Element)()).toBeUndefined();
    expect(steps[4].skipMissingElement).toBe(true);
    vi.useRealTimers();
  });

  it("returns the tour to an earlier agent form section when its tab is reopened", () => {
    vi.useFakeTimers();
    const formBody = place(TOUR_ANCHORS.agentFormBody, true);
    place(TOUR_ANCHORS.agentGeneral, true);
    const steps = buildTourSteps(agentFormTour, { t });
    const moveTo = vi.fn();
    let activeIndex = 2;
    const instance = { isActive: () => true, getActiveIndex: () => activeIndex, moveTo, moveNext: vi.fn() };

    steps[2].onHighlighted?.(formBody, steps[2], { driver: instance, index: 2 } as never);
    vi.advanceTimersByTime(250);
    expect(moveTo).toHaveBeenCalledWith(0);
    activeIndex = 0;
    vi.advanceTimersByTime(250);
    vi.useRealTimers();
  });
});

describe("action steps", () => {
  it("move on when their target goes away, e.g. a menu closed by Enter", () => {
    vi.useFakeTimers();
    const menu = place(TOUR_ANCHORS.chatSkills, true);
    const steps = buildTourSteps(
      {
        id: "pick",
        version: 1,
        steps: [{ key: "skill", anchor: TOUR_ANCHORS.chatSkills, clickToContinue: true }, { key: "end" }],
      },
      { t },
    );
    const moveNext = vi.fn();
    const instance = { isActive: () => true, getActiveIndex: () => 0, moveNext };

    steps[0].onHighlighted?.(menu, steps[0], { driver: instance, index: 0 } as never);
    vi.advanceTimersByTime(500);
    expect(moveNext).not.toHaveBeenCalled();
    // A re-render swapping the node keeps the step going.
    menu.remove();
    const rerendered = place(TOUR_ANCHORS.chatSkills, true);
    vi.advanceTimersByTime(500);
    expect(moveNext).not.toHaveBeenCalled();
    // Gone for an instant only (a page settling): the step stays.
    rerendered.remove();
    vi.advanceTimersByTime(250);
    const back = place(TOUR_ANCHORS.chatSkills, true);
    vi.advanceTimersByTime(500);
    expect(moveNext).not.toHaveBeenCalled();
    back.remove();
    vi.advanceTimersByTime(1000);

    expect(moveNext).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("look up later targets when reached: the page re-renders once the user acts", () => {
    const first = place(TOUR_ANCHORS.chatTools, true);
    const steps = buildTourSteps(
      {
        id: "acted",
        version: 1,
        steps: [
          { key: "before", anchor: TOUR_ANCHORS.chatTools },
          { key: "type", anchor: TOUR_ANCHORS.chatComposer, typeToContinue: "/", waitFor: true },
          { key: "after", anchor: TOUR_ANCHORS.chatTools },
          // Absent when the tour starts (no answer yet): not counted, never shown.
          { key: "absent", anchor: TOUR_ANCHORS.chatTrace },
        ],
      },
      { t },
    );
    expect(steps).toHaveLength(3);
    expect(steps[0].element).toBe(first);

    first.remove();
    const rerendered = place(TOUR_ANCHORS.chatTools, true);
    expect((steps[2].element as () => Element)()).toBe(rerendered);
    expect(steps[2].skipMissingElement).toBe(true);
  });

  it("offer the sample download, reuse another tour's texts, and wait for what the user opens", () => {
    vi.useFakeTimers();
    const steps = buildTourSteps(
      {
        id: "rag",
        version: 1,
        steps: [
          { key: "download", download: "aurora-station-discoveries.md" },
          { key: "create", textFrom: "create-agent" },
          { key: "open", continueWhenShown: TOUR_ANCHORS.resourcesUpload },
        ],
      },
      { t },
    );
    expect(steps[0].popover?.description).toContain('href="/tutorial/aurora-station-discoveries.md" download');
    expect(steps[1].popover?.title).toBe("rework.onboarding.create-agent.create.title");
    expect(steps[2].popover?.showButtons).toEqual(["close"]);

    const moveNext = vi.fn();
    steps[2].onHighlighted?.(undefined, steps[2], {
      driver: { isActive: () => true, getActiveIndex: () => 2, moveNext },
      index: 2,
    } as never);
    vi.advanceTimersByTime(500);
    expect(moveNext).not.toHaveBeenCalled();
    place(TOUR_ANCHORS.resourcesUpload, true);
    vi.advanceTimersByTime(500);
    expect(moveNext).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("let a step ended by the user's own validation offer only the close cross", () => {
    const [form] = buildTourSteps(
      {
        id: "form",
        version: 1,
        steps: [{ key: "form", anchor: TOUR_ANCHORS.promptModal, waitFor: true, continueWhenGone: true }],
      },
      { t },
    );
    expect(form.popover?.showButtons).toEqual(["close"]);
    expect(form.onHighlighted).toBeTypeOf("function");
  });

  it("watch every anchored target, not centred steps", () => {
    place(TOUR_ANCHORS.navHome, true);
    const [anchored, centred] = buildTourSteps(
      { id: "info", version: 1, steps: [{ key: "home", anchor: TOUR_ANCHORS.navHome }, { key: "end" }] },
      { t },
    );
    expect(anchored.onHighlighted).toBeTypeOf("function");
    expect(centred.onHighlighted).toBeUndefined();
  });

  it("land on the explanation already on screen when the user acted on their own", () => {
    const steps = buildTourSteps(
      {
        id: "form",
        version: 1,
        steps: [
          { key: "general", anchor: TOUR_ANCHORS.agentFormBody, waitFor: true },
          { key: "promptsTab", anchor: TOUR_ANCHORS.wikiEdit, waitFor: true, clickToContinue: true },
          { key: "instructions", anchor: TOUR_ANCHORS.agentInstructions, waitFor: true },
          { key: "toolsTab", anchor: TOUR_ANCHORS.wikiNewPage, waitFor: true, clickToContinue: true },
          { key: "capabilities", anchor: TOUR_ANCHORS.agentCapabilities, waitFor: true },
        ],
      },
      { t },
    );
    // The user clicked the Prompts tab during "general": its instructions are on screen.
    place(TOUR_ANCHORS.wikiEdit, true);
    place(TOUR_ANCHORS.agentInstructions, true);
    expect(explanationOnScreen(steps, 0)).toBe(2);
    // Never past two actions: capabilities would be a jump too far.
    place(TOUR_ANCHORS.agentCapabilities, true);
    document.querySelector('[data-tour="agent-instructions"]')!.remove();
    expect(explanationOnScreen(steps, 0)).toBeUndefined();
  });

  it("catch up with a user who went faster, never past the next action", () => {
    const steps = buildTourSteps(
      {
        id: "folder",
        version: 1,
        steps: [
          { key: "name", anchor: TOUR_ANCHORS.folderModal, waitFor: true },
          { key: "create", anchor: TOUR_ANCHORS.resourcesNewFolder, waitFor: true, clickToContinue: true },
          { key: "open", anchor: TOUR_ANCHORS.resourcesExplorer, waitFor: true },
          { key: "upload", anchor: TOUR_ANCHORS.resourcesUpload, waitFor: true, clickToContinue: true },
          { key: "later", anchor: TOUR_ANCHORS.agentList, waitFor: true },
        ],
      },
      { t },
    );
    // The dialog closed by its own Create button: the explorer is what is left on screen.
    place(TOUR_ANCHORS.resourcesExplorer, true);
    place(TOUR_ANCHORS.agentList, true);
    expect(nextStepOnScreen(steps, 1)).toBe(2);
    // The next action (upload) is not on screen yet: the agent list beyond it does not count.
    expect(nextStepOnScreen(steps, 2)).toBeUndefined();
    expect(steps[1].onWaitingForElement).toBeTypeOf("function");
  });
});

describe("startTour", () => {
  it("keeps the tour running when Escape closes a drawer opened during a step", async () => {
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    const onFinish = vi.fn();
    const onClose = vi.fn(() => root.render(null));
    const escape = () => {
      for (const type of ["keydown", "keyup"]) {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent(type, { key: "Escape", bubbles: true, cancelable: true }),
        );
      }
    };

    try {
      startTour(tour, { t, onFinish });
      await vi.waitFor(() => expect(document.querySelector(".driver-popover")).not.toBeNull());
      act(() => root.render(createElement(InlineDrawer, { open: true, title: "Details", onClose })));
      act(escape);
      expect(onClose).toHaveBeenCalledOnce();
      expect(onFinish).not.toHaveBeenCalled();
      act(escape);
      expect(onFinish).toHaveBeenCalledWith(false);
    } finally {
      stopTour(tour.id);
      act(() => root.unmount());
    }
  });

  it("focuses the profile without a keyboard ring when the hint opens automatically", async () => {
    const profile = place(TOUR_ANCHORS.profileMenu, true);
    const focus = vi.spyOn(profile, "focus");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    try {
      expect(startTour(TUTORIAL_MENU_HINT, { t, onFinish: vi.fn() })).toBe(true);
      await vi.waitFor(() => expect(focus).toHaveBeenLastCalledWith({ preventScroll: true, focusVisible: false }));
      expect(document.activeElement).toBe(profile);
    } finally {
      stopTour(TUTORIAL_MENU_HINT.id);
    }
  });

  it("renders the shared copy action and only shows the checkmark when copying succeeds", async () => {
    writeRichClipboard.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const root = createRoot(document.createElement("div"));
    const form: TourDefinition = { id: "form", version: 1, steps: [{ key: "name", suggestions: ["name"] }] };
    const showSuggestions = (content: TourSuggestionsContent | null) =>
      root.render(content && createElement(TourSuggestions, { content, t }));

    try {
      act(() => {
        startTour(form, { t, onSuggestionsChange: showSuggestions, onFinish: vi.fn() });
      });
      const selector = 'button[aria-label="rework.onboarding.copy"]';
      await vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
      const copy = document.querySelector<HTMLButtonElement>(selector)!;

      await act(async () => copy.click());
      expect(copy.getAttribute("aria-label")).toBe("rework.onboarding.copyFailed");
      expect(copy.textContent).toBe("error");

      await act(async () => copy.click());
      expect(document.querySelector('button[aria-label="rework.onboarding.copied"]')).toBe(copy);
      expect(copy.textContent).toBe("check");
      expect(writeRichClipboard).toHaveBeenLastCalledWith("", "rework.onboarding.form.name.suggest.name.value");
    } finally {
      act(() => {
        stopTour("form");
        root.unmount();
      });
    }
  });

  it("does not start when no step can be shown", () => {
    const onlyAnchored: TourDefinition = { ...tour, steps: tour.steps.slice(1) };
    const onFinish = vi.fn();

    expect(startTour(onlyAnchored, { t, onFinish })).toBe(false);
    expect(onFinish).not.toHaveBeenCalled();
  });

  it("only enables Next on RAG capabilities while Team documents is selected", async () => {
    const modal = place(TOUR_ANCHORS.agentModal, true, "div");
    const form = place(TOUR_ANCHORS.agentFormBody, true, "div");
    const capabilities = place(TOUR_ANCHORS.agentCapabilities, true, "div");
    const blocker = place(TOUR_ANCHORS.agentTeamDocumentsRequired, true, "div");
    const capabilitiesTab = place(TOUR_ANCHORS.agentCapabilitiesTab, true);
    const commitmentsTab = place(TOUR_ANCHORS.agentCommitmentsTab, true);
    capabilitiesTab.setAttribute("aria-checked", "true");
    form.append(capabilities, capabilitiesTab, commitmentsTab);
    modal.append(blocker, form);
    const openCommitments = vi.fn(() => {
      capabilities.remove();
      form.append(place(TOUR_ANCHORS.agentCommitments, true, "div"));
    });
    commitmentsTab.addEventListener("click", openCommitments);
    const ragForm = {
      ...RAG_TOUR,
      steps: RAG_TOUR.steps.filter((step) => ["capabilities", "commitments"].includes(step.key)),
    };
    const next = () => document.querySelector<HTMLButtonElement>(".driver-popover-next-btn");

    try {
      expect(startTour(ragForm, { t, onFinish: vi.fn() })).toBe(true);
      await vi.waitFor(() => expect(next()?.disabled).toBe(true));
      next()?.click();
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight" }));
      expect(openCommitments).not.toHaveBeenCalled();

      blocker.remove();
      await vi.waitFor(() => expect(next()?.disabled).toBe(false));
      modal.prepend(blocker);
      await vi.waitFor(() => expect(next()?.disabled).toBe(true));
      expect(openCommitments).not.toHaveBeenCalled();

      blocker.remove();
      await vi.waitFor(() => expect(next()?.disabled).toBe(false));
      next()?.click();
      expect(openCommitments).toHaveBeenCalledOnce();
      await vi.waitFor(() =>
        expect(document.querySelector(".driver-popover-title")?.textContent).toBe(
          "rework.onboarding.rag.commitments.title",
        ),
      );
    } finally {
      stopTour(ragForm.id);
    }
  });

  it("highlights Send for RAG without submitting and keeps the live conversation interactive", async () => {
    place(TOUR_ANCHORS.chatComposer, true);
    const sendButton = place(TOUR_ANCHORS.chatSend, true);
    const send = vi.fn(() => {
      sendButton.remove();
      place(TOUR_ANCHORS.chatUserMessage, true);
      place(TOUR_ANCHORS.chatConversation, true, "div");
    });
    sendButton.addEventListener("click", send);
    const onFinish = vi.fn();
    const ragQuestion: TourDefinition = {
      id: "rag",
      version: 1,
      steps: RAG_TOUR.steps.filter((step) => ["ask", "sendMessage", "waitAnswer", "answer"].includes(step.key)),
    };

    expect(startTour(ragQuestion, { t, onFinish })).toBe(true);
    await vi.waitFor(() =>
      expect(document.querySelector(".driver-popover-title")?.textContent).toBe("rework.onboarding.rag.ask.title"),
    );
    (document.querySelector(".driver-popover-next-btn") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(sendButton.classList.contains("driver-active-element")).toBe(true));
    expect(send).not.toHaveBeenCalled();
    sendButton.click();
    await vi.waitFor(() =>
      expect(document.querySelector(".driver-popover-title")?.textContent).toBe(
        "rework.onboarding.rag.waitAnswer.title",
      ),
    );
    expect(document.querySelector('[data-tour="chat-conversation"]')?.classList.contains("driver-active-element")).toBe(
      true,
    );
    expect(document.querySelector('[data-tour="chat-conversation"]')?.classList.contains("driver-no-interaction")).toBe(
      false,
    );
    expect(onFinish).not.toHaveBeenCalled();

    const pausedAnswer = place(TOUR_ANCHORS.chatAnswer, true);
    const stage = document.createElement("div");
    stage.setAttribute("data-tour-chat-busy", "");
    pausedAnswer.replaceWith(stage);
    stage.append(pausedAnswer);
    const steps = buildTourSteps(ragQuestion, { t });
    expect(nextStepOnScreen(steps, steps.length - 2)).toBeUndefined();
    stage.removeAttribute("data-tour-chat-busy");
    await vi.waitFor(() =>
      expect(document.querySelector(".driver-popover-title")?.textContent).toBe("rework.onboarding.rag.answer.title"),
    );
    stopTour("rag");
  });

  it.each(["next", "direct"])("completes agent creation after Create via %s", async (path) => {
    const modal = place(TOUR_ANCHORS.agentModal, true);
    const submit = place(TOUR_ANCHORS.agentSubmit, true);
    const onFinish = vi.fn();
    const completionTour: TourDefinition = {
      id: "create-agent",
      version: 1,
      steps: CREATE_AGENT_TOUR.steps.filter((step) => ["commitments", "submit"].includes(step.key)),
    };

    expect(startTour(completionTour, { t, onFinish })).toBe(true);
    await vi.waitFor(() =>
      expect(document.querySelector(".driver-popover-title")?.textContent).toBe(
        "rework.onboarding.create-agent.commitments.title",
      ),
    );
    if (path === "next") {
      (document.querySelector(".driver-popover-next-btn") as HTMLButtonElement).click();
      await vi.waitFor(() =>
        expect(document.querySelector(".driver-popover-title")?.textContent).toBe(
          "rework.onboarding.create-agent.submit.title",
        ),
      );
      expect(onFinish).not.toHaveBeenCalled();
      (document.querySelector(".driver-popover-prev-btn") as HTMLButtonElement).click();
      await vi.waitFor(() =>
        expect(document.querySelector(".driver-popover-title")?.textContent).toBe(
          "rework.onboarding.create-agent.commitments.title",
        ),
      );
      (document.querySelector(".driver-popover-next-btn") as HTMLButtonElement).click();
      await vi.waitFor(() =>
        expect(document.querySelector(".driver-popover-title")?.textContent).toBe(
          "rework.onboarding.create-agent.submit.title",
        ),
      );
    }

    submit.remove();
    modal.remove();
    await vi.waitFor(() => expect(onFinish).toHaveBeenCalledWith(true), { timeout: 4_000 });
  });

  it("leaves agent creation incomplete when the form is cancelled", async () => {
    place(TOUR_ANCHORS.agentModal, true);
    place(TOUR_ANCHORS.agentSubmit, true);
    const onFinish = vi.fn();
    const completionTour: TourDefinition = {
      id: "create-agent",
      version: 1,
      steps: CREATE_AGENT_TOUR.steps.filter((step) => ["commitments", "submit"].includes(step.key)),
    };

    expect(startTour(completionTour, { t, onFinish })).toBe(true);
    await vi.waitFor(() => expect(document.querySelector(".driver-popover-title")).not.toBeNull());
    stopTour("create-agent");
    expect(onFinish).not.toHaveBeenCalled();
  });

  it.each(["next", "direct"])("reaches the prompt demo only after Create via %s", async (path) => {
    place(TOUR_ANCHORS.navAgents, true);
    const modal = place(TOUR_ANCHORS.promptModal, true, "div");
    const submit = place(TOUR_ANCHORS.promptSubmit, true) as HTMLButtonElement;
    modal.appendChild(submit);
    const save = vi.fn(() => modal.remove());
    submit.addEventListener("click", save);
    const tour = {
      ...PROMPTS_TOUR,
      steps: PROMPTS_TOUR.steps.filter((step) => ["form", "submit", "goAgents"].includes(step.key)),
    };
    const waitForStep = (key: string) =>
      vi.waitFor(
        () =>
          expect(document.querySelector(".driver-popover-title")?.textContent).toBe(
            `rework.onboarding.prompts.${key}.title`,
          ),
        { timeout: 4_000 },
      );
    const clickTourButton = (key: string) =>
      document.querySelector<HTMLButtonElement>(`.driver-popover-${key}-btn`)!.click();

    try {
      expect(startTour(tour, { t, onFinish: vi.fn() })).toBe(true);
      await waitForStep("form");
      if (path === "next") {
        submit.disabled = true;
        clickTourButton("next");
        await waitForStep("submit");
        expect(save).not.toHaveBeenCalled();
        clickTourButton("prev");
        await waitForStep("form");
        submit.disabled = false;
        clickTourButton("next");
        await waitForStep("submit");
      }

      submit.click();
      await waitForStep("goAgents");
      expect(save).toHaveBeenCalledOnce();
    } finally {
      stopTour(tour.id);
    }
  });

  it.each(["selection", "next"])(
    "shows the example via %s and waits for sending and the complete answer",
    async (via) => {
      const composer = place(TOUR_ANCHORS.chatComposer, true, "div");
      const tour = {
        ...PROMPTS_TOUR,
        steps: PROMPTS_TOUR.steps.filter((step) =>
          ["typeSlash", "selectPrompt", "sendExample", "sendMessage", "waitAnswer", "answer"].includes(step.key),
        ),
      };
      const waitForTitle = (key: string) =>
        vi.waitFor(() => expect(document.querySelector(".driver-popover-title")?.textContent).toBe(key), {
          timeout: 4_000,
        });
      const onFinish = vi.fn();

      try {
        const onSuggestionsChange = vi.fn();
        expect(startTour(tour, { t, onFinish, onSuggestionsChange })).toBe(true);
        captureTourPrompt(tour.id)("proofreading-id");
        expect(isTourDemoPrompt("proofreading-id")).toBe(true);
        expect(isTourDemoPrompt("other-id")).toBe(false);
        await waitForTitle("rework.onboarding.prompts.typeSlash.title");
        const menu = place(TOUR_ANCHORS.chatCommandMenu, true, "div");
        composer.appendChild(menu);
        await waitForTitle("rework.onboarding.prompts.selectPrompt.title");
        if (via === "selection") {
          menu.remove();
          composer.appendChild(place(TOUR_ANCHORS.chatSelectedPrompt, true));
        } else {
          document.querySelector<HTMLButtonElement>(".driver-popover-next-btn")!.click();
        }
        await waitForTitle("rework.onboarding.prompts.sendExample.title");
        expect(onSuggestionsChange).toHaveBeenLastCalledWith(
          expect.objectContaining({
            items: [expect.objectContaining({ value: "rework.onboarding.prompts.sendExample.suggest.example.value" })],
          }),
        );

        const sendButton = place(TOUR_ANCHORS.chatSend, true);
        if (via === "next") {
          document.querySelector<HTMLButtonElement>(".driver-popover-next-btn")!.click();
          await waitForTitle("rework.onboarding.rag.sendMessage.title");
        }
        sendButton.remove();
        place(TOUR_ANCHORS.chatUserMessage, true);
        place(TOUR_ANCHORS.chatConversation, true, "div");
        await waitForTitle("rework.onboarding.rag.waitAnswer.title");
        expect(onFinish).not.toHaveBeenCalled();

        place(TOUR_ANCHORS.chatAnswer, true);
        await waitForTitle("rework.onboarding.prompts.answer.title");
        document.querySelector<HTMLButtonElement>(".driver-popover-next-btn")!.click();
        expect(onFinish).toHaveBeenCalledWith(true);
        expect(isTourDemoPrompt("proofreading-id")).toBe(false);
      } finally {
        stopTour(tour.id);
      }
    },
  );
});

describe("useTourBlocksSend", () => {
  it("holds sending back while a tour is on screen", () => {
    let activeNow = false;
    function Probe() {
      activeNow = useTourBlocksSend();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    expect(activeNow).toBe(false);

    const centred: TourDefinition = { id: "centred", version: 1, steps: [{ key: "only" }] };
    act(() => {
      startTour(centred, { t, onFinish: vi.fn() });
    });
    expect(activeNow).toBe(true);

    act(() => stopTour("centred"));
    expect(activeNow).toBe(false);

    // A step asking the user to send (the RAG question) lets the chat send.
    const ask: TourDefinition = { id: "ask", version: 1, steps: [{ key: "ask", allowSend: true }] };
    act(() => {
      startTour(ask, { t, onFinish: vi.fn() });
    });
    expect(activeNow).toBe(false);
    act(() => stopTour("ask"));
    expect(activeNow).toBe(false);

    function DemoProbe({ ready }: { ready: boolean }) {
      activeNow = useTourBlocksSend(ready);
      return null;
    }
    const demo: TourDefinition = { id: "demo", version: 1, steps: [{ key: "send", allowSend: "withDemoPrompt" }] };
    act(() => {
      root.render(createElement(DemoProbe, { ready: false }));
      startTour(demo, { t, onFinish: vi.fn() });
    });
    expect(activeNow).toBe(true);
    act(() => root.render(createElement(DemoProbe, { ready: true })));
    expect(activeNow).toBe(false);
    act(() => root.render(createElement(DemoProbe, { ready: false })));
    expect(activeNow).toBe(true);
    act(() => stopTour(demo.id));
    act(() => root.unmount());
  });
});
