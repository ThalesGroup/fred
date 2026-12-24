// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { crossSessionRefreshOptions, useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import Button from "@shared/atoms/Button/Button";
import DefaultLabel from "@shared/atoms/DefaultLabel/DefaultLabel";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import Switch from "@shared/atoms/Switch/Switch";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import DataTable from "@shared/molecules/DataTable/LocalizedDataTable";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { modelChoiceKey, modelPolicyUpdate } from "@rework/features/capabilities/modelChoice";
import {
  useSpaceModelsQuery,
  useReplaceSpaceModelPolicyMutation,
  useReplaceOrganizationModelPolicyMutation,
  useListAgentInstancesQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  ModelOfferKey,
  ReplaceSpaceModelPolicy,
  RuntimeModelOffer,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./TeamSettingsPage.module.scss";

const same = (a: ModelOfferKey | null | undefined, b: ModelOfferKey | null | undefined) =>
  a && b ? modelChoiceKey(a) === modelChoiceKey(b) : a === b;
const includes = (keys: ModelOfferKey[], key: ModelOfferKey) => keys.some((entry) => same(entry, key));

export function SpaceModels({ spaceId, organization = false }: { spaceId: string; organization?: boolean }) {
  const { t } = useTranslation();
  const access = useSpaceAccess(spaceId, "manage");
  const readAccess = useSpaceAccess(organization ? undefined : spaceId, "read");
  const viewAccess = organization ? access : readAccess;
  const query = useSpaceModelsQuery(
    { spaceId },
    { ...crossSessionRefreshOptions(!viewAccess.visible), refetchOnMountOrArgChange: true },
  );
  useRefetchOnWindowFocus(query.refetch, !viewAccess.visible);
  const [replace, saving] = useReplaceSpaceModelPolicyMutation();
  const [replaceOrganization, savingOrganization] = useReplaceOrganizationModelPolicyMutation();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<ModelOfferKey | null>(null);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const agents = useListAgentInstancesQuery(
    { spaceId, after: cursors[cursors.length - 1] },
    { skip: !pending, refetchOnMountOrArgChange: true },
  );
  const data = query.currentData;
  const busy = !access.allowed || saving.isLoading || savingOrganization.isLoading || query.isFetching || query.isError;
  const offers =
    data?.models.offers.filter(
      (offer) => (!organization || offer.permitted) && (offer.uses?.chat ?? offer.metadata?.chat !== false),
    ) ?? [];
  // A first local policy must not copy parent preferences which are no longer admissible.
  // Already-local references remain saved even after their permission is revoked.
  const reasoningDefaults = data?.policy.revision
    ? data.policy.reasoning_default_on
    : (data?.models.reasoning_default_on ?? []).filter((key) =>
        data?.models.offers.some(
          (offer) => same(offer.key, key) && offer.selectable && offer.metadata?.reasoning === true,
        ),
      );
  const save = async (patch: Partial<ReplaceSpaceModelPolicy>) => {
    if (!data || busy || !access.allowed || (organization && patch.default === undefined)) return;
    setError(undefined);
    try {
      if (organization) {
        await replaceOrganization({
          organizationId: spaceId,
          replaceModelPolicy: modelPolicyUpdate(data.models.policy, { default: patch.default ?? null }),
        }).unwrap();
      } else {
        await replace({
          spaceId,
          replaceSpaceModelPolicy: {
            expected_revision: data.policy.revision,
            default: data.policy.default,
            disabled: data.policy.disabled,
            reasoning_default_on: reasoningDefaults,
            ...patch,
          },
        }).unwrap();
      }
      await query.refetch();
    } catch (failure) {
      setError(normalizeApiError(failure).status === 409 ? "conflict" : "failed");
      void query.refetch();
    }
  };
  const defaultKey = data?.models.default;
  const affected = agents.currentData?.items.filter((agent) => same(agent.recommended_model, pending)) ?? [];
  return (
    <div className={`${styles.teamSettingsPage} ${styles.modelsPage}`} data-shell-scroll="none">
      <PageHeader
        title={t("rework.spaceModels.title")}
        actions={
          !organization && (
            <Tooltip
              content={
                <span className={styles.modelsHelp}>
                  <strong>{t("rework.spaceModels.help")}</strong>
                  <span>{t("rework.spaceModels.ceiling")}</span>
                  <span>{t("rework.spaceModels.effects")}</span>
                </span>
              }
            >
              <Button color="primary" variant="text" size="small" icon={{ category: "outlined", type: "info" }}>
                {t("rework.spaceModels.help")}
              </Button>
            </Tooltip>
          )
        }
      />
      {error && <p role="alert">{t(`rework.toolGovernance.${error}`)}</p>}
      {!access.offered && viewAccess.visible && !access.error && <p>{t("rework.teamSettings.routing.readOnly")}</p>}
      {access.error || viewAccess.error || query.isError ? (
        <p role="alert">{t("rework.manager.unavailable")}</p>
      ) : !viewAccess.settled && !viewAccess.visible ? (
        <p role="status">{t("common.loading")}</p>
      ) : !viewAccess.visible ? (
        <p role="alert">{t("rework.spaceMembers.forbidden")}</p>
      ) : !data ? (
        <p role="status">{t("common.loading")}</p>
      ) : (
        <>
          {!organization && (
            <div className={styles.modelsToolbar}>
              <Button
                color="primary"
                variant="text"
                size="small"
                disabled={
                  busy ||
                  !data.policy.default ||
                  !!(data.inherited_default && includes(data.policy.disabled, data.inherited_default))
                }
                onClick={() => void save({ default: null })}
              >
                {t("rework.spaceModels.followParent")}
              </Button>
            </div>
          )}
          {defaultKey && !data.models.offers.some((offer) => same(offer.key, defaultKey) && offer.candidate) && (
            <p role="alert">{t("rework.spaceModels.defaultUnavailable")}</p>
          )}

          {offers.length === 0 ? (
            <p role="status">{t("rework.spaceModels.empty")}</p>
          ) : (
            <div className={styles.modelsTable}>
              <DataTable
                data={offers}
                rowKey={(offer) => modelChoiceKey(offer.key)}
                columns={[
                  {
                    label: t("rework.spaceModels.model"),
                    size: "minmax(14rem, 2fr)",
                    cellRenderer: (offer) => (
                      <div className={styles.modelIdentity}>
                        <span className={styles.offerName}>
                          {offer.metadata?.display_name ?? offer.key.upstream_model_id}
                        </span>
                        <span className={styles.modelSource}>({offer.key.source_id})</span>
                        {organization && !offer.selectable && (
                          <span className={styles.modelSource}>{t("rework.spaceModels.unavailable")}</span>
                        )}
                      </div>
                    ),
                  },
                  ...(organization
                    ? []
                    : [
                        {
                          label: t("rework.spaceModels.parent"),
                          size: "8rem",
                          cellRenderer: (offer: RuntimeModelOffer) => (
                            <span>
                              {t(
                                `rework.toolGovernance.${includes(data.parent_permitted, offer.key) ? "allowed" : "denied"}`,
                              )}
                            </span>
                          ),
                        },
                        {
                          label: t("rework.spaceModels.local"),
                          size: "10rem",
                          cellRenderer: (offer: RuntimeModelOffer) => (
                            <div className={styles.modelControl}>
                              <Switch
                                size="small"
                                checked={!includes(data.policy.disabled, offer.key)}
                                disabled={
                                  busy ||
                                  same(defaultKey, offer.key) ||
                                  (!includes(data.parent_permitted, offer.key) &&
                                    !includes(data.policy.disabled, offer.key))
                                }
                                aria-label={t("rework.spaceModels.enabledLabel", {
                                  model: offer.key.upstream_model_id,
                                })}
                                onChange={(event) =>
                                  event.target.checked
                                    ? void save({
                                        disabled: data.policy.disabled.filter((key) => !same(key, offer.key)),
                                      })
                                    : (setCursors([undefined]), setPending(offer.key))
                                }
                              />
                            </div>
                          ),
                        },
                        {
                          label: t("rework.spaceModels.effective"),
                          size: "9rem",
                          cellRenderer: (offer: RuntimeModelOffer) => (
                            <span>
                              {t(
                                `rework.spaceModels.${!offer.permitted ? "denied" : !offer.candidate ? "unavailable" : "allowed"}`,
                              )}
                            </span>
                          ),
                        },
                        {
                          label: t("rework.spaceModels.reasoning"),
                          size: "12rem",
                          cellRenderer: (offer: RuntimeModelOffer) => (
                            <div className={styles.modelControl}>
                              <Switch
                                size="small"
                                checked={includes(data.models.reasoning_default_on, offer.key)}
                                disabled={busy || !offer.candidate || offer.metadata?.reasoning !== true}
                                aria-label={t("rework.spaceModels.reasoningLabel", {
                                  model: offer.key.upstream_model_id,
                                })}
                                onChange={(event) =>
                                  void save({
                                    reasoning_default_on: event.target.checked
                                      ? [...reasoningDefaults, offer.key]
                                      : reasoningDefaults.filter((key) => !same(key, offer.key)),
                                  })
                                }
                              />
                              {offer.metadata?.reasoning !== true && (
                                <Tooltip content={t("rework.spaceModels.reasoningRestricted")}>
                                  <span tabIndex={0} className={styles.modelHint}>
                                    {t("rework.spaceModels.unavailable")}
                                  </span>
                                </Tooltip>
                              )}
                            </div>
                          ),
                        },
                      ]),
                  {
                    label: t("rework.spaceModels.default"),
                    size: "11rem",
                    cellRenderer: (offer) =>
                      same(defaultKey, offer.key) ? (
                        <DefaultLabel label={t("rework.teamSettings.routing.isDefault")} />
                      ) : (
                        <Button
                          color="primary"
                          variant="text"
                          size="small"
                          disabled={busy || !offer.selectable}
                          onClick={() => void save({ default: offer.key })}
                        >
                          {t("rework.teamSettings.routing.setDefault")}
                        </Button>
                      ),
                  },
                ]}
              />
            </div>
          )}
        </>
      )}
      <ConfirmationDialog
        open={pending !== null}
        title={t("rework.spaceModels.disableTitle")}
        confirmLabel={t("common.confirm")}
        cancelLabel={t("common.cancel")}
        criticalAction
        confirmDisabled={busy || agents.isFetching || agents.isError || !agents.currentData}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (!pending || !data || agents.isFetching || agents.isError || !agents.currentData) return;
          void save({
            disabled: [...data.policy.disabled, pending],
            reasoning_default_on: reasoningDefaults.filter((key) => !same(key, pending)),
          });
          setPending(null);
        }}
        details={
          <>
            <p>{t("rework.spaceModels.effects")}</p>
            {agents.isError ? (
              <p role="alert">{t("rework.manager.unavailable")}</p>
            ) : !agents.currentData ? (
              <p role="status">{t("common.loading")}</p>
            ) : (
              <>
                <p>{t("rework.spaceModels.affected")}</p>
                <div className={styles.actions}>
                  <Button
                    color="primary"
                    variant="text"
                    size="small"
                    disabled={cursors.length < 2}
                    onClick={() => setCursors((values) => values.slice(0, -1))}
                  >
                    {t("dataTable.pagination.prev")}
                  </Button>
                  <Button
                    color="primary"
                    variant="text"
                    size="small"
                    disabled={!agents.currentData.next_cursor}
                    onClick={() => setCursors((values) => [...values, agents.currentData?.next_cursor ?? undefined])}
                  >
                    {t("dataTable.pagination.next")}
                  </Button>
                </div>
                {affected.length ? (
                  <ul>
                    {affected.map((agent) => (
                      <li key={agent.agent_instance_id}>{agent.display_name}</li>
                    ))}
                  </ul>
                ) : (
                  <p>{t("rework.spaceModels.noAgents")}</p>
                )}
              </>
            )}
          </>
        }
      />
    </div>
  );
}
