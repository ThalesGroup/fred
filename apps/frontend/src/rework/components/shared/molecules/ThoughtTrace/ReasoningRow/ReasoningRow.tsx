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
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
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
import { activityWaveStyle } from "../ToolActivityLabel";
import wave from "../ToolActivityLabel.module.css";
import styles from "./ReasoningRow.module.css";

/** Roughly the three clamped lines the row actually shows. */
const LABEL_MAX_CHARS = 240;
const PREVIEW_MAX_CHARS = 1024;

function truncatePreview(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
  const lastSpace = head.lastIndexOf(" ");
  return `${(lastSpace > head.length - 32 ? head.slice(0, lastSpace) : head).trimEnd()}...`;
}

/** A reasoning entry with the preview prepared by the trace. */
export function ReasoningRow({
  entry,
  text,
  restated,
  selected,
  focusReturnId,
  standaloneId,
  preview,
  ref,
}: {
  entry: TraceEntry;
  text: string;
  restated: boolean;
  selected?: boolean;
  focusReturnId?: string;
  standaloneId?: string;
  preview?: "live" | "static";
  ref?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation();
  const { openTrace } = useTraceDrawer();

  const extras = entry.kind === "solo" ? thoughtExtras(entry.message) : {};
  const isStreaming = statusForEntry(entry) === "streaming";
  const animatePreview = preview === "live" && isStreaming;
  const durationMs = extras.duration_ms ?? null;

  // Model-native blocks carry a generic backend title ("Model reasoning") that
  // says nothing the row doesn't. Authored titles are author-written, so they
  // earn their place.
  const title = sourceForEntry(entry) === "model_native" ? null : extras.title;

  // The live preview shares one three-line limit across all authored fields.
  const body = restated ? t("rework.chatTrace.restatedReasoning") : text;
  const previewText = preview ? [title, body, extras.conclusion].filter(Boolean).join(" ") : body;
  const displayedText = truncatePreview(previewText, PREVIEW_MAX_CHARS);
  const labelText = truncatePreview(previewText, LABEL_MAX_CHARS);
  const spokenLabel = preview ? labelText : [title, labelText, extras.conclusion].filter(Boolean).join(". ");
  const fallbackLabel = t(preview && isStreaming ? "rework.chatTrace.thinking" : "rework.chatTrace.openReasoning");
  const visiblePreview = displayedText || (preview && !spokenLabel ? fallbackLabel : "");

  return (
    <button
      ref={ref}
      id={standaloneId}
      data-tour={standaloneId ? TOUR_ANCHORS.chatTrace : undefined}
      type="button"
      className={preview ? `${styles.row} ${styles.textOnly}` : styles.row}
      data-trace-entry-key={traceEntryKey(entry)}
      data-focus-return-id={focusReturnId}
      onClick={() => openTrace(entry)}
      aria-current={selected || undefined}
      aria-label={spokenLabel || fallbackLabel}
    >
      {!preview && (
        <span className={`${styles.marker} ${isStreaming ? styles.markerLive : ""}`} aria-hidden="true">
          <Icon category="outlined" type="neurology" filled />
        </span>
      )}

      <span className={styles.content}>
        {!preview && title && <span className={styles.title}>{title}</span>}
        {visiblePreview && (
          <span
            className={animatePreview ? `${styles.preview} ${wave.previewWave}` : styles.preview}
            style={animatePreview ? activityWaveStyle : undefined}
          >
            {visiblePreview}
          </span>
        )}
        {!preview && extras.conclusion && <span className={styles.conclusion}>{extras.conclusion}</span>}
      </span>

      {!preview && durationMs != null && <span className={styles.duration}>{formatLatencyMs(durationMs)}</span>}
    </button>
  );
}
