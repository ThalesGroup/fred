// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { expect } from "@playwright/test";

// The space switcher opens Home, the personal space and every accessible space.
export function spaceSwitcher(page) {
  return page.locator('[data-tour="nav-home"] button[aria-haspopup="listbox"]');
}

export async function openSpace(page, label) {
  await spaceSwitcher(page).click();
  await page.getByRole("option", { name: label, exact: true }).click();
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
