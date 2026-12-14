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

import { useRef } from "react";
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
} from "../../../../../utils/traceUtils";
import { useCorpusDocumentName, useTraceDrawer } from "../traceDrawerContext";
import { HitlAnswerSummary } from "../../HitlAnswerSummary/HitlAnswerSummary";
import type { HitlAnswerSummary as Summary } from "@rework/utils/hitlAnswerSummary";
import { readDocumentTraceName, readDocumentTraceProgress } from "@rework/utils/toolDetailProjection";
import styles from "./TraceEntryRow.module.css";
import { skillPresentation } from "@rework/utils/skillPresentation";

interface TraceEntryRowProps {
  entry: TraceEntry;
  /** 1-based activity step number. Null for ordinary notes/errors. */
  index?: number | null;
  /** call_ids of every tool call currently gated behind an unanswered HITL prompt, if any — see statusForEntry(). */
  pendingToolCallIds?: readonly string[] | null;
  hitlAnswerSummary?: Summary;
  searchMatch?: boolean;
  selected?: boolean;
}

function DotStatus({ status }: { status: TraceStatus }) {
  return <span className={`${styles.dot} ${styles[`dot_${status}`]}`} aria-label={status} />;
}

export function TraceEntryRow({
  entry,
  index = null,
  pendingToolCallIds,
  hitlAnswerSummary,
  searchMatch,
  selected,
}: TraceEntryRowProps) {
  const { t } = useTranslation();
  const { openTrace, conversationMessages, attachmentNames } = useTraceDrawer();
  const rowRef = useRef<HTMLDivElement>(null);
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
        className={`${styles.row} ${styles.skillRow}`}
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
  // The turn-crash line is a solo error-channel entry (execution_error). A
  // failed or user-cancelled TOOL is a combo whose result is an error — those
  // keep the red status dot but their own label/text, not the crash wording.
  const isCrashLine = entry.kind === "solo" && status === "error";
  const isCancelled = isCancelledByUser(entry);
  const inactive = inactiveHitlStatus(entry);
  const rowText = inactive
    ? t(`rework.hitlPrompt.${inactive}`)
    : primary ||
      (isCancelled
        ? t("rework.chatTrace.cancelledByUser")
        : isAwaitingConfirmation
          ? t("rework.chatTrace.awaitingConfirmation")
          : isPending
            ? t("rework.chatTrace.running")
            : isCrashLine
              ? t("rework.chatTrace.turnFailed")
              : "");
  const readProgress = readDocumentTraceProgress(entry);
  const readProgressText = readProgress ? t(`rework.chatTrace.documentReadProgress.${readProgress.part}`) : "";
  const readPositionText = readProgress
    ? t("rework.chatTrace.documentReadProgress.position", {
        position: Math.round((readProgress.startPercent + readProgress.endPercent) / 2),
      })
    : "";
  const accessibleText = [documentName || primary, documentName ? rowText : "", readProgressText, readPositionText]
    .filter(Boolean)
    .join(". ");

  // Safe result metadata distinguishes repeated calls with the same label.
  const discriminator = readProgress ? null : toolDiscriminator(entry);
  const discriminatorText = discriminator
    ? `${t(`rework.chatTrace.${discriminator.kind}`, { count: discriminator.count })}${discriminator.partial ? ` · ${t("rework.chatTrace.tabular.partialResult")}` : ""}`
    : readProgressText;

  return (
    <div
      ref={rowRef}
      className={`${styles.row} ${hitlAnswerSummary ? styles.hasAnswer : ""}`}
      role="button"
      tabIndex={0}
      aria-current={selected || undefined}
      aria-label={`${index !== null ? `${index}. ` : ""}${label}${accessibleText ? `: ${accessibleText}` : ""}${hitlAnswerSummary ? `. ${hitlAnswerSummary.question}: ${hitlAnswerSummary.skipped ? t("rework.hitlPrompt.skipped") : (hitlAnswerSummary.answer ?? "")}` : ""}`}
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
        <DotStatus status={status} />

        {/* Always rendered, empty for unnumbered notes, so the label of every
            row starts at the same x whether or not it carries a step number. */}
        <span className={styles.index} aria-hidden="true">
          {index ?? ""}
        </span>
      </div>

      <span className={`${styles.label} ${isCrashLine ? styles.errorText : ""}`}>{label}</span>

      {discriminatorText && (
        <span
          className={`${styles.discriminator} ${readProgress ? styles.documentDetail : ""}`}
          title={readProgress ? readProgressText : undefined}
        >
          {readProgress && (
            <svg className={styles.documentReadTrack} viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
              <rect className={styles.documentTrackBase} width="100" height="4" rx="2" />
              <line
                className={styles.documentTrackPassage}
                x1={readProgress.startPercent}
                x2={readProgress.endPercent}
                y1="2"
                y2="2"
                strokeWidth="4"
                strokeLinecap="round"
              />
            </svg>
          )}
          {discriminatorText}
        </span>
      )}

      <span
        className={`${styles.primary} ${documentName ? styles.documentName : ""} ${isPending || isAwaitingConfirmation ? styles.primaryPending : ""} ${isPending ? styles.primaryRunning : ""} ${isCrashLine ? styles.errorText : ""}`}
        title={documentName || undefined}
      >
        {documentName || rowText}
      </span>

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
