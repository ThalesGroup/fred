// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManagerPreviewImage } from "./ManagerPreviewImage";
const auth = vi.hoisted(() => ({ actor: "actor1", fresh: vi.fn(async () => true) }));
vi.mock("../../../../../security/AuthContext", () => ({ useAuthToken: () => "token" }));
vi.mock("../../../../../security/KeycloakService", () => ({
  KeyCloakService: {
    ensureFreshToken: auth.fresh,
    GetToken: () => "fresh-token",
  },
}));
vi.mock("../../../../features/imports/managerImportRun", () => ({ managerActor: () => auth.actor }));
vi.mock("../../../../../common/platformAccess", () => ({ handlePlatformAccessResponse: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let root: Root;
let container: HTMLDivElement;
let visibility: (entries: { isIntersecting: boolean }[]) => void;
const response = () =>
  new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png", "content-length": "3" } });
const render = (sessionId = "s1", generation = "g1", documentUid = "doc") =>
  act(async () =>
    root.render(
      <ManagerPreviewImage
        documentUid={documentUid}
        sessionId={sessionId}
        generation={generation}
        src="image-preview.png"
        alt="picture"
      />,
    ),
  );
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  auth.actor = "actor1";
  auth.fresh.mockReset().mockResolvedValue(true);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof visibility) {
        visibility = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("loads only a visible image through its authenticated session and releases bytes on hide", async () => {
  const fetchMock = vi.fn(async () => response());
  vi.stubGlobal("fetch", fetchMock);
  await render();
  expect(fetchMock).not.toHaveBeenCalled();
  await act(async () => visibility([{ isIntersecting: true }]));
  expect(fetchMock).toHaveBeenCalledWith(
    "/control-plane/v1/documents/doc/preview?artifact=image-preview.png&session_id=s1",
    expect.objectContaining({ headers: { Authorization: "Bearer fresh-token" }, cache: "no-store", redirect: "error" }),
  );
  expect(container.querySelector("img")?.src).toBe("blob:preview");
  await act(async () => visibility([{ isIntersecting: false }]));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  expect(container.querySelector("img")).toBeNull();
});
it.each(["session", "generation", "actor", "document"])("discards and aborts a stale %s response", async (change) => {
  let finish!: (value: Response) => void;
  const fetchMock = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementation(async () => response());
  vi.stubGlobal("fetch", fetchMock);
  await render();
  await act(async () => visibility([{ isIntersecting: true }]));
  if (change === "actor") auth.actor = "actor2";
  await render(
    change === "session" ? "s2" : "s1",
    change === "generation" ? "g2" : "g1",
    change === "document" ? "new" : "doc",
  );
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => finish(response()));
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
});
it("does not fetch under a different actor after asynchronous token renewal", async () => {
  let renewed!: (value: boolean) => void;
  auth.fresh.mockImplementation(
    () =>
      new Promise((resolve) => {
        renewed = resolve;
      }),
  );
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  await render();
  await act(async () => visibility([{ isIntersecting: true }]));
  auth.actor = "actor2";
  await act(async () => renewed(true));
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each([401, 403, 404, 500])("shows %s as unavailable, never as deleted", async (status) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status })),
  );
  await render();
  await act(async () => visibility([{ isIntersecting: true }]));
  expect(container.textContent).toContain("imageUnavailable");
  expect(container.textContent).not.toContain("deleted");
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});
it("treats a failed token renewal and a network failure as unavailable", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetchMock);
  auth.fresh.mockResolvedValue(false);
  await render();
  await act(async () => visibility([{ isIntersecting: true }]));
  expect(fetchMock).not.toHaveBeenCalled();
  expect(container.textContent).toContain("imageUnavailable");
  auth.fresh.mockResolvedValue(true);
  await render("s2");
  expect(container.textContent).toContain("imageUnavailable");
});
