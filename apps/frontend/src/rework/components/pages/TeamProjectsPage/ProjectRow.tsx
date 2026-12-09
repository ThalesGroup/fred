// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import AvatarGroup from "@shared/molecules/AvatarGroup/AvatarGroup";
import SpaceAvatar from "@shared/molecules/SpaceAvatar/SpaceAvatar";
import { spaceRolesCaption } from "@shared/utils/teamRoleLabel";
import { useJoinSpace } from "@core/hooks/useJoinSpace";
import { relativeTime } from "@rework/features/tasks/taskLabels";
import type { ProjectCard } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ProjectRow.module.css";

/** A project in its team's list: a full-width row, so the page never reads as an
 *  agent gallery, with what the project holds and who runs it. `roles` are the
 *  caller's direct roles on it. */
export default function ProjectRow({
  project,
  roles = [],
  onJoined,
}: {
  project: ProjectCard;
  roles?: readonly string[];
  onJoined?: () => void;
}) {
  const { t } = useTranslation();
  const { join, joining, failed } = useJoinSpace(project.id, onJoined);
  const role = project.is_member ? spaceRolesCaption(roles, t) : undefined;
  const extraOwners = project.owner_count - project.owners.length;
  const ownerNames = [
    ...project.owners.map((owner) => owner.display_name),
    ...(extraOwners > 0 ? [`+${extraOwners}`] : []),
  ];
  const stats = [
    { icon: "smart_toy", label: t("rework.teamProjects.row.agents", { count: project.agent_count }) },
    { icon: "description", label: t("rework.teamProjects.row.documents", { count: project.document_count }) },
    { icon: "book_2", label: t("rework.teamProjects.row.wikiPages", { count: project.wiki_page_count }) },
    { icon: "groups", label: t("rework.teamCard.memberCount", { count: project.member_count }) },
  ] as const;
  const details = (
    <>
      <SpaceAvatar id={project.id} name={project.name} />
      <div className={styles.main}>
        <span className={styles.name}>{project.name}</span>
        {project.description && <span className={styles.description}>{project.description}</span>}
        <span className={styles.stats}>
          {stats.map((stat) => (
            <span key={stat.icon} className={styles.stat}>
              <Icon category="outlined" type={stat.icon} />
              {stat.label}
            </span>
          ))}
          {role && (
            <Tooltip text={t("rework.teamProjects.row.yourRoles")} asChild>
              <span className={styles.role}>{role}</span>
            </Tooltip>
          )}
        </span>
      </div>
      <div className={styles.side}>
        {project.owner_count > 0 && (
          <div
            className={styles.owners}
            role="img"
            aria-label={t("rework.teamCard.owners", { names: ownerNames.join(", ") })}
          >
            <AvatarGroup
              avatars={project.owners.map((owner) => ({
                name: owner.display_name,
                subject: project.is_member ? { spaceId: project.id, userId: owner.id } : undefined,
              }))}
              total={project.owner_count}
              max={4}
            />
          </div>
        )}
        {project.is_member ? (
          project.last_activity_at && (
            <span className={styles.note}>
              <Icon category="outlined" type="schedule" />
              {t("rework.teamProjects.row.lastActivity", {
                time: relativeTime(new Date(project.last_activity_at).getTime(), t),
              })}
            </span>
          )
        ) : project.can_join ? (
          <Button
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
          <span className={styles.note}>
            {t(
              project.joining_mode === "invite_only"
                ? "rework.teamCard.inviteOnly"
                : "rework.projectParameters.card.notEligible",
            )}
          </span>
        )}
        {failed && (
          <span role="alert" className={styles.note}>
            {t("rework.projectParameters.card.joinFailed")}
          </span>
        )}
      </div>
    </>
  );
  // Only a member opens the project: the whole row is then one link holding no other
  // control. A non-member row is not clickable; its only action is joining.
  return project.is_member ? (
    <Link to={`/team/${project.id}`} className={`${styles.row} ${styles.link}`}>
      {details}
    </Link>
  ) : (
    <div className={styles.row}>{details}</div>
  );
}
