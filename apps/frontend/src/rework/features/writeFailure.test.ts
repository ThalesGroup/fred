// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import i18next from "i18next";
import { expect, it } from "vitest";
import en from "../../locales/en/translation.json";
import fr from "../../locales/fr/translation.json";
import { writeFailure, writeRefusal } from "./writeFailure";

const CODES = [
  "processing_active",
  "retrieval_pending",
  "version_pending",
  "extension_changed",
  "knowledge_base_managed",
  "upload_timeout",
  "content_changed",
  "draft_not_found",
  "transfer_capacity",
  "idempotency_conflict",
  "not_found",
  "dependency_unavailable",
  "quota_exceeded",
  "name_conflict",
  "conflict",
  "file_too_large",
  "folder_not_empty",
  "upload_pending",
  "upload_in_progress",
  "upload_interrupted",
  "upload_expired",
  "access_changed",
  "forbidden",
  "interrupted",
  "invalid",
  "invalid_fields",
  "process_refused",
  "folder_cycle",
  "move_too_large",
  "other_space",
  "corpus_reindex_running",
];

const translator = async (translation: object) => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "x", resources: { x: { translation } } });
  return i18n.t;
};

it("words every code the same way in both languages, and only those", () => {
  const variants = [
    "knowledge_base_managed_folder",
    "processing_active_folder",
    "content_changed_agent",
    "invalid_agent",
    "other",
  ];
  for (const locale of [en, fr]) {
    expect(Object.keys(locale.rework.writeFailure).sort()).toEqual([...CODES, ...variants].sort());
  }
});

it("gives each code its own sentence, the folder and agent variants, and a fallback", async () => {
  const t = await translator(en);
  const words = en.rework.writeFailure as Record<string, string>;
  for (const code of CODES) expect(writeFailure(code, t)).toBe(words[code]);
  expect(writeFailure("knowledge_base_managed", t, { folder: true })).toBe(words.knowledge_base_managed_folder);
  expect(writeFailure("processing_active", t, { folder: true })).toBe(words.processing_active_folder);
  expect(writeFailure("name_conflict", t, { folder: true })).toBe(words.name_conflict);
  expect(writeFailure("content_changed", t, { agent: true })).toBe(words.content_changed_agent);
  expect(writeFailure("quota_exceeded", t, { agent: true })).toBe(words.quota_exceeded);
  expect(writeFailure("unheard_of", t)).toBe(words.other);
  expect(writeFailure(undefined, t)).toBe(words.other);
  expect(writeRefusal({ status: 429, data: { code: "transfer_capacity" } }, t)).toBe(words.transfer_capacity);
  expect(writeRefusal({ status: "FETCH_ERROR" }, t)).toBe(words.other);
});
