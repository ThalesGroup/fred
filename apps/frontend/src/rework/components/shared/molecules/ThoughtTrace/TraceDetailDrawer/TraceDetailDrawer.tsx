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

import { useAnswerLinkRenderer } from "@shared/molecules/MarkdownRenderer/useAnswerLinkRenderer";
import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import type { ChatMessage } from "../../../../../../slices/runtime/runtimeOpenApi";
import { CodeBlock } from "../../CodeBlock/CodeBlock";
import { hitToSource } from "@rework/utils/conversationUtils";
import { SourcesPanel } from "../../SourcesPanel/SourcesPanel";
import { InlineDrawer } from "../../InlineDrawer/InlineDrawer";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { HitlChoiceRecap } from "../../HitlAnswerSummary/HitlChoiceRecap";
import { hitlAnswerSummaryForTool } from "@rework/utils/hitlAnswerSummary";
import { MarkdownRenderer, MarkdownImageLabel } from "../../MarkdownRenderer/MarkdownRenderer";
import type {
  ConversationFileFact,
  RagSearchResult,
  SqlQueryResult,
  TraceDocumentRef,
  TraceEntry,
} from "../../../../../utils/traceUtils";
import {
  PHASE_LABELS,
  asRagSearchResult,
  asSqlQueryResult,
  conversationFileFacts,
  detailTextForEntry,
  displayedFilePath,
  entryLabel,
  formatLatencyMs,
  inactiveHitlStatus,
  isCancelledByUser,
  isDocumentTreeTool,
  isReadDocumentTool,
  isSummarizeDocumentTool,
  phaseKeyForEntry,
  readDocumentTarget,
  resolveTraceDocument,
  sourceForEntry,
  statusForEntry,
  thoughtExtras,
  toolArgs,
  toolCallId,
  toolName,
  toolResultContent,
  toolResultLatencyMs,
  toolResultOk,
} from "../../../../../utils/traceUtils";
import {
  parseTabularTraceResult,
  tabularToolKind,
  previewTabularRows,
  isTabularQueryTool,
} from "../../../../../utils/tabularTrace";
import { parseWebResearchResult, webResearchTarget, webResearchToolKind } from "../../../../../utils/webResearchTrace";
import { decodeToolDetail, projectToolDetail, type ToolFact } from "../../../../../utils/toolDetailProjection";
import phaseStyles from "../phaseBadge.module.css";
import { formatSqlForDisplay } from "./formatSqlForDisplay";
import { executionFailureText, toolFailureDetail, type ToolFailureDetail } from "../../../../../utils/toolFailureTrace";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { formatBytes } from "@shared/utils/formatBytes";
import { useCopyConfirmation } from "../../../../../core/hooks/useCopyConfirmation";
import { writeRichClipboard } from "../../../../../utils/clipboardUtils";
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
  /** The conversation's entries, which name the documents a step targeted. */
  entries?: TraceEntry[];
  onClose: () => void;
  localLinksAsText?: boolean;
}

/** Pretty, markdown-rendered view for reasoning / note text entries. */
function TextDetail({ entry, localLinksAsText }: { entry: TraceEntry; localLinksAsText: boolean }) {
  const linkRenderer = useAnswerLinkRenderer();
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
          <MarkdownRenderer
            text={text}
            linkRenderer={linkRenderer}
            streaming={isStreaming}
            externalImagesAsLinks
            localLinksAsText={localLinksAsText}
            diagramsAsCode={localLinksAsText}
            imageRenderer={localLinksAsText ? MarkdownImageLabel : undefined}
          />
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
  const rowCount = data.truncated
    ? t("rework.chatTrace.partialRows", { count: data.rows.length })
    : t("rework.chatTrace.rows", { count: data.rows.length });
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
function RagToolDetail({ data, localLinksAsText }: { data: RagSearchResult; localLinksAsText: boolean }) {
  return (
    <div className={styles.detail}>
      <p className={styles.detailTitle}>{data.query}</p>
      {data.hits.length ? (
        <SourcesPanel sources={data.hits.map(hitToSource)} readOnly={localLinksAsText} />
      ) : (
        <ToolNotice message="emptyResult" />
      )}
    </div>
  );
}

/** Curated view for the on-demand document summarizer: the generated summary as prose. */
function SummarizeDocumentDetail({ text, localLinksAsText }: { text: string; localLinksAsText: boolean }) {
  const linkRenderer = useAnswerLinkRenderer();
  return (
    <div className={styles.detail}>
      <div className={styles.markdown}>
        <MarkdownRenderer
          text={text}
          linkRenderer={linkRenderer}
          externalImagesAsLinks
          localLinksAsText={localLinksAsText}
          diagramsAsCode={localLinksAsText}
          imageRenderer={localLinksAsText ? MarkdownImageLabel : undefined}
        />
      </div>
    </div>
  );
}

/** Curated view for read_document: what was read, never its text or uid. */
function ReadDocumentDetail({ target }: { target: TraceDocumentRef | null }) {
  const { t } = useTranslation();
  return (
    <div className={styles.detail}>
      <div className={`${styles.toolSection} ${styles.documentTarget}`}>
        <p className={styles.sectionLabel}>{t(`rework.chatTrace.readDocument.${target?.kind ?? "document"}`)}</p>
        <p className={styles.detailTitle}>{target?.name ?? t("rework.chatTrace.readDocument.unnamed")}</p>
        {target?.folder && <p className={styles.metaInfo}>{target.folder}</p>}
      </div>
    </div>
  );
}

/** Curated view for conversation filesystem tools: what the call named, never the file text. */
function ConversationFileDetail({ facts }: { facts: ConversationFileFact[] }) {
  const { t, i18n } = useTranslation();
  return (
    <div className={styles.detail}>
      {facts.map((fact) => (
        <div key={fact.label} className={styles.toolSection}>
          <p className={styles.sectionLabel}>{t(`rework.chatTrace.conversationFile.${fact.label}`)}</p>
          {("bytes" in fact
            ? [formatBytes(fact.bytes, i18n.language)]
            : fact.values.map((value) => displayedFilePath(value, t))
          ).map((value, index) => (
            <p key={index} className={styles.detailTitle}>
              {value}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}

const DETAILS_KEY = "rework.chatTrace.toolDetail";

function ToolFacts({ section, facts }: { section: "request" | "result"; facts: ToolFact[] }) {
  const { t } = useTranslation();
  if (!facts.length) return null;
  return (
    <section className={styles.toolSection}>
      <h3 className={styles.sectionLabel}>{t(`${DETAILS_KEY}.${section}`)}</h3>
      <dl className={styles.toolFacts}>
        {facts.map(({ label, value }) => (
          <div className={styles.toolFact} key={label}>
            <dt>{t(`${DETAILS_KEY}.fields.${label}`)}</dt>
            <dd>
              {value === null
                ? t(`${DETAILS_KEY}.noValue`)
                : typeof value === "boolean"
                  ? t(`${DETAILS_KEY}.${value ? "yes" : "no"}`)
                  : value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ToolNotice({ message }: { message: string }) {
  const { t } = useTranslation();
  return <p className={styles.metaInfo}>{t(`${DETAILS_KEY}.messages.${message}`)}</p>;
}

/** Recorded business facts for tools without a richer result view. */
function RecordedToolDetail({
  entry,
  entries,
  messages,
}: {
  entry: Extract<TraceEntry, { kind: "combo" }>;
  entries: TraceEntry[];
  messages?: ChatMessage[];
}) {
  const { t } = useTranslation();
  const projection = projectToolDetail(entry, entries, messages);
  return (
    <div className={styles.detail}>
      <ToolFacts
        section="request"
        facts={
          isReadDocumentTool(toolName(entry.call)) && readDocumentTarget(entry, entries, messages)
            ? projection.request.filter(({ label }) => label !== "file_name" && label !== "folder")
            : projection.request
        }
      />
      <ToolFacts section="result" facts={projection.result} />
      {projection.notice && <ToolNotice message={projection.notice} />}
      {projection.excerpt && (
        <section className={styles.toolSection}>
          <h3 className={styles.sectionLabel}>{t(`${DETAILS_KEY}.preview`)}</h3>
          <p className={styles.toolExcerpt}>{projection.excerpt}</p>
        </section>
      )}
      {!projection.result.length && !projection.excerpt && !projection.notice && (
        <ToolNotice message="noResultDetails" />
      )}
    </div>
  );
}

function FailedToolDetail({ detail }: { detail: ToolFailureDetail }) {
  const { t } = useTranslation();
  const { copied, confirmCopied } = useCopyConfirmation();
  const { sql, ...argumentsWithoutSql } = detail.arguments ?? {};
  const argumentsToDisplay = Object.entries(
    typeof sql === "string" ? argumentsWithoutSql : (detail.arguments ?? {}),
  ).map(([label, value]) => ({ label, value }));
  return (
    <div className={styles.detail}>
      {typeof sql === "string" && <SqlQueryBlock sql={sql} />}
      <ToolFacts section="request" facts={argumentsToDisplay} />
      <div className={styles.toolSection}>
        <p className={styles.sectionLabel}>
          {t(detail.declined ? "rework.hitlPrompt.refused" : "rework.chatTrace.failure.error")}
        </p>
        <div className={detail.declined ? styles.declinedBox : styles.errorBox}>
          {detail.declined
            ? t("rework.chatTrace.failure.declined")
            : (detail.error ?? detail.message ?? t("rework.chatTrace.failure.unexpected"))}
          {detail.tableReadFailed && <p>{t("rework.chatTrace.failure.tableRead")}</p>}
        </div>
        {detail.setting && (
          <p className={styles.failureMeta}>
            {t("rework.chatTrace.failure.setting")} <code className={styles.failureSetting}>{detail.setting}</code>{" "}
            {t("rework.chatTrace.failure.settingOwner")}
          </p>
        )}
        {detail.status !== null && (
          <p className={styles.failureMeta}>{t("rework.chatTrace.failure.httpStatus", { status: detail.status })}</p>
        )}
        {detail.reference && (
          <div className={styles.failureReference}>
            <span className={styles.failureMeta}>{t("rework.chatTrace.failure.reference")}</span>
            <code className={styles.failureReferenceValue}>{detail.reference}</code>
            <IconButton
              variant="icon"
              size="small"
              icon={{ category: "outlined", type: copied ? "check_circle" : "content_copy" }}
              aria-label={t(
                copied ? "rework.chatTrace.failure.referenceCopied" : "rework.chatTrace.failure.copyReference",
              )}
              onClick={() => {
                void writeRichClipboard("", detail.reference ?? "").then((ok) => {
                  if (ok) confirmCopied();
                });
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** Dispatches a tool-result entry to the richest view its content shape supports. */
function ToolDetail({
  entry,
  entries,
  messages,
  localLinksAsText,
}: {
  entry: Extract<TraceEntry, { kind: "combo" }>;
  entries: TraceEntry[];
  messages?: ChatMessage[];
  localLinksAsText: boolean;
}) {
  const decoded = useMemo(() => decodeToolDetail(entry.result ? toolResultContent(entry.result) : ""), [entry.result]);
  const data = decoded.data;
  const sqlResult = useMemo(() => asSqlQueryResult(data), [data]);
  const failure = toolFailureDetail(entry);
  const webKind = webResearchToolKind(toolName(entry.call));
  const webResult = webKind && entry.result ? parseWebResearchResult(decoded.content) : null;
  if (toolName(entry.call) === "ask_user") {
    const summary = messages ? hitlAnswerSummaryForTool(messages, entry.call) : null;
    if (summary) return <HitlChoiceRecap summary={summary} />;
  }
  if (!entry.result) return <ToolNotice message={inactiveHitlStatus(entry) ?? "pending"} />;
  // A bare-named MCP `web_search` with another payload shape keeps the generic view.
  if (webKind && (webResult?.kind === "error" || (!failure && (webResult || !entry.result)))) {
    return (
      <WebResearchToolDetail
        kind={webKind}
        target={webResearchTarget(webKind, toolArgs(entry.call))}
        result={webResult}
        localLinksAsText={localLinksAsText}
      />
    );
  }
  if (failure) return <FailedToolDetail detail={failure} />;
  if (tabularToolKind(toolName(entry.call))) {
    const tabular =
      entry.result && toolResultOk(entry.result)
        ? parseTabularTraceResult(toolName(entry.call), decoded.content)
        : null;
    return tabular ? (
      <TabularToolDetail
        key={toolCallId(entry.call)}
        data={tabular}
        localLinksAsText={localLinksAsText}
        documentName={
          tabular.kind === "markdown"
            ? (resolveTraceDocument(entries, tabular.documentUid, toolCallId(entry.call))?.name ?? null)
            : null
        }
      />
    ) : (
      <RecordedToolDetail entry={entry} entries={entries} messages={messages} />
    );
  }
  const fileFacts = conversationFileFacts(entry);
  if (fileFacts) return <ConversationFileDetail facts={fileFacts} />;
  if (sqlResult)
    return (
      <SqlToolDetail
        key={JSON.stringify([entry.call.session_id, entry.call.exchange_id, toolCallId(entry.call)])}
        data={sqlResult}
        content={isTabularQueryTool(toolName(entry.call)) ? decoded.content : undefined}
      />
    );
  const ragResult = asRagSearchResult(data);
  if (ragResult) return <RagToolDetail data={ragResult} localLinksAsText={localLinksAsText} />;
  const name = toolName(entry.call);
  if (isReadDocumentTool(name))
    return (
      <div className={styles.detail}>
        <ReadDocumentDetail target={readDocumentTarget(entry, entries, messages)} />
        <RecordedToolDetail entry={entry} entries={entries} messages={messages} />
      </div>
    );
  if (entry.result && isSummarizeDocumentTool(name)) {
    return <SummarizeDocumentDetail text={decoded.content} localLinksAsText={localLinksAsText} />;
  }
  if (entry.result && isDocumentTreeTool(name) && toolResultOk(entry.result)) {
    const tree = parseDocumentTreeTrace(decoded.content);
    if (tree) return <DocumentTreeDetail key={toolCallId(entry.call)} data={tree} />;
    const historical = historicalDocumentTreeText(decoded.content);
    if (historical)
      return (
        <div className={styles.detail}>
          <CodeBlock code={historical} />
        </div>
      );
  }
  return <RecordedToolDetail entry={entry} entries={entries} messages={messages} />;
}

/** The platform's sentence for the person, preserved in history. */
function ErrorDetail({ entry }: { entry: TraceEntry }) {
  const { t } = useTranslation();
  const text = executionFailureText(entry) ?? t("rework.chatTrace.failure.unexpected");
  return (
    <div className={styles.detail}>
      <div className={styles.errorDetailBox}>{text}</div>
    </div>
  );
}

export function TraceDetailDrawer({
  entry,
  messages,
  entries = [],
  onClose,
  localLinksAsText = false,
}: TraceDetailDrawerProps) {
  const { t } = useTranslation();
  const target = entry?.kind === "combo" ? readDocumentTarget(entry, entries, messages) : null;
  const label =
    target?.kind === "folder"
      ? t("rework.chatTrace.readDocument.folderAction")
      : entry
        ? entryLabel(entry, (key, values) => t(key, values), target ? undefined : entries)
        : "";
  const isError = entry?.kind === "solo" && statusForEntry(entry) === "error";
  const toolStatus =
    entry?.kind === "combo"
      ? isCancelledByUser(entry)
        ? "cancelled"
        : (inactiveHitlStatus(entry) ??
          (!entry.result ? "running" : toolResultOk(entry.result) ? "success" : "failure"))
      : null;
  const toolLatency = entry?.kind === "combo" && entry.result ? formatLatencyMs(toolResultLatencyMs(entry.result)) : "";

  return (
    <InlineDrawer
      open={entry !== null}
      tourAnchor={TOUR_ANCHORS.chatTraceDetails}
      onClose={onClose}
      title={label}
      titleAccessory={
        toolStatus ? (
          <>
            <span className={styles.statusBadge} data-status={toolStatus}>
              {t(
                toolStatus === "cancelled"
                  ? "rework.chatTrace.cancelledByUser"
                  : `rework.chatTrace.toolStatus.${toolStatus}`,
              )}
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
          <ToolDetail entry={entry} entries={entries} messages={messages} localLinksAsText={localLinksAsText} />
        ) : (
          <TextDetail entry={entry} localLinksAsText={localLinksAsText} />
        ))}
    </InlineDrawer>
  );
}
