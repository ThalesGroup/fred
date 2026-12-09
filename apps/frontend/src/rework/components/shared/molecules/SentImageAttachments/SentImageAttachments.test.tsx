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

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchAttachmentImagePreview } from "@core/utils/fetchAttachmentImagePreview";
import { UserMessage } from "../UserMessage/UserMessage";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { name?: string; count?: number }) =>
      [key, values?.name ?? values?.count].filter(Boolean).join(":"),
  }),
}));
vi.mock("@core/utils/fetchAttachmentImagePreview", () => ({ fetchAttachmentImagePreview: vi.fn() }));

const previews = vi.mocked(fetchAttachmentImagePreview);
const createObjectURL = vi.fn(() => "blob:preview");
const revokeObjectURL = vi.fn();
const attachments = [
  { attachment_id: "one", name: "chart.png", mime: "image/png" },
  { attachment_id: "two", name: "map.jpg", mime: "image/jpeg" },
  { attachment_id: "three", name: "river.png", mime: "image/png" },
  { attachment_id: "four", name: "sky.png", mime: "image/png" },
  { attachment_id: "notes", name: "notes.pdf", mime: "application/pdf" },
];
const source = new Map([
  ["one", { documentUid: "doc-one", sessionId: "session" }],
  ["two", { documentUid: "doc-two", sessionId: "session" }],
  ["three", { documentUid: "doc-three", sessionId: "session" }],
  ["four", { documentUid: "doc-four", sessionId: "session" }],
]);

let root: Root;
let mount: HTMLDivElement;
const observers = new Map<Element, (visible: boolean) => void>();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private element?: Element;

      constructor(private callback: IntersectionObserverCallback) {}

      observe(element: Element) {
        this.element = element;
        observers.set(element, (isIntersecting) => {
          this.callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        });
      }

      disconnect() {
        if (this.element) observers.delete(this.element);
      }
    },
  );
  mount = document.body.appendChild(document.createElement("div"));
  root = createRoot(mount);
});

afterEach(() => {
  act(() => root.unmount());
  mount.remove();
  vi.resetAllMocks();
  createObjectURL.mockReturnValue("blob:preview");
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="chatbot.sentImageAttachments.${label}"]`)!;

it("shows three real covers and opens a dialog with navigation for all the images", async () => {
  previews.mockResolvedValue(new Blob());
  await act(async () =>
    root.render(<UserMessage text="Compare these" attachments={attachments} imagePreviews={source} />),
  );
  const fan = button("openGallery:4");
  expect(mount.textContent).toContain("notes.pdf");
  expect(fan.parentElement?.nextElementSibling?.textContent).toContain("Compare these");
  expect(previews).not.toHaveBeenCalled();
  expect(fan.querySelectorAll("img")).toHaveLength(0);
  await act(async () => observers.get(fan)?.(true));
  expect(fan.querySelectorAll("img")).toHaveLength(3);
  expect(previews.mock.calls.map(([request]) => request.documentUid)).toEqual(["doc-one", "doc-two", "doc-three"]);

  await act(async () => fan.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
  expect(dialog?.querySelector('img[alt="chart.png"]')).toBeTruthy();
  expect(dialog?.querySelectorAll("button[aria-pressed]")).toHaveLength(4);
  expect(previews).toHaveBeenCalledTimes(3);

  await act(async () => button("next").click());
  expect(dialog?.querySelector('img[alt="map.jpg"]')).toBeTruthy();
  expect(button("select:map.jpg").getAttribute("aria-pressed")).toBe("true");
  await act(async () => button("select:sky.png").click());
  expect(dialog?.querySelector('img[alt="sky.png"]')).toBeTruthy();
  expect(previews.mock.calls.filter(([request]) => request.documentUid === "doc-four")).toHaveLength(1);

  act(() => dialog?.parentElement?.click());
  expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  expect(document.activeElement).toBe(fan);
});

it("cancels a preview when its conversation changes and ignores late bytes", async () => {
  let release!: (blob: Blob) => void;
  previews.mockReturnValue(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  await act(async () =>
    root.render(<UserMessage text="One image" attachments={attachments.slice(0, 1)} imagePreviews={source} />),
  );
  const thumbnail = button("open:chart.png");
  await act(async () => observers.get(thumbnail)?.(true));
  const signal = previews.mock.calls[0][1];
  act(() => root.render(<UserMessage text="Another conversation" />));
  expect(signal.aborted).toBe(true);
  await act(async () => release(new Blob()));
  expect(createObjectURL).not.toHaveBeenCalled();
});

it("keeps images without a preview out of the bubble and shows them in the image viewer", async () => {
  previews.mockResolvedValue(new Blob());
  const mixed = [{ attachment_id: "old", name: "archived.JPG", mime: null }, ...attachments];
  await act(async () => root.render(<UserMessage text="Review this" attachments={mixed} imagePreviews={source} />));
  const fan = button("openGallery:5");
  const bubble = fan.parentElement?.nextElementSibling;
  expect(bubble?.textContent).toContain("notes.pdf");
  expect(bubble?.textContent).not.toContain("archived.JPG");
  await act(async () => observers.get(fan)?.(true));
  expect(fan.querySelectorAll("img")).toHaveLength(3);

  await act(async () => fan.click());
  const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
  expect(dialog?.querySelector('img[alt="chart.png"]')).toBeTruthy();
  const archived = button("selectUnavailable:archived.JPG");
  await act(async () => {
    archived.focus();
    archived.click();
  });
  expect(dialog?.querySelector('[role="status"]')?.textContent).toContain("chatbot.sentImageAttachments.unavailable");

  const hydrated = new Map(source).set("old", { documentUid: "doc-old", sessionId: "session" });
  await act(async () => root.render(<UserMessage text="Review this" attachments={mixed} imagePreviews={hydrated} />));
  expect(dialog?.querySelector('img[alt="archived.JPG"]')).toBeTruthy();
  expect(document.activeElement).toBe(archived);
});

it("marks deleted thumbnails and keeps the fan when all its images are deleted", async () => {
  previews.mockResolvedValue(new Blob());
  const render = (imagePreviews: typeof source, sessionAttachmentIds: ReadonlySet<string>) =>
    act(async () =>
      root.render(
        <UserMessage
          text="Review this"
          attachments={attachments}
          imagePreviews={imagePreviews}
          sessionAttachmentIds={sessionAttachmentIds}
        />,
      ),
    );
  await render(source, new Set(attachments.map(({ attachment_id }) => attachment_id)));
  const fan = button("openGallery:4");
  await act(async () => observers.get(fan)?.(true));
  await act(async () => fan.click());
  const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');

  const remaining = new Map(source);
  remaining.delete("two");
  await render(remaining, new Set([...remaining.keys(), "notes"]));
  const deletedImage = button("selectDeleted:map.jpg");
  expect(deletedImage.textContent).toBe("broken_image");
  await act(async () => deletedImage.click());
  expect(dialog?.querySelector('[role="status"]')?.textContent).toContain("chatbot.sentImageAttachments.deleted");

  previews.mockClear();
  await render(new Map(), new Set(["notes"]));
  act(() => dialog?.parentElement?.click());
  expect(document.activeElement).toBe(fan);
  expect(button("openDeletedGallery:4")).toBe(fan);
  expect(fan.parentElement?.textContent).toContain("chatbot.sentImageAttachments.allDeleted");
  expect(fan.querySelectorAll("[data-position]")).toHaveLength(3);
  expect(fan.querySelector('[data-position="0"] .material-symbols-outlined')?.textContent).toBe("broken_image");

  await act(async () => fan.click());
  expect(button("selectDeleted:chart.png").getAttribute("aria-pressed")).toBe("true");
  expect(previews).not.toHaveBeenCalled();
});

it("retries a failed thumbnail when the user opens the viewer", async () => {
  previews.mockRejectedValueOnce(new Error("Preview unavailable")).mockResolvedValue(new Blob());
  await act(async () =>
    root.render(<UserMessage text="One image" attachments={attachments.slice(0, 1)} imagePreviews={source} />),
  );
  const thumbnail = button("open:chart.png");
  await act(async () => observers.get(thumbnail)?.(true));
  expect(thumbnail.querySelector("img")).toBeNull();

  await act(async () => thumbnail.click());
  expect(previews).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[aria-modal="true"] img[alt="chart.png"]')).toBeTruthy();
});
