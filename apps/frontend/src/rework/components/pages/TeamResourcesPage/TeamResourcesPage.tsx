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

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { resourceScope } from "@core/utils/resourceScope";
import ResourceSourceLink from "@shared/molecules/ResourceSourceLink/ResourceSourceLink";
import Button from "@shared/atoms/Button/Button";
import InheritedResourceBadge from "@shared/molecules/InheritedResourceBadge/InheritedResourceBadge";
import SearchInput from "@shared/molecules/SearchInput/SearchInput";
import { DocumentSourceSearch } from "./DocumentSourceSearch";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice.tsx";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip.tsx";
import { Spinner } from "@shared/atoms/Spinner/Spinner.tsx";
import ProgressBar from "@shared/atoms/ProgressBar/ProgressBar.tsx";
import { getQueryUiState } from "@core/utils/queryUiState.ts";
import { KeyCloakService } from "../../../../security/KeycloakService.ts";
import { managerTypeStats } from "../../../features/imports/managerDocuments";
import { useMySpacesQuery, useSummaryQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { formatBytes } from "@shared/utils/formatBytes.ts";
import DocumentWorkspace from "./DocumentWorkspace/DocumentWorkspace.tsx";
import ResourceStatsCards from "./ResourceStatsCards/ResourceStatsCards.tsx";
import { ImportPanel } from "@shared/organisms/ImportPanel/ImportPanel.tsx";
import styles from "./TeamResourcesPage.module.css";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

/** Document ingestion into the searchable corpus. Files live in a library
 * (folder/tag), so the root creates libraries rather than accepting uploads. */
export default function TeamResourcesPage() {
  const { teamId = "" } = useParams<{ teamId: string }>();
  return <ResourcesWorkspace key={`${KeyCloakService.GetUserId()}:${teamId}`} teamId={teamId} />;
}

function ResourcesWorkspace({ teamId }: { teamId: string }) {
  const { t } = useTranslation();
  const userId = KeyCloakService.GetUserId() ?? "";
  const memberships = useMySpacesQuery();
  const space = memberships.currentData?.find((candidate) => candidate.id === teamId);
  const sources = space ? resourceScope(space, memberships.currentData ?? []) : [];
  const [selected, setSelected] = useState({
    sourceId: teamId,
    folderId: undefined as string | undefined,
    generation: 0,
  });
  const active = sources.find((candidate) => candidate.id === selected.sourceId);
  const inherited = active?.id !== teamId;
  const [search, setSearch] = useState("");
  const spaceKind = space?.kind ?? "team";
  const isPersonalTeam = spaceKind === "personal";
  const fsTeamId = teamId;
  const [statsOpen, setStatsOpen] = useState(false);
  const corpusStats = useSummaryQuery({ id: teamId }, { refetchOnMountOrArgChange: true });
  const summary = corpusStats.isError ? undefined : corpusStats.currentData;

  // Folder availability follows manager; content services do not gate classification.
  const { isError, isLoading, isFetching, isUninitialized } = memberships;
  // Blocks on the first answer only. This gate returns the whole page to a
  // spinner, which unmounts DocumentWorkspace with it — and that workspace owns
  // the folder you are standing in, its loaded document pages and its resolved
  // folder sizes, none of which survive. Letting a background revalidation do
  // that turned one probe refetch into a full reload of the page.
  const managerState = getQueryUiState(
    { isLoading, isFetching, isUninitialized, isError },
    { keepPreviousWhileRefetching: true },
  );

  if (managerState === "loading") {
    return (
      <div className={styles.loadingState}>
        <Spinner size={20} />
        {t("rework.resources.loading")}
      </div>
    );
  }
  if (managerState === "error") {
    return (
      <ServiceNotice
        icon="cloud_off"
        title={t("rework.resources.empty.loadError")}
        description={t("rework.resources.empty.loadError")}
        centered
      />
    );
  }

  const hasQuota = summary !== undefined;

  return (
    <div className={styles.page} data-shell-scroll="contained" data-tour={TOUR_ANCHORS.resourcesPage}>
      <PageHeader
        title={t("rework.resources.pageTitle")}
        actions={
          <>
            <Tooltip text={t("rework.resources.stats.toggle")}>
              <IconButton
                color={statsOpen ? "secondary" : "on-surface-retreat"}
                variant={statsOpen ? "tonal" : "icon"}
                size="medium"
                icon={{ category: "outlined", type: "bar_chart", filled: statsOpen }}
                aria-expanded={statsOpen}
                aria-label={t("rework.resources.stats.toggle")}
                onClick={() => setStatsOpen((value) => !value)}
              />
            </Tooltip>
            {hasQuota && (
              <div className={styles.quota}>
                <div className={styles.quotaLabelRow}>
                  <span className={styles.quotaLabel}>{t("rework.resources.storageQuota")}</span>
                  <span className={styles.quotaValue}>
                    {formatBytes(summary!.used_bytes + summary!.reserved_bytes)} / {formatBytes(summary!.quota_bytes)}
                  </span>
                </div>
                <ProgressBar
                  theme="primary"
                  current={summary!.used_bytes + summary!.reserved_bytes}
                  max={summary!.quota_bytes}
                />
              </div>
            )}
          </>
        }
      />

      {statsOpen && (
        <ResourceStatsCards
          entries={managerTypeStats(summary)}
          isLoading={corpusStats.isLoading}
          isError={corpusStats.isError}
        />
      )}

      <div className={styles.sources}>
        <nav className={styles.sourceBranches} aria-label={t("rework.resources.pageTitle")}>
          {sources.map((source) => (
            <Button
              key={source.id}
              title={source.name}
              size="small"
              variant={active?.id === source.id ? "tonal" : "text"}
              color="primary"
              aria-pressed={active?.id === source.id}
              onClick={() => {
                setSelected({ sourceId: source.id, folderId: undefined, generation: selected.generation + 1 });
                setSearch("");
              }}
            >
              {source.name}
            </Button>
          ))}
        </nav>
        <SearchInput
          value={search}
          onChange={setSearch}
          maxLength={255}
          placeholder={t("rework.resourceScope.search")}
          ariaLabel={t("rework.resourceScope.search")}
          clearAriaLabel={t("rework.resources.search.clearAriaLabel")}
        />
        {inherited && active && (
          <>
            <InheritedResourceBadge source={active} />
            <ResourceSourceLink source={active} page="resources" />
          </>
        )}
      </div>
      {search.trim() && (
        <div className={styles.searchResults}>
          {sources.map((source) => (
            <DocumentSourceSearch
              key={`${source.id}:${search.trim()}`}
              source={source}
              local={source.id === teamId}
              search={search.trim()}
              onOpenFolder={(folderId) => {
                setSelected({
                  sourceId: source.id,
                  folderId: folderId ?? undefined,
                  generation: selected.generation + 1,
                });
                setSearch("");
              }}
            />
          ))}
        </div>
      )}
      <div className={styles.panel} style={search.trim() ? { display: "none" } : undefined}>
        <div className={styles.workspace}>
          {active && (
            <DocumentWorkspace
              key={`${userId}:${active.id}:${selected.generation}`}
              managerSpaceId={active.id}
              teamId={active.id}
              initialFolderId={selected.folderId}
              readOnly={inherited}
              importScopeId={fsTeamId}
              isPersonalTeam={isPersonalTeam}
              onDocumentsChanged={() => {
                if (!corpusStats.isUninitialized) void corpusStats.refetch();
              }}
            />
          )}
        </div>

        {/* A rail beside the documents card until it is opened, when it
            widens in place into the panel itself. */}
        {!inherited && <ImportPanel key={`${userId}:${teamId}`} teamId={fsTeamId} managerSpaceId={teamId} />}
      </div>
    </div>
  );
}
