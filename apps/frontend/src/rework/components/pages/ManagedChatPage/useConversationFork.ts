// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { conversationHref } from "@core/hooks/useBackgroundTurnNotifications";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import {
  useCreateConversationForkMutation,
  useListConversationForkAnchorsQuery,
  useRetryConversationForkMutation,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { ThreadMessage } from "@rework/types/thread";

export function useConversationFork(
  teamId: string,
  sessionId: string | null,
  disabled: boolean,
  messages: ThreadMessage[],
  running: boolean,
) {
  const { t } = useTranslation();
  const { showError } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const visit = useRef<string | null>(location.key);
  useEffect(() => {
    visit.current = location.key;
    return () => {
      visit.current = null;
    };
  }, [location.key]);

  const hasReply = useMemo(
    () => messages.some((message) => message.forkExchangeId && !message.isStreaming),
    [messages],
  );
  const skip = disabled || !sessionId || !hasReply;
  const { currentData, refetch } = useListConversationForkAnchorsQuery(
    { teamId, sessionId: sessionId ?? "" },
    { skip, refetchOnMountOrArgChange: true },
  );
  useRefetchOnWindowFocus(refetch, skip);
  const anchors = useMemo(() => (skip ? undefined : new Set(currentData)), [currentData, skip]);

  // Keep the command in this visit only. The runtime queue contains user
  // messages and can deliver them to the model while it is still working.
  const [request, setRequest] = useState<{
    sessionId: string;
    visit: string;
    previousReplyId?: string;
    target?: string;
  }>();
  const queued = Boolean(request && request.sessionId === sessionId && request.visit === location.key);
  const cancelQueuedFork = useCallback(() => setRequest(undefined), []);
  const tail = messages[messages.length - 1];
  const latest = tail?.role === "assistant" && !tail.isStreaming ? tail.forkExchangeId : undefined;
  const submitting = tail?.steeringState === "pending" && tail.steeringSubmitting;
  const waiting = running || tail?.steeringState === "pending";

  const lastRunningSession = useRef<string | null>(null);
  useEffect(() => {
    const finished = lastRunningSession.current === sessionId;
    lastRunningSession.current = running ? sessionId : null;
    if (skip || !sessionId || (!finished && !queued) || running) return;
    // The final SSE event can arrive before its durable checkpoint link.
    const timers = [600, 2400].map((delay) => window.setTimeout(() => void refetch(), delay));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [refetch, running, sessionId, skip, queued]);

  const [create] = useCreateConversationForkMutation();
  const [retry, retryState] = useRetryConversationForkMutation();
  const retrying = retryState.isLoading && retryState.originalArgs?.sessionId === sessionId;
  // A single mounted page can have requests in flight for different conversations.
  const pending = useRef(new Set<string>());
  const [creating, setCreating] = useState<ReadonlySet<string>>(new Set());
  const busy = !!sessionId && creating.has(sessionId);
  const priorRequest = useRef<{ sessionId: string; exchangeId: string; key: string } | undefined>(undefined);
  const fork = useCallback(
    async (exchangeId: string) => {
      if (!sessionId || !anchors?.has(exchangeId) || pending.current.has(sessionId)) return;
      // The address bar can change before React commits the next conversation.
      const sourceUrl = new URL(window.location.href);
      if (sourceUrl.searchParams.get("session") !== sessionId) return;
      const before = visit.current;
      const isSameVisit = () => before !== null && visit.current === before && window.location.href === sourceUrl.href;
      const previous = priorRequest.current;
      const key =
        previous?.sessionId === sessionId && previous.exchangeId === exchangeId ? previous.key : crypto.randomUUID();
      priorRequest.current = { sessionId, exchangeId, key };
      pending.current.add(sessionId);
      setCreating(new Set(pending.current));
      try {
        const target = await create({
          teamId,
          sessionId,
          createConversationForkRequest: { exchange_id: exchangeId, creation_key: key },
        }).unwrap();
        if (priorRequest.current?.key === key) priorRequest.current = undefined;
        if (isSameVisit() && target.agent_instance_id) {
          navigate(conversationHref(teamId, target.agent_instance_id, target.session_id));
        }
      } catch {
        if (isSameVisit()) showError({ summary: t("chatbot.fork.startFailed") });
      } finally {
        pending.current.delete(sessionId);
        setCreating(new Set(pending.current));
      }
    },
    [anchors, create, navigate, sessionId, showError, t, teamId],
  );

  const forkLatest = () => {
    if (queued || (sessionId && pending.current.has(sessionId))) return;
    if (!sessionId || disabled || (!waiting && !latest)) {
      showError({ summary: t("chatbot.fork.noReply") });
      return;
    }
    if (!waiting && latest && anchors?.has(latest)) {
      void fork(latest);
      return;
    }
    const previousReplyId = waiting
      ? [...messages].reverse().find((row) => row.role === "assistant" && !row.isStreaming)?.id
      : undefined;
    setRequest({ sessionId, visit: location.key, previousReplyId, target: waiting ? undefined : latest });
  };

  useEffect(() => {
    if (!request) return;
    if (!queued || disabled || busy) {
      cancelQueuedFork();
      return;
    }
    if (waiting) return;
    // Never fall back to an older checkpoint if the expected turn failed.
    if (!latest || tail?.id === request.previousReplyId || (request.target && request.target !== latest)) {
      cancelQueuedFork();
      showError({ summary: t("chatbot.fork.noReply") });
    } else if (anchors?.has(latest)) {
      cancelQueuedFork();
      void fork(latest);
    } else if (!request.target) {
      setRequest({ ...request, target: latest });
    }
  }, [request, queued, disabled, busy, waiting, tail?.id, latest, anchors, cancelQueuedFork, fork, showError, t]);

  useEffect(() => {
    if (!queued || running || submitting) return;
    // Bound the wait for a pending message that failed to start, or a reply
    // whose checkpoint never became available after the refreshes above.
    const timer = window.setTimeout(() => {
      cancelQueuedFork();
      showError({ summary: t("chatbot.fork.noReply") });
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [queued, running, submitting, cancelQueuedFork, showError, t]);

  const retryFork = useCallback(async () => {
    if (!sessionId || retrying) return;
    try {
      await retry({ teamId, sessionId }).unwrap();
    } catch {
      showError({ summary: t("chatbot.fork.startFailed") });
    }
  }, [retry, retrying, sessionId, showError, t, teamId]);
  return { anchors, fork, busy, retryFork, retrying, forkLatest, queued, cancelQueuedFork };
}
