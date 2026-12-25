// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const identity = vi.hoisted(() => ({ actor: "reader" }));
const scope = vi.hoisted(() => ({ pathname: "/team/T/chat", organizationId: "B", error: false }));
vi.mock("react-router-dom", async (original) => ({
  ...(await original<object>()),
  useLocation: () => ({ pathname: scope.pathname }),
}));
vi.mock("@core/hooks/useWorkingOrganization", () => ({
  useWorkingOrganization: () => ({
    organizationId: "A",
    memberships: {
      currentData: [
        { id: "A", kind: "organization" },
        { id: "B", kind: "organization" },
        { id: "T", kind: "team", organization_id: "A" },
        { id: "guest-team", kind: "team", organization_id: "foreign" },
      ],
      isError: scope.error,
    },
  }),
}));
vi.mock("@core/hooks/useOrganizationSupervisionAccess", () => ({
  useOrganizationSupervisionAccess: () => ({ organizationId: scope.organizationId, memberships: { isError: false } }),
}));
vi.mock("../../../security/KeycloakService", () => ({
  KeyCloakService: {
    GetSessionIdentity: () => identity.actor,
    GetUserId: () => identity.actor,
    GetToken: () => "synthetic",
    ensureFreshToken: async () => true,
  },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("../../../common/platformAccess", () => ({ handlePlatformAccessDenial: vi.fn() }));

import { enhancedControlPlaneApi as api } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Notice } from "../../../slices/controlPlane/controlPlaneOpenApi";
import NoticeHost, { NoticeStack } from "./NoticeStack";
import NoticesPage, { localInput } from "./NoticesPage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const NativeRequest = globalThis.Request;
const notice = (body: string, extra: Partial<Notice> = {}): Notice => ({
  id: body,
  body,
  severity: "info",
  organization_id: "A",
  starts_at: new Date(Date.now() - 3_600_000).toISOString(),
  ends_at: new Date(Date.now() + 3_600_000).toISOString(),
  created_at: new Date().toISOString(),
  ...extra,
});
const reply = (data: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
const page = (items: Notice[]) => ({ items, next_cursor: null });
let root: Root;
let host: HTMLDivElement;
let store: ReturnType<typeof makeStore>;
const makeStore = () =>
  configureStore({
    reducer: { [api.reducerPath]: api.reducer },
    middleware: (defaults) => defaults().concat(api.middleware),
  });
let fetcher: ReturnType<typeof vi.fn<(request: Request) => Promise<Response>>>;
beforeEach(() => {
  identity.actor = "reader";
  Object.assign(scope, { pathname: "/team/T/chat", organizationId: "B", error: false });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  store = makeStore();
  vi.stubGlobal(
    "Request",
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, "http://localhost") : input, init);
      }
    },
  );
  fetcher = vi.fn(async () => reply(page([notice("Message")])));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  act(() => {
    root.unmount();
    store.dispatch(api.util.resetApiState());
  });
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function render(element: React.ReactNode) {
  await act(async () => {
    root.render(<Provider store={store}>{element}</Provider>);
  });
  await settle();
}
async function settle() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}
// Exercise the real stream watcher and endpoint invalidation, with synthetic HTTP.
async function accessHint() {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const fetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === "string" && input.endsWith("/me/access-events"))
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
              init?.signal?.addEventListener("abort", () => controller.close(), { once: true });
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
      );
    return fetch(input, init);
  });
  store.dispatch(api.endpoints.accessEvents.initiate());
  await vi.waitFor(() => expect(stream).toBeDefined());
  return async () => {
    await act(async () => stream.enqueue(new TextEncoder().encode("data: true\n\n")));
    await settle();
  };
}
function button(key: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(key))!;
}
function field(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(
      element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      "value",
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("keeps a failed dismissal visible and hides it only after the server succeeds", async () => {
  let release!: () => void;
  let fail = true;
  fetcher.mockImplementation(async (request) => {
    if (request.method === "PUT") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return fail ? reply({ code: "denied" }, 403) : reply(null, 204);
    }
    return reply(page([notice("Message")]));
  });
  await render(<NoticeStack organizationId="A" />);
  const close = () => host.querySelector<HTMLButtonElement>('[aria-label="rework.notices.dismiss"]')!;
  await act(async () => close().click());
  await settle();
  expect(host.textContent).toContain("Message");
  expect(close().disabled).toBe(true);
  await act(async () => release());
  await settle();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.textContent).toContain("Message");
  fail = false;
  await act(async () => close().click());
  await settle();
  await act(async () => release());
  await settle();
  expect(host.textContent).not.toContain("Message");
});

it("refetches on focus without polling and removes expired notices with one cleaned timer", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
  fetcher.mockResolvedValue(reply(page([notice("Expiring", { ends_at: new Date(Date.now() + 1000).toISOString() })])));
  await render(<NoticeStack organizationId="A" />);
  expect(host.textContent).toContain("Expiring");
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(host.textContent).not.toContain("Expiring");
  const calls = fetcher.mock.calls.length;
  await act(async () => {
    vi.advanceTimersByTime(120_000);
  });
  expect(fetcher).toHaveBeenCalledTimes(calls);
  fetcher.mockImplementation(async () => reply(page([])));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settle();
  expect(fetcher.mock.calls.length).toBe(calls + 1);
  await render(<></>);
  const ended = fetcher.mock.calls.length;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(120_000);
  });
  expect(fetcher).toHaveBeenCalledTimes(ended);
});

it("never shows a late response from another organization", async () => {
  let release!: () => void;
  fetcher.mockImplementation(async (request) => {
    const org = new URL(request.url).searchParams.get("organization_id");
    if (org === "A")
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return reply(page([notice(`Message ${org}`)]));
  });
  await render(<NoticeStack organizationId="A" />);
  await render(<NoticeStack organizationId="B" />);
  expect(host.textContent).toContain("Message B");
  await act(async () => release());
  await settle();
  expect(host.textContent).not.toContain("Message A");
  expect(host.textContent).toContain("Message B");
});

it("isolates cached content by identity and clears it on a failed authorization refresh", async () => {
  await render(<NoticeStack organizationId="A" />);
  expect(host.textContent).toContain("Message");
  identity.actor = "other";
  fetcher.mockImplementation(async () => reply({ code: "forbidden" }, 403));
  await render(<NoticeStack organizationId="A" />);
  expect(host.textContent).not.toContain("Message");
  expect(fetcher.mock.calls.length).toBe(2);
});

it("renders text literally and follows bounded catalog pagination", async () => {
  fetcher.mockImplementation(async (request) =>
    new URL(request.url).searchParams.has("after")
      ? reply(page([notice("second")]))
      : reply({ items: [notice('<img src=x onerror="alert(1)">')], next_cursor: "first" }),
  );
  await render(<NoticeStack organizationId="A" />);
  expect(host.querySelector("img")).toBeNull();
  expect(host.textContent).toContain("<img");
  expect(host.textContent).toContain("second");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("resets an unsaved form when the administered organization changes", async () => {
  fetcher.mockImplementation(async () => reply(page([])));
  await render(<NoticesPage organizationId="A" />);
  await act(async () => button("rework.notices.create").click());
  field(document.querySelector("textarea")!, "Draft for A");
  await render(<NoticesPage organizationId="B" />);
  expect(document.querySelector("textarea")).toBeNull();
  await act(async () => button("rework.notices.create").click());
  expect(document.querySelector("textarea")?.value).toBe("");
});

it("keeps the original start when editing a started notice and accepts an empty date without crashing", async () => {
  const existing = notice("Started", { starts_at: "2026-01-01T10:00:00.123456Z" });
  fetcher.mockImplementation(async () => reply(page([existing])));
  await render(<NoticesPage organizationId="A" />);
  await act(async () => button("rework.notices.edit").click());
  expect(document.querySelector("textarea")?.disabled).toBe(true);
  const dates = document.querySelectorAll<HTMLInputElement>('input[type="datetime-local"]');
  expect(dates[0].disabled).toBe(true);
  field(dates[1], "");
  expect(button("rework.notices.save").disabled).toBe(true);
  field(dates[1], "2028-01-01T12:00:00");
  fetcher.mockImplementation(async (request) => (request.method === "PUT" ? reply(existing) : reply(page([existing]))));
  await act(async () => button("rework.notices.save").click());
  await settle();
  const sent = fetcher.mock.calls.map(([request]) => request).find((request) => request.method === "PUT")!;
  expect((await sent.clone().json()).starts_at).toBe(existing.starts_at);
});

it("converts datetime-local using local calendar parts", () => {
  const date = new Date(2026, 5, 12, 16, 42, 7);
  expect(localInput(date.toISOString())).toBe("2026-06-12T16:42:07");
});

it("selects the organization used by each received navigation context", async () => {
  const cases: [string, string | null][] = [
    ["/team/T/chat", "A"],
    ["/admin/announcements", "B"],
    ["/admin/conversation-traces", "A"],
    ["/admin/observers", "A"],
    ["/admin/platform-announcements", null],
    ["/team/guest-team/chat", null],
  ];
  for (const [pathname, expected] of cases) {
    scope.pathname = pathname;
    await render(<NoticeHost />);
    expect(new URL(fetcher.mock.calls[fetcher.mock.calls.length - 1][0].url).searchParams.get("organization_id")).toBe(
      expected,
    );
  }
  scope.error = true;
  await render(<NoticeHost />);
  expect(host.textContent).not.toContain("Message");
});

it.each([
  ["edit", "focus"],
  ["delete", "focus"],
  ["edit", "event"],
  ["delete", "event"],
] as const)(
  "discards the open %s dialog on a refused management %s refresh and does not restore it on recovery",
  async (action, trigger) => {
    const original = notice("Private announcement", { starts_at: new Date(Date.now() + 1_800_000).toISOString() });
    let response = () => reply(page([original]));
    fetcher.mockImplementation(async () => response());
    // The navigation probe remains positive; only the independent manage read fails.
    const hint = trigger === "event" ? await accessHint() : undefined;
    await render(<NoticesPage organizationId="A" writable />);
    await act(async () => button(`rework.notices.${action}`).click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    if (action === "edit") field(document.querySelector("textarea")!, "Unsaved change");
    response = () => reply({ code: "forbidden" }, 403);
    if (hint) await hint();
    else
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
    await settle();
    expect(document.body.textContent).toContain("rework.notices.loadFailed");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.body.textContent).not.toContain("Private announcement");
    expect(document.body.textContent).not.toContain("Unsaved change");
    expect(button("rework.notices.create").disabled).toBe(true);
    expect(button(`rework.notices.${action}`)).toBeUndefined();
    expect(fetcher.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
    response = () => reply(page([{ ...original, body: "Fresh announcement" }]));
    await act(async () => button("rework.notices.retry").click());
    await settle();
    expect(host.textContent).toContain("Fresh announcement");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => button(`rework.notices.${action}`).click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    if (action === "edit") expect(document.querySelector("textarea")?.value).toBe("Fresh announcement");
    else expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Fresh announcement");
    expect(document.body.textContent).not.toContain("Private announcement");
    expect(document.body.textContent).not.toContain("Unsaved change");
    expect(fetcher.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
  },
);

it.each([
  ["create", "focus"],
  ["edit", "focus"],
  ["create", "event"],
  ["edit", "event"],
] as const)(
  "keeps the successor draft when the previous %s response arrives after a %s refresh unmounts its editor",
  async (action, trigger) => {
    const original = notice("First announcement", { starts_at: new Date(Date.now() + 1_800_000).toISOString() });
    let refuseRead = false;
    let release!: () => void;
    fetcher.mockImplementation(async (request) => {
      if (request.method !== "GET") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return reply(original);
      }
      return refuseRead ? reply({ code: "unavailable" }, 503) : reply(page([original]));
    });
    const hint = trigger === "event" ? await accessHint() : undefined;
    await render(<NoticesPage organizationId="A" writable />);
    await act(async () => button(`rework.notices.${action}`).click());
    field(document.querySelector("textarea")!, "First save");
    await act(async () => button("rework.notices.save").click());
    await settle();
    expect(
      fetcher.mock.calls.filter(([request]) => request.method !== "GET").map(([request]) => request.method),
    ).toEqual([action === "create" ? "POST" : "PUT"]);
    refuseRead = true;
    if (hint) await hint();
    else
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain("rework.notices.loadFailed");
    refuseRead = false;
    await act(async () => button("rework.notices.retry").click());
    await settle();
    await act(async () => button("rework.notices.create").click());
    field(document.querySelector("textarea")!, "Keep this new draft");
    await act(async () => release());
    await settle();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector("textarea")?.value).toBe("Keep this new draft");
    expect(button("rework.notices.save").disabled).toBe(false);
    expect(fetcher.mock.calls.filter(([request]) => request.method !== "GET")).toHaveLength(1);
  },
);

it("preserves a notice draft through an unchanged access event and clears banners after a refused read", async () => {
  let denied = false;
  fetcher.mockImplementation(async () =>
    denied ? reply({ code: "forbidden" }, 403) : reply(page([notice("Visible")])),
  );
  const hint = await accessHint();
  await render(
    <>
      <NoticeStack organizationId="A" />
      <NoticesPage organizationId="A" />
    </>,
  );
  await act(async () => button("rework.notices.create").click());
  const editor = document.querySelector("textarea")!;
  field(editor, "Keep the draft");
  const reads = fetcher.mock.calls.length;
  await hint();
  expect(fetcher.mock.calls.length).toBe(reads + 2);
  expect(document.querySelector("textarea")).toBe(editor);
  expect(editor.value).toBe("Keep the draft");
  expect(button("rework.notices.save").disabled).toBe(false);
  denied = true;
  await hint();
  expect(document.body.textContent).not.toContain("Visible");
  expect(document.querySelector("textarea")).toBeNull();
  expect(fetcher.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
});
