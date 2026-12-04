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

// The only module that knows driver.js: tours stay plain data (tours.ts).
import { useEffect, useSyncExternalStore, type RefObject } from "react";
import {
  driver,
  type DriveStep,
  type Driver,
  type ElementMissingOpts,
  type HookOpts,
  type PopoverDOM,
  type WaitingForElementOpts,
} from "driver.js";
import "driver.js/dist/driver.css";
import "./onboardingTour.css";
import { TOUR_ANCHORS, tourAnchorSelector, type TourAnchor } from "./tourAnchors";
import type { TourDefinition, TourStep } from "./tours";
import type { TourSuggestionsContent } from "./TourSuggestions";

export type Translate = (key: string, options?: Record<string, string>) => string;

export interface TourTextOptions {
  t: Translate;
  /** Interpolation values shared by every step text (e.g. the site name). */
  values?: Record<string, string>;
  /** Resolves a Help Center page to an href; no link without it. */
  helpHref?: (page: string) => string;
}

let active: { tourId: string; driver: Driver; demoPromptId?: string } | null = null;
let sendAllowed: TourStep["allowSend"] = false;
const activeListeners = new Set<() => void>();
const ERROR_TOAST_SELECTOR = "[data-tour-error-toast]";

function subscribeToTour(listener: () => void): () => void {
  activeListeners.add(listener);
  return () => activeListeners.delete(listener);
}

function notify(): void {
  activeListeners.forEach((listener) => listener());
}

function setActive(next: { tourId: string; driver: Driver } | null): void {
  active = next;
  if (!next) sendAllowed = false;
  notify();
}

function setSendAllowed(next: TourStep["allowSend"]): void {
  if (sendAllowed === next) return;
  sendAllowed = next;
  notify();
}

/**
 * True while a tour (or its notice) is on screen and its current step does not ask the
 * user to send a message: the chat holds sending back so a turn never starts mid-tour.
 */
export function useTourBlocksSend(demoPromptReady = false): boolean {
  return useSyncExternalStore(
    subscribeToTour,
    () => active !== null && !(sendAllowed === true || (sendAllowed === "withDemoPrompt" && demoPromptReady)),
    () => false,
  );
}

export function useTourIsRunning(tourId: string): boolean {
  return useSyncExternalStore(
    subscribeToTour,
    () => isTourRunning(tourId),
    () => false,
  );
}

export function useTourLayoutRefresh(ref: RefObject<HTMLElement | null>): void {
  const running = useSyncExternalStore(
    subscribeToTour,
    () => active !== null,
    () => false,
  );
  useEffect(() => {
    const column = ref.current;
    if (!running || !column) return;
    // A push drawer can move a centered target without changing its size.
    const refresh = () => active?.driver.refresh();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(refresh);
    observer?.observe(column);
    const layout = column.parentElement;
    const onDrawerSettled = (event: TransitionEvent) => {
      if (
        event.propertyName === "width" &&
        event.target instanceof HTMLElement &&
        event.target.dataset.layout === "push"
      )
        refresh();
    };
    layout?.addEventListener("transitionend", onDrawerSettled);
    layout?.addEventListener("transitioncancel", onDrawerSettled);
    return () => {
      observer?.disconnect();
      layout?.removeEventListener("transitionend", onDrawerSettled);
      layout?.removeEventListener("transitioncancel", onDrawerSettled);
    };
  }, [ref, running]);
}

export function captureTourPrompt(tourId: string): (promptId: string) => void {
  const instance = active?.tourId === tourId ? active : null;
  return (promptId) => {
    if (instance && active === instance) instance.demoPromptId = promptId;
  };
}

export const isTourDemoPrompt = (promptId: string): boolean => active?.demoPromptId === promptId;

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function isVisible(element: Element): boolean {
  return element.getClientRects().length > 0;
}

// The last match: with one anchor per answer (the trace), the newest answer is the one to show.
function findAnchor(anchor: TourAnchor, root: ParentNode): Element | undefined {
  const matches = root.querySelectorAll(tourAnchorSelector(anchor));
  const element = matches[matches.length - 1];
  if (!element || !isVisible(element)) return undefined;
  if (anchor === TOUR_ANCHORS.chatAnswer && element.closest("[data-tour-chat-busy]")) return undefined;
  return element;
}

/** Whether the tour can play on the current page: it has no page, or its page anchor is on screen. */
export function isTourAvailable(tour: TourDefinition, root: ParentNode = document): boolean {
  return !tour.page || findAnchor(tour.page, root) !== undefined;
}

// How long a step waits for what the user's action opens (a dialog, its next screen).
const WAIT_FOR_ELEMENT_MS = 10_000;

const moveOnFrom = (instance: Driver, index: number | undefined) =>
  window.setTimeout(() => {
    if (instance.isActive() && instance.getActiveIndex() === index) instance.moveNext();
  }, 0);

const GONE_POLL_MS = 200;

interface StepData {
  anchor?: TourAnchor;
  section?: TourAnchor;
  /** Anchor whose disappearance moves the tour on (see moveOnWhenGone). */
  watched?: TourAnchor;
  /** The chat may send while this step is on screen. */
  allowSend?: TourStep["allowSend"];
  /** The step waits for the user to act (click, type, open something). */
  action: boolean;
  suggestions: TourSuggestionsContent["items"];
  details?: readonly { id: string; label: string; body: string }[];
}

/**
 * While a step waits for its target, the user may already be further along (they
 * clicked a dialog's own button, pressed Enter): jump to the first later step whose
 * target is on screen, looking no further than the next step that asks for an action.
 */
export function nextStepOnScreen(steps: readonly DriveStep[], from: number): number | undefined {
  for (let index = from + 1; index < steps.length; index += 1) {
    const { anchor, action } = (steps[index].data ?? {}) as Partial<StepData>;
    if (anchor && findAnchor(anchor, document)) return index;
    if (action) return undefined;
  }
  return undefined;
}

function catchUpFrom(steps: readonly DriveStep[]) {
  return (_target: Element | undefined, _step: DriveStep, opts: WaitingForElementOpts): void => {
    const timer = window.setInterval(() => {
      if (opts.signal.aborted) {
        window.clearInterval(timer);
        return;
      }
      const ahead = opts.index === undefined ? undefined : nextStepOnScreen(steps, opts.index);
      if (ahead !== undefined) {
        window.clearInterval(timer);
        opts.driver.moveTo(ahead);
      }
    }, GONE_POLL_MS);
    opts.signal.addEventListener("abort", () => window.clearInterval(timer));
  };
}

/** A sample file shipped under `public/tutorial/`, served next to the app. */
export function tutorialAssetHref(file: string): string {
  const base = ((import.meta.env?.BASE_URL as string | undefined) ?? "/").replace(/\/$/, "");
  return `${base}/tutorial/${file}`;
}

/** Moves the tour on once the user's action makes one of `anchors` appear (e.g. a folder opened). */
function moveOnWhenShown(shown: TourAnchor | TourAnchor[], nextBlockedBy?: TourAnchor) {
  const anchors = Array.isArray(shown) ? shown : [shown];
  return (_target: Element | undefined, _step: DriveStep, { driver: instance, index }: HookOpts): void => {
    let nextDisabled = Boolean(nextBlockedBy);
    const timer = window.setInterval(() => {
      if (!instance.isActive() || instance.getActiveIndex() !== index) {
        window.clearInterval(timer);
        return;
      }
      if (nextBlockedBy) {
        const disabled = Boolean(findAnchor(nextBlockedBy, document));
        if (nextDisabled !== disabled) {
          nextDisabled = disabled;
          instance.updatePopover({ disableButtons: disabled ? ["next"] : [] });
        }
      }
      if (anchors.some((anchor) => findAnchor(anchor, document))) {
        window.clearInterval(timer);
        instance.moveNext();
      }
    }, GONE_POLL_MS);
  };
}

function moveBackWhenShown(earlier: { anchor: TourAnchor; index: number }[]) {
  return (_target: Element | undefined, _step: DriveStep, { driver: instance, index }: HookOpts): void => {
    const timer = window.setInterval(() => {
      if (!instance.isActive() || instance.getActiveIndex() !== index) {
        window.clearInterval(timer);
        return;
      }
      const destination = earlier.find(({ anchor }) => findAnchor(anchor, document));
      if (destination) {
        window.clearInterval(timer);
        instance.moveTo(destination.index);
      }
    }, GONE_POLL_MS);
  };
}

/**
 * Moves the tour on as soon as nothing on screen carries `anchor` any more. Checked by
 * anchor, not by node: a re-render that swaps the node must not end the step.
 */
// A page settling (a conversation loading) hides a target for an instant: only a
// target gone for this long counts as closed by the user.
const GONE_FOR_POLLS = 3;

function moveOnWhenGone(anchor: TourAnchor, steps: readonly DriveStep[]) {
  return (_target: Element | undefined, _step: DriveStep, { driver: instance, index }: HookOpts): void => {
    let goneFor = 0;
    const timer = window.setInterval(() => {
      if (!instance.isActive() || instance.getActiveIndex() !== index) {
        window.clearInterval(timer);
        return;
      }
      goneFor = findAnchor(anchor, document) ? 0 : goneFor + 1;
      if (goneFor >= GONE_FOR_POLLS) {
        window.clearInterval(timer);
        const ahead = index === undefined ? undefined : explanationOnScreen(steps, index);
        if (ahead === undefined) instance.moveNext();
        else instance.moveTo(ahead);
      }
    }, GONE_POLL_MS);
  };
}

/**
 * After a target went away because the user acted on their own (clicked a tab, a
 * dialog's button), the first explanation already on screen, past at most one action
 * step - the one they just did. None: the tour simply moves on and catches up.
 */
export function explanationOnScreen(steps: readonly DriveStep[], from: number): number | undefined {
  let actionsPassed = 0;
  for (let index = from + 1; index < steps.length; index += 1) {
    const { anchor, action } = (steps[index].data ?? {}) as Partial<StepData>;
    if (action) {
      actionsPassed += 1;
      if (actionsPassed > 1) return undefined;
      continue;
    }
    if (anchor && findAnchor(anchor, document)) return index;
  }
  return undefined;
}

function watcherOf(step: DriveStep, steps: readonly DriveStep[]): Pick<DriveStep, "onHighlighted"> {
  const { watched } = (step.data ?? {}) as Partial<StepData>;
  return watched ? { onHighlighted: moveOnWhenGone(watched, steps) } : {};
}

/** Resolve delayed targets when the step is reached, keeping the newest visible match. */
function targetOf(step: TourStep, lazy: boolean, element: Element | undefined): DriveStep["element"] {
  const anchor = step.anchor;
  if (!anchor) return undefined;
  if (step.waitFor || lazy)
    return () =>
      (step.onlyWhenShown && !findAnchor(step.onlyWhenShown, document)
        ? undefined
        : findAnchor(anchor, document)) as Element;
  return element;
}

// What makes a step move on by itself: a click on its target, or the expected text typed in it.
function advanceOn(step: TourStep): DriveStep["advanceOn"] {
  if (step.typeToContinue) {
    const expected = step.typeToContinue;
    return {
      event: "input",
      when: (target) =>
        ((target.querySelector("textarea") as HTMLTextAreaElement | null)?.value ?? target.textContent ?? "").includes(
          expected,
        ),
    };
  }
  return step.clickToContinue ? "click" : undefined;
}

function chatStageOf(element: Element | undefined): HTMLElement | null {
  return element?.closest<HTMLElement>("[data-tour-chat-stage]") ?? null;
}

function positionChatWait({ wrapper }: PopoverDOM, { driver: instance }: HookOpts): void {
  const thread = instance.getActiveElement();
  const stage = chatStageOf(thread);
  if (!thread || !stage) return;

  const gap = 12;
  const { left, right } = thread.getBoundingClientRect();
  const stageRect = stage.getBoundingClientRect();
  wrapper.style.maxWidth = `${Math.max(0, stageRect.width - 2 * gap)}px`;
  const { width, height } = wrapper.getBoundingClientRect();
  const leftSlot = left - width - gap;
  const rightSlot = right + gap;
  const fitsLeft = leftSlot >= stageRect.left + gap;
  const fitsRight = rightSlot + width <= stageRect.right - gap;
  const docked = !fitsLeft && !fitsRight;
  const cardLeft = fitsLeft ? leftSlot : fitsRight ? rightSlot : stageRect.right - width - gap;
  wrapper.classList.toggle("fred-tour-chat-wait-docked", docked);
  if (docked) stage.style.setProperty("--chat-tour-wait-space", `${Math.ceil(height + 2 * gap)}px`);

  Object.assign(wrapper.style, {
    left: `${cardLeft}px`,
    top: `${stageRect.top + gap}px`,
    right: "auto",
    bottom: "auto",
  });
}

/**
 * Steps whose anchor is absent or hidden are dropped, so a tour never points at nothing.
 * `waitFor` and `lazy` steps are resolved when reached; waiting ones are dropped too when
 * the click they wait on cannot happen (that click's step was dropped).
 */
export function buildTourSteps(
  tour: TourDefinition,
  { t, values, helpHref }: TourTextOptions,
  root: ParentNode = document,
): DriveStep[] {
  let clickUnavailable = false;
  // Once the user has acted, the page re-renders (a skill inserted, a dialog opened):
  // later targets are looked up when their step comes, never from the start-time page.
  let userActed = false;
  const onScreen = (anchor: TourAnchor) => findAnchor(anchor, root) !== undefined;
  const steps = tour.steps.flatMap((step): DriveStep[] => {
    if (step.when && !step.when(onScreen)) return [];
    // Present now but maybe re-rendered by then: kept (so the step count is right) and
    // looked up again when reached. An explicit `lazy` step may not exist yet at all.
    const lookUpLater = userActed && !step.waitFor && !step.lazy;
    if (lookUpLater && step.anchor && !findAnchor(step.anchor, root)) return [];
    const lazy = Boolean(step.lazy || lookUpLater);
    const deferred = step.waitFor || lazy;
    if (step.clickToContinue || step.typeToContinue || step.nextClick) userActed = true;
    if (!step.waitFor) clickUnavailable = false;
    if (step.waitFor && clickUnavailable) return [];
    const element = step.anchor && !deferred ? findAnchor(step.anchor, root) : undefined;
    if (step.anchor && !deferred && !element) {
      if (step.clickToContinue) clickUnavailable = true;
      return [];
    }
    const base = `rework.onboarding.${step.textFrom ?? tour.id}.${step.key}`;
    let description = escapeHtml(t(step.bodyKey ?? `${base}.body`, values));
    if (step.helpPage && helpHref) {
      const href = escapeHtml(helpHref(step.helpPage));
      description += `<a class="fred-tour-help" href="${href}" target="_blank">${escapeHtml(t("rework.onboarding.learnMore"))}</a>`;
    }
    const suggestions = (step.suggestions ?? []).map((field) => ({
      field,
      label: t(`${base}.suggest.${field}.label`, values),
      value: t(`${base}.suggest.${field}.value`, values),
    }));
    if (suggestions.length) description += "<div data-tour-suggestions></div>";
    const details = step.details?.map(({ id, labelKey, bodyKey }) => ({
      id,
      label: t(labelKey, values),
      body: t(bodyKey, values),
    }));
    if (details?.length) description += '<dl class="fred-tour-details"></dl>';
    if (step.download) {
      const href = escapeHtml(tutorialAssetHref(step.download));
      description += `<a class="fred-tour-download" href="${href}" download>${escapeHtml(t("rework.onboarding.download"))}</a>`;
    }
    const waitsForUser = Boolean(
      step.clickToContinue || step.typeToContinue || step.continueWhenShown || step.continueWhenGone,
    );
    const popover = {
      title: escapeHtml(t(step.titleKey ?? `${base}.title`, values)),
      description,
      side: step.side,
      align: "start" as const,
      ...(step.waitBesideChat
        ? {
            popoverClass: "fred-tour fred-tour-chat-wait",
            onPopoverPositioned: positionChatWait,
            showProgress: false,
          }
        : {}),
      // A step the user moves on by acting has nothing but the close cross; going back
      // from a waiting step would point at what the opened dialog now covers.
      ...(step.nextClick
        ? {
            showButtons: step.showPrevious
              ? ["previous" as const, "next" as const, "close" as const]
              : ["next" as const, "close" as const],
            ...(step.nextBlockedBy ? { disableButtons: ["next" as const] } : {}),
            doneBtnText: t("rework.onboarding.next"),
            onNextClick: (_element: Element | undefined, _step: DriveStep, { driver: instance }: HookOpts) => {
              if (step.nextBlockedBy && findAnchor(step.nextBlockedBy, document)) return;
              if (
                !Array.isArray(step.nextClick) &&
                step.continueWhenShown &&
                [step.continueWhenShown].flat().some((anchor) => findAnchor(anchor, document))
              ) {
                instance.moveNext();
                return;
              }
              const anchors = [step.nextClick].flat();
              const targets = anchors
                .map((anchor) => findAnchor(anchor, document))
                .filter((element): element is HTMLElement => element instanceof HTMLElement);
              const selectedIndex = targets.findIndex((element) => element.getAttribute("aria-checked") === "true");
              const target = targets[selectedIndex + 1];
              if (!target || target.matches(":disabled")) {
                instance.nudge(t("rework.onboarding.nextUnavailable"));
                return;
              }
              target.click();
            },
          }
        : step.showNext && step.continueWhenShown
          ? {
              showButtons: step.showPrevious
                ? ["previous" as const, "next" as const, "close" as const]
                : ["next" as const, "close" as const],
              onNextClick: (_element: Element | undefined, _step: DriveStep, { driver: instance }: HookOpts) => {
                const anchors = [step.continueWhenShown].flat();
                if (step.showNext === true && !anchors.some((anchor) => findAnchor(anchor, document))) {
                  instance.nudge(t(`${base}.nextUnavailable`));
                  return;
                }
                instance.moveNext();
              },
            }
          : waitsForUser
            ? { showButtons: step.showPrevious ? ["previous" as const, "close" as const] : ["close" as const] }
            : step.waitFor
              ? { showButtons: ["next" as const, "close" as const] }
              : {}),
    };
    // A waiting target that never shows up is skipped once the wait is over; a clicked
    // target that goes away (dialog closed by Enter, page changed) means the action
    // happened another way. Either way, move on instead of hanging.
    const onElementMissing = (_target: Element | undefined, _step: DriveStep, opts: ElementMissingOpts) => {
      if (opts.cause === "timeout" || waitsForUser) moveOnFrom(opts.driver, opts.index);
    };
    // driver.js does not notice every removal (a menu closed by Enter), so the steps
    // whose target the user's action closes watch it themselves.
    // Any target that goes away moves the tour on: a dialog closed by its own button or
    // by Enter, a form submitted, a page left. The user did the step another way.
    const watchedAnchor = step.continueWhenShown ? undefined : step.anchor;
    return [
      {
        element: targetOf(step, lazy, element),
        ...(step.waitFor ? { waitForElement: WAIT_FOR_ELEMENT_MS } : {}),
        ...(lazy ? { skipMissingElement: true } : {}),
        advanceOn: advanceOn(step),
        ...(step.allowedAnchors
          ? { allowedElements: [ERROR_TOAST_SELECTOR, ...step.allowedAnchors.map(tourAnchorSelector)] }
          : {}),
        ...(step.lookOnly ? { disableActiveInteraction: "clicks" as const } : {}),
        // The composer is always on screen: scrolling to it would only shift the chat.
        ...(step.keepFocus ? { focus: "none" as const, scrollIntoView: false } : {}),
        ...(step.focusAnchor ? { focus: "element" as const } : {}),
        onElementMissing,
        ...(step.waitBesideChat
          ? {
              onDeselected: (target: Element | undefined) => {
                chatStageOf(target)?.style.removeProperty("--chat-tour-wait-space");
              },
            }
          : {}),
        ...(step.continueWhenShown
          ? { onHighlighted: moveOnWhenShown(step.continueWhenShown, step.nextBlockedBy) }
          : {}),
        popover,
        data: {
          anchor: step.anchor,
          section: step.section,
          action: waitsForUser,
          watched: watchedAnchor,
          allowSend: step.allowSend,
          suggestions,
          details,
        } satisfies StepData,
      },
    ];
  });
  const sections = steps.flatMap((step, index) => {
    const anchor = (step.data as StepData).section;
    return anchor ? [{ anchor, index }] : [];
  });
  return steps.map((step, index) => {
    const forward = step.onHighlighted;
    const gone = watcherOf(step, steps).onHighlighted;
    const currentSection = (step.data as StepData).section;
    const earlier = currentSection
      ? sections.filter((section) => section.index < index && section.anchor !== currentSection)
      : [];
    const back = earlier.length ? moveBackWhenShown(earlier) : undefined;
    // The opening spotlight is already a visual cue for this automatic focus.
    const focusWithoutRing = tour.focusTarget && index === 0 && step.focus !== "none";
    return {
      ...step,
      ...(step.waitForElement ? { onWaitingForElement: catchUpFrom(steps) } : {}),
      ...(focusWithoutRing ? { focus: "none" as const } : {}),
      ...(focusWithoutRing || forward || gone || back
        ? {
            onHighlighted: (...args: Parameters<NonNullable<DriveStep["onHighlighted"]>>) => {
              const [target] = args;
              if (focusWithoutRing && target instanceof HTMLElement) {
                target.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
              }
              forward?.(...args);
              gone?.(...args);
              back?.(...args);
            },
          }
        : {}),
      // The last step's button says "Done"; every other one says "Next", whatever driver.js
      // guesses from targets that are not on screen yet.
      ...(index === steps.length - 1 || !step.popover
        ? {}
        : { popover: { ...step.popover, doneBtnText: t("rework.onboarding.next") } }),
    };
  });
}

/**
 * Starts a tour. `onFinish` runs when the user completes (`true`) or skips (`false`) it,
 * never when it is interrupted. Only the close button or Escape skips: the dimmed page
 * ignores clicks, so a stray click cannot lose the tutorial.
 */
export function startTour(
  tour: TourDefinition,
  options: TourTextOptions & {
    onFinish: (completed: boolean) => void;
    onSuggestionsChange?: (content: TourSuggestionsContent | null) => void;
  },
): boolean {
  const steps = buildTourSteps(tour, options);
  if (steps.length === 0) return false;
  active?.driver.destroy();
  const { t, onSuggestionsChange } = options;
  const instance = driver({
    steps,
    showProgress: !tour.hideProgress && steps.length > 1,
    ...(tour.focusTarget ? { focus: "element" } : {}),
    progressText: "{{current}} / {{total}}",
    nextBtnText: t("rework.onboarding.next"),
    prevBtnText: t("rework.onboarding.previous"),
    doneBtnText: t(tour.doneKey ?? "rework.onboarding.done"),
    closeBtnLabel: t(tour.group === "starter" ? "rework.onboarding.skip" : "rework.onboarding.close"),
    popoverClass: "fred-tour",
    // Scroll only what is off screen: centring would also slide containers whose
    // scroll is hidden (the chat shifted sideways under its command menu).
    scrollIntoView: { block: "nearest", inline: "nearest" },
    stagePadding: 6,
    stageRadius: 8,
    overlayClickBehavior: "none",
    allowedElements: ERROR_TOAST_SELECTOR,
    onPopoverRender: ({ description, wrapper }: PopoverDOM, { index }) => {
      const step = index === undefined ? undefined : steps[index];
      const data = step?.data as StepData | undefined;
      const list = description.querySelector("dl.fred-tour-details");
      if (list && data?.details) {
        const anchor = instance.getActiveElement();
        const owners = anchor?.hasAttribute("data-tour-details")
          ? [anchor]
          : Array.from(anchor?.querySelectorAll("[data-tour-details]") ?? []);
        const ids = new Set(owners.flatMap((owner) => owner.getAttribute("data-tour-details")?.split(" ") ?? []));
        for (const { id, label, body } of data.details) {
          if (!ids.has(id)) continue;
          const term = document.createElement("dt");
          term.textContent = label;
          const definition = document.createElement("dd");
          definition.textContent = body;
          list.append(term, definition);
        }
        if (list.childElementCount) description.tabIndex = 0;
      }
      const items = data?.suggestions;
      const target = description.querySelector<HTMLElement>("[data-tour-suggestions]");
      onSuggestionsChange?.(
        items?.length && target
          ? {
              target,
              tooltipRoot: wrapper,
              items,
              refresh: instance.refresh,
            }
          : null,
      );
    },
    onHighlightStarted: (_element, step) => setSendAllowed((step.data as StepData | undefined)?.allowSend),
    onDestroyed: (_element, _step, { reason }) => {
      if (active?.driver === instance) {
        setActive(null);
        onSuggestionsChange?.(null);
      }
      if (reason !== "api" && reason !== "replaced") options.onFinish(reason === "done");
    },
  });
  setActive({ tourId: tour.id, driver: instance });
  instance.drive();
  return true;
}

/** A single centred popover (no spotlight), e.g. to say where a picked tour will start. */
export function showNotice(title: string, body: string, buttonLabel: string): void {
  active?.driver.destroy();
  const instance = driver({
    steps: [{ popover: { title: escapeHtml(title), description: escapeHtml(body) } }],
    popoverClass: "fred-tour",
    showButtons: ["next", "close"],
    doneBtnText: buttonLabel,
    allowedElements: ERROR_TOAST_SELECTOR,
    onDestroyed: () => {
      if (active?.driver === instance) setActive(null);
    },
  });
  setActive({ tourId: "notice", driver: instance });
  instance.drive();
}

export const isTourRunning = (tourId: string): boolean => active?.tourId === tourId;

/** Interrupts a running tour (page left, tour no longer due) without marking it done. */
export function stopTour(tourId: string): void {
  if (active?.tourId === tourId) active.driver.destroy();
}
