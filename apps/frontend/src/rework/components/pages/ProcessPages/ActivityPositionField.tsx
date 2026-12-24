// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useId } from "react";
import { useTranslation } from "react-i18next";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import Select from "@shared/molecules/Select/Select";
import { activityColumns, predecessorOptions, type ActivityPosition, type ProcessWork } from "./processYaml";
import styles from "./ProcessDialogs.module.css";

export function ActivityPositionField({
  parent,
  current,
  value,
  onChange,
}: {
  parent: ProcessWork;
  current?: string;
  value: ActivityPosition;
  onChange: (position: ActivityPosition) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const steps = [...parent.activities, ...parent.checkpoints];
  const options = predecessorOptions(steps, current);
  const activities = options.filter((step) => "activities" in step);
  const column = new Map<string, number>();
  activityColumns(parent).forEach((group, index) => group.forEach((step) => column.set(step.key, index + 1)));
  const label = (step: (typeof steps)[number]) =>
    t("rework.processes.editor.columnStep", { column: column.get(step.key), name: step.name });
  const blocked = options.length < steps.length - (current ? 1 : 0);
  const below = value.mode === "below" ? activities.find((step) => step.key === value.key) : undefined;
  const needs = value.mode === "after" ? value.keys : (below?.needs ?? []);
  const names = options
    .filter((step) => needs.includes(step.key))
    .map((step) => step.name)
    .join(", ");
  const destination = 1 + Math.max(0, ...needs.map((key) => column.get(key) ?? 0));
  return (
    <div className={styles.section}>
      <Select<ActivityPosition["mode"]>
        size="small"
        compact
        label={t("rework.processes.editor.position")}
        value={value.mode}
        options={[
          { key: "first", value: "first", label: t("rework.processes.editor.firstColumn") },
          {
            key: "below",
            value: "below",
            label: t("rework.processes.editor.belowActivity"),
            disabled: !activities.length,
          },
          {
            key: "after",
            value: "after",
            label: t("rework.processes.editor.afterSelection"),
            disabled: !options.length,
          },
        ]}
        onChange={(mode) => {
          if (mode === value.mode) return;
          if (mode === "below") onChange({ mode, key: activities[0].key });
          else if (mode === "after") onChange({ mode, keys: [] });
          else onChange({ mode });
        }}
      />
      {value.mode === "below" && (
        <Select
          size="small"
          compact
          label={t("rework.processes.editor.referenceActivity")}
          value={value.key}
          options={activities.map((step) => ({ key: step.key, value: step.key, label: label(step) }))}
          onChange={(key) => onChange({ mode: "below", key })}
        />
      )}
      {value.mode === "after" && (
        <fieldset className={styles.predecessors}>
          <legend className={styles.groupLabel}>{t("rework.processes.editor.chooseSteps")}</legend>
          {options.map((step) => (
            <div className={styles.changeLine} key={step.key}>
              <Checkbox
                id={id + step.key}
                checked={needs.includes(step.key)}
                onChange={(event) =>
                  onChange({
                    mode: "after",
                    keys: event.target.checked ? [...needs, step.key] : needs.filter((key) => key !== step.key),
                  })
                }
              />
              <label htmlFor={id + step.key}>{label(step)}</label>
            </div>
          ))}
        </fieldset>
      )}
      <span className={styles.text} role="status">
        {value.mode === "after" && !needs.length
          ? t("rework.processes.editor.needSelection")
          : below
            ? t("rework.processes.editor.belowPreview", { name: below.name, column: destination })
            : names
              ? t("rework.processes.editor.afterPreview", { names, column: destination })
              : t("rework.processes.editor.firstPreview")}
      </span>
      {blocked && <span className={styles.muted}>{t("rework.processes.editor.successorsHidden")}</span>}
    </div>
  );
}
