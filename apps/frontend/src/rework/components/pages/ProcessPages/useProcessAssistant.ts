// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The process assistant beside an editor: folded from its
// header and unfolded from the page's "Assistant" button, which takes the focus
// back. A turn is sent once the draft is saved and the editor waits for it; the
// assistant's changes are then reloaded from the server. Leaving the editor
// during a turn only ends its display: nothing is reloaded.

import { useCallback, useEffect, useRef, useState } from "react";
import type { DraftAutosave } from "./useDraftAutosave";

export function useProcessAssistant(engine: DraftAutosave, reload: () => Promise<unknown>, initiallyOpen = true) {
  // Defer the conversation request until first opened. Folding keeps the chat mounted.
  const [panel, setPanel] = useState<"idle" | "open" | "folded">(initiallyOpen ? "open" : "idle");
  const [busy, setBusy] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(false);
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  });

  const onBusyChange = useCallback((next: boolean) => {
    setBusy(next);
    if (!next && wasBusy.current) reloadRef.current().catch(() => undefined);
    wasBusy.current = next;
  }, []);
  // The assistant reads the saved draft: the last typing is saved before a turn.
  const beforeTurn = useCallback(async () => (await engine.flush()) !== null, [engine]);
  const leave = useCallback(() => {
    setBusy(false);
    wasBusy.current = false;
  }, []);
  const close = useCallback(() => setPanel("folded"), []);
  const show = useCallback(() => setPanel("open"), []);
  // The trigger shows again once the panel is closed.
  useEffect(() => {
    if (panel === "folded") triggerRef.current?.focus();
  }, [panel]);

  return {
    open: panel === "open",
    mounted: panel !== "idle",
    busy,
    show,
    close,
    onBusyChange,
    beforeTurn,
    leave,
    triggerRef,
  };
}
