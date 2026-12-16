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

  function showWelcome(Welcome = ManagedChatWelcome) {
    act(() => root.render(<Welcome />));
    return container.textContent;
  }

  function reloadWelcome() {
    act(() => root.unmount());
    root = createRoot(container);
    return showWelcome();
  }

  it.each([
    [4, 59, "cette nuit"],
    [5, 0, "ce matin"],
    [11, 59, "ce matin"],
    [12, 0, "ce midi"],
    [12, 59, "ce midi"],
    [13, 0, "cet après-midi"],
    [17, 59, "cet après-midi"],
    [18, 0, "ce soir"],
    [21, 59, "ce soir"],
    [22, 0, "cette nuit"],
  ])("uses the time-appropriate expression at local %i:%i", (hour, minute, moment) => {
    vi.setSystemTime(new Date(2026, 11, 2, hour, minute));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe(`Une idée à concrétiser ${moment} ?`);
  });

  it.each([
    [0.3, "Une priorité en tête ?"],
    [0.31, "Sur quoi pouvons-nous avancer ce midi ?"],
    [0.4, "Un sujet à traiter ce midi ?"],
    [0.47, "Une idée à concrétiser ce midi ?"],
  ])("prioritizes lunchtime invitations while keeping a general draw of %f", (draw, expected) => {
    vi.setSystemTime(new Date(2026, 11, 2, 12));
    vi.spyOn(Math, "random").mockReturnValue(draw);

    expect(showWelcome()).toBe(expected);
  });

  it.each([7, 11, 12])("uses the time for the chat invitation on December %i", (day) => {
    vi.setSystemTime(new Date(2026, 11, day, 10));
    vi.spyOn(Math, "random").mockReturnValue(0.31);

    expect(showWelcome()).toBe("Sur quoi pouvons-nous avancer ce matin ?");
  });

  it("uses the given name in a contextual greeting when it is available", () => {
    firstName = "Simon";
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    vi.spyOn(Math, "random").mockReturnValue(0.31);

    expect(showWelcome()).toBe("Sur quoi pouvons-nous avancer ce matin, Simon ?");
  });

  it("reserves the name for chat only after it appears in the invitation", async () => {
    vi.resetModules();
    const { ManagedChatWelcome: FreshWelcome } = await import("./ManagedChatWelcome");
    const { canUseWelcomeName } = await import("@rework/utils/welcomeContext");
    const address = "chatbot.welcome.address";
    const shipped = i18n.getResource("fr", "translation", address);
    firstName = "Simon";
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    vi.spyOn(Math, "random").mockReturnValue(0.31);
    try {
      i18n.addResource("fr", "translation", address, ", mon ami");
      expect(showWelcome(FreshWelcome)).toBe("Sur quoi pouvons-nous avancer ce matin, mon ami ?");
      expect(canUseWelcomeName("home")).toBe(true);

      i18n.addResource("fr", "translation", address, shipped);
      expect(showWelcome(FreshWelcome)).toBe("Sur quoi pouvons-nous avancer ce matin, Simon ?");
      expect(canUseWelcomeName("home")).toBe(false);
    } finally {
      i18n.addResource("fr", "translation", address, shipped);
    }
  });

  it("uses the English order and punctuation for a time expression and given name", async () => {
    await i18n.changeLanguage("en");
    firstName = "Simon";
    vi.setSystemTime(new Date(2026, 11, 2, 12));
    vi.spyOn(Math, "random").mockReturnValue(0.31);

    expect(showWelcome()).toBe("What can we make progress on at lunchtime, Simon?");
  });

  it("uses the English nighttime expression after midnight", async () => {
    await i18n.changeLanguage("en");
    vi.setSystemTime(new Date(2026, 11, 2, 2));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe("An idea you'd like to put into action tonight?");
  });

  it.each([
    [null, "Une tâche à terminer ?"],
    ["Simon", "Une tâche à terminer, Simon ?"],
  ])("composes the general greeting for a profile with given name %s", (name, expected) => {
    firstName = name;
    vi.setSystemTime(new Date(2026, 11, 2, 23));
    vi.spyOn(Math, "random").mockReturnValue(0.17);

    expect(showWelcome()).toBe(expected);
  });

  it("shows a different greeting on reload even when the draw and time are the same", () => {
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    expect(showWelcome()).toBe("Une idée à concrétiser ce matin ?");
    expect(reloadWelcome()).toBe("Un sujet à traiter ce matin ?");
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
      const draw = vi.spyOn(Math, "random").mockReturnValue(0.17);

      expect(showWelcome()).toBe("Bonjour ! Une idée à explorer ?");
      draw.mockReturnValue(0.19);
      expect(reloadWelcome()).toBe("Sur quoi pouvons-nous avancer ce matin ?");
    } finally {
      i18n.addResource("fr", "translation", analyze, defaultAnalyze);
      i18n.addResource("fr", "translation", search, defaultSearch);
    }
  });

  it("avoids a repeated greeting after the local time period changes", () => {
    const draft = "chatbot.startConversationVariantDraft";
    const defaultDraft = i18n.getResource("fr", "translation", draft);
    i18n.addResource("fr", "translation", draft, "Sur quoi pouvons-nous avancer ce soir ?");
    try {
      vi.setSystemTime(new Date(2026, 11, 7, 21, 59));
      const draw = vi.spyOn(Math, "random").mockReturnValue(0.31);
      expect(showWelcome()).toBe("Sur quoi pouvons-nous avancer ce soir ?");

      vi.setSystemTime(new Date(2026, 11, 7, 22));
      draw.mockReturnValue(0);
      expect(reloadWelcome()).toBe("Par quoi souhaitez-vous commencer ?");
    } finally {
      i18n.addResource("fr", "translation", draft, defaultDraft);
    }
  });

  it("keeps the greeting until reload and then reads the new local time", () => {
    vi.setSystemTime(new Date(2026, 11, 2, 11, 59));
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    expect(showWelcome()).toBe("Une idée à concrétiser ce matin ?");

    vi.setSystemTime(new Date(2026, 11, 2, 12));
    expect(showWelcome()).toBe("Une idée à concrétiser ce matin ?");
    expect(reloadWelcome()).toBe("Un sujet à traiter ce midi ?");
  });
});
