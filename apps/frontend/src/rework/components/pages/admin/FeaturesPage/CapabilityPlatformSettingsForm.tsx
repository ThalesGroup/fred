// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import Button from "@shared/atoms/Button/Button";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type CapabilityEnablementItem,
  useGetPlatformCapabilityPreparationControlPlaneV1PlatformCapabilityPreparationsRuntimeIdCapabilityIdSlotKeyGetQuery as usePlatformSettings,
  usePutPlatformCapabilitySettingsControlPlaneV1PlatformCapabilityPreparationsRuntimeIdCapabilityIdSlotKeySettingsPutMutation as useSavePlatformSettings,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { TuningFieldRenderer } from "../../TeamAgentsPage/AgentFormModal/TuningFieldRenderer";
import { seedSettingsFromFields } from "./capabilityEnablement";
import styles from "./CapabilityPlatformSettingsForm.module.css";

const K = "rework.admin.capabilities.platformDrawer";

export function CapabilityPlatformSettingsForm({
  capability,
  canManage,
}: {
  capability: CapabilityEnablementItem;
  canManage: boolean;
}) {
  const { t } = useTranslation();
  const { showError, showSuccess } = useToast();
  const route = {
    runtimeId: capability.runtime_id ?? "",
    capabilityId: capability.source_id ?? capability.id,
    slotKey: "_settings",
  };
  const query = usePlatformSettings(route, { refetchOnMountOrArgChange: true });
  const [put, { isLoading: saving }] = useSavePlatformSettings();
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const fields = capability.platform_settings_fields ?? [];

  if (query.isLoading)
    return (
      <p role="status">
        <Spinner size={16} /> {t(`${K}.loading`)}
      </p>
    );
  if (query.isError || !query.currentData) return <p role="alert">{t(`${K}.loadError`)}</p>;

  const formValues = { ...seedSettingsFromFields(fields, query.currentData.settings), ...draft };
  const disabled = !canManage || saving || query.isFetching;

  async function save() {
    if (disabled) return;
    try {
      const saved = await put({ ...route, settings: formValues }).unwrap();
      setDraft(seedSettingsFromFields(fields, saved.settings));
      void query.refetch();
      showSuccess({ summary: t(`${K}.saved`) });
    } catch {
      showError({ summary: t(`${K}.saveError`) });
    }
  }

  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {fields.map((field) => (
        <TuningFieldRenderer
          key={field.key}
          field={field}
          value={formValues[field.key]}
          onChange={(key, value) => setDraft((current) => ({ ...current, [key]: value }))}
          disabled={disabled}
          allValues={formValues}
        />
      ))}
      {canManage && (
        <div className={styles.actions}>
          <Button type="submit" size="small" color="primary" variant="filled" disabled={disabled}>
            {t(`${K}.save`)}
          </Button>
        </div>
      )}
    </form>
  );
}
