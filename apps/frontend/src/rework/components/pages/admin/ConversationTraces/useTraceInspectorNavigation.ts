// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { type RefObject, useEffect } from "react";

const arrows = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as const;
const selectedTab = '[data-trace-technical-tabs] [aria-pressed="true"]';

function isArrow(key: string): key is keyof typeof arrows {
  return Object.prototype.hasOwnProperty.call(arrows, key);
}

function activeModal() {
  return document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]');
}

function isEditing(target: HTMLElement) {
  return target.closest('input:not([type="range"]), textarea, select, [contenteditable="true"], [role="combobox"]');
}

function navigateData(event: KeyboardEvent, target: HTMLElement, panel: HTMLElement) {
  if (!isArrow(event.key) || target.closest('[role="slider"], input[type="range"]')) return;
  const direction = arrows[event.key];
  const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
  const codeSelector = '[data-trace-navigation="code"]';
  const focusedCode = target.closest<HTMLElement>(codeSelector);
  const canScroll = (node: HTMLElement) =>
    horizontal ? node.scrollWidth > node.clientWidth : node.scrollHeight > node.clientHeight;
  const graph = panel.querySelector<HTMLElement>('[data-trace-navigation="sse"], [data-trace-navigation="timing"]');
  const code = focusedCode ?? (!graph && [...panel.querySelectorAll<HTMLElement>(codeSelector)].find(canScroll));
  if (code && canScroll(code)) {
    event.preventDefault();
    code.scrollBy(horizontal ? { left: 40 * direction } : { top: 32 * direction });
    return;
  }

  if (!graph || graph.contains(target)) return;
  const handled = !graph.dispatchEvent(
    new KeyboardEvent("keydown", { key: event.key, bubbles: true, cancelable: true }),
  );
  if (handled) event.preventDefault();
}

export function useTraceInspectorNavigation(root: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let pending: { key: string; code: string; direction: number } | undefined;
    const cancel = () => {
      pending = undefined;
    };

    function onKeyDown(event: KeyboardEvent) {
      const { key, code, ctrlKey, shiftKey, altKey, metaKey, repeat, isComposing, target } = event;
      if (!(target instanceof HTMLElement) || !root.current || activeModal() || isComposing || isEditing(target)) {
        cancel();
        return;
      }

      if (repeat && pending?.code === code) return;
      const direction = key === "Shift" && !ctrlKey ? -1 : key === "Control" && !shiftKey ? 1 : 0;
      pending = direction && !altKey && !metaKey && !repeat ? { key, code, direction } : undefined;
      if (pending || ctrlKey || altKey || metaKey || (!isArrow(key) && repeat)) return;
      if (!root.current.contains(target)) return;

      const panel = root.current.querySelector<HTMLElement>("[data-trace-inspector-panel]");
      const activeView = panel?.querySelector<HTMLButtonElement>('[data-trace-mode][aria-pressed="true"]');
      if (!panel || !activeView) return;
      const row = target.closest("[data-trace-sidebar-row]");
      const mode = target.closest<HTMLButtonElement>("[data-trace-mode]");
      if (key === "Tab" && (row || mode) && (!shiftKey || mode?.dataset.traceMode === "conversation")) {
        const toConversation = !shiftKey && (mode ?? activeView).dataset.traceMode === "details";
        const next = panel.querySelector<HTMLButtonElement>(
          toConversation ? '[data-trace-mode="conversation"]' : '[data-trace-mode="details"]',
        );
        event.preventDefault();
        next?.click();
        next?.focus();
        return;
      }
      if (shiftKey) return;
      if (activeView.dataset.traceMode === "conversation") {
        const replay = panel.querySelector<HTMLElement>("[data-trace-scroll]");
        if (key === "Enter" && mode === activeView && replay) {
          event.preventDefault();
          replay.focus();
        } else if (key === "Escape" && replay?.contains(target)) {
          event.preventDefault();
          activeView.focus();
        } else if ((key === "ArrowUp" || key === "ArrowDown") && replay && (panel.contains(target) || row)) {
          event.preventDefault();
          replay.scrollBy({ top: arrows[key] * 40 });
        }
        return;
      }

      const tab = panel.querySelector<HTMLButtonElement>(selectedTab);
      if (key === "CapsLock" && tab && panel.contains(target)) {
        const tabs = [...(tab.parentElement?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        const next = tabs[(tabs.indexOf(tab) + 1) % tabs.length];
        next?.click();
        if (tab.contains(target)) next?.focus({ preventScroll: true });
        return;
      }
      if (key === "Enter" && (mode === activeView || tab === target)) {
        const destination =
          mode === activeView
            ? tab
            : panel.querySelector<HTMLElement>(
                '[data-trace-navigation][tabindex], [data-trace-timing-row][aria-pressed="true"]',
              );
        if (destination) {
          event.preventDefault();
          destination.focus();
        }
        return;
      }
      if (key === "Escape" && target.closest("[data-trace-navigation]") && tab) {
        event.preventDefault();
        tab.focus({ preventScroll: true });
        return;
      }
      if (panel.contains(target) || row) navigateData(event, target, panel);
    }

    function onKeyUp(event: KeyboardEvent) {
      if (!pending || event.key !== pending.key || event.code !== pending.code) return;
      const { direction } = pending;
      cancel();
      if (activeModal() || !root.current) return;
      const rows = [...root.current.querySelectorAll<HTMLAnchorElement>("[data-trace-sidebar-row]")].filter(
        (row) => !row.closest("[hidden]"),
      );
      const selected =
        rows.find((row) => row.getAttribute("aria-current") === "true") ??
        rows.find((row) => row.hasAttribute("data-trace-current-turn"));
      const next = selected && rows[rows.indexOf(selected) + direction];
      next?.focus();
      next?.click();
    }

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("pointerdown", cancel, true);
    document.addEventListener("wheel", cancel, { capture: true, passive: true });
    window.addEventListener("blur", cancel);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("pointerdown", cancel, true);
      document.removeEventListener("wheel", cancel, true);
      window.removeEventListener("blur", cancel);
    };
  }, [root]);
}
