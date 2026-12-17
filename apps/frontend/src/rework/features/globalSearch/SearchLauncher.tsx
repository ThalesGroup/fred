// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { isMacPlatform, useGlobalSearch } from "./GlobalSearch";
import styles from "./SearchLauncher.module.scss";

/** A search-field look-alike that opens the global search dialog, with its shortcut. */
export default function SearchLauncher() {
  const { t } = useTranslation();
  const search = useGlobalSearch();
  if (!search.available) return null;
  const shortcut = isMacPlatform() ? "⌘K" : "Ctrl K";
  return (
    <button
      type="button"
      className={styles.launcher}
      aria-haspopup="dialog"
      aria-keyshortcuts={isMacPlatform() ? "Meta+K" : "Control+K"}
      onClick={search.open}
    >
      <span className={styles.icon} aria-hidden="true">
        <Icon category="outlined" type="search" />
      </span>
      <span className={styles.label}>{t("rework.globalSearch.launcher")}</span>
      <kbd className={styles.keycap}>{shortcut}</kbd>
    </button>
  );
}
