// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { isSelectableWorkspace } from "@core/utils/resourceScope";
import Button from "@shared/atoms/Button/Button";
import type { MySpace } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

/** Leave the reading context only on an explicit, authorized management action. */
export default function ResourceSourceLink({
  source,
  page,
  resourceId,
}: {
  source?: MySpace;
  page: "agents" | "prompts" | "skills" | "wiki" | "resources";
  resourceId?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const eligible = source && isSelectableWorkspace(source);
  const write = useSpaceAccess(eligible ? source.id : undefined, "write");
  if (!eligible || !write.allowed) return null;
  return (
    <Button
      size="small"
      variant="text"
      color="primary"
      onClick={() =>
        navigate(`/team/${source.id}/${page}${resourceId ? `?resource=${encodeURIComponent(resourceId)}` : ""}`)
      }
    >
      {t("rework.resourceScope.manage")}
    </Button>
  );
}
