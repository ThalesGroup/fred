// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionAttachment } from "@rework/types/attachments";
import { UserMessage } from "./UserMessage";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { attachmentsByMessageTime, toThreadMessages } from "@rework/components/pages/ManagedChatPage/toThreadMessages";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@rework/features/imports/managerImportRun", () => ({ managerActor: () => "actor" }));
vi.mock("@shared/organisms/DocumentViewer/ManagerPreviewImage", () => ({
  ManagerPreviewImage: ({ documentUid, sessionId, alt }: { documentUid: string; sessionId: string; alt: string }) => (
    <img data-document={documentUid} data-session={sessionId} alt={alt} />
  ),
}));
let root: Root;
let container: HTMLDivElement;
const images: SessionAttachment[] = Array.from({ length: 5 }, (_, i) => ({
  attachmentId: `d${i}`,
  documentUid: `d${i}`,
  sessionId: "s1",
  name: `image${i}.png`,
  mime: "image/png",
  status: "ready",
  summaryMd: "",
  previewPath: "image-preview.png",
}));
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.getElementById("modal-portal")?.remove();
});
it("limits the fan to three images, navigates every image, traps focus and restores its opener", () => {
  act(() => root.render(<UserMessage text="Look" attachments={images} />));
  expect(container.querySelectorAll("img")).toHaveLength(3);
  const opener = button("chatbot.sessionAttachments.openImages");
  opener.focus();
  act(() => opener.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelectorAll("img")).toHaveLength(1);
  expect(dialog.contains(document.activeElement)).toBe(true);
  act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })));
  expect(dialog.querySelector("img")?.getAttribute("data-document")).toBe("d4");
  act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(dialog.querySelector("img")?.getAttribute("data-document")).toBe("d0");
  act(() => button("chatbot.sessionAttachments.previousImage").click());
  expect(dialog.querySelector("img")?.getAttribute("data-document")).toBe("d4");
  const controls = dialog.querySelectorAll<HTMLButtonElement>("button");
  controls[controls.length - 1].focus();
  act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(controls[0]);
  act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(opener);
});
it("keeps unavailable names without reading a source ID and closes on session change", () => {
  const unavailable = {
    ...images[0],
    attachmentId: "unavailable",
    documentUid: undefined,
    availability: "unavailable" as const,
  };
  act(() => root.render(<UserMessage text="Look" attachments={[unavailable]} />));
  act(() => button("chatbot.sessionAttachments.openImages").click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("image0.png");
  expect(document.querySelectorAll("img")).toHaveLength(0);
  act(() => root.render(<UserMessage text="Other" attachments={[{ ...images[0], sessionId: "s2" }]} />));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("renders temporal image matches as chips only, explicit empty references as nothing, and canonical references as a gallery", () => {
  const inventory = [{ ...images[0], createdAt: "2026-12-01T10:00:00Z" }];
  const message: ChatMessage = {
    session_id: "s1",
    exchange_id: "e1",
    rank: 0,
    timestamp: "2026-12-01T11:00:00Z",
    role: "user",
    channel: "final",
    parts: [{ type: "text", text: "Look" }],
  };
  const fallback = attachmentsByMessageTime(message.timestamp, inventory);
  const renderMessage = (current: ChatMessage) => {
    const [row] = toThreadMessages([current], false, fallback, inventory, true);
    act(() => root.render(<UserMessage text={row.text} attachments={row.attachments} />));
  };
  renderMessage(message);
  expect(container.textContent).toContain("image0.png");
  expect(container.querySelector("img")).toBeNull();
  expect(button("chatbot.sessionAttachments.openImages")).toBeNull();
  renderMessage({ ...message, metadata: { extras: { attachments: [] } } });
  expect(container.textContent).not.toContain("image0.png");
  expect(container.querySelector("img")).toBeNull();
  expect(button("chatbot.sessionAttachments.openImages")).toBeNull();
  renderMessage({
    ...message,
    metadata: {
      extras: { attachments: [{ document_id: "d0", content_id: "content", name: "image0.png", mime: "image/png" }] },
    },
  });
  expect(container.querySelector("img")?.getAttribute("data-document")).toBe("d0");
  expect(button("chatbot.sessionAttachments.openImages")).not.toBeNull();
});
