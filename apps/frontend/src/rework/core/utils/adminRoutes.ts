// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

/** Organization admin pages served by the platform shell. */
export function isOrganizationAdminRoute(pathname: string): boolean {
  return (
    /^\/admin\/(conversation-traces|observers)(\/|$)/.test(pathname) ||
    [
      "/admin/features",
      "/admin/supervision",
      "/admin/data-retention",
      "/admin/sso",
      "/admin/platform-prompt",
      "/admin/home-settings",
    ].includes(pathname.replace(/\/$/, ""))
  );
}
