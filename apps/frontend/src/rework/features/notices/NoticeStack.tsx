// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { useOrganizationSupervisionAccess } from "@core/hooks/useOrganizationSupervisionAccess";
import { isPlatformAdminRoute } from "@core/hooks/usePlatformArea";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { SEVERITY_ICONS, SEVERITY_RANK } from "@shared/utils/severity";
import { KeyCloakService } from "../../../security/KeycloakService";
import { sessionQueryArgs } from "../../../slices/controlPlane/controlPlaneApi";
import {
  useActiveNoticesQuery,
  useAcknowledgeNoticeMutation,
} from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Notice } from "../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./notices.module.css";

/** Scope comes from the current route/context, never from a previous query's data. */
export default function NoticeHost() {
  const { pathname } = useLocation();
  const working = useWorkingOrganization();
  const admin = useOrganizationSupervisionAccess();
  const teamId = /^\/team\/([^/]+)/.exec(pathname)?.[1];
  const spaces = working.memberships.currentData;
  const traceRoute = /^\/admin\/(conversation-traces|observers)(\/|$)/.test(pathname);
  const requested = isPlatformAdminRoute(pathname)
    ? undefined
    : pathname.startsWith("/admin") && !traceRoute
      ? admin.organizationId
      : teamId
        ? spaces?.find((space) => space.id === teamId)?.organization_id
        : working.organizationId;
  const organizationId = spaces?.some((space) => space.id === requested && space.kind === "organization")
    ? requested
    : undefined;
  if (!spaces || working.memberships.isError || (pathname.startsWith("/admin") && admin.memberships.isError))
    return null;
  return (
    <NoticeStack
      key={`${KeyCloakService.GetSessionIdentity()}:${organizationId ?? "platform"}`}
      organizationId={organizationId}
    />
  );
}

export function NoticeStack({ organizationId }: { organizationId?: string }) {
  const query = useActiveNoticesQuery(sessionQueryArgs({ organizationId }), { refetchOnMountOrArgChange: true });
  useRefetchOnWindowFocus(query.refetch, false);
  const [now, setNow] = useState(Date.now);
  const items = query.currentData?.items;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const expire = () => {
      clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      const next = Math.min(...(items ?? []).map((item) => Date.parse(item.ends_at)).filter((end) => end > current));
      if (Number.isFinite(next)) timer = setTimeout(expire, Math.min(next - current, 2_147_483_647));
    };
    expire();
    window.addEventListener("focus", expire);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", expire);
    };
  }, [items]);
  if (query.isError) return null;
  const visible = (items ?? [])
    .filter((item) => Date.parse(item.ends_at) > now)
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.id.localeCompare(b.id));
  return (
    <div className={styles.stack}>
      {visible.map((notice) => (
        <NoticeBanner key={notice.id} notice={notice} />
      ))}
    </div>
  );
}

function NoticeBanner({ notice }: { notice: Notice }) {
  const { t } = useTranslation();
  const [acknowledge, mutation] = useAcknowledgeNoticeMutation();
  // Hide only after a successful durable write. A fresh query removes it across devices.
  if (mutation.isSuccess) return null;
  return (
    <div className={styles.banner} data-severity={notice.severity} role="status">
      <Icon category="outlined" type={SEVERITY_ICONS[notice.severity]} />
      <div className={styles.text}>
        <span>{notice.body}</span>
        {mutation.isError && <p role="alert">{t("rework.notices.dismissFailed")}</p>}
      </div>
      <IconButton
        variant="icon"
        type="button"
        size="small"
        icon={{ category: "outlined", type: "close" }}
        aria-label={t("rework.notices.dismiss")}
        disabled={mutation.isLoading}
        onClick={() => void acknowledge({ id: notice.id })}
      />
    </div>
  );
}
