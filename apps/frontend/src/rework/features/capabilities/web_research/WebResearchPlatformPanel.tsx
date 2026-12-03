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

// Admin drawer for the web research policy: each field shows the deployment
// value and may override it; an empty field falls back to that value.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Spinner } from "@shared/atoms/Spinner/Spinner.tsx";
import TextInput from "@shared/atoms/TextInput/TextInput";
import Select, { type SelectOption } from "@shared/molecules/Select/Select.tsx";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import type { CapabilityPlatformPanelProps } from "../types";
import { useCapabilityRouted } from "../useCapabilityRouted";
import { CAPABILITY_ID } from "./api/webResearchCapabilityApi";
import {
  useGetWebResearchPlatformSettingsQuery,
  usePutWebResearchPlatformSettingsMutation,
  type WebResearchSettings,
} from "./api/webResearchCapabilityOpenApi";
import styles from "./WebResearchPlatformPanel.module.css";

const K = "capability.web_research.platform";
const BYTES_PER_MEGABYTE = 1_000_000;

type Field = keyof WebResearchSettings;
type Draft = Partial<Record<Field, string>>;

const CHOICES: Partial<Record<Field, readonly string[]>> = {
  provider: ["duckduckgo", "brave", "fixture"],
  safesearch: ["on", "moderate", "off"],
  quota_period: ["day", "month"],
};
const TEXT: readonly Field[] = ["fixture_file"];
// 0 is the UI spelling of "no quota" (null): the backend accepts only caps >= 1.
const QUOTAS: readonly Field[] = ["max_searches_per_user", "max_fetches_per_user"];

const GROUPS: readonly { id: string; fields: readonly Field[] }[] = [
  {
    id: "search",
    fields: ["provider", "fixture_file", "safesearch", "max_results", "cost_per_1000_searches"],
  },
  {
    id: "quota",
    fields: ["quota_period", "max_searches_per_user", "max_fetches_per_user", "activity_retention_days"],
  },
  {
    id: "limits",
    fields: [
      "max_chars_per_page",
      "max_bytes",
      "timeout_seconds",
      "max_concurrency",
      "retries",
      "purge_interval_seconds",
    ],
  },
];

const shown = (field: Field, value: WebResearchSettings[Field]): string => {
  if (value === null || value === undefined) return "";
  return String(field === "max_bytes" && typeof value === "number" ? value / BYTES_PER_MEGABYTE : value);
};

export function toDraft(overrides: WebResearchSettings): Draft {
  return Object.fromEntries(
    Object.entries(overrides).map(([field, value]) => [
      field,
      value === null && QUOTAS.includes(field as Field) ? "0" : shown(field as Field, value),
    ]),
  );
}

/** The offline fixture is a development provider: offered only where the deployment already uses it. */
export function fieldChoices(
  field: Field,
  deploymentProvider: string | null | undefined,
): readonly string[] | undefined {
  return CHOICES[field]?.filter((choice) => choice !== "fixture" || deploymentProvider === "fixture");
}

/** Only non-empty fields are sent: an absent field inherits the deployment value. */
export function toOverrides(draft: Draft): WebResearchSettings {
  const overrides: Record<string, string | number | null> = {};
  for (const [field, raw] of Object.entries(draft) as [Field, string][]) {
    const value = raw.trim();
    if (!value) continue;
    if (CHOICES[field] || TEXT.includes(field)) overrides[field] = value;
    else if (QUOTAS.includes(field) && Number(value) === 0) overrides[field] = null;
    else if (field === "max_bytes") overrides[field] = Math.round(Number(value) * BYTES_PER_MEGABYTE);
    else overrides[field] = Number(value);
  }
  return overrides as WebResearchSettings;
}

const errorDetail = (error: unknown): string => {
  const data = (error as { data?: { detail?: unknown } } | undefined)?.data;
  return typeof data?.detail === "string" ? data.detail : String(error);
};

export function WebResearchPlatformPanel({ capability, canManage }: CapabilityPlatformPanelProps) {
  const { t } = useTranslation();
  const { showSuccess, showError } = useToast();
  const routed = useCapabilityRouted(CAPABILITY_ID);
  const query = useGetWebResearchPlatformSettingsQuery(undefined, { skip: !routed });
  const [put, { isLoading: saving }] = usePutWebResearchPlatformSettingsMutation();
  const view = query.data;
  const [draft, setDraft] = useState<Draft>({});
  useEffect(() => {
    if (view) setDraft(toDraft(view.overrides));
  }, [view]);

  const save = async () => {
    try {
      const next = await put({ webResearchSettings: toOverrides(draft) }).unwrap();
      setDraft(toDraft(next.overrides));
      await query.refetch();
      showSuccess({ summary: t(`${K}.saved`) });
    } catch (error) {
      showError({ summary: t(`${K}.saveError`), detail: errorDetail(error) });
    }
  };

  // Without a published route base, the pod serving web research predates its router.
  if (!capability.route_base_url) return <p role="alert">{t(`${K}.loadError`)}</p>;
  if (!routed || query.isLoading)
    return (
      <p role="status">
        <Spinner size={16} /> {t(`${K}.loading`)}
      </p>
    );
  if ((query.error as { status?: unknown } | undefined)?.status === 409)
    return <p className={styles.hint}>{t(`${K}.disabled`)}</p>;
  if (query.isError || !view) return <p role="alert">{t(`${K}.loadError`)}</p>;

  const defaultLabel = (field: Field): string => {
    const value = view.defaults[field];
    if (value === null || value === undefined) return t(QUOTAS.includes(field) ? `${K}.unlimited` : `${K}.none`);
    return CHOICES[field] ? t(`${K}.options.${field}.${String(value)}`) : shown(field, value);
  };
  const setField = (field: Field, value: string) => setDraft((current) => ({ ...current, [field]: value }));
  const disabled = !canManage || saving;
  const provider = draft.provider || view.defaults.provider;

  const renderField = (field: Field) => {
    if (field === "fixture_file" && provider !== "fixture") return null;
    const label = t(`${K}.fields.${field}.label`);
    const explanation = t(`${K}.default`, { value: defaultLabel(field) });
    const choices = fieldChoices(field, view.defaults.provider);
    if (choices) {
      const options: SelectOption<string>[] = [
        { value: "", key: "default", label: t(`${K}.useDefault`, { value: defaultLabel(field) }) },
        ...choices.map((choice) => ({ value: choice, key: choice, label: t(`${K}.options.${field}.${choice}`) })),
      ];
      return (
        <div key={field} className={styles.field}>
          <Select
            size="small"
            label={label}
            options={options}
            value={draft[field] ?? ""}
            disabled={disabled}
            onChange={(value) => setField(field, value)}
          />
          <span className={styles.hint}>{t(`${K}.fields.${field}.help`, { defaultValue: "" })}</span>
        </div>
      );
    }
    return (
      <div key={field} className={styles.field}>
        <TextInput
          size="small"
          label={label}
          explanation={[t(`${K}.fields.${field}.help`, { defaultValue: "" }), explanation].filter(Boolean).join(" - ")}
          type={TEXT.includes(field) ? "text" : "number"}
          min={TEXT.includes(field) ? undefined : 0}
          step={field === "max_bytes" ? "any" : undefined}
          placeholder={defaultLabel(field)}
          value={draft[field] ?? ""}
          disabled={disabled}
          onChange={(event) => setField(field, event.target.value)}
        />
      </div>
    );
  };

  return (
    <div className={styles.root}>
      <p className={styles.hint}>{t(`${K}.intro`)}</p>
      {GROUPS.map((group) => (
        <section key={group.id} className={styles.group}>
          <h3 className={styles.groupTitle}>{t(`${K}.groups.${group.id}`)}</h3>
          {group.fields.map(renderField)}
        </section>
      ))}
      {canManage && (
        <div className={styles.actions}>
          <Button color="on-surface" variant="text" size="small" disabled={disabled} onClick={() => setDraft({})}>
            {t(`${K}.resetAll`)}
          </Button>
          <Button color="primary" variant="filled" size="small" disabled={disabled} onClick={() => void save()}>
            {t(`${K}.save`)}
          </Button>
        </div>
      )}
    </div>
  );
}
