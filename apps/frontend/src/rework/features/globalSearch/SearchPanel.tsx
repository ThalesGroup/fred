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

import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import Button from "@shared/atoms/Button/Button";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import TeamInitials from "@shared/atoms/TeamInitials/TeamInitials.tsx";
import { resolveAgentIcon } from "@shared/utils/agentIcon.ts";
import { useFrontendProperties } from "../../../hooks/useFrontendProperties.ts";
import { enhancedControlPlaneApi as api } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import MarketplaceDetailDialog from "@components/pages/marketplace/MarketplaceDetailDialog";
import PromptViewDialog from "@components/pages/PromptsPage/PromptViewDialog/PromptViewDialog.tsx";
import { filterHomeSearch, flattenResults, type SearchHit, totalResultCount } from "./homeSearchIndex.ts";
import { useHomeSearchIndex } from "./useHomeSearchIndex.ts";
import styles from "./SearchPanel.module.scss";

type PromptDialogState = { spaceId: string; promptId: string; spaceName: string; marketplaceSpaceId?: string };

/**
 * The global search body — one field over agents, teams and prompts. There is
 * no global search endpoint, so `useHomeSearchIndex` aggregates per space (on
 * mount, the dialog only mounts it when opened) and the pure `filterHomeSearch`
 * ranks/caps the matches. Selecting a result: agent → new conversation, team →
 * its page, prompt → the read-only view dialog (rendered here so a prompt opens
 * without leaving the current page). Escape belongs to the surrounding dialog.
 */
export default function SearchPanel({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { agentIconName } = useFrontendProperties();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [promptDialog, setPromptDialog] = useState<PromptDialogState | null>(null);

  const sources = useHomeSearchIndex(true);
  // Observe the dialog's existing request; a refusal must also clear the search preview.
  const { error: promptError } = api.endpoints.getPrompt.useQueryState(
    { spaceId: promptDialog?.spaceId ?? "", promptId: promptDialog?.promptId ?? "" },
    { skip: !promptDialog || !!promptDialog.marketplaceSpaceId },
  );
  const { error: marketplaceError } = api.endpoints.marketplaceEntry.useQueryState(
    { marketplaceSpaceId: promptDialog?.marketplaceSpaceId ?? "", entryId: promptDialog?.promptId ?? "" },
    { skip: !promptDialog?.marketplaceSpaceId },
  );
  const { retry } = sources;
  useEffect(() => {
    if (
      [promptError, marketplaceError].some(
        (error) => error && "status" in error && (error.status === 403 || error.status === 404),
      )
    )
      retry();
  }, [promptError, marketplaceError, retry]);
  useEffect(() => {
    setPromptDialog(null);
  }, [sources.scope]);
  const results = useMemo(() => filterHomeSearch(sources, query), [sources, query]);
  const flat = useMemo(() => flattenResults(results), [results]);
  const count = totalResultCount(results);
  const showResults = query.trim() !== "";

  // Top hit pre-selected so Enter fires it (focus stays in the input — only the
  // visual highlight moves).
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const activate = (hit: SearchHit) => {
    if (hit.kind === "prompt") {
      setPromptDialog({
        spaceId: hit.spaceId,
        promptId: hit.id,
        spaceName: hit.spaceName,
        marketplaceSpaceId: hit.marketplaceSpaceId,
      });
      return;
    }
    navigate(hit.kind === "agent" ? `/team/${hit.teamId}/managed-chat/${hit.id}` : `/team/${hit.id}`);
    onNavigate?.();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flat.length) setActiveIndex((i) => (i + 1) % flat.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flat.length) setActiveIndex((i) => (i - 1 + flat.length) % flat.length);
    } else if (event.key === "Enter") {
      const hit = flat[activeIndex];
      if (hit) {
        event.preventDefault();
        activate(hit);
      }
    }
  };

  // Teams show their real avatar (custom image, else coloured initials) rather
  // than a generic icon; agents and prompts keep the tinted icon tile.
  const rowVisual = (hit: SearchHit) => {
    if (hit.kind === "team") {
      return hit.avatarImageUrl ? (
        <img className={styles.rowAvatar} src={hit.avatarImageUrl} alt="" width={32} height={32} decoding="async" />
      ) : (
        <TeamInitials className={styles.rowAvatar} name={hit.name} size="small" shape="square" />
      );
    }
    return (
      <span className={styles.rowIcon}>
        <Icon
          category="outlined"
          type={hit.kind === "agent" ? resolveAgentIcon(hit.instance, agentIconName) : "description"}
        />
      </span>
    );
  };

  const sublabelFor = (hit: SearchHit): string | undefined => {
    if (hit.kind === "agent") return hit.teamName;
    if (hit.kind === "prompt") return hit.spaceName;
    return undefined;
  };

  // Flat index of a hit within the rendered order — drives the active-row style.
  let renderIndex = -1;
  const renderRow = (hit: SearchHit) => {
    renderIndex += 1;
    const index = renderIndex;
    const isActive = index === activeIndex;
    const sublabel = sublabelFor(hit);
    return (
      <button
        key={`${hit.kind}:${hit.id}`}
        type="button"
        role="option"
        aria-selected={isActive}
        data-active={isActive}
        className={styles.row}
        // Keep focus in the input so typing continues uninterrupted.
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={() => setActiveIndex(index)}
        onClick={() => activate(hit)}
      >
        {rowVisual(hit)}
        <span className={styles.rowText}>
          <span className={styles.rowLabel}>{hit.name}</span>
          {sublabel && <span className={styles.rowSublabel}>{sublabel}</span>}
        </span>
      </button>
    );
  };

  const group = (titleKey: string, hits: SearchHit[]) =>
    hits.length > 0 && (
      <div className={styles.group} role="group" aria-label={t(titleKey)}>
        <span className={styles.groupTitle}>{t(titleKey)}</span>
        {hits.map(renderRow)}
      </div>
    );

  return (
    <div className={styles.panel}>
      <div className={styles.field}>
        <span className={styles.searchIcon}>
          <Icon category="outlined" type="search" />
        </span>
        <input
          className={styles.input}
          type="text"
          role="combobox"
          aria-expanded={showResults}
          aria-controls="global-search-listbox"
          autoComplete="off"
          aria-label={t("rework.home.search.placeholder")}
          placeholder={t("rework.home.search.placeholder")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>

      {showResults && (
        <div id="global-search-listbox" role="listbox" className={styles.results}>
          {sources.isError ? (
            <ServiceNotice
              icon="cloud_off"
              title={t("rework.weaverPrompts.catalogError")}
              action={
                <Button color="primary" variant="text" size="small" onClick={sources.retry}>
                  {t("rework.weaverPrompts.retry")}
                </Button>
              }
            />
          ) : sources.isLoading ? (
            <Spinner size={20} />
          ) : count === 0 ? (
            <span className={styles.empty}>{t("rework.home.search.empty")}</span>
          ) : (
            <>
              {group("rework.home.search.groups.agents", results.agents)}
              {group("rework.home.search.groups.teams", results.teams)}
              {group("rework.home.search.groups.prompts", results.prompts)}
            </>
          )}
        </div>
      )}

      {promptDialog?.marketplaceSpaceId && (
        <MarketplaceDetailDialog
          marketplaceSpaceId={promptDialog.marketplaceSpaceId}
          entryId={promptDialog.promptId}
          onClose={() => setPromptDialog(null)}
        />
      )}
      <PromptViewDialog
        open={!!promptDialog && !promptDialog.marketplaceSpaceId}
        onClose={() => setPromptDialog(null)}
        spaceId={promptDialog?.spaceId}
        promptId={promptDialog?.promptId}
        chipLabel={promptDialog?.spaceName}
      />
    </div>
  );
}
