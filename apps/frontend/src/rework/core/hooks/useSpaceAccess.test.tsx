// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { skipToken } from "@reduxjs/toolkit/query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSpaceAccess } from "./useSpaceAccess";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const probe = vi.fn();
const context = {
  currentData: undefined as { id: string; permissions?: string[] }[] | undefined,
  error: undefined as { status: number } | undefined,
  fulfilledTimeStamp: 0,
  isFetching: false,
  isError: false,
};
const refetch = vi.fn();
let query: Record<string, unknown>;

vi.mock("../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => context,
  useSpaceAccessQuery: (args: unknown) => {
    probe(args);
    return query;
  },
}));

const answer = (startedTimeStamp: number, allowed = true) => ({
  currentData: { allowed },
  startedTimeStamp,
  isFetching: false,
  isUninitialized: false,
  isError: false,
  refetch,
});

let current: ReturnType<typeof useSpaceAccess>;
function Probe({ spaceId }: { spaceId: string }) {
  current = useSpaceAccess(spaceId, "write");
  return null;
}
function mount() {
  const root = createRoot(document.createElement("div"));
  const render = (spaceId = "space") => act(() => root.render(<Probe spaceId={spaceId} />));
  render();
  return render;
}

describe("useSpaceAccess", () => {
  beforeEach(() => {
    refetch.mockClear();
    context.currentData = undefined;
    context.error = undefined;
    context.fulfilledTimeStamp = 0;
    context.isFetching = context.isError = false;
  });

  it("uses the membership decision without a second request, including an explicit removal", () => {
    query = answer(1);
    context.currentData = [{ id: "space", permissions: ["read", "write"] }];
    const render = mount();
    expect(probe).toHaveBeenLastCalledWith(skipToken);
    expect(current.allowed).toBe(true);
    context.isFetching = true;
    render();
    expect(current).toMatchObject({ allowed: false, visible: true });
    context.currentData = [{ id: "space", permissions: ["read"] }];
    context.isFetching = false;
    render();
    expect(current).toMatchObject({ allowed: false, visible: false, settled: true });
    expect(refetch).not.toHaveBeenCalled();
    render("external-source");
    expect(probe).toHaveBeenLastCalledWith({ space_id: "external-source", permission: "write" });
    expect(current.visible).toBe(false);
  });

  it("retains a confirmed editor on a temporary failure only, with writes suspended", () => {
    query = answer(1);
    context.currentData = [{ id: "space", permissions: ["write"] }];
    const render = mount();
    context.isError = true;
    context.error = { status: 503 };
    render();
    expect(current).toMatchObject({ allowed: false, visible: true });
    context.error = { status: 403 };
    render();
    expect(current).toMatchObject({ allowed: false, visible: false });
    context.error = { status: 503 };
    render();
    expect(current.visible).toBe(false);
  });

  it("shows a cached answer but rereads it before trusting it", () => {
    query = answer(1);
    mount();
    expect(current).toMatchObject({ offered: true, visible: false, allowed: false, settled: false });
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("keeps the answer on display while refreshed memberships are rechecked", () => {
    query = answer(Date.now() + 1000);
    const render = mount();
    expect(current.allowed).toBe(true);
    context.isFetching = true;
    render();
    expect(current).toMatchObject({ visible: true, allowed: false });
    context.isFetching = false;
    context.fulfilledTimeStamp = Date.now() + 2000;
    render();
    expect(current).toMatchObject({ offered: true, visible: true, allowed: false });
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("drops the retained view on a refusal or error, including during a subsequent retry", () => {
    query = answer(Date.now() + 1000);
    const render = mount();
    query = { ...query, isFetching: true };
    render();
    expect(current).toMatchObject({ visible: true, allowed: false });
    query = { ...answer(Date.now() + 2000), isError: true };
    render();
    expect(current.visible).toBe(false);
    query = { ...answer(Date.now() + 3000), isFetching: true };
    render();
    expect(current.visible).toBe(false);
    query = answer(Date.now() + 4000, false);
    render();
    expect(current.visible).toBe(false);
  });

  it("does not carry a confirmation to another space with a cached answer", () => {
    query = answer(Date.now() + 1000);
    const render = mount();
    expect(current.visible).toBe(true);
    query = { ...answer(1), isFetching: true };
    render("other");
    expect(current).toMatchObject({ offered: true, visible: false, allowed: false });
  });

  it("settles on a refusal", () => {
    query = answer(Date.now() + 1000, false);
    mount();
    expect(current).toMatchObject({ offered: false, allowed: false, settled: true });
  });
});
