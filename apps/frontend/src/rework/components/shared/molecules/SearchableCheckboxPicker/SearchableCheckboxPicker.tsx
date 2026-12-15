// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Button from "@shared/atoms/Button/Button";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import Icon, { type IconProps } from "@shared/atoms/Icon/Icon";
import SearchInput from "@shared/molecules/SearchInput/SearchInput";
import styles from "./SearchableCheckboxPicker.module.scss";

export interface CheckboxOption<T extends string> {
  value: T;
  label: string;
  content?: ReactNode;
  detail?: ReactNode;
}

export interface CheckboxOptionGroup<T extends string> {
  label: string;
  values: readonly T[];
  tone?: "error" | "success";
}

type Labels = Record<
  | "title"
  | "reset"
  | "search"
  | "searchPlaceholder"
  | "clearSearch"
  | "selected"
  | "others"
  | "empty"
  | "cancel"
  | "apply",
  string
>;

export function groupCheckboxOptions<T extends CheckboxOption<string>>(
  options: T[],
  applied: readonly string[],
  search: string,
) {
  const query = search.trim().toLowerCase();
  const matches = options.filter((option) => option.label.toLowerCase().includes(query));
  const pinned = new Set(applied);
  return {
    selected: matches.filter((option) => pinned.has(option.value)),
    others: matches.filter((option) => !pinned.has(option.value)),
  };
}

export default function SearchableCheckboxPicker<T extends string>({
  icon,
  value,
  onChange,
  options,
  labels,
  triggerLabel,
  loading = false,
  groups,
  compact,
  ariaLabel,
}: {
  icon: IconProps["type"];
  value: readonly T[];
  onChange: (next: T[]) => void;
  options: CheckboxOption<T>[];
  labels: Labels;
  triggerLabel: string;
  loading?: boolean;
  groups?: readonly CheckboxOptionGroup<T>[];
  compact?: boolean;
  ariaLabel?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Set<T>>(new Set());
  const fieldId = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  function close() {
    setIsOpen(false);
    trigger.current?.focus();
  }

  useEffect(() => {
    if (!isOpen) return;
    const dismissOutside = (event: Event) => {
      if (!container.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener("mousedown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    return () => {
      document.removeEventListener("mousedown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
    };
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen || !panel.current || !container.current) return;
    const dropdown = panel.current;
    const anchor = container.current;
    function place() {
      const left = anchor.getBoundingClientRect().left;
      const maxLeft = window.innerWidth - dropdown.offsetWidth - 8;
      dropdown.style.left = `${Math.max(8, Math.min(left, maxLeft)) - left}px`;
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [isOpen]);

  function toggle(value: T) {
    setDraft((previous) => {
      const next = new Set(previous);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  }

  function open() {
    setDraft(new Set(value));
    setSearch("");
    setIsOpen(true);
  }

  function apply() {
    onChange(options.map(({ value }) => value).filter((value) => draft.has(value)));
    close();
  }

  function toggleGroup(values: readonly T[]) {
    setDraft((previous) => {
      const next = new Set(previous);
      const clear = values.every((value) => next.has(value));
      for (const value of values) {
        if (clear) next.delete(value);
        else next.add(value);
      }
      return next;
    });
  }

  const { selected, others } = groupCheckboxOptions(options, value, search);
  const visible = new Set([...selected, ...others].map((option) => option.value));
  const row = (option: CheckboxOption<T>) => (
    <Checkbox
      key={option.value}
      className={styles.row}
      checked={draft.has(option.value)}
      onChange={() => toggle(option.value)}
      label={
        <span className={styles.rowLabel}>
          <span>{option.content ?? option.label}</span>
          {option.detail != null && <span className={styles.rowMeta}>{option.detail}</span>}
        </span>
      }
    />
  );

  return (
    <div
      className={styles.container}
      ref={container}
      data-open={isOpen}
      data-compact={compact || undefined}
      data-grouped={Boolean(groups) || undefined}
      onKeyDown={(event) => {
        if (!isOpen || event.defaultPrevented || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        onClick={isOpen ? close : open}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        title={triggerLabel}
      >
        <Icon category="outlined" type={icon} />
        <span className={styles.label}>{triggerLabel}</span>
        <Icon category="outlined" type="arrow_drop_down" />
      </button>
      {isOpen && (
        <div ref={panel} className={styles.panel} role="dialog" aria-label={labels.title}>
          <div className={styles.panelControls}>
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={labels.searchPlaceholder}
              ariaLabel={labels.search}
              clearAriaLabel={labels.clearSearch}
              focusStyle={groups ? "border" : undefined}
              size="xs"
              autoFocus
            />
            <Checkbox
              className={groups ? styles.row : `${styles.row} ${styles.platformRow}`}
              checked={groups ? options.length > 0 && draft.size === options.length : draft.size === 0}
              indeterminate={Boolean(groups) && draft.size > 0 && draft.size < options.length}
              onChange={() => (groups ? toggleGroup(options.map(({ value }) => value)) : setDraft(new Set()))}
              label={<span className={styles.rowLabel}>{labels.reset}</span>}
            />
          </div>
          <div className={styles.separator} />
          <div className={styles.list} data-grouped={Boolean(groups) || undefined}>
            {groups ? (
              groups.map((group, index) => {
                const rows = options.filter(
                  (option) => visible.has(option.value) && group.values.includes(option.value),
                );
                if (!rows.length) return null;
                const checked = group.values.every((value) => draft.has(value));
                return (
                  <section key={group.label} data-tone={group.tone} className={styles.optionGroup}>
                    <div className={styles.groupToggle}>
                      {group.values.length > 1 ? (
                        <>
                          <Checkbox
                            id={`${fieldId}-group-${index}`}
                            checked={checked}
                            indeterminate={!checked && group.values.some((value) => draft.has(value))}
                            onChange={() => toggleGroup(group.values)}
                          />
                          <label htmlFor={`${fieldId}-group-${index}`}>{group.label}</label>
                        </>
                      ) : (
                        <span>{group.label}</span>
                      )}
                    </div>
                    {rows.map(row)}
                  </section>
                );
              })
            ) : (
              <>
                {selected.length > 0 && <span className={styles.groupLabel}>{labels.selected}</span>}
                {selected.map(row)}
                {selected.length > 0 && others.length > 0 && <span className={styles.groupLabel}>{labels.others}</span>}
                {others.map(row)}
              </>
            )}
            {selected.length + others.length === 0 && <p className={styles.empty}>{labels.empty}</p>}
          </div>
          <div className={styles.footer}>
            <Button variant="text" color="primary" size="small" onClick={close}>
              {labels.cancel}
            </Button>
            <Button
              variant="filled"
              color="primary"
              size="small"
              onClick={apply}
              disabled={loading || (Boolean(groups) && !draft.size)}
            >
              {labels.apply}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
