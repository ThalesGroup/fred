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

import { skipToken } from "@reduxjs/toolkit/query";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { writeRichClipboard } from "@rework/utils/clipboardUtils";
import { formatLocalTime } from "@rework/utils/formatDateTime";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import IconButtonMenu from "@shared/molecules/IconButtonMenu/IconButtonMenu";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import type {
  ConversationTraceTurn,
  TraceHttpAttempt,
  TraceHttpBody,
  TraceHttpEvidence,
  TraceModelCall,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  TRACE_TRANSLATION_PREFIX,
  TraceEvidenceTabs,
  TraceFact,
  TraceIdentifier,
  TracePageButtons,
  canReadTraceArtifact,
  downloadTraceBytes,
  traceElapsedFormatter,
  traceBytes,
} from "./traceControls";
import { ConversationTraceModel } from "./ConversationTraceModel";
import { ConversationTraceSse } from "./ConversationTraceSse";
import { formatMcpToolArguments, formatTraceJson } from "./formatTraceJson";
import {
  formatTraceHttpReplay,
  prepareTraceHttpReplay,
  traceReplayAuth,
  traceReplayFormats,
  type ReplayRequest,
} from "./traceHttpReplay";
import TraceJson from "./TraceJson";
import { TraceText } from "./TraceCodeViewer";
import styles from "./ConversationTraces.module.css";
import httpStyles from "./ConversationTraceHttp.module.css";
import { MaskedTracePayload } from "./MaskedTracePayload";

const prefix = `${TRACE_TRANSLATION_PREFIX}.http`;
const previewBytes = 4 * 1024 * 1024;

type HttpSide = "request" | "response";

async function previewText(data: string, encoding: string | undefined, pagedText: boolean): Promise<string> {
  const bytes = traceBytes(data);
  const decoder = new TextDecoder("utf-8", { fatal: !pagedText, ignoreBOM: true });
  if (!encoding || encoding === "identity" || bytes.length === 0) {
    return decoder.decode(bytes);
  }
  if (encoding !== "gzip" && encoding !== "deflate") {
    throw new Error("Unsupported content encoding");
  }
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(encoding)).getReader();
  let length = 0;
  let text = "";
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) return text + decoder.decode();
      length += result.value.byteLength;
      if (length > previewBytes) throw new Error("Body preview exceeds the display limit");
      text += decoder.decode(result.value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}

function BodyPayload({
  body,
  label,
  encoding,
  modelRequest,
  pagedText,
}: {
  body: TraceHttpBody;
  label: string;
  encoding?: string;
  modelRequest: boolean;
  pagedText: boolean;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    let current = true;
    void previewText(body.data, encoding, pagedText).then(
      (value) => {
        if (current) setText(value);
      },
      () => {
        if (current) setText(null);
      },
    );
    return () => {
      current = false;
    };
  }, [body.data, encoding, pagedText]);

  const json = useMemo(() => (text ? formatTraceJson(text) : undefined), [text]);
  return text === undefined ? (
    <p role="status">{t("loading")}</p>
  ) : text === null ? (
    <p>{t("binaryBody")}</p>
  ) : text.length === 0 ? (
    <p>{t(body.complete ? "emptyBody" : "partialBody")}</p>
  ) : json ? (
    <TraceJson code={json} label={label} copyText={text} modelRequest={modelRequest} />
  ) : (
    <TraceText code={text} label={label} />
  );
}

function HttpReplayCopyMenu({ request }: { request: ReplayRequest }) {
  const { t } = useTranslation();
  const { showSuccess, showError } = useToast();
  const label = t(`${prefix}.replay.copyAs`);
  return (
    <IconButtonMenu
      button={{
        size: "2xs",
        variant: "text",
        color: "on-surface",
        children: (
          <>
            {label}
            <Icon type="arrow_drop_down" />
          </>
        ),
      }}
      options={traceReplayFormats.map((format) => ({
        key: format,
        value: format,
        label: t(`${prefix}.replay.${format}`),
      }))}
      onSelect={async (format) => {
        const copied = await writeRichClipboard("", formatTraceHttpReplay(request, format));
        if (copied) showSuccess({ summary: t("common.copied") });
        else showError({ summary: t(`${prefix}.replay.copyFailed`) });
      }}
    />
  );
}

function HttpPayload({
  label,
  side,
  remoteTool,
  headers,
  body,
  replayExchange,
  endpoint,
  status,
  stream,
  offset,
  onPage,
}: {
  label: string;
  side: HttpSide;
  remoteTool: boolean;
  headers: Record<string, string>;
  body?: TraceHttpBody | null;
  replayExchange?: TraceHttpEvidence;
  endpoint?: Pick<TraceHttpEvidence, "method" | "target">;
  status?: number | null;
  stream?: { openSse: () => void; showRaw: boolean; toggleRaw: () => void };
  offset: number;
  onPage: (next?: number) => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const replay = useMemo(() => replayExchange && prepareTraceHttpReplay(replayExchange), [replayExchange]);
  const recordedOffset = body?.offset ?? offset;
  const page = !!(body && (recordedOffset > 0 || body.next_offset != null));
  const contentType = (headers["content-type"] ?? "").trim().toLowerCase();
  const streaming = contentType.split(";")[0].trim() === "text/event-stream" ? stream : undefined;
  const showBody = !streaming || streaming.showRaw;
  const encoding = body?.decoded ? undefined : headers["content-encoding"]?.trim().toLowerCase();
  const compressedPage = page && encoding && encoding !== "identity";
  const fileName = (remoteTool ? "http-" : "provider-") + side + (page ? `-${recordedOffset}` : "") + ".bin";
  const base64 = body?.data ?? "";
  const size = (base64.length / 4) * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

  return (
    <section className={styles.httpPayload} aria-label={label}>
      <header>
        <h4>{label}</h4>
        <div className={styles.httpPayloadActions}>
          {streaming && (
            <Button type="button" size="2xs" variant="outlined" color="primary" onClick={streaming.openSse}>
              {t("openSse")}
            </Button>
          )}
          {status != null && <TraceHttpStatus status={status} />}
          {replay?.status === "ready" && <HttpReplayCopyMenu request={replay.request} />}
          {streaming && body && (
            <Button
              type="button"
              size="2xs"
              variant="outlined"
              color="on-surface"
              aria-expanded={streaming.showRaw}
              onClick={streaming.toggleRaw}
            >
              {t(streaming.showRaw ? "hideRawStream" : "showRawStream")}
            </Button>
          )}
          {body && (
            <Button
              type="button"
              size="2xs"
              variant={side === "response" ? "outlined" : "text"}
              color="on-surface"
              aria-label={t(page ? "downloadPage" : "downloadBody")}
              onClick={() => downloadTraceBytes(body.data, fileName)}
            >
              {t(page ? "downloadPage" : "downloadOriginal")}
            </Button>
          )}
        </div>
      </header>
      {endpoint && (
        <div className={httpStyles.endpoint}>
          <code>{endpoint.method}</code>
          <code className={styles.httpTarget}>{endpoint.target}</code>
        </div>
      )}
      {replay?.status === "incomplete" && <p>{t("replay.incomplete")}</p>}
      {replay?.status === "unsupported" && <p>{t("replay.unsupported")}</p>}
      {!remoteTool && side === "request" && page && <p>{t("replay.paged")}</p>}
      {offset === 0 && Object.keys(headers).length > 0 && (
        <dl className={`${styles.httpHeaders} ${httpStyles.headers}`} aria-label={t("headers")}>
          {Object.entries(headers).map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {showBody && (
        <>
          {body?.complete === false && body.data.length > 0 && <p>{t("partialBody")}</p>}
          {body?.decoded && <p>{t("decodedBody")}</p>}
          {page && size > 0 && body?.total_bytes != null && (
            <p>{t("bodyRange", { first: recordedOffset + 1, last: recordedOffset + size, total: body.total_bytes })}</p>
          )}
          <TracePageButtons
            label={t("bodyPages", { body: label })}
            pager={{
              cursor: offset > 0 ? String(offset) : undefined,
              previous: () => onPage(),
              next: (cursor) => onPage(Number(cursor)),
            }}
            nextCursor={body?.next_offset == null ? null : String(body.next_offset)}
            disabled={false}
          />
          {compressedPage ? (
            <p>{t("compressedPagePreview")}</p>
          ) : body ? (
            <BodyPayload
              key={offset}
              body={body}
              label={label}
              encoding={encoding}
              modelRequest={!remoteTool && side === "request"}
              pagedText={page && (contentType.startsWith("text/") || contentType.includes("json"))}
            />
          ) : (
            <p>{t("unavailable")}</p>
          )}
        </>
      )}
    </section>
  );
}

function useHttpEvidence(
  sessionId: string,
  turn: ConversationTraceTurn,
  attempt: TraceHttpAttempt | undefined,
  cutoffRank: number | undefined,
) {
  const [paging, setPaging] = useState<{ ref: string; request: number[]; response: number[] }>();
  const current = paging?.ref === attempt?.ref ? paging : undefined;
  const requestOffset = current?.request[current.request.length - 1] ?? 0;
  const responseOffset = current?.response[current.response.length - 1] ?? 0;
  const shared = attempt && canReadTraceArtifact(turn, cutoffRank, attempt.observed_through_rank);
  const args =
    attempt && shared && attempt.completeness !== "unavailable"
      ? {
          sessionId,
          exchangeId: turn.exchange_id,
          ref: attempt.ref,
          ...(requestOffset ? { requestOffset } : {}),
          ...(responseOffset ? { responseOffset } : {}),
        }
      : skipToken;
  const query = enhancedControlPlaneApi.useGetConversationTraceHttpEvidenceQuery(args, {
    refetchOnMountOrArgChange: true,
  });
  useRefetchOnWindowFocus(query.refetch, args === skipToken);
  if (!attempt || attempt.completeness === "unavailable") return { status: "unavailable" } as const;
  if (!shared) return { status: "masked", sessionId, exchangeId: turn.exchange_id, ref: attempt.ref } as const;
  if (query.error) return { status: "unavailable" } as const;
  if (!query.currentData) return { status: "loading" } as const;
  const ref = attempt.ref;
  function page(side: HttpSide, next?: number) {
    setPaging((previous) => {
      const offsets = previous?.ref === ref ? previous : { ref, request: [], response: [] };
      const trail = next == null ? offsets[side].slice(0, -1) : [...offsets[side], next];
      return { ...offsets, [side]: trail };
    });
  }
  return {
    status: "ready",
    exchange: query.currentData,
    isFetching: query.isFetching,
    requestOffset,
    responseOffset,
    page,
  } as const;
}

function McpRequestArguments({ exchange, label }: { exchange: TraceHttpEvidence; label: string }) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX + ".tool" });
  const [parsed, setParsed] = useState<{ exchange: TraceHttpEvidence; code?: string }>();
  const { request_body: body } = exchange;
  const complete = body?.complete && !body.offset && body.next_offset == null && exchange.method === "POST";
  useEffect(() => {
    if (!complete) return;
    const encoding = body.decoded ? undefined : exchange.request_headers["content-encoding"]?.trim().toLowerCase();
    let active = true;
    void previewText(body.data, encoding, false).then(
      (text) => {
        if (active) setParsed({ exchange, code: formatMcpToolArguments(text) });
      },
      () => {
        if (active) setParsed({ exchange });
      },
    );
    return () => {
      active = false;
    };
  }, [body, complete, exchange]);

  if (!complete) return <p>{t("effectiveArgumentsUnavailable")}</p>;
  if (parsed?.exchange !== exchange) return <p role="status">{t("loading")}</p>;
  return parsed.code ? <TraceJson code={parsed.code} label={label} /> : <p>{t("effectiveArgumentsUnavailable")}</p>;
}

export function TraceMcpToolArguments({
  sessionId,
  turn,
  attempt,
  cutoffRank,
  label,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  attempt: TraceHttpAttempt;
  cutoffRank?: number;
  label: string;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX + ".tool" });
  const evidence = useHttpEvidence(sessionId, turn, attempt, cutoffRank);
  if (evidence.status === "masked") return <p>{t("masked")}</p>;
  if (evidence.status === "loading" || (evidence.status === "ready" && evidence.isFetching)) {
    return <p role="status">{t("loading")}</p>;
  }
  if (evidence.status !== "ready") return <p>{t("effectiveArgumentsUnavailable")}</p>;
  return <McpRequestArguments exchange={evidence.exchange} label={label} />;
}

function HttpEvidence({
  evidence,
  remoteTool = false,
  status,
  onOpenSse,
}: {
  evidence: ReturnType<typeof useHttpEvidence>;
  remoteTool?: boolean;
  status?: number | null;
  onOpenSse?: () => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const [showRaw, setShowRaw] = useState(false);
  if (evidence.status === "masked") {
    return (
      <MaskedTracePayload
        sessionId={evidence.sessionId}
        exchangeId={evidence.exchangeId}
        ref={evidence.ref}
        kind="http"
        renderHttpRequestAction={
          remoteTool
            ? undefined
            : (body, endpoint) => (
                <HttpReplayCopyMenu
                  request={{
                    url: endpoint?.target ?? "",
                    method: endpoint?.method ?? "POST",
                    headers: { "Content-Type": "application/json" },
                    body,
                    auth: traceReplayAuth(endpoint?.replay_auth, endpoint?.bearer_replay),
                    requiresUrl: endpoint?.replay_requires_url || endpoint?.path_masked,
                  }}
                />
              )
        }
      />
    );
  }
  if (evidence.status === "loading") return <p role="status">{t("loading")}</p>;
  if (evidence.status !== "ready") return <p>{t("unavailable")}</p>;
  const { exchange, requestOffset, responseOffset, page } = evidence;
  const requestPaged =
    (exchange.request_body?.offset ?? requestOffset) > 0 || exchange.request_body?.next_offset != null;
  return (
    <div className={styles.httpContent}>
      <HttpPayload
        label={t(remoteTool ? "toolRequest" : "request")}
        side="request"
        remoteTool={remoteTool}
        headers={exchange.request_headers}
        body={exchange.request_body}
        replayExchange={remoteTool || requestPaged ? undefined : exchange}
        endpoint={exchange}
        offset={requestOffset}
        onPage={(next) => page("request", next)}
      />
      <HttpPayload
        label={t(remoteTool ? "toolResponse" : "response")}
        side="response"
        remoteTool={remoteTool}
        headers={exchange.response_headers}
        body={exchange.response_body}
        status={status}
        stream={onOpenSse ? { openSse: onOpenSse, showRaw, toggleRaw: () => setShowRaw((value) => !value) } : undefined}
        offset={responseOffset}
        onPage={(next) => page("response", next)}
      />
    </div>
  );
}

export function TraceHttpStatus({ status }: { status: number | null | undefined }) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  return (
    <span
      className={httpStyles.status}
      data-tone={status == null ? "neutral" : status === 429 ? "warning" : status >= 400 ? "error" : "success"}
    >
      {status == null ? t("noStatus") : t("statusBadge", { status })}
    </span>
  );
}

export function TraceHttpAttemptSummary({
  attempt,
  turn,
  model,
  provider = false,
  llmGapMs,
}: {
  attempt?: TraceHttpAttempt;
  turn: ConversationTraceTurn;
  model?: TraceModelCall;
  provider?: boolean;
  llmGapMs?: number;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: prefix });
  const stage = attempt?.failure_stage;
  const callId = attempt?.call_id ?? model?.call_id;
  const elapsed = traceElapsedFormatter(i18n.language);
  const states = [attempt?.completeness, model?.completeness].filter((state) => state != null);
  const completeness =
    !states.length || states.every((state) => state === "unavailable")
      ? "unavailable"
      : states.every((state) => state === "complete")
        ? "complete"
        : "partial";
  const missing = [
    attempt?.completeness === "partial" &&
      t(attempt.failure_stage === "response_body" ? "missingResponseBody" : "missingHttp"),
    attempt?.completeness === "unavailable" && t("missingHttpEvidence"),
    attempt?.failure_stage === "response_headers" && t("missingResponseHeaders"),
    model?.completeness === "partial" && t("missingLangchain"),
    model?.completeness === "unavailable" && t("missingLangchainEvidence"),
  ].filter(Boolean);
  return (
    <dl className={`${styles.callSummary} ${httpStyles.facts}${provider ? "" : ` ${httpStyles.compactFacts}`}`}>
      <TraceFact label={t("execution")}>
        {attempt ? t("attempt", { number: attempt.attempt }) : t("unknownValue")}
      </TraceFact>
      <TraceFact label={t("turnStart")}>{formatLocalTime(new Date(turn.started_at), true)}</TraceFact>
      <TraceFact label={t("callDuration")}>{attempt ? elapsed(attempt.duration_ms) : t("unknownValue")}</TraceFact>
      {provider && (
        <TraceFact label={t("llmGap")}>{llmGapMs == null ? t("unknownValue") : elapsed(llmGapMs)}</TraceFact>
      )}
      <TraceFact label={t("capture")}>
        <span className={httpStyles.captureValue} data-completeness={completeness}>
          {completeness === "partial" && <Icon type="warning" />}
          {t(`captureValue.${completeness}`)}
        </span>
      </TraceFact>
      {attempt?.release && <TraceFact label={t("release")}>{attempt.release}</TraceFact>}
      {provider && turn.checkpoint_status && (
        <TraceFact label={t("checkpointStatus")}>{t(`checkpoint.${turn.checkpoint_status}`)}</TraceFact>
      )}
      {callId && (
        <TraceFact label={t("callId")}>
          <TraceIdentifier label={t("callId")} value={callId} truncate />
        </TraceFact>
      )}
      {turn.trace_id && provider && (
        <TraceFact label={t("traceId")}>
          <TraceIdentifier label={t("traceId")} value={turn.trace_id} truncate />
        </TraceFact>
      )}
      {attempt?.upstream_id && (
        <TraceFact label={t("upstreamId")}>
          <TraceIdentifier label={t("upstreamId")} value={attempt.upstream_id} truncate />
        </TraceFact>
      )}
      {stage && <TraceFact label={t("failureStage")}>{t(`stage.${stage}`)}</TraceFact>}
      {missing.length > 0 && (
        <div className={httpStyles.captureDetails}>
          <dt>{t("captureDetails")}</dt>
          <dd>
            <ul role="list">
              {missing.map((detail) => (
                <li key={String(detail)}>{detail}</li>
              ))}
            </ul>
          </dd>
        </div>
      )}
    </dl>
  );
}

export function TraceHttpAttemptEvidence({
  sessionId,
  turn,
  attempt,
  cutoffRank,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  attempt: TraceHttpAttempt;
  cutoffRank?: number;
}) {
  const evidence = useHttpEvidence(sessionId, turn, attempt, cutoffRank);
  return <HttpEvidence evidence={evidence} status={attempt.status} remoteTool />;
}

export function ConversationTraceModelCall({
  sessionId,
  turn,
  attempt,
  model,
  cutoffRank,
  view,
  onView,
  llmGapMs,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  attempt?: TraceHttpAttempt;
  model?: TraceModelCall;
  cutoffRank?: number;
  view: string | null;
  onView: (tab: string) => void;
  llmGapMs?: number;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const tabs = [
    { key: "info", label: t("infoTab") },
    { key: "langchain", label: t("langchainTab") },
    { key: "http", label: t("exchangeTab") },
    { key: "sse", label: t("sseTab") },
  ];
  const tab = tabs.find(({ key }) => key === view)?.key ?? "info";
  const evidence = useHttpEvidence(sessionId, turn, tab === "http" ? attempt : undefined, cutoffRank);
  const modelName = attempt?.model ?? model?.model;
  return (
    <article className={`${styles.evidence} ${httpStyles.call}`} aria-label={t("evidenceTitle")}>
      <header className={`${styles.evidenceHeader} ${httpStyles.callHeader}`}>
        <div className={styles.traceEvidenceTitle} data-kind="model">
          <Icon type="smart_toy" />
          <h2>{t("modelCall")}</h2>
          {modelName && <span>{modelName}</span>}
          {turn.turn_number != null && <small>{t("turnNumber", { number: turn.turn_number })}</small>}
        </div>
        {attempt && <TraceHttpStatus status={attempt.status} />}
      </header>
      <TraceEvidenceTabs label={t("evidenceTabs")} tabs={tabs} selected={tab} onSelect={onView} />
      {tab === "info" && (
        <TraceHttpAttemptSummary attempt={attempt} turn={turn} model={model} provider llmGapMs={llmGapMs} />
      )}
      {tab === "sse" && (
        <ConversationTraceSse
          sessionId={sessionId}
          turn={turn}
          attemptRef={attempt?.ref ?? null}
          cutoffRank={cutoffRank}
        />
      )}
      {tab === "langchain" && (
        <ConversationTraceModel sessionId={sessionId} turn={turn} model={model} cutoffRank={cutoffRank} />
      )}
      {tab === "http" && (
        <HttpEvidence key={attempt?.ref} evidence={evidence} status={attempt?.status} onOpenSse={() => onView("sse")} />
      )}
    </article>
  );
}
