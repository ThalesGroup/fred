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

import Button, { type ButtonProps } from "@shared/atoms/Button/Button.tsx";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import IconButtonMenu from "@shared/molecules/IconButtonMenu/IconButtonMenu.tsx";
import { OptionModel } from "@models/Option.model.ts";
import styles from "./SplitButton.module.scss";

export interface SplitButtonProps<T> extends Omit<ButtonProps, "children" | "onSelect"> {
  /** Label of the main action. */
  children: ButtonProps["children"];
  /** Secondary actions, listed in the menu the chevron opens. */
  options: OptionModel<T>[];
  onSelect: (value: T) => void;
  /** Accessible name of the chevron, e.g. "Other actions". */
  menuLabel: string;
  /** Disables the chevron; `disabled` disables the main action only, each half has its own reason. */
  menuDisabled?: boolean;
}

/**
 * M3 split button: the main action on the left, a chevron on the right that
 * opens the secondary actions. Both halves share the color, variant and size of
 * `Button`; the inner corners are tighter than the outer ones.
 */
export default function SplitButton<T>({
  children,
  options,
  onSelect,
  menuLabel,
  menuDisabled = false,
  className,
  color,
  variant,
  size,
  disabled,
  ...main
}: SplitButtonProps<T>) {
  return (
    <div className={`${styles.split} ${className ?? ""}`} role="group">
      <Button {...main} color={color} variant={variant} size={size} disabled={disabled} className={styles.leading}>
        {children}
      </Button>
      <span className={styles.trailing}>
        <IconButtonMenu<T>
          options={options}
          onSelect={onSelect}
          button={{
            color,
            variant,
            size,
            disabled: menuDisabled,
            "aria-label": menuLabel,
            children: (
              <span className={styles.chevron} aria-hidden>
                <Icon category="outlined" type="keyboard_arrow_down" />
              </span>
            ),
          }}
        />
      </span>
    </div>
  );
}
