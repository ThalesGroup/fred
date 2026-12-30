// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../locales/en/translation.json";
import fr from "../../../../locales/fr/translation.json";
import { writeRichClipboard } from "@rework/utils/clipboardUtils";
import ReleaseNotesPage from "./ReleaseNotesPage";

vi.mock("@rework/utils/clipboardUtils", () => ({ writeRichClipboard: vi.fn() }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const sha = "1234567890abcdef1234567890abcdef12345678";
const metadata = { version: "v5-dev", branch: "weaver", commit: sha, date: "2026-12-24T10:30:00.000Z" };
const i18n = createInstance();
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await i18n.init({
    lng: "en",
    resources: { en: { translation: en }, fr: { translation: fr } },
    interpolation: { escapeValue: false },
  });
  vi.stubGlobal("__FRED_BUILD_INFO__", metadata);
  vi.stubGlobal("fetch", vi.fn());
  vi.mocked(writeRichClipboard).mockResolvedValue(true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function render() {
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <ReleaseNotesPage />
        </MemoryRouter>
      </I18nextProvider>,
    ),
  );
}
function copyButton() {
  return [...container.querySelectorAll("button")].find((button) =>
    button.textContent.includes(i18n.t("rework.releaseNotes.copy")),
  )!;
}

describe("ReleaseNotesPage", () => {
  it("shows the injected build, links the full commit and copies all three full values without fetching markdown", async () => {
    vi.useFakeTimers();
    render();
    expect(container.textContent).toContain("weaver · v5-dev");
    const link = container.querySelector<HTMLAnchorElement>(`a[href$="${sha}"]`)!;
    expect(link.href).toBe(`https://github.com/ThalesGroup/fred/commit/${sha}`);
    expect(link.textContent).toBe(sha.slice(0, 9));
    expect(container.querySelector("time")?.dateTime).toBe(metadata.date);
    expect(container.textContent).toContain("2026-12-24 10:30:00 UTC");
    await act(async () => copyButton().click());
    expect(writeRichClipboard).toHaveBeenCalledWith(
      "",
      `weaver · v5-dev\nBranch: weaver\nCommit: ${sha}\nBuild date (UTC): ${metadata.date}`,
    );
    expect(container.querySelector('[role="status"]')?.textContent).toBe(en.rework.releaseNotes.copied);
    act(() => vi.advanceTimersByTime(2000));
    expect(container.querySelector('[role="status"]')?.textContent).toBe("");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["en", "fr"])("shows and copies explicit unknown values in %s", async (language) => {
    vi.stubGlobal("__FRED_BUILD_INFO__", { version: null, branch: null, commit: null, date: null });
    await i18n.changeLanguage(language);
    render();
    const labels = language === "fr" ? fr.rework.releaseNotes : en.rework.releaseNotes;
    expect(container.textContent).toContain("weaver · 5.x.x");
    expect([...container.querySelectorAll("dd")].map((node) => node.textContent)).toEqual(
      Array(3).fill(labels.unknown),
    );
    expect(container.querySelector('a[href*="github.com"]')).toBeNull();
    await act(async () => copyButton().click());
    expect(writeRichClipboard).toHaveBeenCalledWith(
      "",
      `${labels.branch}: ${labels.unknown}\n${labels.commit}: ${labels.unknown}\n${labels.date}: ${labels.unknown}`,
    );
  });

  it("reports clipboard failure in the page", async () => {
    vi.mocked(writeRichClipboard).mockResolvedValue(false);
    await i18n.changeLanguage("fr");
    render();
    await act(async () => copyButton().click());
    expect(container.querySelector('[role="status"]')?.textContent).toBe(fr.rework.releaseNotes.copyFailed);
  });

  it("keeps the codename card accessible", () => {
    render();
    const button = [...container.querySelectorAll("button")].find((button) => button.textContent.includes("weaver ·"))!;
    act(() => button.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("weaver · v5-dev");
    expect(dialog.querySelector("img")?.getAttribute("alt")).toBe("weaver");
  });
});
