// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import Switch from "@shared/atoms/Switch/Switch";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import DataTable from "@shared/molecules/DataTable/LocalizedDataTable";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { applicationLocaleText } from "@rework/features/applications/applicationI18n";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import {
  useMySpacesQuery,
  useOrganizationCapabilitiesQuery,
  useSetOrganizationCapabilityDefaultMutation,
  useSpaceCapabilityPoliciesQuery,
  useReplaceSpaceCapabilityPolicyMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  PodCapabilityDescriptor,
  SpaceCapabilityPolicy,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./TeamSettingsPage.module.scss";

type OfferRow = {
  sourceId: string;
  id: string;
  descriptor: PodCapabilityDescriptor;
  authorized: boolean;
  available: boolean;
  policy?: SpaceCapabilityPolicy;
};
const rowKey = (row: OfferRow) => JSON.stringify([row.sourceId, row.id]);

export function SpaceOffers({ spaceId }: { spaceId: string }) {
  const { t, i18n } = useTranslation();
  const memberships = useMySpacesQuery();
  const kind = memberships.currentData?.find((space) => space.id === spaceId)?.kind;
  const organization = kind === "organization";
  const local = kind === "team" || kind === "project";
  const access = useSpaceAccess(spaceId, "manage");
  const localQuery = useSpaceCapabilityPoliciesQuery(
    { spaceId },
    { skip: !local || !access.allowed, refetchOnMountOrArgChange: true },
  );
  const organizationQuery = useOrganizationCapabilitiesQuery(
    { organizationId: spaceId },
    { skip: !organization || !access.allowed, refetchOnMountOrArgChange: true },
  );
  const query = organization ? organizationQuery : localQuery;
  const [replace] = useReplaceSpaceCapabilityPolicyMutation();
  const [setOrganizationPermission] = useSetOrganizationCapabilityDefaultMutation();
  const [error, setError] = useState<string>();
  const [info, setInfo] = useState(false);
  const [pending, setPending] = useState<OfferRow | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const writing = useRef(false);
  const busy = savingKey !== null || query.isFetching || query.isError || !access.allowed;
  const restricted = localQuery.currentData?.filter((policy) => policy.restricted) ?? [];
  const name = (row: OfferRow) =>
    applicationLocaleText(row.descriptor.name_by_lang ?? {}, i18n.language) ||
    t(row.descriptor.name, { defaultValue: row.descriptor.name });
  const rows: OfferRow[] = organization
    ? (organizationQuery.currentData ?? []).flatMap((source) =>
        source.capabilities
          .filter((offer) => offer.default_on || (source.enabled && offer.advertised))
          .map((offer) => ({
            sourceId: source.source_id,
            id: offer.capability_id,
            descriptor: offer.descriptor,
            authorized: offer.default_on,
            available: source.enabled && source.observation === "observed" && offer.advertised,
          })),
      )
    : (localQuery.currentData ?? []).flatMap((policy) =>
        policy.offers
          .filter((offer) => offer.parent_permitted)
          .map((offer) => ({
            sourceId: policy.source_id,
            id: offer.capability_id,
            descriptor: offer.descriptor,
            authorized: offer.permitted,
            available: policy.source_enabled && policy.reachable && offer.advertised,
            policy,
          })),
      );
  const save = async (key: string, write: () => Promise<unknown>, failureKey = "failed") => {
    if (busy || writing.current || (!organization && !local)) return;
    writing.current = true;
    setSavingKey(key);
    setError(undefined);
    try {
      await write();
    } catch (failure) {
      setError(normalizeApiError(failure).status === 409 ? "conflict" : failureKey);
    } finally {
      // Keep writes serialized until their authoritative state has been reloaded.
      try {
        await query.refetch();
      } catch {
        setError("loadFailed");
      } finally {
        writing.current = false;
        setSavingKey(null);
      }
    }
  };
  const replacePolicy = (policy: SpaceCapabilityPolicy, permittedIds: string[], restricted = true) =>
    replace({
      spaceId,
      sourceId: policy.source_id,
      replaceSpaceCapabilityPolicy: {
        expected_revision: policy.revision,
        restricted,
        permitted_ids: permittedIds,
      },
    }).unwrap();
  const toggle = (row: OfferRow, authorized: boolean) =>
    save(rowKey(row), () => {
      if (!row.policy) {
        return setOrganizationPermission({
          organizationId: spaceId,
          sourceId: row.sourceId,
          capabilityId: row.id,
          setCapabilityPolicyRequest: { default_on: authorized },
        }).unwrap();
      }
      const ids = row.policy.restricted
        ? row.policy.permitted_ids
        : row.policy.offers.filter((offer) => offer.permitted && offer.advertised).map((offer) => offer.capability_id);
      return replacePolicy(row.policy, authorized ? [...ids, row.id] : ids.filter((id) => id !== row.id));
    });
  const inherit = () =>
    save(
      "inherit",
      async () => {
        // Each source owns its revision; stop on a conflict and reload all sources.
        for (const policy of restricted) await replacePolicy(policy, [], false);
      },
      "inheritFailed",
    );

  return (
    <div className={`${styles.teamSettingsPage} ${styles.modelsPage}`} data-shell-scroll="none">
      <PageHeader
        title={t("rework.toolGovernance.title")}
        titleAction={
          <IconButton
            size="small"
            variant="icon"
            color="on-surface-retreat"
            icon={{ category: "outlined", type: "info" }}
            aria-label={t("rework.toolGovernance.help.title")}
            aria-haspopup="dialog"
            onClick={() => setInfo(true)}
          />
        }
        actions={
          local &&
          access.allowed &&
          restricted.length > 0 && (
            <Button color="primary" variant="text" size="small" disabled={busy} onClick={() => void inherit()}>
              {t("rework.toolGovernance.followParent")}
            </Button>
          )
        }
      />
      {error && <p role="alert">{t(`rework.toolGovernance.${error}`)}</p>}
      {memberships.isError || access.error || query.isError ? (
        <p role="alert">{t("rework.toolGovernance.loadFailed")}</p>
      ) : !memberships.currentData || !access.settled ? (
        <p role="status">{t("common.loading")}</p>
      ) : !access.allowed || (!organization && !local) ? (
        <p role="alert">{t("rework.spaceMembers.forbidden")}</p>
      ) : !query.currentData ? (
        <p role="status">{t("common.loading")}</p>
      ) : !rows.length ? (
        <p role="status">{t("rework.toolGovernance.empty")}</p>
      ) : (
        <div className={styles.modelsTable}>
          <DataTable
            data={rows}
            rowKey={rowKey}
            columns={[
              {
                label: t("rework.toolGovernance.offer"),
                size: "minmax(14rem, 1fr)",
                cellRenderer: (row) => (
                  <div className={styles.modelIdentity}>
                    <span className={styles.offerName}>{name(row)}</span>
                    {!row.available && (
                      <span className={styles.modelSource}>{t("rework.toolGovernance.unavailable")}</span>
                    )}
                  </div>
                ),
              },
              {
                label: t("rework.toolGovernance.allowed"),
                size: "8rem",
                cellRenderer: (row) => (
                  <Switch
                    size="small"
                    checked={row.authorized}
                    aria-label={t("rework.toolGovernance.allowLabel", { name: name(row) })}
                    aria-disabled={busy || undefined}
                    disabled={(busy && savingKey !== rowKey(row)) || (!row.available && !row.authorized)}
                    onChange={(event) => {
                      if (busy) return;
                      if (organization && !event.target.checked) setPending(row);
                      else void toggle(row, event.target.checked);
                    }}
                  />
                ),
              },
            ]}
          />
        </div>
      )}
      <Dialog
        open={info}
        title={t("rework.toolGovernance.help.title")}
        maxWidth={560}
        hideCancel
        confirmLabel={t("rework.toolGovernance.help.confirm")}
        onConfirm={() => setInfo(false)}
        onCancel={() => setInfo(false)}
      >
        <div className={styles.offersHelp}>
          <p>{t("rework.toolGovernance.help.organization")}</p>
          <p>{t("rework.toolGovernance.help.spaces")}</p>
          <p>{t("rework.toolGovernance.help.inheritance")}</p>
          <p>{t("rework.toolGovernance.help.effects")}</p>
        </div>
      </Dialog>
      <ConfirmationDialog
        open={pending !== null}
        title={t("rework.toolGovernance.disableTitle", { name: pending ? name(pending) : "" })}
        message={t("rework.toolGovernance.disableMessage")}
        confirmLabel={t("rework.admin.capabilities.defaultOffConfirm.confirm")}
        cancelLabel={t("common.cancel")}
        criticalAction
        confirmDisabled={busy}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) void toggle(pending, false);
          setPending(null);
        }}
      />
    </div>
  );
}
