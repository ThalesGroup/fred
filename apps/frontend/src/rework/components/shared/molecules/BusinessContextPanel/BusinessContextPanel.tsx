// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import type { SpaceContextSection } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import ChatSidePanel from "../ChatSidePanel/ChatSidePanel";
import { MarkdownRenderer } from "../MarkdownRenderer/MarkdownRenderer";
import styles from "./BusinessContextPanel.module.css";

interface BusinessContextPanelProps {
  open: boolean;
  onClose: () => void;
  /** Levels of the conversation's space chain that have a context, organization first. */
  sections: SpaceContextSection[];
}

/** Read-only view of the business contexts every agent of this space receives. */
export function BusinessContextPanel({ open, onClose, sections }: BusinessContextPanelProps) {
  const { t } = useTranslation();
  return (
    <ChatSidePanel
      open={open}
      onClose={onClose}
      title={t("rework.businessContext.title")}
      persistKey="business-context-panel"
    >
      <div className={styles.sections}>
        <span className={styles.intro}>{t("rework.businessContext.intro")}</span>
        {sections.map((section) => (
          <section key={section.space_id} className={styles.section} aria-label={section.name}>
            <span className={styles.heading}>
              <span className={styles.level}>{t(`rework.spaceContext.label.${section.kind}`)}</span>
              <span className={styles.name}>{section.name}</span>
            </span>
            <MarkdownRenderer text={section.text ?? ""} externalImagesAsLinks />
          </section>
        ))}
      </div>
    </ChatSidePanel>
  );
}
