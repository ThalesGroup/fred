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

import { type ReactNode, useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import { useFrontendProperties } from "src/hooks/useFrontendProperties";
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
  TraceMcpToolArguments,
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

function Payload({
  label,
  data,
  action,
  showRoleMarkers,
}: {
  label: string;
  data: unknown;
  action?: ReactNode;
  showRoleMarkers?: boolean;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  return (
    <section className={styles.httpPayload} aria-label={label}>
      <header>
        <h4>{label}</h4>
        {action}
      </header>
      {data == null ? (
        <p>{t("unavailable")}</p>
      ) : (
        <TraceJson code={JSON.stringify(data, null, 2)} label={label} showRoleMarkers={showRoleMarkers} />
      )}
    </section>
  );
}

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
  const { siteDisplayName } = useFrontendProperties();
  const [showEffective, setShowEffective] = useState(false);
  const [selected, setSelected] = useState<string>();
  const canRead = canReadTraceArtifact(turn, cutoffRank, tool.observed_through_rank);
  const args =
    canRead && tool.completeness !== "unavailable"
      ? { sessionId, exchangeId: turn.exchange_id, ref: tool.ref }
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
  const active = attempts.find((item) => item.ref === selected) ?? attempts[0];
  if (!evidence && !active) return <p>{t("unavailable")}</p>;
  const effectiveLabel = t("effectiveArgumentsTitle", { siteDisplayName });
  return (
    <div className={styles.httpContent}>
      {evidence?.partial && <p>{t("partial")}</p>}
      <Payload
        label={t("input")}
        data={evidence?.input}
        action={
          active && (
            <Button
              type="button"
              size="2xs"
              variant="outlined"
              color="on-surface"
              aria-expanded={showEffective}
              onClick={() => setShowEffective((visible) => !visible)}
            >
              {t("effectiveArguments")}
            </Button>
          )
        }
      />
      {active && showEffective && (
        <section className={styles.httpPayload} aria-label={effectiveLabel}>
          <header>
            <h4>{effectiveLabel}</h4>
            <ToolHttpAttempts attempts={attempts} active={active} select={setSelected} />
          </header>
          <TraceMcpToolArguments
            sessionId={sessionId}
            turn={turn}
            attempt={active}
            cutoffRank={cutoffRank}
            label={effectiveLabel}
          />
        </section>
      )}
      {evidence && (
        <>
          <Payload label={t("output")} data={evidence.output} />
          <Payload label={t("modelResult")} data={evidence.model_result} showRoleMarkers={false} />
        </>
      )}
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
