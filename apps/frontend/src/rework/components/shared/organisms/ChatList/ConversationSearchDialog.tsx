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

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties";
import { conversationHref } from "@core/hooks/useBackgroundTurnNotifications";
import {
  type ConversationSearchCursor,
  type ConversationSearchResponse,
  type ManagedAgentInstanceSummary,
  useSearchConversationsMutation,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ConversationSearchDialog.module.css";

const MAX_QUERY_LENGTH = 200;
const SEARCH_DEBOUNCE_MS = 350;
const MAX_INITIAL_PAGES = 4;
const MAX_CONTINUATION_PAGES = 8;
const CONTINUATION_BUDGET_MS = 4000;
const RESULTS_PER_GROUP = 5;
const label = "rework.sidebar.chatList.search";

interface ConversationSearchDialogProps {
  teamId: string;
  agentsById: ReadonlyMap<string, ManagedAgentInstanceSummary>;
  onClose: () => void;
}

export function ConversationSearchDialog({ teamId, agentsById, onClose }: ConversationSearchDialogProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState("");
  const firstResult = useRef<HTMLAnchorElement>(null);
  const query = input.trim();

  return (
    <Dialog
      open
      title={t(`${label}.title`)}
      cancelLabel={t("common.close")}
      confirmLabel=""
      hideConfirm
      onConfirm={onClose}
      onCancel={onClose}
      maxWidth={736}
      dividers
      dense
      scrollMode="children"
    >
      <div className={styles.searchField}>
        <Icon type="search" />
        <input
          type="search"
          aria-label={t(`${label}.field`)}
          placeholder={t(`${label}.placeholder`)}
          maxLength={MAX_QUERY_LENGTH * 2}
          value={input}
          onChange={(event) => setInput([...event.target.value].slice(0, MAX_QUERY_LENGTH).join(""))}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && !event.nativeEvent.isComposing && firstResult.current) {
              event.preventDefault();
              firstResult.current.focus();
            }
          }}
        />
      </div>
      {[...query].length >= 2 ? (
        <SearchResults
          key={query}
          teamId={teamId}
          agentsById={agentsById}
          query={query}
          firstResult={firstResult}
          onClose={onClose}
        />
      ) : (
        <p className={styles.status}>{t(`${label}.hint`)}</p>
      )}
    </Dialog>
  );
}

interface SearchResultsProps extends ConversationSearchDialogProps {
  query: string;
  firstResult: RefObject<HTMLAnchorElement | null>;
}

function SearchResults({ teamId, agentsById, query, firstResult, onClose }: SearchResultsProps) {
  const { t, i18n } = useTranslation();
  const { agentsNicknameSingular, agentIconName } = useFrontendProperties();
  const [search] = useSearchConversationsMutation({ selectFromResult: () => ({}) });
  const active = useRef<ReturnType<typeof search> | null>(null);
  const [page, setPage] = useState<ConversationSearchResponse>();
  const [visibleCount, setVisibleCount] = useState(RESULTS_PER_GROUP);
  const [countBeforePagination, setCountBeforePagination] = useState<number>();
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState<{ before?: ConversationSearchCursor; targetCount: number }>();

  const load = useCallback(
    async (before?: ConversationSearchCursor, targetCount = RESULTS_PER_GROUP, loadedCount = 0) => {
      if (active.current) return;
      setFailure(undefined);
      setBusy(true);
      const maxPages = before ? MAX_CONTINUATION_PAGES : MAX_INITIAL_PAGES;
      const deadline = before ? performance.now() + CONTINUATION_BUDGET_MS : Infinity;
      let cursor = before;
      let request: ReturnType<typeof search> | null = null;
      let batch: ConversationSearchResponse | undefined;
      try {
        for (let scanned = 0; scanned < maxPages; scanned += 1) {
          request = search({ teamId, conversationSearchRequest: { query, before: cursor } });
          active.current = request;
          const response = await request.unwrap();
          if (active.current !== request) return;
          batch = { ...response, results: [...(batch?.results ?? []), ...response.results] };
          if (
            loadedCount + batch.results.length >= targetCount ||
            !response.next_page ||
            response.history_unavailable ||
            performance.now() >= deadline
          ) {
            break;
          }
          cursor = response.next_page;
        }
      } catch {
        if (active.current === request) setFailure({ before: cursor, targetCount });
      } finally {
        if (active.current === request) {
          active.current = null;
          const completed = batch;
          if (completed) {
            setPage((previous) =>
              before && previous
                ? {
                    ...completed,
                    results: [...previous.results, ...completed.results],
                    history_unavailable: previous.history_unavailable || completed.history_unavailable,
                  }
                : completed,
            );
          }
          setVisibleCount(targetCount);
          setBusy(false);
        }
      }
    },
    [teamId, query, search],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      active.current?.abort();
      active.current = null;
    };
  }, [load]);

  const next = page?.next_page ?? undefined;
  const results = page?.results ?? [];
  const visibleResults = results.slice(0, visibleCount);
  const hasBufferedResults = results.length > visibleCount;
  const canContinue = !failure && (hasBufferedResults || next != null);
  const atEnd = page != null && !page.history_unavailable && !canContinue && !failure;
  const total =
    atEnd && results.every((result) => result.matching_messages != null)
      ? results.reduce((sum, result) => sum + (result.matching_messages ?? 0), 0)
      : null;
  const excerptMatch = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "giu");
  const dates = new Intl.DateTimeFormat(i18n.resolvedLanguage ?? i18n.language, {
    dateStyle: "short",
    timeStyle: "short",
  });
  const issue = failure ? t(`${label}.error`) : page?.history_unavailable ? t(`${label}.partial`) : null;
  const count = visibleResults.length;
  const countStatus = count
    ? total !== null
      ? t(`${label}.messageCount`, { count: total })
      : t(`${label}.matchCount`, { count })
    : null;
  const hasPaginated = countBeforePagination !== undefined;
  const added = count - (countBeforePagination ?? count);
  const searchStatus = hasPaginated
    ? countStatus
    : busy
      ? t(`${label}.loading`)
      : (issue ?? countStatus ?? t(next ? `${label}.noPageMatches` : `${label}.noMatches`));
  const paginationStatus = hasPaginated
    ? busy
      ? t(`${label}.loadingMore`)
      : (issue ?? (added > 0 ? t(`${label}.addedCount`, { count: added }) : next ? t(`${label}.noNewMatches`) : null))
    : null;
  const endStatus =
    !busy && atEnd && (count > 0 || hasPaginated) ? t(count ? `${label}.end` : `${label}.noMatches`) : null;

  function showNextGroup() {
    const targetCount = count + RESULTS_PER_GROUP;
    setCountBeforePagination(count);
    if (next && results.length < targetCount) {
      if (hasBufferedResults) setVisibleCount(results.length);
      void load(next, targetCount, results.length);
    } else {
      setVisibleCount(targetCount);
    }
  }

  return (
    <div className={styles.results}>
      <div role={hasPaginated ? undefined : "status"} className={searchStatus ? styles.status : undefined}>
        {searchStatus}
      </div>
      {visibleResults.length > 0 && (
        <ul className={styles.list} aria-label={t(`${label}.results`)}>
          {visibleResults.map((result, index) => {
            const agent = agentsById.get(result.agent_instance_id);
            const agentName =
              agent?.display_name ??
              result.agent_display_name ??
              t("rework.sidebar.chatList.unknownAgent", { agentsNicknameSingular });
            const agentIcon = resolveAgentIcon(agent ?? { display_name: agentName, role: "" }, agentIconName);
            return (
              <li key={result.session_id}>
                <Link
                  ref={index === 0 ? firstResult : undefined}
                  className={styles.result}
                  to={conversationHref(teamId, result.agent_instance_id, result.session_id, result.message_rank)}
                  onClick={onClose}
                >
                  <span className={styles.resultIcon}>
                    <Icon type={agentIcon} />
                  </span>
                  <span className={styles.resultText}>
                    <span className={styles.resultHeading}>
                      <span className={styles.title}>
                        <strong>{agentName}</strong>
                        <span className={styles.separator}>
                          <Icon type="chevron_right" />
                        </span>
                        <span>{result.title || t(`${label}.untitled`)}</span>
                      </span>
                      {result.message_timestamp && (
                        <time className={styles.messageDate} dateTime={result.message_timestamp}>
                          {dates.format(new Date(result.message_timestamp))}
                        </time>
                      )}
                    </span>
                    <span className={styles.excerpt}>
                      <span className={styles.author}>{t(`${label}.author.${result.role}`)} </span>
                      {result.excerpt.split(excerptMatch).map((text, part) =>
                        part % 2 ? (
                          <strong className={styles.excerptMatch} key={part}>
                            {text}
                          </strong>
                        ) : (
                          text
                        ),
                      )}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <div role="status" className={paginationStatus || endStatus ? styles.status : undefined}>
        {paginationStatus && <div>{paginationStatus}</div>}
        {endStatus && <div>{endStatus}</div>}
      </div>
      {(failure || page?.history_unavailable || canContinue) && (
        <div className={styles.actions}>
          {(failure || page?.history_unavailable) && (
            <Button
              type="button"
              variant="text"
              color="primary"
              size="small"
              disabled={busy}
              onClick={() => {
                if (!failure?.before) setCountBeforePagination(undefined);
                void load(failure?.before, failure?.targetCount ?? visibleCount, failure?.before ? results.length : 0);
              }}
            >
              {t(`${label}.retry`)}
            </Button>
          )}
          {canContinue && (
            <Button type="button" variant="text" color="primary" size="small" disabled={busy} onClick={showNextGroup}>
              {t(hasBufferedResults ? `${label}.more` : `${label}.continue`)}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
