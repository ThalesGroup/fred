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

import styles from "./UserSettingsPage.module.scss";
import Button from "@shared/atoms/Button/Button.tsx";
import { useTranslation } from "react-i18next";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup.tsx";
import Select from "@shared/molecules/Select/Select.tsx";
import UserAvatar from "@shared/atoms/UserAvatar/UserAvatar.tsx";
import AvatarUploadCard from "@shared/molecules/AvatarUploadCard/AvatarUploadCard.tsx";
import { useConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useContext, useRef } from "react";
import { ApplicationContext } from "../../../../app/ApplicationContextProvider.tsx";
import { getThemeDaylight, uiThemeLabel, type UiTheme } from "../../../../app/uiThemes.ts";
import { saveUserPreference, updateCurrentUserPreference } from "../../../../app/userPreferences.ts";
import { KeyCloakService } from "../../../../security/KeycloakService.ts";
import { displayFullName } from "../../../../utils/displayUserName";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties.ts";
import { Link, useNavigate } from "react-router-dom";
import { useFrontendBootstrap } from "../../../../hooks/useFrontendBootstrap.ts";
import {
  useDeleteUserAvatarMutation,
  useUploadUserAvatarMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements.ts";

export default function UserSettingsPage() {
  const navigate = useNavigate();
  const { siteTitle, siteSubtitle } = useFrontendProperties();
  const { t } = useTranslation();
  const { themeMode, setThemeMode, uiTheme, setUiTheme, offeredUiThemes } = useContext(ApplicationContext);
  const { i18n } = useTranslation();
  const daylight = getThemeDaylight(uiTheme);
  const confirmedLanguage = useRef(i18n.language);
  const languageChange = useRef(0);

  const userFullName = displayFullName();
  const username = KeyCloakService.GetUserName();
  const userEmail = KeyCloakService.GetUserMail();
  const userRoles = KeyCloakService.GetUserRoles();

  const { bootstrap } = useFrontendBootstrap();
  const pictureUrl = bootstrap?.current_user?.avatar_image_url ?? undefined;
  const [uploadPicture, { isLoading: isUploadingPicture }] = useUploadUserAvatarMutation();
  const [deletePicture, { isLoading: isDeletingPicture }] = useDeleteUserAvatarMutation();
  const { showConfirmationDialog } = useConfirmationDialog();
  const { notifyApiError } = useApiErrorToast();
  const { showSuccess } = useToast();

  const notifyPreferenceError = (error: unknown) =>
    notifyApiError(error, {
      summary: t("rework.userSettings.app.saveFailed"),
      fallbackDetail: t("rework.userSettings.app.saveFailedDetail"),
    });

  const changeLanguage = (language: "fr" | "en") => {
    const change = ++languageChange.current;
    void i18n.changeLanguage(language);
    void saveUserPreference({ language })
      .then(() => {
        confirmedLanguage.current = language;
        updateCurrentUserPreference({ language });
      })
      .catch((error) => {
        if (change === languageChange.current) {
          void i18n.changeLanguage(confirmedLanguage.current);
          notifyPreferenceError(error);
        }
      });
  };

  const handlePictureUpload = async (file: File) => {
    // The generated client types the multipart file as `string`; the enhanced
    // endpoint sends the real File via FormData.
    await uploadPicture({ bodyUploadMyAvatarControlPlaneV1UsersMeAvatarPost: { file: file as never } }).unwrap();
    showSuccess({ summary: t("rework.userSettings.picture.uploaded") });
  };

  const handlePictureDelete = () => {
    showConfirmationDialog({
      criticalAction: true,
      title: t("rework.userSettings.picture.deleteTitle"),
      message: t("rework.userSettings.picture.deleteMessage"),
      confirmButtonLabel: t("rework.userSettings.picture.deleteConfirm"),
      cancelButtonLabel: t("rework.userSettings.picture.deleteCancel"),
      onConfirm: () => {
        deletePicture()
          .unwrap()
          .then(() => showSuccess({ summary: t("rework.userSettings.picture.deleted") }))
          .catch((error) =>
            notifyApiError(error, {
              summary: t("rework.userSettings.picture.deleteFailed"),
              fallbackDetail: t("rework.userSettings.picture.deleteFailedDetail"),
            }),
          );
      },
    });
  };

  return (
    <div className={styles.userSettingsPageRoot}>
      <div className={styles.userSettingsPage}>
        <div className={styles.userSettingsHeader}>
          <Button
            color={"primary"}
            variant={"text"}
            size={"small"}
            icon={{ category: "outlined", type: "arrow_back", filled: true }}
            onClick={() => navigate(-1)}
          >
            {t("rework.back")}
          </Button>
          <span className={styles.userSettingsHeaderTitle}>{t("rework.userSettings.title")}</span>
          <Button
            color={"error"}
            variant={"filled"}
            size={"small"}
            icon={{ category: "outlined", type: "logout", filled: true }}
            onClick={KeyCloakService.CallLogout}
          >
            {t("rework.userSettings.disconnect")}
          </Button>
        </div>
        <div className={styles.userSettingsDescription}>
          <UserAvatar name={userFullName} size={"large"} imageUrl={pictureUrl} />
          <div className={styles.userSettingsIdentity}>
            <span className={styles.userSettingsIdentityName}>{username}</span>
            <span className={styles.userSettingsIdentityFullname}>{userFullName}</span>
            <span className={styles.userSettingsIdentityEmail}>{userEmail}</span>
            {userRoles.includes("admin") && (
              <span className={styles.userSettingsIdentityRole}>{userRoles.join(", ")}</span>
            )}
          </div>
        </div>
        <section className={styles.userSettingsCard}>
          <AvatarUploadCard
            title={t("rework.userSettings.picture.title")}
            hint={t("rework.userSettings.picture.hint")}
            importLabel={t("rework.userSettings.picture.import")}
            emptyLabel={t("rework.userSettings.picture.empty")}
            imageUrl={pictureUrl}
            onUpload={handlePictureUpload}
            uploading={isUploadingPicture}
            onDelete={handlePictureDelete}
            deleteLabel={t("rework.userSettings.picture.delete")}
            deleting={isDeletingPicture}
          />
        </section>
        <section className={styles.userSettingsCard}>
          <h2 className={styles.userSettingsCardTitle}>{t("rework.userSettings.app.interfaceTitle")}</h2>
          <div className={styles.userSettingsCardRow}>
            {/* Nothing to choose when the platform offers a single theme. */}
            {offeredUiThemes.length > 1 && (
              <div className={styles.userSettingsThemeSelect}>
                <Select<UiTheme>
                  size="xs"
                  compact
                  options={offeredUiThemes.map((theme) => ({
                    key: theme,
                    value: theme,
                    label: uiThemeLabel(theme, t),
                  }))}
                  value={uiTheme}
                  onChange={(theme) => setUiTheme(theme, notifyPreferenceError)}
                  ariaLabel={t("rework.userSettings.app.uiThemeAria")}
                />
              </div>
            )}
            <ButtonGroup
              variant="radio"
              aria-label={t("rework.userSettings.app.themeAria")}
              selectedIndex={themeMode === "light" ? 0 : themeMode === "dark" ? 1 : 2}
              items={[
                {
                  label: t("rework.userSettings.app.light"),
                  icon: { category: "outlined", type: "light_mode" },
                  onClick: () => setThemeMode("light", notifyPreferenceError),
                },
                {
                  label: t("rework.userSettings.app.dark"),
                  icon: { category: "outlined", type: "dark_mode" },
                  onClick: () => setThemeMode("dark", notifyPreferenceError),
                },
                {
                  label: t("rework.userSettings.app.system"),
                  icon: { category: "outlined", type: "desktop_windows" },
                  onClick: () => setThemeMode("system", notifyPreferenceError),
                },
              ]}
              size={"small"}
              color={"secondary"}
              surface="surface-container-lowest"
            ></ButtonGroup>
          </div>
          {daylight && themeMode === "system" && (
            <p className={styles.userSettingsDaylight}>{t("rework.userSettings.app.localDaylight", daylight)}</p>
          )}
        </section>
        <div className={styles.userSettingsApplication}>
          <ButtonGroup
            variant="radio"
            aria-label={t("rework.userSettings.app.languageAria")}
            selectedIndex={i18n.language === "fr" ? 0 : 1}
            items={[
              {
                label: t("rework.userSettings.app.french"),
                onClick: () => changeLanguage("fr"),
              },
              {
                label: t("rework.userSettings.app.english"),
                onClick: () => changeLanguage("en"),
              },
            ]}
            size={"small"}
            color={"secondary"}
          ></ButtonGroup>
        </div>
        {/*  <div className={styles.userSettingsConversation}>
        <TextArea
          disabled={true}
          label={t("rework.userSettings.conversationProfile.title")}
          placeholder={t("rework.userSettings.conversationProfile.placeholder", { agentsNicknamePlural })}
          maxLength={300}
        ></TextArea>
      </div>*/}
        <div className={styles.userSettingsLegals}>
          <Link to={"/gdpr"}>
            <Button color={"primary"} variant={"text"} size={"medium"}>
              {t("rework.userSettings.accessGdpr", { siteTitle, siteSubtitle })}
            </Button>
          </Link>
          <Link to={"/gcu"}>
            <Button color={"primary"} variant={"text"} size={"medium"}>
              {t("rework.userSettings.accessGcu")}
            </Button>
          </Link>
          <Link to={"/release-notes"}>
            <Button color={"primary"} variant={"text"} size={"medium"}>
              {t("rework.userSettings.accessReleaseNotes")}
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
