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

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../i18n";
import { ManagedChatWelcome } from "./ManagedChatWelcome";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let firstName: string | null;
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { GetUserGivenName: () => firstName },
}));
vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({}),
}));

describe("ManagedChatWelcome", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("fr");
    container = document.createElement("div");
    root = createRoot(container);
    firstName = null;
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.useRealTimers();
    sessionStorage.clear();
  });

  function showWelcome() {
    act(() => root.render(<ManagedChatWelcome />));
    return container.textContent;
  }

  function reloadWelcome() {
    act(() => root.unmount());
    root = createRoot(container);
    return showWelcome();
  }

  it.each([
    [4, 59, "Une question à éclaircir cette nuit ?"],
    [5, 0, "On commence par quoi ce matin ?"],
    [11, 59, "On commence par quoi ce matin ?"],
    [12, 0, "Une idée à creuser ce midi ?"],
    [12, 59, "Une idée à creuser ce midi ?"],
    [13, 0, "Sur quoi on avance cet après-midi ?"],
    [17, 59, "Sur quoi on avance cet après-midi ?"],
    [18, 0, "Qu'est-ce qu'on prépare ce soir ?"],
    [21, 59, "Qu'est-ce qu'on prépare ce soir ?"],
    [22, 0, "Une question à éclaircir cette nuit ?"],
  ])("offers the time-appropriate greeting at local %i:%i", (hour, minute, expected) => {
    vi.setSystemTime(new Date(2026, 11, 2, hour, minute));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe(expected);
  });

  it.each([
    ["dimanche", 6],
    ["lundi", 7],
    ["mardi", 8],
    ["mercredi", 9],
    ["jeudi", 10],
    ["vendredi", 11],
    ["samedi", 12],
  ])("can name %s in the greeting", (weekday, day) => {
    vi.setSystemTime(new Date(2026, 11, day, 10));
    vi.spyOn(Math, "random").mockReturnValue(0.5);

    expect(showWelcome()).toBe(`On avance sur quoi ce ${weekday} ?`);
  });

  it.each([
    [6, "Une idée à creuser ce week-end ?"],
    [7, "Qu'est-ce qu'on lance cette semaine ?"],
    [11, "On fait le point ce vendredi ?"],
    [12, "Une idée à creuser ce week-end ?"],
  ])("can offer the special greeting on December %i", (day, expected) => {
    vi.setSystemTime(new Date(2026, 11, day, 10));
    vi.spyOn(Math, "random").mockReturnValue(0.7);

    expect(showWelcome()).toBe(expected);
  });

  it("uses the interface language for the weekday and the rest of the sentence", async () => {
    await i18n.changeLanguage("en");
    vi.setSystemTime(new Date(2026, 11, 2, 10));
    vi.spyOn(Math, "random").mockReturnValue(0.5);

    expect(showWelcome()).toBe("What are we tackling this Wednesday?");
  });

  it("uses the given name in a contextual greeting when it is available", () => {
    firstName = "Simon";
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe("On commence par quoi ce matin, Simon ?");
  });

  it("shows a different greeting on reload even when the draw and time are the same", () => {
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe("On commence par quoi ce matin ?");
    expect(reloadWelcome()).toBe("On avance sur quoi ce mercredi ?");
  });

  it("uses the legacy name fallback in theme copy and skips duplicate themed greetings on reload", () => {
    const draft = "chatbot.startConversationVariantDraft";
    const explore = "chatbot.startConversationVariantExplore";
    const defaultDraft = i18n.getResource("fr", "translation", draft);
    const defaultExplore = i18n.getResource("fr", "translation", explore);
    i18n.addResource("fr", "translation", draft, "{{username}} ! Une idée à explorer ?");
    i18n.addResource("fr", "translation", explore, "{{username}} ! Une idée à  explorer ?");
    try {
      vi.setSystemTime(new Date(2026, 11, 2, 9));
      vi.spyOn(Math, "random").mockReturnValue(0);

      expect(showWelcome()).toBe("Bonjour ! Une idée à explorer ?");
      expect(reloadWelcome()).toBe("On avance sur quoi ce mercredi ?");
    } finally {
      i18n.addResource("fr", "translation", draft, defaultDraft);
      i18n.addResource("fr", "translation", explore, defaultExplore);
    }
  });

  it("keeps the greeting until reload and then reads the new local time", () => {
    vi.setSystemTime(new Date(2026, 11, 2, 11, 59));
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    expect(showWelcome()).toBe("On commence par quoi ce matin ?");

    vi.setSystemTime(new Date(2026, 11, 2, 12));
    expect(showWelcome()).toBe("On commence par quoi ce matin ?");
    expect(reloadWelcome()).toBe("Une idée à creuser ce midi ?");
  });
});
