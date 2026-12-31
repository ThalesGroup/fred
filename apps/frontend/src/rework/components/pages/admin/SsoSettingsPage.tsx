// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { useTourIsRunning } from "@rework/features/onboarding/runTour";
import { SSO_TOUR } from "@rework/features/onboarding/tours";
import AddSpaceMembersDialog from "../TeamSettingsPage/AddSpaceMembersDialog";
import { useOrganizationSupervisionAccess } from "@core/hooks/useOrganizationSupervisionAccess";
import Button from "@shared/atoms/Button/Button";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { KeyCloakService } from "../../../../security/KeycloakService";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import Switch from "@shared/atoms/Switch/Switch";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import Select from "@shared/molecules/Select/Select";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { TOUR_ANCHORS } from "../../../features/onboarding/tourAnchors";
import { sessionQueryArgs } from "../../../../slices/controlPlane/controlPlaneApi";
import { enhancedControlPlaneApi as api } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { SsoCondition, SsoSettings, SsoRule } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./UiSettingsPage/HomeSettingsSection.module.scss";

export default function SsoSettingsPage() {
  const { t } = useTranslation();
  const access = useOrganizationSupervisionAccess();
  const id = access.organizationId;
  const settings = api.useSsoSettingsQuery(sessionQueryArgs({ organizationId: id ?? "" }), {
    skip: !id || !access.visible,
    refetchOnMountOrArgChange: true,
  });
  if (!access.visible || !id) return access.loading ? null : <Navigate to="/unauthorized" replace />;
  if (settings.isError) return <p role="alert">{t("rework.sso.error")}</p>;
  if (!settings.currentData) return <p role="status">{t("common.loading")}</p>;
  return (
    <div>
      <PageHeader title={t("rework.sso.title")} subtitle={access.organization?.name} />
      <RuleEditor
        key={JSON.stringify([id, settings.currentData.rule])}
        canWrite={access.allowed}
        organizationId={id}
        settings={settings.currentData}
      />
      <ManualMembership key={id} organizationId={id} canWrite={access.allowed} />
    </div>
  );
}

function ManualMembership({ organizationId, canWrite }: { organizationId: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const manage = useSpaceAccess(organizationId, "manage");
  const guided = useTourIsRunning(SSO_TOUR.id);
  const [adding, setAdding] = useState(false);
  const disabled = !canWrite || !manage.allowed;
  return (
    <section className={styles.section}>
      <div className={styles.header} data-tour={TOUR_ANCHORS.ssoManual}>
        <h2 className={styles.title}>{t("rework.sso.manual")}</h2>
        <p className={styles.hint}>{t(manage.visible ? "rework.sso.manualHint" : "rework.sso.manualOwner")}</p>
      </div>
      {manage.visible && (
        <div>
          <Button
            size="small"
            variant="outlined"
            color="secondary"
            disabled={disabled}
            data-tour={TOUR_ANCHORS.ssoAddMember}
            onClick={() => setAdding(true)}
          >
            {t("rework.teamSettings.members.addMembersDialog.buttonLabel")}
          </Button>
        </div>
      )}
      {adding && manage.visible && (
        <AddSpaceMembersDialog
          spaceId={organizationId}
          kind="organization"
          disabled={disabled || guided}
          onClose={() => setAdding(false)}
        />
      )}
    </section>
  );
}

const emptyCondition = { claim: "", expected_value: "" };
const maxFields = 4;
type Draft = SsoRule & { enabled: boolean };

function RuleEditor({
  organizationId,
  settings,
  canWrite,
}: {
  organizationId: string;
  settings: SsoSettings;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const { showSuccess, showError } = useToast();
  const [save, saving] = api.useSetSsoRuleMutation();
  const [collect, collecting] = api.useSetSsoDiscoveryMutation();
  const busy = saving.isLoading || collecting.isLoading;
  const [draft, setDraft] = useState<Draft>();
  const { claims, rule, discovery } = settings;
  const current = draft ?? {
    enabled: !!rule,
    match_any: rule?.match_any ?? false,
    conditions: rule?.conditions ?? [emptyCondition],
  };
  const { enabled, conditions, match_any } = current;
  const selected = conditions.map((c) => c.claim);
  const valid = conditions.every(
    ({ claim, expected_value }) =>
      claims.includes(claim) && expected_value !== "" && expected_value === expected_value.trim(),
  );
  const changed = enabled
    ? match_any !== rule?.match_any ||
      conditions.some(
        (c, i) => c.claim !== rule?.conditions[i]?.claim || c.expected_value !== rule?.conditions[i]?.expected_value,
      ) ||
      conditions.length !== rule?.conditions.length
    : !!rule;
  const collectingFields = discovery.map((d) => d.claim);
  const lists = new Set([
    ...collectingFields,
    ...(enabled ? selected.filter((name) => name !== "sub" && claims.includes(name)) : []),
  ]);

  async function toggleDiscovery(claim: string, start: boolean) {
    try {
      await collect({ organizationId, setSsoDiscovery: { claim, enabled: start } }).unwrap();
      showSuccess({ summary: t(start ? "rework.sso.started" : "rework.sso.stopped") });
    } catch {
      showError({ summary: t("rework.sso.discoveryError") });
    }
  }

  async function persist() {
    try {
      const next = enabled ? { match_any, conditions } : null;
      await save({ organizationId, setSsoRule: { rule: next } }).unwrap();
      showSuccess({ summary: t("rework.sso.saved") });
    } catch (error) {
      showError({ summary: t(normalizeApiError(error).status === 409 ? "rework.sso.conflict" : "rework.sso.error") });
    }
  }

  return (
    <section className={styles.section}>
      <div data-tour={TOUR_ANCHORS.ssoToggle}>
        <Switch
          aria-label={t("rework.sso.enable")}
          checked={enabled}
          disabled={busy}
          onChange={(event) => setDraft({ ...current, enabled: event.target.checked })}
        />{" "}
        {t("rework.sso.enable")}
      </div>
      <p className={styles.hint}>{t("rework.sso.disableHint")}</p>
      {enabled && (
        <div className={styles.field} data-tour={TOUR_ANCHORS.ssoField}>
          <p className={styles.hint}>{t("rework.sso.source")}</p>
          {conditions.length > 1 && (
            <Select
              size="small"
              label={t("rework.sso.mode")}
              disabled={busy}
              value={match_any ? "any" : "all"}
              onChange={(mode) => setDraft({ ...current, match_any: mode === "any" })}
              options={["all", "any"].map((mode) => ({ key: mode, value: mode, label: t("rework.sso." + mode) }))}
            />
          )}
          {conditions.map((condition, index) => (
            <div className={styles.field} key={index}>
              <div className={styles.labelRow}>
                <span className={styles.label}>
                  {t("rework.sso.field")} {index + 1}
                </span>
                {conditions.length > 1 && (
                  <Button
                    color="secondary"
                    variant="text"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      setDraft({
                        ...current,
                        match_any: conditions.length > 2 && match_any,
                        conditions: conditions.filter((_, i) => i !== index),
                      })
                    }
                  >
                    {t("rework.sso.remove")}
                  </Button>
                )}
              </div>
              <ConditionEditor
                condition={condition}
                disabled={busy}
                claims={claims.filter((name) => name === condition.claim || !selected.includes(name))}
                knownValues={discovery.find((d) => d.claim === condition.claim)?.known_values}
                onChange={(next) =>
                  setDraft({ ...current, conditions: conditions.map((c, i) => (i === index ? next : c)) })
                }
              />
            </div>
          ))}
          <div>
            <Button
              color="secondary"
              variant="outlined"
              size="small"
              disabled={
                busy ||
                selected.includes("") ||
                conditions.length >= maxFields ||
                !claims.some((c) => !selected.includes(c))
              }
              onClick={() => setDraft({ ...current, conditions: [...conditions, emptyCondition] })}
            >
              {t("rework.sso.add")}
            </Button>
          </div>
          {claims.length < 2 && <p className={styles.hint}>{t("rework.sso.moreFields")}</p>}
          <p className={styles.hint}>{t("rework.sso.policy")}</p>
        </div>
      )}
      <div className={styles.footer} data-tour={TOUR_ANCHORS.ssoSave}>
        {changed && <span className={styles.unsaved}>{t("rework.sso.unsaved")}</span>}
        <Button
          color="secondary"
          variant="outlined"
          size="small"
          disabled={!draft || busy}
          onClick={() => setDraft(undefined)}
        >
          {t("rework.uiSettings.home.cancel")}
        </Button>
        <Button
          color="primary"
          variant="filled"
          size="small"
          disabled={!canWrite || !changed || (enabled && !valid) || busy}
          onClick={() => void persist()}
        >
          {t("rework.uiSettings.home.save")}
        </Button>
      </div>
      {lists.size > 0 && <p className={styles.hint}>{t("rework.sso.scope")}</p>}
      {Array.from(lists, (field) => {
        const list = discovery.find((d) => d.claim === field);
        return (
          <div className={styles.addRow} key={field}>
            <div className={styles.addSelect}>
              <span className={styles.label}>{t("rework.sso.list", { field })}</span>
              {list && <p className={styles.hint}>{t("rework.sso.count", { total: list.known_values.length })}</p>}
            </div>
            <Button
              color="secondary"
              variant="outlined"
              size="small"
              disabled={!canWrite || busy || (!list && discovery.length >= maxFields)}
              onClick={() => void toggleDiscovery(field, !list)}
            >
              {t(list ? "rework.sso.stop" : "rework.sso.start")}
            </Button>
          </div>
        );
      })}
    </section>
  );
}

function ConditionEditor({
  condition,
  claims,
  knownValues,
  disabled,
  onChange,
}: {
  condition: SsoCondition;
  claims: string[];
  knownValues?: string[];
  disabled: boolean;
  onChange: (next: SsoCondition) => void;
}) {
  const { t } = useTranslation();
  const { claim, expected_value: value } = condition;
  const setValue = (expected_value: string) => onChange({ claim, expected_value });
  const own = claims.includes(claim) ? KeyCloakService.GetTokenParsed()?.[claim] : undefined;
  const preview = (Array.isArray(own) ? own : [own]).filter((item): item is string => typeof item === "string");
  const single = preview.every((item) => item === preview[0]);
  const known = [...(knownValues ?? [])].sort((a, b) => a.localeCompare(b));
  return (
    <>
      <Select
        size="small"
        placeholder={t("rework.sso.choose")}
        ariaLabel={t("rework.sso.field")}
        disabled={disabled || !claims.length}
        value={claim}
        onChange={(name) => onChange({ claim: name, expected_value: name === claim ? value : "" })}
        options={claims.map((name) => ({ key: name, value: name, label: name }))}
      />
      {(!claims.length || (claim && !claims.includes(claim))) && <p role="alert">{t("rework.sso.missing")}</p>}
      {preview.length > 0 && <p className={styles.hint}>{t("rework.sso.preview", { value: preview.join(", ") })}</p>}
      {claim === "sub" && <p className={styles.hint}>{t("rework.sso.subject")}</p>}
      {preview.length > 0 && (
        <div className={styles.addRow}>
          <Button
            color="secondary"
            variant="outlined"
            size="small"
            disabled={disabled || !single}
            onClick={() => setValue(preview[0])}
          >
            {t("rework.sso.useMine")}
          </Button>
          {claim !== "sub" && (
            <div className={styles.addSelect}>
              <Select
                size="small"
                ariaLabel={t("rework.sso.known")}
                placeholder={t("rework.sso.known")}
                disabled={disabled || !known.length}
                search={{ placeholder: t("rework.sso.search"), noMatchMessage: t("rework.sso.noMatch") }}
                value={known.includes(value) ? value : undefined}
                options={known.map((item) => ({ key: item, label: item, value: item }))}
                onChange={setValue}
              />
            </div>
          )}
        </div>
      )}
      {preview.length > 0 && !single && <p className={styles.hint}>{t("rework.sso.ambiguous")}</p>}
      <TextInput
        data-tour={TOUR_ANCHORS.ssoValue}
        label={t("rework.sso.value")}
        value={value}
        maxLength={256}
        disabled={disabled || !claims.includes(claim)}
        placeholder={t("rework.sso.example")}
        onChange={(event) => setValue(event.target.value)}
      />
      {value !== value.trim() && <p role="alert">{t("rework.sso.spaces")}</p>}
    </>
  );
}
