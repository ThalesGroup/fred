// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { formatLocalDate, formatLocalTime } from "@rework/utils/formatDateTime";

export function formatTraceDate(date: Date, withTime = false): string {
  const day = formatLocalDate(date, date.getFullYear() !== new Date().getFullYear());
  return withTime ? `${day} ${formatLocalTime(date, true)}` : day;
}
