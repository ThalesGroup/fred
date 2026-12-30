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

import { FilenameLabel } from "@shared/atoms/FilenameLabel/FilenameLabel";
import type { DocumentReadTraceStep } from "../../../../../utils/toolDetailProjection";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import Icon from "@shared/atoms/Icon/Icon";
import { useTranslation } from "react-i18next";
import type { TraceEntry, TraceStatus } from "../../../../../utils/traceUtils";
import { delegationStatusKey } from "../../../../../utils/agentDelegation";
import {
  delegationOf,
  entryLabel,
  readDocumentTarget,
  inactiveHitlStatus,
  isCancelledByUser,
  primaryTextForEntry,
  processEditSummary,
  secondaryTextForEntry,
  statusForEntry,
  skillLoadOf,
  toolDiscriminator,
} from "../../../../../utils/traceUtils";
import { executionFailureText, toolFailureDetail } from "../../../../../utils/toolFailureTrace";
import { useTraceDrawer } from "../traceDrawerContext";
import { HitlAnswerSummary } from "../../HitlAnswerSummary/HitlAnswerSummary";
import type { HitlAnswerSummary as Summary } from "@rework/utils/hitlAnswerSummary";
import styles from "./TraceEntryRow.module.css";
import { skillPresentation } from "@rework/utils/skillPresentation";

interface TraceEntryRowProps {
  selected?: boolean;
  entry: TraceEntry;
  entries?: TraceEntry[];
  readStep?: DocumentReadTraceStep;
  /** 1-based activity step number. Null for ordinary notes/errors. */
  index?: number | null;
  /** call_ids of every tool call currently gated behind an unanswered HITL prompt, if any — see statusForEntry(). */
  pendingToolCallIds?: readonly string[] | null;
  hitlAnswerSummary?: Summary;
  searchMatch?: boolean;
}

function DotStatus({ status }: { status: TraceStatus }) {
  return <span className={`${styles.dot} ${styles[`dot_${status}`]}`} aria-label={status} />;
}

export function TraceEntryRow({
  entry,
  entries: turnEntries = [],
  readStep,
  index = null,
  pendingToolCallIds,
  hitlAnswerSummary,
  searchMatch,
  selected,
}: TraceEntryRowProps) {
  const { t } = useTranslation();
  const { openTrace, entries = turnEntries, messages, openDelegation } = useTraceDrawer();
  const target = entry.kind === "combo" ? readDocumentTarget(entry, entries, messages) : null;
  const readCue = readStep ? t(`rework.chatTrace.readDocument.${readStep}`) : "";
  const status = statusForEntry(entry, pendingToolCallIds);
  const label =
    target?.kind === "folder"
      ? t("rework.chatTrace.readDocument.folderAction")
      : entryLabel(entry, (key, values) => t(key, values), target ? undefined : entries);
  const primary = processEditSummary(entry, (key, values) => t(key, values)) ?? primaryTextForEntry(entry);
  const secondary = secondaryTextForEntry(entry);
  const skill = entry.kind === "solo" ? skillLoadOf(entry.message) : null;
  const skillDisplay = skill ? skillPresentation(t, skill) : null;
  if (skill) {
    const SkillRow = openTrace ? "button" : "div";
    return (
      <Tooltip content={skillDisplay.description || skill.name} asChild>
        <SkillRow
          {...(openTrace ? { type: "button" as const, onClick: () => openTrace(entry) } : {})}
          aria-current={selected || undefined}
          className={`${styles.row} ${styles.skillRow} ${openTrace ? "" : styles.inert}`}
          aria-label={openTrace ? `${index !== null ? `${index}. ` : ""}${label}: ${skillDisplay.title}` : undefined}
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
        </SkillRow>
      </Tooltip>
    );
  }
  const isPending = status === "pending";
  const isAwaitingConfirmation = status === "awaiting_confirmation";
  // The turn-crash line is a solo error-channel entry (execution_error). A
  // failed or user-cancelled TOOL is a combo whose result is an error — those
  // keep the red status dot but their own label/text, not the crash wording.
  const isCrashLine = entry.kind === "solo" && status === "error";
  const isCancelled = isCancelledByUser(entry);
  // Another agent's stop is said in plain words, not as a tool failure.
  const delegation = delegationOf(entry);
  const delegationStatus = delegation ? delegationStatusKey(delegation.status) : null;
  const childSessionId = delegation?.childSessionId ?? null;
  // A delegate call that ran opens what the other agent did, which holds the brief
  // and the answer; the row's one action, so no button sits inside a button.
  const openExchange =
    childSessionId && openDelegation
      ? () =>
          openDelegation({
            childSessionId,
            agentName: delegation?.agentName ?? null,
            ...(delegation?.snapshot ? { snapshot: delegation.snapshot } : {}),
          })
      : null;
  const open = openExchange ?? (openTrace ? () => openTrace(entry) : null);
  const failure = entry.kind === "combo" && !isCancelled && !delegation ? toolFailureDetail(entry) : null;
  const reason = isCrashLine
    ? (executionFailureText(entry) ?? t("rework.chatTrace.failure.unexpected"))
    : failure?.tableReadFailed
      ? t("rework.chatTrace.failure.tableRead")
      : failure
        ? (failure.error ?? failure.message ?? t("rework.chatTrace.failure.unexpected"))
        : "";
  const failureText = failure?.status ? `HTTP ${failure.status} · ${reason}` : reason;

  // Safe result metadata distinguishes repeated calls with the same label.
  const discriminator = toolDiscriminator(entry);
  const discriminatorText = discriminator
    ? `${t(`rework.chatTrace.${discriminator.kind}`, { count: discriminator.count })}${discriminator.partial ? ` · ${t("rework.chatTrace.tabular.partialResult")}` : ""}`
    : "";

  return (
    <div
      aria-current={selected || undefined}
      className={`${styles.row} ${target || readCue ? styles.documentRow : ""} ${hitlAnswerSummary || failureText ? styles.hasAnswer : ""} ${open ? "" : styles.inert}`}
      role={open ? "button" : undefined}
      tabIndex={open ? 0 : undefined}
      // An inert row is read from its visible text: a plain element takes no name.
      aria-label={
        open
          ? `${index !== null ? `${index}. ` : ""}${label}${readCue ? ` ${readCue}` : ""}${target ? `: ${target.name}` : ""}${primary ? `: ${primary}` : ""}${delegationStatus ? `: ${t(delegationStatus)}` : ""}${failureText ? `: ${failureText}` : ""}${hitlAnswerSummary ? `. ${hitlAnswerSummary.question}: ${hitlAnswerSummary.skipped ? t("rework.hitlPrompt.skipped") : (hitlAnswerSummary.answer ?? "")}` : ""}${openExchange ? `. ${t("rework.chatTrace.delegation.open")}` : ""}`
          : undefined
      }
      onClick={open ?? undefined}
      onKeyDown={
        open
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                open();
              }
            }
          : undefined
      }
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

      {target || readCue ? (
        <span className={styles.documentLabel}>
          <span className={styles.readHeading}>
            <span className={styles.label}>{label}</span>
            {readCue && <span className={styles.readCue}>{readCue}</span>}
          </span>
          {target && (
            <span className={styles.documentName} title={target.name}>
              <FilenameLabel name={target.name} />
            </span>
          )}
        </span>
      ) : (
        <span className={`${styles.label} ${isCrashLine ? styles.errorText : ""}`}>{label}</span>
      )}

      {/* Next to "Asked <agent>": this row opens the other agent's exchange, not the step details. */}
      {openExchange && (
        <span className={styles.exchangeIcon}>
          <Icon category="outlined" type="forum" />
        </span>
      )}

      {discriminatorText && <span className={styles.discriminator}>{discriminatorText}</span>}

      <span
        className={`${styles.primary} ${isPending || isAwaitingConfirmation ? styles.primaryPending : ""} ${isPending ? styles.primaryRunning : ""} ${isCrashLine ? styles.errorText : ""}`}
      >
        {inactiveHitlStatus(entry)
          ? t(`rework.hitlPrompt.${inactiveHitlStatus(entry)}`)
          : primary ||
            (delegationStatus
              ? t(delegationStatus)
              : isCancelled
                ? t("rework.chatTrace.cancelledByUser")
                : isAwaitingConfirmation
                  ? t("rework.chatTrace.awaitingConfirmation")
                  : isPending
                    ? t("rework.chatTrace.running")
                    : isCrashLine
                      ? t("rework.chatTrace.turnFailed")
                      : "")}
      </span>

      {/* A cancelled tool never ran — its latency is meaningless, so drop it. */}
      {secondary && !isCancelled && <span className={styles.secondary}>{secondary}</span>}
      {failureText && <div className={styles.failureText}>{failureText}</div>}
      {hitlAnswerSummary && (
        <div className={styles.answerWrap}>
          <HitlAnswerSummary summary={hitlAnswerSummary} inTrace searchMatch={searchMatch} />
        </div>
      )}
    </div>
  );
}
