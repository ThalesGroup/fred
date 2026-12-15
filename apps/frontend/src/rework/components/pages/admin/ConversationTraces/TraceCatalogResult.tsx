// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton";
import {
  type ConversationTraceSummary,
  type TraceCatalogTurnFailure,
  useListConversationTraceFailuresQuery,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { errorOutcomes, type OutcomeFilter } from "./traceCatalogFilters";
import { TRACE_TRANSLATION_PREFIX, TraceOutcomeBadge } from "./traceControls";
import styles from "./ConversationTraces.module.css";

type FailureAnchor = { sessionId: string; badge: HTMLElement; cell: HTMLElement; pinned: boolean; keyboard: boolean };
const POPUP_SPACING = 6;
const VIEWPORT_MARGIN = 8;

export function useTraceCatalogFailures() {
  const id = useId();
  const [anchor, setAnchor] = useState<FailureAnchor>();
  const hoverTimer = useRef<number | undefined>(undefined);
  const cancelHover = useCallback(() => window.clearTimeout(hoverTimer.current), []);
  const close = useCallback(() => {
    cancelHover();
    setAnchor(undefined);
  }, [cancelHover]);

  useEffect(() => cancelHover, [cancelHover]);

  function open(
    sessionId: string,
    badge: HTMLElement,
    cell: HTMLElement,
    source: "hover" | "focus" | "click" | "keyboard",
  ) {
    cancelHover();
    const pinned = source === "click" || source === "keyboard";
    const activate = () => {
      if (!badge.isConnected) return;
      setAnchor((current) => {
        if (!pinned && current?.pinned) return current;
        if (pinned && current?.badge === badge && current.pinned) return undefined;
        return { sessionId, badge, cell, pinned, keyboard: source === "keyboard" };
      });
    };
    if (source === "hover") hoverTimer.current = window.setTimeout(activate, 120);
    else activate();
  }

  function scheduleHide() {
    cancelHover();
    hoverTimer.current = window.setTimeout(() => setAnchor((current) => (current?.pinned ? current : undefined)), 240);
  }

  return { id, anchor, open, cancelHover, scheduleHide, close };
}

type FailurePopup = ReturnType<typeof useTraceCatalogFailures>;

function opensDiagnostics(outcome: OutcomeFilter) {
  return outcome === "content_policy_blocked" || outcome === "disconnected" || errorOutcomes.includes(outcome);
}

export function TraceCatalogResult({ row, popup }: { row: ConversationTraceSummary; popup: FailurePopup }) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const cell = useRef<HTMLDivElement>(null);
  const displayedOutcomes = row.outcomes?.length
    ? row.outcomes
    : [row.chat_stream_end ?? row.failure_category ?? row.outcome];
  const recoveredErrors =
    (row.has_diagnostics ?? Boolean(row.last_error_at)) && !displayedOutcomes.some(opensDiagnostics);

  function renderBadge(outcome: OutcomeFilter, policyStatus?: 400 | 422 | null) {
    const key = policyStatus == null ? outcome : `${outcome}:${policyStatus}`;
    if (!recoveredErrors && !opensDiagnostics(outcome)) {
      return <TraceOutcomeBadge key={key} outcome={outcome} />;
    }
    const expanded = popup.anchor?.sessionId === row.session_id && popup.anchor.badge.dataset.catalogBadge === key;
    return (
      <button
        key={key}
        className={styles.failureTrigger}
        type="button"
        data-catalog-badge={key}
        aria-expanded={expanded}
        aria-controls={expanded ? popup.id : undefined}
        onMouseEnter={(event) => cell.current && popup.open(row.session_id, event.currentTarget, cell.current, "hover")}
        onMouseLeave={popup.scheduleHide}
        onFocus={(event) => cell.current && popup.open(row.session_id, event.currentTarget, cell.current, "focus")}
        onBlur={popup.scheduleHide}
        onClick={(event) =>
          cell.current &&
          popup.open(row.session_id, event.currentTarget, cell.current, event.detail === 0 ? "keyboard" : "click")
        }
      >
        <TraceOutcomeBadge outcome={outcome} contentPolicyHttpStatus={policyStatus} />
      </button>
    );
  }

  return (
    <div className={styles.catalogMetadata} ref={cell}>
      <div className={styles.chips}>
        {displayedOutcomes.map((outcome) =>
          outcome === "content_policy_blocked" && row.content_policy_http_statuses?.length
            ? row.content_policy_http_statuses.map((status) => renderBadge(outcome, status))
            : renderBadge(outcome),
        )}
      </div>
      {row.availability !== "captured" && row.availability !== "partial" && (
        <small>{t(`evidence.${row.availability}`)}</small>
      )}
    </div>
  );
}

function groupFailures(failures: TraceCatalogTurnFailure[]) {
  const turns = new Map<string, TraceCatalogTurnFailure[]>();
  for (const failure of failures) {
    const turn = turns.get(failure.exchange_id);
    if (turn) turn.push(failure);
    else turns.set(failure.exchange_id, [failure]);
  }
  return [...turns.entries()];
}

export function TraceCatalogFailurePopup({ popup }: { popup: FailurePopup }) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const { anchor, close, cancelHover, scheduleHide, id } = popup;
  const panel = useRef<HTMLDivElement>(null);
  const failures = useListConversationTraceFailuresQuery(
    { sessionId: anchor?.sessionId ?? "" },
    { skip: !anchor, refetchOnMountOrArgChange: 60 },
  );
  const closeAndRestoreFocus = useCallback(() => {
    if (panel.current?.contains(document.activeElement)) anchor?.badge.focus({ preventScroll: true });
    close();
  }, [anchor, close]);

  useLayoutEffect(() => {
    if (!anchor || !panel.current) return;
    const element = panel.current;
    let scroller = anchor.cell.parentElement;
    while (scroller && !["auto", "scroll"].includes(window.getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    const reposition = () => {
      const badge = anchor.badge.getBoundingClientRect();
      const bounds = scroller?.getBoundingClientRect();
      const topBoundary = Math.max(bounds?.top ?? 0, 0);
      const bottomBoundary = Math.min(bounds?.bottom ?? window.innerHeight, window.innerHeight);
      if (!anchor.badge.isConnected || badge.bottom <= topBoundary || badge.top >= bottomBoundary) {
        close();
        return;
      }
      const left = Math.max(
        VIEWPORT_MARGIN,
        Math.min(anchor.cell.getBoundingClientRect().left, window.innerWidth - element.offsetWidth - VIEWPORT_MARGIN),
      );
      element.style.setProperty(
        "--failure-popup-available-height",
        `${Math.max(0, badge.top - POPUP_SPACING - VIEWPORT_MARGIN)}px`,
      );
      element.style.left = `${left}px`;
      element.style.top = `${Math.max(VIEWPORT_MARGIN, badge.top - element.offsetHeight - POPUP_SPACING)}px`;
      element.style.visibility = "visible";
    };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(reposition);
    observer?.observe(element);
    observer?.observe(anchor.cell);
    reposition();
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [anchor, close, failures.currentData]);

  useLayoutEffect(() => {
    if (anchor?.keyboard) panel.current?.focus({ preventScroll: true });
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeAndRestoreFocus();
    }
    function handlePointer(event: PointerEvent) {
      if (!(event.target instanceof Node)) return;
      if (!panel.current?.contains(event.target) && !anchor?.badge.contains(event.target)) close();
    }
    document.addEventListener("keydown", handleKey);
    document.addEventListener("pointerdown", handlePointer);
    return () => {
      document.removeEventListener("keydown", handleKey);
      document.removeEventListener("pointerdown", handlePointer);
    };
  }, [anchor, close, closeAndRestoreFocus]);

  if (!anchor) return null;
  const groups = groupFailures(failures.currentData ?? []);
  return createPortal(
    <div
      ref={panel}
      className={styles.failurePopup}
      id={id}
      role="region"
      tabIndex={-1}
      aria-labelledby={`${id}-heading`}
      onMouseEnter={cancelHover}
      onMouseLeave={scheduleHide}
      onFocus={cancelHover}
      onBlur={scheduleHide}
    >
      <div className={styles.failurePopupHeader}>
        <strong id={`${id}-heading`}>{t("failures.title")}</strong>
        <IconButton
          variant="icon"
          size="2xs"
          icon={{ category: "outlined", type: "close" }}
          aria-label={t("failures.close")}
          onClick={closeAndRestoreFocus}
        />
      </div>
      <div className={styles.failurePopupBody} aria-live="polite" tabIndex={0}>
        {failures.isError ? (
          <p role="alert">{t("failures.error")}</p>
        ) : failures.isFetching && !failures.currentData ? (
          <p>{t("loading")}</p>
        ) : groups.length === 0 ? (
          <p>{t("failures.empty")}</p>
        ) : (
          groups.map(([exchangeId, errors]) => (
            <div className={styles.failureTurn} key={exchangeId}>
              <strong>
                {errors[0].turn_number == null
                  ? t("failures.unknownTurn")
                  : t("turnNumber", { number: errors[0].turn_number })}
              </strong>
              <div>
                {errors.map(({ outcome, http_status }) => (
                  <TraceOutcomeBadge key={`${outcome}:${http_status}`} outcome={outcome} httpStatus={http_status} />
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>,
    document.body,
  );
}
