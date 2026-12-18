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

import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { TraceEntry } from "../../../../../utils/traceUtils";
import {
  formatLatencyMs,
  sourceForEntry,
  statusForEntry,
  thoughtExtras,
  traceEntryKey,
} from "../../../../../utils/traceUtils";
import { useTraceDrawer } from "../traceDrawerContext";
import styles from "./ReasoningRow.module.css";

/** Roughly the three clamped lines the row actually shows. */
const LABEL_MAX_CHARS = 240;
const LIVE_PREVIEW_MAX_CHARS = 1024;

function truncateForLabel(text: string): string {
  if (text.length <= LABEL_MAX_CHARS) return text;
  const head = text.slice(0, LABEL_MAX_CHARS);
  const lastSpace = head.lastIndexOf(" ");
  return `${(lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd()}…`;
}

function tailText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const tail = text.slice(-limit).replace(/^[\uDC00-\uDFFF]/u, "");
  const firstSpace = tail.indexOf(" ");
  return `...${(firstSpace >= 0 && firstSpace < 32 ? tail.slice(firstSpace + 1) : tail).trimStart()}`;
}

/** A reasoning entry with the preview prepared by the trace. */
export function ReasoningRow({
  entry,
  text,
  restated,
  selected,
  previewFor,
  focusReturnId,
  showMarker = true,
  showTail = false,
  ref,
}: {
  entry: TraceEntry;
  text: string;
  restated: boolean;
  selected?: boolean;
  previewFor?: string;
  focusReturnId?: string;
  showMarker?: boolean;
  showTail?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation();
  const { openTrace } = useTraceDrawer();

  const extras = entry.kind === "solo" ? thoughtExtras(entry.message) : {};
  const isStreaming = statusForEntry(entry) === "streaming";
  const durationMs = extras.duration_ms ?? null;

  // Model-native blocks carry a generic backend title ("Model reasoning") that
  // says nothing the row doesn't. Authored titles are author-written, so they
  // earn their place.
  const title = sourceForEntry(entry) === "model_native" ? null : extras.title;

  // Bound the accessible name to the preview so streaming does not reannounce the whole block.
  const previewText = restated ? t("rework.chatTrace.restatedReasoning") : text;
  const displayedText = showTail ? tailText(previewText, LIVE_PREVIEW_MAX_CHARS) : previewText;
  const labelText = showTail ? tailText(previewText, LABEL_MAX_CHARS) : truncateForLabel(previewText);
  const spokenLabel = [title, labelText, extras.conclusion].filter(Boolean).join(". ");
  const fallbackLabel = t(!showMarker && isStreaming ? "rework.chatTrace.thinking" : "rework.chatTrace.openReasoning");
  const visiblePreview = displayedText || (!showMarker && !spokenLabel ? fallbackLabel : "");

  return (
    <button
      ref={ref}
      type="button"
      className={showMarker ? styles.row : `${styles.row} ${styles.textOnly}`}
      data-trace-entry-key={traceEntryKey(entry)}
      data-trace-preview-for={previewFor}
      data-focus-return-id={focusReturnId}
      onClick={() => openTrace(entry)}
      aria-current={selected || undefined}
      aria-label={spokenLabel || fallbackLabel}
    >
      {showMarker && (
        <span className={`${styles.marker} ${isStreaming ? styles.markerLive : ""}`} aria-hidden="true">
          <Icon category="outlined" type="neurology" filled />
        </span>
      )}

      <span className={styles.content}>
        {title && <span className={styles.title}>{title}</span>}

        {/* Clamped to three lines of the block's OWN content — the restated
            sentences are already gone. Markdown is flattened; the rendered version
            lives in the detail drawer. */}
        {visiblePreview &&
          (showTail ? (
            <span className={styles.tailPreview}>
              <span>{visiblePreview}</span>
            </span>
          ) : (
            <span className={styles.preview}>{visiblePreview}</span>
          ))}

        {extras.conclusion && <span className={styles.conclusion}>{extras.conclusion}</span>}
      </span>

      {durationMs != null && <span className={styles.duration}>{formatLatencyMs(durationMs)}</span>}
    </button>
  );
}
