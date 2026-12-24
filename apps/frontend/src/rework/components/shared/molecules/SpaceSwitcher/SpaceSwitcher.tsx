import { isSelectableWorkspace } from "@core/utils/resourceScope";
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import type { SpaceHeaderProps } from "@shared/molecules/SpaceHeader/SpaceHeader";
import Select, { type SelectOption } from "@shared/molecules/Select/Select";
import Button from "@shared/atoms/Button/Button";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import {
  useMeQuery,
  useCreatePersonalSpaceMutation,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import styles from "./SpaceSwitcher.module.scss";

type Props = { identity?: Pick<SpaceHeaderProps, "title" | "action" | "tourAnchor">; spaceId?: string };
const PERSONAL = "personal";
const HOME = "home";

/** The shared Select opens Home or one of the current person's accessible spaces. */
export default function SpaceSwitcher(props: Props) {
  const { organizationId } = useWorkingOrganization();
  return <SpaceSwitcherContent key={`${KeyCloakService.GetSessionIdentity()}:${organizationId}`} {...props} />;
}

function SpaceSwitcherContent({ identity, spaceId }: Props) {
  const { t } = useTranslation();
  const { key, pathname } = useLocation();
  const onHome = pathname === "/home" || pathname.startsWith("/home/");
  const navigate = useNavigate();
  const { memberships, organizationId } = useWorkingOrganization();
  const me = useMeQuery();
  const [openPersonal] = useCreatePersonalSpaceMutation();
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const active = useRef<string | undefined>(undefined);
  useEffect(() => {
    active.current = me.currentData?.user_id ? `${me.currentData.user_id}:${key}` : undefined;
    return () => {
      active.current = undefined;
    };
  }, [me.currentData?.user_id, key]);
  useEffect(() => {
    setFailed(false);
  }, [key]);

  const available = memberships.isError
    ? []
    : (memberships.currentData ?? []).filter(
        (space) => space.organization_id === organizationId && isSelectableWorkspace(space),
      );
  const personal = available.find((space) => space.kind === "personal");
  const canOpenPersonal =
    !memberships.isError &&
    !me.isError &&
    !!me.currentData &&
    (memberships.currentData ?? []).some(
      (space) => space.organization_id === organizationId && space.roles.length > 0 && space.kind !== "personal",
    );
  // Space kinds are conveyed by icons only: no type subtitle or grouping label.
  const options: SelectOption<string>[] = [
    { key: HOME, value: HOME, label: t("rework.mainNav.home"), icon: { category: "outlined", type: "home" } },
    ...(personal || canOpenPersonal
      ? [
          {
            key: PERSONAL,
            value: personal?.id ?? PERSONAL,
            label: t("rework.home.personalSpace"),
            icon: { category: "outlined" as const, type: "person" as const },
          },
        ]
      : []),
    ...available
      .filter((space) => space.kind !== "personal")
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((space): SelectOption<string> => {
        const parent =
          space.kind === "project" ? available.find((candidate) => candidate.id === space.parent_id) : undefined;
        return {
          key: space.id,
          value: space.id,
          label: parent ? `${parent.name} / ${space.name}` : space.name,
          icon: {
            category: "outlined",
            type: space.kind === "organization" ? "domain" : space.kind === "project" ? "folder" : "groups",
          },
        };
      }),
  ];
  const choose = async (id: string) => {
    if (pending.current || id === spaceId) return;
    if (id === HOME) {
      navigate("/home");
      return;
    }
    if (id !== PERSONAL) {
      if (available.some((space) => space.id === id)) navigate(`/team/${id}`);
      return;
    }
    if (!canOpenPersonal || !organizationId || !me.currentData) return;
    const openingContext = active.current;
    if (!openingContext) return;
    pending.current = true;
    setOpening(true);
    setFailed(false);
    try {
      const space = await openPersonal({ createPersonalSpace: { organization_id: organizationId } }).unwrap();
      if (active.current !== openingContext) return;
      const refreshed = await memberships.refetch().unwrap();
      if (!refreshed.some((membership) => membership.id === space.id && isSelectableWorkspace(membership)))
        throw new Error("Opened space is not in current memberships");
      if (active.current === openingContext) navigate(`/team/${space.id}/agents`);
    } catch {
      if (active.current === openingContext) setFailed(true);
    } finally {
      pending.current = false;
      if (active.current) setOpening(false);
    }
  };

  return (
    <div className={styles.root} data-tour={identity?.tourAnchor}>
      <div className={styles.row}>
        <div className={styles.select} data-tour={TOUR_ANCHORS.navHome}>
          <Select
            key={key}
            size="small"
            variant="text"
            menuTourAnchor={TOUR_ANCHORS.spaceMenu}
            compact
            options={options}
            value={onHome ? HOME : spaceId}
            placeholder={identity?.title || t("rework.home.spaces.choose")}
            ariaLabel={
              onHome
                ? t("rework.mainNav.home")
                : identity?.title
                  ? t("rework.home.spaces.switch", { name: identity.title })
                  : t("rework.home.spaces.choose")
            }
            emptyMessage={t("rework.home.spaces.empty")}
            disabled={opening || memberships.isLoading}
            error={failed || memberships.isError ? t("rework.manager.unavailable") : undefined}
            onChange={(id) => void choose(id)}
          />
        </div>
        {identity?.action}
      </div>
      {opening && <span role="status">{t("common.loading")}</span>}
      {memberships.isError && (
        <Button size="small" color="primary" variant="text" onClick={() => void memberships.refetch()}>
          {t("common.retry")}
        </Button>
      )}
    </div>
  );
}
