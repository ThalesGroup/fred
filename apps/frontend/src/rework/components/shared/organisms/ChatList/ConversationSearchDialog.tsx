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
import { conversationHref } from "@core/hooks/useBackgroundTurnNotifications";
import {
  type ConversationSearchCursor,
  type ConversationSearchResponse,
  useSearchConversationsMutation,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ConversationSearchDialog.module.css";

const MAX_QUERY_LENGTH = 200;
const SEARCH_DEBOUNCE_MS = 350;
const label = "rework.sidebar.chatList.search";

interface ConversationSearchDialogProps {
  teamId: string;
  onClose: () => void;
}

export function ConversationSearchDialog({ teamId, onClose }: ConversationSearchDialogProps) {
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
      maxWidth={640}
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
        <SearchResults key={query} teamId={teamId} query={query} firstResult={firstResult} onClose={onClose} />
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

function SearchResults({ teamId, query, firstResult, onClose }: SearchResultsProps) {
  const { t } = useTranslation();
  const [search] = useSearchConversationsMutation({ selectFromResult: () => ({}) });
  const active = useRef<ReturnType<typeof search> | null>(null);
  const [page, setPage] = useState<ConversationSearchResponse>();
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState<{ before?: ConversationSearchCursor }>();

  const load = useCallback(
    async (before?: ConversationSearchCursor) => {
      if (active.current) return;
      setFailure(undefined);
      setBusy(true);
      const request = search({ teamId, conversationSearchRequest: { query, before } });
      active.current = request;
      try {
        const response = await request.unwrap();
        if (active.current !== request) return;
        setPage((previous) =>
          before && previous
            ? {
                ...response,
                results: [...previous.results, ...response.results],
                history_unavailable: previous.history_unavailable || response.history_unavailable,
              }
            : response,
        );
      } catch {
        if (active.current === request) setFailure({ before });
      } finally {
        if (active.current === request) {
          active.current = null;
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
  const status = busy
    ? t(`${label}.loading`)
    : failure
      ? t(`${label}.error`)
      : page?.history_unavailable
        ? t(`${label}.partial`)
        : results.length > 0
          ? t(`${label}.matchCount`, { count: results.length })
          : t(next ? `${label}.noPageMatches` : `${label}.noMatches`);
  return (
    <div className={styles.results}>
      <div role="status" className={styles.status}>
        {status}
      </div>
      {results.length > 0 && (
        <ul className={styles.list} aria-label={t(`${label}.results`)}>
          {results.map((result, index) => (
            <li key={result.session_id}>
              <Link
                ref={index === 0 ? firstResult : undefined}
                className={styles.result}
                to={conversationHref(teamId, result.agent_instance_id, result.session_id)}
                onClick={onClose}
              >
                <span className={styles.resultIcon}>
                  <Icon type="chat_bubble" />
                </span>
                <span className={styles.resultText}>
                  <span className={styles.title}>{result.title || t(`${label}.untitled`)}</span>
                  <span className={styles.excerpt}>
                    <span className={styles.author}>{t(`${label}.author.${result.role}`)} </span>
                    {result.excerpt}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {(failure || page?.history_unavailable || next) && (
        <div className={styles.actions}>
          {(failure || page?.history_unavailable) && (
            <Button
              type="button"
              variant="text"
              color="primary"
              size="small"
              disabled={busy}
              onClick={() => void load(failure?.before)}
            >
              {t(`${label}.retry`)}
            </Button>
          )}
          {next && !failure && (
            <Button
              type="button"
              variant="text"
              color="primary"
              size="small"
              disabled={busy}
              onClick={() => void load(next)}
            >
              {t(`${label}.more`)}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
