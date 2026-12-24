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

import { useEffect, useRef, ReactNode } from "react";
import styles from "./FullPageModal.module.scss";
import { Portal } from "@shared/utils/Portal.tsx";
import { useFocusHandoff } from "@shared/utils/useFocusHandoff";

import { handleModalKeyDown } from "@shared/utils/modalKeyboard";

interface FullPageModalProps {
  onConfirm?: () => void;
  confirmDisabled?: boolean;
  isOpen: boolean;
  /** Omit to require an explicit action instead of Escape or a backdrop click. */
  onClose?: () => void;
  children: ReactNode;
  id: string;
  /** Backdrop background token. Defaults to "main" (--surface-main). "scrim" is
   *  the normal translucent dialog backdrop (--scrim) instead of an opaque page. */
  background?: "main" | "container" | "scrim";
}

export interface ModalInteractionProps {
  close: () => void;
}

export const FullPageModal = ({
  isOpen,
  onClose,
  children,
  id,
  background = "main",
  onConfirm,
  confirmDisabled,
}: FullPageModalProps) => {
  const modalRef = useRef<HTMLDivElement | null>(null);
  useFocusHandoff(isOpen, modalRef);
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  useEffect(() => {
    // Escape belongs to the topmost modal: a dialog opened over this page
    // closes alone instead of taking the whole page (and its input) with it.
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isOpen) handleModalKeyDown(e, modalRef.current, { onClose, onConfirm, confirmDisabled });
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose, onConfirm, confirmDisabled]);

  if (!isOpen) return null;

  // Only the "scrim" backdrop is click-to-close — it's the only variant that
  // reads as a dismissible overlay behind a centred card. The opaque
  // "main"/"container" full-page takeovers (edit forms, etc.) have no "outside"
  // to click and shouldn't lose in-progress input to a stray click.
  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (background === "scrim" && e.target === e.currentTarget) {
      onClose?.();
    }
  };

  return (
    <Portal id="modal-portal">
      <div
        ref={modalRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        className={styles.modal}
        data-state="open"
        data-background={background}
        onClick={handleBackdropClick}
      >
        {children}
      </div>
    </Portal>
  );
};
