import { isSelectableWorkspace } from "@core/utils/resourceScope";
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState } from "react";
import { Navigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { getTeamRecency } from "@shared/utils/teamRecency";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import Button from "@shared/atoms/Button/Button";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { useMySpacesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";

/** Only the default login return at / resumes work; /home is a normal destination. */
export default function SpaceLanding() {
  const { t } = useTranslation();
  const { organizationId } = useWorkingOrganization();
  const memberships = useMySpacesQuery(undefined, { refetchOnMountOrArgChange: true });
  const recency = useMemo(() => getTeamRecency(), []);
  const [denied, setDenied] = useState<string[]>([]);
  const recent = memberships.isError
    ? undefined
    : memberships.currentData
        ?.filter(
          (space) =>
            space.organization_id === organizationId &&
            isSelectableWorkspace(space) &&
            recency[space.id] > 0 &&
            !denied.includes(space.id),
        )
        .sort((a, b) => recency[b.id] - recency[a.id])[0];
  const access = useSpaceAccess(recent?.id, "read");
  useEffect(() => {
    if (recent && access.settled && !access.error && !access.allowed) {
      setDenied((ids) => [...ids, recent.id]);
    }
  }, [recent?.id, access.settled, access.error, access.allowed]);

  if (memberships.isLoading || memberships.isFetching) return <Spinner size={20} />;
  if (memberships.isError || (recent && access.error))
    return (
      <ServiceNotice
        title={t("rework.manager.unavailable")}
        action={
          <Button
            color="primary"
            variant="text"
            size="small"
            onClick={() => void (memberships.isError ? memberships.refetch() : access.refetch())}
          >
            {t("common.retry")}
          </Button>
        }
      />
    );
  if (recent && access.allowed) return <Navigate replace to={`/team/${recent.id}`} />;
  if (recent) return <Spinner size={20} />;
  return <Navigate replace to="/home" />;
}
