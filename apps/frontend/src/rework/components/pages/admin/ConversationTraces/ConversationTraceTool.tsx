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
import { useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import Icon from "@shared/atoms/Icon/Icon";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  ConversationTraceTurn,
  TraceHttpAttempt,
  TraceToolCall,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  TraceHttpAttemptEvidence,
  TraceHttpAttemptSummary,
  TraceHttpStatus,
  useTraceMcpToolArguments,
} from "./ConversationTraceHttp";
import TraceJson from "./TraceJson";
import { formatLocalTime } from "@rework/utils/formatDateTime";
import {
  TRACE_TRANSLATION_PREFIX,
  TraceEvidenceTabs,
  TraceFact,
  TraceIdentifier,
  canReadTraceArtifact,
  traceElapsedFormatter,
} from "./traceControls";
import styles from "./ConversationTraces.module.css";
import { MaskedTracePayload } from "./MaskedTracePayload";

const prefix = TRACE_TRANSLATION_PREFIX + ".tool";

function ToolHttpAttempts({
  attempts,
  active,
  select,
}: {
  attempts: TraceHttpAttempt[];
  active: TraceHttpAttempt;
  select: (ref: string) => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX + ".http" });
  if (attempts.length <= 1) return null;
  return (
    <div className={styles.httpAttemptButtons}>
      {attempts.map((item) => (
        <Button
          key={item.ref}
          type="button"
          size="2xs"
          variant={item.ref === active.ref ? "filled" : "outlined"}
          color={item.ref === active.ref ? "primary" : "on-surface"}
          aria-pressed={item.ref === active.ref}
          onClick={() => select(item.ref)}
        >
          {t("attempt", { number: item.attempt })}
          {" · "}
          {item.status ?? t("noStatus")}
        </Button>
      ))}
    </div>
  );
}

function ToolArguments({
  input,
  attempts,
  sessionId,
  turn,
  cutoffRank,
}: {
  input: unknown;
  attempts: TraceHttpAttempt[];
  sessionId: string;
  turn: ConversationTraceTurn;
  cutoffRank?: number;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const [showSent, setShowSent] = useState(false);
  const [selectedAttempt, setSelectedAttempt] = useState<string>();
  const active = attempts.find((item) => item.ref === selectedAttempt) ?? attempts[0];
  const sent = showSent && active != null;
  const request = useTraceMcpToolArguments(sessionId, turn, sent ? active : undefined, cutoffRank);
  const originalCode = input == null ? undefined : JSON.stringify(input, null, 2);
  const sentCode = request.status === "ready" ? request.code : undefined;
  const code = sent ? sentCode : originalCode;
  const label = t(sent ? "sentArguments" : "originalArguments");
  const message = sent
    ? t(
        request.status === "loading"
          ? "loading"
          : request.status === "masked"
            ? "masked"
            : "effectiveArgumentsUnavailable",
      )
    : t("unavailable");

  return (
    <section className={styles.httpPayload} aria-label={t("input")}>
      <header>
        <div className={styles.toolArgumentsHeading}>
          <h4>{t("input")}</h4>
          {active && (
            <ButtonGroup
              variant="radio"
              size="2xs"
              color="on-surface"
              aria-label={t("input")}
              selectedIndex={sent ? 1 : 0}
              onSelectedIndexChange={(index) => setShowSent(index === 1)}
              items={(
                [
                  { label: t("originalArguments"), selected: !sent },
                  { label: t("sentArguments"), selected: sent },
                ] as const
              ).map(({ label, selected }) => ({
                type: "button",
                label,
                "data-trace-navigation": selected ? "tool-input" : undefined,
              }))}
            />
          )}
        </div>
        {sent && <ToolHttpAttempts attempts={attempts} active={active} select={setSelectedAttempt} />}
      </header>
      <TraceJson
        code={code}
        label={label}
        placeholder={
          code === undefined ? (
            <p className={styles.toolViewerNotice} role={sent && request.status === "loading" ? "status" : undefined}>
              {message}
            </p>
          ) : undefined
        }
      />
    </section>
  );
}

function ToolOutput({ output, modelResult }: { output: unknown; modelResult: unknown }) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  return (
    <>
      <section className={styles.httpPayload} aria-label={t("output")}>
        <h4>{t("output")}</h4>
        {output == null ? (
          <p>{t("unavailable")}</p>
        ) : (
          <TraceJson code={JSON.stringify(output, null, 2)} label={t("output")} />
        )}
      </section>
      {modelResult != null && (
        <section className={styles.httpPayload} aria-label={t("modelResult")}>
          <h4>{t("modelResult")}</h4>
          <TraceJson code={JSON.stringify(modelResult, null, 2)} label={t("modelResult")} showRoleMarkers={false} />
        </section>
      )}
    </>
  );
}

function ToolPayloads({
  sessionId,
  turn,
  tool,
  cutoffRank,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  tool: TraceToolCall;
  cutoffRank?: number;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const canRead = canReadTraceArtifact(turn, cutoffRank, tool.observed_through_rank);
  const { organizationId } = useConversationTraceAccess();
  const args =
    canRead && tool.completeness !== "unavailable"
      ? { organizationId, sessionId, exchangeId: turn.exchange_id, ref: tool.ref }
      : skipToken;
  const query = enhancedControlPlaneApi.useGetConversationTraceToolEvidenceQuery(args, {
    refetchOnMountOrArgChange: true,
  });
  useRefetchOnWindowFocus(query.refetch, args === skipToken);
  if (!canRead) {
    if (tool.completeness === "unavailable") return <p>{t("unavailable")}</p>;
    return <MaskedTracePayload sessionId={sessionId} exchangeId={turn.exchange_id} ref={tool.ref} kind="tool" />;
  }
  const evidence = query.error ? undefined : query.currentData;
  if (!evidence && !query.error && tool.completeness !== "unavailable") {
    return <p role="status">{t("loading")}</p>;
  }
  const attempts =
    tool.source === "mcp"
      ? (tool.http_attempts ?? []).filter((item) => item.request_bytes > 0 && item.completeness !== "unavailable")
      : [];
  if (!evidence && !attempts.length) return <p>{t("unavailable")}</p>;
  return (
    <div className={`${styles.httpContent} ${styles.toolPayloads}`}>
      {evidence?.partial && <p>{t("partial")}</p>}
      <ToolArguments
        input={evidence?.input}
        attempts={attempts}
        sessionId={sessionId}
        turn={turn}
        cutoffRank={cutoffRank}
      />
      {evidence && <ToolOutput output={evidence.output} modelResult={evidence.model_result} />}
    </div>
  );
}

function ToolHttp({
  sessionId,
  turn,
  attempts,
  cutoffRank,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  attempts: TraceHttpAttempt[];
  cutoffRank?: number;
}) {
  const [selected, setSelected] = useState<string>();
  const active = attempts.find((item) => item.ref === selected) ?? attempts[0];
  return (
    <div className={`${styles.httpContent} ${styles.toolHttpContent}`}>
      <ToolHttpAttempts attempts={attempts} active={active} select={setSelected} />
      <TraceHttpAttemptSummary attempt={active} turn={turn} />
      <TraceHttpAttemptEvidence sessionId={sessionId} turn={turn} attempt={active} cutoffRank={cutoffRank} />
    </div>
  );
}

export function ConversationTraceTool({
  sessionId,
  turn,
  tool,
  cutoffRank,
  view,
  onView,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  tool: TraceToolCall;
  cutoffRank?: number;
  view: string | null;
  onView: (view: string) => void;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: prefix });
  const attempts = tool.http_attempts ?? [];
  const tab = view === "http" && attempts.length > 0 ? "http" : view === "tool" ? "tool" : "info";
  const { t: trace } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const tabs = [
    { key: "info", label: trace("information") },
    { key: "tool", label: t("inputOutput") },
    ...(attempts.length > 0 ? [{ key: "http", label: t("http") }] : []),
  ];
  const firstStatus = attempts[0]?.status;
  return (
    <article className={styles.evidence} aria-label={t("title")}>
      <header className={styles.evidenceHeader}>
        <div className={styles.traceEvidenceTitle}>
          <Icon category="outlined" type="build" />
          <h2>{t("title")}</h2>
          <span>{tool.tool_name ?? t("unnamed")}</span>
          {turn.turn_number != null && <small>{trace("turnNumber", { number: turn.turn_number })}</small>}
        </div>
        <div className={styles.chips}>
          <span
            className={styles.outcome}
            data-outcome={tool.outcome === "error" ? "tool_or_capability" : tool.outcome}
          >
            {t("outcomes." + tool.outcome)}
          </span>
          {attempts.length === 1 && <TraceHttpStatus status={firstStatus} />}
        </div>
      </header>
      <TraceEvidenceTabs tabs={tabs} label={t("tabs")} selected={tab} onSelect={onView} />
      {tab === "info" ? (
        <dl className={styles.callSummary}>
          <TraceFact label={t("source")}>{t("sources." + tool.source)}</TraceFact>
          <TraceFact label={trace("timing.turnStart")}>{formatLocalTime(new Date(turn.started_at), true)}</TraceFact>
          <TraceFact label={trace("duration")}>{traceElapsedFormatter(i18n.language)(tool.duration_ms)}</TraceFact>
          <TraceFact label={t("attempt")}>{tool.attempt}</TraceFact>
          <TraceFact label={t("completeness")}>{t("completenessValue." + tool.completeness)}</TraceFact>
          {tool.call_id && (
            <TraceFact label={t("callId")}>
              <TraceIdentifier label={t("callId")} value={tool.call_id} truncate />
            </TraceFact>
          )}
          {turn.trace_id && (
            <TraceFact label={t("traceId")}>
              <TraceIdentifier label={t("traceId")} value={turn.trace_id} truncate />
            </TraceFact>
          )}
          {tool.completeness !== "complete" && (
            <TraceFact label={trace("captureDetails")}>
              {t(tool.completeness === "partial" ? "partial" : "unavailable")}
            </TraceFact>
          )}
        </dl>
      ) : tab === "http" ? (
        <ToolHttp sessionId={sessionId} turn={turn} attempts={attempts} cutoffRank={cutoffRank} />
      ) : (
        <ToolPayloads sessionId={sessionId} turn={turn} tool={tool} cutoffRank={cutoffRank} />
      )}
    </article>
  );
}
