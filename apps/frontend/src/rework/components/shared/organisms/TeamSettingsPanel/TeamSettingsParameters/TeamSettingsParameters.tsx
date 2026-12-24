// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import AvatarUploadCard from "@shared/molecules/AvatarUploadCard/AvatarUploadCard";
import Button from "@shared/atoms/Button/Button";
import SpaceNameForm from "./SpaceNameForm";
import type { TeamVisibility, TeamJoiningMode } from "../../../../../../slices/controlPlane/controlPlaneOpenApi";
import { crossSessionRefreshOptions, useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { isValidTeamDescription } from "@core/utils/teamFields";
import {
  useMySpacesQuery,
  useTeamMetadataQuery,
  useGetTeamAvatarQuery,
  usePutTeamAvatarMutation,
  useDeleteTeamAvatarMutation,
  useUpdateTeamParametersMutation,
} from "../../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import TeamConversationRetention from "./TeamConversationRetention";
import TeamDescriptionField from "./TeamDescriptionField";
import TeamDiscoveryFields from "./TeamDiscoveryFields";
import styles from "./TeamSettingsParameters.module.scss";

export default function TeamSettingsParameters({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const context = useMySpacesQuery(undefined, { refetchOnMountOrArgChange: 60 });
  const space = context.currentData?.find((item) => item.id === spaceId);
  const access = useSpaceAccess(spaceId, "manage");
  // A project's direct Owner edits the same parameters; its audience is the parent team.
  const project = space?.kind === "project";
  const supported = space?.kind === "team" || project;
  const label = (teamKey: string, projectKey: string) =>
    t(project ? `rework.projectParameters.${projectKey}` : teamKey);
  const avatar = useGetTeamAvatarQuery(
    { id: spaceId },
    { skip: !access.visible || !supported, refetchOnMountOrArgChange: true },
  );
  const discovery = useTeamMetadataQuery({ id: spaceId }, crossSessionRefreshOptions(!access.visible || !supported));
  useRefetchOnWindowFocus(discovery.refetch, !access.visible || !supported, true);
  const [visibilityDraft, setVisibilityDraft] = useState<TeamVisibility>();
  const [joiningDraft, setJoiningDraft] = useState<TeamJoiningMode>();
  const [discoveryError, setDiscoveryError] = useState(false);
  const visibility = visibilityDraft ?? discovery.currentData?.visibility;
  const joiningMode = joiningDraft ?? discovery.currentData?.joining_mode;
  const [uploadAvatar, uploading] = usePutTeamAvatarMutation();
  const [deleteAvatar, deleting] = useDeleteTeamAvatarMutation();
  const [avatarError, setAvatarError] = useState(false);
  const [save, saving] = useUpdateTeamParametersMutation();
  // Background refreshes update pristine fields, never overwrite the user's draft.
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const description = draft ?? space?.description ?? "";
  const trimmed = description.trim();
  const valid = isValidTeamDescription(description);
  const busy = saving.isLoading || context.isFetching;
  const handleSave = async () => {
    if (!access.allowed || busy || !valid || !supported) return;
    setError(undefined);
    setSaved(false);
    try {
      await save({ id: spaceId, teamParameters: { description: trimmed } }).unwrap();
      await context.refetch().unwrap();
      setDraft(undefined);
      setSaved(true);
    } catch {
      setError(t("rework.teamSettings.parameters.description.saveError"));
    }
  };

  if (context.isError || access.error) return <ServiceNotice title={t("rework.manager.unavailable")} />;
  if (!context.currentData || (!access.settled && !access.visible))
    return <span role="status">{t("common.loading")}</span>;
  if (!supported || !access.visible) return <ServiceNotice title={t("rework.spaceMembers.forbidden")} />;
  return (
    <div className={styles.parameters}>
      <PageHeader title={t("rework.teamSettings.parameters.title")} />
      <div className={styles.body}>
        <section className={styles.section}>
          <h2>{t("rework.teamDiscovery.settingsTitle")}</h2>
          <span>{label("rework.teamDiscovery.settingsHint", "settingsHint")}</span>
          {discovery.isError ? (
            <span role="alert">{t("rework.manager.unavailable")}</span>
          ) : !discovery.currentData ? (
            <span role="status">{t("common.loading")}</span>
          ) : (
            <>
              <TeamDiscoveryFields
                project={project}
                visibility={visibility}
                joiningMode={joiningMode}
                disabled={!access.allowed || busy || discovery.isFetching}
                onVisibilityChange={setVisibilityDraft}
                onJoiningModeChange={setJoiningDraft}
              />
              <Button
                color="primary"
                variant="filled"
                size="small"
                disabled={
                  !access.allowed ||
                  busy ||
                  discovery.isFetching ||
                  (visibilityDraft === undefined && joiningDraft === undefined)
                }
                onClick={async () => {
                  if (!access.allowed) return;
                  setDiscoveryError(false);
                  try {
                    await save({
                      id: spaceId,
                      teamParameters: { visibility: visibilityDraft, joining_mode: joiningDraft },
                    }).unwrap();
                    await discovery.refetch().unwrap();
                    setVisibilityDraft(undefined);
                    setJoiningDraft(undefined);
                  } catch {
                    setDiscoveryError(true);
                  }
                }}
              >
                {t("common.save")}
              </Button>
            </>
          )}
          {discoveryError && <span role="alert">{t("rework.teamDiscovery.saveFailed")}</span>}
        </section>
        <section className={styles.section}>
          <SpaceNameForm
            name={space.name}
            project={project}
            allowed={access.allowed}
            busy={busy}
            onSave={async (name) => {
              await save({ id: spaceId, teamParameters: { name } }).unwrap();
              await context.refetch().unwrap();
            }}
          />
        </section>
        <section className={styles.section}>
          <AvatarUploadCard
            title={label("rework.teamSettings.parameters.teamAvatar.title", "avatar")}
            hint={t("rework.teamSettings.parameters.teamAvatar.hint")}
            importLabel={t("rework.teamSettings.parameters.teamAvatar.import")}
            emptyLabel={t("rework.teamSettings.parameters.teamAvatar.noAvatar")}
            imageUrl={!avatar.isError ? avatar.currentData || undefined : undefined}
            uploading={!access.allowed || avatar.isFetching || uploading.isLoading}
            deleting={!access.allowed || deleting.isLoading || uploading.isLoading}
            onUpload={async (file) => {
              if (!access.allowed) return;
              setAvatarError(false);
              await uploadAvatar({ id: spaceId, fileUpload: { file } }).unwrap();
            }}
            deleteLabel={t("common.delete")}
            onDelete={() => {
              if (!access.allowed) return;
              setAvatarError(false);
              void deleteAvatar({ id: spaceId })
                .unwrap()
                .catch(() => setAvatarError(true));
            }}
          />
          {(avatarError || avatar.isError) && (
            <span role="alert">{t("rework.teamSettings.parameters.teamAvatar.failed")}</span>
          )}
        </section>
        <section className={styles.section}>
          <TeamDescriptionField
            project={project}
            value={description}
            disabled={busy}
            invalid={draft !== undefined && !valid}
            onChange={(value) => {
              setDraft(value);
              setSaved(false);
              setError(undefined);
            }}
          />
          {error && <span role="alert">{error}</span>}
          {saved && (
            <span role="status">{label("rework.teamSettings.parameters.description.saved", "description.saved")}</span>
          )}
          <Button
            color="primary"
            variant="filled"
            size="small"
            disabled={busy || !access.allowed || !valid || trimmed === space.description}
            onClick={() => void handleSave()}
          >
            {t("common.save")}
          </Button>
        </section>
        <TeamConversationRetention key={spaceId} spaceId={spaceId} allowed={access.allowed} />
      </div>
    </div>
  );
}
