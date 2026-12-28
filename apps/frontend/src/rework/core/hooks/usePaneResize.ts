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

/**
 * usePaneResize
 * -------------
 * Resize a pane from its fixed edge and remember the chosen size.
 * For a top anchor the width options and result measure height instead.
 *
 * Pointer capture keeps every move/up event on the handle element itself, so
 * no window listeners are needed and the drag stays 1:1 with the pointer even
 * when it leaves the handle.
 *
 * A focusable handle (`tabIndex={0}`) also resizes from the keyboard: the
 * arrows move the boundary by a step, Home and End to the bounds.
 */

import { useCallback, useRef, useState } from "react";
import { useLocalStorageState } from "../../../hooks/useLocalStorageState.ts";

interface UsePaneResizeOptions {
  /** Full localStorage key for the persisted size. */
  storageKey: string;
  /** Initial size in pixels along the resize axis. */
  initialWidth: number;
  minWidth?: number;
  maxWidth?: number;
  /** Fraction of the viewport along the resize axis. Default 0.45. */
  maxViewportFraction?: number;
  /** The pane's FIXED edge — the one the drag does not move. A right-hand
   *  drawer grows leftwards from its right edge; a left-hand rail grows
   *  rightwards from its left one. Default "right". */
  anchor?: "left" | "right" | "top";
  /** The pane element whose anchored edge stays fixed. */
  paneRef: React.RefObject<HTMLElement | null>;
}

export interface PaneResizeHandleProps {
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: (e: React.PointerEvent) => void;
  onPointerCancel: (e: React.PointerEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}

/** Pixels moved by one arrow key press. */
const KEYBOARD_STEP = 16;

const arrows = {
  right: ["ArrowLeft", "ArrowRight"],
  left: ["ArrowRight", "ArrowLeft"],
  top: ["ArrowDown", "ArrowUp"],
};

export function usePaneResize({
  storageKey,
  initialWidth,
  minWidth = 320,
  maxWidth = 900,
  maxViewportFraction = 0.45,
  anchor = "right",
  paneRef,
}: UsePaneResizeOptions): {
  width: number;
  setWidth: (width: number) => void;
  dragging: boolean;
  /** The current bounds, for the separator's aria-valuemin / aria-valuemax. */
  min: number;
  max: number;
  handleProps: PaneResizeHandleProps;
} {
  const [width, setWidth] = useLocalStorageState(storageKey, initialWidth);
  const [dragging, setDragging] = useState(false);
  // The anchored edge does not move while dragging; captured once per drag so
  // pointermove never forces a layout read.
  const dragAnchorRef = useRef(0);

  const clamp = useCallback(
    (value: number) => {
      const axis = anchor === "top" ? "innerHeight" : "innerWidth";
      const viewport = typeof window === "undefined" ? maxWidth : window[axis];
      const cap = Math.min(maxWidth, Math.floor(viewport * maxViewportFraction));
      return Math.min(cap, Math.max(minWidth, value));
    },
    [anchor, minWidth, maxWidth, maxViewportFraction],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      const pane = paneRef.current;
      if (!pane) return;
      const rect = pane.getBoundingClientRect();
      // The bottom grip sits below the scroll area. Keep the grab point under the pointer.
      dragAnchorRef.current = anchor === "top" ? e.clientY - rect.height : rect[anchor];
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
      e.preventDefault();
    },
    [paneRef, anchor],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      // Capture doubles as the "is a drag in progress" flag — a plain hover
      // emits moves too, but never holds the capture.
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const position = anchor === "top" ? e.clientY : e.clientX;
      const distance = anchor === "right" ? dragAnchorRef.current - position : position - dragAnchorRef.current;
      const next = clamp(Math.round(distance));
      setWidth(next);
    },
    [clamp, setWidth, anchor],
  );

  const endDrag = useCallback(() => setDragging(false), []);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const [widen, narrow] = arrows[anchor];
      const current = clamp(width);
      const next =
        e.key === widen
          ? current + KEYBOARD_STEP
          : e.key === narrow
            ? current - KEYBOARD_STEP
            : e.key === "Home"
              ? minWidth
              : e.key === "End"
                ? Number.POSITIVE_INFINITY
                : null;
      if (next === null) return;
      e.preventDefault();
      setWidth(clamp(next));
    },
    [anchor, clamp, minWidth, setWidth, width],
  );

  return {
    // Clamp on read so a persisted value left over from different bounds (or a
    // narrower window) can never produce an out-of-range drawer.
    width: clamp(width),
    setWidth,
    dragging,
    min: minWidth,
    max: clamp(Number.POSITIVE_INFINITY),
    handleProps: { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag, onKeyDown },
  };
}
