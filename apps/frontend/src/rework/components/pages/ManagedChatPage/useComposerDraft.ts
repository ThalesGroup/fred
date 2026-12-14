// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { useDispatch } from "react-redux";
import { readOnce } from "@rework/core/utils/readOnce";
import { enhancedControlPlaneApi as api } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { managerActor, type ManagerDispatch } from "../../../features/imports/managerImportRun";
import { attachmentUploadScope, restoreUploads } from "./attachmentUploads";
import { useTranslation } from "react-i18next";
import { useToast } from "@shared/molecules/Toast/ToastProvider";

// A visit owns its callbacks. Another tab may save in this generation without
// changing the visible text or selection. Only acceptance consumes a generation.
export function useComposerDraft(spaceId: string, agentInstanceId: string, sessionId: string | null, enabled: boolean) {
  const dispatch = useDispatch<ManagerDispatch>();
  const actor = managerActor();
  const { t } = useTranslation();
  const { showError } = useToast();
  const warn = useRef(() => {});
  warn.current = () => showError({ summary: t("chatbot.errors.draftUnavailable") });
  const [, update] = useState(0);
  const visit = useMemo(() => {
    const scope = attachmentUploadScope(actor, spaceId, sessionId ?? "", agentInstanceId);
    let tail = Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const state = {
      scope,
      loaded: false,
      dirty: false,
      text: "",
      active: false,
      flush() {
        clearTimeout(timer);
        if (!state.loaded || !state.dirty || managerActor() !== actor) return;
        const generation = scope.generation;
        const text = state.text;
        state.dirty = false;
        tail = tail
          .then(async () => {
            if (managerActor() !== actor || scope.generation !== generation) return;
            // Reservations append files on the server. Until we know their
            // IDs, a text-only save must leave that list untouched.
            const pending = scope.entries.some(
              (e) => e.phase === "uploading" || (e.phase === "uncertain" && !e.receipt),
            );
            const saveDraft = {
              text,
              generation,
              document_ids: pending
                ? undefined
                : scope.entries.flatMap((e) => (e.receipt ? [e.receipt.upload_id] : [])),
            };
            if (pending) state.dirty = true;
            if (sessionId)
              await dispatch(api.endpoints.saveSessionDraft.initiate({ spaceId, sessionId, saveDraft })).unwrap();
            else
              await dispatch(api.endpoints.saveAgentDraft.initiate({ spaceId, agentInstanceId, saveDraft })).unwrap();
          })
          .catch(() => {
            if (scope.generation !== generation) return;
            state.dirty = true;
            if (state.active && managerActor() === actor) warn.current();
          });
      },
      changed() {
        state.dirty = true;
        clearTimeout(timer);
        timer = setTimeout(state.flush, 450);
      },
      accepted() {
        clearTimeout(timer);
        state.dirty = false;
        state.text = "";
        restoreUploads(scope, scope.generation + 1, []);
        if (state.active) update((value) => value + 1);
      },
    };
    return state;
  }, [actor, spaceId, sessionId, agentInstanceId, dispatch]);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    visit.active = true;
    const load = async () => {
      const snapshot = sessionId
        ? await readOnce((options) => dispatch(api.endpoints.getSessionDraft.initiate({ spaceId, sessionId }, options)))
        : await readOnce((options) =>
            dispatch(api.endpoints.getAgentDraft.initiate({ spaceId, agentInstanceId }, options)),
          );
      if (stopped || managerActor() !== actor) return;
      if (!visit.dirty) visit.text = snapshot.text;
      restoreUploads(visit.scope, snapshot.generation, snapshot.files);
      visit.loaded = true;
      update((value) => value + 1);
      if (visit.dirty) visit.changed();
    };
    if (!visit.loaded)
      void load().catch(() => {
        if (!stopped) warn.current();
      });
    const afterTransfer = () => {
      if (visit.dirty && !visit.scope.entries.some((e) => e.phase === "uploading")) visit.changed();
    };
    visit.scope.listeners.add(afterTransfer);
    window.addEventListener("pagehide", visit.flush);
    return () => {
      stopped = true;
      visit.active = false;
      visit.scope.listeners.delete(afterTransfer);
      window.removeEventListener("pagehide", visit.flush);
      visit.flush();
    };
  }, [visit, enabled, actor, spaceId, sessionId, agentInstanceId, dispatch]);

  const setInput = useCallback(
    (next: SetStateAction<string>) => {
      const text = typeof next === "function" ? next(visit.text) : next;
      if (text === visit.text) return;
      visit.text = text;
      visit.changed();
      update((value) => value + 1);
    },
    [visit],
  );
  return { visit, input: enabled ? visit.text : "", setInput };
}
