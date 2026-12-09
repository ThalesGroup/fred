// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import AvatarGroup from "@shared/molecules/AvatarGroup/AvatarGroup";
import SpaceAvatar from "@shared/molecules/SpaceAvatar/SpaceAvatar";
import { useJoinSpace } from "@core/hooks/useJoinSpace";
import type { DiscoverableTeam } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./TeamCard.module.scss";

/** A team in the organization directory. */
export default function TeamCard({ team, onJoined }: { team: DiscoverableTeam; onJoined?: () => void }) {
  const { t } = useTranslation();
  const { join, joining, failed } = useJoinSpace(team.id, onJoined);
  const extraOwners = team.owner_count - team.owners.length;
  const ownerNames = [
    ...team.owners.map((owner) => owner.display_name),
    ...(extraOwners > 0 ? [`+${extraOwners}`] : []),
  ];
  // Swift's footer: owner avatars on the left, the join offer on the right. The
  // row is narrower beside the join button.
  const joinOffered = !team.is_member && team.can_join;
  const details = (
    <div className={styles.teamCardDetails}>
      <div className={styles.teamCardHeader}>
        <SpaceAvatar id={team.id} name={team.name} />
        <span className={styles.teamCardHeaderText}>
          <span className={styles.teamName}>{team.name}</span>
          <span className={styles.teamMemberCount}>
            <Icon category="outlined" type="groups" />
            {t("rework.teamCard.memberCount", { count: team.member_count })}
          </span>
        </span>
      </div>
      {team.description && <span className={styles.teamCardDescription}>{team.description}</span>}
      <div className={styles.teamCardFooter}>
        {team.owner_count > 0 && (
          <div
            className={styles.teamCardOwners}
            role="img"
            aria-label={t("rework.teamCard.owners", { names: ownerNames.join(", ") })}
          >
            <AvatarGroup
              avatars={team.owners.map((owner) => ({
                name: owner.display_name,
                subject: team.is_member ? { spaceId: team.id, userId: owner.id } : undefined,
              }))}
              total={team.owner_count}
              max={joinOffered ? 2 : 4}
            />
          </div>
        )}
        {joinOffered ? (
          <Button
            className={styles.teamCardJoinAction}
            color="primary"
            variant="outlined"
            size="small"
            icon={{ category: "outlined", type: "person_add" }}
            disabled={joining}
            onClick={() => void join()}
          >
            {t("rework.teamCard.join")}
          </Button>
        ) : (
          !team.is_member && (
            <span className={styles.teamJoiningLabel}>
              {t(
                team.joining_mode === "invite_only" ? "rework.teamCard.inviteOnly" : "rework.teamDiscovery.notEligible",
              )}
            </span>
          )
        )}
      </div>
      {failed && (
        <span role="alert" className={styles.teamJoiningLabel}>
          {t("rework.teamDiscovery.joinFailed")}
        </span>
      )}
    </div>
  );
  // Only a member can open the space: the whole card is then one link, holding no
  // other control. A non-member card is not clickable; its only action is joining.
  return team.is_member ? (
    <Link to={`/team/${team.id}`} className={`${styles.teamCardContainer} ${styles.teamCardLink}`}>
      {details}
    </Link>
  ) : (
    <div className={styles.teamCardContainer}>{details}</div>
  );
}
