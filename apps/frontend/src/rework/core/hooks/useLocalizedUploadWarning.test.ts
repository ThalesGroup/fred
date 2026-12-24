// @vitest-environment happy-dom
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

// Pins the locale-fallback contract of the upload warning banner
// (MIGR-01.01): active language first, then "en", then hidden — so a
// deployment configuring only "en" still shows its notice to "fr" users, and
// a deployment configuring nothing renders nothing anywhere.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { UploadWarning } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { resolveUploadWarningMessage, useLocalizedUploadWarning } from "./useLocalizedUploadWarning";
import { uploadWarningSignature, useUploadWarningAcknowledgement } from "./useUploadWarningAcknowledgement";

const response = vi.hoisted(() => ({
  warning: null as UploadWarning | null,
  language: "en",
}));
vi.mock("../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMeQuery: () => ({ data: { upload_warning: response.warning } }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: response.language } }),
}));

const warning: UploadWarning = {
  severity: "warning",
  messages: { en: "Do not upload classified documents.", fr: "Ne téléversez pas de documents classifiés." },
};

describe("resolveUploadWarningMessage", () => {
  it("picks the message matching the active language", () => {
    expect(resolveUploadWarningMessage(warning, "fr")).toBe("Ne téléversez pas de documents classifiés.");
  });

  it("strips the region subtag from i18next language tags", () => {
    expect(resolveUploadWarningMessage(warning, "fr-FR")).toBe("Ne téléversez pas de documents classifiés.");
  });

  it("falls back to en when the active language has no entry", () => {
    expect(resolveUploadWarningMessage(warning, "de")).toBe("Do not upload classified documents.");
  });

  it("returns null when neither the language nor en is configured", () => {
    expect(resolveUploadWarningMessage({ severity: "info", messages: { fr: "..." } }, "de")).toBeNull();
  });

  it("returns null when no warning is configured", () => {
    expect(resolveUploadWarningMessage(null, "fr")).toBeNull();
  });
});

// The chat-attachments acknowledgement is stored against this signature: it
// must be stable for an unchanged config (ack survives reloads) and change
// whenever the deployer edits the notice (everyone is re-prompted).
describe("uploadWarningSignature", () => {
  it("is stable for an identical warning", () => {
    expect(uploadWarningSignature(warning)).toBe(uploadWarningSignature({ ...warning }));
  });

  it("changes when the message content changes", () => {
    const edited: UploadWarning = { ...warning, messages: { ...warning.messages, en: "New rules apply." } };
    expect(uploadWarningSignature(edited)).not.toBe(uploadWarningSignature(warning));
  });

  it("changes when the severity changes", () => {
    expect(uploadWarningSignature({ ...warning, severity: "error" })).not.toBe(uploadWarningSignature(warning));
  });
});

// Exercise the real localStorage hook: a reload preserves acceptance, but an
// operator's edited notice requires it again, independently of the UI locale.
describe("authenticated upload warning", () => {
  it("shares the localized notice and persists acknowledgement by content", () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.localStorage.clear();
    const container = document.createElement("div");
    let root = createRoot(container);
    let current: ReturnType<typeof useUploadWarningAcknowledgement>;
    let message: string | null = null;
    function Host() {
      current = useUploadWarningAcknowledgement();
      message = useLocalizedUploadWarning().uploadWarningMessage;
      return null;
    }
    const render = () => act(() => root.render(createElement(Host)));
    try {
      response.warning = null;
      render();
      expect(message).toBeNull();
      expect(current!.requiresAcknowledgement).toBe(false);

      response.warning = warning;
      render();
      expect(message).toBe(warning.messages.en);
      expect(current!.requiresAcknowledgement).toBe(true);
      act(() => current!.acknowledge());
      expect(current!.requiresAcknowledgement).toBe(false);

      act(() => root.unmount());
      root = createRoot(container);
      render();
      expect(current!.requiresAcknowledgement).toBe(false);
      response.language = "fr-FR";
      render();
      expect(message).toBe(warning.messages.fr);
      expect(current!.requiresAcknowledgement).toBe(false);

      response.warning = { ...warning, messages: { ...warning.messages, en: "Updated notice" } };
      render();
      expect(current!.requiresAcknowledgement).toBe(true);
      act(() => current!.acknowledge());
      response.warning = { ...response.warning, severity: "error" };
      render();
      expect(current!.requiresAcknowledgement).toBe(true);
    } finally {
      act(() => root.unmount());
      window.localStorage.clear();
      response.warning = null;
      response.language = "en";
    }
  });
});
