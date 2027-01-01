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

// What these pin: the dialog lists each tab's tours with their progress, a tour whose
// page is elsewhere says where to go instead of starting, and a pick hands the tour
// to the runner and closes the dialog.

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigate = vi.fn();
const access = { platform: false, organization: false, sso: false };
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate, useLocation: () => ({ pathname: "/home" }) }));
vi.mock("@core/hooks/useManagerPlatformAdmin", () => ({
  useManagerPlatformAdmin: () => ({ isAdmin: access.platform }),
}));
vi.mock("@core/hooks/useOrganizationSupervisionAccess", () => ({
  useOrganizationSupervisionAccess: () => ({ offered: access.organization }),
}));
vi.mock("../../../common/config", () => ({ getConfig: () => ({ user_auth: { enabled: access.sso } }) }));
const restartMock = vi.fn();
let completed: Record<string, number> = {};
let personal = { features: new Set<string>(), loaded: true };

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { site?: string }) =>
      key === "rework.onboarding.dialog.title" ? `Explore ${values?.site}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("../../../app/userPreferences", () => ({
  useCurrentUserPreference: () => completed,
  getCurrentUserPreferences: () => ({ completed_tours: completed }),
  persistUserPreference: vi.fn(),
}));
vi.mock("./tourProgress", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tourProgress")>()),
  restartTutorial: () => restartMock(),
}));
vi.mock("./usePersonalSpaceFeatures", () => ({ usePersonalSpaceFeatures: () => personal }));
vi.mock("./tours", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tours")>();
  const newTour = { ...actual.ADVANCED_CHAT_TOUR, id: "new-tour" };
  return { ...actual, DISCOVER_TOURS: [...actual.DISCOVER_TOURS, newTour] };
});
vi.mock("@shared/molecules/Dialog/Dialog", () => ({
  Dialog: ({ children, footerStart, title }: { children: ReactNode; footerStart?: ReactNode; title: string }) => (
    <div role="dialog" aria-label={title}>
      {children}
      {footerStart}
    </div>
  ),
}));

import { TutorialDialog } from "./TutorialDialog";
import { isOffered } from "./tours";
import { closeTutorialDialog, clearTourRequest, openTutorialDialog, useTutorialState } from "./tutorialStore";
import { TOUR_ANCHORS } from "./tourAnchors";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let state: ReturnType<typeof useTutorialState>;

function StateProbe() {
  state = useTutorialState();
  return null;
}

function render() {
  act(() =>
    root.render(
      <>
        <StateProbe />
        <TutorialDialog site="Acme" />
      </>,
    ),
  );
}

const row = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("li button")].find((button) =>
    button.textContent?.includes(label),
  )!;

beforeEach(() => {
  completed = {};
  personal = { features: new Set<string>(), loaded: true };
  restartMock.mockReset();
  navigate.mockReset();
  access.organization = access.platform = access.sso = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    closeTutorialDialog();
    clearTourRequest();
  });
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("TutorialDialog", () => {
  it("renders nothing while closed", () => {
    render();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("lists the starter tours with their progress", () => {
    completed = { welcome: 1 };
    act(() => openTutorialDialog("starter"));
    render();

    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Explore Acme");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(row("rework.onboarding.welcome.label").dataset.done).toBe("true");
    expect(row("rework.onboarding.chat.label").dataset.done).toBeUndefined();
  });

  it("keeps an off-page tour clickable, with no note about where it starts", () => {
    act(() => openTutorialDialog("discover"));
    render();

    const advanced = row("rework.onboarding.advanced-chat.label");
    expect(advanced.disabled).toBe(false);
    expect(row("rework.onboarding.organization-admins.label")).toBeUndefined();
    expect(row("rework.onboarding.data-retention.label")).toBeUndefined();
    expect(advanced.textContent).not.toContain("rework.onboarding.where.chat");
    act(() => advanced.click());
    expect(state.requestedTourId).toBe("advanced-chat");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("shows all available Discover tours with their existing progress", () => {
    personal.features.add("conversation-traces");
    personal.features.add("technical_diagram");
    completed = { "advanced-chat": 100, "conversation-traces": 1, "technical-diagram": 1 };
    act(() => openTutorialDialog("discover"));
    render();

    expect(container.querySelectorAll("li").length).toBeGreaterThan(1);
    expect(row("rework.onboarding.advanced-chat.label").dataset.done).toBe("true");
    expect(row("rework.onboarding.conversation-traces.label")).toBeUndefined();
    expect(row("rework.onboarding.technical-diagram.label")).toBeUndefined();
    expect(row("rework.onboarding.team.label").dataset.done).toBeUndefined();
    expect(row("rework.onboarding.new-tour.label").dataset.done).toBeUndefined();
  });

  it.each([
    [true, false, true, "organization-admins", "/admin/organizations"],
    [false, true, true, "sso-assignment", "/admin/sso"],
    [false, true, false, "data-retention", "/admin/data-retention"],
  ] as const)("opens the authorized %s/%s/%s guide %s from Home", (platform, organization, sso, id, path) => {
    Object.assign(access, { platform, organization, sso });
    act(() => openTutorialDialog("discover"));
    render();
    expect(!!row("rework.onboarding.organization-admins.label")).toBe(platform);
    expect(!!row("rework.onboarding.sso-assignment.label")).toBe(organization && sso);
    expect(!!row("rework.onboarding.data-retention.label")).toBe(organization);
    act(() => row(`rework.onboarding.${id}.label`).click());
    expect(navigate).toHaveBeenCalledExactlyOnceWith(path);
    expect(state).toMatchObject({ dialogTab: null, requestedTourId: id });
  });

  it("hands a picked tour to the runner and closes", () => {
    const composer = document.createElement("div");
    composer.dataset.tour = TOUR_ANCHORS.chatComposer;
    composer.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
    document.body.appendChild(composer);
    act(() => openTutorialDialog("discover"));
    render();

    act(() => row("rework.onboarding.advanced-chat.label").click());

    expect(state).toMatchObject({ dialogTab: null, requestedTourId: "advanced-chat" });
  });

  it("lists a tour needing several features only when the personal space offers all of them", () => {
    const rag = { id: "rag", version: 1, steps: [], requiresFeature: ["document_access", "document_similarity"] };
    expect(isOffered(rag, new Set(["document_similarity"]), true)).toBe(false);
    expect(isOffered(rag, new Set(["document_access"]), true)).toBe(false);
    expect(isOffered(rag, new Set(["document_access", "document_similarity"]), true)).toBe(true);
    expect(isOffered(rag, new Set(["document_access", "document_similarity"]), false)).toBe(false);
  });

  it("lists a feature tour only once the personal space is known to offer it", () => {
    act(() => openTutorialDialog("discover"));
    personal = { features: new Set(["team_wiki"]), loaded: false };
    render();
    expect(row("rework.onboarding.wiki.label")).toBeUndefined();

    personal = { features: new Set<string>(), loaded: true };
    render();
    expect(row("rework.onboarding.wiki.label")).toBeUndefined();

    personal = { features: new Set(["team_wiki"]), loaded: true };
    render();
    expect(row("rework.onboarding.wiki.label")).toBeDefined();
  });

  it("starts over from the first tour", () => {
    act(() => openTutorialDialog("discover"));
    render();
    const restart = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("rework.onboarding.dialog.restart"),
    )!;

    act(() => restart.click());

    expect(restartMock).toHaveBeenCalledTimes(1);
    expect(state.dialogTab).toBeNull();
  });
});
