// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { AccessInterruption, AccessNotice } from "./AccessInterruption";
import { useTeamInterruption } from "../hooks/accessInterruption";
import { useTranslation } from "react-i18next";
import MainLayout from "@shared/layouts/MainLayout/MainLayout";
import { useManagerPlatformAdmin } from "@core/hooks/useManagerPlatformAdmin";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { isPlatformAdminRoute, usePlatformArea } from "@core/hooks/usePlatformArea";
import { useSelfTestAccess } from "@core/hooks/useSelfTestAccess";

const platformRoutes = new Set(["/settings", "/gcu", "/gdpr", "/release-notes"]);

// These business routes have their own organization guard, including for mixed roles.
const ORGANIZATION_ROUTES = new Set([
  "/admin",
  "/admin/features",
  "/admin/data-retention",
  "/admin/sso",
  "/admin/supervision",
  "/admin/platform-prompt",
  "/admin/home-settings",
  "/admin/announcements",
  "/unauthorized",
]);

/**
 * Platform governance stays separate; organization routes have their own authority. A
 * platform admin who is also a member keeps their own pages, each guarded as for anyone.
 */
export default function ManagerArea({ children }: { children: (business: boolean) => ReactNode }) {
  const access = useManagerPlatformAdmin();
  const area = usePlatformArea();
  const { pathname, search } = useLocation();
  const path = pathname.replace(/\/$/, "");
  const organizationRoute =
    ORGANIZATION_ROUTES.has(path) || /^\/admin\/(conversation-traces|observers)(\/|$)/.test(path);
  const selfTest = useSelfTestAccess(path !== "/admin/self-test");
  const { t } = useTranslation();
  useRefetchOnWindowFocus(access.refetch, false);
  const interrupted = useTeamInterruption(pathname + search, !!access.currentData && !access.isFetching, access.error);
  if (access.isLoading || (access.isFetching && !access.currentData) || area.loading || selfTest.loading) {
    return (
      <MainLayout navigation={false}>
        <p role="status">{t("common.loading")}</p>
      </MainLayout>
    );
  }
  if (((access.isError || access.error) && !interrupted) || !access.currentData) {
    return (
      <MainLayout navigation={false}>
        <AccessNotice message={t("rework.manager.unavailable")} retry={access.refetch} />
      </MainLayout>
    );
  }
  if (path === "/admin/self-test" && !selfTest.allowed) return <Navigate to="/unauthorized" replace />;
  if (area.platformArea && !isPlatformAdminRoute(path) && !platformRoutes.has(path) && !organizationRoute)
    return <Navigate to="/admin/organizations" replace />;
  // One output shape for every route, so the layout stays mounted across a space change;
  // platform governance and business routes keep their distinct admission.
  return (
    <AccessInterruption interrupted={interrupted} retry={access.refetch}>
      {children(!area.platformArea && !organizationRoute)}
    </AccessInterruption>
  );
}
