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

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Button, { type ButtonProps } from "../../atoms/Button/Button";
import { type ColorTheme } from "../../utils/Type";
import { isTopmostModal, Portal, uiPortalRoot } from "../../utils/Portal";
import { lastInputWasKeyboard } from "../../utils/useFocusHandoff";
import styles from "./Dialog.module.css";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);
const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function isVisibleFocusable(node: HTMLElement, dialog: HTMLElement): boolean {
  if (node.tabIndex < 0 || node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  for (let ancestor: HTMLElement | null = node; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (ancestor === dialog) break;
  }
  return true;
}

export interface DialogProps {
  open: boolean;
  /** Keep a background dialog visible without competing with the foreground dialog. */
  inactive?: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  /** `data-tour` anchor on the dialog box, for a guided tour to point at it. */
  tourAnchor?: string;
  confirmIcon?: ButtonProps["icon"];
  onConfirm: () => void;
  onCancel: () => void;
  /** Caller-owned label. The neutral default is English; FRED's wrapper supplies its translation. */
  cancelLabel?: string;
  confirmDisabled?: boolean;
  hideCancel?: boolean;
  /** Renders no confirm button, for a dialog whose choices live in its body; Cancel stays. */
  hideConfirm?: boolean;
  confirmColor?: ColorTheme;
  maxWidth?: number;
  /** Let a bounded child region handle scrolling instead of the whole body. */
  scrollMode?: "body" | "children";
  /** Optional element shown right after the title, e.g. an info icon with a tooltip. */
  titleAddon?: ReactNode;
  /** Optional element before the title, e.g. a back button in a multi-step dialog. */
  titlePrefix?: ReactNode;
  /** Optional element shown in the action bar, right before the buttons, e.g. a checkbox. */
  actionsAddon?: ReactNode;
  /** Rules off the header and the action bar with `outline-variant`, for a long scrolling body. */
  dividers?: boolean;
  /** Where focus lands on open. `"dialog"` focuses the dialog itself, so a long body opens at
   *  its top and screen readers start from the title rather than from a control deep inside. */
  initialFocus?: "first-control" | "dialog";
  /** Optional caller-owned portal container inside the themed .fred-ui root. */
  portalContainer?: HTMLElement | null;
  /** Extra class on the dialog surface, e.g. to size it. */
  className?: string;
  /** Drop the space under the title, for a body that brings its own top spacing. */
  compactTitle?: boolean;
  /** Tighter header and action bar with small buttons, for a tall reading dialog. */
  dense?: boolean;
  /** Optional content on the left of the action bar, facing the buttons (e.g. a short hint or a
   *  secondary removal); a control there never takes the opening focus. */
  footerStart?: ReactNode;
  /** `false` ignores Escape and scrim clicks, for a form that is costly to lose by accident;
   *  Cancel stays the way out. */
  dismissible?: boolean;
}

export function DialogPrimitive({
  open,
  inactive = false,
  title,
  children,
  confirmLabel,
  tourAnchor,
  confirmIcon,
  onConfirm,
  onCancel,
  cancelLabel = "Cancel",
  confirmDisabled = false,
  hideCancel = false,
  hideConfirm = false,
  confirmColor = "primary",
  maxWidth,
  scrollMode = "body",
  titleAddon,
  titlePrefix,
  actionsAddon,
  dividers = false,
  initialFocus = "first-control",
  portalContainer,
  className,
  compactTitle = false,
  dense = false,
  footerStart,
  dismissible = true,
}: DialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const originRef = useRef<HTMLSpanElement | null>(null);
  const openingFocus = useRef<HTMLElement | null>(null);
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [bodyScrolls, setBodyScrolls] = useState(false);
  const bodyScrollsRef = useRef(false);
  const measureBody = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const scrolls = node.scrollHeight > node.clientHeight;
    if (bodyScrollsRef.current === scrolls) return;
    bodyScrollsRef.current = scrolls;
    setBodyScrolls(scrolls);
  }, []);
  const attachContent = useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      measureBody(node);
    },
    [measureBody],
  );
  const callbacks = useRef({ onCancel, onConfirm, confirmDisabled: confirmDisabled || hideConfirm, dismissible });
  callbacks.current = { onCancel, onConfirm, confirmDisabled: confirmDisabled || hideConfirm, dismissible };
  const focusDialogFirst = useRef(initialFocus === "dialog");
  focusDialogFirst.current = initialFocus === "dialog";
  const attachDialog = useCallback((node: HTMLDivElement | null) => {
    dialogRef.current = node;
    if (!node) return;
    const firstControl = focusDialogFirst.current
      ? undefined
      : [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].find(
          // Footer-start content is secondary (a hint, a removal): never the opening focus.
          (candidate) => !candidate.closest(`.${styles.actionsStart}`) && isVisibleFocusable(candidate, node),
        );
    (firstControl ?? node).focus();
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    openingFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // A dialog opened by a click gives focus back without a keyboard ring.
    const ringOnReturn = lastInputWasKeyboard();
    const originRoot = uiPortalRoot(originRef.current);
    if (portalContainer && originRoot !== document.body && !originRoot.contains(portalContainer)) {
      throw new Error("Dialog portalContainer must be inside its originating .fred-ui root");
    }
    setPortalRoot(portalContainer ?? originRoot);
    return () => {
      const target = openingFocus.current;
      openingFocus.current = null;
      setPortalRoot(null);
      if (target?.isConnected) target.focus({ focusVisible: ringOnReturn } as FocusOptions);
    };
  }, [open, portalContainer]);

  useEffect(() => {
    if (!open || inactive) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current;
      // A dialog opened over this one (e.g. a confirmation) owns the keyboard.
      if (!dialog || !isTopmostModal(dialog)) return;
      if (event.key === "Escape") {
        if (event.defaultPrevented || !callbacks.current.dismissible) return;
        event.preventDefault();
        callbacks.current.onCancel();
        return;
      }
      if (event.key === "Tab") {
        if (event.defaultPrevented) return;
        const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((node) =>
          isVisibleFocusable(node, dialog),
        );
        if (!focusable.length) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!dialog.contains(document.activeElement) || (event.shiftKey && document.activeElement === first)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (
        event.key !== "Enter" ||
        event.shiftKey ||
        event.isComposing ||
        event.defaultPrevented ||
        callbacks.current.confirmDisabled
      )
        return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!target || !dialog.contains(target)) return;
      const tag = target.tagName;
      if (["BUTTON", "A", "SELECT", "TEXTAREA"].includes(tag) || target.isContentEditable) return;
      const role = target.getAttribute("role");
      if (role === "button" || role === "link") return;
      if (tag === "INPUT" && NON_TEXT_INPUT_TYPES.has((target as HTMLInputElement).type)) return;
      event.preventDefault();
      callbacks.current.onConfirm();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, inactive]);

  // Only an overflowing body becomes a tab stop. Measure on portal mount and
  // every dialog render; the ref guard avoids updates when layout is unchanged.
  useEffect(() => {
    if (!open || !portalRoot) return;
    const measure = () => measureBody(contentRef.current);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  });

  if (!open) return null;
  return (
    <>
      <span ref={originRef} hidden aria-hidden="true" />
      {portalRoot && (
        <Portal id="modal-portal" root={portalRoot}>
          <div
            className={styles.overlay}
            inert={inactive}
            aria-hidden={inactive || undefined}
            onClick={(event) => {
              if (dismissible && event.target === event.currentTarget) onCancel();
            }}
          >
            <div
              ref={attachDialog}
              className={[styles.dialog, dividers && styles.dividers, className].filter(Boolean).join(" ")}
              data-tour={tourAnchor}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              tabIndex={-1}
              style={maxWidth ? { width: `min(${maxWidth}px, 90vw)` } : undefined}
              onClick={(event) => event.stopPropagation()}
            >
              <div
                className={[styles.titleContainer, compactTitle && styles.compactTitle, dense && styles.dense]
                  .filter(Boolean)
                  .join(" ")}
              >
                {titlePrefix}
                <p id={titleId} className={styles.title}>
                  {title}
                </p>
                {titleAddon}
              </div>
              <div
                ref={attachContent}
                className={styles.content}
                data-scroll-mode={scrollMode}
                tabIndex={scrollMode === "body" && bodyScrolls ? 0 : undefined}
              >
                {children}
              </div>
              <div className={dense ? `${styles.actions} ${styles.dense}` : styles.actions}>
                {footerStart && <div className={styles.actionsStart}>{footerStart}</div>}
                {actionsAddon && <div className={styles.actionsAddon}>{actionsAddon}</div>}
                {!hideCancel && (
                  <Button
                    type="button"
                    color="on-surface"
                    variant="text"
                    size={dense ? "small" : "medium"}
                    onClick={onCancel}
                  >
                    {cancelLabel}
                  </Button>
                )}
                {!hideConfirm && (
                  <Button
                    type="button"
                    color={confirmColor}
                    icon={confirmIcon}
                    variant="filled"
                    size={dense ? "small" : "medium"}
                    disabled={confirmDisabled}
                    onClick={onConfirm}
                  >
                    {confirmLabel}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </Portal>
      )}
    </>
  );
}
