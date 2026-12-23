// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import Icon from "../Icon/Icon";
import styles from "./DefaultLabel.module.css";

export default function DefaultLabel({ label }: { label: string }) {
  return (
    <span className={styles.defaultLabel}>
      <Icon category="outlined" type="check" />
      {label}
    </span>
  );
}
