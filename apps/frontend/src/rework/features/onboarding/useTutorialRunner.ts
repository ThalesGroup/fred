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
import { getGcuVersion, isAutomaticOnboardingEnabled } from "../../../common/config";
import {
  useBeginOnboardingControlPlaneV1UsersMeOnboardingPostMutation,
  useCompleteOnboardingControlPlaneV1UsersMeOnboardingCompletePostMutation,
  type OnboardingResponse,
} from "../../../slices/controlPlane/controlPlaneOpenApi";
import { usePatchNoteSettled } from "../announcements/patchNoteSettled";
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
  TUTORIAL_MENU_HINT,
  findTour,
  isOffered,
  prepareCapabilitySettingsTour,
} from "./tours";
import { CAPABILITY_SETTINGS_FEATURE } from "./capabilitySettingsGuide";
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
 * automatic guide once its page is on screen (after the startup patch notes).
 */
export function useTutorialRunner(onSuggestionsChange: (content: TourSuggestionsContent | null) => void): void {
  const texts = useTourTexts();
  const { pathname } = useLocation();
  const { dialogTab, requestedTourId, requestCount } = useTutorialState();
  const patchNoteSettled = usePatchNoteSettled();
  const [automatic] = useState(isAutomaticOnboardingEnabled);
  const needsFeatures = NEW_DISCOVER_TOURS.some((tour) => tour.requiresFeature);
  const requestedSettings = requestedTourId === CAPABILITY_SETTINGS_FEATURE;
  const { features, loaded, templates } = usePersonalSpaceFeatures(
    !requestedSettings && (!automatic || !patchNoteSettled || !needsFeatures),
  );
  const waitingForFeatures = needsFeatures && !loaded;
  const hasTerms = getGcuVersion() !== null;
  const initialized = useCurrentUserPreference("initialized", undefined);
  const completed = useCurrentUserPreference("completed_tours", NO_TOURS);
  const [offer, setOffer] = useState<OnboardingResponse["offer"] | "discover-after-starter">("none");
  const [beginOnboarding] = useBeginOnboardingControlPlaneV1UsersMeOnboardingPostMutation();
  const [completeOnboarding] = useCompleteOnboardingControlPlaneV1UsersMeOnboardingCompletePostMutation();
  const startupOffer = useRef<Promise<OnboardingResponse> | null>(null);
  const startupOfferHandled = useRef(false);
  const visitRecorded = useRef(false);
  const finishingStarter = useRef(false);
  const pendingStarter = initialized === undefined ? undefined : nextTutorialTour(completed);
  const newToursHint = offer === "discover";
  const menuHint = newToursHint || offer === "tutorial-menu";
  const offeredTour = menuHint ? TUTORIAL_MENU_HINT : offer === "starter" ? pendingStarter : undefined;
  const autoTour = dialogTab === null ? offeredTour : undefined;
  const tour = useMemo(() => {
    if (requestedSettings) {
      return loaded && features.has(CAPABILITY_SETTINGS_FEATURE) ? prepareCapabilitySettingsTour(templates) : undefined;
    }
    return (requestedTourId ? findTour(requestedTourId) : undefined) ?? autoTour;
  }, [autoTour, features, loaded, requestedSettings, requestedTourId, templates]);
  const requested = tour !== undefined && tour.id === requestedTourId;
  const noticeFor = useRef<string | number | null>(null);

  useEffect(() => {
    if (requestedSettings && loaded && !tour && !isTourRunning(CAPABILITY_SETTINGS_FEATURE)) clearTourRequest();
  }, [loaded, requestedSettings, tour]);

  useEffect(() => {
    if ((!automatic || (!hasTerms && !patchNoteSettled)) && !visitRecorded.current) {
      visitRecorded.current = true;
      void beginOnboarding({ onboardingRequest: { automatic: false } })
        .unwrap()
        .catch(() => undefined);
    }
    if (!automatic || !patchNoteSettled || waitingForFeatures) return;
    const discoverTourIds = NEW_DISCOVER_TOURS.filter((tour) => isOffered(tour, features, loaded)).map(({ id }) => id);
    const onboardingRequest = {
      automatic: true,
      ...(discoverTourIds.length ? { discover_tour_ids: discoverTourIds } : {}),
    };
    // Keep the claim across React's effect replay.
    const request = (startupOffer.current ??= beginOnboarding({
      onboardingRequest: { ...onboardingRequest, tutorial_menu_hint: true },
    })
      .unwrap()
      .catch((error: unknown) => {
        // An older control-plane pod can reject the new field during a rollout.
        if (typeof error === "object" && error !== null && "status" in error && error.status === 422) {
          return beginOnboarding({ onboardingRequest }).unwrap();
        }
        throw error;
      }));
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
  }, [automatic, beginOnboarding, features, hasTerms, loaded, patchNoteSettled, waitingForFeatures]);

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
