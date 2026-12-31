// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CompletedTours } from "./tourProgress";
import type { TourDefinition } from "./tours";

const state = vi.hoisted(() => ({
  automatic: true,
  spaces: [] as { kind: string; organization_id: string; selectable: boolean }[],
  hasTerms: true,
  page: "/",
  available: true,
  completed: {} as CompletedTours,
  newTours: [] as TourDefinition[],
  features: new Set<string>(),
  featuresLoaded: true,
  begin: vi.fn(),
  complete: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  notice: vi.fn(),
  persist: vi.fn(),
  t: (key: string) => key,
}));

vi.mock("@core/hooks/useWorkingOrganization", () => ({
  useWorkingOrganization: () => ({ organizationId: "current", memberships: { currentData: state.spaces } }),
}));
vi.mock("react-router-dom", () => ({
  useHref: () => "/help",
  useLocation: () => ({ pathname: state.page }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: state.t, i18n: { language: "en" } }) }));
vi.mock("../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ siteDisplayName: "Acme", agentsNicknamePlural: "Assistants" }),
}));
vi.mock("../../../app/ApplicationContextProvider", async () => {
  const { createContext } = await import("react");
  return { ApplicationContext: createContext({ uiTheme: "pebble" }) };
});
vi.mock("../../../common/config", () => ({
  getGcuVersion: () => (state.hasTerms ? "v1" : null),
  isAutomaticOnboardingEnabled: () => state.automatic,
}));
vi.mock("../../../app/userPreferences", () => ({
  useCurrentUserPreference: (key: string) => (key === "initialized" ? true : state.completed),
  getCurrentUserPreferences: () => ({ completed_tours: state.completed }),
  queueUserPreferenceWrite: (write: () => Promise<unknown>) => write(),
  saveUserPreference: async (patch: unknown) => state.persist(patch),
  updateCurrentUserPreference: ({ completed_tours }: { completed_tours: CompletedTours }) => {
    state.completed = completed_tours;
  },
  persistUserPreference: ({ completed_tours }: { completed_tours: CompletedTours }) => {
    state.persist({ completed_tours });
    state.completed = completed_tours;
  },
}));
vi.mock("./usePersonalSpaceFeatures", () => ({
  usePersonalSpaceFeatures: () => ({ features: state.features, loaded: state.featuresLoaded }),
}));
vi.mock("./tours", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tours")>()),
  NEW_DISCOVER_TOURS: state.newTours,
}));
vi.mock("../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useBeginOnboardingMutation: () => [state.begin],
  useCompleteOnboardingMutation: () => [state.complete],
}));
vi.mock("./runTour", () => ({
  isTourAvailable: () => state.available,
  isTourRunning: () => false,
  startTour: state.start,
  stopTour: state.stop,
  showNotice: state.notice,
}));

import { CHAT_TOUR, REPLAY_HINT, TUTORIAL_MENU_HINT, WELCOME_TOUR, WIKI_TOUR } from "./tours";
import { restartTutorial } from "./tourProgress";
import {
  clearTourRequest,
  closeTutorialDialog,
  openTutorialDialog,
  requestTour,
  useTutorialState,
} from "./tutorialStore";
import { useTutorialRunner } from "./useTutorialRunner";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let dialog: ReturnType<typeof useTutorialState>["dialogTab"];
const suggestions = vi.fn();

function Probe() {
  useTutorialRunner(suggestions);
  dialog = useTutorialState().dialogTab;
  return null;
}

async function render() {
  await act(async () => {
    root.render(
      <StrictMode>
        <Probe />
      </StrictMode>,
    );
  });
}

const returnedOffer = (offer: "starter" | "discover" | "tutorial-menu" | "none") => ({
  unwrap: async () => ({ offer }),
});
const advanceTour = () => act(() => vi.advanceTimersByTime(250));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  state.automatic = true;
  state.hasTerms = true;
  state.page = "/";
  state.available = true;
  state.completed = {};
  state.newTours.length = 0;
  state.spaces = [];
  state.features = new Set();
  state.featuresLoaded = true;
  state.begin.mockReturnValue(returnedOffer("none"));
  state.complete.mockReturnValue(returnedOffer("none"));
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  closeTutorialDialog();
  clearTourRequest();
  vi.useRealTimers();
});

it("offers the new tours hint once after admission and leaves the catalogue closed", async () => {
  const newTour = { ...WIKI_TOUR, requiresFeature: undefined };
  state.newTours.push(newTour);
  state.begin.mockReturnValue(returnedOffer("discover"));
  await render();
  expect(state.begin).toHaveBeenCalledExactlyOnceWith({
    onboardingRequest: { automatic: true, tutorial_menu_hint: true, discover_tour_ids: [newTour.id] },
  });
  advanceTour();
  expect(dialog).toBeNull();
  expect(state.start).toHaveBeenCalledExactlyOnceWith(
    TUTORIAL_MENU_HINT,
    expect.objectContaining({ values: expect.objectContaining({ context: "newTours" }) }),
  );

  await act(async () => state.start.mock.calls[0][1].onFinish(false));
  state.features = new Set(["team_wiki"]);
  await render();
  advanceTour();
  expect(dialog).toBeNull();
  expect(state.begin).toHaveBeenCalledTimes(1);
  expect(state.start).toHaveBeenCalledTimes(1);
  expect(state.persist).not.toHaveBeenCalled();
});

it("claims only new tours that are available in the user's space", async () => {
  state.newTours.push(WIKI_TOUR, { ...WIKI_TOUR, id: "another-new-tour", requiresFeature: undefined });
  state.featuresLoaded = false;
  await render();
  expect(state.begin).not.toHaveBeenCalled();

  state.featuresLoaded = true;
  await render();
  expect(state.begin).toHaveBeenCalledExactlyOnceWith({
    onboardingRequest: { automatic: true, tutorial_menu_hint: true, discover_tour_ids: ["another-new-tour"] },
  });
  expect(dialog).toBeNull();
});

it("does not claim again in an open tab and keeps manual tours available", async () => {
  state.automatic = false;
  await render();
  expect(state.begin).toHaveBeenCalledExactlyOnceWith({ onboardingRequest: { automatic: false } });

  state.automatic = true;
  await render();
  expect(state.begin).toHaveBeenCalledTimes(1);
  expect(state.start).not.toHaveBeenCalled();

  act(() => requestTour(WELCOME_TOUR.id));
  advanceTour();
  expect(state.start).toHaveBeenCalledWith(WELCOME_TOUR, expect.anything());
});

it("claims automatic onboarding without terms after admission", async () => {
  state.hasTerms = false;
  await render();
  expect(state.begin).toHaveBeenCalledExactlyOnceWith({
    onboardingRequest: { automatic: true, tutorial_menu_hint: true },
  });
  expect(dialog).toBeNull();
});

it("offers the menu guide after admission and leaves tour progress alone on dismissal", async () => {
  state.begin.mockReturnValue(returnedOffer("tutorial-menu"));
  await render();
  advanceTour();
  expect(state.start).toHaveBeenCalledExactlyOnceWith(TUTORIAL_MENU_HINT, expect.anything());
  expect(dialog).toBeNull();

  await act(async () => state.start.mock.calls[0][1].onFinish(false));
  state.page = "/chat";
  await render();
  advanceTour();
  expect(state.start).toHaveBeenCalledTimes(1);
  expect(state.persist).not.toHaveBeenCalled();
  expect(state.complete).not.toHaveBeenCalled();
});

it("does not retry a refused onboarding request with a different payload", async () => {
  state.begin.mockReturnValueOnce({ unwrap: async () => Promise.reject({ status: 422 }) });
  await render();
  advanceTour();
  expect(state.begin).toHaveBeenCalledExactlyOnceWith({
    onboardingRequest: { automatic: true, tutorial_menu_hint: true },
  });
  expect(state.start).not.toHaveBeenCalled();
});

it("waits for the manual Getting started tab to close before showing the new tours hint", async () => {
  openTutorialDialog("starter");
  state.begin.mockReturnValue(returnedOffer("discover"));
  await render();
  advanceTour();
  expect(dialog).toBe("starter");
  expect(state.start).not.toHaveBeenCalled();

  act(() => closeTutorialDialog());
  advanceTour();
  expect(dialog).toBeNull();
  expect(state.start).toHaveBeenCalledExactlyOnceWith(
    TUTORIAL_MENU_HINT,
    expect.objectContaining({ values: expect.objectContaining({ context: "newTours" }) }),
  );
});

it("consumes the new tours offer if Discover is already open", async () => {
  openTutorialDialog("discover");
  state.begin.mockReturnValue(returnedOffer("discover"));
  await render();
  expect(dialog).toBe("discover");
  act(() => closeTutorialDialog());
  advanceTour();
  expect(dialog).toBeNull();
  expect(state.start).not.toHaveBeenCalled();
});

it("can finish the team introduction without a selectable team in this organization", async () => {
  state.spaces = [
    { kind: "personal", organization_id: "current", selectable: true },
    { kind: "team", organization_id: "current", selectable: false },
    { kind: "team", organization_id: "other", selectable: true },
  ];
  requestTour("team");
  await render();
  advanceTour();
  const [tour, options] = state.start.mock.calls[0];
  expect(tour.steps.map((step: { key: string }) => step.key)).toEqual(["shared", "join", "findTeam"]);
  await act(async () => options.onFinish(true));
  expect(state.completed.team).toBe(tour.version);
});

it("uses the full tour when an accessible team exists in this organization", async () => {
  state.spaces = [{ kind: "team", organization_id: "current", selectable: true }];
  requestTour("team");
  await render();
  advanceTour();
  expect(state.start.mock.calls[0][0].steps[0].key).toBe("openTeam");
});

it("waits for the selected admin page without asking the user to navigate there", async () => {
  state.available = false;
  requestTour("data-retention");
  await render();
  advanceTour();
  expect(state.notice).not.toHaveBeenCalled();
  expect(state.start).not.toHaveBeenCalled();
  state.page = "/admin/data-retention";
  state.available = true;
  await render();
  advanceTour();
  expect(state.start).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: "data-retention" }),
    expect.anything(),
  );
});

it("resumes the pending starter and offers Discover on completion", async () => {
  state.completed = { [WELCOME_TOUR.id]: WELCOME_TOUR.version };
  state.begin.mockReturnValue(returnedOffer("starter"));
  state.complete.mockReturnValue(returnedOffer("discover"));
  state.available = false;
  await render();
  advanceTour();
  expect(state.notice).toHaveBeenCalledOnce();
  expect(state.start).not.toHaveBeenCalled();

  state.page = "/chat";
  state.available = true;
  await render();
  advanceTour();
  expect(state.start).toHaveBeenCalledExactlyOnceWith(CHAT_TOUR, expect.anything());

  await act(async () => state.start.mock.calls[0][1].onFinish(true));
  expect(state.complete).toHaveBeenCalledExactlyOnceWith({
    completeOnboardingRequest: {
      skipped: false,
      completed_tours: { welcome: WELCOME_TOUR.version, chat: CHAT_TOUR.version },
    },
  });
  expect(dialog).toBe("discover");
  expect(state.start).toHaveBeenCalledTimes(1);
});

it("ends automatic onboarding when the user skips it", async () => {
  state.begin.mockReturnValue(returnedOffer("starter"));
  await render();
  advanceTour();
  expect(state.start).toHaveBeenCalledExactlyOnceWith(WELCOME_TOUR, expect.anything());

  await act(async () => state.start.mock.calls[0][1].onFinish(false));
  expect(state.complete).toHaveBeenCalledExactlyOnceWith({
    completeOnboardingRequest: {
      skipped: true,
      completed_tours: { welcome: WELCOME_TOUR.version, chat: CHAT_TOUR.version },
    },
  });
  expect(state.persist).not.toHaveBeenCalled();
  expect(state.completed).toEqual({ [WELCOME_TOUR.id]: WELCOME_TOUR.version, [CHAT_TOUR.id]: CHAT_TOUR.version });
  expect(dialog).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(state.start).toHaveBeenLastCalledWith(REPLAY_HINT, expect.anything());
});

it("retries a failed skip and does not infer a completed starter from failed writes", async () => {
  state.begin.mockReturnValue(returnedOffer("starter"));
  state.complete.mockReturnValue({
    unwrap: async () => {
      throw new Error("offline");
    },
  });
  await render();
  advanceTour();
  await act(async () => state.start.mock.calls[0][1].onFinish(false));
  expect(state.complete).toHaveBeenCalledTimes(2);
  expect(state.persist).not.toHaveBeenCalled();
  expect(state.completed).toEqual({});
  expect(dialog).toBeNull();
});

it("keeps a late starter reply from overriding a manual skip", async () => {
  let resolve!: (value: { offer: "starter" }) => void;
  const pending = new Promise<{ offer: "starter" }>((complete) => {
    resolve = complete;
  });
  state.begin.mockReturnValue({ unwrap: () => pending });
  requestTour(WELCOME_TOUR.id);
  await render();
  advanceTour();
  expect(state.start).toHaveBeenCalledExactlyOnceWith(WELCOME_TOUR, expect.anything());

  await act(async () => state.start.mock.calls[0][1].onFinish(false));
  await act(async () => resolve({ offer: "starter" }));
  expect(state.complete).toHaveBeenCalledTimes(1);
  expect(state.complete.mock.calls[0][0].completeOnboardingRequest.skipped).toBe(true);
  expect(state.persist).not.toHaveBeenCalled();
  expect(dialog).toBeNull();
});

it("keeps progress reset while the skip response is in flight", async () => {
  let resolve!: (value: { offer: "none" }) => void;
  const pending = new Promise<{ offer: "none" }>((complete) => {
    resolve = complete;
  });
  state.completed = { [WELCOME_TOUR.id]: WELCOME_TOUR.version };
  state.begin.mockReturnValue(returnedOffer("starter"));
  state.complete.mockReturnValue({ unwrap: () => pending });
  await render();
  advanceTour();
  await act(async () => state.start.mock.calls[0][1].onFinish(false));
  act(() => restartTutorial());
  await act(async () => resolve({ offer: "none" }));
  expect(state.completed).toEqual({});
});
