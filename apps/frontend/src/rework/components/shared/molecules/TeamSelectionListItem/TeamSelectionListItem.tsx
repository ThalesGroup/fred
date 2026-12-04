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

import { useGetTeamAvatarQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import styles from "./TeamSelectionListItem.module.scss";
import UserAvatar from "@shared/atoms/UserAvatar/UserAvatar.tsx";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import type { IconType } from "@shared/utils/Type.ts";
import TeamInitials from "@shared/atoms/TeamInitials/TeamInitials.tsx";
import type { TeamColor } from "@shared/atoms/TeamInitials/teamColor.ts";
import type { UserTeamRelation } from "../../../../../slices/legacyControlPlane/legacyControlPlaneOpenApi.ts";
import { teamRoleLabel } from "@shared/utils/teamRoleLabel";
import { useTranslation } from "react-i18next";
import { Link, type To } from "react-router-dom";

interface TeamSelectionListItemProps {
  /** Where clicking the row navigates — into the team (or the personal space). */
  redirection?: To;
  onActivate?: () => void;
  pending?: boolean;
  tourAnchor?: string;
  /** Display name: the team name, or the personal-space label. */
  name: string;
  /** Optional context such as the space kind, above the roles. */
  description?: string;
  /** The current user's folded roles on this team (from `Team.my_relations`).
   *  Ignored for the personal space (`personal`), which shows no role line. */
  roles?: (UserTeamRelation | import("../../../../../slices/controlPlane/controlPlaneOpenApi").Role)[];
  /** A destination rather than a team (e.g. the marketplace): this icon replaces the avatar. */
  icon?: IconType;
  /** Personal space: renders the user's initials avatar and hides the role line. */
  personal?: boolean;
  /** Team banner image, or the user's picture for the personal space; when
   *  absent, initials are shown instead. */
  imgUrl?: string;
  /** Authenticated Weaver team photo, with imgUrl as the deployment fallback. */
  avatarSpaceId?: string;
  /** Initials source — the user's full name for the personal space, the team
   *  name for a team's fallback avatar. */
  avatarName: string;
  /** Override the name-derived avatar colour (the personal-space accent). */
  avatarColor?: TeamColor;
}

/**
 * One row of the Home team list (mainNavPanel): an avatar plus the team name
 * and the user's roles on that team. Clicking navigates into the team, exactly
 * like the former far-left team rail avatar did.
 */
export default function TeamSelectionListItem({
  redirection,
  onActivate,
  pending = false,
  name,
  description,
  roles = [],
  personal = false,
  icon,
  imgUrl,
  avatarName,
  avatarColor,
  avatarSpaceId,
  tourAnchor,
}: TeamSelectionListItemProps) {
  const { t } = useTranslation();
  const avatar = useGetTeamAvatarQuery(
    { id: avatarSpaceId ?? "" },
    { skip: !avatarSpaceId, refetchOnMountOrArgChange: 60 },
  );
  const imageUrl = (!avatar.isError && avatar.currentData) || imgUrl;

  const roleLabel = teamRoleLabel(roles, t);

  const content = (
    <>
      {icon ? (
        <span className={styles.mark} aria-hidden>
          <Icon category="outlined" type={icon} />
        </span>
      ) : personal ? (
        <UserAvatar name={avatarName} size="x-small" imageUrl={imageUrl} />
      ) : imageUrl ? (
        <img className={styles.avatar} src={imageUrl} alt="" width={32} height={32} decoding="async" />
      ) : (
        <TeamInitials className={styles.avatar} name={avatarName} size="small" color={avatarColor} />
      )}
      <span className={styles.labels}>
        <span className={styles.name} title={name}>
          {name}
        </span>
        {description && <span className={styles.roles}>{description}</span>}
        {!personal && !icon && <span className={styles.roles}>{roleLabel}</span>}
      </span>
    </>
  );
  // The personal space and destinations stand apart from the team list: outlined and compact.
  const className = [styles.item, (personal || icon) && styles.itemPersonal, description && styles.withDescription]
    .filter(Boolean)
    .join(" ");
  return onActivate ? (
    <button
      type="button"
      className={`${className} ${styles.command}`}
      aria-label={name}
      aria-busy={pending}
      disabled={pending}
      onClick={onActivate}
      data-tour={tourAnchor}
    >
      {content}
    </button>
  ) : (
    <Link data-tour={tourAnchor} to={redirection!} className={className} aria-label={name}>
      {content}
    </Link>
  );
}
