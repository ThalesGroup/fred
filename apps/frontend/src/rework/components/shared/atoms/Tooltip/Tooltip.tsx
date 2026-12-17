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

import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type Ref,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { viewportHeight, viewportWidth } from "../../utils/viewport.ts";
import { uiPortalRoot } from "../../utils/Portal.tsx";
import styles from "./Tooltip.module.scss";

export interface TooltipProps {
  text?: string;
  portalRoot?: HTMLElement;
  /**
   * Let the pointer travel INTO the panel and act on it — select the text,
   * click a button inside. A plain tooltip is inert (`pointer-events: none`)
   * and vanishes the moment the pointer leaves the trigger, so anything the
   * user needs to read closely, copy, or click has to opt in here.
   *
   * Costs: the panel keeps the tooltip open while hovered, and closing is
   * delayed just long enough to cross the gap between the two. Off by default —
   * a one-line hint should not linger or swallow clicks.
   */
  interactive?: boolean;
  /** More than `text` can carry. A string is a hint that wraps within a
   *  readable width, keeping the panel's own padding; any other node is a
   *  panel owning its layout, and the padding is left to it. Either way the
   *  tooltip sizes to its content instead of forcing a single nowrap line.
   *  Takes precedence over `text` when both are set. */
  content?: ReactNode;
  /**
   * Where the panel sits relative to the trigger.
   * - `"top"` (default): above the trigger, flipping below when there's no room.
   * - `"left"`: to the left of the trigger, vertically centred on it, flipping
   *   right when there's no room. Suited to a trigger hugging the viewport's
   *   right edge (e.g. a right-rail icon button).
   * - `"right"`: the mirror image — to the right, vertically centred, flipping
   *   left when there's no room. For a trigger against the left edge (e.g. the
   *   conversation outline rail).
   */
  placement?: "top" | "left" | "right";
  /** Distance between trigger and panel. Defaults to `TOOLTIP_GAP_PX`; raise it
   *  for a panel that reads as its own card rather than a hint attached to the
   *  trigger. */
  gapPx?: number;
  /** Wait this long on hover before showing: for a tooltip over text being read,
   *  which should not pop up as the pointer merely passes. Keyboard focus shows
   *  it at once. */
  openDelayMs?: number;
  /** Stretch the trigger wrapper to its parent's width (e.g. a whole menu row). */
  fill?: boolean;
  /** Attach directly to one element, preserving its layout and ref. */
  asChild?: boolean;
  /** Trigger owned by an embedded editor; React owns only the tooltip panel. */
  target?: HTMLElement;
  children?: ReactNode;
}

// Matches --spacing-2xs (styles/spacings.css) — the gap CSS previously gave
// the tooltip for free via `margin-bottom`. A portaled tooltip is positioned
// in raw viewport pixels instead, so the same value has to be restated here.
const TOOLTIP_GAP_PX = 4;
// Long enough to cross the gap between trigger and panel without the panel
// vanishing under the pointer, short enough not to feel sticky.
const INTERACTIVE_CLOSE_DELAY_MS = 150;
// Minimum breathing room from the viewport edge when clamping/flipping.
const VIEWPORT_MARGIN_PX = 4;
// A text hint wraps at this width: a sentence running the whole screen reads no
// better than a truncated one. Set inline, where it cannot be overridden.
const PROSE_MAX_WIDTH_PX = 250;

interface TriggerRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

// Shared across every Tooltip instance instead of per-instance state: focus
// modality (keyboard vs. pointer) is a single global fact about the current
// interaction, not something each tooltip needs its own listener pair for.
// `:focus-visible` can't be used here — it's a browser-internal heuristic
// that a synthetically dispatched FocusEvent doesn't carry, so it isn't
// exercised the same way a real Tab keypress is (and isn't testable via
// jsdom/happy-dom at all). Tracking the last keydown-vs-pointerdown directly
// mirrors what `:focus-visible` itself approximates.
let lastFocusWasKeyboard = false;

function trackFocusModality() {
  document.addEventListener("keydown", () => (lastFocusWasKeyboard = true), true);
  document.addEventListener("mousedown", () => (lastFocusWasKeyboard = false), true);
  document.addEventListener("pointerdown", () => (lastFocusWasKeyboard = false), true);
}

if (typeof document !== "undefined") trackFocusModality();

export const Tooltip = ({
  text,
  portalRoot,
  content,
  children,
  interactive = false,
  placement = "top",
  gapPx = TOOLTIP_GAP_PX,
  openDelayMs,
  fill = false,
  asChild = false,
  target,
}: TooltipProps) => {
  const tooltipId = useId();
  const wrapperRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  // Hover and keyboard-focus are tracked independently, OR'd into `visible` —
  // not collapsed into one boolean — because either can outlast the other:
  // clicking a trigger while hovering it, then moving the mouse away, must
  // not hide the tooltip while focus remains (and symmetrically for blur
  // while still hovered). The old CSS `:hover, :has(:focus-visible)` gave
  // this OR semantics for free; a single show/hide toggle driven by either
  // leave event loses it.
  const [isHovering, setIsHovering] = useState(false);
  const [isKeyboardFocused, setIsKeyboardFocused] = useState(false);
  const enabled = Boolean(content ?? text);
  const visible = enabled && (isHovering || isKeyboardFocused);
  const [triggerRect, setTriggerRect] = useState<TriggerRect | null>(null);
  const [contentStyle, setContentStyle] = useState<CSSProperties | undefined>(undefined);

  // Rendered via a portal onto document.body: any table/panel this trigger
  // sits in clips its own overflow (scroll containers, `overflow: hidden`
  // cards, …), and the tooltip pops *above* the trigger by design — for a
  // trigger near the top of such a container there's no room left inside it,
  // so an in-place tooltip gets silently clipped to an unreadable sliver.
  // Escaping to body and positioning from the trigger's own viewport rect
  // sidesteps every ancestor's overflow instead of special-casing each one.
  const updateTriggerRect = useCallback(() => {
    const el = target ?? wrapperRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setTriggerRect({ top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width });
  }, [target]);

  // Interactive panels close on a short delay so the pointer can cross the gap
  // between the trigger and the panel without the panel disappearing under it.
  // `clearTimeout(undefined)` is a documented no-op, so no null guard is needed.
  const hideTimer = useRef<number | undefined>(undefined);
  const showTimer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      window.clearTimeout(hideTimer.current);
      window.clearTimeout(showTimer.current);
    },
    [],
  );
  const handleMouseEnter = useCallback(() => {
    window.clearTimeout(hideTimer.current);
    window.clearTimeout(showTimer.current);
    if (openDelayMs) showTimer.current = window.setTimeout(() => setIsHovering(true), openDelayMs);
    else setIsHovering(true);
  }, [openDelayMs]);
  const handleMouseLeave = useCallback(() => {
    window.clearTimeout(showTimer.current);
    if (!interactive) {
      setIsHovering(false);
      return;
    }
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setIsHovering(false), INTERACTIVE_CLOSE_DELAY_MS);
  }, [interactive]);
  // A plain `onFocus` also fires for the lingering focus a mouse click leaves
  // behind on the trigger (e.g. clicking the preview/more icon buttons), which
  // would pop the tooltip open and pin it there until something else steals
  // focus. Gating on keyboard modality restricts this to real Tab navigation,
  // matching the hover trigger's intent.
  const handleFocus = useCallback(() => {
    if (lastFocusWasKeyboard) setIsKeyboardFocused(true);
  }, []);
  const handleBlur = useCallback(() => setIsKeyboardFocused(false), []);

  // Native listeners also cover disabled controls and editor-owned triggers.
  // Rebind after each commit so a replaced/ref-forwarded trigger is never stale.
  useLayoutEffect(() => {
    const trigger = target ?? (asChild ? wrapperRef.current : null);
    if (!trigger || !enabled) return;
    const enter = (event: MouseEvent) => {
      if (!(event.relatedTarget instanceof Node) || !trigger.contains(event.relatedTarget)) handleMouseEnter();
    };
    const leave = (event: MouseEvent) => {
      if (!(event.relatedTarget instanceof Node) || !trigger.contains(event.relatedTarget)) handleMouseLeave();
    };
    trigger.setAttribute(
      "aria-describedby",
      [...new Set([...(trigger.getAttribute("aria-describedby") ?? "").split(" "), tooltipId])]
        .filter(Boolean)
        .join(" "),
    );
    trigger.addEventListener("mouseover", enter);
    trigger.addEventListener("mouseout", leave);
    trigger.addEventListener("focusin", handleFocus);
    trigger.addEventListener("focusout", handleBlur);
    return () => {
      trigger.removeEventListener("mouseover", enter);
      trigger.removeEventListener("mouseout", leave);
      trigger.removeEventListener("focusin", handleFocus);
      trigger.removeEventListener("focusout", handleBlur);
      const remaining = (trigger.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .filter((id) => id !== tooltipId)
        .join(" ");
      if (remaining) trigger.setAttribute("aria-describedby", remaining);
      else trigger.removeAttribute("aria-describedby");
    };
  });

  type TriggerProps = HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> };
  const element = isValidElement<TriggerProps>(children) ? children : undefined;
  const childRef = element?.props.ref;
  const setTriggerRef = useCallback(
    (node: HTMLElement | null) => {
      wrapperRef.current = node;
      const cleanup = typeof childRef === "function" ? childRef(node) : undefined;
      if (childRef && typeof childRef !== "function") childRef.current = node;
      return () => {
        wrapperRef.current = null;
        if (typeof cleanup === "function") cleanup();
        else if (typeof childRef === "function") childRef(null);
        else if (childRef) childRef.current = null;
      };
    },
    [childRef],
  );

  useEffect(() => {
    if (visible) {
      updateTriggerRect();
    } else {
      setTriggerRect(null);
      setContentStyle(undefined);
    }
  }, [visible, updateTriggerRect]);

  useEffect(() => {
    if (!visible) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // An open Select owns the first Escape, including when nested in a Dialog.
      if (
        document.activeElement instanceof Element &&
        document.activeElement.matches('[aria-haspopup="listbox"][aria-expanded="true"]')
      )
        return;
      event.stopPropagation();
      setIsHovering(false);
      setIsKeyboardFocused(false);
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [visible]);

  // Leaving the window does not produce a mouseleave: alt-tab away while
  // hovering a trigger and the pointer is simply gone, with `isHovering` stuck
  // true. The tooltip is then still open on return, and — since its own leave
  // event will never arrive — stays open alongside the next one hovered. Common
  // enough on a rail of many triggers that two panels sit on screen at once.
  useEffect(() => {
    if (!visible) return;
    const close = () => {
      window.clearTimeout(hideTimer.current);
      setIsHovering(false);
    };
    const onVisibilityChange = () => {
      if (document.hidden) close();
    };
    window.addEventListener("blur", close);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("blur", close);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [visible]);

  // A visible tooltip tracks the trigger's position through scroll/resize —
  // without this, scrolling the table while hovering leaves it stranded.
  useEffect(() => {
    if (!triggerRect) return;
    const onMove = () => updateTriggerRect();
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [triggerRect, updateTriggerRect]);

  // Runs after the portaled content is in the DOM but before paint, so its
  // real rendered size can be used to keep it inside the viewport instead of
  // always assuming there's room above and centered on the trigger — a
  // trigger near the top/left/right edge would otherwise push the tooltip
  // off-screen instead of merely escaping the ancestor's clipping (the bug
  // this component exists to fix).
  useLayoutEffect(() => {
    if (!triggerRect) {
      setContentStyle(undefined);
      return;
    }
    const el = contentRef.current;
    if (!el) return;
    // Cap BEFORE measuring how it lands: clamping `top` alone cannot save a
    // panel that is simply taller than the screen — it would still spill past
    // whichever edge it was pushed toward. With a cap the panel scrolls
    // internally instead, and the clamp below then always has a size it can
    // actually fit. Applied to every tooltip, not just rich ones: a long
    // one-line hint on a short window has the same problem.
    const availableHeight = viewportHeight() - 2 * VIEWPORT_MARGIN_PX;
    const availableWidth = viewportWidth() - 2 * VIEWPORT_MARGIN_PX;
    // Wrapping text takes its height from its width limit and the room where it
    // sits: measure under the limit it will render with, from the same corner.
    const maxWidth = typeof content === "string" ? Math.min(PROSE_MAX_WIDTH_PX, availableWidth) : availableWidth;
    const placed = { top: el.style.top, left: el.style.left, maxWidth: el.style.maxWidth };
    Object.assign(el.style, { top: "0px", left: "0px", maxWidth: `${maxWidth}px` });
    const { width: rawWidth, height: rawHeight } = el.getBoundingClientRect();
    Object.assign(el.style, placed);
    const height = Math.min(rawHeight, availableHeight);
    const width = Math.min(rawWidth, availableWidth);

    // Both coordinates are the panel's real top/left edge — never anchored by a
    // bottom/right edge via a negative translate. That translate is what let a
    // stale measurement push the panel off-screen: it makes `top` the bottom
    // edge, so a height measured smaller than what finally renders grows the
    // panel past the window edge with its first lines unreachable. Anchoring the
    // top edge instead makes the guarantee structural — `top` is clamped to at
    // least the margin and `maxHeight` caps the panel to the viewport, so the
    // bottom edge cannot escape however wrong the measurement was.
    let top: number;
    let left: number;
    if (placement === "left" || placement === "right") {
      // Beside the trigger on the preferred side, flipping to the other only
      // when it wouldn't fit (a trigger hugging that edge of the viewport).
      const beforeTrigger = triggerRect.left - gapPx - width;
      const afterTrigger = triggerRect.left + triggerRect.width + gapPx;
      const desiredLeft =
        placement === "left"
          ? triggerRect.left - width - gapPx >= VIEWPORT_MARGIN_PX
            ? beforeTrigger
            : afterTrigger
          : afterTrigger + width <= viewportWidth() - VIEWPORT_MARGIN_PX
            ? afterTrigger
            : beforeTrigger;
      left = Math.max(VIEWPORT_MARGIN_PX, Math.min(desiredLeft, viewportWidth() - VIEWPORT_MARGIN_PX - width));
      // Vertically centred on the trigger.
      const center = (triggerRect.top + triggerRect.bottom) / 2;
      const desiredTop = center - height / 2;
      top = Math.max(VIEWPORT_MARGIN_PX, Math.min(desiredTop, viewportHeight() - VIEWPORT_MARGIN_PX - height));
    } else {
      const fitsAbove = triggerRect.top - height - gapPx >= VIEWPORT_MARGIN_PX;
      const desiredTop = fitsAbove ? triggerRect.top - gapPx - height : triggerRect.bottom + gapPx;
      top = Math.max(VIEWPORT_MARGIN_PX, Math.min(desiredTop, viewportHeight() - VIEWPORT_MARGIN_PX - height));

      // Centred on the trigger, then shifted only as far as the viewport
      // demands. No centring transform: `left` stays the panel's own left edge,
      // so the clamp below is the single thing deciding where it lands.
      const center = triggerRect.left + triggerRect.width / 2;
      const desiredLeft = center - width / 2;
      left = Math.max(VIEWPORT_MARGIN_PX, Math.min(desiredLeft, viewportWidth() - VIEWPORT_MARGIN_PX - width));
    }

    setContentStyle({
      top,
      left,
      maxHeight: availableHeight,
      maxWidth,
      overflow: "auto",
    });
  }, [triggerRect, placement, gapPx, content, text]);

  const child =
    element && enabled
      ? cloneElement(element, {
          "aria-describedby": [element.props["aria-describedby"], tooltipId].filter(Boolean).join(" "),
          ...(asChild ? { ref: setTriggerRef } : {}),
        })
      : children;

  const contentClasses = [styles["tooltip-content"]];
  // A string is a hint that needs to wrap, not a panel bringing its own
  // layout: it keeps the standard padding rather than having to restate it.
  if (content)
    contentClasses.push(styles[typeof content === "string" ? "tooltip-content-prose" : "tooltip-content-rich"]);
  if (interactive) contentClasses.push(styles["tooltip-content-interactive"]);

  const panel =
    triggerRect &&
    visible &&
    createPortal(
      <span
        ref={contentRef}
        id={tooltipId}
        className={contentClasses.join(" ")}
        role="tooltip"
        style={contentStyle}
        onMouseEnter={interactive ? handleMouseEnter : undefined}
        onMouseLeave={interactive ? handleMouseLeave : undefined}
      >
        {content ?? text}
      </span>,
      portalRoot ?? uiPortalRoot(target ?? wrapperRef.current),
    );
  if (target) return panel;
  if (asChild)
    return (
      <>
        {child}
        {panel}
      </>
    );
  return (
    <span
      ref={wrapperRef}
      className={styles["tooltip-wrapper"]}
      data-fill={fill || undefined}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      {child}
      {panel}
    </span>
  );
};
