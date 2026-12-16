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

// Keep the last Home cue for this page load, even when navigation swaps layouts.
let homeGreetingUsedTime = false;

type WelcomeScreen = "home" | "chat";
let namedWelcomeScreen: WelcomeScreen | undefined;

export function setHomeGreetingUsedTime(usedTime: boolean) {
  homeGreetingUsedTime = usedTime;
}

export function getHomeGreetingUsedTime() {
  return homeGreetingUsedTime;
}

export function canUseWelcomeName(screen: WelcomeScreen) {
  return namedWelcomeScreen === undefined || namedWelcomeScreen === screen;
}

export function rememberWelcomeName(screen: WelcomeScreen) {
  namedWelcomeScreen ??= screen;
}

function momentForHour(hour: number) {
  if (hour < 5 || hour >= 22) return "night";
  if (hour < 12) return "morning";
  if (hour < 13) return "lunch";
  if (hour < 18) return "afternoon";
  return "evening";
}

/** Snapshot the browser's clock when a welcome screen opens. */
export function localWelcomeTime(date = new Date()) {
  const hour = date.getHours();
  return {
    date,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    weekday: date.getDay(),
    moment: momentForHour(hour),
  };
}
