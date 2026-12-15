// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import { skipToken } from "@reduxjs/toolkit/query";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { type KeyboardEvent, memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  ConversationTraceTurn,
  TraceSseEvent,
  TraceSseFramePage,
  TraceSseFrameIndexPage,
  TraceSseKind,
  TraceSseLane,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import SseWindow, { type SseRange } from "./SseWindow";
import { formatTraceJson } from "./formatTraceJson";
import {
  TRACE_TRANSLATION_PREFIX,
  TraceFact,
  canReadTraceArtifact,
  downloadTraceBytes,
  traceElapsedFormatter,
  traceBytes,
} from "./traceControls";
import TraceJson from "./TraceJson";
import { TraceText } from "./TraceCodeViewer";
import styles from "./ConversationTraces.module.css";
import sseStyles from "./ConversationTraceSse.module.css";
import { MaskedTracePayload } from "./MaskedTracePayload";
import { type SsePageRequest, useSseFramePages } from "./useSseFramePages";
import { usePreviousSseFrame } from "./usePreviousSseFrame";

type TrackSource = "provider" | "outgoing";
type Lane = { stream: TraceSseLane; shared: boolean; clip?: { start: number; until: number } };
type TimedFrame = {
  source: TrackSource;
  frame: TraceSseEvent | Pick<TraceSseEvent, "at_ms" | "kind">;
  ref: string;
  index: number;
  key: string;
  shared: boolean;
};

const prefix = TRACE_TRANSLATION_PREFIX + ".sse";
const trackSources = ["provider", "outgoing"] as const;
const maxPlottedFrames = 512;
const maxRelayBars = 20;
const eventKinds: TraceSseKind[] = ["text", "reasoning", "tool", "status", "done", "error", "other"];
const failureEndings = new Set<TraceSseLane["ending"]>([
  "failed",
  "timeout",
  "watchdog_timeout",
  "truncated",
  "transport_error",
  "http_rejected",
]);

function closestFrame(events: TimedFrame[], at: number) {
  return events.reduce<TimedFrame | undefined>(
    (closest, event) =>
      !closest || Math.abs(event.frame.at_ms - at) < Math.abs(closest.frame.at_ms - at) ? event : closest,
    undefined,
  );
}

function plotFrames(events: TimedFrame[], view: SseRange, selected?: string) {
  if (events.length <= maxPlottedFrames) return events;
  // Dense views share the same selectable times without rendering a button for every frame.
  const buckets = new Map<number, TimedFrame>();
  const width = view.end - view.start;
  for (const event of events) {
    const bucket = Math.floor(((event.frame.at_ms - view.start) / width) * (maxPlottedFrames - 1));
    if (!buckets.has(bucket) || event.key === selected) buckets.set(bucket, event);
  }
  return [...buckets.values()];
}

function withinLane({ clip }: Lane, ms: number) {
  return !clip || (ms >= clip.start && ms < clip.until);
}

function outgoingClip(attempt: TraceSseLane, otherAttempts: TraceSseLane[]) {
  // Outgoing frames have no call ID. Exclude time shared with another attempt.
  let start = attempt.started_ms;
  let until = attempt.end_ms + 1;
  for (const other of otherAttempts) {
    if (other.ref === attempt.ref) continue;
    if (other.started_ms > attempt.started_ms) {
      until = Math.min(until, other.started_ms);
    } else if (other.end_ms >= attempt.started_ms) {
      start = Math.max(start, other.end_ms + 1);
    }
  }
  return start < until && start <= attempt.end_ms ? { start, until } : undefined;
}

function trackFrames(
  source: TrackSource,
  lanes: Lane[],
  pages: Map<string, (TraceSseFramePage | TraceSseFrameIndexPage)[]> | undefined,
): TimedFrame[] {
  return lanes.flatMap((lane) => {
    const { ref } = lane.stream;
    const withOrdinals = (items: Pick<TraceSseEvent, "at_ms" | "kind">[], start: number) =>
      items.flatMap((frame, position) => {
        const index = start + position;
        return withinLane(lane, frame.at_ms)
          ? [{ source, frame, ref, index, shared: lane.shared, key: ref + "-" + index }]
          : [];
      });
    return (pages?.get(ref) ?? []).flatMap((page) => withOrdinals(page.frames, page.start_index));
  });
}

function pagesInLane({ stream, clip }: Lane) {
  const starts = stream.page_starts_ms ?? [];
  return starts.flatMap((start, page) =>
    !clip || (start < clip.until && (starts[page + 1] ?? Infinity) >= clip.start) ? [page] : [],
  );
}

function relayAtRank(counts: [number, number][], rank: number) {
  for (const [ms, count] of counts) {
    rank -= count;
    if (rank <= 0) return ms;
  }
  return counts[counts.length - 1][0];
}

function summarizeRelay(providerLanes: Lane[]) {
  const counts = new Map<number, number>();
  let samples = 0;
  let pairs = 0;
  for (const { stream } of providerLanes) {
    if (!stream.relay) continue;
    pairs += stream.relay.pair_count;
    for (const [duration, count] of Object.entries(stream.relay.counts_ms)) {
      const ms = Number(duration);
      if (!Number.isSafeInteger(ms) || ms < 0 || !Number.isSafeInteger(count) || count <= 0) continue;
      counts.set(ms, (counts.get(ms) ?? 0) + count);
      samples += count;
    }
  }
  if (!samples) return;
  const ordered = [...counts].sort(([a], [b]) => a - b);
  return { p95: relayAtRank(ordered, Math.ceil(samples * 0.95)), counts: ordered, samples, pairs };
}

function relayBars(counts: [number, number][]) {
  const first = counts[0][0];
  const last = counts[counts.length - 1][0];
  const width = Math.ceil((last - first + 1) / maxRelayBars);
  const bars = Array.from({ length: Math.floor((last - first) / width) + 1 }, (_, index) => {
    const from = first + index * width;
    return { from, to: from + width - 1, count: 0 };
  });
  for (const [ms, count] of counts) bars[Math.floor((ms - first) / width)].count += count;
  return bars;
}

function RelayDistribution({
  relay,
  sampleLabel,
}: {
  relay: NonNullable<ReturnType<typeof summarizeRelay>>;
  sampleLabel: string;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [inspectedDelay, setInspectedDelay] = useState<number>();
  const rows = open ? relayBars(relay.counts) : [];
  const maxCount = rows.reduce((largest, { count }) => Math.max(largest, count), 0);
  const number = new Intl.NumberFormat(i18n.language);
  const ms = new Intl.NumberFormat(i18n.language, { style: "unit", unit: "millisecond", maximumFractionDigits: 1 });
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 1 });
  const middle = (relay.samples + 1) / 2;
  const tickCount = Math.min(rows.length, 5);
  const ticks = new Set(
    Array.from({ length: tickCount }, (_, index) =>
      Math.round((index * (rows.length - 1)) / Math.max(1, tickCount - 1)),
    ),
  );
  const inspected =
    rows.find(({ from, count }) => from === inspectedDelay && count) ?? rows.find(({ count }) => count === maxCount);
  const barLabel = ({ from, to, count }: (typeof rows)[number]) => {
    const delay = from === to ? ms.format(from) : `${number.format(from)}-${ms.format(to)}`;
    const share = count / relay.samples;
    return [
      delay,
      t(`${prefix}.relaySamples`, { count }),
      share < 0.001 ? `< ${percent.format(0.001)}` : percent.format(share),
    ].join(" · ");
  };
  function close() {
    setOpen(false);
    setInspectedDelay(undefined);
  }
  return (
    <>
      <Button
        type="button"
        size="2xs"
        variant="outlined"
        color="on-surface"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t(`${prefix}.relayDistribution`)}
      </Button>
      <Dialog
        open={open}
        title={t(`${prefix}.relayDistributionTitle`)}
        confirmLabel={t("common.close")}
        onConfirm={close}
        onCancel={close}
        hideCancel
        initialFocus="dialog"
        maxWidth={680}
      >
        {open && (
          <div className={sseStyles.distribution}>
            <p>{sampleLabel}</p>
            <dl className={sseStyles.distributionStats}>
              {(
                [
                  ["relayMinimum", relay.counts[0][0]],
                  [
                    "relayMedian",
                    (relayAtRank(relay.counts, Math.floor(middle)) + relayAtRank(relay.counts, Math.ceil(middle))) / 2,
                  ],
                  ["relayP95", relay.p95],
                  ["relayMaximum", relay.counts[relay.counts.length - 1][0]],
                ] as const
              ).map(([label, value]) => (
                <TraceFact key={label} label={t(`${prefix}.${label}`)}>
                  {ms.format(value)}
                </TraceFact>
              ))}
            </dl>
            <figure className={sseStyles.distributionFigure} aria-label={t(`${prefix}.relayBuckets`)}>
              {inspected && <p className={sseStyles.distributionReadout}>{barLabel(inspected)}</p>}
              <ul className={sseStyles.distributionBars} role="list">
                {rows.map((bar, index) => (
                  <li key={bar.from} aria-hidden={bar.count === 0 || undefined}>
                    <div className={sseStyles.distributionPlot}>
                      {bar.count > 0 && (
                        <button
                          className={sseStyles.distributionBarControl}
                          type="button"
                          aria-label={barLabel(bar)}
                          onFocus={() => setInspectedDelay(bar.from)}
                          onPointerEnter={() => setInspectedDelay(bar.from)}
                          onClick={() => setInspectedDelay(bar.from)}
                        >
                          <span
                            className={sseStyles.distributionBar}
                            style={{ blockSize: `${(bar.count / maxCount) * 100}%` }}
                          />
                        </button>
                      )}
                    </div>
                    {ticks.has(index) && (
                      <span className={sseStyles.distributionTick} aria-hidden="true">
                        {number.format(bar.from)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              <figcaption>{t(`${prefix}.relayDelayColumn`)}</figcaption>
            </figure>
          </div>
        )}
      </Dialog>
    </>
  );
}

export function TraceSseFramePayload({
  sessionId,
  exchangeId,
  refId,
  index,
  shared,
  stored,
  accessScope,
  keepPreviousFrame = false,
}: {
  sessionId: string;
  exchangeId: string;
  refId: string;
  index: number;
  shared: boolean;
  stored: boolean;
  accessScope?: string;
  keepPreviousFrame?: boolean;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const canRead = shared && stored;
  const { organizationId } = useConversationTraceAccess();
  const request = { organizationId, sessionId, exchangeId, ref: refId, index, accessScope };
  const response = enhancedControlPlaneApi.useGetConversationTraceSseFrameQuery(canRead ? request : skipToken, {
    refetchOnMountOrArgChange: true,
  });
  useRefetchOnWindowFocus(response.refetch, !canRead);
  const retain = keepPreviousFrame && canRead && !response.error;
  const previous = usePreviousSseFrame(retain ? response.currentData : undefined, retain && response.isFetching);
  if (!stored || response.error) return <p>{t("frameUnavailable")}</p>;
  if (!shared) {
    return <MaskedTracePayload {...request} kind="sse" label={t("frame")} keepPreviousFrame={keepPreviousFrame} />;
  }
  const frame = response.currentData ?? previous;
  if (!frame) return <p role="status">{t("loadingFrame")}</p>;
  return (
    <>
      {previous && (
        <span className={sseStyles.srOnly} role="status">
          {t("loadingFrame")}
        </span>
      )}
      <div inert={Boolean(previous) || undefined}>
        <SseFrameViewer original={frame.data} />
      </div>
    </>
  );
}

const SseFrameViewer = memo(function SseFrameViewer({ original }: { original: string }) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const [showRaw, setShowRaw] = useState(false);
  const raw = new TextDecoder("utf-8", { ignoreBOM: true }).decode(traceBytes(original));
  const data = raw
    .replace(/^\uFEFF/, "")
    .split(/\r\n?|\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""))
    .join("\n");
  const json = formatTraceJson(data);
  const actions = (
    <>
      {json && (
        <Button type="button" size="2xs" variant="text" color="on-surface" onClick={() => setShowRaw(!showRaw)}>
          {t(showRaw ? "viewJson" : "viewRaw")}
        </Button>
      )}
      <Button
        type="button"
        size="2xs"
        variant="text"
        color="on-surface"
        onClick={() => downloadTraceBytes(original, "sse-frame.bin")}
      >
        {t("download")}
      </Button>
    </>
  );
  return json ? (
    <TraceJson
      code={json}
      label={t("frame")}
      copyText={data}
      rawText={showRaw ? raw : undefined}
      toolbarActions={actions}
    />
  ) : (
    <TraceText code={raw} label={t("rawFrame")} toolbarActions={actions} />
  );
});

function SseTrack({
  source,
  lanes,
  events,
  retainedCount,
  view,
  selected,
  select,
  elapsed,
}: {
  source: TrackSource;
  lanes: Lane[];
  events: TimedFrame[];
  retainedCount: number;
  view: SseRange;
  selected: string | undefined;
  select: (key: string) => void;
  elapsed: (ms: number) => string;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const gap = lanes.reduce<[number, number] | undefined>((largest, lane) => {
    const candidate = lane.stream.longest_gap;
    return candidate &&
      withinLane(lane, candidate[0]) &&
      withinLane(lane, candidate[1]) &&
      (!largest || candidate[1] - candidate[0] > largest[1] - largest[0])
      ? [candidate[0], candidate[1]]
      : largest;
  }, undefined);
  const last = lanes[lanes.length - 1];
  const inView = (ms: number) => ms >= view.start && ms <= view.end;
  const percent = (ms: number) => (100 * (ms - view.start)) / Math.max(1, view.end - view.start);
  const gapStart = gap ? Math.max(gap[0], view.start) : 0;
  const gapEnd = gap ? Math.min(gap[1], view.end) : 0;
  const presence = lanes.some(({ stream }) => stream.availability === "partial")
    ? "partial"
    : (last?.stream.availability ?? "unavailable");
  const plotted = plotFrames(events, view, selected);
  const count = lanes.some(({ clip }) => clip)
    ? retainedCount
    : lanes.reduce((total, { stream }) => total + stream.frame_count, 0);
  const failure =
    last && failureEndings.has(last.stream.ending) && withinLane(last, last.stream.end_ms) ? last : undefined;
  return (
    <section className={sseStyles.track} data-track={source} aria-label={t(source)}>
      <div className={sseStyles.trackLabel}>
        <strong>{t(source)}</strong>
        <div className={sseStyles.trackStats}>
          <span className={sseStyles.trackCount}>
            {t(source === "provider" ? "frameCount" : "markerCount", { count })}
          </span>
          {last && (presence === "partial" || presence === "unavailable") && (
            <span>{t("availability." + presence)}</span>
          )}
          {failure && (
            <span>
              {t("ended", { reason: t("ending." + failure.stream.ending), time: elapsed(failure.stream.end_ms) })}
            </span>
          )}
        </div>
      </div>
      <div
        className={`${styles.ssePlot} ${sseStyles.plot}`}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("button")) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          if (bounds.width === 0) return;
          const time = view.start + ((event.clientX - bounds.left) / bounds.width) * (view.end - view.start);
          const nearest = closestFrame(events, time);
          if (nearest) select(nearest.key);
        }}
      >
        {gapEnd > gapStart && (
          <span
            className={styles.sseGap}
            style={{ left: percent(gapStart) + "%", width: percent(gapEnd) - percent(gapStart) + "%" }}
            aria-hidden="true"
          />
        )}
        {lanes.map((lane) => {
          const { stream } = lane;
          return (
            <div key={stream.ref}>
              {stream.headers_ms != null && withinLane(lane, stream.headers_ms) && inView(stream.headers_ms) && (
                <span
                  className={styles.headerMark}
                  style={{ left: percent(stream.headers_ms) + "%" }}
                  aria-hidden="true"
                />
              )}
              {withinLane(lane, stream.end_ms) && inView(stream.end_ms) && (
                <span
                  className={styles.endMark}
                  data-failed={failureEndings.has(stream.ending)}
                  style={{ left: percent(stream.end_ms) + "%" }}
                  aria-hidden="true"
                />
              )}
            </div>
          );
        })}
        {plotted.map((event) => {
          const title = t("eventAt", { kind: t("kind." + event.frame.kind), time: elapsed(event.frame.at_ms) });
          const marker = {
            className: `${styles.sseDot} ${sseStyles.marker}`,
            "data-kind": event.frame.kind,
            "data-sse-frame": event.key,
            style: { left: percent(event.frame.at_ms) + "%" },
          };
          return (
            <button
              key={event.key}
              type="button"
              tabIndex={-1}
              {...marker}
              aria-pressed={selected === event.key}
              aria-label={title}
              onClick={() => select(event.key)}
            />
          );
        })}
      </div>
    </section>
  );
}

function SseHeaders({ lane, sessionId, exchangeId }: { lane: Lane; sessionId: string; exchangeId: string }) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  // Each visit waits for fresh authorization, even while a prior request is still in the cache.
  const visit = useId();
  const { organizationId } = useConversationTraceAccess();
  const query = { organizationId, sessionId, exchangeId, ref: lane.stream.ref, visit };
  const response = enhancedControlPlaneApi.useGetConversationTraceSseHeadersQuery(lane.shared ? query : skipToken, {
    refetchOnMountOrArgChange: true,
  });
  useRefetchOnWindowFocus(response.refetch, !lane.shared);
  const headers = response.currentData?.headers;
  if (!lane.shared) return <MaskedTracePayload {...query} kind="sse-headers" />;
  if (response.error) return <p>{t("headersUnavailable")}</p>;
  if (!headers) return <p role="status">{t("loading")}</p>;
  if (!Object.keys(headers).length) return <p>{t("headersEmpty")}</p>;
  return (
    <dl className={styles.httpHeaders}>
      {Object.entries(headers).map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function StreamHeaderSource({
  source,
  entries,
  sessionId,
  exchangeId,
  elapsed,
}: {
  source: TrackSource;
  entries: { lane: Lane; time: number }[];
  sessionId: string;
  exchangeId: string;
  elapsed: (ms: number) => string;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const [selectedRef, setSelectedRef] = useState<string>();
  const index = Math.max(
    0,
    entries.findIndex(({ lane }) => lane.stream.ref === selectedRef),
  );
  const { lane, time } = entries[index];
  const move = (offset: number) =>
    setSelectedRef(entries[(index + offset + entries.length) % entries.length].lane.stream.ref);
  return (
    <div className={sseStyles.headerSource}>
      <div className={sseStyles.headerCaption}>
        <h4 aria-live="polite">{t("headersFrom", { source: t(source), time: elapsed(time) })}</h4>
        {entries.length > 1 && (
          <div className={sseStyles.headerPager} role="group" aria-label={t(source)}>
            <IconButton
              variant="icon"
              size="2xs"
              icon={{ category: "outlined", type: "chevron_left" }}
              aria-label={t("previousHeaders")}
              onClick={() => move(-1)}
            />
            <span>
              {index + 1} / {entries.length}
            </span>
            <IconButton
              variant="icon"
              size="2xs"
              icon={{ category: "outlined", type: "chevron_right" }}
              aria-label={t("nextHeaders")}
              onClick={() => move(1)}
            />
          </div>
        )}
      </div>
      <SseHeaders
        key={JSON.stringify([lane.stream.ref, lane.shared])}
        lane={lane}
        sessionId={sessionId}
        exchangeId={exchangeId}
      />
    </div>
  );
}

function StreamHeaders({
  lanes,
  sessionId,
  exchangeId,
  elapsed,
}: {
  lanes: Record<TrackSource, Lane[]>;
  sessionId: string;
  exchangeId: string;
  elapsed: (ms: number) => string;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const headingId = useId();
  const sources = trackSources
    .map((source) => ({
      source,
      entries: lanes[source].flatMap((lane) => {
        const time = lane.stream.headers_ms;
        return lane.stream.headers_available && time != null && withinLane(lane, time) ? [{ lane, time }] : [];
      }),
    }))
    .filter(({ entries }) => entries.length > 0);
  if (!sources.length) return null;
  return (
    <section className={sseStyles.headers} aria-labelledby={headingId}>
      <h3 id={headingId} data-trace-navigation="sse-headers" tabIndex={-1}>
        {t("streamHeaders")}
      </h3>
      {sources.map(({ source, entries }) => (
        <StreamHeaderSource
          key={source}
          source={source}
          entries={entries}
          sessionId={sessionId}
          exchangeId={exchangeId}
          elapsed={elapsed}
        />
      ))}
    </section>
  );
}

function Timeline({
  lanes,
  sessionId,
  exchangeId,
  scoped,
  accessScope,
}: {
  lanes: Record<TrackSource, Lane[]>;
  sessionId: string;
  exchangeId: string;
  scoped: boolean;
  accessScope: string;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: prefix });
  const [range, setRange] = useState<SseRange>();
  const [selected, setSelected] = useState<string>();
  const chart = useRef<HTMLDivElement>(null);
  const selectedLabelId = useId();
  const allLanes = useMemo(() => [...lanes.provider, ...lanes.outgoing], [lanes]);
  const frameAccess = useMemo(
    () => JSON.stringify(allLanes.map(({ stream, shared }) => [stream.ref, shared])),
    [allLanes],
  );
  const { organizationId } = useConversationTraceAccess();
  const pageRequests = useMemo<SsePageRequest[]>(
    () =>
      allLanes.flatMap((lane) =>
        pagesInLane(lane).map((page) => ({
          organizationId,
          sessionId,
          exchangeId,
          ref: lane.stream.ref,
          page,
          shared: lane.shared,
          accessScope,
        })),
      ),
    [organizationId, allLanes, sessionId, exchangeId, accessScope],
  );
  const indexes = useSseFramePages(pageRequests);
  const points = useMemo(
    () => ({
      provider: trackFrames("provider", lanes.provider, indexes.pages),
      outgoing: trackFrames("outgoing", lanes.outgoing, indexes.pages),
    }),
    [lanes, indexes.pages],
  );
  const events = useMemo(
    () => [...points.provider, ...points.outgoing].sort((a, b) => a.frame.at_ms - b.frame.at_ms),
    [points],
  );
  const scopedAttempt = scoped ? lanes.provider[0]?.stream : undefined;
  const start = scopedAttempt?.started_ms ?? 0;
  const end = scopedAttempt?.end_ms ?? Math.max(...allLanes.map(({ stream }) => stream.end_ms));
  const extent = { start, end: Math.max(start + 1, end) };
  const view = range ?? extent;
  const { start: visibleStart, end: visibleEnd } = view;
  const { visible, visibleBySource } = useMemo(() => {
    const visible: TimedFrame[] = [];
    const visibleBySource: Record<TrackSource, TimedFrame[]> = { provider: [], outgoing: [] };
    for (const event of events) {
      if (event.frame.at_ms < visibleStart || event.frame.at_ms > visibleEnd) continue;
      visible.push(event);
      visibleBySource[event.source].push(event);
    }
    return { visible, visibleBySource };
  }, [events, visibleStart, visibleEnd]);
  const hasMaskedIndex = allLanes.some((lane) => !lane.shared && pagesInLane(lane).length);
  const framesNotRetained =
    events.length === 0 &&
    allLanes.some(({ clip, stream }) => !clip && stream.frame_count > 0 && !stream.page_starts_ms?.length);
  const active = visible.find((event) => event.key === selected) ?? visible[0];
  const frameStored = Boolean(active && (!active.shared || ("offset" in active.frame && active.frame.offset != null)));
  const elapsed = traceElapsedFormatter(i18n.language);
  const kinds = new Set(events.map(({ frame }) => frame.kind));
  const selectedLabel = active
    ? t("selectedFrame", {
        source: t(active.source),
        frame: t("eventAt", { kind: t("kind." + active.frame.kind), time: elapsed(active.frame.at_ms) }),
      })
    : undefined;
  const cursor = active ? (100 * (active.frame.at_ms - view.start)) / (view.end - view.start) : 0;

  function selectFrame(key: string) {
    setSelected(key);
    chart.current?.focus({ preventScroll: true });
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!active || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const sequence = visibleBySource[active.source];
    const index = sequence.indexOf(active);
    let target: TimedFrame | undefined;
    switch (event.key) {
      case "ArrowLeft":
        target = sequence[index - 1];
        break;
      case "ArrowRight":
        target = sequence[index + 1];
        break;
      case "ArrowUp":
        if (active.source !== "provider") target = closestFrame(visibleBySource.provider, active.frame.at_ms);
        break;
      case "ArrowDown":
        if (active.source !== "outgoing") target = closestFrame(visibleBySource.outgoing, active.frame.at_ms);
        break;
      case "Home":
        target = sequence[0];
        break;
      case "End":
        target = sequence[sequence.length - 1];
        break;
      default:
        return;
    }
    event.preventDefault();
    if (target) selectFrame(target.key);
  }

  function fit() {
    const arrivals = events.filter(({ frame }) => frame.kind !== "done" && frame.kind !== "error");
    const first = (arrivals[0] ?? events[0])?.frame.at_ms;
    const last = (arrivals[arrivals.length - 1] ?? events[events.length - 1])?.frame.at_ms;
    if (first == null || last == null) return;
    const padding = Math.max(100, Math.round((last - first) / 10));
    setRange({ start: Math.max(extent.start, first - padding), end: Math.min(extent.end, last + padding) });
  }

  return (
    <>
      <div className={`${styles.timelineCard} ${sseStyles.timelineCard}`}>
        <div className={styles.timelineToolbar}>
          <div className={styles.sseLegend} role="group" aria-label={t("legend")}>
            {eventKinds
              .filter((kind) => kinds.has(kind))
              .map((kind) => (
                <span key={kind}>
                  <i data-kind={kind} aria-hidden="true" />
                  {t("kind." + kind)}
                </span>
              ))}
            {allLanes.some(({ stream }) => stream.longest_gap) && (
              <span>
                <i className={styles.legendGap} aria-hidden="true" />
                {t("longestGap")}
              </span>
            )}
          </div>
          <Button type="button" size="2xs" variant="text" color="primary" onClick={fit} disabled={!events.length}>
            {t("fit")}
          </Button>
        </div>
        <div className={sseStyles.timelineGrid}>
          <div
            className={sseStyles.chart}
            data-trace-navigation="sse"
            role="group"
            aria-label={t("turnTimeline")}
            aria-describedby={active ? selectedLabelId : undefined}
            aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
            ref={chart}
            tabIndex={active ? 0 : undefined}
            onKeyDown={navigate}
          >
            <div className={sseStyles.lanes}>
              {trackSources.map((source) => (
                <SseTrack
                  key={source}
                  source={source}
                  lanes={lanes[source]}
                  events={visibleBySource[source]}
                  retainedCount={points[source].length}
                  view={view}
                  selected={active?.key}
                  select={selectFrame}
                  elapsed={elapsed}
                />
              ))}
              {active && (
                <div className={sseStyles.cursorLayer} aria-hidden="true">
                  <span
                    className={sseStyles.cursor}
                    data-sse-cursor
                    data-edge={cursor < 5 ? "start" : cursor > 95 ? "end" : undefined}
                    style={{ left: cursor + "%" }}
                  >
                    <span className={sseStyles.cursorTime}>{elapsed(active.frame.at_ms)}</span>
                  </span>
                </div>
              )}
            </div>
            <div className={sseStyles.axis} aria-hidden="true">
              {[0, 1, 2, 3, 4].map((step) => (
                <span key={step} style={{ left: step * 25 + "%" }}>
                  {elapsed(view.start + ((view.end - view.start) * step) / 4)}
                </span>
              ))}
            </div>
          </div>
          <div className={sseStyles.zoom}>
            <SseWindow value={view} extent={extent} onChange={setRange} elapsed={elapsed} />
          </div>
        </div>
      </div>
      {indexes.isLoading && <p role="status">{t("loading")}</p>}
      {indexes.hasError && <p role="status">{t("frameIndexUnavailable")}</p>}
      {hasMaskedIndex && <p className={styles.help}>{t("maskedFrameIndex")}</p>}
      {!visible.length && !indexes.isLoading && !indexes.hasError && (
        <p className={styles.help}>{t(framesNotRetained ? "framesNotRetained" : "noFramesInRange")}</p>
      )}
      {active && (
        <section className={sseStyles.payload} aria-label={t("frame")}>
          <p id={selectedLabelId} className={sseStyles.srOnly} aria-live="polite">
            {selectedLabel}
          </p>
          <TraceSseFramePayload
            key={JSON.stringify([frameAccess, active.shared, frameStored])}
            sessionId={sessionId}
            exchangeId={exchangeId}
            refId={active.ref}
            index={active.index}
            shared={active.shared}
            stored={frameStored}
            accessScope={accessScope}
            keepPreviousFrame
          />
        </section>
      )}
      <StreamHeaders lanes={lanes} sessionId={sessionId} exchangeId={exchangeId} elapsed={elapsed} />
    </>
  );
}

export function ConversationTraceSse({
  sessionId,
  turn,
  attemptRef,
  cutoffRank,
  consentVersion,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  attemptRef?: string | null;
  cutoffRank?: number;
  consentVersion?: string | null;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: prefix });
  // Keep the preview and RTK Query entries within the same consent grant.
  const accessScope = JSON.stringify([turn.access, cutoffRank, consentVersion]);
  const { organizationId } = useConversationTraceAccess();
  const args = { organizationId, sessionId, exchangeId: turn.exchange_id, accessScope };
  const metadata = enhancedControlPlaneApi.useListConversationTraceSseSegmentsQuery(
    attemptRef === null ? skipToken : args,
    { refetchOnMountOrArgChange: true },
  );
  useRefetchOnWindowFocus(metadata.refetch, attemptRef === null);
  const previousStatus = useRef(turn.capture_status);
  const { capture_status: status } = turn;
  const { refetch } = metadata;
  useEffect(() => {
    const wasSaving = previousStatus.current === "saving";
    previousStatus.current = status;
    if (wasSaving && status !== "saving" && attemptRef !== null) void refetch();
  }, [attemptRef, refetch, status]);
  const lanes = useMemo(() => {
    const result: Record<TrackSource, Lane[]> = { provider: [], outgoing: [] };
    for (const segment of metadata.currentData ?? []) {
      const shared = canReadTraceArtifact(turn, cutoffRank, segment.observed_through_rank);
      const attempt = segment.provider.find((stream) => stream.ref === attemptRef);
      if (attemptRef && !attempt) continue;
      result.provider.push(...(attempt ? [attempt] : segment.provider).map((stream) => ({ stream, shared })));
      if (segment.outgoing) {
        const clip = attempt ? outgoingClip(attempt, segment.provider) : undefined;
        if (!attempt || (clip && clip.start <= segment.outgoing.end_ms)) {
          result.outgoing.push({ stream: segment.outgoing, shared, clip });
        }
      }
    }
    for (const source of trackSources) {
      result[source].sort((a, b) => a.stream.started_ms - b.stream.started_ms);
    }
    return result;
  }, [metadata.currentData, turn, cutoffRank, attemptRef]);
  const relay = useMemo(
    () => (metadata.error ? undefined : summarizeRelay(lanes.provider)),
    [metadata.error, lanes.provider],
  );
  const elapsed = traceElapsedFormatter(i18n.language);
  const sampleLabel = relay
    ? relay.samples < relay.pairs
      ? t("relaySampled", { count: relay.samples, total: relay.pairs })
      : t("relaySamples", { count: relay.samples })
    : "";
  return (
    <section className={styles.sseTimeline} aria-label={t("title")}>
      <div className={styles.sectionHeading}>
        <h2>{t("title")}</h2>
        <div className={sseStyles.metricActions}>
          <p className={sseStyles.metric} title={t(relay ? "relayMeasuredHint" : "relayUnavailableReason")}>
            {t("relayP95")} <strong>{relay ? elapsed(relay.p95) : t("relayUnavailable")}</strong>
            {relay && <span>{" · " + sampleLabel}</span>}
          </p>
          {relay && (
            <RelayDistribution
              key={JSON.stringify([sessionId, turn.exchange_id, attemptRef, accessScope])}
              relay={relay}
              sampleLabel={sampleLabel}
            />
          )}
        </div>
      </div>
      {metadata.error ? (
        <p role="alert">{t("unavailable")}</p>
      ) : metadata.isFetching && !metadata.currentData ? (
        <p role="status">{t("loading")}</p>
      ) : !lanes.provider.length && !lanes.outgoing.length ? (
        <p>{t("unavailable")}</p>
      ) : (
        <Timeline
          key={JSON.stringify([sessionId, turn.exchange_id, attemptRef, accessScope])}
          lanes={lanes}
          sessionId={sessionId}
          exchangeId={turn.exchange_id}
          scoped={Boolean(attemptRef)}
          accessScope={accessScope}
        />
      )}
    </section>
  );
}
