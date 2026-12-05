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
    [4, 59, "maintenant"],
    [5, 0, "ce matin"],
    [11, 59, "ce matin"],
    [12, 0, "ce midi"],
    [12, 59, "ce midi"],
    [13, 0, "cet après-midi"],
    [17, 59, "cet après-midi"],
    [18, 0, "ce soir"],
    [21, 59, "ce soir"],
    [22, 0, "maintenant"],
  ])("uses the time-appropriate expression at local %i:%i", (hour, minute, moment) => {
    vi.setSystemTime(new Date(2026, 11, 2, hour, minute));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe(`Un point à éclaircir ${moment} ?`);
  });

  it.each([
    [0.69, "On lance quoi ce midi ?"],
    [0.75, "Une idée à creuser ce midi ?"],
    [0.85, "Et si on préparait quelque chose ce midi ?"],
  ])("can combine a different prompt with the same lunchtime expression with a draw of %f", (draw, expected) => {
    vi.setSystemTime(new Date(2026, 11, 2, 12));
    vi.spyOn(Math, "random").mockReturnValue(draw);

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
    vi.spyOn(Math, "random").mockReturnValue(0.34);

    expect(showWelcome()).toBe(`On lance quoi ce ${weekday} ?`);
  });

  it.each([
    [6, "Une idée à creuser ce week-end ?"],
    [7, "On lance quoi cette semaine ?"],
    [11, "On fait le point avant le week-end ?"],
    [12, "Une idée à creuser ce week-end ?"],
  ])("can offer the special greeting on December %i", (day, expected) => {
    vi.setSystemTime(new Date(2026, 11, day, 10));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe(expected);
  });

  it("uses the interface language for the weekday and the rest of the sentence", async () => {
    await i18n.changeLanguage("en");
    vi.setSystemTime(new Date(2026, 11, 2, 10));
    vi.spyOn(Math, "random").mockReturnValue(0.34);

    expect(showWelcome()).toBe("Where shall we start this Wednesday?");
  });

  it("uses the given name in a contextual greeting when it is available", () => {
    firstName = "Simon";
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    vi.spyOn(Math, "random").mockReturnValue(0.69);

    expect(showWelcome()).toBe("On lance quoi ce matin, Simon ?");
  });

  it("uses the English order and punctuation for a time expression and given name", async () => {
    await i18n.changeLanguage("en");
    firstName = "Simon";
    vi.setSystemTime(new Date(2026, 11, 2, 12));
    vi.spyOn(Math, "random").mockReturnValue(0.69);

    expect(showWelcome()).toBe("Where shall we start at lunchtime, Simon?");
  });

  it("uses an immediate invitation in English after midnight", async () => {
    await i18n.changeLanguage("en");
    vi.setSystemTime(new Date(2026, 11, 2, 2));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe("Something you'd like to clear up right now?");
  });

  it.each([
    [null, "On s'attaque à quoi ?"],
    ["Simon", "On s'attaque à quoi, Simon ?"],
  ])("composes the general greeting for a profile with given name %s", (name, expected) => {
    firstName = name;
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    vi.spyOn(Math, "random").mockReturnValue(0.2);

    expect(showWelcome()).toBe(expected);
  });

  it("shows a different greeting on reload even when the draw and time are the same", () => {
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe("Un point à éclaircir ce matin ?");
    expect(reloadWelcome()).toBe("Et si on préparait quelque chose ce matin ?");
  });

  it("uses the legacy name fallback in theme copy and skips duplicate themed greetings on reload", () => {
    const analyze = "chatbot.startConversationVariantAnalyze";
    const search = "chatbot.startConversationVariantSearch";
    const defaultAnalyze = i18n.getResource("fr", "translation", analyze);
    const defaultSearch = i18n.getResource("fr", "translation", search);
    i18n.addResource("fr", "translation", analyze, "{{username}} ! Une idée à explorer ?");
    i18n.addResource("fr", "translation", search, "{{username}} ! Une idée à  explorer ?");
    try {
      vi.setSystemTime(new Date(2026, 11, 2, 9));
      vi.spyOn(Math, "random").mockReturnValue(0.2);

      expect(showWelcome()).toBe("Bonjour ! Une idée à explorer ?");
      expect(reloadWelcome()).toBe("On lance quoi ce mercredi ?");
    } finally {
      i18n.addResource("fr", "translation", analyze, defaultAnalyze);
      i18n.addResource("fr", "translation", search, defaultSearch);
    }
  });

  it("avoids a repeated greeting after the local weekday changes", () => {
    const draft = "chatbot.startConversationVariantDraft";
    const defaultDraft = i18n.getResource("fr", "translation", draft);
    i18n.addResource("fr", "translation", draft, "On lance quoi ce lundi ?");
    try {
      vi.setSystemTime(new Date(2026, 11, 7, 23, 59));
      const draw = vi.spyOn(Math, "random").mockReturnValue(0.34);
      expect(showWelcome()).toBe("On lance quoi ce lundi ?");

      vi.setSystemTime(new Date(2026, 11, 8, 0));
      draw.mockReturnValue(0);
      expect(reloadWelcome()).toBe("Qu'est-ce qu'on explore ?");
    } finally {
      i18n.addResource("fr", "translation", draft, defaultDraft);
    }
  });

  it("keeps the greeting until reload and then reads the new local time", () => {
    vi.setSystemTime(new Date(2026, 11, 2, 11, 59));
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    expect(showWelcome()).toBe("Un point à éclaircir ce matin ?");

    vi.setSystemTime(new Date(2026, 11, 2, 12));
    expect(showWelcome()).toBe("Un point à éclaircir ce matin ?");
    expect(reloadWelcome()).toBe("Et si on préparait quelque chose ce midi ?");
  });
});
