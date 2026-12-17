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

import styles from "./Button.module.scss";
import { ButtonSize, ButtonVariant, ColorTheme } from "../../utils/Type.ts";
import React, { ComponentPropsWithRef } from "react";
import Icon, { IconProps } from "../Icon/Icon.tsx";
import { Tooltip } from "../Tooltip/Tooltip.tsx";

/** `ref` reaches the button (React 19 passes it as a prop). */
export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  children: React.ReactNode;
  color: ColorTheme;
  variant: ButtonVariant;
  size: ButtonSize;
  icon?: IconProps;
  /** Rendered by the Fred Tooltip, never as a native browser title. */
  title?: string;
  disabledReason?: string;
}
export default function Button({
  children,
  color,
  variant,
  size,
  icon,
  className,
  disabledReason,
  title,
  ...props
}: ButtonProps) {
  const buttonClasses = [styles.btn, styles[`btn-${color}`], styles[`btn-${size}`], styles[`btn-${variant}`]];
  if (className) buttonClasses.push(className);
  const layerClasses = [styles["state-layer"], styles[`icon-${icon ? "left" : "none"}`]];

  const button = (
    <button className={buttonClasses.join(" ")} {...props}>
      <div className={layerClasses.join(" ")}>
        {icon && (
          <span className={styles["btn-icon"]}>
            <Icon {...icon} />
          </span>
        )}
        {children}
      </div>
    </button>
  );
  const hint = (props.disabled && disabledReason) || title;
  return hint ? (
    <Tooltip content={hint} asChild>
      {props.disabled ? <span tabIndex={0}>{button}</span> : button}
    </Tooltip>
  ) : (
    button
  );
}
