// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import type { ProtectedCapabilities } from "./Protected";
import { adminIndexPath, organizationOwnerPages } from "./organizationOwnerPages";

const NONE: ProtectedCapabilities = {
  canManageFeatures: false,
  canConfigureConversationTraces: false,
  canManageConversationTraces: false,
};
const access = (held: Partial<ProtectedCapabilities>, supervision = false) => ({
  capabilities: { ...NONE, ...held },
  supervision,
});
const paths = (...args: Parameters<typeof access>) => organizationOwnerPages(access(...args)).map((page) => page.to);

describe("organizationOwnerPages", () => {
  it("limits the SSO menu to administrators with user authentication", () => {
    const visible = (admin: boolean) =>
      organizationOwnerPages({ ...access({ canManageFeatures: true }, admin), ssoEnabled: true }).some(
        (page) => page.to === "/admin/sso",
      );
    expect(visible(false)).toBe(false);
    expect(visible(true)).toBe(true);
  });

  it("puts Supervision first when the person may open it", () => {
    expect(paths({ canManageFeatures: true }, true)).toEqual([
      "/admin/supervision",
      "/admin/data-retention",
      "/admin/platform-prompt",
      "/admin/features",
      "/admin/home-settings",
      "/admin/announcements",
    ]);
  });

  it("lists only the pages the person may open, in menu order", () => {
    expect(paths({ canManageFeatures: true })).toEqual([
      "/admin/platform-prompt",
      "/admin/features",
      "/admin/home-settings",
      "/admin/announcements",
    ]);
    expect(paths({}, true)).toEqual(["/admin/supervision", "/admin/data-retention", "/admin/announcements"]);
  });
});

describe("adminIndexPath", () => {
  it("keeps capture settings in the menu without reopening the dialog on return to /admin", () => {
    const held = { canConfigureConversationTraces: true, canManageFeatures: true };
    expect(paths(held)[0]).toBe("/admin/conversation-traces/settings");
    expect(adminIndexPath({ ...access(held), platformOwner: false })).toBe("/admin/observers");
  });

  it("offers diagnostics and management only for their separate organization grants", () => {
    const held = { canConfigureConversationTraces: true, canManageConversationTraces: true };
    expect(paths(held)).toEqual([
      "/admin/conversation-traces",
      "/admin/conversation-traces/settings",
      "/admin/observers",
    ]);
    expect(paths({ canManageConversationTraces: true })).toEqual(["/admin/conversation-traces"]);
    expect(paths({ canConfigureConversationTraces: true })).toEqual([
      "/admin/conversation-traces/settings",
      "/admin/observers",
    ]);
    expect(adminIndexPath({ ...access(held), platformOwner: true })).toBe("/admin/conversation-traces");
    expect(adminIndexPath({ ...access({ ...held, canManageFeatures: true }), platformOwner: false })).toBe(
      "/admin/conversation-traces",
    );
  });

  it("lands on the first organization menu page: Supervision when allowed", () => {
    expect(adminIndexPath({ ...access({ canManageFeatures: true }, true), platformOwner: true })).toBe(
      "/admin/supervision",
    );
  });

  it("lands on Supervision before the conversation trace pages", () => {
    const held = { canManageConversationTraces: true, canConfigureConversationTraces: true };
    expect(paths(held, true)[0]).toBe("/admin/supervision");
    expect(adminIndexPath({ ...access(held, true), platformOwner: false })).toBe("/admin/supervision");
  });

  it("lands on the first allowed page without Supervision", () => {
    expect(adminIndexPath({ ...access({ canManageFeatures: true }), platformOwner: true })).toBe(
      "/admin/platform-prompt",
    );
  });

  it("opens the platform space for a platform admin with no organization page", () => {
    expect(adminIndexPath({ ...access({}), platformOwner: true })).toBe("/admin/organizations");
  });

  it("keeps everyone else out", () => {
    expect(adminIndexPath({ ...access({}), platformOwner: false })).toBe("/unauthorized");
  });
});
