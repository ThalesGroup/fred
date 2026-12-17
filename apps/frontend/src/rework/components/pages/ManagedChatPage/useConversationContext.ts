import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConversationContextUsage } from "../../../../slices/runtime/runtimeOpenApi";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { ConversationContextError, type RequestConversationContext } from "@rework/core/utils/conversationContext";

/** Re-measure settled conversations and keep results scoped to the current route and visit. */
export function useConversationContext({
  scope,
  sessionId,
  profileId,
  revision,
  enabled,
  busy,
  request,
  onCompacted,
}: {
  scope: string;
  sessionId: string | null;
  profileId: string | null;
  revision: string | undefined;
  enabled: boolean;
  busy: boolean;
  request?: RequestConversationContext;
  onCompacted?: (afterRank: number) => void;
}) {
  const { t } = useTranslation();
  const { showError, showInfo } = useToast();
  const [sample, setSample] = useState<{ scope: string; usage: ConversationContextUsage | null }>();
  const [compactingSessions, setCompactingSessions] = useState<ReadonlySet<string>>(() => new Set());
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const activeView = useRef<{ scope: string; sessionId: string | null; onCompacted: typeof onCompacted } | null>(null);
  const measurement = useRef<AbortController | null>(null);
  const mutations = useRef(new Set<string>());

  useLayoutEffect(() => {
    activeView.current = { scope, sessionId, onCompacted };
    return () => {
      activeView.current = null;
    };
  }, [scope, sessionId, onCompacted]);

  useEffect(() => {
    if (!request || !enabled || busy) return;
    const refresh = () => {
      if (sessionId && mutations.current.has(sessionId)) return;
      measurement.current?.abort();
      const controller = new AbortController();
      measurement.current = controller;
      void request(sessionId, profileId, false, controller.signal)
        .then((usage) => {
          if (!controller.signal.aborted && activeView.current?.scope === scope) setSample({ scope, usage });
        })
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      measurement.current?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [scope, sessionId, profileId, revision, enabled, busy, request, refreshEpoch]);

  const usage = enabled && sample?.scope === scope ? sample.usage : null;
  const compact = async () => {
    if (busy || (sessionId && mutations.current.has(sessionId))) {
      showInfo({ summary: t("chatbot.contextUsage.busy") });
      return;
    }
    if (!request || !usage) {
      showInfo({ summary: t("chatbot.contextUsage.unavailable") });
      return;
    }
    if (!sessionId) {
      showInfo({ summary: t("chatbot.contextUsage.alreadyCompact") });
      return;
    }
    mutations.current.add(sessionId);
    measurement.current?.abort();
    setCompactingSessions(new Set(mutations.current));
    try {
      const result = await request(sessionId, profileId, true, AbortSignal.timeout(35_000));
      const view = activeView.current;
      const afterRank = result?.outcome === "compacted" ? result.compaction_after_rank : null;
      if (afterRank != null && view?.sessionId === sessionId) view.onCompacted?.(afterRank);
      if (view?.scope !== scope) return;
      if (!result) throw new ConversationContextError(404);
      setSample({ scope, usage: result });
      if (result.outcome !== "compacted") showInfo({ summary: t("chatbot.contextUsage.alreadyCompact") });
    } catch (error) {
      if (activeView.current?.scope !== scope) return;
      if (error instanceof ConversationContextError && error.status === 409) {
        showInfo({
          summary: t(
            error.detail === "context_reply_unavailable"
              ? "chatbot.contextUsage.replyUnavailable"
              : "chatbot.contextUsage.busy",
          ),
        });
      } else showError({ summary: t("chatbot.contextUsage.failed") });
    } finally {
      mutations.current.delete(sessionId);
      const view = activeView.current;
      if (view) {
        setCompactingSessions(new Set(mutations.current));
        if (view.sessionId === sessionId && view.scope !== scope) setRefreshEpoch((epoch) => epoch + 1);
      }
    }
  };
  return { usage, compact, compacting: sessionId !== null && compactingSessions.has(sessionId) };
}
