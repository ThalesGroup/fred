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

// Regression coverage: each attachment row used to be one <button> wrapping the
// delete IconButton - invalid HTML that React flags as a hydration error. The
// preview target and the delete control must stay siblings.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAttachmentImagePreview } from "@core/utils/fetchAttachmentImagePreview";
import type { SessionAttachment } from "@rework/types/attachments";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../InlineDrawer/InlineDrawer", () => ({
  InlineDrawer: ({ children }: { children: React.ReactNode }) => <aside>{children}</aside>,
}));
vi.mock("@shared/molecules/UploadWarningBanner/UploadWarningBanner", () => ({
  default: () => null,
}));
vi.mock("@core/utils/fetchAttachmentImagePreview", () => ({ fetchAttachmentImagePreview: vi.fn() }));

import { SessionAttachmentsDrawer } from "./SessionAttachmentsDrawer";

const attachment: SessionAttachment = {
  attachmentId: "att-1",
  name: "diff_main_swift.md",
  mime: "text/markdown",
  sizeBytes: 1024,
  summaryMd: "# summary",
  documentUid: "doc-1",
};
const image: SessionAttachment = {
  attachmentId: "att-image",
  name: "screenshot.png",
  mime: "application/octet-stream",
  summaryMd: "Image description",
  documentUid: "doc-image",
};
const fetchPreview = vi.mocked(fetchAttachmentImagePreview);

let container: HTMLDivElement;
let root: Root;

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
  fetchPreview.mockReset();
});

function renderDrawer(
  onDelete = vi.fn(),
  readOnly = false,
  attachments = [attachment],
  pendingCleanup: Pick<SessionAttachment, "attachmentId" | "name">[] = [],
) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <SessionAttachmentsDrawer
        sessionId="conversation"
        readOnly={readOnly}
        open
        onClose={() => {}}
        attachments={attachments}
        pendingCleanup={pendingCleanup}
        onDelete={onDelete}
      />,
    );
  });
  return onDelete;
}

function click(element: Element | null) {
  act(() => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

const preview = () => document.querySelector('[role="dialog"][aria-modal="true"]');

describe("SessionAttachmentsDrawer - attachment row markup", () => {
  it("never nests the delete button inside the preview button", () => {
    renderDrawer();

    expect(container.querySelectorAll("button")).toHaveLength(2);
    expect(container.querySelector("button button")).toBeNull();
  });

  it("opens the preview when the attachment itself is clicked", () => {
    renderDrawer();

    click(container.querySelector("button"));

    expect(preview()?.textContent).toContain("summary");
    expect(fetchPreview).not.toHaveBeenCalled();
  });

  it("deletes without opening the preview when the delete button is clicked", () => {
    const onDelete = renderDrawer();

    click(container.querySelector('button[aria-label="chatbot.sessionAttachments.deleteAria"]'));

    expect(onDelete).toHaveBeenCalledWith("att-1");
    expect(preview()).toBeNull();
  });
  it("keeps the preview accessible without a delete action in a read-only conversation", () => {
    const onDelete = renderDrawer(vi.fn(), true);
    expect(container.querySelector('button[aria-label="chatbot.sessionAttachments.deleteAria"]')).toBeNull();
    click(container.querySelector("button"));
    expect(preview()).toBeTruthy();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("retries cleanup without offering a preview of the removed file", () => {
    const onDelete = renderDrawer(vi.fn(), true, [], [{ attachmentId: "removed", name: "photo.png" }]);
    expect(container.textContent).toContain("photo.png");
    expect(container.textContent).toContain("chatbot.sessionAttachments.cleanupPending");
    expect(container.querySelectorAll("button")).toHaveLength(1);

    click(container.querySelector('button[aria-label="chatbot.sessionAttachments.retryCleanupAria"]'));
    expect(onDelete).toHaveBeenCalledWith("removed");
    expect(preview()).toBeNull();
    expect(fetchPreview).not.toHaveBeenCalled();
  });
});

it("loads the image above its description on open and releases it on close", async () => {
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:attachment");
  const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL");
  fetchPreview.mockResolvedValue(new Blob());
  renderDrawer(vi.fn(), false, [image]);
  expect(fetchPreview).not.toHaveBeenCalled();

  await act(async () => container.querySelector("button")?.click());

  expect(fetchPreview).toHaveBeenCalledExactlyOnceWith(
    { documentUid: "doc-image", sessionId: "conversation" },
    expect.any(AbortSignal),
  );
  const displayedImage = preview()?.querySelector('img[alt="screenshot.png"]');
  expect(displayedImage?.getAttribute("src")).toBe("blob:attachment");
  expect(displayedImage?.nextElementSibling?.textContent).toContain("Image description");

  click(preview()?.querySelector('button[aria-label="chatbot.markdownPreview.closeAria"]') ?? null);
  expect(preview()).toBeNull();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:attachment");
});

it("shows the image description when the preview cannot be loaded", async () => {
  fetchPreview.mockRejectedValue(new Error("Preview unavailable"));
  renderDrawer(vi.fn(), true, [image]);

  await act(async () => container.querySelector("button")?.click());

  expect(preview()?.querySelector('img[alt="screenshot.png"]')).toBeNull();
  expect(preview()?.querySelector('[role="status"]')?.textContent).toContain(
    "chatbot.sentImageAttachments.unavailable",
  );
  expect(preview()?.textContent).toContain("Image description");
});
