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

import styles from "./ButtonGroupItem.module.scss";
import { Tooltip } from "../../Tooltip/Tooltip";
import Icon, { IconProps } from "@shared/atoms/Icon/Icon.tsx";
import { ButtonSize, ColorTheme } from "@shared/utils/Type.ts";
import { ComponentPropsWithRef } from "react";

export interface ButtonGroupItemProps extends ComponentPropsWithRef<"button"> {
  label: string;
  icon?: IconProps;
  hasError?: boolean;
  /** A small count after the label, e.g. items waiting for review. Screen
   * readers hear `label` instead of the bare number. */
  badge?: { count: number; label: string };
  /** A plain count after the label in a retreat color, e.g. how many items a filter shows. */
  count?: number;
  /** Overrides the group's `color` for this item only — e.g. a joining-mode
   * picker where each option's selected state uses a different semantic
   * color (success/secondary/error) rather than one color for the whole
   * group. Falls back to the group-level `color` when omitted. */
  color?: ColorTheme;
  /** Fills this item with success-container or error-container instead of
   * secondary-container while it is selected, e.g. a Go / No-Go pick. */
  selectedColor?: Extract<ColorTheme, "success" | "error">;
}

export interface ButtonGroupItemPrivateProps {
  /** Only the tiers this component styles: `xs` has no rule here and
   *  rendered an item with no height and no padding. */
  size: ButtonSize;
  color: ColorTheme;
  selected: boolean;
  /** Drives ARIA role/state: a mutually-exclusive "radio" pick or a "tabs" strip. */
  variant: "radio" | "tabs";
  /** Stretches this item to share the group's full width equally with its siblings. */
  fullWidth?: boolean;
}

export default function ButtonGroupItem({
  color,
  selectedColor,
  label,
  icon,
  selected,
  size,
  hasError,
  badge,
  count,
  variant,
  fullWidth,
  ref,
  title,
  ...props
}: ButtonGroupItemProps & ButtonGroupItemPrivateProps) {
  return (
    <Tooltip content={title} asChild>
      <button
        ref={ref}
        className={styles.buttonGroupItem}
        data-color={color}
        data-selected-color={selectedColor}
        data-size={size}
        data-full-width={fullWidth}
        role={variant === "radio" ? "radio" : "tab"}
        aria-checked={variant === "radio" ? selected : undefined}
        aria-selected={variant === "tabs" ? selected : undefined}
        {...props}
      >
        <div className={`${styles.stateLayer}`} data-selected={selected}>
          {icon && (
            <span className={styles.icon}>
              <Icon {...icon} />
            </span>
          )}
          <span className={styles.label}>{label}</span>
          {count !== undefined && <span className={styles.count}>{count}</span>}
          {badge && badge.count > 0 && (
            <>
              <span className={styles.badge} aria-hidden="true">
                {badge.count}
              </span>
              <span className={styles.visuallyHidden}>{badge.label}</span>
            </>
          )}
          {hasError && <span className={styles.errorDot} aria-hidden="true" />}
        </div>
      </button>
    </Tooltip>
  );
}
