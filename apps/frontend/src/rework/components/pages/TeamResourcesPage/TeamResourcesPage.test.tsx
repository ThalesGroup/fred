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

// Corpus resources page, quota meter, stats, and health gate.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const probe = vi.hoisted(() => ({
  isPersonalTeam: false,
  extraSpaces: [] as import("../../../../slices/controlPlane/controlPlaneOpenApi").MySpace[],
  team: { id: "team-1", max_resources_storage_size: 5_368_709_120, current_resources_storage_size: 4_509_715_660 } as
    | Record<string, unknown>
    | undefined,
  corpusStatsUninitialized: false,
  corpusStatsRefetch: () => {},
  teamUninitialized: false,
  teamRefetch: () => {},
  onDocumentsChanged: undefined as (() => void) | undefined,
  corpusStatsSkip: true,
  // Lifecycle flags of the manager health probe that gates the whole page.
  managerProbe: { isLoading: false, isFetching: false, isUninitialized: false, isError: false },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));
vi.mock("react-router-dom", () => ({ useParams: () => ({ teamId: "team-1" }) }));
vi.mock("../../../../security/KeycloakService.ts", () => ({ KeyCloakService: { GetUserId: () => "u-1" } }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useSummaryQuery: () => ({
    currentData:
      probe.team?.max_resources_storage_size == null
        ? undefined
        : {
            quota_bytes: probe.team.max_resources_storage_size,
            used_bytes: probe.team.current_resources_storage_size,
            reserved_bytes: 0,
            types: [],
          },
    isLoading: false,
    isError: false,
    isUninitialized: probe.corpusStatsUninitialized,
    refetch: probe.corpusStatsRefetch,
  }),
  useMySpacesQuery: () => ({
    ...probe.managerProbe,
    currentData: [
      {
        id: "team-1",
        name: "Bid",
        roles: ["editor"],
        path: ["org", "team-1"],
        organization_id: "org",
        kind: probe.isPersonalTeam ? "personal" : "team",
        personal_owner: probe.isPersonalTeam ? "admin" : null,
      },
      ...probe.extraSpaces,
    ],
  }),
}));
vi.mock("../../../../slices/legacyControlPlane/legacyControlPlaneApiEnhancements", () => ({
  useGetTeamQuery: () => ({
    data: probe.team,
    isUninitialized: probe.teamUninitialized,
    refetch: probe.teamRefetch,
  }),
}));
vi.mock("../../../../slices/legacyKnowledgeFlow/knowledgeFlowOpenApi", () => ({
  // The rollup reads the team's terminal ingestion history (#2384); no
  // history in these fixtures, so it falls back to the live task feed.
  useListTasksKnowledgeFlowV1TasksGetQuery: () => ({ data: undefined }),
  useListTagsQuery: () => probe.managerProbe,
  useGetTagCorpusTypeStatsQuery: (_arg: unknown, options?: { skip?: boolean }) => {
    probe.corpusStatsSkip = options?.skip ?? false;
    return {
      data: { entries: [] },
      isLoading: false,
      isError: false,
      isUninitialized: probe.corpusStatsUninitialized,
      refetch: probe.corpusStatsRefetch,
    };
  },
}));
// Reads the task store; this suite renders the page without a Provider and is
// about the tab switcher, not the import rail — which has its own tests.
vi.mock("@shared/organisms/ImportPanel/ImportPanel.tsx", () => ({
  ImportPanel: () => <aside data-testid="import-panel" />,
}));
vi.mock("./DocumentWorkspace/DocumentWorkspace.tsx", () => ({
  default: (props: {
    onDocumentsChanged?: () => void;
    isPersonalTeam?: boolean;
    readOnly?: boolean;
    managerSpaceId?: string;
    initialFolderId?: string;
  }) => {
    probe.onDocumentsChanged = props.onDocumentsChanged;
    return (
      <div
        data-testid="panel-resources"
        data-personal={props.isPersonalTeam}
        data-readonly={props.readOnly}
        data-space={props.managerSpaceId}
        data-folder={props.initialFolderId}
      />
    );
  },
}));
vi.mock("@shared/molecules/ResourceSourceLink/ResourceSourceLink", () => ({ default: () => null }));
vi.mock("./ResourceStatsCards/ResourceStatsCards.tsx", () => ({ default: () => <div data-testid="stats-cards" /> }));

vi.mock("./DocumentSourceSearch", () => ({
  DocumentSourceSearch: ({
    source,
    search,
    onOpenFolder,
  }: {
    source: { id: string };
    search: string;
    onOpenFolder: (folder: string) => void;
  }) => (
    <button data-source-result={source.id} onClick={() => onOpenFolder("matched-folder")}>
      {search}
    </button>
  ),
}));

import TeamResourcesPage from "./TeamResourcesPage.tsx";

let container: HTMLDivElement;
let root: Root;

function render() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<TeamResourcesPage />);
  });
}

beforeEach(() => {
  probe.isPersonalTeam = false;
  probe.extraSpaces = [];
  probe.team = {
    id: "team-1",
    max_resources_storage_size: 5_368_709_120,
    current_resources_storage_size: 4_509_715_660,
  };
  probe.corpusStatsUninitialized = false;
  probe.corpusStatsRefetch = vi.fn();
  probe.teamUninitialized = false;
  probe.teamRefetch = vi.fn();
  probe.onDocumentsChanged = undefined;
  probe.corpusStatsSkip = true;
  probe.managerProbe = { isLoading: false, isFetching: false, isUninitialized: false, isError: false };
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

function click(el: Element | null) {
  act(() => {
    el?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("TeamResourcesPage corpus and quota", () => {
  it("renders the corpus workspace", () => {
    render();
    expect(container.querySelector('[data-testid="panel-resources"]')).not.toBeNull();
  });

  it("shows the team storage quota when the team carries a quota", () => {
    render();
    expect(container.textContent).toContain("rework.resources.storageQuota");
  });

  it("omits the quota block when the team has no quota data", () => {
    probe.team = { id: "team-1" };
    render();
    expect(container.textContent).not.toContain("rework.resources.storageQuota");
  });
});

// Regression: DocumentWorkspace's useNotifyOnNewTaskTarget does a catch-up
// fire on mount for any task target already in the store. In the same
// commit where activeTab just switched to "resources", DocumentWorkspace
// (child) mounts and can run that effect before corpusStats' own
// subscribing effect (parent) has dispatched its first fetch — React
// flushes child effects before parent effects. Calling RTK Query's
// `.refetch()` on a query that was never started throws ("Cannot refetch a
// query that has not been started yet") and previously took down the whole
// app. onDocumentsChanged must no-op instead of calling refetch() while
// corpusStats is still uninitialized.
describe("TeamResourcesPage onDocumentsChanged — refetch guard", () => {
  it("does not call refetch while corpusStats has not started yet", () => {
    probe.corpusStatsUninitialized = true;
    render();

    expect(() => probe.onDocumentsChanged?.()).not.toThrow();
    expect(probe.corpusStatsRefetch).not.toHaveBeenCalled();
  });

  it("calls refetch once corpusStats has started", () => {
    probe.corpusStatsUninitialized = false;
    render();

    probe.onDocumentsChanged?.();
    expect(probe.corpusStatsRefetch).toHaveBeenCalledOnce();
  });

  it("does not call the team refetch while the team query has not started yet", () => {
    probe.teamUninitialized = true;
    render();

    expect(() => probe.onDocumentsChanged?.()).not.toThrow();
    expect(probe.teamRefetch).not.toHaveBeenCalled();
  });
});

// The storage meter reads the control-plane team row, but every write to its
// `current_resources_storage_size` comes from the knowledge-flow API — a
// separate RTK Query instance whose tag invalidations cannot reach this cache
// entry. Deleting a document or a library therefore left the meter frozen on
// its mount-time figure until a manual page reload.
describe("TeamResourcesPage storage meter freshness", () => {
  it("refetches manager storage when documents change", () => {
    render();

    probe.onDocumentsChanged?.();
    expect(probe.corpusStatsRefetch).toHaveBeenCalledOnce();
  });
});

describe("TeamResourcesPage stats toggle", () => {
  function statsToggle(): HTMLButtonElement {
    const button = Array.from(container.querySelectorAll("button")).find((b) => b.hasAttribute("aria-expanded"));
    if (!button) throw new Error("stats toggle button not rendered");
    return button;
  }

  it("hides the stats cards by default", () => {
    render();
    expect(container.querySelector('[data-testid="stats-cards"]')).toBeNull();
    expect(statsToggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("shows the stats cards when the header button is toggled on, and back off when clicked again", () => {
    render();

    click(statsToggle());
    expect(container.querySelector('[data-testid="stats-cards"]')).not.toBeNull();
    expect(statsToggle().getAttribute("aria-expanded")).toBe("true");

    click(statsToggle());
    expect(container.querySelector('[data-testid="stats-cards"]')).toBeNull();
  });

  it("never queries knowledge-flow statistics from the manager workspace", () => {
    // The endpoint walks every library the user can read and every document in
    // each of them; running it on mount scanned the whole corpus for a panel
    // nobody had opened.
    render();
    expect(probe.corpusStatsSkip).toBe(true);

    click(statsToggle());
    expect(probe.corpusStatsSkip).toBe(true);

    click(statsToggle());
    expect(probe.corpusStatsSkip).toBe(true);
  });
});

describe("TeamResourcesPage health gate", () => {
  function rerender() {
    act(() => {
      root.render(<TeamResourcesPage />);
    });
  }

  it("blocks the page until the probe has answered once", () => {
    probe.managerProbe = { isLoading: true, isFetching: true, isUninitialized: false, isError: false };
    render();
    expect(container.querySelector('[data-testid="panel-resources"]')).toBeNull();
  });

  it("keeps the workspace mounted through a background revalidation", () => {
    // The workspace owns the folder you are standing in, its loaded document
    // pages and its resolved folder sizes. Sending the page back to a spinner
    // on a refetch threw all of that away — and, with no subscribers left,
    // dropped its queries' cache entries too, so everything reloaded.
    render();
    const panel = container.querySelector('[data-testid="panel-resources"]');
    expect(panel).not.toBeNull();

    probe.managerProbe = { isLoading: false, isFetching: true, isUninitialized: false, isError: false };
    rerender();

    // Same DOM node, not a fresh one: a remount would have replaced it.
    expect(container.querySelector('[data-testid="panel-resources"]')).toBe(panel);
  });

  it("shows the service notice once a failed probe has settled", () => {
    probe.managerProbe = { isLoading: false, isFetching: false, isUninitialized: false, isError: true };
    render();
    expect(container.querySelector('[data-testid="panel-resources"]')).toBeNull();
  });
});

it("uses manager personal-space metadata even when the local display subject differs", () => {
  probe.isPersonalTeam = true;
  render();
  expect(container.querySelector("h1")?.textContent).toBe("rework.resources.pageTitle");
  expect(container.querySelector('[data-testid="panel-resources"]')?.getAttribute("data-personal")).toBe("true");
});

const addOrganization = () =>
  probe.extraSpaces.push({
    id: "org",
    name: "Acme",
    kind: "organization",
    organization_id: "org",
    roles: ["member"],
    path: ["org"],
    selectable: false,
    description: null,
    parent_id: null,
    personal_owner: null,
    has_process: false,
  });

it("opens an inherited tree read-only and keeps imports in the local source", () => {
  addOrganization();
  render();
  click([...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Acme"))!);
  expect(container.querySelector('[data-testid="panel-resources"]')?.getAttribute("data-space")).toBe("org");
  expect(container.querySelector('[data-testid="panel-resources"]')?.getAttribute("data-readonly")).toBe("true");
  expect(container.querySelector('[data-testid="import-panel"]')).toBeNull();
  click([...container.querySelectorAll("button")].find((button) => button.textContent === "Bid")!);
  expect(container.querySelector('[data-testid="panel-resources"]')?.getAttribute("data-readonly")).toBe("false");
  expect(container.querySelector('[data-testid="import-panel"]')).not.toBeNull();
});

it("searches only local and ancestor sources and opens a result inside its source tree", () => {
  addOrganization();
  probe.extraSpaces.push({
    ...probe.extraSpaces[0],
    id: "other-team",
    kind: "team",
    name: "Other",
    path: ["org", "other-team"],
  });
  render();
  const input = container.querySelector<HTMLInputElement>('input[aria-label="rework.resourceScope.search"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "needle");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(
    [...container.querySelectorAll("[data-source-result]")].map((node) => node.getAttribute("data-source-result")),
  ).toEqual(["team-1", "org"]);
  click(container.querySelector('[data-source-result="org"]'));
  expect(container.querySelector('[data-testid="panel-resources"]')?.getAttribute("data-space")).toBe("org");
  expect(container.querySelector('[data-testid="panel-resources"]')?.getAttribute("data-folder")).toBe(
    "matched-folder",
  );
  expect(container.querySelector('[data-testid="panel-resources"]')?.getAttribute("data-readonly")).toBe("true");
});
