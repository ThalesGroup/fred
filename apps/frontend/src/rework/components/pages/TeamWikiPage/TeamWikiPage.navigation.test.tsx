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

// The wiki's URL always names its page, through a real router: where the root
// leads, what Back does, and what happens after a deletion while the cached tree
// still lists the deleted page.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface FakePage {
  page_id: string;
  slug: string;
  title: string;
  kind: string;
  position: number;
  parent_page_id?: string;
}

const h = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    basename: "/",
    pages: [] as FakePage[],
    spaces: [] as import("../../../../slices/controlPlane/controlPlaneOpenApi").MySpace[],
    reads: vi.fn(),
    searches: vi.fn(),
    denied: "",
    setPages(next: FakePage[]) {
      this.pages = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refetch: vi.fn(),
    deletePage: vi.fn(),
  };
});

vi.mock("../../../../common/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../common/config")>()),
  getConfig: () => ({ frontend_basename: h.basename }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@rework/core/hooks/usePaneResize", () => ({
  usePaneResize: () => ({ width: 260, handleProps: {} }),
}));
vi.mock("@hooks/useSpaceAccess", () => ({
  useSpaceAccess: () => ({ offered: true, allowed: true }),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError: vi.fn(), showSuccess: vi.fn() }),
}));
vi.mock("@shared/molecules/PageEmptyState/PageEmptyState", () => ({
  default: () => <div data-testid="empty-state" />,
}));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialog", () => ({
  ConfirmationDialog: (props: { open: boolean; title: string; onConfirm: () => void }) =>
    props.open ? (
      <button data-testid={props.title} onClick={props.onConfirm}>
        confirm
      </button>
    ) : null,
}));

vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useMySpacesQuery: () => ({ currentData: h.spaces }),
    useWikiPagesQuery: ({ spaceId }: { spaceId: string }) => ({
      currentData: { pages: useSyncExternalStore(h.subscribe.bind(h), () => h.pages) },
      isLoading: false,
      error: h.denied === spaceId ? { status: 403 } : undefined,
      isError: h.denied === spaceId,
      refetch: h.refetch,
    }),
    useWikiPageQuery: ({ spaceId, pageId }: { spaceId: string; pageId: string }, { skip }: { skip: boolean }) => {
      if (!skip) h.reads(spaceId, pageId);
      const page = skip ? undefined : h.pages.find((candidate) => candidate.slug === pageId);
      return {
        currentData: page && {
          page,
          content_md: spaceId,
          format: { body_md: "", frontmatter_prefix: "" },
          revision_id: "rev",
        },
        isFetching: false,
      };
    },
    useWikiRulesQuery: () => ({ currentData: undefined, isFetching: false }),
    useCreateWikiPageMutation: () => [vi.fn(), { isLoading: false }],
    useWriteWikiPageMutation: () => [vi.fn(), { isLoading: false }],
    useWriteWikiRulesMutation: () => [vi.fn(), { isLoading: false }],
    usePrepareWikiDocumentMutation: () => [vi.fn()],
    usePatchWikiPageMutation: () => [vi.fn()],
    useDeleteWikiPageMutation: () => [h.deletePage],
  };
});

vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useWikiSearchQuery: (args: { spaceId: string; q: string; offset: number }) => {
    h.searches(args);
    return {
      currentData: {
        hits: [
          { page_id: `${args.spaceId}-hit`, title: `${args.spaceId} result`, slug: "b", excerpt: "Published page" },
        ],
        next_offset: null,
        truncated: false,
      },
    };
  },
}));

vi.mock("./WikiTree", () => ({ WikiTree: () => null }));
vi.mock("./WikiRevisions", () => ({ WikiRevisions: () => null }));
vi.mock("./WikiArticle", () => ({
  WikiArticle: (props: {
    onEdit: () => void;
    onNavigate: (slug: string, hash?: string) => void;
    pageHref: (slug: string, hash?: string) => string;
    spaceId: string;
    canEdit: boolean;
    onNavigateRoot: () => void;
    onDelete: (file: FakePage) => void;
    pages: FakePage[];
  }) => (
    <>
      <span data-testid="article" data-source={props.spaceId} data-editable={props.canEdit} />
      <a
        data-testid="source-link"
        href={props.pageHref("b", "#section")}
        onClick={(event) => {
          event.preventDefault();
          props.onNavigate("b", "#section");
        }}
      >
        source link
      </a>
      <button data-testid="next" onClick={() => props.onNavigate("b")} />
      <button data-testid="edit" onClick={props.onEdit} />
      <button data-testid="root" onClick={props.onNavigateRoot} />
      <button
        data-testid="delete-file"
        onClick={() => props.onDelete(props.pages.find((page) => page.kind === "file")!)}
      />
    </>
  ),
}));
vi.mock("./WikiEditor", () => ({
  WikiEditor: (props: { placement: { onDelete: () => void } }) => (
    <button data-testid="delete" onClick={props.placement.onDelete} />
  ),
}));

import TeamWikiPage from "./TeamWikiPage";

const page = (id: string, position: number): FakePage => ({
  page_id: `id-${id}`,
  slug: id,
  title: id,
  kind: "page",
  position,
});

describe("TeamWikiPage navigation", () => {
  let container: HTMLDivElement;
  let root: Root;
  let router: ReturnType<typeof createMemoryRouter>;

  const settle = () =>
    act(async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });

  const open = async (...entries: string[]) => {
    router = createMemoryRouter(
      [
        { path: "/elsewhere", element: null },
        { path: "/team/:teamId/wiki", element: <TeamWikiPage /> },
        { path: "/team/:teamId/wiki/:slug", element: <TeamWikiPage /> },
      ],
      { initialEntries: entries, initialIndex: entries.length - 1, basename: h.basename },
    );
    act(() => root.render(<RouterProvider router={router} />));
    await settle();
  };

  const go = async (to: string | number) => {
    await act(() => (typeof to === "number" ? router.navigate(to) : router.navigate(to)));
    await settle();
  };

  const click = async (testId: string) => {
    await act(async () => container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click());
    await settle();
  };

  const deleteOpenPage = async () => {
    await click("edit");
    await click("delete");
    await click("rework.wiki.deleteDialog.title");
  };

  const path = () => router.state.location.pathname;

  beforeEach(() => {
    localStorage.clear();
    h.basename = "/";
    h.spaces = [
      {
        id: "team-1",
        name: "Bid",
        kind: "team",
        path: ["org", "team-1"],
        organization_id: "org",
        roles: ["editor"],
        selectable: true,
        description: null,
        parent_id: "org",
        personal_owner: null,
        has_process: false,
      },
    ];
    h.reads.mockClear();
    h.searches.mockClear();
    h.denied = "";
    h.pages = [page("a", 0), page("b", 1)];
    h.refetch.mockReset();
    h.deletePage.mockReset().mockReturnValue({ unwrap: () => Promise.resolve({}) });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const includeOrganization = () =>
    h.spaces.push({
      ...h.spaces[0],
      id: "org",
      name: "Acme",
      kind: "organization",
      parent_id: null,
      path: ["org"],
      selectable: false,
    });

  it("keeps inherited pages and links in the selected workspace and never edits them", async () => {
    includeOrganization();
    await open("/team/team-1/wiki/a?source=org");
    expect(container.querySelector('[data-testid="article"]')?.getAttribute("data-source")).toBe("org");
    expect(container.querySelector('[data-testid="article"]')?.getAttribute("data-editable")).toBe("false");
    await click("edit");
    expect(container.querySelector('[data-testid="delete"]')).toBeNull();
    await click("next");
    expect(path()).toBe("/team/team-1/wiki/b");
    expect(router.state.location.search).toBe("?source=org");
    expect(h.reads).toHaveBeenLastCalledWith("org", "b");
    await go("/team/team-1/wiki/b");
    expect(container.querySelector('[data-testid="article"]')?.getAttribute("data-source")).toBe("team-1");
    expect(container.querySelector('[data-testid="article"]')?.getAttribute("data-editable")).toBe("true");
  });

  it("keeps the deployment basename, source and fragment for anchors and router navigation", async () => {
    h.basename = "/fred";
    includeOrganization();
    await open("/fred/team/team-1/wiki/a?source=org");
    expect(container.querySelector('[data-testid="source-link"]')?.getAttribute("href")).toBe(
      "/fred/team/team-1/wiki/b?source=org#section",
    );
    await click("source-link");
    expect(path()).toBe("/fred/team/team-1/wiki/b");
    expect(router.state.location.search).toBe("?source=org");
    expect(router.state.location.hash).toBe("#section");
  });

  it("searches the published local and parent Wikis with the same query", async () => {
    includeOrganization();
    h.spaces.push({ ...h.spaces[0], id: "other-team", path: ["org", "other-team"] });
    await open("/team/team-1/wiki/a");
    const input = container.querySelector<HTMLInputElement>('input[aria-label="rework.resourceScope.search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "needle");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(new Set(h.searches.mock.calls.map(([args]) => args.spaceId))).toEqual(new Set(["team-1", "org"]));
    expect(h.searches.mock.calls.every(([args]) => args.q === "needle")).toBe(true);
    const result = [...container.querySelectorAll("button")].find((button) => button.textContent === "org result")!;
    await act(async () => result.click());
    expect(path()).toBe("/team/team-1/wiki/b");
    expect(router.state.location.search).toBe("?source=org");
  });

  it("does not read a sibling source even with a direct membership", async () => {
    h.spaces.push({ ...h.spaces[0], id: "other-team", path: ["org", "other-team"] });
    await open("/team/team-1/wiki/a?source=other-team");
    expect(h.reads).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="article"]')).toBeNull();
  });

  it("withdraws inherited cached details after the source refuses a read", async () => {
    includeOrganization();
    await open("/team/team-1/wiki/a?source=org");
    h.denied = "org";
    await act(async () => h.setPages([...h.pages]));
    expect(container.querySelector('[data-testid="article"]')).toBeNull();
  });

  it("sends the root to the first page, then to the last page opened", async () => {
    await open("/team/team-1/wiki");
    expect(path()).toBe("/team/team-1/wiki/a");

    await go("/team/team-1/wiki/b");
    await go("/elsewhere");
    await go("/team/team-1/wiki");
    expect(path()).toBe("/team/team-1/wiki/b");
  });

  it("does not leave the root in the history, so Back is not stuck on it", async () => {
    await open("/elsewhere", "/team/team-1/wiki");
    expect(path()).toBe("/team/team-1/wiki/a");

    await go(-1);
    expect(path()).toBe("/elsewhere");
  });

  it("opens the first page when the reader asks for the wiki's root", async () => {
    await open("/team/team-1/wiki/b");
    await click("root");
    expect(path()).toBe("/team/team-1/wiki/a");
  });

  it("keeps a draft open when a move changes the wiki's first page", async () => {
    await open("/team/team-1/wiki");
    await click("edit");

    await act(async () => h.setPages([page("b", 0), page("a", 1)]));
    await settle();

    expect(path()).toBe("/team/team-1/wiki/a");
    expect(container.querySelector('[data-testid="delete"]')).not.toBeNull();
  });

  it("does not stay on a deleted page the cached tree still lists", async () => {
    h.refetch.mockImplementation(async () => h.setPages([page("b", 1)]));
    await open("/team/team-1/wiki/a");

    await deleteOpenPage();

    expect(h.refetch).toHaveBeenCalledTimes(1);
    expect(path()).toBe("/team/team-1/wiki/b");
  });

  it("stays on the root with the empty state after deleting the only page", async () => {
    h.pages = [page("a", 0)];
    h.refetch.mockImplementation(async () => h.setPages([]));
    await open("/team/team-1/wiki/a");

    await deleteOpenPage();

    expect(path()).toBe("/team/team-1/wiki");
    expect(container.querySelector('[data-testid="empty-state"]')).not.toBeNull();
  });

  it.each(["a", "attachment"])("deletes the selected file from %s and leaves its parent open", async (slug) => {
    const parent = page("a", 0);
    const attachment = { ...page("attachment", 1), kind: "file", parent_page_id: parent.page_id };
    h.pages = [parent, attachment];
    h.refetch.mockImplementation(async () => h.setPages([parent]));
    await open(`/team/team-1/wiki/${slug}`);
    await click("delete-file");
    expect(h.deletePage).not.toHaveBeenCalled();
    await click("rework.wiki.files.deleteTitle");
    expect(h.deletePage).toHaveBeenCalledExactlyOnceWith({ spaceId: "team-1", pageId: attachment.page_id });
    expect(path()).toBe("/team/team-1/wiki/a");
  });
});
