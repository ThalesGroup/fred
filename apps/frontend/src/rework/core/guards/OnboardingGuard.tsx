// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { type PropsWithChildren } from "react";
import { AccessInterruption, AccessNotice } from "./AccessInterruption";
import { useTeamInterruption } from "../hooks/accessInterruption";
import { useTranslation } from "react-i18next";
import BootstrapPage from "@components/pages/BootstrapPage/BootstrapPage";
import GcuPage from "@components/pages/GcuPage/GcuPage";
import MainLayout from "@shared/layouts/MainLayout/MainLayout";
import { useOnboardingStatusQuery } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import { accessRefreshOptions, useRefetchOnWindowFocus } from "../hooks/crossSessionRefresh";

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
    content = <AccessNotice role="status" message={t("rework.manager.notAdmitted")} retry={state.refetch} />;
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
