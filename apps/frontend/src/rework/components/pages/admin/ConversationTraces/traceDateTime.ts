// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { formatLocalDate, formatLocalTime } from "@rework/utils/formatDateTime";

export function formatTraceDate(date: Date, withTime = false, { seconds = true } = {}): string {
  const day = formatLocalDate(date, date.getFullYear() !== new Date().getFullYear());
  return withTime ? `${day} ${formatLocalTime(date, seconds)}` : day;
}

export function traceCatalogTimestampFormatter(language: string, { milliseconds = false } = {}) {
  const baseLanguage = language.split("-")[0];
  const isEnglish = baseLanguage === "en";
  const locale = isEnglish ? "en-GB" : baseLanguage === "fr" ? "fr-FR" : language;
  const date = new Intl.DateTimeFormat(locale, {
    day: isEnglish ? "numeric" : "2-digit",
    month: isEnglish ? "short" : "2-digit",
    year: "numeric",
  });
  const timeOptions = {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: milliseconds ? 3 : undefined,
    hourCycle: "h23",
  } as const;
  const time = new Intl.DateTimeFormat(locale, timeOptions);
  return (value: string) => {
    const timestamp = new Date(value);
    return { day: date.format(timestamp), clock: time.format(timestamp) };
  };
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
