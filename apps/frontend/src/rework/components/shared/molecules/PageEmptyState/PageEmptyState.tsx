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

import Button from "../../atoms/Button/Button.tsx";
import Icon from "../../atoms/Icon/Icon.tsx";
import type { IconType } from "../../utils/Type.ts";
import styles from "./PageEmptyState.module.scss";

export interface PageEmptyStateAction {
  label: string;
  onClick: () => void;
  /** Material symbol of the button; a creation ("add", "groups") when omitted. */
  icon?: IconType;
  disabled?: boolean;
  disabledReason?: string;
  /** `data-tour` anchor, for a guided tour to point at this button. */
  tourAnchor?: string;
}

export interface PageEmptyStateProps {
  /** Material symbol name for the large centred icon. */
  icon: IconType;
  /** Primary message shown below the icon. */
  message: string;
  /** Optional short explanation under the message, in a quieter style. */
  description?: string;
  /** Optional primary action button rendered below the message. */
  action?: PageEmptyStateAction;
  /** Optional second way to fill the page, rendered beside the primary action. */
  secondaryAction?: PageEmptyStateAction;
}

/**
 * Shared full-page empty state for pages that have no content yet.
 *
 * Why this component exists:
 * - agents, prompts, and knowledge pages all need the same centred
 *   icon + message + optional create button layout when nothing exists yet
 * - a single molecule ensures visual and behavioural consistency
 *
 * How to use it:
 * - render as the sole child when the page has no content
 * - pass `action` only when the current user can create content
 *
 * Example:
 * - `<PageEmptyState icon="description" message={t("...")} action={{ label: t("..."), onClick: openCreate }} />`
 */
export default function PageEmptyState({ icon, message, description, action, secondaryAction }: PageEmptyStateProps) {
  return (
    <div className={styles.pageEmptyState}>
      <div className={styles.presentation}>
        <span className={styles.icon}>
          <Icon category="outlined" type={icon} filled />
        </span>
        <span className={styles.message}>{message}</span>
        {description && <span className={styles.description}>{description}</span>}
      </div>
      {(action || secondaryAction) && (
        <div className={styles.actions}>
          {action && (
            <Button
              type="button"
              color="primary"
              variant="filled"
              size="medium"
              icon={{ category: "outlined", type: action.icon ?? "add" }}
              onClick={action.onClick}
              disabled={action.disabled}
              disabledReason={action.disabledReason}
              data-tour={action.tourAnchor}
            >
              {action.label}
            </Button>
          )}
          {secondaryAction && (
            <Button
              type="button"
              color="primary"
              variant="outlined"
              size="medium"
              icon={{ category: "outlined", type: secondaryAction.icon ?? "groups" }}
              onClick={secondaryAction.onClick}
              disabled={secondaryAction.disabled}
              disabledReason={secondaryAction.disabledReason}
              data-tour={secondaryAction.tourAnchor}
            >
              {secondaryAction.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
