// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import Chip from "@shared/atoms/Chip/Chip";
import Icon from "@shared/atoms/Icon/Icon";
import { SPACE_ORIGIN_COLORS, SPACE_ORIGIN_ICONS, type ResourceOrigin } from "@shared/utils/spaceOrigin";

/** Pass an ancestor only; local resources have no origin badge. */
export default function InheritedResourceBadge({ source }: { source?: ResourceOrigin }) {
  const { t } = useTranslation();
  if (!source) return null;
  return (
    <Chip
      label={source.name}
      title={t(`rework.resourceScope.inheritedFrom.${source.kind}`, { name: source.name })}
      color={SPACE_ORIGIN_COLORS[source.kind]}
      leading={<Icon category="outlined" type={SPACE_ORIGIN_ICONS[source.kind]} />}
    />
  );
}
