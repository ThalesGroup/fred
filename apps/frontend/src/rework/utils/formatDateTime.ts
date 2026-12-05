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

interface FormatDateTimeOptions {
  /** Append `:ss`. For a list where two entries can share a minute — a page's
   *  revision history — the minute alone does not say which came first. */
  seconds?: boolean;
}

const pad = (value: number) => String(value).padStart(2, "0");

export function formatLocalDate(date: Date, withYear: boolean): string {
  const day = `${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
  return withYear ? `${day}/${pad(date.getFullYear() % 100)}` : day;
}

export function formatLocalTime(date: Date, withSeconds: boolean): string {
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return withSeconds ? `${time}:${pad(date.getSeconds())}` : time;
}

/** Date + time for a table cell, e.g. `formatDateTime("2026-07-27T15:02:00Z")` -> `"27/07/26 - 15:02"`. */
export function formatDateTime(iso: string | null | undefined, options: FormatDateTimeOptions = {}): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return `${formatLocalDate(date, true)} - ${formatLocalTime(date, options.seconds ?? false)}`;
}
