// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties";
import TeamInitials from "@shared/atoms/TeamInitials/TeamInitials";
import { teamColor } from "@shared/atoms/TeamInitials/teamColor";
import { crossSessionRefreshOptions, useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { useGetTeamAvatarQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { sessionQueryArgs } from "../../../../../slices/controlPlane/controlPlaneApi";
import styles from "./SpaceAvatar.module.css";

/** A team or project picture on its card or list row: the uploaded photo, else the
 *  platform default, else initials. A photo needs read access; outsiders see initials. */
export default function SpaceAvatar({ id, name }: { id: string; name: string }) {
  const { defaultTeamAvatarFile } = useFrontendProperties();
  const avatar = useGetTeamAvatarQuery(sessionQueryArgs({ id }), {
    ...crossSessionRefreshOptions(false),
    refetchOnMountOrArgChange: true,
  });
  useRefetchOnWindowFocus(avatar.refetch, false, true);
  const image =
    !avatar.isError && !avatar.isFetching && avatar.currentData
      ? avatar.currentData
      : defaultTeamAvatarFile
        ? `/images/${defaultTeamAvatarFile}`
        : undefined;
  return image ? (
    <img className={styles.avatar} src={image} alt="" width={48} height={48} />
  ) : (
    <TeamInitials className={styles.avatar} name={name} size="medium" shape="square" color={teamColor(name)} />
  );
}
