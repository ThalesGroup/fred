import WorkingOrganizationRoute from "@core/guards/WorkingOrganizationRoute";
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

import { type PropsWithChildren } from "react";
import { Outlet, useLocation } from "react-router-dom";
import Sidebar from "@shared/layouts/Sidebar/Sidebar.tsx";
import TeamAdminCharterGate from "@shared/organisms/TeamAdminCharterGate/TeamAdminCharterGate";
import { usePlatformArea } from "@core/hooks/usePlatformArea";
import { ChatNavPanelProvider } from "@core/hooks/useChatNavPanel";
import { isWeaverContentRoute } from "@core/utils/weaverContentRoute";
import { isOrganizationAdminRoute } from "@core/utils/adminRoutes";
import styles from "./MainLayout.module.css";
import TutorialHost from "../../../../features/onboarding/TutorialHost.tsx";
import { GlobalSearchProvider } from "../../../../features/globalSearch/GlobalSearch.tsx";

function AdmittedWorkspace() {
  return (
    <TeamAdminCharterGate>
      <Outlet />
    </TeamAdminCharterGate>
  );
}

export default function MainLayout({ children, navigation = true }: PropsWithChildren<{ navigation?: boolean }>) {
  const area = usePlatformArea(!navigation);
  const { pathname } = useLocation();
  const organizationArea =
    isOrganizationAdminRoute(pathname) || (pathname.replace(/\/$/, "") === "/admin" && !area.platformArea);
  const platformArea = area.platformArea && !organizationArea;
  return (
    <ChatNavPanelProvider>
      {/* The search covers the working organization: not the platform administration. */}
      <GlobalSearchProvider enabled={navigation && !platformArea}>
        <div className={styles.mainLayout}>
          <div className={styles.sidebar}>
            <Sidebar
              navigation={navigation}
              platformArea={platformArea}
              platformOnly={area.platformOnly}
              organizationArea={organizationArea}
            />
          </div>
          <main className={styles.content}>
            {navigation ? (
              <WorkingOrganizationRoute>
                {platformArea || organizationArea || isWeaverContentRoute(pathname) ? (
                  <Outlet />
                ) : (
                  <AdmittedWorkspace />
                )}
              </WorkingOrganizationRoute>
            ) : (
              children
            )}
          </main>
          {navigation && <TutorialHost />}
        </div>
      </GlobalSearchProvider>
    </ChatNavPanelProvider>
  );
}
