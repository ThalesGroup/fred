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

/// <reference lib="es2022.intl" />

import { memo, useState } from "react";
import type { CSSProperties } from "react";
import styles from "./ToolActivityLabel.module.css";

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null;
const MAX_LETTERS = 96;
const MAX_REVEAL_STAGGER_MS = 432;
const MAX_WAVE_STAGGER_MS = 720;
const REVEAL_DURATION_MS = 60;
const WAVE_PASS_MS = 2200;
const WAVE_COLORS = ["var(--ink-cyan)", "var(--ink-iris)", "var(--ink-peach)", "var(--ink-rose)"];
const FIRST_WAVE_DELAY_MS = 500;
const REVEAL_LEVEL_DELAY_MS = 55;
const WAVE_LEVEL_DELAY_MS = 155;

export interface ToolActivityTiming {
  runStartedAt: string;
  attemptStartedAt?: string;
  depth: 0 | 1 | 2;
}

interface ToolActivityLabelProps extends ToolActivityTiming {
  label: string;
  className: string;
}

function animationStart(timestamp: string, mountedAt: number): number {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? Math.min(parsed, mountedAt) : mountedAt;
}

export const ToolActivityLabel = memo(function ToolActivityLabel({
  label,
  className,
  runStartedAt,
  attemptStartedAt = runStartedAt,
  depth,
}: ToolActivityLabelProps) {
  const [mountedAt] = useState(Date.now);
  const letters = segmenter ? Array.from(segmenter.segment(label), ({ segment }) => segment) : Array.from(label);
  const truncated = letters.length > MAX_LETTERS;
  const displayed = truncated ? [...letters.slice(0, MAX_LETTERS - 1), "..."] : letters;
  const gaps = Math.max(1, displayed.length - 1);
  const revealStagger = Math.min(11, Math.floor(MAX_REVEAL_STAGGER_MS / gaps));
  const waveStagger = Math.min(27, Math.floor(MAX_WAVE_STAGGER_MS / gaps));

  // Keep the wave in phase when a row is opened after the tool starts.
  const runStart = animationStart(runStartedAt, mountedAt);
  const attemptStart = Math.max(runStart, animationStart(attemptStartedAt, mountedAt));
  const revealAt = attemptStart + depth * REVEAL_LEVEL_DELAY_MS;
  const firstWaveAt = runStart + FIRST_WAVE_DELAY_MS + depth * WAVE_LEVEL_DELAY_MS;
  const revealEnd = revealAt + (displayed.length - 1) * revealStagger + REVEAL_DURATION_MS;
  const skippedWaves = Math.max(0, Math.ceil((revealEnd - firstWaveAt) / WAVE_PASS_MS));
  const waveAt = firstWaveAt + skippedWaves * WAVE_PASS_MS;
  // A retry can join on any color in the run's repeating sequence.
  const colorOffset = skippedWaves % WAVE_COLORS.length;
  const [firstColor, secondColor, thirdColor, fourthColor] = [
    ...WAVE_COLORS.slice(colorOffset),
    ...WAVE_COLORS.slice(0, colorOffset),
  ];

  return (
    <span
      className={`${className} ${styles.activity}`}
      aria-hidden="true"
      title={truncated ? label : undefined}
      style={
        {
          "--reveal-duration": `${REVEAL_DURATION_MS}ms`,
          "--wave-period": `${WAVE_PASS_MS * WAVE_COLORS.length}ms`,
          "--wave-color-1": firstColor,
          "--wave-color-2": secondColor,
          "--wave-color-3": thirdColor,
          "--wave-color-4": fourthColor,
        } as CSSProperties
      }
    >
      {displayed.map((letter, index) => (
        <span
          key={index}
          className={styles.activityLetter}
          style={{
            animationDelay: `${revealAt - mountedAt + index * revealStagger}ms, ${waveAt - mountedAt + index * waveStagger}ms`,
          }}
        >
          {letter}
        </span>
      ))}
    </span>
  );
});
