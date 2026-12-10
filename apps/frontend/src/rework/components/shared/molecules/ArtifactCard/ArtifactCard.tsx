// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from "react";
import Button from "@shared/atoms/Button/Button";
import Icon, { type IconProps } from "@shared/atoms/Icon/Icon";
import styles from "./ArtifactCard.module.css";

type ArtifactCardProps = {
  title: string;
  ariaLabel: string;
  icon: IconProps["type"];
  openLabel: string;
  openAriaLabel?: string;
  openAlignment?: "end";
  onOpen: () => void;
  tools?: ReactNode;
  status?: ReactNode;
  caption?: string;
};

export default function ArtifactCard({
  title,
  ariaLabel,
  icon,
  openLabel,
  openAriaLabel,
  openAlignment,
  onOpen,
  tools,
  status,
  caption,
}: ArtifactCardProps) {
  return (
    <div className={styles.card} role="note" aria-label={ariaLabel}>
      <div className={styles.header}>
        <span className={styles.icon} aria-hidden>
          <Icon category="outlined" type={icon} />
        </span>
        <span className={styles.title} title={title}>
          {title}
        </span>
        {tools && <div className={styles.tools}>{tools}</div>}
      </div>
      {status && <div>{status}</div>}
      <div className={openAlignment === "end" ? `${styles.footer} ${styles.footerEnd}` : styles.footer}>
        {caption && <span className={styles.caption}>{caption}</span>}
        <Button
          color="primary"
          variant="text"
          size="small"
          icon={{ category: "outlined", type: icon }}
          aria-label={openAriaLabel}
          onClick={onOpen}
        >
          {openLabel}
        </Button>
      </div>
    </div>
  );
}
