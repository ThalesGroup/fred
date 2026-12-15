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

// The platform image library card: the library in use and a newer upload are
// shown apart, and removing the library in use asks first.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageLibraryResponseRead } from "./api/pptBuilderCapabilityOpenApi";

const h = vi.hoisted(() => ({
  data: undefined as ImageLibraryResponseRead | undefined,
  reset: vi.fn(),
  refetch: vi.fn(),
  showError: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options?.name ? `${key}(${options.name})` : key),
  }),
}));
vi.mock("react-redux", () => ({ useSelector: () => "/pod/capabilities/ppt_builder" }));
vi.mock("../useCapabilityRouted", () => ({ useCapabilityRouted: () => true }));
vi.mock("./api/pptBuilderCapabilityApi", () => ({ CAPABILITY_ID: "ppt_builder" }));
vi.mock("./api/pptBuilderCapabilityOpenApi", () => ({
  useGetPptBuilderPlatformImagesQuery: () => ({ data: h.data, isError: false, refetch: h.refetch }),
  useGetPptBuilderAgentImagesQuery: () => ({ data: undefined, isError: false }),
  useDeletePptBuilderPlatformImagesMutation: () => [
    () => {
      h.reset();
      return Promise.resolve({});
    },
    { isLoading: false },
  ],
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: h.showError }) }));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialog", () => ({
  ConfirmationDialog: ({ open, onConfirm, message }: { open: boolean; onConfirm: () => void; message: string }) =>
    open ? (
      <div role="dialog">
        {message}
        <button onClick={onConfirm}>confirm</button>
      </div>
    ) : null,
}));

import { PptBuilderAgentImages, PptBuilderPlatformImages } from "./PptBuilderImageLibrary";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const K = "capability.ppt_builder.images";
let container: HTMLDivElement;
let root: Root;

const render = () =>
  act(() => {
    root.render(<PptBuilderPlatformImages canManage />);
  });

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  h.reset.mockClear();
  h.data = {
    filename: "a.zip",
    images: [{ id: "img_1", path: "logo", member: "0000.png", width: 1, height: 1 }],
    rejected: [{ name: "notes.txt", code: "unsupported_format", reason: "unsupported format" }],
    rejected_count: 1,
    replacement: { filename: "b.zip", state: "failed", error: "boom" },
    max_upload_bytes: 50 * 1024 * 1024,
  };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("PptBuilderPlatformImages", () => {
  it("shows the library in use apart from a failed replacement, with translated reasons", () => {
    render();
    const text = container.textContent ?? "";
    expect(text).toContain("a.zip");
    expect(text).toContain(`${K}.replacementFailed(b.zip) boom`);
    expect(text).toContain(`notes.txt — ${K}.reasons.unsupported_format`);
    expect(text).toContain(`${K}.limit`);
  });

  it("asks before removing the library in use", async () => {
    render();
    const remove = container.querySelector(`[aria-label="${K}.remove"]`) as HTMLButtonElement;
    act(() => remove.click());
    expect(h.reset).not.toHaveBeenCalled();
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(`${K}.removeConfirm.message(a.zip)`);
    await act(async () => (dialog?.querySelector("button") as HTMLButtonElement).click());
    expect(h.reset).toHaveBeenCalledOnce();
  });

  it("refuses a ZIP above the limit before uploading it", () => {
    render();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const big = new File(["x"], "big.zip");
    Object.defineProperty(big, "size", { value: 51 * 1024 * 1024 });
    Object.defineProperty(input, "files", { value: [big] });
    act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(h.showError).toHaveBeenCalledWith({ summary: `${K}.tooLarge` });
  });
});

describe("PptBuilderAgentImages", () => {
  it("shows the upload limit before the agent has its own ZIP", () => {
    act(() => {
      root.render(
        <PptBuilderAgentImages
          teamId="t"
          agentInstanceId="a"
          disabled={false}
          configValues={{}}
          onConfigChange={vi.fn()}
          assetFiles={{}}
          onAssetFileChange={vi.fn()}
          ownTemplate
        />,
      );
    });
    expect(container.textContent).toContain(`${K}.limit`);
  });
});
