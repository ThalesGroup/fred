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

import { memo, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { TraceEntry, TraceStatus } from "../../../../../utils/traceUtils";
import {
  entryLabel,
  inactiveHitlStatus,
  isCancelledByUser,
  primaryTextForEntry,
  secondaryTextForEntry,
  statusForEntry,
  skillLoadOf,
  toolDiscriminator,
  toolStatusKey,
  traceEntryKey,
} from "../../../../../utils/traceUtils";
import { useCorpusDocumentName, useTraceDrawer } from "../traceDrawerContext";
import { ToolActivityIcon, ToolActivityLabel } from "../ToolActivityLabel";
import type { ToolActivityTiming } from "../ToolActivityLabel";
import { ToolTraceIcon } from "../ToolTraceIcon";
import { HitlAnswerSummary } from "../../HitlAnswerSummary/HitlAnswerSummary";
import type { HitlAnswerSummary as Summary } from "@rework/utils/hitlAnswerSummary";
import { readDocumentTraceName, type DocumentReadTraceStep } from "@rework/utils/toolDetailProjection";
import styles from "./TraceEntryRow.module.css";
import { skillPresentation } from "@rework/utils/skillPresentation";

interface TraceEntryRowProps {
  entry: TraceEntry;
  /** 1-based step number. Null reserves the slot in replay; omit for unnumbered chat rows. */
  index?: number | null;
  documentReadStep?: DocumentReadTraceStep;
  /** call_ids of every tool call currently gated behind an unanswered HITL prompt, if any — see statusForEntry(). */
  pendingToolCallIds?: readonly string[] | null;
  hitlAnswerSummary?: Summary;
  searchMatch?: boolean;
  selected?: boolean;
  presentation?: "timeline" | "flat" | "compact";
  turnOpen?: boolean;
  toolActivity?: ToolActivityTiming;
  focusReturnId?: string;
  onRowDetached?: (row: HTMLElement) => void;
}

function DotStatus({ status }: { status: TraceStatus }) {
  return <span className={`${styles.dot} ${styles[`dot_${status}`]}`} aria-label={status} />;
}

export const TraceEntryRow = memo(function TraceEntryRow({
  entry,
  index,
  documentReadStep,
  pendingToolCallIds,
  hitlAnswerSummary,
  searchMatch,
  selected,
  presentation = "timeline",
  turnOpen = true,
  toolActivity,
  focusReturnId,
  onRowDetached,
}: TraceEntryRowProps) {
  const { t } = useTranslation();
  const { openTrace, conversationMessages, attachmentNames } = useTraceDrawer();
  const rowRef = useRef<HTMLElement>(null);
  const setRowRef = useCallback(
    (row: HTMLElement | null) => {
      rowRef.current = row;
      if (row && onRowDetached)
        return () => {
          onRowDetached(row);
          rowRef.current = null;
        };
    },
    [onRowDetached],
  );
  const flat = presentation !== "timeline";
  const compact = presentation === "compact";
  const status = statusForEntry(entry, pendingToolCallIds);
  const inlineStatusText =
    flat && entry.kind === "combo"
      ? t(`rework.chatTrace.toolStatus.${toolStatusKey(entry, turnOpen, pendingToolCallIds)}`)
      : "";
  const label = entryLabel(entry, (key) => t(key));
  const recordedName = compact ? undefined : readDocumentTraceName(entry, conversationMessages, attachmentNames);
  const corpusName = useCorpusDocumentName(entry, compact || Boolean(recordedName), rowRef);
  const documentName = recordedName || corpusName;
  const primary = compact ? "" : primaryTextForEntry(entry);
  const secondary = flat && entry.kind === "combo" ? "" : secondaryTextForEntry(entry);
  const rowClass = `${styles.row}${flat ? ` ${styles.flatRow}` : ""}${compact ? ` ${styles.compactRow}` : ""}`;
  const skill = entry.kind === "solo" ? skillLoadOf(entry.message) : null;
  const skillDisplay = skill ? skillPresentation(t, skill) : null;
  const numberPrefix = !flat && typeof index === "number" ? `${index}. ` : "";
  if (skill)
    return (
      <button
        ref={setRowRef}
        type="button"
        data-trace-entry-key={traceEntryKey(entry)}
        data-focus-return-id={focusReturnId}
        className={`${rowClass} ${styles.rowButton}`}
        aria-current={selected || undefined}
        aria-label={`${numberPrefix}${label}: ${skillDisplay.title}`}
        title={skillDisplay.description || skill.name}
        onClick={() => openTrace(entry)}
      >
        <span className={styles.marker}>
          {flat ? <ToolTraceIcon entry={entry} /> : <DotStatus status="ok" />}
          {!flat && index !== undefined && (
            <span className={styles.index} aria-hidden="true">
              {index ?? ""}
            </span>
          )}
        </span>
        <span className={styles.label}>{label}</span>
        <span className={styles.primary}>{skillDisplay.title}</span>
        <span className={styles.secondary}>
          {t(
            skill.origin === "user"
              ? "chatbot.skills.originUser"
              : skill.child
                ? "chatbot.skills.originChild"
                : "chatbot.skills.originAgent",
          )}
        </span>
      </button>
    );
  const isPending = status === "pending";
  const isAwaitingConfirmation = status === "awaiting_confirmation";
  // Only solo errors use the turn failure wording.
  const isCrashLine = entry.kind === "solo" && status === "error";
  const isCancelled = isCancelledByUser(entry);
  const inactive = inactiveHitlStatus(entry);
  const rowText = compact
    ? ""
    : inactive
      ? t(`rework.hitlPrompt.${inactive}`)
      : primary ||
        (inlineStatusText
          ? ""
          : isCancelled
            ? t("rework.chatTrace.cancelledByUser")
            : isAwaitingConfirmation
              ? t("rework.chatTrace.awaitingConfirmation")
              : isPending
                ? t("rework.chatTrace.running")
                : isCrashLine
                  ? t("rework.chatTrace.turnFailed")
                  : "");
  const readStepText = documentReadStep ? t(`rework.chatTrace.documentReadStep.${documentReadStep}`) : "";
  const accessibleText = [readStepText, documentName || primary, documentName ? rowText : ""]
    .filter(Boolean)
    .join(". ");

  // Safe result metadata distinguishes repeated calls with the same label.
  const discriminator = compact || documentReadStep ? null : toolDiscriminator(entry);
  const discriminatorText = discriminator
    ? `${t(`rework.chatTrace.${discriminator.kind}`, { count: discriminator.count })}${discriminator.partial ? ` · ${t("rework.chatTrace.tabular.partialResult")}` : ""}`
    : readStepText;
  const showDocumentNameBelow = Boolean(documentReadStep && documentName);
  const marker = flat ? <ToolTraceIcon entry={entry} /> : <DotStatus status={status} />;
  const toolLabel = toolActivity ? (
    <ToolActivityLabel label={label} className={styles.label} {...toolActivity} />
  ) : (
    <span className={`${styles.label} ${isCrashLine ? styles.errorText : ""}`}>{label}</span>
  );
  const inlineStatus = inlineStatusText && <span className={styles.toolStatus}>{inlineStatusText}</span>;
  const toolDetail = discriminatorText && (
    <span
      className={`${styles.discriminator}${documentReadStep ? ` ${styles.documentDetail} ${styles.documentReadCue}` : ""}`}
      title={readStepText || undefined}
    >
      {discriminatorText}
    </span>
  );
  const primaryContent = (
    <span
      className={`${styles.primary} ${documentName ? styles.documentName : ""} ${isPending || isAwaitingConfirmation ? styles.primaryPending : ""} ${isPending && !flat ? styles.primaryRunning : ""} ${isCrashLine ? styles.errorText : ""}`}
      title={documentName || undefined}
    >
      {documentName || rowText}
    </span>
  );
  return (
    <div
      ref={setRowRef}
      data-trace-entry-key={traceEntryKey(entry)}
      data-focus-return-id={focusReturnId}
      className={`${rowClass} ${hitlAnswerSummary ? styles.hasAnswer : ""} ${showDocumentNameBelow ? styles.documentReadRow : ""}`}
      role="button"
      tabIndex={0}
      aria-current={selected || undefined}
      aria-label={`${numberPrefix}${label}${accessibleText ? `: ${accessibleText}` : ""}${inlineStatusText ? `. ${inlineStatusText}` : ""}${hitlAnswerSummary ? `. ${hitlAnswerSummary.question}: ${hitlAnswerSummary.skipped ? t("rework.hitlPrompt.skipped") : (hitlAnswerSummary.answer ?? "")}` : ""}`}
      onClick={() => openTrace(entry)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openTrace(entry);
        }
      }}
    >
      <div className={styles.marker}>
        {toolActivity ? (
          <ToolActivityIcon label={label} {...toolActivity}>
            {marker}
          </ToolActivityIcon>
        ) : (
          marker
        )}
        {!flat && index !== undefined && (
          <span className={styles.index} aria-hidden="true">
            {index ?? ""}
          </span>
        )}
      </div>

      {showDocumentNameBelow ? (
        <span className={styles.documentReadLines}>
          <span className={styles.documentReadLine}>
            {toolLabel}
            {inlineStatus}
            {toolDetail}
          </span>
          {primaryContent}
        </span>
      ) : (
        <>
          {toolLabel}
          {inlineStatus}
          {toolDetail}
          {!compact && primaryContent}
        </>
      )}

      {documentName && rowText && (
        <span className={`${styles.secondary} ${styles.documentDetail}`} title={rowText}>
          {rowText}
        </span>
      )}
      {/* A cancelled tool never ran — its latency is meaningless, so drop it. */}
      {secondary && !isCancelled && <span className={styles.secondary}>{secondary}</span>}
      {hitlAnswerSummary && (
        <div className={styles.answerWrap}>
          <HitlAnswerSummary summary={hitlAnswerSummary} inTrace searchMatch={searchMatch} />
        </div>
      )}
    </div>
  );
});
