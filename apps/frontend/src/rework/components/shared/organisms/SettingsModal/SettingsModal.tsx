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

import { FullPageModal } from "@shared/molecules/FullPageModal/FullPageModal.tsx";
import { useEffect, useRef, type ReactNode } from "react";
import styles from "./SettingsModal.module.css";

export interface SettingsModalProps {
  isOpen: boolean;
  /** Submit from a single-line field; leaves Enter in editors and menus alone. */
  onSubmit?: () => void;
  submitDisabled?: boolean;
  /** Omit when cancellation must go through the form's Cancel button. */
  onClose?: () => void;
  /** Root for the dialog's DOM ids. The title carries `${id}-title`, which is
   *  what `FullPageModal` points `aria-labelledby` at. */
  id: string;
  title: string;
  subtitle?: string;
  /** Right-aligned header block — where Cancel/Save live. */
  actions?: ReactNode;
  /** Left-aligned block below a rule, for an action set apart from the rest
   *  (a delete, typically). Omit to render no footer at all. */
  footer?: ReactNode;
  /** Extra class on the card, e.g. to set the padding custom properties. */
  cardClassName?: string;
  /** `data-tour` anchor on the card, for a guided tour to point at the whole dialog. */
  tourAnchor?: string;
  children: ReactNode;
}

/**
 * The full-page settings surface: one card, a titled header with its actions,
 * the form below, an optional footer.
 *
 * The shell a settings form renders in — an agent's and a Knowledge Base's are
 * the same object on screen, and a second copy drifts the first time either is
 * touched. For a couple of questions rather than a form, that is
 * `molecules/Dialog`, not a narrow variant of this.
 */
export default function SettingsModal({
  isOpen,
  onClose,
  onSubmit,
  submitDisabled,
  id,
  title,
  subtitle,
  actions,
  footer,
  cardClassName,
  tourAnchor,
  children,
}: SettingsModalProps) {
  const card = useRef<HTMLDivElement>(null);

  // FullPageModal hands focus over only after a user action; opened otherwise, this
  // aria-modal must still hold it. A frame later, so the handoff places it first.
  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => {
      const node = card.current;
      if (node && !node.contains(document.activeElement)) node.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  return (
    <FullPageModal
      isOpen={isOpen}
      onClose={onClose}
      id={id}
      background="container"
      onConfirm={onSubmit}
      confirmDisabled={submitDisabled}
    >
      <div
        className={cardClassName ? `${styles.card} ${cardClassName}` : styles.card}
        ref={card}
        tabIndex={-1}
        data-tour={tourAnchor}
      >
        <div className={styles.header}>
          <div className={styles.titleBlock}>
            <div id={`${id}-title`} className={styles.title}>
              {title}
            </div>
            {subtitle && <div className={styles.subtitle}>{subtitle}</div>}
          </div>
          {actions && <div className={styles.actions}>{actions}</div>}
        </div>

        <div className={styles.content}>{children}</div>

        {footer && <div className={styles.footer}>{footer}</div>}
      </div>
    </FullPageModal>
  );
}
