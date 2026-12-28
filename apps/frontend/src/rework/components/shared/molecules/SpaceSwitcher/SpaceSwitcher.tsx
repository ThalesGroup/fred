// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { isSelectableWorkspace } from "@core/utils/resourceScope";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import SpaceNavigation, { type SpaceSwitcherProps } from "./SpaceNavigation";
import Button from "@shared/atoms/Button/Button";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import {
  useMeQuery,
  useCreatePersonalSpaceMutation,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";

/** Home shortcuts and the in-space selector share the same access and opening rules. */
export default function SpaceSwitcher(props: SpaceSwitcherProps) {
  const { organizationId } = useWorkingOrganization();
  return <SpaceSwitcherContent key={`${KeyCloakService.GetSessionIdentity()}:${organizationId}`} {...props} />;
}

function SpaceSwitcherContent(props: SpaceSwitcherProps) {
  const { t } = useTranslation();
  const { key } = useLocation();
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
  const enterPersonal = async () => {
    if (pending.current) return;
    if (personal) {
      if (personal.id !== props.spaceId) navigate(`/team/${personal.id}`);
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

  const busy = opening || memberships.isLoading;
  return (
    <>
      <SpaceNavigation
        key={key}
        {...props}
        spaces={available}
        busy={busy}
        openPersonal={personal || canOpenPersonal ? enterPersonal : undefined}
      />
      {(failed || memberships.isError) && <span role="alert">{t("rework.manager.unavailable")}</span>}
      {busy && <span role="status">{t("common.loading")}</span>}
      {memberships.isError && (
        <Button size="small" color="primary" variant="text" onClick={() => void memberships.refetch()}>
          {t("common.retry")}
        </Button>
      )}
    </>
  );
}
