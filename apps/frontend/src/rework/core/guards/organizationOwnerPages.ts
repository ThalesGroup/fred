// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { IconProps } from "@shared/atoms/Icon/Icon.tsx";
import { isProtectedAllowed, type ProtectedCapabilities, type ProtectedRequirement } from "./Protected";

export interface OrganizationAdminPage {
  to: string;
  labelKey: string;
  icon: IconProps;
  dialog?: boolean;
  /** The route guard's requirement; "supervision" is the `administer_organization` check. */
  requires: Exclude<ProtectedRequirement, "admin"> | "supervision" | "announcements";
}

/** The organization owner menu, in order. */
const PAGES: OrganizationAdminPage[] = [
  {
    to: "/admin/supervision",
    labelKey: "rework.supervision.title",
    icon: { category: "outlined", type: "analytics", filled: false },
    requires: "supervision",
  },
  {
    to: "/admin/data-retention",
    labelKey: "rework.retention.title",
    icon: { category: "outlined", type: "schedule", filled: false },
    requires: "supervision",
  },
  {
    to: "/admin/sso",
    labelKey: "rework.sso.title",
    icon: { category: "outlined", type: "groups", filled: false },
    requires: "supervision",
  },
  {
    to: "/admin/conversation-traces",
    labelKey: "rework.admin.conversationTraces.title",
    icon: { category: "outlined", type: "search", filled: false },
    requires: "conversationTraces",
  },
  {
    to: "/admin/conversation-traces/settings",
    dialog: true,
    labelKey: "rework.admin.conversationTraces.captureSettings",
    icon: { category: "outlined", type: "tune", filled: false },
    requires: "conversationTraceSettings",
  },
  {
    to: "/admin/observers",
    labelKey: "rework.admin.conversationTraces.observers",
    icon: { category: "outlined", type: "groups", filled: false },
    requires: "conversationTraceSettings",
  },
  {
    to: "/admin/platform-prompt",
    labelKey: "rework.sidebar.admin.menu.platformPrompt",
    icon: { category: "outlined", type: "auto_awesome", filled: false },
    requires: "features",
  },
  {
    to: "/admin/features",
    labelKey: "rework.sidebar.admin.menu.features",
    icon: { category: "outlined", type: "tune", filled: false },
    requires: "features",
  },
  {
    to: "/admin/home-settings",
    labelKey: "rework.uiSettings.home.title",
    icon: { category: "outlined", type: "home", filled: false },
    requires: "features",
  },
  {
    to: "/admin/announcements",
    labelKey: "rework.notices.title",
    icon: { category: "outlined", type: "campaign", filled: false },
    requires: "announcements",
  },
];

export interface OrganizationAdminAccess {
  /** `canManageFeatures` carries the organization owner role. */
  capabilities: ProtectedCapabilities;
  supervision: boolean;
  ssoEnabled?: boolean;
}

/** The organization owner pages this person can open, in menu order. */
export function organizationOwnerPages(access: OrganizationAdminAccess): OrganizationAdminPage[] {
  return PAGES.filter((page) => {
    if (page.to === "/admin/sso" && !access.ssoEnabled) return false;
    if (page.requires === "announcements") return access.supervision || access.capabilities.canManageFeatures;
    if (page.requires === "supervision") return access.supervision;
    return isProtectedAllowed(page.requires, access.capabilities);
  });
}

/** Skip dialogs because closing them navigates back to /admin. */
export function adminIndexPath(access: OrganizationAdminAccess & { platformOwner: boolean }): string {
  const landing = organizationOwnerPages(access).find((page) => !page.dialog);
  return landing?.to ?? (access.platformOwner ? "/admin/organizations" : "/unauthorized");
}
