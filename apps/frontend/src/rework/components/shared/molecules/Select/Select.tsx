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

import { Tooltip } from "../../atoms/Tooltip/Tooltip.tsx";
import styles from "./Select.module.scss";
import {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import Menu from "../Menu/Menu.tsx";
import Icon, { type IconProps } from "../../atoms/Icon/Icon.tsx";
import TextInput from "../../atoms/TextInput/TextInput.tsx";
import IconButton from "../../atoms/IconButton/IconButton.tsx";
import { type ComponentSize } from "../../utils/Type.ts";
import { uiPortalRoot } from "../../utils/Portal.tsx";
import { viewportHeight } from "../../utils/viewport.ts";

// Gap between the trigger and the popover (matches --spacing-3xs).
const MENU_GAP = 4;
// Vertical room (px) required below the trigger before the menu flips upward.
const MIN_MENU_SPACE = 240;

export interface SelectOption<T = string> {
  value: T;
  label: string;
  key: string;
  icon?: IconProps;
  disabled?: boolean;
  description?: string;
  section?: string;
  destructive?: boolean;
  tooltip?: string;
}

export interface SelectProps<T> {
  options: SelectOption<T>[];
  value?: T;
  onChange: (value: T) => void;
  size: ComponentSize;
  /** Text presentation for compact navigation pickers; forms keep their outline. */
  variant?: "outlined" | "text";
  placeholder?: string;
  label?: string;
  help?: string;
  helpIcon?: "help" | "info";
  /** Accessible name for the trigger when no visible `label` is rendered —
   * without either, a screen reader announces only the current value. Takes
   * precedence over `label`, so pass one or the other. */
  ariaLabel?: string;
  disabled?: boolean;
  error?: string;
  /** Drops the fixed-height slot kept under the trigger for an error message.
   *  That slot is reserved even with no error, so a field that cannot fail
   *  otherwise carries an empty line of padding under it. An error still
   *  shows when there is one. */
  compact?: boolean;
  /** Consumer-owned empty-state wording; FRED callers retain the existing default. */
  emptyMessage?: string;
  /** Adds a filter field at the top of the menu, for long lists. */
  search?: { placeholder: string; noMatchMessage: string };
  /** Repeats the selected label in a tooltip. Off by default: tooltips belong
   *  on icon buttons, not on values; opt in only where a label may be cut. */
  valueTooltip?: boolean;
  /** Guided-tour anchor on the portaled menu, outside the trigger's wrapper. */
  menuTourAnchor?: string;
}

/** Case- and accent-insensitive, so "eleve" finds "Élève". */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export default function Select<T>({
  options = [],
  value,
  placeholder,
  label,
  help,
  helpIcon = "help",
  ariaLabel,
  disabled = false,
  error,
  onChange,
  compact = false,
  size,
  variant = "outlined",
  emptyMessage,
  search,
  valueTooltip = false,
  menuTourAnchor,
}: SelectProps<T>) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Virtual focus (aria-activedescendant pattern): DOM focus stays on the
  // trigger button (the portaled listbox isn't part of the tab order), and
  // arrow keys move this index while Menu highlights the matching option.
  const [activeIndex, setActiveIndex] = useState(-1);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const baseId = useId();

  // Position the portaled popover relative to the trigger. The menu is
  // rendered into document.body so it escapes a scrollable ancestor's
  // `overflow: auto` (e.g. a form modal body) — otherwise the options past
  // the visible scroll area are clipped instead of shown. Flips upward when
  // there is not enough room below.
  const updatePosition = useCallback(() => {
    // The trigger, not the container: the container also holds the error slot,
    // which would push the menu a line below the field.
    const anchor = triggerRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const spaceBelow = viewportHeight() - rect.bottom;
    const openUp = spaceBelow < MIN_MENU_SPACE && rect.top > spaceBelow;
    setPopoverStyle({
      position: "fixed",
      left: rect.left,
      width: rect.width,
      ...(openUp ? { bottom: viewportHeight() - rect.top + MENU_GAP } : { top: rect.bottom + MENU_GAP }),
    });
  }, []);

  useLayoutEffect(() => {
    if (disabled) setIsOpen(false);
    else if (isOpen) updatePosition();
  }, [disabled, isOpen, updatePosition]);

  // Reposition on scroll (capture: also fires for scrollable ancestors) and
  // on resize.
  useEffect(() => {
    if (!isOpen) return;
    const handler = () => updatePosition();
    window.addEventListener("scroll", handler, true);
    window.addEventListener("resize", handler);
    return () => {
      window.removeEventListener("scroll", handler, true);
      window.removeEventListener("resize", handler);
    };
  }, [isOpen, updatePosition]);

  // Close on outside click (the popover lives in a portal, so check it too).
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [isOpen]);

  // Virtual focus stays on the trigger. Once focus moves elsewhere, the
  // popover is no longer the active keyboard interaction and must not leave
  // an apparently open menu for a parent Dialog's later Escape handling.
  useEffect(() => {
    if (!isOpen) return;
    const handler = (event: FocusEvent) => {
      const target = event.target as Node;
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setIsOpen(false);
    };
    document.addEventListener("focusin", handler);
    return () => document.removeEventListener("focusin", handler);
  }, [isOpen]);

  // Close on Escape. The event is stopped here: an open menu is what Escape
  // dismisses, and letting it travel on would also close whatever hosts the
  // select — a Dialog listening on `window` cancels, taking the user's edits.
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (
        !containerRef.current?.contains(document.activeElement) &&
        !popoverRef.current?.contains(document.activeElement)
      )
        return;
      e.stopPropagation();
      setIsOpen(false);
      if (search) triggerRef.current?.focus();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [isOpen, search]);

  const selectedOption = options.find((opt) => opt.value === value);
  const visible = search && query ? options.filter((opt) => fold(opt.label).includes(fold(query))) : options;

  // Closing from inside the search field would otherwise drop focus on the page body.
  const closeMenu = (restoreFocus: boolean) => {
    setIsOpen(false);
    if (restoreFocus && search) triggerRef.current?.focus();
  };

  const firstEnabledIndex = (list = visible) => list.findIndex((opt) => !opt.disabled);

  const lastEnabledIndex = () => {
    for (let i = visible.length - 1; i >= 0; i--) {
      if (!visible[i]?.disabled) return i;
    }
    return -1;
  };

  const openMenu = () => {
    const selectedIndex = options.findIndex((opt) => opt.value === value);
    // Prefer the selected option if it's enabled, otherwise the first enabled
    // option, otherwise -1 (no active option) if every option is disabled —
    // never land on a disabled option just because it's index 0.
    const initial = selectedIndex >= 0 && !options[selectedIndex].disabled ? selectedIndex : firstEnabledIndex(options);
    setQuery("");
    setActiveIndex(initial);
    setIsOpen(true);
  };

  const toggleMenu = () => {
    if (disabled) return;
    if (isOpen) closeMenu(false);
    else openMenu();
  };

  // Walks past disabled options in `delta`'s direction; if every option is
  // disabled, the active index doesn't move.
  const moveActive = (delta: number) => {
    if (visible.length === 0) return;
    setActiveIndex((prev) => {
      const base = prev < 0 ? 0 : prev;
      let next = base;
      for (let i = 0; i < visible.length; i++) {
        next = (next + delta + visible.length) % visible.length;
        if (!visible[next]?.disabled) return next;
      }
      return prev;
    });
  };

  const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (disabled) return;
    // In the search field a space is text, not "choose this option".
    if (e.key === " " && e.currentTarget instanceof HTMLInputElement) return;
    // A key this select acts on never travels past it. Enter used to open the
    // menu through the button's native click and reach the host as well, which
    // inside a Dialog opened the options and confirmed the dialog at once.
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        e.stopPropagation();
        if (!isOpen) openMenu();
        else moveActive(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        e.stopPropagation();
        if (!isOpen) openMenu();
        else moveActive(-1);
        break;
      case "Home":
        if (isOpen) {
          e.preventDefault();
          e.stopPropagation();
          const first = firstEnabledIndex();
          if (first >= 0) setActiveIndex(first);
        }
        break;
      case "End":
        if (isOpen) {
          e.preventDefault();
          e.stopPropagation();
          const last = lastEnabledIndex();
          if (last >= 0) setActiveIndex(last);
        }
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        e.stopPropagation();
        if (!isOpen) {
          openMenu();
        } else if (activeIndex >= 0 && visible[activeIndex] && !visible[activeIndex].disabled) {
          const option = visible[activeIndex];
          closeMenu(true);
          onChange(option.value);
        }
        break;
      default:
        break;
    }
  };

  const activeOption = isOpen && activeIndex >= 0 ? visible[activeIndex] : undefined;
  // Must match Menu's own itemId, which is keyed by `option.key` (unique by
  // contract) rather than `option.value` (can be a non-primitive).
  const activeOptionId = activeOption ? `${baseId}-opt-${activeOption.key}` : undefined;

  return (
    <div
      className={styles["select-container"]}
      ref={containerRef}
      data-disabled={disabled}
      data-error={error != undefined}
      data-state={isOpen ? "open" : "closed"}
      data-compact={compact}
      data-size={size}
      data-variant={variant}
    >
      {label && (
        <div className={styles["label-row"]}>
          <label className={styles["label"]} id={`${baseId}-label`} htmlFor={`${baseId}-trigger`}>
            {label}
          </label>
          {help && (
            <IconButton
              variant="icon"
              size="2xs"
              icon={{ category: "outlined", type: helpIcon }}
              title={help}
              aria-label={label}
            />
          )}
        </div>
      )}

      <Tooltip content={isOpen || !valueTooltip ? undefined : selectedOption?.label} asChild>
        <button
          ref={triggerRef}
          id={`${baseId}-trigger`}
          type="button"
          className={styles["trigger"]}
          onClick={toggleMenu}
          onKeyDown={handleTriggerKeyDown}
          aria-label={ariaLabel}
          aria-labelledby={!ariaLabel && label ? `${baseId}-label` : undefined}
          aria-describedby={error ? `${baseId}-error` : undefined}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={options.length > 0 ? `${baseId}-listbox` : undefined}
          aria-activedescendant={activeOptionId}
          disabled={disabled}
          data-error={error !== undefined}
        >
          <div className={styles["state-layer"]}>
            {selectedOption?.icon && (
              <span className={styles["icon"]} aria-hidden="true">
                <Icon {...selectedOption.icon} />
              </span>
            )}
            {/* One line; with `valueTooltip`, a tooltip exposes the full label on hover or focus. */}
            <span className={styles["value"]}>{selectedOption ? selectedOption.label : placeholder}</span>
            <span className={styles["icon"]} aria-hidden="true">
              <Icon category={"outlined"} type={"arrow_drop_down"} />
            </span>
          </div>
        </button>
      </Tooltip>

      {isOpen &&
        createPortal(
          <div
            ref={popoverRef}
            id={`${baseId}-menu`}
            className={styles["menu-popover"]}
            role="presentation"
            style={popoverStyle}
            data-searchable={search ? "true" : undefined}
            data-variant={variant}
            data-tour={menuTourAnchor}
          >
            {search && (
              <div className={styles["menu-search"]}>
                <TextInput
                  compact
                  size="xs"
                  autoFocus
                  placeholder={search.placeholder}
                  aria-label={search.placeholder}
                  aria-controls={`${baseId}-listbox`}
                  aria-activedescendant={activeOptionId}
                  value={query}
                  onChange={(event) => {
                    const next = event.target.value;
                    setQuery(next);
                    const list = next ? options.filter((opt) => fold(opt.label).includes(fold(next))) : options;
                    setActiveIndex(firstEnabledIndex(list));
                  }}
                  onKeyDown={handleTriggerKeyDown}
                />
              </div>
            )}
            <Menu
              options={visible}
              baseId={baseId}
              activeId={activeOptionId}
              selectedId={value}
              noOptionsMessage={search && query ? search.noMatchMessage : emptyMessage}
              noEnabledOptionsMessage={emptyMessage}
              onChange={(v) => {
                closeMenu(true);
                onChange(v);
              }}
            />
          </div>,
          uiPortalRoot(containerRef.current),
        )}

      {(!compact || error) && (
        <span className={styles["error-message"]} id={`${baseId}-error`}>
          {error && <>{error}</>}
        </span>
      )}
    </div>
  );
}
