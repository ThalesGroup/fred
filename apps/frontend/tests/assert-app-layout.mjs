// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { expect } from "@playwright/test";

// Inside a space the header opens shortcuts; Home displays them directly.
export function spaceSwitcher(page) {
  return page.locator('[data-tour="nav-home"] button[aria-expanded][aria-label]');
}

export async function spaceShortcuts(page) {
  const shortcuts = page.locator('fieldset[aria-label="My spaces"]');
  await expect(shortcuts.or(spaceSwitcher(page)).first()).toBeVisible();
  if (!(await shortcuts.isVisible())) await spaceSwitcher(page).click();
  await expect(shortcuts).toBeVisible();
  return shortcuts;
}

export async function openSpace(page, label) {
  const shortcuts = await spaceShortcuts(page);
  await shortcuts.getByRole(label === "My personal space" ? "button" : "link", { name: label, exact: true }).click();
}

// Check browser geometry, not just presence: a collapsed shell leaves every
// navigation item visible while moving the account trigger to the top.
export async function assertAccountAtBottom(page) {
  const account = page.getByRole("button", { name: /'s account$/ });
  await expect(account).toBeVisible();
  await expect
    .poll(async () => {
      const box = await account.boundingBox();
      return box ? page.viewportSize().height - box.y - box.height : -1;
    })
    .toBeGreaterThanOrEqual(0);
  await expect
    .poll(async () => {
      const box = await account.boundingBox();
      return box ? page.viewportSize().height - box.y - box.height : Infinity;
    })
    .toBeLessThanOrEqual(24);
}
