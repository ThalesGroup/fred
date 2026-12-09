// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WikiProposal } from "../../../../slices/controlPlane/controlPlaneOpenApi";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, values?: { destination?: string }) => values?.destination ?? key }),
}));
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { ensureFreshToken: async () => true, GetToken: () => "person-token", CallLogout: vi.fn() },
}));
const showSuccess = vi.hoisted(() => vi.fn());
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showSuccess }) }));
const downloadAuthed = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../../../utils/downloadUtils", () => ({ downloadAuthed }));

import { enhancedControlPlaneApi as controlPlaneApi } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { WikiProposals } from "./WikiProposals";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const makeStore = () =>
  configureStore({
    reducer: { [controlPlaneApi.reducerPath]: controlPlaneApi.reducer },
    middleware: (defaults) => defaults().concat(controlPlaneApi.middleware),
  });
const makeProposal = (id: string, kind = "page"): WikiProposal => ({
  organizes_project: false,
  proposal_id: id,
  title: `Title ${id}`,
  kind,
  status: "pending",
  content_md: `Complete source ${id}\nLast line`,
  current_content_md: "Previous source",
  outdated: false,
  created_at: "2026-11-28T10:00:00Z",
  author_user_id: "carol",
  agent_name: "Maxime",
  parent_slug: "tendering",
  has_preview: false,
});
let store: ReturnType<typeof makeStore>;
let root: Root;
let container: HTMLDivElement;
let proposals: WikiProposal[];
let requests: Request[];
let conflict: boolean;
let failList: boolean;
let failDetail: boolean;
let release: (() => void) | undefined;
let delayedPath: string;
let closed: ReturnType<typeof vi.fn<() => void>>;

const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
};
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
const click = async (label: string) => {
  expect(button(label), label).toBeDefined();
  await act(async () => button(label)!.click());
  await settle();
};
const render = async (canEdit = false, spaceId = "research") => {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <WikiProposals
          key={spaceId}
          spaceId={spaceId}
          canEdit={canEdit}
          pages={[
            {
              page_id: "parent",
              slug: "tendering",
              title: "Appels d'offres",
              kind: "page",
              position: 0,
              updated_at: "",
              updated_by: "",
            },
          ]}
          onClose={closed}
        />
      </Provider>,
    ),
  );
  await settle();
};

beforeEach(() => {
  store = makeStore();
  proposals = [makeProposal("one"), makeProposal("two", "file")];
  requests = [];
  conflict = false;
  failList = false;
  failDetail = false;
  delayedPath = "";
  release = undefined;
  closed = vi.fn();
  downloadAuthed.mockClear();
  showSuccess.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      requests.push(request);
      const url = new URL(request.url, "http://localhost");
      if (url.pathname === delayedPath)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      if (request.method === "GET" && url.pathname.endsWith("/wiki/pages")) return response({ pages: [] });
      if (request.method === "GET" && url.pathname.endsWith("/proposals")) {
        if (failList) return response({ detail: "Unavailable" }, 500);
        if (url.pathname.includes("/other/")) return response({ proposals: [], authors: {}, next_cursor: null });
        const offset = url.searchParams.has("cursor") ? 1 : 0;
        return response({
          proposals: proposals.slice(offset, offset + 1),
          authors: { carol: "Carol" },
          next_cursor: !offset && proposals.length > 1 ? "next-page" : null,
        });
      }
      const parts = url.pathname.split("/");
      const id = parts[parts.length - (request.method === "POST" ? 2 : 1)];
      if (request.method === "GET" && failDetail) return response({ detail: "Unavailable" }, 500);
      const proposal = proposals.find((entry) => entry.proposal_id === id);
      if (!proposal) return response({ detail: "Missing" }, 404);
      if (request.method === "POST") {
        if (conflict)
          return response({ detail: "Changed", current_revision_id: "new", current_content_md: "Fresh" }, 409);
        proposals = proposals.filter((entry) => entry !== proposal);
        return response({ ...proposal, status: "published" });
      }
      if (request.method === "DELETE") {
        proposals = proposals.filter((entry) => entry !== proposal);
        return new Response(null, { status: 204 });
      }
      return response(proposal);
    }),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  store.dispatch(controlPlaneApi.util.resetApiState());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows the server-filtered member queue, complete source and destination, and withdraws without submitting", async () => {
  await render();
  await click("Title one");
  expect(document.body.textContent).toContain("Carol");
  expect(document.body.textContent).toContain("Maxime");
  expect(document.body.textContent).toContain("Last line");
  expect(document.body.textContent).toContain("Appels d'offres");
  expect(button("rework.wiki.proposals.publish")).toBeUndefined();
  expect(button("rework.wiki.proposals.refuse")).toBeUndefined();
  await click("rework.wiki.proposals.withdraw");
  expect(document.body.textContent).not.toContain("Title one");
  expect(
    requests.some((request) => request.method === "DELETE" && new URL(request.url).pathname.endsWith("/proposals/one")),
  ).toBe(true);
  expect(requests.every((request) => request.headers.get("Authorization") === "Bearer person-token")).toBe(true);
  expect(requests.some((request) => new URL(request.url).pathname.endsWith("/submit"))).toBe(false);
});

it("publishes for an editor and invalidates the Wiki tree and a subscribed chat proposal", async () => {
  const tree = store.dispatch(controlPlaneApi.endpoints.wikiPages.initiate({ spaceId: "research" }));
  const chat = store.dispatch(
    controlPlaneApi.endpoints.wikiProposal.initiate({ spaceId: "research", proposalId: "one" }),
  );
  await render(true);
  await click("Title one");
  const treeReads = requests.filter((request) => new URL(request.url).pathname.endsWith("/wiki/pages")).length;
  const chatReads = requests.filter(
    (request) => new URL(request.url).pathname.endsWith("/proposals/one") && request.method === "GET",
  ).length;
  await click("rework.wiki.proposals.publish");
  expect(
    requests.some((request) => request.method === "POST" && new URL(request.url).pathname.endsWith("/one/accept")),
  ).toBe(true);
  expect(requests.filter((request) => new URL(request.url).pathname.endsWith("/wiki/pages")).length).toBeGreaterThan(
    treeReads,
  );
  expect(
    requests.filter((request) => new URL(request.url).pathname.endsWith("/proposals/one") && request.method === "GET")
      .length,
  ).toBeGreaterThan(chatReads);
  expect(document.body.textContent).not.toContain("Title one");
  tree.unsubscribe();
  chat.unsubscribe();
});

it("refuses for an editor through the existing deletion route", async () => {
  await render(true);
  await click("Title one");
  await click("rework.wiki.proposals.refuse");
  expect(requests.some((request) => request.method === "DELETE")).toBe(true);
  expect(document.body.textContent).not.toContain("Title one");
});

it("keeps a 409 visible and never treats it as publication", async () => {
  conflict = true;
  await render(true);
  await click("Title one");
  await click("rework.wiki.proposals.publish");
  expect(document.body.textContent).toContain("rework.wiki.proposal.outdated");
  expect(document.body.textContent).toContain("Last line");
  expect(button("rework.wiki.proposals.publish")?.disabled).toBe(true);
  expect(closed).not.toHaveBeenCalled();
  expect(proposals).toHaveLength(2);
  expect(showSuccess).not.toHaveBeenCalled();
});

it("paginates without retaining another cursor's rows and downloads file proposals without a text diff", async () => {
  await render();
  delayedPath = "/control-plane/v1/spaces/research/wiki/proposals";
  await click("rework.wiki.proposals.next");
  expect(document.body.textContent).not.toContain("Title one");
  await act(async () => release?.());
  delayedPath = "";
  await settle();
  expect(requests.some((request) => request.url.includes("cursor=next-page"))).toBe(true);
  await click("Title two");
  expect(document.querySelector("pre")).toBeNull();
  await click("documentLibrary.download");
  expect(downloadAuthed).toHaveBeenCalledWith(
    "/control-plane/v1/spaces/research/wiki/revisions/two/content",
    "Title two",
  );
  await click("rework.wiki.proposals.back");
  await click("rework.wiki.proposals.previous");
  expect(document.body.textContent).toContain("Title one");
});

it("handles loading, retry and empty state without stale details on a space change", async () => {
  failList = true;
  await render();
  expect(document.body.textContent).toContain("rework.wiki.proposals.loadError");
  failList = false;
  await click("common.retry");
  await click("Title one");
  delayedPath = "/control-plane/v1/spaces/other/wiki/proposals";
  await render(false, "other");
  expect(document.body.textContent).not.toContain("Title one");
  expect(document.body.textContent).not.toContain("Last line");
  await act(async () => release?.());
  await settle();
  expect(document.body.textContent).toContain("rework.wiki.proposals.empty");
});

it("blocks a duplicate decision and dismissal while publishing", async () => {
  await render(true);
  await click("Title one");
  delayedPath = "/control-plane/v1/spaces/research/wiki/proposals/one/accept";
  await click("rework.wiki.proposals.publish");
  expect(button("rework.wiki.proposals.publish")?.disabled).toBe(true);
  expect(button("rework.wiki.proposals.refuse")?.disabled).toBe(true);
  expect(button("rework.wiki.proposal.close")?.disabled).toBe(true);
  await act(async () => release?.());
  await settle();
});

it("disables decisions when a refetch fails even though RTK retains the last pending detail", async () => {
  await render(true);
  await click("Title one");
  failDetail = true;
  await act(async () => {
    store.dispatch(controlPlaneApi.util.invalidateTags([{ type: "Wiki", id: "research" }]));
  });
  await settle();
  expect(document.body.textContent).toContain("rework.wiki.proposals.loadError");
  expect(document.body.textContent).not.toContain("Last line");
  expect(button("rework.wiki.proposals.publish")?.disabled).toBe(true);
  expect(button("rework.wiki.proposals.refuse")?.disabled).toBe(true);
  expect(showSuccess).not.toHaveBeenCalled();
});
