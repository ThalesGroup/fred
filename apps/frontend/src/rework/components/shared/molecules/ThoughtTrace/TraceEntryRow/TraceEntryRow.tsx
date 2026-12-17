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

import { useCallback, useRef } from "react";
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
  traceEntryKey,
} from "../../../../../utils/traceUtils";
import { useCorpusDocumentName, useTraceDrawer } from "../traceDrawerContext";
import { ToolActivityLabel } from "../ToolActivityLabel";
import type { ToolActivityTiming } from "../ToolActivityLabel";
import { HitlAnswerSummary } from "../../HitlAnswerSummary/HitlAnswerSummary";
import type { HitlAnswerSummary as Summary } from "@rework/utils/hitlAnswerSummary";
import { readDocumentTraceName, type DocumentReadTraceStep } from "@rework/utils/toolDetailProjection";
import styles from "./TraceEntryRow.module.css";
import { skillPresentation } from "@rework/utils/skillPresentation";

interface TraceEntryRowProps {
  entry: TraceEntry;
  /** 1-based activity step number. Null for ordinary notes/errors. */
  index?: number | null;
  documentReadStep?: DocumentReadTraceStep;
  /** call_ids of every tool call currently gated behind an unanswered HITL prompt, if any — see statusForEntry(). */
  pendingToolCallIds?: readonly string[] | null;
  hitlAnswerSummary?: Summary;
  searchMatch?: boolean;
  selected?: boolean;
  toolStatus?: ToolStatusPresentation;
  toolActivity?: ToolActivityTiming;
  onRowDetached?: (row: HTMLDivElement) => void;
}

type TraceDotStatus = TraceStatus | "active" | "muted";

export interface ToolStatusPresentation {
  label: string;
  dot?: TraceDotStatus;
  showInline: boolean;
}

export function DotStatus({ status, label = status }: { status: TraceDotStatus; label?: string }) {
  return <span className={`${styles.dot} ${styles[`dot_${status}`]}`} aria-label={label} />;
}

export function TraceEntryRow({
  entry,
  index = null,
  documentReadStep,
  pendingToolCallIds,
  hitlAnswerSummary,
  searchMatch,
  selected,
  toolStatus,
  toolActivity,
  onRowDetached,
}: TraceEntryRowProps) {
  const { t } = useTranslation();
  const { openTrace, conversationMessages, attachmentNames } = useTraceDrawer();
  const rowRef = useRef<HTMLDivElement>(null);
  const setRowRef = useCallback(
    (row: HTMLDivElement | null) => {
      rowRef.current = row;
      if (!row || !onRowDetached) return;
      return () => {
        onRowDetached(row);
        rowRef.current = null;
      };
    },
    [onRowDetached],
  );
  const status = statusForEntry(entry, pendingToolCallIds);
  const label = entryLabel(entry, (key) => t(key));
  const recordedName = readDocumentTraceName(entry, conversationMessages, attachmentNames);
  const corpusName = useCorpusDocumentName(entry, Boolean(recordedName), rowRef);
  const documentName = recordedName || corpusName;
  const primary = primaryTextForEntry(entry);
  const secondary = secondaryTextForEntry(entry);
  const skill = entry.kind === "solo" ? skillLoadOf(entry.message) : null;
  const skillDisplay = skill ? skillPresentation(t, skill) : null;
  if (skill)
    return (
      <button
        type="button"
        className={`${styles.row} ${styles.rowButton}`}
        aria-current={selected || undefined}
        aria-label={`${index !== null ? `${index}. ` : ""}${label}: ${skillDisplay.title}`}
        title={skillDisplay.description || skill.name}
        onClick={() => openTrace(entry)}
      >
        <span className={styles.marker}>
          <DotStatus status="ok" />
          <span className={styles.index} aria-hidden="true">
            {index ?? ""}
          </span>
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
  const isAttempt = toolStatus !== undefined && toolStatus.dot === undefined;
  const inactive = inactiveHitlStatus(entry);
  const rowText = inactive
    ? t(`rework.hitlPrompt.${inactive}`)
    : primary ||
      (isAttempt || toolStatus?.showInline
        ? ""
        : isCancelled
          ? t("rework.chatTrace.cancelledByUser")
          : isAwaitingConfirmation
            ? t("rework.chatTrace.awaitingConfirmation")
            : isPending
              ? (toolStatus?.label ?? t("rework.chatTrace.running"))
              : isCrashLine
                ? t("rework.chatTrace.turnFailed")
                : "");
  const readStepText = documentReadStep ? t(`rework.chatTrace.documentReadStep.${documentReadStep}`) : "";
  const accessibleText = [readStepText, documentName || primary, documentName ? rowText : ""]
    .filter(Boolean)
    .join(". ");

  // Safe result metadata distinguishes repeated calls with the same label.
  const discriminator = documentReadStep ? null : toolDiscriminator(entry);
  const discriminatorText = discriminator
    ? `${t(`rework.chatTrace.${discriminator.kind}`, { count: discriminator.count })}${discriminator.partial ? ` · ${t("rework.chatTrace.tabular.partialResult")}` : ""}`
    : readStepText;
  const showDocumentNameBelow = Boolean(documentReadStep && documentName);
  const toolLabel = toolActivity ? (
    <ToolActivityLabel label={label} className={styles.label} {...toolActivity} />
  ) : (
    <span className={`${styles.label} ${isCrashLine ? styles.errorText : ""}`}>{label}</span>
  );
  const inlineStatus = toolStatus?.showInline && (
    <span className={`${styles.discriminator} ${styles.toolStatus}`}>{toolStatus.label}</span>
  );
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
      className={`${styles.primary} ${documentName ? styles.documentName : ""} ${isPending || isAwaitingConfirmation ? styles.primaryPending : ""} ${isPending ? styles.primaryRunning : ""} ${isCrashLine ? styles.errorText : ""}`}
      title={documentName || undefined}
    >
      {documentName || rowText}
    </span>
  );
  return (
    <div
      ref={setRowRef}
      data-trace-entry-key={traceEntryKey(entry)}
      className={`${styles.row} ${isAttempt ? styles.attemptRow : ""} ${hitlAnswerSummary ? styles.hasAnswer : ""} ${showDocumentNameBelow ? styles.documentReadRow : ""}`}
      role="button"
      tabIndex={0}
      aria-current={selected || undefined}
      aria-label={`${index !== null ? `${index}. ` : ""}${label}${accessibleText ? `: ${accessibleText}` : ""}${toolStatus ? `. ${toolStatus.label}` : ""}${hitlAnswerSummary ? `. ${hitlAnswerSummary.question}: ${hitlAnswerSummary.skipped ? t("rework.hitlPrompt.skipped") : (hitlAnswerSummary.answer ?? "")}` : ""}`}
      onClick={() => openTrace(entry)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openTrace(entry);
        }
      }}
    >
      {/* Own gap from .row's, so the marker cluster (dot + number) can sit
          closer together than the wider spacing before the label. */}
      <div className={styles.marker}>
        {!isAttempt && <DotStatus status={toolStatus?.dot ?? status} label={toolStatus?.label} />}

        {/* Always rendered, empty for unnumbered notes, so the label of every
            row starts at the same x whether or not it carries a step number. */}
        <span className={styles.index} aria-hidden="true">
          {index ?? ""}
        </span>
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
          {primaryContent}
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
}
