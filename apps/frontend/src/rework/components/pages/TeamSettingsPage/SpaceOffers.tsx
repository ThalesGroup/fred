// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { crossSessionRefreshOptions, useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import Switch from "@shared/atoms/Switch/Switch";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import DataTable from "@shared/molecules/DataTable/LocalizedDataTable";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { applicationLocaleText } from "@rework/features/applications/applicationI18n";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { ResourceAvailability } from "../admin/FeaturesPage/ResourceAvailability";
import {
  useMySpacesQuery,
  useOrganizationCapabilitiesQuery,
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
    { ...crossSessionRefreshOptions(!local || !access.visible), refetchOnMountOrArgChange: true },
  );
  const organizationQuery = useOrganizationCapabilitiesQuery(
    { organizationId: spaceId },
    { ...crossSessionRefreshOptions(!organization || !access.visible), refetchOnMountOrArgChange: true },
  );
  const query = organization ? organizationQuery : localQuery;
  useRefetchOnWindowFocus(query.refetch, !access.visible || (!organization && !local));
  const [replace] = useReplaceSpaceCapabilityPolicyMutation();
  const [error, setError] = useState<string>();
  const [info, setInfo] = useState(false);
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
    if (busy || writing.current || !local) return;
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
  const toggle = (policy: SpaceCapabilityPolicy, id: string, authorized: boolean) =>
    save(JSON.stringify([policy.source_id, id]), () => {
      const ids = policy.restricted
        ? policy.permitted_ids
        : policy.offers.filter((offer) => offer.permitted && offer.advertised).map((offer) => offer.capability_id);
      return replacePolicy(policy, authorized ? [...ids, id] : ids.filter((item) => item !== id));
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
          access.visible &&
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
      ) : !memberships.currentData || (!access.settled && !access.visible) ? (
        <p role="status">{t("common.loading")}</p>
      ) : !access.visible || (!organization && !local) ? (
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
                size: organization ? "15rem" : "8rem",
                cellRenderer: (row) =>
                  // The organization activates offers through the shared resource activation contract.
                  !row.policy ? (
                    <ResourceAvailability
                      organizationId={spaceId}
                      target={{ kind: "capability", source_id: row.sourceId, resource_id: row.id }}
                      name={name(row)}
                      canEnable={row.available}
                    />
                  ) : (
                    <Switch
                      size="small"
                      checked={row.authorized}
                      aria-label={t("rework.toolGovernance.allowLabel", { name: name(row) })}
                      aria-disabled={busy || undefined}
                      disabled={(busy && savingKey !== rowKey(row)) || (!row.available && !row.authorized)}
                      onChange={(event) => {
                        const policy = row.policy;
                        if (!busy && policy) void toggle(policy, row.id, event.target.checked);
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
    </div>
  );
}
