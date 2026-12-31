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

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { isSelectableWorkspace } from "@core/utils/resourceScope";
import { useHref, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  getCurrentUserPreferences,
  queueUserPreferenceWrite,
  updateCurrentUserPreference,
  useCurrentUserPreference,
} from "../../../app/userPreferences";
import { useFrontendProperties } from "../../../hooks/useFrontendProperties";
import { ApplicationContext } from "../../../app/ApplicationContextProvider";
import { uiThemeSiteName } from "../../../app/uiThemes";
import { isAutomaticOnboardingEnabled } from "../../../common/config";
import {
  useBeginOnboardingMutation,
  useCompleteOnboardingMutation,
  type OnboardingResponse,
} from "../../../slices/controlPlane/controlPlaneOpenApi";
import { isTourAvailable, isTourRunning, showNotice, startTour, stopTour, type TourTextOptions } from "./runTour";
import type { TourSuggestionsContent } from "./TourSuggestions";
import {
  completedTourProgress,
  markTourDone,
  nextTutorialTour,
  skipTutorial,
  type CompletedTours,
} from "./tourProgress";
import {
  CHAT_TOUR,
  NEW_DISCOVER_TOURS,
  REPLAY_HINT,
  STARTER_TOURS,
  TEAM_INTRO_TOUR,
  TEAM_TOUR,
  TUTORIAL_MENU_HINT,
  findTour,
  isOffered,
} from "./tours";
import { clearTourRequest, openTutorialDialog, useTutorialState } from "./tutorialStore";
import { usePersonalSpaceFeatures } from "./usePersonalSpaceFeatures";

// Waits for the tour's first anchor (the page may still be loading), then gives up quietly.
const POLL_MS = 250;
const MAX_POLLS = 20;
const NO_TOURS: CompletedTours = {};
const STARTER_VERSIONS = Object.fromEntries(STARTER_TOURS.map(({ id, version }) => [id, version]));

/** Texts every tour shares: translations, the platform's name, Help Center links. */
export function useTourTexts(): TourTextOptions {
  const { t, i18n } = useTranslation();
  const { siteDisplayName, agentsNicknamePlural } = useFrontendProperties();
  const { uiTheme } = useContext(ApplicationContext);
  const helpBase = useHref("/help");
  const lang = i18n.language?.startsWith("fr") ? "fr" : "en";
  const site = uiThemeSiteName(uiTheme, siteDisplayName);
  return useMemo(
    () => ({
      t: (key: string, options?: Record<string, string>) => t(key, options),
      values: { site, agentsNicknamePlural },
      helpHref: (page: string) => `${helpBase}/${lang}/${page}`,
    }),
    [t, site, agentsNicknamePlural, helpBase, lang],
  );
}

/**
 * The one place tours start: the tour picked in the tutorial dialog, else the next
 * automatic guide once its page is on screen.
 */
export function useTutorialRunner(onSuggestionsChange: (content: TourSuggestionsContent | null) => void): void {
  const texts = useTourTexts();
  const { pathname } = useLocation();
  const { dialogTab, requestedTourId, requestCount } = useTutorialState();
  const [automatic] = useState(isAutomaticOnboardingEnabled);
  const needsFeatures = NEW_DISCOVER_TOURS.some((tour) => tour.requiresFeature);
  const { features, loaded } = usePersonalSpaceFeatures(!automatic || !needsFeatures);
  const waitingForFeatures = needsFeatures && !loaded;
  const initialized = useCurrentUserPreference("initialized", undefined);
  const completed = useCurrentUserPreference("completed_tours", NO_TOURS);
  const [offer, setOffer] = useState<OnboardingResponse["offer"] | "discover-after-starter">("none");
  const [beginOnboarding] = useBeginOnboardingMutation();
  const [completeOnboarding] = useCompleteOnboardingMutation();
  const startupOffer = useRef<Promise<OnboardingResponse> | null>(null);
  const startupOfferHandled = useRef(false);
  const visitRecorded = useRef(false);
  const finishingStarter = useRef(false);
  const pendingStarter = initialized === undefined ? undefined : nextTutorialTour(completed);
  const newToursHint = offer === "discover";
  const menuHint = newToursHint || offer === "tutorial-menu";
  const offeredTour = menuHint ? TUTORIAL_MENU_HINT : offer === "starter" ? pendingStarter : undefined;
  const autoTour = dialogTab === null ? offeredTour : undefined;
  const { organizationId, memberships } = useWorkingOrganization();
  const selected = (requestedTourId ? findTour(requestedTourId) : undefined) ?? autoTour;
  const tour =
    selected === TEAM_TOUR &&
    !memberships.currentData?.some(
      (space) => space.kind === "team" && space.organization_id === organizationId && isSelectableWorkspace(space),
    )
      ? TEAM_INTRO_TOUR
      : selected;
  const requested = tour !== undefined && tour.id === requestedTourId;
  const noticeFor = useRef<string | number | null>(null);

  useEffect(() => {
    if (!automatic && !visitRecorded.current) {
      visitRecorded.current = true;
      void beginOnboarding({ onboardingRequest: { automatic: false } })
        .unwrap()
        .catch(() => undefined);
    }
    if (!automatic || waitingForFeatures) return;
    const discoverTourIds = NEW_DISCOVER_TOURS.filter((tour) => isOffered(tour, features, loaded)).map(({ id }) => id);
    const onboardingRequest = {
      automatic: true,
      ...(discoverTourIds.length ? { discover_tour_ids: discoverTourIds } : {}),
    };
    // Keep the claim across React's effect replay.
    const request = (startupOffer.current ??= beginOnboarding({
      onboardingRequest: { ...onboardingRequest, tutorial_menu_hint: true },
    }).unwrap());
    let active = true;
    void request.then(
      ({ offer }) => {
        if (!active || startupOfferHandled.current) return;
        startupOfferHandled.current = true;
        if (offer !== "starter" || !finishingStarter.current) setOffer(offer);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [automatic, beginOnboarding, features, loaded, waitingForFeatures]);

  const finishStarter = useCallback(
    (skipped: boolean) => {
      if (finishingStarter.current) return;
      finishingStarter.current = true;
      setOffer((current) => (current === "starter" ? "none" : current));
      const progressAtFinish = getCurrentUserPreferences().completed_tours;
      const request = () =>
        completeOnboarding({
          completeOnboardingRequest: { skipped, completed_tours: STARTER_VERSIONS },
        }).unwrap();
      const completion = queueUserPreferenceWrite(() => (skipped ? request().catch(request) : request()));
      void completion.then(
        ({ offer }) => {
          if (skipped && getCurrentUserPreferences().completed_tours === progressAtFinish) {
            updateCurrentUserPreference({ completed_tours: completedTourProgress() });
          }
          if (offer === "discover") setOffer("discover-after-starter");
        },
        () => undefined,
      );
    },
    [completeOnboarding],
  );

  useEffect(() => {
    if (offer === "discover-after-starter") {
      if (dialogTab === "discover") setOffer("none");
      else if (dialogTab === null && !requestedTourId) {
        openTutorialDialog("discover");
        setOffer("none");
      }
    } else if (
      (newToursHint && dialogTab === "discover") ||
      (offer === "tutorial-menu" && (dialogTab !== null || requestedTourId))
    ) {
      setOffer("none");
    } else if (offer === "starter" && initialized !== undefined && !pendingStarter) {
      finishStarter(false);
    }
  }, [dialogTab, finishStarter, initialized, newToursHint, offer, pendingStarter, requestedTourId]);

  useEffect(() => {
    if (!tour || isTourRunning(tour.id)) return;
    const { t } = texts;
    const noticeKey = requested ? requestCount : tour.id;
    let polls = 0;
    const timer = window.setInterval(() => {
      polls += 1;
      const ready = isTourAvailable(tour);
      // Allow the selected admin page to load before showing fallback directions.
      if (!ready && tour.adminPath && polls < MAX_POLLS) return;
      // The first conversation may still need the user to open a chat.
      if (!ready && tour.whereKey && noticeFor.current !== noticeKey) {
        noticeFor.current = noticeKey;
        showNotice(t("rework.onboarding.pending.title"), t(tour.whereKey), t("rework.onboarding.gotIt"));
      }
      if (!ready && polls < MAX_POLLS) return;
      window.clearInterval(timer);
      if (!ready) return;
      startTour(tour, {
        ...texts,
        ...(tour === TUTORIAL_MENU_HINT && newToursHint && { values: { ...texts.values, context: "newTours" } }),
        onSuggestionsChange,
        onFinish: (done) => {
          if (requested) clearTourRequest();
          if (tour === TUTORIAL_MENU_HINT) {
            setOffer("none");
            return;
          }
          if (done) {
            markTourDone(tour);
            // The end of the starter tutorial opens what is left to discover.
            if (tour.id === CHAT_TOUR.id) {
              if (!requested) finishStarter(false);
              else openTutorialDialog("discover");
            }
            return;
          }
          if (tour.group !== "starter") return;
          if (automatic && !finishingStarter.current) finishStarter(true);
          else skipTutorial();
          // Once driver.js has torn the skipped tour down: show where to replay it.
          window.setTimeout(() => startTour(REPLAY_HINT, { ...texts, onFinish: () => undefined }), 0);
        },
      });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [tour, requested, requestCount, pathname, texts, onSuggestionsChange, automatic, finishStarter, newToursHint]);

  // Leaving the page ends a tour bound to it; a tour that guides across pages goes on.
  useEffect(() => {
    if (!tour || tour.spansPages) return;
    return () => stopTour(tour.id);
  }, [tour, pathname]);
}
