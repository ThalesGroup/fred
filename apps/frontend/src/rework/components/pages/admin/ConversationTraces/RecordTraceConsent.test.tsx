// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ConversationTraceDetail } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { RecordTraceConsent } from "./RecordTraceConsent";

const record = vi.hoisted(() => vi.fn());
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useRecordTraceConsentMutation: () => [record, { isLoading: false }],
}));
vi.mock("@core/hooks/useConversationTraceAccess", () => ({
  useConversationTraceAccess: () => ({ organizationId: "organization" }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const cutoff = {
  exchange_id: "exchange",
  first_rank: 1,
  last_rank: 6,
  turn_number: 1,
  started_at: "2026-12-01T10:00:00Z",
};
const conversation = {
  session_id: "session",
  agent_display_name: "Assistant",
  has_failed_turn: false,
  space_kind: "team",
  team_id: "team",
  next_cursor: null,
  consent_version: "version-1",
  turns: [
    {
      ...cutoff,
      access: "masked",
      retained_cutoff: cutoff,
      outcome: "failed",
      availability: "captured",
      checkpoint_status: "unknown",
      call_ids: [],
    },
  ],
} as ConversationTraceDetail;

it("requires a source note and submits the immutable rank and version without sharing the title", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  record.mockReturnValue({ unwrap: () => Promise.resolve({}) });
  try {
    await act(async () => root.render(<RecordTraceConsent conversation={conversation} onConflict={vi.fn()} />));
    await act(async () => host.querySelector("button")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const confirm = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "manual.action",
    )!;
    expect(confirm.disabled).toBe(true);
    const note = dialog.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        note,
        "Owner agreed in support ticket 42",
      );
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(confirm.disabled).toBe(false);
    await act(async () => confirm.click());
    expect(record).toHaveBeenCalledExactlyOnceWith({
      organizationId: "organization",
      sessionId: "session",
      manualTraceConsentRequest: {
        exchange_id: "exchange",
        last_rank: 6,
        expected_version: "version-1",
        source_note: "Owner agreed in support ticket 42",
      },
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    record.mockClear();
  }
});
