// @vitest-environment jsdom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ImagesAvailability, PlatformImageLibrariesResponseRead } from "./api/pptBuilderCapabilityOpenApi";

const state = vi.hoisted(() => ({
  availability: { available: true, max_upload_bytes: 64 * 1024 * 1024 } as ImagesAvailability,
  platform: undefined as PlatformImageLibrariesResponseRead | undefined,
  reset: vi.fn(),
  showError: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options?.name ? `${key}(${options.name})` : key),
  }),
}));
vi.mock("react-redux", () => ({ useSelector: () => "/pod" }));
vi.mock("../useCapabilityRouted", () => ({ useCapabilityRouted: () => true }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: state.showError }) }));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialog", () => ({
  ConfirmationDialog: ({ open, onConfirm, message }: { open: boolean; onConfirm: () => void; message: string }) =>
    open ? (
      <div role="dialog">
        {message}
        <button onClick={onConfirm}>confirm</button>
      </div>
    ) : null,
}));
vi.mock("./api/pptBuilderCapabilityApi", () => ({ CAPABILITY_ID: "ppt_builder" }));
vi.mock("../../../../security/KeycloakService", () => ({ KeyCloakService: { GetToken: () => "token" } }));
vi.mock("../../../../common/platformAccess", () => ({ handlePlatformAccessResponse: vi.fn() }));
vi.mock("./api/pptBuilderCapabilityOpenApi", () => ({
  useGetPptBuilderImagesAvailableQuery: () => ({ data: state.availability }),
  useGetPptBuilderAgentImagesQuery: () => ({}),
  useGetPptBuilderPlatformImagesQuery: () => ({
    data: state.platform,
    refetch: vi.fn().mockResolvedValue(undefined),
  }),
  useDeletePptBuilderPlatformImagesMutation: () => [
    (args: unknown) => {
      state.reset(args);
      return { unwrap: () => Promise.resolve() };
    },
    {},
  ],
}));

import { PptBuilderAgentImages, PptBuilderPlatformImages } from "./PptBuilderImageLibrary";

const K = "capability.ppt_builder.images";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(element: ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(() => root.render(element));
}

const agentCard = (props: { configValues?: Record<string, unknown>; onConfigChange?: () => void } = {}) => (
  <PptBuilderAgentImages
    teamId="team"
    agentInstanceId="agent"
    ownTemplate
    disabled={false}
    configValues={props.configValues ?? {}}
    assetFiles={{}}
    onConfigChange={props.onConfigChange ?? vi.fn()}
    onAssetFileChange={vi.fn()}
  />
);

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  state.availability = { available: true, max_upload_bytes: 64 * 1024 * 1024 };
  state.platform = undefined;
});

it("discards the failed replacement while presenting the active library separately", async () => {
  state.platform = {
    active: { preparation_id: "active", filename: "active.zip", state: "succeeded" },
    candidate: {
      preparation_id: "candidate",
      filename: "replacement.zip",
      state: "failed",
      error: "The image library holds no usable image",
      error_code: "no_usable_image",
      rejected: [{ name: "broken.png", code: "not_an_image", reason: "unreadable" }],
    },
  };
  await render(<PptBuilderPlatformImages canManage />);
  expect(host.textContent).toContain("active.zip");
  expect(host.textContent).toContain("replacement.zip");
  expect(host.textContent).toContain(`${K}.reasons.not_an_image`);
  expect(host.textContent).toContain(`${K}.errors.no_usable_image`);
  expect(host.textContent).not.toContain("holds no usable image");
  const discard = host.querySelector<HTMLButtonElement>(`[aria-label="${K}.discardReplacement"]`);
  expect(discard).not.toBeNull();
  await act(() => discard?.click());
  expect(state.reset).toHaveBeenCalledWith({ preparationId: "candidate", candidate: true });
});

it("asks before removing the library in use", async () => {
  state.platform = { active: { preparation_id: "active", filename: "a.zip", state: "succeeded" } };
  await render(<PptBuilderPlatformImages canManage />);
  await act(() => host.querySelector<HTMLButtonElement>(`[aria-label="${K}.remove"]`)?.click());
  expect(state.reset).not.toHaveBeenCalled();
  const dialog = host.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain(`${K}.removeConfirm.message(a.zip)`);
  await act(async () => dialog?.querySelector("button")?.click());
  expect(state.reset).toHaveBeenCalledWith({ preparationId: "active", candidate: false });
});

it("refuses a ZIP above the limit before uploading it", async () => {
  await render(<PptBuilderPlatformImages canManage />);
  expect(host.textContent).toContain(`${K}.limit`);
  const input = host.querySelector<HTMLInputElement>('input[type="file"]');
  const big = new File(["x"], "big.zip");
  Object.defineProperty(big, "size", { value: 65 * 1024 * 1024 });
  Object.defineProperty(input, "files", { value: [big] });
  await act(() => input?.dispatchEvent(new Event("change", { bubbles: true })));
  expect(state.showError).toHaveBeenCalledWith({ summary: `${K}.tooLarge` });
});

it("shows an announced status while the platform ZIP uploads", async () => {
  let answer: (response: Response) => void = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
  );
  await render(<PptBuilderPlatformImages canManage />);
  const input = host.querySelector<HTMLInputElement>('input[type="file"]');
  Object.defineProperty(input, "files", { value: [new File(["x"], "library.zip")] });
  await act(() => input?.dispatchEvent(new Event("change", { bubbles: true })));
  expect(host.querySelector('[role="status"]')?.textContent).toContain(`${K}.uploading`);
  await act(async () => answer(new Response(JSON.stringify({}), { status: 200 })));
  expect(host.textContent).not.toContain(`${K}.uploading`);
});

it("shows the upload limit before the agent has its own ZIP", async () => {
  await render(agentCard());
  expect(host.textContent).toContain(`${K}.limit`);
});

it("hides the agent ZIP picker when shared preparation is disabled", async () => {
  state.availability = { available: false };
  await render(agentCard());
  expect(host.querySelector('input[type="file"]')).toBeNull();
});

it("can remove a saved agent ZIP while the catalogue is unavailable", async () => {
  const change = vi.fn();
  await render(agentCard({ configValues: { images_sha256: "selected" }, onConfigChange: change }));
  const remove = host.querySelector<HTMLButtonElement>(`[aria-label="${K}.remove"]`);
  expect(remove).not.toBeNull();
  await act(() => remove?.click());
  expect(change).toHaveBeenCalledWith("images_sha256", null);
});
