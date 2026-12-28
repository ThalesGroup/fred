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

import type { ReactNode } from "react";
import styles from "./NavigationMenuItem.module.scss";
import Icon, { IconProps } from "@shared/atoms/Icon/Icon.tsx";
import { useTranslation } from "react-i18next";
import { LinkProps, NavLink } from "react-router-dom";

export interface NavigationMenuItemBase {
  label: string;
  icon: IconProps;
  badge?: number;
  trailingBadge?: ReactNode;
  /** Marks a section holding invalid fields, as ButtonGroup items do. */
  hasError?: boolean;
  /** `data-tour` anchor, for a guided tour to point at this entry. */
  tourAnchor?: string;
}

export interface NavigationLinkProps extends NavigationMenuItemBase {
  type: "link";
  linkProps: LinkProps;
}

export interface NavigationActionProps extends NavigationMenuItemBase {
  type: "button";
  onClick: () => void;
  selected: boolean;
  expanded?: boolean;
}

export type NavigationMenuItemProps = NavigationLinkProps | NavigationActionProps;

export default function NavigationMenuItem({
  label,
  icon,
  badge,
  trailingBadge,
  hasError,
  tourAnchor,
  ...props
}: NavigationMenuItemProps) {
  const { t } = useTranslation();
  const Content = (
    <>
      <span className={styles.icon} aria-hidden="true">
        <Icon {...icon} />
      </span>
      <span className={styles.label}>{label}</span>
      {trailingBadge}
      {hasError && <span className={styles.errorDot} aria-hidden="true" />}
      {badge != null && badge > 0 && (
        <span className={styles.badge} aria-label={t("rework.sidebar.admin.badge.activeTasks", { count: badge })}>
          {badge > 99 ? "99+" : badge}
        </span>
      )}
    </>
  );

  if (props.type === "link") {
    return (
      <NavLink
        to={props.linkProps.to}
        onClick={props.linkProps.onClick}
        end={false}
        data-tour={tourAnchor}
        children={({ isActive }) => (
          <div className={styles["navigation-menu-item"]} data-selected={isActive}>
            {Content}
          </div>
        )}
      />
    );
  }

  return (
    <button
      type="button"
      className={styles["navigation-menu-item"]}
      onClick={props.onClick}
      data-tour={tourAnchor}
      data-selected={props.selected}
      aria-expanded={props.expanded}
      aria-selected={props.expanded === undefined ? props.selected : undefined}
    >
      {Content}
    </button>
  );
}
