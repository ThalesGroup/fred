// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Autosave of a process draft (team process or project draft). One save at a
// time, each with the revision the text was based on; typing waits for a
// pause, a Vue tab edit saves at once. A 409 (someone else saved meanwhile)
// drops the pending text and asks the page to reload.

import { useEffect, useLayoutEffect, useState } from "react";
import { errorStatus } from "./processApi";
import type { ProcessDiagnostic } from "./processTypes";

export interface DraftSaveResult {
  draft_revision: number;
  draft_valid: boolean;
  diagnostics: ProcessDiagnostic[];
}

export type DraftSave = (yaml: string, baseRevision: number) => Promise<DraftSaveResult>;

export interface DraftAutosaveHandlers {
  onSaved: (result: DraftSaveResult) => void;
  onConflict: () => void;
  onError: (error: unknown) => void;
}

export type DraftSaveStatus = "saved" | "pending" | "saving" | "failed";

export const TYPING_PAUSE_MS = 800;

/** i18n key of each save status, shown next to the draft title. */
export const SAVE_STATUS_KEYS: Record<DraftSaveStatus, string> = {
  saved: "rework.processes.editor.saved",
  pending: "rework.processes.editor.unsaved",
  saving: "rework.processes.editor.saving",
  failed: "rework.processes.editor.saveFailed",
};

export class DraftAutosave {
  save: DraftSave;
  handlers: DraftAutosaveHandlers;
  private revision = 0;
  private pending: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inflight: Promise<void> | null = null;
  private generation = 0;
  private failed = false;
  private paused = false;
  private conflicted = false;
  private listener: (status: DraftSaveStatus) => void = () => undefined;

  private readonly pause: number;

  constructor(save: DraftSave, handlers: DraftAutosaveHandlers, pause = TYPING_PAUSE_MS) {
    this.save = save;
    this.handlers = handlers;
    this.pause = pause;
  }

  subscribe(listener: (status: DraftSaveStatus) => void) {
    this.listener = listener;
  }

  /** The server's text is the base again; anything pending is dropped. */
  reset(revision: number) {
    this.generation += 1;
    clearTimeout(this.timer);
    this.revision = revision;
    this.pending = null;
    this.inflight = null;
    this.failed = false;
    this.conflicted = false;
    this.listener("saved");
  }

  get baseRevision() {
    return this.revision;
  }

  /** A save met someone else's: the text to edit is the server's, to reload. */
  get inConflict() {
    return this.conflicted;
  }

  /** A membership check can pause writes without replacing the editor. */
  setPaused(paused: boolean) {
    if (paused === this.paused) return;
    this.paused = paused;
    clearTimeout(this.timer);
    if (!paused && this.pending !== null && !this.failed && !this.conflicted && !this.inflight) {
      this.timer = setTimeout(() => void this.run(), this.pause);
    }
  }

  change(yaml: string, immediate: boolean) {
    this.pending = yaml;
    this.failed = false;
    // A new edit tries again; a draft still stale gets a new conflict and its reload.
    this.conflicted = false;
    clearTimeout(this.timer);
    if (!this.paused) this.timer = setTimeout(() => void this.run(), immediate ? 0 : this.pause);
    if (!this.inflight) this.listener("pending");
  }

  /**
   * Saves what is pending now, retrying a failed save once; resolves to the saved
   * revision, or null if it could not be saved or the draft is in conflict.
   */
  async flush(): Promise<number | null> {
    if (this.paused) return null;
    clearTimeout(this.timer);
    this.failed = false;
    while (this.inflight || (this.pending !== null && !this.failed && !this.conflicted)) {
      await (this.inflight ?? this.run());
      if (this.paused) return null;
    }
    return this.failed || this.conflicted ? null : this.revision;
  }

  /** Leaving the page: the pending text is still sent, without waiting. */
  dispose() {
    if (this.pending !== null && !this.inflight && !this.failed && !this.paused) {
      clearTimeout(this.timer);
      void this.run();
    }
  }

  private run(): Promise<void> {
    if (this.paused) return Promise.resolve();
    if (this.inflight) return this.inflight;
    const text = this.pending;
    if (text === null) return Promise.resolve();
    this.pending = null;
    const generation = this.generation;
    this.listener("saving");
    const request = this.save(text, this.revision)
      .then(
        (result) => {
          if (generation !== this.generation) return;
          this.revision = result.draft_revision;
          this.handlers.onSaved(result);
        },
        (error: unknown) => {
          if (generation !== this.generation) return;
          if (errorStatus(error) === 409) {
            this.pending = null;
            this.conflicted = true;
            this.handlers.onConflict();
          } else {
            this.pending ??= text;
            this.failed = true;
            this.handlers.onError(error);
          }
        },
      )
      .finally(() => {
        if (generation !== this.generation) return;
        this.inflight = null;
        if (this.pending !== null && !this.failed) {
          if (this.paused) this.listener("pending");
          else void this.run();
        } else {
          this.listener(this.failed ? "failed" : "saved");
        }
      });
    this.inflight = request;
    return request;
  }
}

/** The autosave of one draft for a page; `save` and handlers may change between renders. */
export function useDraftAutosave(save: DraftSave, handlers: DraftAutosaveHandlers, allowed = true) {
  const [engine] = useState(() => new DraftAutosave(save, handlers));
  const [status, setStatus] = useState<DraftSaveStatus>("saved");
  engine.save = save;
  engine.handlers = handlers;
  useLayoutEffect(() => engine.setPaused(!allowed), [engine, allowed]);
  useEffect(() => {
    engine.subscribe(setStatus);
    return () => {
      engine.subscribe(() => undefined);
      engine.dispose();
    };
  }, [engine]);
  return { engine, status };
}
