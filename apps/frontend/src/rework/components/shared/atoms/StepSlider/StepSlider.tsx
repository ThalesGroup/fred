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

import { type PointerEvent, type ReactNode, useLayoutEffect, useRef } from "react";
import { magneticOffset, stepTolerance } from "@shared/utils/magneticSteps";
import styles from "./StepSlider.module.css";

interface StepSliderProps {
  label: string;
  labels: string[];
  value: number;
  onChange: (index: number) => void;
  onPreview: (index: number | null) => void;
  children: ReactNode;
}

interface Drag {
  id: number;
  original: number;
  origin: number;
  gap: number;
  raw: number;
  previous: number;
  pace: number;
  index: number;
  moved: boolean;
}

function magneticPosition({ raw, gap, pace }: Drag) {
  const nearest = Math.round(raw);
  return nearest + magneticOffset((raw - nearest) * gap, gap, pace) / gap;
}

/** A native keyboard range with a continuous pointer preview. Only a
 * completed gesture changes the parent's setting. Requires at least two stops. */
export default function StepSlider({ label, labels, value, onChange, onPreview, children }: StepSliderProps) {
  const max = labels.length - 1;
  const track = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<Drag | null>(null);
  const motion = useRef({ position: value, target: value, speed: 0, frame: 0, time: 0, landing: false });

  function follow(target: number, landing = false) {
    const rail = track.current!;
    const state = motion.current;
    state.target = target;
    state.landing = landing;
    delete rail.dataset.landed;
    if (state.frame) return;
    const paint = () => rail.style.setProperty("--position", String(state.position / max));
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      state.position = drag.current?.moved ? magneticPosition(drag.current) : target;
      paint();
      return;
    }
    state.time = performance.now();
    function advance(time: number) {
      const dt = Math.max(0.001, Math.min(0.064, (time - state.time) / 1000));
      state.time = time;
      const gesture = drag.current;
      if (gesture?.moved) {
        const velocity = (Math.abs(gesture.raw - gesture.previous) * gesture.gap) / dt;
        gesture.previous = gesture.raw;
        gesture.pace += (velocity - gesture.pace) * (1 - Math.exp(-30 * dt));
        if (gesture.pace < 5) gesture.pace = 0;
        state.target = magneticPosition(gesture);
      }
      // Critically damped spring, independent of the screen refresh rate.
      const omega = gesture?.moved ? 130 : 45;
      const distance = state.position - state.target;
      const impulse = state.speed + omega * distance;
      const decay = Math.exp(-omega * dt);
      state.position = Math.max(0, Math.min(max, state.target + (distance + impulse * dt) * decay));
      state.speed = (state.speed - omega * impulse * dt) * decay;
      const remaining = Math.abs(state.position - state.target);
      if (state.landing && remaining < 0.004 * max) {
        state.landing = false;
        rail.dataset.landed = "true";
      }
      if (!gesture?.pace && remaining < 0.00025 * max && Math.abs(state.speed) < 0.012 * max) {
        state.position = state.target;
        state.frame = state.speed = 0;
      } else {
        state.frame = requestAnimationFrame(advance);
      }
      paint();
    }
    state.frame = requestAnimationFrame(advance);
  }

  useLayoutEffect(() => {
    const state = motion.current;
    track.current!.style.setProperty("--position", String(state.position / max));
    return () => {
      cancelAnimationFrame(state.frame);
      state.frame = 0;
    };
  }, [max]);

  useLayoutEffect(() => {
    if (!drag.current && value !== motion.current.target) follow(value, true);
  }, [value, max]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (drag.current || !event.isPrimary || event.button !== 0) return;
    const { left, width, height } = track.current!.getBoundingClientRect();
    if (!width) return;
    event.preventDefault();
    input.current?.focus({ preventScroll: true });
    const gap = width / max;
    const state = motion.current;
    const offset = event.clientX - left - state.position * gap;
    const onThumb = Math.abs(offset) <= height / 2;
    const origin = left + (onThumb ? offset : 0);
    const raw = Math.max(0, Math.min(max, (event.clientX - origin) / gap));
    const index = onThumb ? value : Math.round(raw);
    drag.current = {
      id: event.pointerId,
      original: value,
      origin,
      gap,
      raw,
      previous: raw,
      pace: 0,
      index,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    track.current!.dataset.dragging = "true";
    state.speed = 0;
    follow(onThumb ? state.position : index);
    onPreview(index);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const { origin, gap, index } = gesture;
    const raw = Math.max(0, Math.min(max, (event.clientX - origin) / gap));
    if (!gesture.moved && Math.abs(raw - gesture.raw) * gap < 2) return;
    gesture.moved = true;
    gesture.raw = raw;
    if (!motion.current.frame) follow(raw);
    // Keep the label stable at a boundary and commit exactly that label on release.
    if (Math.abs(raw - index) > 0.5 + stepTolerance(gap) / gap) {
      gesture.index = Math.round(raw);
      onPreview(gesture.index);
    }
  }

  function finish(id: number, cancelled: boolean) {
    const gesture = drag.current;
    if (!gesture || gesture.id !== id) return;
    drag.current = null;
    delete track.current!.dataset.dragging;
    const target = cancelled ? gesture.original : gesture.index;
    const state = motion.current;
    const delta = target - state.position;
    state.speed =
      delta * state.speed <= 0 ? 0 : Math.sign(delta) * Math.min(Math.abs(state.speed), Math.abs(delta) * 23);
    follow(target, !cancelled);
    onPreview(null);
    if (target !== gesture.original) onChange(target);
  }

  const marks = max === 1 ? 1 : max * 6;
  return (
    <div
      className={styles.slider}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={(event) => finish(event.pointerId, false)}
      onPointerCancel={(event) => finish(event.pointerId, true)}
      onLostPointerCapture={(event) => finish(event.pointerId, true)}
    >
      <div className={styles.track} ref={track} aria-hidden="true">
        <div className={styles.ticks}>
          {Array.from({ length: marks + 1 }, (_, index) => (
            <i key={index} />
          ))}
        </div>
        <div className={styles.thumb}>{children}</div>
      </div>
      <input
        ref={input}
        type="range"
        min={0}
        max={max}
        step={1}
        value={value}
        aria-label={label}
        aria-valuetext={labels[value]}
        onChange={(event) => {
          if (!drag.current) onChange(event.currentTarget.valueAsNumber);
        }}
        onKeyDown={(event) => {
          if (drag.current && event.key === "Escape") {
            event.stopPropagation();
            const { id } = drag.current;
            finish(id, true);
            const slider = event.currentTarget.parentElement;
            if (slider?.hasPointerCapture(id)) slider.releasePointerCapture(id);
          }
        }}
      />
    </div>
  );
}
