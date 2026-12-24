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

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useMeQuery } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { UploadWarning } from "../../../slices/controlPlane/controlPlaneOpenApi";

type LocalizedUploadWarning = {
  uploadWarning: UploadWarning | null;
  uploadWarningMessage: string | null;
};

/**
 * Resolve one deployer-configured locale map ({locale → text}) for an i18next
 * language tag ("fr-FR" → "fr"), falling back to "en", then to nothing.
 *
 * The single home of the locale-fallback contract: the deployer-configured
 * `upload_warning` and the admin-authored platform announcements both
 * resolve their texts through this — do not duplicate the chain at a
 * call site.
 */
export function resolveLocalizedText(
  map: { [locale: string]: string } | undefined | null,
  language: string | undefined,
): string | null {
  if (!map) return null;
  return map[language?.split("-")[0] ?? "en"] ?? map["en"] ?? null;
}

/**
 * Resolve the warning message for an i18next language tag ("fr-FR" → "fr"),
 * falling back to "en", then to nothing (banner hidden).
 *
 * Exported separately so the fallback contract is unit-testable without
 * mocking the current-user query or i18next.
 */
export function resolveUploadWarningMessage(
  uploadWarning: UploadWarning | null,
  language: string | undefined,
): string | null {
  return resolveLocalizedText(uploadWarning?.messages, language);
}

/** Deployment notice from the authenticated current-user response, shared by both upload surfaces. */
export function useLocalizedUploadWarning(): LocalizedUploadWarning {
  const { i18n } = useTranslation();
  const { data } = useMeQuery(undefined, { refetchOnMountOrArgChange: 60 });
  const uploadWarning = data?.upload_warning ?? null;

  return useMemo(
    () => ({
      uploadWarning,
      uploadWarningMessage: resolveUploadWarningMessage(uploadWarning, i18n.language),
    }),
    [i18n.language, uploadWarning],
  );
}
