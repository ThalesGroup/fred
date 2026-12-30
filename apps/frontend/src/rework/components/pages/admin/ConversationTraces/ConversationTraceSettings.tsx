// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import { Link, useNavigate } from "react-router-dom";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import Switch from "@shared/atoms/Switch/Switch";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { formatBytes } from "@shared/utils/formatBytes";
import {
  type ConversationTraceSettingsUpdate,
  useGetConversationTraceSettingsQuery,
  useListConversationTracesQuery,
  useSetConversationTraceSettingsMutation,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ConversationTraces.module.css";
import { TRACE_LIST_PATH, TRACE_TRANSLATION_PREFIX, TraceOutcomeBadge } from "./traceControls";
import { errorOutcomes } from "./traceCatalogFilters";
import { TraceDeleteButton } from "./TraceDeleteButton";

const BYTES_PER_GB = 1_000_000_000;
const LIMITS = [
  { key: "storage_cap_bytes", label: "storageCap", min: 1 / BYTES_PER_GB, max: 10_000, step: "any" },
  { key: "retention_days", label: "retention", min: 1, max: 3650, step: 1 },
  { key: "sampling_percent", label: "sampling", min: 0, max: 100, step: 1 },
] as const;
type LimitKey = (typeof LIMITS)[number]["key"];

function parseLimit(input: string, field: (typeof LIMITS)[number]) {
  const validFormat =
    field.key === "storage_cap_bytes" ? /^(?:\d+(?:\.\d{0,9})?|\.\d{1,9})$/.test(input) : /^\d+$/.test(input);
  const value = Number(input);
  if (!validFormat || value < field.min || value > field.max) return null;
  return field.key === "storage_cap_bytes" ? Math.round(value * BYTES_PER_GB) : value;
}

/** Mounted only for observers. No conversation payloads are requested here. */
function RecentFailures({ organizationId, disabled }: { organizationId: string; disabled: boolean }) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const { currentData, isError } = useListConversationTracesQuery(
    { organizationId, technicalFailuresOnly: true, limit: 3, sort: "last_error", direction: "desc" },
    { refetchOnMountOrArgChange: true },
  );
  return (
    <section className={styles.dialogFields} inert={disabled}>
      <strong>{t("recentFailures")}</strong>
      {isError ? (
        <p role="alert">{t("listError")}</p>
      ) : !currentData ? (
        <p>{t("loading")}</p>
      ) : currentData.conversations.length === 0 ? (
        <p>{t("noFailures")}</p>
      ) : (
        currentData.conversations.map((row) => (
          <Link
            className={styles.conversationLink}
            key={row.session_id}
            to={`${TRACE_LIST_PATH}/${encodeURIComponent(row.session_id)}`}
          >
            {new Date(row.last_error_at ?? row.latest_started_at).toLocaleString(i18n.language)} ·{" "}
            {row.agent_display_name}
            <TraceOutcomeBadge
              outcome={errorOutcomes.find((code) => row.outcomes?.includes(code)) ?? row.failure_category ?? "failed"}
            />
          </Link>
        ))
      )}
      <Link to={TRACE_LIST_PATH} className={styles.conversationLink}>
        {t("openTraces")}
      </Link>
    </section>
  );
}

export default function ConversationTraceSettings({
  settings,
  onClose,
  onFlushed,
  standalone = false,
}: {
  settings: ReturnType<typeof useGetConversationTraceSettingsQuery>;
  onClose: () => void;
  onFlushed?: () => void;
  standalone?: boolean;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const { organizationId, canRead } = useConversationTraceAccess();
  const { showSuccess } = useToast();
  const help = useId();
  const [draft, setDraft] = useState<Partial<Record<LimitKey, string>> & { enabled?: boolean }>({});
  const [status, setStatus] = useState<"idle" | "saving" | "error">("idle");
  const [saveSettings] = useSetConversationTraceSettingsMutation();
  const saving = status === "saving";
  function edit(change: typeof draft) {
    setStatus("idle");
    setDraft((previous) => ({ ...previous, ...change }));
  }
  const data = settings.isError ? undefined : settings.currentData;
  const changed: ConversationTraceSettingsUpdate = {};
  if (draft.enabled !== undefined && draft.enabled !== data?.enabled) changed.enabled = draft.enabled;
  let invalid = false;
  const fields = LIMITS.map((field) => {
    const saved = data?.[field.key];
    const fallback =
      saved === undefined
        ? ""
        : field.key === "storage_cap_bytes"
          ? (saved / BYTES_PER_GB).toFixed(9).replace(/\.?0+$/, "")
          : String(saved);
    const value = draft[field.key] ?? fallback;
    const parsed = parseLimit(value, field);
    const invalidField = draft[field.key] !== undefined && parsed === null;
    if (parsed !== null && parsed !== saved) changed[field.key] = parsed;
    invalid ||= invalidField;
    return { ...field, value, invalid: invalidField };
  });

  const dirty = Object.keys(changed).length > 0;
  const editing = dirty || invalid || saving;
  async function save() {
    if (!data || invalid || !dirty || saving) return;
    setStatus("saving");
    try {
      await saveSettings({ organizationId, conversationTraceSettingsUpdate: changed }).unwrap();
      const saved = await settings.refetch().unwrap();
      if (
        Object.entries(changed).some(([key, value]) => saved[key as keyof ConversationTraceSettingsUpdate] !== value)
      ) {
        setStatus("error");
        return;
      }
      showSuccess({ summary: t("settingsSaved"), detail: t(saved.enabled ? "captureOn" : "captureOff") });
    } catch {
      setStatus("error");
      return;
    }
    onClose();
  }

  return (
    <Dialog
      open
      title={t("captureSettings")}
      confirmLabel={t(saving ? "settingsSaving" : "saveSettings")}
      onConfirm={() => void save()}
      hideConfirm={!editing}
      confirmDisabled={!data || invalid || !dirty}
      cancelLabel={editing ? undefined : t("closeSettings")}
      onCancel={onClose}
      busy={saving}
    >
      <div className={styles.dialogFields}>
        <div className={styles.settingLine}>
          <span>{t("enableCapture")}</span>
          <Switch
            role="switch"
            aria-label={t("captureSettings")}
            aria-describedby={help}
            checked={draft.enabled ?? data?.enabled ?? false}
            disabled={!data || saving}
            onChange={(event) => edit({ enabled: event.currentTarget.checked })}
          />
        </div>
        <p id={help}>{t("captureHelp")}</p>
        {settings.isError && (
          <p role="alert" className={styles.error}>
            {t("settingsLoadError")}
          </p>
        )}
        {status === "error" && (
          <p role="alert" className={styles.error}>
            {t("settingsSaveError")}
          </p>
        )}
        {data && (
          <>
            <div className={styles.storageUsage}>
              <strong>{t("storageUsage")}</strong>
              <span>
                {t("storageUsedOfCap", {
                  used: formatBytes(data.used_bytes, i18n.language, "decimal"),
                  cap: formatBytes(data.storage_cap_bytes, i18n.language, "decimal"),
                })}
              </span>
              <meter
                aria-label={t("storageUsage")}
                max={data.storage_cap_bytes}
                value={Math.min(data.used_bytes, data.storage_cap_bytes)}
              />
              <span>{t("reservedCapacity", { size: formatBytes(data.reserved_bytes, i18n.language, "decimal") })}</span>
              <span className={data.degraded ? styles.error : undefined} role="status">
                {data.degradation_reason
                  ? t(`degradation.${data.degradation_reason}`)
                  : t(dirty || invalid ? "settingsPending" : data.enabled ? "captureOn" : "captureOff")}
              </span>
            </div>
            <div className={styles.settingsInputs}>
              {fields.map((field) => (
                <TextInput
                  key={field.key}
                  label={t(field.label)}
                  type="number"
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  value={field.value}
                  size="medium"
                  compact={!field.invalid}
                  showCharacterCount={false}
                  disabled={saving}
                  error={field.invalid ? t(`${field.label}Invalid`) : undefined}
                  onChange={(event) => edit({ [field.key]: event.currentTarget.value })}
                />
              ))}
            </div>
            {standalone && !canRead && <p>{t("observerRequired")}</p>}
            {standalone && canRead && <RecentFailures organizationId={organizationId} disabled={editing} />}
            <div className={styles.captureActions}>
              <TraceDeleteButton
                mode="flush"
                disabled={saving}
                onDeleted={() => {
                  void settings.refetch();
                  onFlushed?.();
                }}
              />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

/** Capture administration remains available without an observer's content access. */
export function ConversationTraceSettingsPage() {
  const { organizationId } = useConversationTraceAccess();
  const navigate = useNavigate();
  const settings = useGetConversationTraceSettingsQuery({ organizationId }, { refetchOnMountOrArgChange: true });
  return (
    <ConversationTraceSettings
      key={organizationId}
      standalone
      settings={settings}
      onClose={() => navigate("/admin", { replace: true })}
    />
  );
}
