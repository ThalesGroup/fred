// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState, type PropsWithChildren } from "react";
import { AccessInterruption, AccessNotice } from "./AccessInterruption";
import { useTeamInterruption } from "../hooks/accessInterruption";
import { useTranslation } from "react-i18next";
import BootstrapPage from "@components/pages/BootstrapPage/BootstrapPage";
import GcuPage from "@components/pages/GcuPage/GcuPage";
import MainLayout from "@shared/layouts/MainLayout/MainLayout";
import noticeStyles from "../../features/notices/notices.module.css";
import { getConfig } from "../../../common/config";
import { KeyCloakService } from "../../../security/KeycloakService";
import {
  useApplySsoAssignmentMutation,
  useOnboardingStatusQuery,
} from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import { accessRefreshOptions, useRefetchOnWindowFocus } from "../hooks/crossSessionRefresh";

// Reuse the admission query even when the user has no remaining organization.
export function ExpiryNotices() {
  const { t, i18n } = useTranslation();
  const { currentData, isError } = useOnboardingStatusQuery();
  if (isError || !currentData?.personal_expiries?.length) return null;
  return (
    <div className={noticeStyles.stack}>
      {currentData.personal_expiries.map(({ organization, expires_at, admin_count }, index) => (
        <div key={index} className={noticeStyles.banner} data-severity="warning" role="status">
          {t(admin_count == null ? "rework.retention.personalWarning" : "rework.retention.adminWarning", {
            organization,
            total: admin_count,
            date: new Date(expires_at).toLocaleString(i18n.language, { dateStyle: "long", timeStyle: "short" }),
          })}
        </div>
      ))}
    </div>
  );
}

function AdmissionNotice({ refetch }: { refetch: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [assign] = useApplySsoAssignmentMutation();
  const [status, setStatus] = useState<"idle" | "checking" | "failed">("idle");

  async function retry() {
    setStatus("checking");
    try {
      let failed = false;
      if (getConfig().user_auth?.enabled) {
        // Only a user-initiated retry should force a token renewal. Rules may
        // have been enabled since the public configuration was loaded.
        const identity = KeyCloakService.GetSessionIdentity();
        if (
          !identity ||
          !(await KeyCloakService.ensureFreshToken(0)) ||
          identity !== KeyCloakService.GetSessionIdentity()
        ) {
          setStatus("failed");
          return;
        }
        // A manual grant may already be available even when SSO is unavailable.
        failed = !!(await assign()).error;
      }
      await refetch();
      setStatus(failed ? "failed" : "idle");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <AccessNotice
      role={status === "failed" ? "alert" : "status"}
      message={t(status === "failed" ? "rework.manager.ssoRetryFailed" : "rework.manager.notAdmitted")}
      retry={retry}
      busy={status === "checking"}
    />
  );
}

/** Independent platform initialization: bootstrap, admission, personal consent, then application routes. */
export default function OnboardingGuard({ children, route = "" }: PropsWithChildren<{ route?: string }>) {
  const { t } = useTranslation();
  const state = useOnboardingStatusQuery(undefined, {
    ...accessRefreshOptions(false),
    refetchOnMountOrArgChange: true,
  });
  useRefetchOnWindowFocus(state.refetch, false);
  const interrupted = useTeamInterruption(route, !!state.data?.admitted && !state.isFetching, state.error);
  let content;
  if (state.isLoading) content = <p role="status">{t("common.loading")}</p>;
  else if ((state.isError && !interrupted) || !state.data)
    content = <AccessNotice message={t("rework.manager.unavailable")} retry={state.refetch} />;
  else if (state.data.root_bootstrap_required)
    content = <BootstrapPage username={state.data.username || state.data.user_id} />;
  else if (!state.data.admitted)
    content = (
      <>
        <ExpiryNotices />
        <AdmissionNotice refetch={state.refetch} />
      </>
    );
  else if (state.data.gcu_version && state.data.acceptance?.version !== state.data.gcu_version)
    content = <GcuPage key={state.data.gcu_version} version={state.data.gcu_version} />;
  else
    return (
      <AccessInterruption interrupted={interrupted} retry={state.refetch}>
        {children}
      </AccessInterruption>
    );
  return <MainLayout navigation={false}>{content}</MainLayout>;
}
