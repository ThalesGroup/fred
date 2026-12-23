// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import InheritedResourceBadge from "@shared/molecules/InheritedResourceBadge/InheritedResourceBadge";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import ResourceSourceLink from "@shared/molecules/ResourceSourceLink/ResourceSourceLink";
import { useWikiPagesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useWikiSearchQuery } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { MySpace, WikiPageSummary } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { findRulesPage, RULES_PAGE_SLUG } from "@rework/features/teamWiki/wikiTree";
import { useWikiTreeState, type WikiTreeStorage } from "@rework/features/teamWiki/useWikiTreeState";
import { WikiTree } from "./WikiTree";
import styles from "./TeamWikiPage.module.css";

interface Props {
  source: MySpace;
  treeStorage: WikiTreeStorage;
  local: boolean;
  activeSlug?: string;
  search: string;
  canEdit: boolean;
  onSelect: (slug: string) => void;
  onAddChild: (parent: WikiPageSummary) => void;
}

/** Each published tree keeps its own identity, expansion state and source checks. */
export function WikiSourceTree({
  source,
  treeStorage,
  local,
  activeSlug,
  search,
  canEdit,
  onSelect,
  onAddChild,
}: Props) {
  const { t } = useTranslation();
  const query = useWikiPagesQuery({ spaceId: source.id }, { refetchOnMountOrArgChange: true });
  const pages = useMemo(
    () => (query.isError ? [] : (query.currentData?.pages ?? [])),
    [query.currentData, query.isError],
  );
  const state = useWikiTreeState(treeStorage, source.id, pages);
  const rules = findRulesPage(pages);
  return (
    <section aria-label={source.name}>
      <div className={styles.sourceHeading}>
        {local ? <span title={source.name}>{source.name}</span> : <InheritedResourceBadge source={source} />}
        {!local && <ResourceSourceLink source={source} page="wiki" />}
      </div>
      {search ? (
        <WikiSourceSearch key={search} sourceId={source.id} search={search} onSelect={onSelect} />
      ) : query.isError ? (
        <p role="alert">{t("rework.wiki.notFound")}</p>
      ) : query.isLoading ? (
        <Spinner />
      ) : (
        <WikiTree
          pages={pages}
          rulesPage={
            rules ??
            (local
              ? {
                  page_id: "",
                  slug: RULES_PAGE_SLUG,
                  title: "Rules",
                  kind: "rules",
                  position: 0,
                  updated_at: "",
                  updated_by: "",
                }
              : null)
          }
          activeSlug={activeSlug ?? null}
          expanded={state.expanded}
          onToggle={state.toggle}
          onExpand={(pageId) => state.expand([pageId])}
          onSelect={onSelect}
          onSelectRules={() => onSelect(RULES_PAGE_SLUG)}
          canEdit={canEdit}
          onAddChild={onAddChild}
          tourAnchors={local}
        />
      )}
    </section>
  );
}

function WikiSourceSearch({
  sourceId,
  search,
  onSelect,
}: {
  sourceId: string;
  search: string;
  onSelect: (slug: string) => void;
}) {
  const { t } = useTranslation();
  const [offsets, setOffsets] = useState([0]);
  const query = useWikiSearchQuery({ spaceId: sourceId, q: search, limit: 50, offset: offsets[offsets.length - 1] });
  const results = query.isError ? undefined : query.currentData;
  if (query.isError) return <p role="alert">{t("rework.wiki.notFound")}</p>;
  if (!results) return <Spinner />;
  return (
    <>
      {results.hits.map((hit) => (
        <Button
          key={hit.page_id}
          variant="text"
          color="primary"
          size="small"
          onClick={() => onSelect(hit.slug)}
          title={`${hit.title}
${hit.excerpt}`}
        >
          {hit.title}
        </Button>
      ))}
      {!results.hits.length && <p>{t("rework.resources.empty.search")}</p>}
      {offsets.length > 1 && (
        <Button variant="text" color="primary" size="small" onClick={() => setOffsets((values) => values.slice(0, -1))}>
          {t("rework.resources.action.back")}
        </Button>
      )}
      {results.next_offset != null && (
        <Button
          variant="text"
          color="primary"
          size="small"
          onClick={() => setOffsets((values) => [...values, results.next_offset!])}
        >
          {t("rework.resourceScope.more")}
        </Button>
      )}
      {results.truncated && <p>{t("rework.resourceScope.refine")}</p>}
    </>
  );
}
