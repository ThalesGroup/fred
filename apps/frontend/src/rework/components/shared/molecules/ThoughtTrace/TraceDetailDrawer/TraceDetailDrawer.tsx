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

import { memo, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import type { ChatMessage } from "../../../../../../slices/runtime/runtimeOpenApi";
import { CodeBlock } from "../../CodeBlock/CodeBlock";
import { SourcesPanel } from "../../SourcesPanel/SourcesPanel";
import { InlineDrawer } from "../../InlineDrawer/InlineDrawer";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { HitlChoiceRecap } from "../../HitlAnswerSummary/HitlChoiceRecap";
import { hitlAnswerSummaryForTool } from "@rework/utils/hitlAnswerSummary";
import { MarkdownRenderer } from "../../MarkdownRenderer/MarkdownRenderer";
import type { RagSearchResult, SqlQueryResult, TraceEntry } from "../../../../../utils/traceUtils";
import {
  PHASE_LABELS,
  asRagSearchResult,
  asSqlQueryResult,
  detailTextForEntry,
  entryLabel,
  formatLatencyMs,
  findTabularDocumentName,
  inactiveHitlStatus,
  isCancelledByUser,
  isDocumentTreeTool,
  isSummarizeDocumentTool,
  phaseKeyForEntry,
  primaryToolArgument,
  sourceForEntry,
  statusForEntry,
  thoughtExtras,
  toolArgs,
  toolCallId,
  toolName,
  toolResultContent,
  toolResultLatencyMs,
  toolStatusKey,
  toolResultOk,
} from "../../../../../utils/traceUtils";
import {
  parseTabularTraceResult,
  tabularToolKind,
  previewTabularRows,
  isTabularQueryTool,
} from "../../../../../utils/tabularTrace";
import { parseWebResearchResult, webResearchTarget, webResearchToolKind } from "../../../../../utils/webResearchTrace";
import phaseStyles from "../phaseBadge.module.css";
import { useCorpusDocumentName, useTraceDrawer } from "../traceDrawerContext";
import { formatSqlForDisplay } from "./formatSqlForDisplay";
import { toolFailureDetail } from "../../../../../utils/toolFailureTrace";
import {
  decodeToolResult,
  detailToolName,
  previewText,
  projectToolDetail,
  unwrapToolResult,
  type DetailFact,
  type ToolResultTable,
} from "../../../../../utils/toolDetailProjection";
import { DeckSlideList } from "@rework/features/capabilities/ppt_filler/DeckSummaryButton";
import { historicalDocumentTreeText, parseDocumentTreeTrace } from "../../../../../utils/documentTreeTrace";
import { DocumentTreeDetail } from "./DocumentTreeDetail";
import { TabularToolDetail } from "./TabularToolDetail";
import { WebResearchToolDetail } from "./WebResearchToolDetail";
import styles from "./TraceDetailDrawer.module.css";
import tabularStyles from "./TabularToolDetail.module.css";

interface TraceDetailDrawerProps {
  /** The entry to inspect, or null when the panel is closed. */
  entry: TraceEntry | null;
  messages?: ChatMessage[];
  turnOpen?: boolean;
  pendingToolCallIds?: readonly string[] | null;
  onClose: () => void;
}

/** Pretty, markdown-rendered view for reasoning / note text entries. */
function TextDetail({ entry }: { entry: TraceEntry }) {
  const extras = entry.kind === "solo" ? thoughtExtras(entry.message) : {};
  const phase = phaseKeyForEntry(entry);
  const source = sourceForEntry(entry);
  const title = extras.title ?? null;
  const conclusion = extras.conclusion ?? null;
  const durationMs = extras.duration_ms ?? null;
  const text = detailTextForEntry(entry);
  const isStreaming = statusForEntry(entry) === "streaming";

  return (
    <div className={styles.detail}>
      <div className={styles.meta}>
        {phase && (
          <span className={`${phaseStyles.phaseBadge} ${styles.phaseBadge}`} data-phase={phase}>
            {PHASE_LABELS[phase] ?? phase}
          </span>
        )}
        {source === "model_native" && <span className={styles.sourceChip}>Model</span>}
        {durationMs != null && <span className={styles.metaInfo}>{formatLatencyMs(durationMs)}</span>}
      </div>

      {title && <p className={styles.detailTitle}>{title}</p>}

      {/* Only reasoning steps carry text. Structural steps (auto-synthesised
          tool_use thoughts, etc.) have none — show no placeholder, just the
          header + conclusion. */}
      {text && (
        <div className={styles.markdown}>
          <MarkdownRenderer text={text} streaming={isStreaming} />
        </div>
      )}

      {conclusion && (
        <div className={styles.conclusion}>
          <span className={styles.conclusionLabel}>Conclusion</span>
          <span className={styles.conclusionText}>{conclusion}</span>
        </div>
      )}
    </div>
  );
}

const SQL_ROW_PAGE_SIZE = 10;

const SqlQueryBlock = memo(function SqlQueryBlock({ sql }: { sql: string }) {
  const { t } = useTranslation();
  const formatted = useMemo(() => formatSqlForDisplay(sql), [sql]);
  return (
    <div className={styles.toolSection}>
      <p className={styles.sectionLabel}>{t("rework.chatTrace.sqlQuery")}</p>
      <CodeBlock code={formatted} copyText={sql} language="sql" />
    </div>
  );
});

/** Curated view for the tabular/SQL tool: the executed query plus a bounded preview. */
const SqlToolDetail = memo(function SqlToolDetail({ data, content }: { data: SqlQueryResult; content?: string }) {
  const { t } = useTranslation();
  const [visibleRows, setVisibleRows] = useState(SQL_ROW_PAGE_SIZE);
  const rowCount = t("rework.chatTrace.rows", { count: data.rows.length });
  const responseMessage =
    data.message === "Query executed successfully: 0 rows matched the conditions."
      ? t("rework.chatTrace.emptyQuerySuccess")
      : data.message;
  const preview = useMemo(
    () => previewTabularRows(data.rows, { allColumns: true, rowLimit: visibleRows }),
    [data.rows, visibleRows],
  );
  const code = useMemo(() => JSON.stringify(preview.rows, null, 2), [preview]);

  return (
    <div className={styles.detail}>
      <SqlQueryBlock sql={data.sql_query} />
      <div className={styles.toolSection}>
        <div className={styles.sectionHeader}>
          <p className={styles.sectionLabel}>{t("rework.chatTrace.sqlResponse")}</p>
          {!data.error && <span className={styles.metaInfo}>{rowCount}</span>}
        </div>
        {data.error ? (
          <div className={styles.errorBox}>{data.error}</div>
        ) : (
          <>
            {data.rows.length === 0 && !responseMessage && <p>{t("rework.chatTrace.emptyQuerySuccess")}</p>}
            <CodeBlock code={code} copyText={content} language="json" />
            {visibleRows < data.rows.length && (
              <Button
                className={tabularStyles.showMore}
                color="primary"
                variant="text"
                size="2xs"
                type="button"
                onClick={() => setVisibleRows((count) => Math.min(count + SQL_ROW_PAGE_SIZE, data.rows.length))}
              >
                {t("rework.chatTrace.tabular.showMoreRows", {
                  count: Math.min(SQL_ROW_PAGE_SIZE, data.rows.length - visibleRows),
                })}
              </Button>
            )}
            {typeof responseMessage === "string" && responseMessage && <p>{responseMessage}</p>}
            {(data.rows.length > preview.rows.length || preview.fieldsTruncated) && (
              <p className={`${styles.metaInfo} ${styles.previewNotice}`}>
                {t("rework.chatTrace.tabular.queryPreview", {
                  count: preview.rows.length,
                  total: data.rows.length,
                  shortened: preview.fieldsTruncated ? t("rework.chatTrace.tabular.queryPreviewShortened") : "",
                  copy: content !== undefined ? t("rework.chatTrace.tabular.queryPreviewCopy") : "",
                })}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
});

/** Curated view for RAG/vector-search tools: the query plus retrieved sources. */
function RagToolDetail({ data }: { data: RagSearchResult }) {
  const sources = data.hits.filter((hit) => hit && typeof hit.content === "string");
  return (
    <div className={styles.detail}>
      <p className={styles.detailTitle}>{data.query}</p>
      {sources.length ? (
        <SourcesPanel sources={sources} />
      ) : (
        <ToolNotice message={data.hits.length ? "noResultDetails" : "noPassages"} />
      )}
    </div>
  );
}

const detailsKey = "rework.chatTrace.toolDetail";
const FIELD_PAGE_SIZE = 12;
const INITIAL_SLIDE_COUNT = 10;
const LINE_PREVIEW_LIMIT = 160;

function firstLinePreview(value: string): string {
  const sampleLimit = LINE_PREVIEW_LIMIT * 2 + 2;
  const firstLine = value.slice(0, sampleLimit).split(/[\r\n\u2028\u2029]/, 1)[0];
  const characters = [...previewText(firstLine, sampleLimit)];
  const preview = characters.slice(0, LINE_PREVIEW_LIMIT).join("").trimEnd();
  const shortened = firstLine.length < value.length || characters.length > LINE_PREVIEW_LIMIT;
  return shortened && !preview.endsWith("...") ? preview + "..." : preview;
}

function ToolNotice({ message }: { message: string }) {
  const { t } = useTranslation();
  return <p className={styles.toolNotice}>{t(`${detailsKey}.messages.${message}`)}</p>;
}

function ToolFacts({ section, facts }: { section: "request" | "result"; facts: DetailFact[] }) {
  const { t } = useTranslation();
  const [count, setCount] = useState(FIELD_PAGE_SIZE);
  if (!facts.length) return null;
  const next = Math.min(FIELD_PAGE_SIZE, facts.length - count);
  return (
    <section className={styles.toolSection} aria-label={t(`${detailsKey}.${section}`)} tabIndex={-1}>
      <h3 className={styles.sectionLabel}>{t(`${detailsKey}.${section}`)}</h3>
      <dl className={styles.toolFacts}>
        {facts.slice(0, count).map(({ label, value }) => {
          const text = typeof value === "string" ? firstLinePreview(value) : String(value);
          return (
            <div className={styles.toolFact} key={label}>
              <dt className={styles.technicalValue}>{label}</dt>
              <dd className={styles.technicalValue}>{text || '""'}</dd>
            </div>
          );
        })}
      </dl>
      {next > 0 && (
        <Button
          color="primary"
          variant="text"
          size="2xs"
          type="button"
          onClick={(event) => {
            if (count + FIELD_PAGE_SIZE >= facts.length)
              event.currentTarget.closest("section")?.focus({ preventScroll: true });
            setCount((visible) => visible + FIELD_PAGE_SIZE);
          }}
        >
          {t("rework.chatTrace.showMore", { count: next })}
        </Button>
      )}
    </section>
  );
}

function ToolTable({ table }: { table: ToolResultTable }) {
  const { t } = useTranslation();
  const title = t(`${detailsKey}.preview`);
  return (
    <section className={styles.toolSection}>
      <h3 className={styles.sectionLabel}>{title}</h3>
      <div className={styles.tableFrame} role="region" aria-label={title} tabIndex={0}>
        <table className={styles.resultTable}>
          <thead>
            <tr>
              {table.columns.map((column, index) => (
                <th scope="col" key={index} className={styles.technicalValue}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, index) => (
              <tr key={index}>
                {row.map((cell, column) => (
                  <td key={column} className={styles.technicalValue}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.rowCount > table.rows.length && (
        <p className={styles.metaInfo}>
          {t("rework.chatTrace.tabular.queryPreview", {
            count: table.rows.length,
            total: table.rowCount,
            shortened: "",
            copy: "",
          })}
        </p>
      )}
      {table.columnCount > table.columns.length && (
        <p className={styles.metaInfo}>
          {t("rework.chatTrace.tabular.moreColumns", { count: table.columnCount - table.columns.length })}
        </p>
      )}
    </section>
  );
}

function RecordedToolDetail({
  entry,
  decoded,
  messages,
  pendingNotice,
}: {
  entry: Extract<TraceEntry, { kind: "combo" }>;
  decoded: ReturnType<typeof decodeToolResult>;
  messages?: ChatMessage[];
  pendingNotice: ReactNode;
}) {
  const { t } = useTranslation();
  const { attachmentNames } = useTraceDrawer();
  const [showAllSlides, setShowAllSlides] = useState(false);
  const projection = useMemo(
    () => projectToolDetail(entry, decoded, messages, attachmentNames),
    [entry, decoded, messages, attachmentNames],
  );
  const corpusName = useCorpusDocumentName(
    entry,
    projection.request.some(({ label }) => label === "file_name"),
  );
  const { slides } = projection;
  const remainingSlides = Math.max(0, (slides?.length ?? 0) - INITIAL_SLIDE_COUNT);
  const failure = toolFailureDetail(entry);
  const sql = failure?.sql;
  const inactive = inactiveHitlStatus(entry);
  const rowArgument = inactive ? null : primaryToolArgument(entry);
  const isComplementary = ({ label, value }: DetailFact) =>
    (rowArgument?.label !== label || !rowArgument.value || rowArgument.value !== value) &&
    (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean");
  const result = projection.result.filter(isComplementary);
  const shownResult = new Map(result.map(({ label, value }) => [label, value]));
  const request = projection.request.filter(
    (fact) =>
      isComplementary(fact) && (sql == null || fact.label !== "sql") && shownResult.get(fact.label) !== fact.value,
  );
  if (corpusName) request.unshift({ label: "file_name", value: corpusName });
  const failed = entry.result && !toolResultOk(entry.result);
  const isSummary = entry.result && !failed && isSummarizeDocumentTool(toolName(entry.call));

  return (
    <div className={styles.detail}>
      <ToolFacts section="request" facts={request} />
      {typeof sql === "string" && <SqlQueryBlock sql={sql} />}
      {!entry.result ? (
        pendingNotice
      ) : failed ? (
        <div className={styles.errorBox}>
          {isCancelledByUser(entry)
            ? t(`${detailsKey}.messages.cancelled`)
            : (failure?.error ?? t(failure?.errorKey ?? "rework.chatTrace.failure.unknown"))}
        </div>
      ) : (
        <>
          <ToolFacts section="result" facts={result} />
          {projection.summary && <ToolNotice message={projection.summary} />}
          {projection.notice && <ToolNotice message={projection.notice} />}
          {projection.excerpt && (
            <section className={styles.toolSection}>
              <h3 className={styles.sectionLabel}>{t(`${detailsKey}.preview`)}</h3>
              <p className={styles.toolExcerpt}>{projection.excerpt}</p>
            </section>
          )}
          {projection.table && <ToolTable table={projection.table} />}
          {slides && (
            <section className={styles.toolSection} aria-label={t(`${detailsKey}.preview`)} tabIndex={-1}>
              <h3 className={styles.sectionLabel}>{t(`${detailsKey}.preview`)}</h3>
              <DeckSlideList slides={showAllSlides ? slides : slides.slice(0, INITIAL_SLIDE_COUNT)} />
              {!showAllSlides && remainingSlides > 0 && (
                <Button
                  color="primary"
                  variant="text"
                  size="2xs"
                  type="button"
                  onClick={(event) => {
                    event.currentTarget.closest("section")?.focus({ preventScroll: true });
                    setShowAllSlides(true);
                  }}
                >
                  {t("rework.chatTrace.showMore", { count: remainingSlides })}
                </Button>
              )}
            </section>
          )}
          {isSummary && (
            <div className={styles.markdown}>
              <MarkdownRenderer text={decoded.content} />
            </div>
          )}
          {!projection.summary &&
            !projection.notice &&
            !projection.excerpt &&
            !projection.table &&
            !slides &&
            !result.length &&
            !isSummary && <ToolNotice message="noResultDetails" />}
        </>
      )}
    </div>
  );
}

/** Dispatches a tool-result entry to the richest view its content shape supports. */
function ToolDetail({
  entry,
  messages,
  status,
}: {
  entry: Extract<TraceEntry, { kind: "combo" }>;
  messages?: ChatMessage[];
  status: ReturnType<typeof toolStatusKey>;
}) {
  const name = toolName(entry.call);
  const slug = detailToolName(name);
  const raw = entry.result ? toolResultContent(entry.result) : "";
  const ok = entry.result ? toolResultOk(entry.result) : false;
  const decoded = useMemo(() => (ok ? decodeToolResult(raw) : { content: raw, payload: undefined }), [ok, raw]);
  const { content, payload } = decoded;
  const data =
    payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
  const sqlResult = useMemo(() => asSqlQueryResult(data), [data]);
  const pendingNotice = entry.result ? null : <ToolNotice message={status === "running" ? "pending" : status} />;
  const webKind = webResearchToolKind(name);
  const webResult = webKind && entry.result ? parseWebResearchResult(content) : null;
  if (webKind && ((!entry.result && !inactiveHitlStatus(entry)) || webResult?.kind === "error" || (ok && webResult))) {
    return (
      <WebResearchToolDetail
        kind={webKind}
        target={webResearchTarget(webKind, toolArgs(entry.call)).value}
        result={webResult}
        pendingNotice={pendingNotice}
      />
    );
  }
  if (name === "ask_user" && (!entry.result || ok)) {
    const summary = messages ? hitlAnswerSummaryForTool(messages, entry.call) : null;
    if (summary) return <HitlChoiceRecap summary={summary} />;
  }
  const callKey = JSON.stringify([entry.call.session_id, entry.call.exchange_id, toolCallId(entry.call)]);
  const recorded = (
    <RecordedToolDetail
      key={callKey}
      entry={entry}
      decoded={decoded}
      messages={messages}
      pendingNotice={pendingNotice}
    />
  );
  if (!ok) return recorded;
  if (tabularToolKind(name)) {
    const tabular = parseTabularTraceResult(name, content);
    return tabular ? (
      <TabularToolDetail
        key={callKey}
        data={tabular}
        documentName={
          tabular.kind === "markdown" && messages
            ? findTabularDocumentName(messages, tabular.documentUid, toolCallId(entry.call))
            : null
        }
      />
    ) : (
      <RecordedToolDetail
        key={callKey}
        entry={entry}
        decoded={{ content, payload: undefined }}
        messages={messages}
        pendingNotice={pendingNotice}
      />
    );
  }
  if (sqlResult)
    return <SqlToolDetail key={callKey} data={sqlResult} content={isTabularQueryTool(name) ? raw : undefined} />;
  let ragResult = asRagSearchResult(data);
  if (!ragResult && ["find_similar_passages", "knowledge_similarity_search", "similarity_search"].includes(slug)) {
    ragResult = asRagSearchResult({ query: data?.anchor, hits: data?.hits });
  }
  if (!ragResult && ["search_documents_using_vectorization", "similarity_search"].includes(slug)) {
    const hits = Array.isArray(payload) ? payload : unwrapToolResult(data, content);
    const args = toolArgs(entry.call);
    const query = args.question ?? args.anchor;
    if (Array.isArray(hits) && typeof query === "string") ragResult = asRagSearchResult({ query, hits });
  }
  if (ragResult) return <RagToolDetail data={ragResult} />;
  if (isDocumentTreeTool(name)) {
    const tree = parseDocumentTreeTrace(content);
    if (tree) return <DocumentTreeDetail key={toolCallId(entry.call)} data={tree} />;
    const historical = historicalDocumentTreeText(content);
    if (historical)
      return (
        <div className={styles.detail}>
          <CodeBlock code={historical} />
        </div>
      );
  }
  return recorded;
}

/** Detail view for a turn-crash error entry: the raw error message (the same
 *  text shown in the transient toast), in an error-styled block. */
function ErrorDetail({ entry }: { entry: TraceEntry }) {
  const text = detailTextForEntry(entry);
  return (
    <div className={styles.detail}>
      <div className={styles.errorDetailBox}>{text}</div>
    </div>
  );
}

export function TraceDetailDrawer({
  entry,
  messages,
  turnOpen = true,
  pendingToolCallIds,
  onClose,
}: TraceDetailDrawerProps) {
  const { t } = useTranslation();
  const label = entry ? entryLabel(entry, (key) => t(key)) : "";
  const isError = entry?.kind === "solo" && statusForEntry(entry) === "error";
  const toolStatus = entry?.kind === "combo" ? toolStatusKey(entry, turnOpen, pendingToolCallIds) : null;
  const toolLatency =
    entry?.kind === "combo" && entry.result && !isCancelledByUser(entry)
      ? formatLatencyMs(toolResultLatencyMs(entry.result))
      : "";

  return (
    <InlineDrawer
      open={entry !== null}
      tourAnchor={TOUR_ANCHORS.chatTraceDetails}
      onClose={onClose}
      closeLabel={t("common.close")}
      title={label}
      titleAccessory={
        toolStatus ? (
          <>
            <span className={styles.statusBadge} data-status={toolStatus}>
              {t(`rework.chatTrace.toolStatus.${toolStatus}`)}
            </span>
            {toolLatency && (
              <span
                className={styles.latencyBadge}
                aria-label={t("rework.chatTrace.executionTime", { duration: toolLatency })}
              >
                {toolLatency}
              </span>
            )}
          </>
        ) : undefined
      }
      layout="overlay"
      width="720px"
    >
      {entry &&
        (isError ? (
          <ErrorDetail entry={entry} />
        ) : entry.kind === "combo" ? (
          <ToolDetail entry={entry} messages={messages} status={toolStatusKey(entry, turnOpen, pendingToolCallIds)} />
        ) : (
          <TextDetail entry={entry} />
        ))}
    </InlineDrawer>
  );
}
