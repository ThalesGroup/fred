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

import { type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties";
import { conversationHref } from "@core/hooks/useBackgroundTurnNotifications";
import {
  type ConversationSearchResponse,
  type ManagedAgentInstanceSummary,
  useSearchConversationsMutation,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ConversationSearchDialog.module.css";

const MAX_QUERY_LENGTH = 200;
const SEARCH_DEBOUNCE_MS = 350;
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
  const resultList = useRef<HTMLUListElement>(null);
  const nextFocusIndex = useRef<number | null>(null);
  const [page, setPage] = useState<ConversationSearchResponse>();
  const [visibleCount, setVisibleCount] = useState(RESULTS_PER_GROUP);
  const [lastRevealStart, setLastRevealStart] = useState<number>();
  const [failure, setFailure] = useState<"request" | "timeout">();
  const initial = page == null;
  const next = page?.next_page ?? undefined;
  const results = page?.results ?? [];
  const visibleResults = results.slice(0, visibleCount);
  const hasBufferedResults = results.length > visibleCount;
  const missing = (initial ? RESULTS_PER_GROUP : visibleCount + RESULTS_PER_GROUP) - results.length;
  const limit = Math.min(RESULTS_PER_GROUP, missing);
  const searching = !failure && limit > 0 && (initial || next != null || page.timed_out);

  useEffect(() => {
    if (!searching) return;
    let cancelled = false;
    let request: ReturnType<typeof search> | undefined;
    const timer = window.setTimeout(
      async () => {
        try {
          request = search({ teamId, conversationSearchRequest: { query, before: next, limit } });
          const response = await request.unwrap();
          if (cancelled) return;
          setPage((previous) =>
            previous
              ? {
                  ...response,
                  results: [...previous.results, ...response.results],
                  history_unavailable: previous.history_unavailable || response.history_unavailable,
                }
              : response,
          );
          if (response.timed_out) setFailure("timeout");
        } catch {
          if (!cancelled) setFailure("request");
        } finally {
          request = undefined;
        }
      },
      initial ? SEARCH_DEBOUNCE_MS : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      request?.abort();
    };
  }, [initial, limit, next, query, search, searching, teamId]);

  useEffect(() => {
    if (nextFocusIndex.current === null) return;
    resultList.current?.children.item(nextFocusIndex.current)?.querySelector("a")?.focus();
    nextFocusIndex.current = null;
  }, [visibleCount]);

  const canShowMore = !searching && hasBufferedResults;
  const atEnd = page != null && !next && !hasBufferedResults && !page.history_unavailable && !failure;
  const canRetry = failure || (page?.history_unavailable && !next);
  const total =
    atEnd && results.every((result) => result.matching_messages != null)
      ? results.reduce((sum, result) => sum + (result.matching_messages ?? 0), 0)
      : null;
  const excerptMatch = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "giu");
  const dates = new Intl.DateTimeFormat(i18n.resolvedLanguage ?? i18n.language, {
    dateStyle: "short",
    timeStyle: "short",
  });
  const count = visibleResults.length;
  const countStatus = count
    ? total !== null
      ? t(`${label}.messageCount`, { count: total })
      : t(`${label}.matchCount`, { count })
    : null;
  const added = count - (lastRevealStart ?? count);
  const status = failure
    ? t(failure === "timeout" ? `${label}.timeout` : `${label}.error`)
    : searching
      ? t(count ? `${label}.loadingMore` : `${label}.loading`)
      : page?.history_unavailable
        ? t(`${label}.partial`)
        : atEnd
          ? t(count ? `${label}.end` : `${label}.noMatches`)
          : null;

  return (
    <div className={styles.results}>
      <div aria-live="polite" aria-atomic="true" className={countStatus ? styles.status : undefined}>
        {countStatus}
      </div>
      {visibleResults.length > 0 && (
        <ul ref={resultList} className={styles.list} aria-label={t(`${label}.results`)}>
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
      <div role="status" className={status || added > 0 ? styles.status : undefined}>
        {added > 0 && <div>{t(`${label}.addedCount`, { count: added })}</div>}
        {status && <div>{status}</div>}
      </div>
      {(canRetry || canShowMore) && (
        <div className={styles.actions}>
          {canRetry && (
            <Button
              type="button"
              variant="text"
              color="primary"
              size="small"
              onClick={() => {
                if (failure) {
                  setFailure(undefined);
                } else {
                  setVisibleCount(RESULTS_PER_GROUP);
                  setLastRevealStart(undefined);
                  setPage(undefined);
                }
              }}
            >
              {t(`${label}.retry`)}
            </Button>
          )}
          {canShowMore && (
            <Button
              type="button"
              variant="text"
              color="primary"
              size="small"
              onClick={(event) => {
                if (event.detail === 0) nextFocusIndex.current = count;
                setLastRevealStart(count);
                setVisibleCount(Math.min(count + RESULTS_PER_GROUP, results.length));
              }}
            >
              {t(`${label}.more`)}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
