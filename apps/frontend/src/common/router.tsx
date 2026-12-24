// Copyright Thales 2025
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

import SpaceLanding from "@components/pages/HomePage/SpaceLanding";
import MainLayout from "@shared/layouts/MainLayout/MainLayout.tsx";
import React, { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { createBrowserRouter, Navigate, RouteObject, useParams, Outlet, useLocation } from "react-router-dom";
import LoadingWithProgress from "../components/LoadingWithProgress";
import { Protected } from "@core/guards/Protected";
import { adminIndexPath } from "@core/guards/organizationOwnerPages";
import { useUserCapabilities } from "@hooks/useUserCapabilities.ts";
import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import { PageError, RouteError } from "@components/pages/PageError/PageError.tsx";
import Unauthorized from "@components/pages/PageUnauthorized/PageUnauthorized.tsx";
import { getConfig } from "./config";
import { KeyCloakService } from "../security/KeycloakService";
import { WorkingOrganizationProvider } from "@core/hooks/useWorkingOrganization";
import { isWeaverContentRoute } from "@core/utils/weaverContentRoute";
import { useManagerPlatformAdmin } from "@core/hooks/useManagerPlatformAdmin";
import { useOrganizationOwner } from "@core/hooks/useOrganizationOwner";
import ManagerArea from "@core/guards/ManagerArea";
import WorkspaceGuard from "@core/guards/WorkspaceGuard";
import OnboardingGuard from "@core/guards/OnboardingGuard";
import AnnouncementStack from "../rework/features/announcements/AnnouncementStack";
import PatchNoteGate from "../rework/features/announcements/PatchNoteGate";
import appStyles from "../app/App.module.css";
import {
  OrganizationSupervisionAccessProvider,
  useOrganizationSupervisionAccess,
} from "@core/hooks/useOrganizationSupervisionAccess";

// Pages load on demand: each route's code arrives with its first visit, so
// startup carries only the shell (guards, layout, landing redirect). The
// Suspense boundaries are SuspenseWrapper around the two outlets below.
const AdminTeamsPage = lazy(() => import("@components/pages/admin/AdminTeamsPage/AdminTeamsPage.tsx"));
const AnalyticsPage = lazy(() => import("@components/pages/admin/AnalyticsPage/AnalyticsPage.tsx"));
const AnnouncementsPage = lazy(() => import("@components/pages/admin/AnnouncementsPage/AnnouncementsPage.tsx"));
const FeaturesPage = lazy(() => import("@components/pages/admin/FeaturesPage/FeaturesPage.tsx"));
const PlatformPromptPage = lazy(() => import("@components/pages/admin/PlatformPromptPage/PlatformPromptPage.tsx"));
const HomeSettingsSection = lazy(() => import("@components/pages/admin/UiSettingsPage/HomeSettingsSection"));
const UiSettingsPage = lazy(() => import("@components/pages/admin/UiSettingsPage/UiSettingsPage.tsx"));
const PlatformRolesPage = lazy(() => import("@components/pages/admin/PlatformRolesPage/PlatformRolesPage.tsx"));
const PlatformAccessPage = lazy(() => import("@components/pages/admin/PlatformAccessPage/PlatformAccessPage"));
const MonitorPage = lazy(() => import("@components/pages/admin/MonitorPage/MonitorPage"));
const OrganizationsPage = lazy(() => import("@components/pages/admin/OrganizationsPage/OrganizationsPage"));
const ProvisioningPage = lazy(() => import("@components/pages/admin/ProvisioningPage/ProvisioningPage"));
const ConversationTraceListPage = lazy(
  () => import("@components/pages/admin/ConversationTraces/ConversationTraceListPage"),
);
const ConversationTraceInspectorPage = lazy(
  () => import("@components/pages/admin/ConversationTraces/ConversationTraceInspectorPage"),
);
const ConversationTraceSettingsPage = lazy(async () => ({
  default: (await import("@components/pages/admin/ConversationTraces/ConversationTraceSettings"))
    .ConversationTraceSettingsPage,
}));
const WeaverSelfTests = lazy(() => import("@components/pages/admin/SelfTestPage/WeaverSelfTestPage"));
const OrganizationSupervisionPage = lazy(
  () => import("@components/pages/OrganizationSupervisionPage/OrganizationSupervisionPage"),
);
const DocumentViewerPage = lazy(() => import("@components/pages/DocumentViewerPage/DocumentViewerPage.tsx"));
const GcuPageContent = lazy(async () => ({
  default: (await import("@components/pages/GcuPage/GcuPage.tsx")).GcuPageContent,
}));
const GdprPage = lazy(() => import("@components/pages/GdprPage/GdprPage.tsx"));
const HomePage = lazy(() => import("@components/pages/HomePage/HomePage.tsx"));
const ManagedChatPage = lazy(() => import("@components/pages/ManagedChatPage/ManagedChatPage.tsx"));
const MarketplaceTeams = lazy(() => import("@components/pages/marketplace/MarketplaceTeams/MarketplaceTeams.tsx"));
const MarketplacePage = lazy(() => import("@components/pages/marketplace/MarketplacePage"));
const PptFillerHelpPage = lazy(() => import("@components/pages/PptFillerHelpPage/PptFillerHelpPage.tsx"));
const SkillsPage = lazy(() => import("@components/pages/SkillsPage/SkillsPage"));
const PromptsPage = lazy(() => import("@components/pages/PromptsPage/PromptsPage.tsx"));
const TeamProjectsPage = lazy(() => import("@components/pages/TeamProjectsPage/TeamProjectsPage.tsx"));
const TeamResourcesPage = lazy(() => import("@components/pages/TeamResourcesPage/TeamResourcesPage.tsx"));
const TeamWikiPage = lazy(() => import("@components/pages/TeamWikiPage/TeamWikiPage.tsx"));
const TeamSettingsPage = lazy(() => import("@components/pages/TeamSettingsPage/TeamSettingsPage.tsx"));
const OrganizationObserversPage = lazy(async () => ({
  default: (await import("@components/pages/TeamSettingsPage/TeamSettingsPage.tsx")).OrganizationObserversPage,
}));
const TeamLandingPage = lazy(() => import("@components/pages/TeamSettingsPage/TeamLandingPage"));
const TeamUsagePage = lazy(() => import("@components/pages/TeamUsagePage/TeamUsagePage.tsx"));
const ReleaseNotesPage = lazy(() => import("@components/pages/ReleaseNotesPage/ReleaseNotesPage.tsx"));
const TeamProcessesPage = lazy(() => import("@components/pages/ProcessPages/TeamProcessesPage"));
const ProcessEditorPage = lazy(() => import("@components/pages/ProcessPages/ProcessEditorPage"));
const ProjectOverviewPage = lazy(() => import("@components/pages/ProcessPages/ProjectOverviewPage"));
const TeamAgentsPage = lazy(() => import("@components/pages/TeamAgentsPage/TeamAgentsPage.tsx"));
const TeamApplicationHostPage = lazy(
  () => import("@components/pages/TeamApplicationHostPage/TeamApplicationHostPage.tsx"),
);
const TeamApplicationsPage = lazy(() => import("@components/pages/TeamApplicationsPage/TeamApplicationsPage.tsx"));
const UserSettingsPage = lazy(() => import("@components/pages/UserSettingsPage/UserSettingsPage.tsx"));
const TeamKnowledgeBasesPage = lazy(
  () => import("../rework/components/pages/TeamKnowledgeBasesPage/TeamKnowledgeBasesPage"),
);
const KnowledgeBaseDocumentsPage = lazy(
  () => import("../rework/components/pages/TeamKnowledgeBasesPage/KnowledgeBaseDocumentsPage"),
);
const WeaverFeaturePage = lazy(() => import("@rework/features/weaver/WeaverFeaturePage"));
const PlatformAccessDeniedPage = lazy(() => import("@components/pages/PlatformAccessPage/PlatformAccessDeniedPage"));
const FreeEnrollmentPage = lazy(() => import("@components/pages/PlatformAccessPage/FreeEnrollmentPage"));
const TaskPlayground = lazy(() => import("../pages/TaskPlayground"));
const LibraryTreePlayground = lazy(() => import("@components/pages/LibraryTreePlayground/LibraryTreePlayground.tsx"));
// The Help Center chunk carries its whole markdown corpus (HELP-01).
const HelpCenterPage = lazy(() => import("@components/pages/HelpCenterPage/HelpCenterPage.tsx"));

const SuspenseWrapper = ({ children }: { children: React.ReactNode }) => (
  <Suspense fallback={<LoadingWithProgress />}>{children}</Suspense>
);

const basename = getConfig().frontend_basename;

function AdmittedContent() {
  const { pathname, search } = useLocation();
  const agentManagement = isWeaverContentRoute(pathname);
  return (
    <OnboardingGuard key={KeyCloakService.GetSessionIdentity()} route={pathname + search}>
      <WorkingOrganizationProvider>
        <OrganizationSupervisionAccessProvider>
          <ManagerArea>
            {(business) => (
              <div className={appStyles.appContent}>
                {business && !agentManagement && <AnnouncementStack />}
                <div className={appStyles.routedContent}>
                  {business && !agentManagement && <PatchNoteGate />}
                  <WorkspaceGuard>
                    <SuspenseWrapper>
                      <Outlet />
                    </SuspenseWrapper>
                  </WorkspaceGuard>
                </div>
              </div>
            )}
          </ManagerArea>
        </OrganizationSupervisionAccessProvider>
      </WorkingOrganizationProvider>
    </OnboardingGuard>
  );
}

// Remounts cleanly on every agent change — prevents stale hook state leaking across agents.
const ManagedChatPageRoute = () => {
  const { agentInstanceId } = useParams<{ agentInstanceId: string }>();
  return <ManagedChatPage key={agentInstanceId} />;
};

const OrganizationFeaturesRoute = () => {
  const { organizationId } = useOrganizationOwner();
  return organizationId ? <FeaturesPage key={organizationId} organizationId={organizationId} /> : null;
};

const OrganizationPromptRoute = () => {
  const { organizationId } = useOrganizationOwner();
  return organizationId ? <PlatformPromptPage key={organizationId} organizationId={organizationId} /> : null;
};

const AdminIndexRoute = () => {
  const supervision = useOrganizationSupervisionAccess();
  const { isLoading, ...capabilities } = useUserCapabilities();
  const manager = useManagerPlatformAdmin();
  const organization = useOrganizationOwner();
  const trace = useConversationTraceAccess();
  if (trace.isLoading) return null;
  if (organization.isLoading || (organization.isFetching && !organization.currentData)) return null;
  if (isLoading || manager.isLoading || supervision.loading) return null;
  const target = adminIndexPath({
    capabilities: {
      ...capabilities,
      canManageFeatures: organization.isOwner,
      canManageConversationTraces: trace.canRead,
      canConfigureConversationTraces: trace.canManage,
    },
    supervision: supervision.allowed,
    platformAccessEnabled: !!getConfig()?.platform_access_enabled,
    platformOwner: manager.isAdmin,
  });
  return <Navigate to={target} replace />;
};

// Bare `/help` picks the content language from the app language, then the
// page itself redirects to the first section.
const HelpIndexRoute = () => {
  const { i18n } = useTranslation();
  const lang = i18n.language?.toLowerCase().startsWith("en") ? "en" : "fr";
  return <Navigate to={`/help/${lang}`} replace />;
};

const applicationRoutes: RouteObject[] = [
  { path: "/platform-access-denied", element: <PlatformAccessDeniedPage /> },
  { path: "/join/:token", element: <FreeEnrollmentPage /> },
  {
    path: "/",
    element: <MainLayout />,
    // A pathless route holds the page boundary, so the sidebar stays while a page loads.
    children: [
      {
        element: (
          <SuspenseWrapper>
            <Outlet />
          </SuspenseWrapper>
        ),
        children: [
          {
            // The default login return resumes work; explicit Home navigation never does.
            index: true,
            element: <SpaceLanding />,
          },
          { path: "home", element: <HomePage /> },
          ...["home/activity", "marketplace/discovery", "marketplace/trending"].map((path) => ({
            path,
            element: <HomePage />,
          })),
          { path: "home/discovery", element: <Navigate to="/marketplace/discovery" replace /> },
          { path: "home/trending", element: <Navigate to="/marketplace/trending" replace /> },
          {
            path: "team/:teamId/agents",
            element: <TeamAgentsPage />,
          },
          {
            path: "team/:teamId/managed-chat/:agentInstanceId",
            element: <ManagedChatPageRoute />,
          },
          {
            path: "team/:teamId/processes",
            element: <TeamProcessesPage />,
          },
          {
            path: "team/:teamId/processes/:processId",
            element: <ProcessEditorPage />,
          },
          {
            path: "team/:teamId/overview",
            element: <ProjectOverviewPage />,
          },
          {
            path: "team/:teamId/projects",
            element: <TeamProjectsPage />,
          },
          {
            path: "team/:teamId/skills",
            element: <SkillsPage />,
          },
          {
            path: "team/:teamId/prompts",
            element: <PromptsPage />,
          },
          {
            path: "team/:teamId/resources",
            element: <TeamResourcesPage />,
          },
          {
            path: "team/:teamId/knowledge-bases",
            element: <TeamKnowledgeBasesPage />,
          },
          {
            path: "team/:teamId/knowledge-bases/:instanceId",
            element: <KnowledgeBaseDocumentsPage />,
          },
          {
            path: "team/:teamId/wiki",
            element: <TeamWikiPage />,
          },
          {
            // Same page: the slug selects which article is open, so a wiki page is
            // deep-linkable and the browser's back button walks the pages.
            path: "team/:teamId/wiki/:slug",
            element: <TeamWikiPage />,
          },
          {
            path: "team/:teamId/apps",
            element: <TeamApplicationsPage />,
          },
          {
            // Resolve the authorized application before mounting its hosted UI.
            path: "team/:teamId/apps/:appId/*",
            element: <TeamApplicationHostPage />,
          },
          {
            path: "team/:teamId/usage",
            element: <TeamUsagePage />,
          },
          {
            // Team settings render in the main content area while the sidebar shell
            // (coloured team banner + dimmed team rail) stays mounted. Bare
            // `/settings` lands on the members section.
            path: "team/:teamId/settings",
            element: <Navigate to="members" replace />,
          },
          {
            path: "team/:teamId/settings/:section",
            element: <TeamSettingsPage />,
          },
          {
            // Resolve content and governance independently through Weaver authorization.
            path: "team/:teamId",
            element: <TeamLandingPage />,
          },
          // The marketplace opens on its first menu entry.
          { path: "marketplace", element: <Navigate to="/marketplace/teams" replace /> },
          {
            path: "marketplace/teams",
            element: <MarketplaceTeams />,
          },
          {
            path: "marketplace/prompts",
            element: <MarketplacePage kind="prompt" />,
          },
          {
            path: "marketplace/agents",
            element: <MarketplacePage kind="agent" />,
          },
          { path: "marketplace/skills", element: <MarketplacePage kind="skill" /> },
          {
            path: "admin",
            element: <AdminIndexRoute />,
          },
          {
            path: "admin/supervision",
            element: <OrganizationSupervisionPage />,
          },
          {
            path: "admin/organizations",
            element: <OrganizationsPage />,
          },
          {
            path: "admin/monitor",
            element: <MonitorPage />,
          },
          {
            path: "admin/provisioning",
            element: <ProvisioningPage />,
          },
          {
            // Common instructions belong to the active organization and its direct Owner.
            path: "admin/platform-prompt",
            element: (
              <Protected requires="features">
                <OrganizationPromptRoute />
              </Protected>
            ),
          },
          {
            path: "admin/teams",
            element: (
              <Protected requires="teamRoster">
                <AdminTeamsPage />
              </Protected>
            ),
          },
          {
            // Platform roles (PLATFORM-ADMIN-DELEGATION-RFC.md §3.7, #2405). Gated
            // on the admin role like the backend's `can_administer_users`; the
            // stricter bootstrap-root-only rules on the platform_admin relation
            // are enforced server-side and only mirrored in the page's UI.
            path: "admin/platform-access",
            element: (
              <Protected requires="platformAccess">
                <PlatformAccessPage />
              </Protected>
            ),
          },
          {
            path: "admin/platform-roles",
            element: (
              <Protected requires="admin">
                <PlatformRolesPage />
              </Protected>
            ),
          },
          {
            path: "admin/tasks",
            element: (
              <Protected requires="admin">
                <WeaverFeaturePage feature="tasks" />
              </Protected>
            ),
          },
          {
            path: "admin/conversation-traces/settings",
            element: (
              <Protected requires="conversationTraceSettings">
                <ConversationTraceSettingsPage />
              </Protected>
            ),
          },
          {
            path: "admin/observers",
            element: (
              <Protected requires="conversationTraceSettings">
                <OrganizationObserversPage />
              </Protected>
            ),
          },
          {
            path: "admin/conversation-traces",
            element: (
              <Protected requires="conversationTraces">
                <ConversationTraceListPage />
              </Protected>
            ),
          },
          {
            path: "admin/conversation-traces/:sessionId",
            element: (
              <Protected requires="conversationTraces">
                <ConversationTraceInspectorPage />
              </Protected>
            ),
          },
          {
            path: "admin/analytics",
            element: (
              <Protected requires="observer">
                <AnalyticsPage />
              </Protected>
            ),
          },
          {
            // Existing Features surface, guarded by the user's organization admin role.
            // Agent discovery is read-only; the Rust API checks organization can_manage.
            path: "admin/features",
            element: (
              <Protected requires="features">
                <OrganizationFeaturesRoute />
              </Protected>
            ),
          },
          {
            // Platform announcements: the banners every authenticated user sees at
            // the top of the app. Full platform-admin gate, matching the backend's
            // `can_manage_platform` on the admin routes.
            path: "admin/annonces",
            element: (
              <Protected requires="admin">
                <AnnouncementsPage />
              </Protected>
            ),
          },
          {
            // Platform UI theme settings; same platform-admin gate as the backend's
            // `can_manage_platform` on /admin/platform/ui-settings.
            path: "admin/interface",
            element: (
              <Protected requires="admin">
                <UiSettingsPage />
              </Protected>
            ),
          },
          {
            path: "admin/home-settings",
            element: (
              <Protected requires="features">
                <HomeSettingsSection />
              </Protected>
            ),
          },
          {
            path: "admin/marketplaces",
            element: <Navigate to="/marketplace/prompts" replace />,
          },
          {
            path: "admin/self-test",
            element: <WeaverSelfTests />,
          },
          {
            // Corpus audit (#2112): platform-admin-only surface over the document
            // store audit/fix endpoints (`CAN_MANAGE_PLATFORM`) — same gate as the
            // other admin-only pages above.
            path: "admin/corpus-audit",
            element: (
              <Protected requires="admin">
                <WeaverFeaturePage feature="audit" />
              </Protected>
            ),
          },
          {
            path: "admin/migration",
            element: (
              <Protected requires="admin">
                <WeaverFeaturePage feature="migration" />
              </Protected>
            ),
          },
          {
            path: "dev/tasks",
            element: import.meta.env.DEV ? <TaskPlayground /> : <PageError />,
          },
          {
            path: "dev/library",
            element: import.meta.env.DEV ? <LibraryTreePlayground /> : <PageError />,
          },
          {
            path: "*",
            element: <PageError />,
          },
        ].filter(Boolean),
      },
    ],
  },
  {
    path: "/bootstrap",
    element: <Navigate to="/home" replace />,
  },
  {
    path: "/documents/:uid",
    element: <DocumentViewerPage />,
  },
  {
    path: "/gcu",
    element: <GcuPageContent accepted />,
  },
  {
    path: "/gdpr",
    element: <GdprPage />,
  },
  {
    path: "/release-notes",
    element: <ReleaseNotesPage />,
  },
  {
    // Help Center (HELP-01) — own tab, no app chrome, shareable URLs.
    path: "/help",
    element: <HelpIndexRoute />,
  },
  {
    path: "/help/:lang/:sectionId?/:pageId?",
    element: <HelpCenterPage />,
  },
  {
    // PPT Filler capability documentation — opened in a new tab from the
    // agent-creation form, so it renders without the app chrome.
    path: "/ppt-filler-help",
    element: <PptFillerHelpPage />,
  },
  {
    path: "/settings",
    element: <UserSettingsPage />,
  },
  {
    path: "unauthorized",
    element: <Unauthorized />,
  },
];

export const routes: RouteObject[] = [{ element: <AdmittedContent />, children: applicationRoutes }];

export const router = createBrowserRouter([{ errorElement: <RouteError />, children: routes }], { basename });
