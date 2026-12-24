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

import { magneticOffset, stepTolerance } from "@shared/utils/magneticSteps";
import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef } from "react";

/** Only the selected row is a handle. Other rows retain native tap and scroll. */
export function useModelDrag(active: boolean, onDrop: (index: number) => void) {
  const drag = useRef<{
    id: number;
    move: (y: number) => void;
    finish: (cancelled: boolean) => void;
  } | null>(null);

  useLayoutEffect(() => () => drag.current?.finish(true), [active]);

  function start(event: PointerEvent<HTMLDivElement>) {
    const list = event.currentTarget;
    const handle = (event.target as Element).closest<HTMLElement>('[aria-selected="true"]');
    if (!handle || list.children.length < 2 || drag.current || !event.isPrimary || event.button !== 0) return;

    // Measure once, including rows that wrap onto two lines. Keep the point
    // grabbed by the user under the pointer even as the list scrolls.
    const rows = Array.from(list.children, (node) => {
      const { top, height } = node.getBoundingClientRect();
      return { node, center: top + height / 2 + list.scrollTop, height };
    });
    const origin = rows.findIndex((row) => row.node === handle);
    const startY = event.clientY;
    const grab = startY + list.scrollTop - rows[origin].center;
    const { top, bottom } = list.getBoundingClientRect();
    let index = origin;
    let pointer = startY;
    let moved = false;
    let frame = 0;
    let last = performance.now();

    function update() {
      const now = performance.now();
      const elapsed = Math.min(now - last, 40);
      last = now;
      // Follow a held pointer at either edge of a long catalogue.
      const edge = Math.max(0, pointer - bottom + 12) - Math.max(0, top + 12 - pointer);
      if (edge) list.scrollTop += Math.sign(edge) * Math.min(0.45, Math.abs(edge) / 55) * elapsed;
      const y = Math.max(rows[0].center, Math.min(rows[rows.length - 1].center, pointer + list.scrollTop - grab));
      const previous = index;
      while (
        index < rows.length - 1 &&
        y > rows[index].center + rows[index].height / 2 + stepTolerance(rows[index].height)
      )
        index++;
      while (index > 0 && y < rows[index].center - rows[index].height / 2 - stepTolerance(rows[index].height)) index--;
      if (index !== previous) {
        rows[previous].node.removeAttribute("data-preview");
        rows[index].node.setAttribute("data-preview", "");
      }
      const row = rows[index];
      const offset = row.center - rows[origin].center + magneticOffset(y - row.center, row.height);
      list.style.setProperty("--row-offset", `${offset}px`);
      list.style.setProperty("--row-height", `${row.height}px`);
      frame =
        edge && (edge < 0 ? list.scrollTop > 0 : list.scrollTop + list.clientHeight < list.scrollHeight)
          ? requestAnimationFrame(update)
          : 0;
    }

    handle.focus({ preventScroll: true });
    list.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      move(y) {
        if (!moved && Math.abs(y - startY) < 3) return;
        moved = true;
        pointer = y;
        list.dataset.dragging = "true";
        if (!frame) update();
      },
      finish(cancelled) {
        drag.current = null;
        cancelAnimationFrame(frame);
        delete list.dataset.dragging;
        rows[index].node.removeAttribute("data-preview");
        list.style.removeProperty("--row-offset");
        list.style.removeProperty("--row-height");
        if (cancelled || list.children[index] !== rows[index].node) return;
        if (!moved) handle.click();
        else if (index !== origin) onDrop(index);
      },
    };
  }

  function cancel(event: PointerEvent) {
    if (drag.current?.id === event.pointerId) drag.current.finish(true);
  }

  return {
    onPointerDown: start,
    onPointerMove(event: PointerEvent) {
      if (drag.current?.id === event.pointerId) drag.current.move(event.clientY);
    },
    onPointerUp(event: PointerEvent) {
      if (drag.current?.id === event.pointerId) drag.current.finish(false);
    },
    onLostPointerCapture: cancel,
    onPointerCancel: cancel,
    onKeyDownCapture(event: KeyboardEvent) {
      if (drag.current && event.key === "Escape") {
        event.stopPropagation();
        drag.current.finish(true);
      }
    },
  };
}
