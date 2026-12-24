// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import Switch from "@shared/atoms/Switch/Switch";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import SearchInput from "@shared/molecules/SearchInput/SearchInput";
import {
  useListResourceActivationsQuery,
  useReadResourceActivationQuery,
  useReplaceResourceActivationMutation,
  useListActivationTeamsQuery,
  useLazyOrganizationCapabilityRevokeImpactQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { ResourceActivation, ResourceTarget } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ResourceAvailability.module.css";

const prefix = "rework.admin.capabilities.availability";
const activationKey = (target: ResourceTarget) => JSON.stringify([target.kind, target.source_id, target.resource_id]);

export function ResourceAvailability({
  organizationId,
  target,
  name,
  canEnable = true,
  canDisable = true,
  modelSwitch = false,
}: {
  organizationId: string;
  target: ResourceTarget;
  name: string;
  canEnable?: boolean;
  canDisable?: boolean;
  modelSwitch?: boolean;
}) {
  const { t } = useTranslation();
  const access = useSpaceAccess(organizationId, "manage");
  const query = useListResourceActivationsQuery({ organizationId }, { skip: !access.visible });
  const [open, setOpen] = useState(false);
  const { showError } = useToast();
  const [replace, { isLoading: saving }] = useReplaceResourceActivationMutation();
  const inFlight = useRef(false);
  const activation = query.currentData?.items.find(
    ({ target: item }) =>
      item.kind === target.kind && item.source_id === target.source_id && item.resource_id === target.resource_id,
  );
  const label = !activation?.enabled
    ? t(`${prefix}.disabled`)
    : [
        activation.team_scope === "all"
          ? t(`${prefix}.allTeams`)
          : t(`${prefix}.teamCount`, { count: activation.team_ids.length }),
        ...(activation.personal_enabled ? [t(`${prefix}.personalSummary`)] : []),
      ].join(" + ");
  const available = access.allowed && !!query.currentData && !query.isError;
  const save = async (enabled: boolean, data?: ResourceActivation) => {
    if (!access.allowed || inFlight.current || saving) return;
    inFlight.current = true;
    try {
      await replace({
        organizationId,
        replaceResourceActivation: {
          target,
          expected_revision: data?.revision ?? 0,
          enabled,
          // A first activation grants no team or personal access implicitly.
          team_scope: data?.team_scope ?? "selected",
          personal_enabled: data?.personal_enabled ?? false,
          team_ids: data?.team_scope === "all" ? [] : (data?.team_ids ?? []),
        },
      }).unwrap();
      setOpen(false);
    } finally {
      inFlight.current = false;
    }
  };
  const toggle = async () => {
    if (!available || query.isFetching || (activation?.enabled ? !canDisable : !canEnable)) return;
    try {
      await save(!activation?.enabled, activation);
    } catch (failure) {
      const error = normalizeApiError(failure);
      if (error.status === 409) void query.refetch();
      showError({
        summary: t(`${prefix}.saveError`),
        detail: error.status === 409 ? t(`${prefix}.modelConflict`) : error.detail,
      });
    }
  };
  if (modelSwitch) {
    if (target.kind !== "model" || !available) return null;
    return (
      <Switch
        size="small"
        role="switch"
        aria-label={t("rework.admin.capabilities.organizationModels.permitAria", { name })}
        checked={activation?.enabled ?? false}
        disabled={saving || query.isFetching || (activation?.enabled ? !canDisable : !canEnable)}
        onChange={() => void toggle()}
      />
    );
  }
  return (
    <>
      <Button
        color="on-surface"
        variant="outlined"
        size="small"
        icon={{ category: "outlined", type: "groups" }}
        disabled={!available || saving}
        aria-label={t(`${prefix}.editNamed`, { name })}
        onClick={() => setOpen(true)}
      >
        {access.settled && !access.offered
          ? t(`${prefix}.ownerRequired`)
          : query.isError
            ? t(`${prefix}.loadError`)
            : !query.currentData
              ? t("common.loading")
              : label}
      </Button>
      {query.isError && (
        <Button color="on-surface" variant="text" size="small" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      )}
      {open && (
        <AvailabilityDialog
          key={`${organizationId}:${activationKey(target)}`}
          organizationId={organizationId}
          target={target}
          name={name}
          canEnable={canEnable}
          canDisable={canDisable}
          saving={saving}
          onSave={(data) => save(data.enabled, data)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function AvailabilityDialog({
  organizationId,
  target,
  name,
  canEnable,
  canDisable,
  saving,
  onSave,
  onClose,
}: {
  organizationId: string;
  target: ResourceTarget;
  name: string;
  canEnable: boolean;
  canDisable: boolean;
  saving: boolean;
  onSave: (data: ResourceActivation) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const access = useSpaceAccess(organizationId, "manage");
  const query = useReadResourceActivationQuery(
    { organizationId, kind: target.kind, sourceId: target.source_id, resourceId: target.resource_id },
    { refetchOnMountOrArgChange: true },
  );
  const [fetchImpact, impact] = useLazyOrganizationCapabilityRevokeImpactQuery();
  const [showAffected, setShowAffected] = useState(false);
  const [draft, setDraft] = useState<ResourceActivation>();
  const [error, setError] = useState<string>();
  const data = draft ?? query.currentData;
  const edit = (change: Partial<ResourceActivation>) => {
    if (data) setDraft({ ...data, ...change });
  };
  const save = async () => {
    if (!data || saving || !access.allowed) return;
    setError(undefined);
    // Freeze the submitted draft: refetches must never discard edits, including on conflict.
    setDraft(data);
    try {
      await onSave(data);
    } catch (failure) {
      const normalized = normalizeApiError(failure);
      setError(normalized.status === 409 ? t(`${prefix}.conflict`) : normalized.detail || t(`${prefix}.saveError`));
    }
  };
  return (
    <Dialog
      open
      dense
      title={t(`${prefix}.editNamed`, { name })}
      confirmLabel={t("common.save")}
      onConfirm={() => void save()}
      onCancel={onClose}
      busy={saving}
      confirmDisabled={!data || !access.allowed || query.isError || query.isFetching}
    >
      <div className={styles.form}>
        {error && (
          <div role="alert">
            <p>{error}</p>
            <Button
              color="on-surface"
              variant="text"
              size="small"
              onClick={async () => {
                const refreshed = await query.refetch();
                if (refreshed.data) {
                  setDraft(refreshed.data);
                  setError(undefined);
                }
              }}
            >
              {t(`${prefix}.reload`)}
            </Button>
          </div>
        )}
        {query.isError ? (
          <p role="alert">
            {t(`${prefix}.loadError`)}{" "}
            <Button color="on-surface" variant="text" size="small" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </Button>
          </p>
        ) : !data ? (
          <p role="status">{t("common.loading")}</p>
        ) : (
          <>
            <div className={styles.row}>
              <Switch
                checked={data.enabled}
                aria-label={t(`${prefix}.enabled`)}
                disabled={saving || (data.enabled ? !canDisable : !canEnable)}
                onChange={() => {
                  edit({ enabled: !data.enabled });
                  if (data.enabled && target.kind === "capability") {
                    setShowAffected(false);
                    void fetchImpact({ organizationId, sourceId: target.source_id, capabilityId: target.resource_id });
                  }
                }}
              />
              <span>{t(`${prefix}.enabled`)}</span>
            </div>
            {!data.enabled && <p>{t(`${prefix}.disableHint`)}</p>}
            {!data.enabled && target.kind === "capability" && !impact.isUninitialized && (
              <>
                {impact.isFetching ? (
                  <p role="status">{t("common.loading")}</p>
                ) : impact.isError ? (
                  <p role="alert">{t(`${prefix}.impactError`)}</p>
                ) : (
                  impact.data && (
                    <>
                      <p>
                        {t(
                          `rework.admin.capabilities.defaultOffConfirm.${impact.data.length ? "impact" : "impactNone"}`,
                          { count: impact.data.length },
                        )}
                      </p>
                      {impact.data.length > 0 && (
                        <>
                          <Button
                            color="on-surface"
                            variant="text"
                            size="small"
                            aria-expanded={showAffected}
                            onClick={() => setShowAffected((value) => !value)}
                          >
                            {t(
                              `rework.admin.capabilities.defaultOffConfirm.${showAffected ? "hideAffected" : "showAffected"}`,
                            )}
                          </Button>
                          {showAffected && (
                            <ul className={styles.teams}>
                              {impact.data.map((instance) => (
                                <li key={instance.agent_instance_id}>
                                  {t("rework.admin.capabilities.defaultOffConfirm.affectedAgent", {
                                    name: instance.display_name,
                                    team:
                                      instance.space_kind === "personal"
                                        ? [t("rework.sidebar.team.userTeam"), instance.owner_name]
                                            .filter(Boolean)
                                            .join(" - ")
                                        : instance.space_name,
                                  })}
                                </li>
                              ))}
                            </ul>
                          )}
                        </>
                      )}
                    </>
                  )
                )}
              </>
            )}
            {!canDisable && <p>{t(`${prefix}.locked`)}</p>}
            {!canEnable && !data.enabled && <p>{t(`${prefix}.notReady`)}</p>}
            <ButtonGroup
              size="small"
              color="secondary"
              variant="radio"
              aria-label={t(`${prefix}.teams`)}
              selectedIndex={data.team_scope === "all" ? 0 : 1}
              items={[
                { label: t(`${prefix}.allTeams`), disabled: saving },
                { label: t(`${prefix}.selectedTeams`), disabled: saving },
              ]}
              onSelectedIndexChange={(index) => edit({ team_scope: index === 0 ? "all" : "selected" })}
            />
            <p>{t(`${prefix}.${data.team_scope === "all" ? "allHint" : "selectedHint"}`)}</p>
            {data.team_scope === "selected" && (
              <TeamSelection
                organizationId={organizationId}
                value={data.team_ids}
                disabled={saving}
                onChange={(team_ids) => edit({ team_ids })}
              />
            )}
            {data.personal_supported && (
              <div className={styles.row}>
                <Checkbox
                  checked={data.personal_enabled}
                  disabled={saving}
                  aria-label={t(`${prefix}.personal`)}
                  onChange={() => edit({ personal_enabled: !data.personal_enabled })}
                />
                <span>{t(`${prefix}.personal`)}</span>
              </div>
            )}
            <p>{t(`${prefix}.restrictionsHint`)}</p>
          </>
        )}
      </div>
    </Dialog>
  );
}

function TeamSelection({
  organizationId,
  value,
  disabled,
  onChange,
}: {
  organizationId: string;
  value: string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState("");
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const query = useListActivationTeamsQuery({
    organizationId,
    name: filter.trim(),
    after: cursors[cursors.length - 1],
  });
  const data = query.currentData;
  return (
    <div className={styles.form}>
      <SearchInput
        value={filter}
        onChange={(next) => {
          setFilter(next);
          setCursors([undefined]);
        }}
        ariaLabel={t(`${prefix}.search`)}
        placeholder={t(`${prefix}.search`)}
        clearAriaLabel={t("rework.admin.capabilities.discovery.clearFilter")}
        size="xs"
      />
      <div className={styles.row}>
        <span>{t(`${prefix}.teamCount`, { count: value.length })}</span>
        <Button
          color="on-surface"
          variant="text"
          size="small"
          disabled={disabled || !value.length}
          onClick={() => onChange([])}
        >
          {t(`${prefix}.clearSelection`)}
        </Button>
      </div>
      {query.isError ? (
        <p role="alert">
          {t(`${prefix}.loadError`)}{" "}
          <Button color="on-surface" variant="text" size="small" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </p>
      ) : !data ? (
        <p role="status">{t("common.loading")}</p>
      ) : (
        <>
          {!data.teams.length && <p>{t(`${prefix}.noTeams`)}</p>}
          <div className={styles.teams}>
            {data.teams.map((team) => (
              <div key={team.id} className={styles.row}>
                <Checkbox
                  aria-label={team.name}
                  checked={value.includes(team.id)}
                  disabled={disabled || (!value.includes(team.id) && value.length >= 4096)}
                  onChange={() =>
                    onChange(value.includes(team.id) ? value.filter((id) => id !== team.id) : [...value, team.id])
                  }
                />
                <span title={team.name}>{team.name}</span>
              </div>
            ))}
          </div>
          {(cursors.length > 1 || data.next_cursor) && (
            <div className={styles.row}>
              <Button
                color="on-surface"
                variant="text"
                size="small"
                disabled={cursors.length < 2 || query.isFetching}
                onClick={() => setCursors((previous) => previous.slice(0, -1))}
              >
                {t("dataTable.pagination.prev")}
              </Button>
              <Button
                color="on-surface"
                variant="text"
                size="small"
                disabled={!data.next_cursor || query.isFetching}
                onClick={() => setCursors((previous) => [...previous, data.next_cursor ?? undefined])}
              >
                {t("dataTable.pagination.next")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
