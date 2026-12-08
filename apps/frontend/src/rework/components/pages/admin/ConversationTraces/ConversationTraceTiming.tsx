// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { useTranslation } from "react-i18next";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  ConversationTraceTurn,
  OtlpTraceSpan,
  TraceHttpAttempt,
  TraceModelCall,
  TraceSseFrameMarker,
  TraceSseLane,
  TraceToolCall,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { TRACE_TRANSLATION_PREFIX, traceElapsedFormatter } from "./traceControls";
import { type SsePageRequest, useSseFramePages } from "./useSseFramePages";
import styles from "./ConversationTraceTiming.module.css";

export type TraceCall =
  | { kind: "llm"; ref: string; attempt?: TraceHttpAttempt; model?: TraceModelCall }
  | { kind: "tool"; ref: string; tool: TraceToolCall };

type CallTiming = {
  ref: string;
  kind: TraceCall["kind"];
  name?: string | null;
  duration?: number;
  start?: number;
  end?: number;
  llmGapMs?: number;
  clock?: "stream" | "wall";
};

type Phase = { start: number; end: number; kind: "silence" | "reasoning" | "text" | "tool" };

const traceSsePageSize = 256;
const maxTimingIndexPages = 8;
const phaseKinds: Phase["kind"][] = ["silence", "reasoning", "text", "tool"];

function nonnegative(value: number) {
  return Number.isFinite(value) && value >= 0;
}

export function useTraceTimingEvidence(
  sessionId: string | undefined,
  turn: ConversationTraceTurn | undefined,
  calls: TraceCall[],
  includeFrames: boolean,
) {
  const args =
    sessionId && turn && turn.availability !== "history_only" && calls.some(({ kind }) => kind === "llm")
      ? { sessionId, exchangeId: turn.exchange_id }
      : skipToken;
  const query = enhancedControlPlaneApi.useListConversationTraceSseSegmentsQuery(args, {
    refetchOnMountOrArgChange: true,
  });
  useRefetchOnWindowFocus(query.refetch, args === skipToken);
  const segments = query.error ? undefined : query.currentData;
  const lanes = useMemo(
    () => new Map(segments?.flatMap(({ provider }) => provider.map((lane) => [lane.ref, lane]))),
    [segments],
  );
  const exchangeId = turn?.exchange_id;
  const requests = useMemo(() => {
    const wanted: SsePageRequest[] = [];
    if (!includeFrames || !sessionId || !exchangeId) return wanted;
    // The full index is necessary to distinguish a final reply from a later reasoning or tool chunk.
    // The Flux SSE tab can still page through long captures interactively.
    const outgoing = segments?.flatMap((segment) => (segment.outgoing ? [segment.outgoing] : [])) ?? [];
    for (const lane of [...lanes.values(), ...outgoing]) {
      if (lane.availability !== "captured" || lane.frame_count <= 0) continue;
      const pages = Math.ceil(lane.frame_count / traceSsePageSize);
      if (wanted.length + pages > maxTimingIndexPages) continue;
      for (let page = 0; page < pages; page++) {
        wanted.push({ sessionId, exchangeId, ref: lane.ref, page, shared: false });
      }
    }
    return wanted;
  }, [includeFrames, sessionId, exchangeId, lanes, segments]);
  const index = useSseFramePages(requests);
  return { lanes, segments, ...index };
}

export function traceCallTimings(
  turn: ConversationTraceTurn,
  calls: TraceCall[],
  spans: OtlpTraceSpan[] | undefined,
  evidence: Pick<ReturnType<typeof useTraceTimingEvidence>, "lanes" | "segments">,
): CallTiming[] {
  const { lanes, segments } = evidence;
  const laneSegment = new Map(segments?.flatMap(({ provider }, index) => provider.map(({ ref }) => [ref, index])));
  const byModel = new Map<string, OtlpTraceSpan>();
  const byTool = new Map<string, OtlpTraceSpan>();
  for (const span of spans ?? []) {
    for (const attribute of span.attributes ?? []) {
      if (attribute.key === "fred.call.id") byModel.set(attribute.value.stringValue, span);
      if (attribute.key === "fred.evidence.ref") byTool.set(attribute.value.stringValue, span);
    }
  }
  const attemptCounts = new Map<string, number>();
  for (const call of calls) {
    if (call.kind === "llm" && call.attempt) {
      const id = call.attempt.call_id;
      attemptCounts.set(id, (attemptCounts.get(id) ?? 0) + 1);
    }
  }
  const turnStart = Date.parse(turn.started_at);
  const spanOffset = (time?: string) => {
    if (!time || !/^\d+$/.test(time) || !Number.isFinite(turnStart)) return undefined;
    const value = Number(BigInt(time) - BigInt(turnStart) * 1_000_000n) / 1_000_000;
    return nonnegative(value) ? value : undefined;
  };
  const timings = calls.map((call): CallTiming => {
    const lane = call.kind === "llm" ? lanes.get(call.ref) : undefined;
    const modelId = call.kind === "llm" ? (call.attempt?.call_id ?? call.model?.call_id) : undefined;
    const span =
      call.kind === "tool"
        ? byTool.get(call.ref)
        : modelId && (attemptCounts.get(modelId) ?? 0) <= 1
          ? byModel.get(modelId)
          : undefined;
    const wallStart = spanOffset(span?.startTimeUnixNano);
    const wallEnd = spanOffset(span?.endTimeUnixNano);
    const hasWallTime = wallStart != null && wallEnd != null && wallEnd >= wallStart;
    const useStream = Boolean(
      lane &&
        nonnegative(lane.started_ms) &&
        nonnegative(lane.end_ms) &&
        lane.end_ms >= lane.started_ms &&
        (lane.frame_count > 0 || !hasWallTime),
    );
    const clock = useStream ? "stream" : hasWallTime ? "wall" : undefined;
    const start = clock === "stream" ? lane?.started_ms : clock === "wall" ? wallStart : undefined;
    const end = clock === "stream" ? lane?.end_ms : clock === "wall" ? wallEnd : undefined;
    const reported = call.kind === "tool" ? call.tool.duration_ms : call.attempt?.duration_ms;
    const duration =
      start != null && end != null ? end - start : reported != null && nonnegative(reported) ? reported : undefined;
    return {
      ref: call.ref,
      kind: call.kind,
      name: call.kind === "tool" ? call.tool.tool_name : (call.attempt?.model ?? call.model?.model),
      start,
      end,
      duration,
      clock,
    };
  });

  // Span timestamps are wall clock. SSE offsets start at runtime stream headers
  // (or execution start), so they must not be subtracted from span timestamps.
  const stream = timings.filter(({ clock }) => clock === "stream").sort((a, b) => a.start! - b.start!);
  const wall = timings.filter(({ clock }) => clock === "wall").sort((a, b) => a.start! - b.start!);
  const models = timings.filter(({ kind }) => kind === "llm");
  if (models.every(({ clock }) => clock && clock === models[0]?.clock)) {
    models.sort((a, b) => a.start! - b.start!);
  }
  for (let index = 1; index < models.length; index += 1) {
    const current = models[index];
    const before = models[index - 1];
    if (
      current.clock === before.clock &&
      current.start != null &&
      before.end != null &&
      current.start >= before.end &&
      (current.clock === "wall" || laneSegment.get(current.ref) === laneSegment.get(before.ref))
    ) {
      current.llmGapMs = current.start - before.end;
    }
  }
  return [...stream, ...wall, ...timings.filter(({ clock }) => !clock)];
}

function modelPhases(timing: CallTiming, lane: TraceSseLane | undefined, frames: TraceSseFrameMarker[]): Phase[] {
  const { start, end } = timing;
  if (timing.clock !== "stream" || !lane || start == null || end == null || frames.length !== lane.frame_count)
    return [];
  const first = frames.find((frame) => phaseKinds.includes(frame.kind as Phase["kind"]));
  if (!first) return [];
  const signalEnd = Math.min(end, lane.end_ms);
  const boundaries: { start: number; kind: Phase["kind"] }[] = [{ start, kind: "silence" }];
  for (const { at_ms, kind } of frames) {
    if (kind !== "reasoning" && kind !== "text" && kind !== "tool") continue;
    if (at_ms < start || at_ms > signalEnd || boundaries[boundaries.length - 1]?.kind === kind) continue;
    boundaries.push({ start: at_ms, kind });
  }
  if (boundaries.length <= 1) return [];
  const last = boundaries[boundaries.length - 1];
  const terminal = frames.find(
    ({ kind, at_ms }) => (kind === "done" || kind === "error") && at_ms > (last?.start ?? end),
  );
  const renderedEnd = Math.min(signalEnd, terminal?.at_ms ?? signalEnd);
  return boundaries.flatMap((boundary, index) => {
    const phaseEnd = boundaries[index + 1]?.start ?? renderedEnd;
    return phaseEnd > boundary.start ? [{ ...boundary, end: phaseEnd }] : [];
  });
}

function formatTimingClock(time: number, language: string) {
  if (!Number.isFinite(time)) return undefined;
  const options = {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  } as const;
  return new Intl.DateTimeFormat(language, options).format(time);
}

export function ConversationTraceTiming({
  turn,
  timings,
  evidence,
}: {
  turn: ConversationTraceTurn;
  timings: CallTiming[];
  evidence: ReturnType<typeof useTraceTimingEvidence>;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX + ".timing" });
  const locale = i18n.language;
  const elapsed = traceElapsedFormatter(locale);
  const clock = (offset: number | undefined) =>
    offset == null
      ? t("unavailable")
      : (formatTimingClock(Date.parse(turn.started_at) + offset, locale) ?? t("unavailable"));
  const [selectedRef, setSelectedRef] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const graphWidth = 1000;
  const duration = turn.duration_ms ?? undefined;
  const extent = Math.max(1, duration ?? 0, ...timings.map(({ end }) => end ?? 0));
  const x = (ms: number) => (ms * graphWidth) / extent;
  const selected = timings.find(({ ref }) => ref === selectedRef) ?? timings[0];
  const phases = new Map(
    timings.map((timing) => [
      timing.ref,
      modelPhases(
        timing,
        evidence.lanes.get(timing.ref),
        evidence.pages?.get(timing.ref)?.flatMap(({ frames }) => frames) ?? [],
      ),
    ]),
  );
  const shownKinds = new Set([...phases.values()].flatMap((set) => set.map(({ kind }) => kind)));
  const selectedFrames = selected ? evidence.pages?.get(selected.ref)?.flatMap(({ frames }) => frames) : undefined;
  const selectedStream = selected ? evidence.lanes.get(selected.ref) : undefined;
  const firstText =
    selectedStream && selectedFrames?.length === selectedStream.frame_count
      ? selectedFrames.find(({ kind }) => kind === "text")
      : undefined;
  const streamSegment = selectedStream && evidence.segments?.find(({ provider }) => provider.includes(selectedStream));
  const outgoingLane = streamSegment?.outgoing;
  const outgoingFrames = outgoingLane && evidence.pages?.get(outgoingLane.ref)?.flatMap(({ frames }) => frames);
  const firstOutgoing =
    outgoingLane && outgoingFrames?.length === outgoingLane.frame_count
      ? outgoingFrames.find(
          ({ at_ms, kind }) =>
            kind === "text" &&
            selectedStream &&
            at_ms >= selectedStream.started_ms &&
            at_ms <= selectedStream.end_ms &&
            streamSegment?.provider.every(
              (lane) => lane === selectedStream || at_ms < lane.started_ms || at_ms > lane.end_ms,
            ),
        )
      : undefined;
  const formatPosition = (value: number | undefined, relative: boolean) =>
    relative && value != null ? "+" + elapsed(value) : clock(value);
  const timeRange = (start?: number, end?: number, total?: number, turnRange = false, relative = false) => (
    <dl className={styles.range} data-selection={!turnRange}>
      <div>
        <dt>{t(turnRange ? "turnStart" : "start")}</dt>
        <dd>{formatPosition(start, relative)}</dd>
      </div>
      <div>
        <dt>{t(turnRange ? "turnDuration" : "duration")}</dt>
        <dd>{total == null ? t("unavailable") : elapsed(total)}</dd>
      </div>
      <div>
        <dt>{t(turnRange ? "turnEnd" : "end")}</dt>
        <dd>{formatPosition(end, relative)}</dd>
      </div>
    </dl>
  );

  function moveSelection(event: KeyboardEvent<HTMLDivElement>) {
    const direction =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? -1
          : 0;
    if (!direction || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey || !selected) return;
    event.preventDefault();
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-trace-timing-row]") ?? [])];
    const focused = rows.findIndex((row) => row === event.target);
    const nextIndex = (focused < 0 ? timings.indexOf(selected) : focused) + direction;
    const next = timings[nextIndex];
    if (!next) return;
    setSelectedRef(next.ref);
    rows[nextIndex]?.focus();
  }

  return (
    <div className={styles.timing} ref={list} data-trace-navigation="timing" onKeyDown={moveSelection}>
      {timeRange(0, duration, duration, true)}
      {timings.length > 0 && (
        <>
          {timings.map(({ ref, kind, name, start, end, clock: sourceClock, duration: length, llmGapMs }, index) => {
            const segments = phases.get(ref) ?? [];
            return (
              <div className={styles.event} key={ref}>
                {sourceClock && (index === 0 || timings[index - 1].clock !== sourceClock) && (
                  <div className={styles.scale}>
                    <span>{t(sourceClock === "wall" ? "wallClock" : "streamClock")}</span>
                    <div className={styles.ticks}>
                      {[0, 0.25, 0.5, 0.75, 1].map((fraction) => (
                        <span key={fraction}>{elapsed(extent * fraction)}</span>
                      ))}
                    </div>
                    <span>{t("measure")}</span>
                  </div>
                )}
                {llmGapMs != null && llmGapMs > 0 && start != null && (
                  <div className={styles.gap}>
                    <span>{t("llmGap")}</span>
                    <svg
                      className={styles.track}
                      viewBox={`0 0 ${graphWidth} 20`}
                      preserveAspectRatio="none"
                      aria-hidden="true"
                    >
                      <path d={`M${x(start - llmGapMs)} 6v8 M${x(start - llmGapMs)} 10H${x(start)} M${x(start)} 6v8`} />
                    </svg>
                    <strong>+{elapsed(llmGapMs)}</strong>
                  </div>
                )}
                <button
                  type="button"
                  className={styles.row}
                  data-trace-timing-row
                  aria-pressed={selected?.ref === ref}
                  onClick={() => setSelectedRef(ref)}
                >
                  <span className={styles.rowName}>
                    <b data-kind={kind}>{t(kind)}</b>
                    <span>{name || t("unavailable")}</span>
                  </span>
                  <svg
                    className={styles.track}
                    viewBox={`0 0 ${graphWidth} 20`}
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    {start != null &&
                      end != null &&
                      (segments.length ? (
                        segments.map((segment) => (
                          <rect
                            key={segment.start}
                            data-phase={segment.kind}
                            x={x(segment.start)}
                            y="6"
                            width={Math.max(1, x(segment.end - segment.start))}
                            height="8"
                          />
                        ))
                      ) : (
                        <rect data-kind={kind} x={x(start)} y="6" width={Math.max(2, x(end - start))} height="8" />
                      ))}
                  </svg>
                  <strong>{length == null ? t("unavailable") : elapsed(length)}</strong>
                </button>
              </div>
            );
          })}
          {shownKinds.size > 0 && (
            <ul className={styles.legend} aria-label={t("phases")}>
              {phaseKinds
                .filter((kind) => shownKinds.has(kind))
                .map((kind) => (
                  <li key={kind} data-phase={kind}>
                    {t(kind)}
                  </li>
                ))}
            </ul>
          )}
          {selected && (
            <div className={styles.readout}>
              <strong>
                {t(selected.kind === "llm" ? "modelCall" : "tool")}
                {selected.name ? " · " + selected.name : ""}
              </strong>
              {timeRange(selected.start, selected.end, selected.duration, false, selected.clock === "stream")}
              {firstText && selectedStream && firstText.at_ms >= selectedStream.started_ms && (
                <small>{t("firstText", { delay: elapsed(firstText.at_ms - selectedStream.started_ms) })}</small>
              )}
              {firstOutgoing && selectedStream && (
                <small>{t("firstOutgoing", { delay: elapsed(firstOutgoing.at_ms - selectedStream.started_ms) })}</small>
              )}
              {selectedStream &&
                selectedStream.frame_count > 0 &&
                selectedFrames?.length !== selectedStream.frame_count && (
                  <small>{t(evidence.isLoading ? "loadingPhases" : "phasesUnavailable")}</small>
                )}
            </div>
          )}
        </>
      )}
      {timings.length === 0 && <p className={styles.empty}>{t("noCalls")}</p>}
    </div>
  );
}
