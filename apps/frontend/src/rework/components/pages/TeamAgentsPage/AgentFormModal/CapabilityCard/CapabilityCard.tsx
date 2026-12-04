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

import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge.tsx";
import Switch from "@shared/atoms/Switch/Switch.tsx";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AdvancedSettingsSection } from "../../../../../features/capabilities/AdvancedSettingsSection.tsx";
import { configWidgetFor } from "../../../../../features/capabilities/configWidgetRegistry.ts";
import type { CapabilityCatalogEntry } from "../../../../../../slices/controlPlane/controlPlaneOpenApi.ts";
import { TuningFieldRenderer } from "../TuningFieldRenderer.tsx";
import styles from "./CapabilityCard.module.css";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import type { StagedAssetFile } from "../../../../../features/capabilities/types.ts";

type CapabilityCardProps = {
  name: string;
  tourCapabilityId?: string;
  tourConfigurable?: boolean;
  description?: string;
  /** Shown right after the name, e.g. a Beta badge. */
  badge?: ReactNode;
  /** Rendered inside the card's own sub-form shell (background/divider/padding)
   *  when truthy — omit or pass `false` for a card with nothing to configure. */
  subForm?: ReactNode;
} & (
  | { checked: boolean; disabled: boolean; onToggle: () => void; included?: undefined }
  /** A capability included with the agent: always on, so a badge replaces the switch. */
  | { included: true; checked?: undefined; disabled?: undefined; onToggle?: undefined }
);

/**
 * Generic toggle card for the agent form's Capabilities tab: a switch plus a
 * name/description, and an optional sub-form area. Used for every entry in
 * that tab: a template-provided capability, its `config_fields` rendered via
 * {@link CapabilityConfigForm} as `subForm`.
 * A capability included with an agent that offers no free selection passes
 * `included`: it stays on, with a badge in place of the switch.
 */
export function CapabilityCard({
  name,
  tourCapabilityId,
  tourConfigurable,
  description,
  checked,
  disabled,
  onToggle,
  included,
  badge,
  subForm,
}: CapabilityCardProps) {
  const { t } = useTranslation();
  const active = included || checked;
  const meta = (
    <div className={styles.meta}>
      <span className={styles.nameRow}>
        <span className={`${styles.name} ${active ? styles.nameActive : ""}`}>{name}</span>
        {badge}
      </span>
      {description && <span className={styles.description}>{description}</span>}
    </div>
  );
  return (
    <li
      className={styles.card}
      data-checked={active}
      data-tour={tourCapabilityId ? `${TOUR_ANCHORS.agentCapabilityCard}:${tourCapabilityId}` : undefined}
    >
      {included ? (
        <div className={`${styles.header} ${styles.headerStatic}`}>
          {meta}
          <StatusBadge label={t("rework.teams.formAgent.capabilities.builtIn.badge")} tone="neutral" />
        </div>
      ) : (
        /* The whole header is the click target, padding included — <label>
           wrapping the Switch as a descendant (same pattern as SwitchRow), not
           a plain <div> whose padding sits outside a smaller inner <label>'s
           box and swallows clicks near the card's edges. */
        <label
          className={styles.header}
          data-tour={
            tourCapabilityId && tourConfigurable && !checked
              ? `${TOUR_ANCHORS.agentCapabilityOpen}:${tourCapabilityId}`
              : undefined
          }
        >
          <Switch size="small" checked={checked} onChange={onToggle} disabled={disabled} aria-label={name} />
          {meta}
        </label>
      )}

      {subForm && (
        <div
          className={styles.subForm}
          data-tour={tourCapabilityId ? `${TOUR_ANCHORS.agentCapabilityConfig}:${tourCapabilityId}` : undefined}
        >
          {subForm}
        </div>
      )}
    </li>
  );
}

/**
 * A template-provided capability's `config_fields` form, passed as
 * {@link CapabilityCard}'s `subForm`. A field whose `ui.widget` resolves in
 * the owning capability's plugin `configWidgets` renders through the
 * plugin's custom form widget (RFC §9 item 4, #1903) — a widget id is
 * rendered at most once even when several fields name it. Remaining fields go
 * through the shared metadata-driven {@link TuningFieldRenderer}. Fields
 * sharing a `ui.group` form a visual section: a thin divider is drawn
 * whenever the group changes between two consecutive VISIBLE fields (hidden
 * fields — `ui.hide` or an unsatisfied `ui.visible_when` — never produce
 * dangling dividers). Fields flagged `ui.advanced` render inside a collapsed
 * "Advanced settings" disclosure below the main section.
 */
export function CapabilityConfigForm({
  capability,
  runtimeId,
  configFields,
  configValues,
  disabled,
  teamId,
  agentInstanceId,
  agentDisplayName,
  assetFiles,
  onConfigChange,
  onAssetFileChange,
  onBlockingErrorChange,
}: {
  capability: CapabilityCatalogEntry;
  runtimeId?: string;
  configFields: NonNullable<CapabilityCatalogEntry["config_fields"]>;
  configValues: Record<string, unknown>;
  disabled: boolean;
  teamId?: string;
  agentInstanceId?: string;
  agentDisplayName?: string;
  assetFiles: Record<string, StagedAssetFile | undefined>;
  onConfigChange: (key: string, value: unknown) => void;
  onAssetFileChange: (slotKey: string, file: StagedAssetFile | null) => void;
  onBlockingErrorChange: (message: string | null) => void;
}) {
  const effectiveValues = Object.fromEntries(configFields.map((f) => [f.key, configValues[f.key] ?? f.default]));
  // A gate hidden by its own gate hides its dependants too (a stored
  // `bind_libraries` must not show the picker while team documents is off).
  const fieldsByKey = new Map(configFields.map((f) => [f.key, f]));
  const isVisible = (field: (typeof configFields)[number], depth = 0): boolean => {
    if (field.ui?.hide) return false;
    const gate = field.ui?.visible_when;
    if (!gate) return true;
    const gateField = fieldsByKey.get(gate);
    return (
      Boolean(effectiveValues[gate]) && (!gateField || depth > configFields.length || isVisible(gateField, depth + 1))
    );
  };
  const visibleFields = configFields.filter((f) => isVisible(f));
  const mainFields = visibleFields.filter((f) => !f.ui?.advanced);
  const advancedFields = visibleFields.filter((f) => f.ui?.advanced);

  const renderedWidgets = new Set<string>();

  const renderField = (field: (typeof visibleFields)[number]) => {
    const Widget = configWidgetFor(capability.id, field.ui?.widget);
    if (Widget) {
      const widgetId = field.ui?.widget as string;
      if (renderedWidgets.has(widgetId)) return null;
      renderedWidgets.add(widgetId);
      return (
        <Widget
          key={widgetId}
          capabilityId={capability.id}
          runtimeId={capability.runtime_id ?? runtimeId}
          teamId={teamId}
          agentInstanceId={agentInstanceId}
          agentDisplayName={agentDisplayName}
          disabled={disabled}
          configValues={configValues}
          onConfigChange={onConfigChange}
          assetFiles={assetFiles}
          onAssetFileChange={onAssetFileChange}
          onBlockingErrorChange={onBlockingErrorChange}
        />
      );
    }
    return (
      <div
        key={field.key}
        className={field.ui?.visible_when ? styles.dependentField : undefined}
        data-tour={`${TOUR_ANCHORS.agentCapabilityField}:${capability.id}:${field.key}`}
      >
        <TuningFieldRenderer
          field={field}
          value={configValues[field.key]}
          onChange={onConfigChange}
          disabled={disabled}
          teamId={teamId}
          allValues={effectiveValues}
          switchSize="small"
          selectMenuTourAnchor={TOUR_ANCHORS.agentCapabilityOptions}
        />
      </div>
    );
  };

  const renderGrouped = (fields: typeof visibleFields) => {
    const groups: (typeof visibleFields)[] = [];
    for (const field of fields) {
      const current = groups[groups.length - 1];
      if (current && current[0].ui?.group === field.ui?.group) current.push(field);
      else groups.push([field]);
    }

    return groups
      .map((group) => ({ first: group[0], fields: group.map(renderField).filter(Boolean) }))
      .filter(({ fields }) => fields.length > 0)
      .map(({ first, fields }, index) => (
        <Fragment key={first.key}>
          {index > 0 && <hr className={styles.sectionDivider} />}
          <div
            className={styles.fieldGroup}
            data-tour={
              first.ui?.group ? `${TOUR_ANCHORS.agentCapabilityGroup}:${capability.id}:${first.ui.group}` : undefined
            }
          >
            {fields}
          </div>
        </Fragment>
      ));
  };

  return (
    <>
      {renderGrouped(mainFields)}
      {advancedFields.length > 0 && (
        <AdvancedSettingsSection capabilityId={capability.id}>{renderGrouped(advancedFields)}</AdvancedSettingsSection>
      )}
    </>
  );
}
