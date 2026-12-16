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

import { useCallback, useEffect, useRef, useState } from "react";
import { handlePlatformAccessResponse } from "../../../../common/platformAccess";
import { KeyCloakService } from "../../../../security/KeycloakService";
import type { ChatMessage } from "../../../../slices/runtime/runtimeOpenApi";
import { deleteCachedSessionHistory, setCachedSessionHistory } from "./sessionHistoryCache";

interface UseSessionHistoryArgs {
  sessionId: string | null;
  spaceId?: string;
  messagesUrl: string | null | undefined;
  historySupported?: boolean;
  revision?: number;
  visitKey?: string;
  onLoaded: (messages: ChatMessage[]) => void;
  isTurnActive: () => boolean;
  getCurrentMessages?: () => ChatMessage[];
}

export function useSessionHistory({
  sessionId,
  spaceId = "",
  messagesUrl,
  historySupported = true,
  revision,
  visitKey,
  onLoaded,
  isTurnActive,
  getCurrentMessages,
}: UseSessionHistoryArgs) {
  const [reloadVersion, setReloadVersion] = useState(0);
  const reload = useCallback(() => setReloadVersion((version) => version + 1), []);
  const actor = KeyCloakService.GetSessionIdentity();
  const key = JSON.stringify([actor, spaceId, sessionId]);
  const requestKey = JSON.stringify([key, visitKey]);
  const loadedKey = useRef<string | null>(null);
  const activeKey = useRef(requestKey);
  activeKey.current = requestKey;
  const [result, setResult] = useState<{ key: string; status: "loading" | "ready" | "unavailable"; errorKey?: string }>(
    {
      key: requestKey,
      status: "loading",
    },
  );

  useEffect(() => {
    if (!sessionId) return;
    const displayed = getCurrentMessages?.() ?? [];
    const hasCurrentMessages = displayed.length > 0 && displayed.every((message) => message.session_id === sessionId);
    const controller = new AbortController();
    const current = () =>
      !controller.signal.aborted && activeKey.current === requestKey && KeyCloakService.GetSessionIdentity() === actor;
    const unavailable = (errorKey = "rework.weaverAgents.errors.server") => {
      loadedKey.current = null;
      deleteCachedSessionHistory(key);
      // An admitted turn may finish: only its end hides what it streamed.
      if (!isTurnActive()) onLoaded([]);
      setResult({ key: requestKey, status: "unavailable", errorKey });
    };
    // Local content is never evidence of current history access.
    if (messagesUrl === null) {
      if (!historySupported) {
        // Admission explicitly declared a runtime without history. Keep only
        // this visit's live messages; never restore a browser cache as history.
        deleteCachedSessionHistory(key);
        if (!isTurnActive() && getCurrentMessages?.().some((message) => message.session_id !== sessionId)) {
          onLoaded([]);
        }
        loadedKey.current = null;
        setResult({ key: requestKey, status: "ready" });
        return;
      }
      unavailable();
      return;
    }
    if (messagesUrl === undefined) {
      // Metadata can arrive after the first SSE final. Loading is not a refusal
      // and must not erase the admitted exchange already received in this visit.
      if (!isTurnActive() && !hasCurrentMessages) onLoaded([]);
      setResult({ key: requestKey, status: "loading" });
      return;
    }
    if (loadedKey.current !== requestKey && !isTurnActive()) {
      if (!hasCurrentMessages) onLoaded([]);
      setResult({ key: requestKey, status: "loading" });
    }
    const load = async () => {
      try {
        await KeyCloakService.ensureFreshToken(30);
        if (!current()) return;
        const response = await fetch(new URL(messagesUrl, window.location.origin), {
          headers: { Authorization: `Bearer ${KeyCloakService.GetToken() ?? ""}` },
          signal: controller.signal,
          cache: "no-store",
          redirect: "error",
        });
        await handlePlatformAccessResponse(response);
        if (!response.ok) {
          if (!current()) return;
          if ([401, 403, 404].includes(response.status)) unavailable("rework.weaverAgents.scopeUnavailable");
          else if (loadedKey.current !== requestKey) unavailable();
          return;
        }
        const messages: ChatMessage[] = await response.json();
        if (!current()) return;
        const displayed = getCurrentMessages?.() ?? [];
        const lastExchange = displayed[displayed.length - 1]?.exchange_id;
        // Persistence follows stream close. An authorized but older snapshot
        // must not erase the live exchange already rendered in this visit.
        if (!isTurnActive() && (!lastExchange || messages.some((message) => message.exchange_id === lastExchange))) {
          setCachedSessionHistory(key, messages);
          onLoaded(messages);
        }
        loadedKey.current = requestKey;
        setResult({ key: requestKey, status: "ready" });
      } catch {
        // A failed reload proves nothing about access: the loaded thread and its cache stay.
        if (current() && loadedKey.current !== requestKey) unavailable();
      }
    };
    void load();
    return () => controller.abort();
  }, [
    actor,
    key,
    requestKey,
    sessionId,
    messagesUrl,
    historySupported,
    revision,
    visitKey,
    reloadVersion,
    onLoaded,
    isTurnActive,
    getCurrentMessages,
  ]);

  const status = result.key === requestKey ? result.status : "loading";
  return {
    reload,
    // Only a successful current history read authorizes restoring a detached transcript.
    // A runtime declaring no history can be ready without granting that access.
    isAuthorized: result.key === requestKey && status === "ready" && loadedKey.current === requestKey,
    isLoading: sessionId !== null && status === "loading",
    isSettled: sessionId === null || status !== "loading",
    errorKey: result.key === requestKey ? result.errorKey : undefined,
    isUnavailable: sessionId !== null && status === "unavailable",
  };
}
