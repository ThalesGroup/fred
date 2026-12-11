// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import type { ProtectedCapabilities } from "./Protected";
import { adminIndexPath, organizationOwnerPages } from "./organizationOwnerPages";

const NONE: ProtectedCapabilities = {
  canAdmin: false,
  canObservePlatform: false,
  canManageTeams: false,
  canManagePlatformAccess: false,
  canManageFeatures: false,
  canEditPlatformPrompt: false,
  canConfigureConversationTraces: false,
  canManageConversationTraces: false,
};
const access = (held: Partial<ProtectedCapabilities>, supervision = false, platformAccessEnabled = false) => ({
  capabilities: { ...NONE, ...held },
  supervision,
  platformAccessEnabled,
});
const paths = (...args: Parameters<typeof access>) => organizationOwnerPages(access(...args)).map((page) => page.to);

describe("organizationOwnerPages", () => {
  it("puts Supervision first when the person may open it", () => {
    expect(paths({ canManageFeatures: true }, true)).toEqual([
      "/admin/supervision",
      "/admin/platform-prompt",
      "/admin/features",
      "/admin/home-settings",
    ]);
  });

  it("lists only the pages the person may open, in menu order", () => {
    expect(paths({ canManageFeatures: true })).toEqual([
      "/admin/platform-prompt",
      "/admin/features",
      "/admin/home-settings",
    ]);
    expect(paths({ canAdmin: true }, true, true)).toEqual([
      "/admin/supervision",
      "/admin/teams",
      "/admin/platform-roles",
      "/admin/tasks",
      "/admin/analytics",
      "/admin/annonces",
      "/admin/interface",
      "/admin/migration",
      "/admin/corpus-audit",
      "/admin/platform-access",
    ]);
  });

  it("leaves Platform access out when the deployment disables it", () => {
    expect(paths({ canManagePlatformAccess: true })).toEqual(["/admin/teams"]);
    expect(paths({ canManagePlatformAccess: true }, false, true)).toEqual(["/admin/teams", "/admin/platform-access"]);
  });
});

describe("adminIndexPath", () => {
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
    expect(adminIndexPath({ ...access({ canObservePlatform: true }), platformOwner: false })).toBe("/admin/analytics");
  });

  it("opens the platform space for a platform admin with no organization page", () => {
    expect(adminIndexPath({ ...access({}), platformOwner: true })).toBe("/admin/organizations");
  });

  it("keeps everyone else out", () => {
    expect(adminIndexPath({ ...access({}), platformOwner: false })).toBe("/unauthorized");
  });
});
