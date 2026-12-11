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

import { ReactNode } from "react";
import { Tooltip } from "../Tooltip/Tooltip";
import IconButton from "../IconButton/IconButton";
import styles from "./Chip.module.css";

export interface ChipProps {
  /** Primary label; truncates with an ellipsis when it overflows. */
  label: string;
  /** Fred Tooltip content for the label. Defaults to `label`; empty disables it. */
  title?: string;
  /** Muted secondary line under the label (e.g. a file status). */
  secondary?: string;
  /** "large" uses the larger label role, for a chip that stands alone in a bar. */
  size?: "medium" | "large";
  /**
   * Leading visual. A bare `Icon` inherits the chip's muted (and tone) color;
   * a self-styled badge sets its own color and overrides it.
   */
  leading?: ReactNode;
  /** Makes the whole chip clickable; the remove button stays separate. */
  onClick?: () => void;
  /** Extra content shown just before the remove button (e.g. a task indicator). */
  trailing?: ReactNode;
  /** When provided, renders a trailing remove (close) affordance. */
  onRemove?: () => void;
  removeAriaLabel?: string;
  /** Glyph of the remove button, "delete" when removing is destructive. */
  removeIcon?: "close" | "delete";
  removeButtonSize?: "2xs" | "small";
  /** Semantic tone. "error" flips the container to the error-container role;
   *  "tertiary" and "success" only color the icon and the secondary line. */
  tone?: "default" | "error" | "tertiary" | "success";
  /** "tonal" drops the outline and tints the parent's color instead, for a chip
   *  sitting on a secondary-container surface such as a user message bubble. */
  appearance?: "outlined" | "tonal";
  /** Fills the chip with a container role, e.g. to tell categories apart. */
  color?: "primary" | "secondary" | "tertiary" | "success";
  /** Takes its container's whole width, e.g. a document tile in a narrow card. */
  fullWidth?: boolean;
}

/**
 * Removable input chip (M3): a compact pill with an optional leading visual, a
 * truncating label, an optional secondary line, optional trailing content and
 * an optional remove button. The shared surface behind the composer's
 * attachment and context-prompt chips so both read as one component.
 */
export default function Chip({
  label,
  title,
  secondary,
  leading,
  onClick,
  trailing,
  onRemove,
  removeAriaLabel,
  removeIcon = "close",
  removeButtonSize = "2xs",
  tone = "default",
  size = "medium",
  appearance = "outlined",
  color,
  fullWidth,
}: ChipProps) {
  const hint = title ?? label;
  const labelContent = onClick ? (
    <button type="button" onClick={onClick} className={styles.label}>
      {label}
    </button>
  ) : (
    <span className={styles.label} tabIndex={hint ? 0 : undefined}>
      {label}
    </span>
  );

  return (
    <span
      className={styles.chip}
      data-tone={tone}
      data-size={size}
      data-appearance={appearance}
      data-color={color}
      data-full-width={fullWidth || undefined}
    >
      {leading && (
        <span className={styles.leading} aria-hidden>
          {leading}
        </span>
      )}
      <span className={styles.text}>
        {hint ? (
          <Tooltip content={hint} asChild>
            {labelContent}
          </Tooltip>
        ) : (
          labelContent
        )}
        {secondary != null && <span className={styles.secondary}>{secondary}</span>}
      </span>
      {trailing}
      {onRemove && (
        <IconButton
          variant="icon"
          size={removeButtonSize}
          icon={{ category: "outlined", type: removeIcon }}
          onClick={onRemove}
          aria-label={removeAriaLabel ?? `Remove ${label}`}
        />
      )}
    </span>
  );
}
