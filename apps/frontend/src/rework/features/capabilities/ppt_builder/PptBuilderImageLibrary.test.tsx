// @vitest-environment jsdom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PlatformImageLibrariesResponse } from "./api/pptBuilderCapabilityOpenApi";

const state = vi.hoisted(() => ({
  available: true,
  platform: undefined as PlatformImageLibrariesResponse | undefined,
  reset: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-redux", () => ({ useSelector: () => "/pod" }));
vi.mock("../useCapabilityRouted", () => ({ useCapabilityRouted: () => true }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock("./api/pptBuilderCapabilityApi", () => ({ CAPABILITY_ID: "ppt_builder" }));
vi.mock("./api/pptBuilderCapabilityOpenApi", () => ({
  useGetPptBuilderImagesAvailableQuery: () => ({ data: state.available }),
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

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(element: ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(() => root.render(element));
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  state.available = true;
  state.platform = undefined;
});

it("discards the failed replacement while presenting the active library separately", async () => {
  state.platform = {
    active: { preparation_id: "active", filename: "active.zip", state: "succeeded" },
    candidate: {
      preparation_id: "candidate",
      filename: "replacement.zip",
      state: "failed",
      rejected: [{ name: "broken.png", reason: "unreadable" }],
    },
  };
  await render(<PptBuilderPlatformImages canManage />);
  expect(host.textContent).toContain("active.zip");
  expect(host.textContent).toContain("replacement.zip");
  expect(host.textContent).toContain("broken.png");
  const discard = host.querySelector<HTMLButtonElement>(
    '[aria-label="capability.ppt_builder.images.discardReplacement"]',
  );
  expect(discard).not.toBeNull();
  await act(() => discard?.click());
  expect(state.reset).toHaveBeenCalledWith({ preparationId: "candidate", candidate: true });
});

it("hides the agent ZIP picker when shared preparation is disabled", async () => {
  state.available = false;
  await render(
    <PptBuilderAgentImages
      teamId="team"
      agentInstanceId="agent"
      ownTemplate
      disabled={false}
      configValues={{}}
      assetFiles={{}}
      onConfigChange={vi.fn()}
      onAssetFileChange={vi.fn()}
    />,
  );
  expect(host.querySelector('input[type="file"]')).toBeNull();
});

it("can remove a saved agent ZIP while the catalogue is unavailable", async () => {
  const change = vi.fn();
  await render(
    <PptBuilderAgentImages
      teamId="team"
      agentInstanceId="agent"
      ownTemplate
      disabled={false}
      configValues={{ images_sha256: "selected" }}
      assetFiles={{}}
      onConfigChange={change}
      onAssetFileChange={vi.fn()}
    />,
  );
  const remove = host.querySelector<HTMLButtonElement>('[aria-label="capability.ppt_builder.images.remove"]');
  expect(remove).not.toBeNull();
  await act(() => remove?.click());
  expect(change).toHaveBeenCalledWith("images_sha256", null);
});
