// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The process assistant beside an editor: open by default, folded from its
// header and unfolded from the page's "Assistant" button, which takes the focus
// back. A turn starts from the saved draft and the editor waits for it; the
// assistant's changes are then reloaded from the server.

import { useCallback, useEffect, useRef, useState } from "react";
import type { DraftAutosave } from "./useDraftAutosave";

export function useProcessAssistant(engine: DraftAutosave, reload: () => Promise<unknown>) {
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  const wasBusy = useRef(false);
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  });

  const onBusyChange = useCallback(
    (next: boolean) => {
      setBusy(next);
      if (next && !wasBusy.current) void engine.flush();
      if (!next && wasBusy.current) reloadRef.current().catch(() => undefined);
      wasBusy.current = next;
    },
    [engine],
  );
  const close = useCallback(() => {
    closing.current = true;
    setOpen(false);
  }, []);
  // The trigger shows again once the panel is closed.
  useEffect(() => {
    if (open || !closing.current) return;
    closing.current = false;
    triggerRef.current?.focus();
  }, [open]);

  return { open, busy, show: () => setOpen(true), close, onBusyChange, triggerRef };
}
