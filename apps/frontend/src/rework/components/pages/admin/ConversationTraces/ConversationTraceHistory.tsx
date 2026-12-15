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

import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import { useMemo, useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { useTranslation } from "react-i18next";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import { useGetConversationTraceHistoryQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { ConversationTraceTurn } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import { traceCatalogTimestampFormatter } from "./traceDateTime";
import { TraceText } from "./TraceCodeViewer";
import styles from "./ConversationTraces.module.css";

const historyRoleIcons = {
  user: "person",
  assistant: "smart_toy",
  system: "settings",
  tool: "build",
  tool_call: "build",
  tool_result: "receipt_long",
} as const;

export function ConversationTraceHistory({
  sessionId,
  turn,
  cutoffRank,
  consentVersion,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  cutoffRank?: number;
  consentVersion?: string | null;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const formatTimestamp = useMemo(
    () => traceCatalogTimestampFormatter(i18n.language, { milliseconds: true }),
    [i18n.language],
  );
  const [pages, setPages] = useState<(number | undefined)[]>([undefined]);
  const { organizationId } = useConversationTraceAccess();
  const canRead = turn.access === "shared";
  // The transcript is scoped to the grant's saved rank. Include the scope in the cache key.
  const args = {
    organizationId,
    sessionId,
    exchangeId: turn.exchange_id,
    afterRank: pages[pages.length - 1],
    access: turn.access,
    cutoffRank,
    consentVersion,
  };
  const history = useGetConversationTraceHistoryQuery(canRead ? args : skipToken, {
    refetchOnMountOrArgChange: true,
  });
  useRefetchOnWindowFocus(history.refetch, !canRead);
  const evidence = history.currentData;
  const firstTimestamp = evidence?.messages[0]?.timestamp;
  const firstInstant = firstTimestamp ? Date.parse(firstTimestamp) : NaN;
  // Only fold repeated timestamps when the whole readable transcript fits on the first page.
  const sharedTimestamp =
    evidence &&
    pages.length === 1 &&
    evidence.next_rank == null &&
    evidence.messages.length > 1 &&
    evidence.messages.every(({ timestamp }) => Date.parse(timestamp) === firstInstant)
      ? firstTimestamp
      : undefined;
  const sharedTime = sharedTimestamp ? formatTimestamp(sharedTimestamp) : undefined;

  return (
    <section className={styles.history} aria-label={t("savedHistory")}>
      {!canRead ? (
        <p>{t("historyMasked")}</p>
      ) : history.error ? (
        <p role="alert">
          {t("status" in history.error && history.error.status === 403 ? "historyMasked" : "historyUnavailable")}
        </p>
      ) : !evidence ? (
        <p role="status">{t("historyLoading")}</p>
      ) : !evidence.available ? (
        <p>{t("historyUnavailable")}</p>
      ) : (
        <>
          {sharedTime && (
            <p className={styles.historySharedTimestamp}>
              <time dateTime={sharedTimestamp}>
                {t("historyRecordedAt", { date: sharedTime.day, time: sharedTime.clock })}
              </time>
            </p>
          )}
          <ol className={styles.historyMessages}>
            {evidence.messages.map((message) => {
              const role =
                message.channel === "tool_call" || message.channel === "tool_result" ? message.channel : message.role;
              const label = t(`historyRoles.${role}`);
              const savedAt =
                !sharedTime && Number.isFinite(Date.parse(message.timestamp))
                  ? formatTimestamp(message.timestamp)
                  : null;
              const savedAtLabel = savedAt
                ? t("historyRecordedAt", { date: savedAt.day, time: savedAt.clock })
                : undefined;
              return (
                <li key={message.rank}>
                  <details open>
                    <summary>
                      <span className={styles.historyRole}>
                        <Icon category="outlined" type={historyRoleIcons[role]} />
                        {label}
                        {savedAt && (
                          <time
                            className={styles.historyTimestamp}
                            dateTime={message.timestamp}
                            title={savedAtLabel}
                            aria-label={savedAtLabel}
                          >
                            {savedAt.clock}
                          </time>
                        )}
                      </span>
                    </summary>
                    {message.parts.map((part, index) =>
                      part.type === "text" ? (
                        <TraceText key={index} code={part.text} label={label} />
                      ) : (
                        <TraceText key={index} code={JSON.stringify(part, null, 2)} label={label} language="json" />
                      ),
                    )}
                  </details>
                </li>
              );
            })}
          </ol>
          {(pages.length > 1 || evidence.next_rank != null) && (
            <div className={styles.historyPaging}>
              <Button
                color="secondary"
                size="small"
                variant="outlined"
                disabled={pages.length === 1 || history.isFetching}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                {t("previous")}
              </Button>
              <Button
                color="secondary"
                size="small"
                variant="outlined"
                disabled={evidence.next_rank == null || history.isFetching}
                onClick={() => setPages([...pages, evidence.next_rank ?? undefined])}
              >
                {t("next")}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
