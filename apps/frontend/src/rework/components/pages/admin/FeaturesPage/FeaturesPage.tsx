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

// Organization resource catalogs share availability; technical settings stay with each resource.

import IconButton from "@shared/atoms/IconButton/IconButton";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup.tsx";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import { EntityIdentity } from "@shared/molecules/EntityIdentity/EntityIdentity.tsx";
import Switch from "@shared/atoms/Switch/Switch.tsx";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip.tsx";
import DataTable, { type DataTableColumn } from "@shared/molecules/DataTable/LocalizedDataTable.tsx";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState.tsx";
import PageHeader from "@shared/molecules/PageHeader/PageHeader.tsx";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { toIconType } from "@shared/utils/Type.ts";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { skipToken } from "@reduxjs/toolkit/query";
import {
  useOrganizationAgentsQuery,
  useOrganizationCapabilitiesQuery,
  useSetOrganizationCapabilityAutoAddMutation,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  AffectedAgentInstance,
  AgentEnablement,
  CapabilityInventoryOffer,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./FeaturesPage.module.css";
import { applicationLocaleText } from "@rework/features/applications/applicationI18n";
import { OrganizationCapabilities } from "./OrganizationCapabilities";
import { CapabilityPlatformDrawer } from "./CapabilityPlatformDrawer";
import { platformPanelFor } from "../../../../features/capabilities/platformPanelRegistry";
import McpConnectionsPage from "../McpConnectionsPage/McpConnectionsPage";
import OrganizationApplications from "./OrganizationApplications";
import OrganizationKnowledgeBases from "./OrganizationKnowledgeBases";
import { OrganizationModels } from "./OrganizationModels";
import { SuspendedInstancesDrawer } from "./SuspendedInstancesDrawer.tsx";
import { normalizeApiError } from "../../../../core/errors/normalizeApiError";
import { ResourceAvailability } from "./ResourceAvailability";

// Tabs: "tool" lists pod capability offers, "agent" agent templates, "model" the organization models;
// Applications share organization governance; Knowledge Bases use their organization registry.
type CapabilityKind = "tool" | "agent" | "model" | "mcp" | "app" | "knowledge_base";
const CORE_KIND_FILTERS: CapabilityKind[] = ["tool", "agent", "model", "mcp", "knowledge_base", "app"];

// A pod offer is identified by its source and capability.
type CatalogRow = AgentEnablement | CapabilityInventoryOffer;
const isOffer = (row: CatalogRow): row is CapabilityInventoryOffer => "descriptor" in row;
const offerKey = (offer: CapabilityInventoryOffer) => `${offer.source_id}/${offer.capability_id}`;

export default function FeaturesPage({ organizationId }: { organizationId: string }) {
  const [kindFilter, setKindFilter] = useState<CapabilityKind>("agent");
  const kindFilters = CORE_KIND_FILTERS;
  const activeKindFilter = kindFilter;
  const discoveringAgents = activeKindFilter === "agent";
  const discoveringModels = activeKindFilter === "model";
  const discoveringCapabilities = activeKindFilter === "tool";
  // Models and capabilities render their own organization panel below the tabs.
  const organizationPanel =
    discoveringModels ||
    discoveringCapabilities ||
    activeKindFilter === "mcp" ||
    activeKindFilter === "app" ||
    activeKindFilter === "knowledge_base";
  const discovery = useOrganizationAgentsQuery(discoveringAgents ? { organizationId } : skipToken, {
    refetchOnMountOrArgChange: true,
  });
  const { t, i18n } = useTranslation();
  const { showSuccess, showError } = useToast();

  const { isLoading, isError } = organizationPanel ? { isLoading: false, isError: false } : discovery;
  const autoAddInFlight = useRef(false);
  const [setAutoAdd, autoAddMutation] = useSetOrganizationCapabilityAutoAddMutation();
  const [platformOffer, setPlatformOffer] = useState<CapabilityInventoryOffer | null>(null);
  const [suspendedKey, setSuspendedKey] = useState<string | null>(null);
  useEffect(() => {
    setSuspendedKey(null);
    setPlatformOffer(null);
  }, [organizationId, kindFilter]);
  // Served from the cache OrganizationCapabilities already holds, so the drawer follows refetches.
  const { data: offerPods } = useOrganizationCapabilitiesQuery(
    discoveringCapabilities && suspendedKey ? { organizationId } : skipToken,
  );
  const suspendedOffer =
    offerPods?.flatMap((pod) => pod.capabilities).find((offer) => offerKey(offer) === suspendedKey) ?? null;
  // A personal space is named by its owner, never by its stored identifier.
  const spaceLabel = (instance: AffectedAgentInstance) =>
    instance.space_kind === "personal"
      ? [t("rework.sidebar.team.userTeam"), instance.owner_name].filter(Boolean).join(" - ")
      : instance.space_name;
  const offerName = (offer: CapabilityInventoryOffer) =>
    applicationLocaleText(offer.descriptor.name_by_lang ?? {}, i18n.language) ||
    t(offer.descriptor.name, { defaultValue: offer.descriptor.name });
  const saveAutoAdd = async (offer: CapabilityInventoryOffer) => {
    if (autoAddInFlight.current) return;
    autoAddInFlight.current = true;
    try {
      await setAutoAdd({
        organizationId,
        sourceId: offer.source_id,
        capabilityId: offer.capability_id,
        setCapabilityAutoAdd: { auto_add: !offer.auto_add },
      }).unwrap();
      showSuccess({ summary: t("rework.admin.capabilities.autoAdd.updated") });
    } catch (error) {
      showError({
        summary: t("rework.admin.capabilities.defaultToggleError"),
        detail: normalizeApiError(error).detail,
      });
    } finally {
      autoAddInFlight.current = false;
    }
  };
  const availability = (row: CatalogRow) => (
    <ResourceAvailability
      organizationId={organizationId}
      target={
        isOffer(row)
          ? { kind: "capability", source_id: row.source_id, resource_id: row.capability_id }
          : { kind: "agent", source_id: row.runtime_id, resource_id: row.source_id }
      }
      name={isOffer(row) ? offerName(row) : t(row.name, { defaultValue: row.name })}
      canEnable={!isOffer(row) || row.advertised}
    />
  );

  const healthCell = (suspended: number, onOpen: () => void) => (
    <div className={styles.centered}>
      {suspended > 0 ? (
        // A button, not a span, so it is keyboard-reachable and announced as actionable.
        <button
          type="button"
          className={styles.healthWarnButton}
          onClick={onOpen}
          aria-label={t("rework.admin.capabilities.health.suspendedAction", { count: suspended })}
        >
          <Icon category="outlined" type="warning" />
          {t("rework.admin.capabilities.health.suspended", { count: suspended })}
        </button>
      ) : (
        <span className={styles.healthNeutral}>{t("rework.admin.capabilities.health.healthy")}</span>
      )}
    </div>
  );

  const agents = discovery.isError ? [] : (discovery.currentData ?? []);
  const discoveryColumns: DataTableColumn<AgentEnablement>[] = [
    {
      label: t("rework.admin.capabilities.col.capability"),
      size: "3fr",
      cellRenderer: (agent) => (
        <EntityIdentity
          name={t(agent.name, { defaultValue: agent.name })}
          icon={toIconType(agent.icon, "tune")}
          sourceId={agent.source_id}
          runtimeId={agent.runtime_id}
          version={agent.public_version}
        />
      ),
    },
    { label: t("rework.admin.capabilities.availability.title"), size: "2fr", cellRenderer: availability },
  ];
  const offerColumns: DataTableColumn<CapabilityInventoryOffer>[] = [
    {
      label: t("rework.admin.capabilities.col.capability"),
      size: "3fr",
      cellRenderer: (offer) => (
        <EntityIdentity
          name={offerName(offer)}
          icon={toIconType(offer.descriptor.icon, "tune")}
          sourceId={offer.capability_id}
          runtimeId={offer.runtime_id ?? undefined}
          version={offer.descriptor.public_version}
          dimmed={!offer.advertised}
        />
      ),
    },
    { label: t("rework.admin.capabilities.availability.title"), size: "2fr", cellRenderer: availability },
    {
      label: t("rework.admin.capabilities.col.health"),
      size: "1fr",
      cellRenderer: (offer) => healthCell(offer.unusable_instances.length, () => setSuspendedKey(offerKey(offer))),
    },
  ];
  if (activeKindFilter === "tool") {
    offerColumns.splice(2, 0, {
      label: t("rework.admin.capabilities.autoAdd.label"),
      size: "1fr",
      cellRenderer: (offer) => (
        <div className={styles.centered}>
          <Tooltip text={t("rework.admin.capabilities.autoAdd.hint")}>
            <Switch
              size="small"
              checked={offer.auto_add}
              disabled={
                !offer.auto_add &&
                (!offer.default_on || !offer.advertised || !offer.descriptor.supports_default_activation)
              }
              aria-disabled={autoAddMutation.isLoading}
              onChange={() => void saveAutoAdd(offer)}
              aria-label={t("rework.admin.capabilities.autoAdd.label")}
            />
          </Tooltip>
        </div>
      ),
    });
    offerColumns.push({
      label: t("rework.admin.capabilities.col.settings"),
      size: "5rem",
      cellRenderer: (offer) => (
        <div className={styles.centered}>
          {platformPanelFor(offer.capability_id) && (
            <Tooltip text={t("rework.admin.capabilities.platformSettings")}>
              <IconButton
                variant="icon"
                size="medium"
                icon={{ category: "outlined", type: "settings" }}
                aria-label={t("rework.admin.capabilities.platformSettings")}
                disabled={!offer.advertised}
                onClick={() => setPlatformOffer(offer)}
              />
            </Tooltip>
          )}
        </div>
      ),
    });
  }
  const rowCount = agents.length;
  const suspendedDrawer = suspendedOffer
    ? {
        name: offerName(suspendedOffer),
        instances: suspendedOffer.unusable_instances.map((instance) => ({
          spaceId: instance.space_id,
          spaceName: spaceLabel(instance),
          displayName: instance.display_name,
        })),
      }
    : null;

  return (
    <div className={styles.page} data-shell-scroll="contained">
      <CapabilityPlatformDrawer
        organizationId={organizationId}
        runtimeId={platformOffer?.runtime_id ?? undefined}
        capability={
          platformOffer
            ? {
                id: platformOffer.capability_id,
                name: offerName(platformOffer),
                route_base_url: platformOffer.route_base_url,
              }
            : null
        }
        onClose={() => setPlatformOffer(null)}
      />
      <PageHeader
        title={t("rework.admin.capabilities.title")}
        subtitle={t("rework.admin.capabilities.subtitle")}
        tabs={
          <ButtonGroup
            size="small"
            color="secondary"
            variant="radio"
            aria-label={t("rework.admin.capabilities.kindFilter.aria")}
            selectedIndex={kindFilters.indexOf(activeKindFilter)}
            onSelectedIndexChange={(index) => setKindFilter(kindFilters[index])}
            items={kindFilters.map((kind) => ({
              label: t(`rework.admin.capabilities.kindFilter.${kind}`),
            }))}
          />
        }
      />

      {activeKindFilter === "knowledge_base" && (
        <OrganizationKnowledgeBases key={organizationId} organizationId={organizationId} />
      )}
      {activeKindFilter === "mcp" && <McpConnectionsPage spaceId={organizationId} />}
      {discoveringModels && <OrganizationModels key={organizationId} organizationId={organizationId} />}
      {activeKindFilter === "app" && <OrganizationApplications key={organizationId} organizationId={organizationId} />}
      {discoveringCapabilities && (
        <OrganizationCapabilities
          key={organizationId}
          organizationId={organizationId}
          capabilityColumns={offerColumns}
        />
      )}

      {isLoading && <p className={styles.status}>{t("rework.admin.capabilities.loading")}</p>}
      {isError && <p className={styles.statusError}>{t("rework.admin.capabilities.loadError")}</p>}

      {!organizationPanel && !isLoading && !isError && rowCount === 0 && (
        <PageEmptyState
          icon="tune"
          message={t(
            activeKindFilter === "agent"
              ? "rework.admin.capabilities.emptyAgents"
              : "rework.admin.capabilities.emptyKnowledgeBases",
          )}
        />
      )}

      {!organizationPanel && !isLoading && !isError && rowCount > 0 && (
        <DataTable columns={discoveryColumns} data={agents} size="medium" />
      )}

      <SuspendedInstancesDrawer
        title={
          suspendedDrawer ? t("rework.admin.capabilities.suspendedDrawer.title", { name: suspendedDrawer.name }) : ""
        }
        instances={suspendedDrawer?.instances ?? []}
        open={suspendedDrawer !== null}
        onClose={() => setSuspendedKey(null)}
      />
    </div>
  );
}
