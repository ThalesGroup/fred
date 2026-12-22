// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import Button from "@shared/atoms/Button/Button";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import { MaterialIcon } from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import Select from "@shared/molecules/Select/Select";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useReplaceModelComplementsMutation } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  ModelInventory,
  ModelMetadata,
  ReasoningEffort,
  StoredModelOffer,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { normalizeApiError } from "../../../../core/errors/normalizeApiError";
import { safeHttpUrl } from "../../../../utils/externalUrl";
import styles from "./ModelCatalog.module.css";
import { ModelReasoningTest } from "./ModelReasoningTest";

const fields = {
  display_name: "text",
  chat: "boolean",
  embedding: "boolean",
  audio_transcription: "boolean",
  vision: "boolean",
  tool_calling: "boolean",
  structured_output: "boolean",
  reasoning: "boolean",
  reasoning_required: "boolean",
  reasoning_efforts: "levels",
  reasoning_default: "defaultLevel",
  reasoning_transport: "text",
  reasoning_write_transport: "text",
  reasoning_replay: "text",
  context_window_tokens: "number",
  max_input_tokens: "number",
  max_output_tokens: "number",
} as const;
type Field = keyof typeof fields;
const fieldNames = Object.keys(fields) as Field[];
const modelFields = fieldNames.filter((field) => field !== "display_name" && !field.startsWith("reasoning"));
const effortLevels: readonly ReasoningEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
const writeFormats = ["content_blocks", "reasoning_content", "reasoning", "responses"];
const enumChoices: Record<string, string[]> = {
  reasoning_transport: [...writeFormats, "text_tags"],
  reasoning_write_transport: writeFormats,
  reasoning_replay: ["server_reference", "opaque_items", "assistant_message", "none"],
};
const exchangeFields = Object.keys(enumChoices) as Field[];
const reasoningFields = fieldNames.filter((field) => field.startsWith("reasoning") && !enumChoices[field]);
const usageFields = ["chat", "vision", "embedding", "audio_transcription"] as const;
const usageKey = "rework.admin.capabilities.organizationModels.usages";

export function LicenseBadge({
  label,
  href,
  description = label,
}: {
  label: string;
  href?: string;
  description?: string;
}) {
  const badge = <StatusBadge label={label} tone="neutral" />;
  return (
    <Tooltip content={description} asChild>
      {href ? (
        <a className={styles.licenseBadge} href={href} target="_blank" rel="noreferrer" aria-label={description}>
          {badge}
        </a>
      ) : (
        <span className={styles.licenseBadge} tabIndex={0}>
          {badge}
        </span>
      )}
    </Tooltip>
  );
}

export function ModelMetadataDialog({
  organizationId,
  offer,
  source,
  testUrl,
  permitted,
  platformTermsUrl,
  usageOnly = false,
  onClose,
}: {
  organizationId: string;
  offer: StoredModelOffer;
  source?: ModelInventory;
  testUrl?: string | null;
  permitted?: boolean;
  platformTermsUrl?: string;
  usageOnly?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const { showError } = useToast();
  const [save, { isLoading }] = useReplaceModelComplementsMutation();
  const [values, setValues] = useState<Record<string, unknown>>(offer.metadata_complements ?? {});
  const [resetResult, setResetResult] = useState<{ metadata: ModelMetadata; revision: number }>();
  const key = "rework.admin.capabilities.organizationModels.metadata";
  const catalogKey = "rework.admin.capabilities.organizationModels.catalogs";
  const expectedRevision = resetResult?.revision ?? offer.metadata_revision;
  const metadata = resetResult?.metadata ?? offer.metadata;
  const detected = resetResult?.metadata ?? offer.detected_metadata ?? {};
  const provenance = detected.provenance ?? {};
  const providerName =
    provenance.display_name === "provider"
      ? (detected.display_name ?? offer.upstream_model_id)
      : offer.upstream_model_id;
  const licenseName = detected.license?.name?.trim();
  const licenseUrl = detected.license?.url && safeHttpUrl(detected.license.url);
  const licenseLabel = t(`${key}.fields.license`);
  const licenseOrigin = detected.provenance?.license;
  const licenseDescription = [licenseLabel, licenseName, licenseOrigin && t(`${key}.origins.${licenseOrigin}`)]
    .filter(Boolean)
    .join(" · ");
  const update = (field: string, value: unknown) => setValues((previous) => ({ ...previous, [field]: value }));
  const clear = (field: string) =>
    setValues((previous) => {
      const next = { ...previous };
      delete next[field];
      return next;
    });
  const fieldState = (field: Field) => {
    const provider = field !== "display_name" && provenance[field] === "provider";
    const constrained =
      (field === "embedding" && detected.chat === true && provenance.chat === "provider") ||
      (field === "chat" && detected.embedding === true && provenance.embedding === "provider") ||
      (field.startsWith("reasoning_") && detected.reasoning === false && provenance.reasoning === "provider");
    const locked = provider || constrained;
    const savedComplement = field in values;
    const customized = !locked && savedComplement;
    const automatic = field === "display_name" ? (detected.display_name ?? providerName) : detected[field];
    const selected = customized ? values[field] : automatic;
    const value =
      usageOnly && field === "audio_transcription"
        ? (selected ?? detected.provider_capabilities?.audio_transcription)
        : selected;
    return { provider, locked, customized, savedComplement, value };
  };
  const draftChat = usageOnly && fieldState("chat").value === true;
  const draftEmbedding = usageOnly && fieldState("embedding").value === true;
  const { value: declared, locked: effortLevelsLocked } = fieldState("reasoning_efforts");
  const implicitLevels = fieldState("reasoning").value === true ? ["high"] : [];
  const detectedLevels = detected.reasoning_efforts ?? implicitLevels;
  const levels: string[] = Array.isArray(declared) ? declared : implicitLevels;
  const savedLevels = effortLevelsLocked ? undefined : offer.metadata_complements?.reasoning_efforts;
  // Keep a detected level visible and re-selectable even after it has been unchecked.
  const editableLevels = effortLevels.filter(
    (level) =>
      detectedLevels.includes(level) ||
      levels.includes(level) ||
      (Array.isArray(savedLevels) && savedLevels.includes(level)),
  );
  const otherLevels = levels.filter((level) => !effortLevels.some((known) => known === level));
  const unsupported = otherLevels.filter((level) => level !== "none");
  const defaultLevel = fieldState("reasoning_default").value;
  const defaultMismatch =
    !usageOnly && typeof defaultLevel === "string" && Array.isArray(declared) && !levels.includes(defaultLevel);
  const effortLabel = (level: string) => t(`chatbot.composerSettings.reasoningEffort.${level}`);
  const invalid =
    defaultMismatch ||
    Object.entries(values).some(
      ([field, value]) =>
        value != null &&
        ((fields[field as Field] === "number" && (!Number.isSafeInteger(value) || Number(value) <= 0)) ||
          (enumChoices[field] && !enumChoices[field].includes(String(value))) ||
          (fields[field as Field] === "text" && !String(value).trim())),
    );
  const testBody = source && {
    organization_id: organizationId,
    key: { source_id: offer.source_id, upstream_model_id: offer.upstream_model_id },
    source_revision: source.observation.source_revision,
    snapshot_revision: source.observation.snapshot_revision,
    metadata_revision: expectedRevision,
    values: Object.fromEntries(Object.entries(values).filter(([field]) => field.startsWith("reasoning"))),
  };
  const submit = async (reset = false) => {
    if (isLoading) return;
    try {
      const result = await save({
        organizationId,
        sourceId: offer.source_id,
        replaceModelComplements: {
          expected_revision: expectedRevision,
          upstream_model_id: offer.upstream_model_id,
          values: reset ? {} : values,
        },
      }).unwrap();
      if (reset) {
        setValues({});
        setResetResult({ metadata: result, revision: expectedRevision + 1 });
      } else {
        onClose();
      }
    } catch (error) {
      showError({ summary: t(`${key}.saveFailed`), detail: normalizeApiError(error).detail });
    }
  };
  return (
    <Dialog
      open
      className={styles.metadataDialog}
      title={`${t(usageOnly ? `${usageKey}.edit` : `${key}.details`)} - ${metadata.display_name ?? offer.upstream_model_id}`}
      titleAddon={
        <>
          {!usageOnly && (licenseName || licenseUrl || platformTermsUrl) && (
            <div className={styles.metadataLicenses}>
              {(licenseName || licenseUrl) && (
                <LicenseBadge
                  label={licenseName || licenseLabel}
                  href={licenseUrl || undefined}
                  description={licenseDescription}
                />
              )}
              {platformTermsUrl && (
                <LicenseBadge
                  label={t(`${catalogKey}.platformTermsBadge`)}
                  href={platformTermsUrl}
                  description={t(`${catalogKey}.platformTerms`)}
                />
              )}
            </div>
          )}
          <IconButton
            className={styles.metadataClose}
            size="small"
            variant="icon"
            icon={{ category: "outlined", type: "close" }}
            aria-label={t("common.close")}
            onClick={onClose}
          />
        </>
      }
      maxWidth={usageOnly ? 560 : 1000}
      dense
      dividers
      initialFocus="dialog"
      confirmLabel={t("common.save")}
      onConfirm={() => void submit()}
      confirmDisabled={isLoading || invalid}
      onCancel={onClose}
      footerStart={
        !usageOnly && (
          <Button
            size="small"
            variant="outlined"
            color="on-surface"
            className={styles.metadataReset}
            onClick={() => void submit(true)}
            disabled={isLoading}
          >
            {t(`${key}.reset`)}
          </Button>
        )
      }
    >
      <p className={styles.metadataHint}>{t(usageOnly ? `${usageKey}.editHint` : `${key}.hint`)}</p>
      {!usageOnly && !!Object.keys(metadata.provider_capabilities ?? {}).length && (
        <p className={styles.metadataHint}>
          {t(`${key}.providerCapabilities`)}{" "}
          {Object.entries(metadata.provider_capabilities ?? {})
            .filter(([, value]) => value)
            .map(([capability]) => capability)
            .join(", ") || t(`${key}.noneReported`)}
        </p>
      )}
      {usageOnly ? (
        renderFields(usageFields)
      ) : (
        <div className={styles.defaults}>
          <div className={styles.defaultSection}>{renderFields(["display_name"])}</div>
          <section className={styles.defaultSection} aria-labelledby={`${inputId}-reasoning`}>
            <h3 id={`${inputId}-reasoning`}>
              <MaterialIcon type="neurology" />
              {t(`${key}.reasoningTitle`)}
            </h3>
            <span className={styles.hint}>{t(`${key}.reasoningHint`)}</span>
            {renderFields(exchangeFields, styles.reasoningExchange)}
            {source && testBody && (
              <ModelReasoningTest
                key={JSON.stringify([testUrl, testBody, offer.wire, permitted, offer.selectable])}
                source={source}
                offer={offer}
                url={testUrl}
                body={testBody}
                enabled={fieldState("reasoning").value === true}
                canTest={
                  !!permitted &&
                  offer.selectable &&
                  !!offer.uses?.chat &&
                  !invalid &&
                  !isLoading &&
                  effortLevels.some((level) => levels.includes(level))
                }
                apply={(patch) => setValues((previous) => ({ ...patch, ...previous }))}
              />
            )}
            {renderFields(reasoningFields)}
          </section>
          <section className={styles.defaultSection} aria-labelledby={`${inputId}-capabilities`}>
            <h3 id={`${inputId}-capabilities`}>
              <MaterialIcon type="tune" />
              {t(`${key}.capabilitiesTitle`)}
            </h3>
            {renderFields(modelFields)}
          </section>
        </div>
      )}
    </Dialog>
  );

  function renderFields(visibleFields: readonly Field[], gridStyle = styles.metadataGrid) {
    return (
      <div className={gridStyle}>
        {visibleFields.includes("display_name") && (
          <div className={styles.metadataField}>
            <div className={styles.metadataFieldHeader}>
              <strong>
                <label htmlFor={`${inputId}-providerName`}>{t(`${key}.providerName`)}</label>
              </strong>
              <span className={styles.hint}>{t(`${key}.origins.provider`)}</span>
            </div>
            <TextInput
              id={`${inputId}-providerName`}
              className={styles.providerName}
              size="small"
              compact
              readOnly
              value={providerName}
            />
          </div>
        )}
        {visibleFields.map((field) => {
          const kind = fields[field];
          const hintId = field.startsWith("reasoning") ? `${inputId}-${field}-hint` : undefined;
          const { provider, locked, customized, savedComplement, value } = fieldState(field);
          const origin =
            field === "display_name"
              ? "platform"
              : locked
                ? "provider"
                : customized
                  ? "manual"
                  : provenance[field] === "provider_hint"
                    ? "provider"
                    : provenance[field];
          const sourceLabel =
            usageOnly && origin === "manual"
              ? t(`${usageKey}.manual`)
              : origin && origin !== "unknown"
                ? t(`${key}.origins.${origin}`)
                : t(`${key}.detected`);
          const label = t(usageOnly ? `${usageKey}.${field}` : `${key}.fields.${field}`);
          const checked = value === true;
          const conflictingUse = (field === "chat" && draftEmbedding) || (field === "embedding" && draftChat);
          const usageHint =
            usageOnly && !checked
              ? field === "vision" && !draftChat
                ? t(`${usageKey}.visionNeedsChat`)
                : conflictingUse
                  ? t(`${usageKey}.exclusiveUses`)
                  : undefined
              : undefined;
          const resettable = usageOnly ? savedComplement && (!checked || locked) : customized;
          return (
            <div
              key={field}
              className={styles.metadataField}
              role={hintId ? "group" : undefined}
              aria-label={hintId ? label : undefined}
              aria-describedby={hintId}
            >
              <div className={styles.metadataFieldHeader}>
                <strong>{usageOnly ? <label htmlFor={`${inputId}-${field}`}>{label}</label> : label}</strong>
                {locked || usageHint ? (
                  <Tooltip
                    content={locked ? t(`${key}.${provider ? "providerReadOnly" : "providerConstraint"}`) : usageHint}
                    asChild
                  >
                    <span className={styles.hint} tabIndex={0}>
                      {sourceLabel}
                    </span>
                  </Tooltip>
                ) : (
                  <span className={styles.hint}>{sourceLabel}</span>
                )}
              </div>
              <div className={usageOnly ? styles.usageControls : styles.metadataControls}>
                {usageOnly ? (
                  <Checkbox
                    id={`${inputId}-${field}`}
                    checked={checked}
                    disabled={isLoading || locked || !!usageHint || (checked && !customized)}
                    onChange={(event) => {
                      if (event.currentTarget.checked) update(field, true);
                      else clear(field);
                    }}
                  />
                ) : kind === "boolean" ? (
                  <Select
                    size="small"
                    compact
                    ariaLabel={`${t(`${key}.fields.${field}`)} - ${t(`${key}.value`)}`}
                    value={value == null ? "" : String(value)}
                    options={[
                      { key: "unknown", value: "", label: t(`${key}.unknown`) },
                      { key: "true", value: "true", label: t(`${key}.yes`) },
                      { key: "false", value: "false", label: t(`${key}.no`) },
                    ]}
                    disabled={isLoading || locked}
                    onChange={(value) => update(field, value === "" ? null : value === "true")}
                  />
                ) : kind === "levels" ? (
                  <div className={styles.effortLevels}>
                    {editableLevels.length === 0 && (
                      <span className={styles.hint}>{t("chatbot.composerSettings.reasoningEffortNone")}</span>
                    )}
                    {editableLevels.map((level) => (
                      <div key={level}>
                        <Checkbox
                          id={`${inputId}-effort-${level}`}
                          checked={levels.includes(level)}
                          disabled={isLoading || locked}
                          onChange={(event) => {
                            const checked = event.currentTarget.checked;
                            update(field, [
                              ...editableLevels.filter((item) => (item === level ? checked : levels.includes(item))),
                              ...otherLevels,
                            ]);
                          }}
                        />
                        <label htmlFor={`${inputId}-effort-${level}`}>{effortLabel(level)}</label>
                      </div>
                    ))}
                  </div>
                ) : kind === "defaultLevel" ? (
                  <Select
                    size="small"
                    compact
                    ariaLabel={`${label} - ${t(`${key}.value`)}`}
                    value={String(value ?? "")}
                    options={[
                      { key: "unknown", value: "", label: t(`${key}.unknown`) },
                      ...effortLevels
                        .filter((level) => levels.includes(level))
                        .map((level) => ({
                          key: level,
                          value: level,
                          label: effortLabel(level),
                        })),
                      ...(typeof value === "string" && (unsupported.includes(value) || !levels.includes(value))
                        ? [{ key: value, value, label: value, disabled: true }]
                        : []),
                    ]}
                    disabled={isLoading || locked}
                    onChange={(level) => update(field, level || null)}
                    error={defaultMismatch ? t(`${key}.invalidDefault`) : undefined}
                  />
                ) : enumChoices[field] ? (
                  <Select
                    size="small"
                    valueTooltip
                    compact
                    ariaLabel={`${t(`${key}.fields.${field}`)} - ${t(`${key}.value`)}`}
                    value={String(value ?? "")}
                    options={[
                      {
                        key: "unknown",
                        value: "",
                        label: t(`${key}.${field === "reasoning_write_transport" ? "sameAsRead" : "unknown"}`),
                      },
                      ...enumChoices[field].map((value) => ({
                        key: value,
                        value,
                        label: t(`${key}.options.${value}`),
                        description: t(`${key}.optionHints.${value}`),
                      })),
                    ]}
                    onChange={(value) => update(field, value || null)}
                    disabled={isLoading || locked}
                  />
                ) : (
                  <TextInput
                    size="small"
                    compact
                    aria-label={`${t(`${key}.fields.${field}`)} - ${t(`${key}.value`)}`}
                    type={kind === "number" ? "number" : "text"}
                    min={kind === "number" ? 1 : undefined}
                    maxLength={field === "display_name" ? 256 : undefined}
                    showCharacterCount={false}
                    value={String(value ?? "")}
                    placeholder={t(`${key}.unknown`)}
                    disabled={isLoading || locked}
                    onChange={(event) =>
                      update(
                        field,
                        event.target.value === ""
                          ? null
                          : kind === "number"
                            ? Number(event.target.value)
                            : event.target.value,
                      )
                    }
                  />
                )}
                {resettable && (
                  <IconButton
                    size="small"
                    variant="icon"
                    icon={{ category: "outlined", type: "refresh" }}
                    title={`${label} - ${t(`${key}.resetField`)}`}
                    disabled={isLoading}
                    onClick={() => clear(field)}
                  />
                )}
              </div>
              {hintId && (
                <span id={hintId} className={styles.hint}>
                  {t(`${key}.hints.${field}`)}
                  {kind === "levels" &&
                    unsupported.length > 0 &&
                    " " + t(`${key}.unsupportedLevels`, { levels: unsupported.join(", ") })}
                </span>
              )}
            </div>
          );
        })}
      </div>
    );
  }
}
