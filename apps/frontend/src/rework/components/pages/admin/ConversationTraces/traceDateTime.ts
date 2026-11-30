// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { formatLocalDate, formatLocalTime } from "@rework/utils/formatDateTime";

export function formatTraceDate(date: Date, withTime = false, { seconds = true } = {}): string {
  const day = formatLocalDate(date, date.getFullYear() !== new Date().getFullYear());
  return withTime ? `${day} ${formatLocalTime(date, seconds)}` : day;
}

export function traceDayHeadingFormatter(language: string) {
  const locale = language.split("-")[0] === "en" ? "en-GB" : language;
  const heading = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" });
  const currentYear = new Date().getFullYear();
  return (date: Date) => {
    const year = date.getFullYear();
    const day = heading.format(date);
    return year === currentYear ? day : `${day} ${year}`;
  };
}
