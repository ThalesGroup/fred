import { useEffect, useRef, useState } from "react";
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
}: {
  scope: string;
  sessionId: string | null;
  profileId: string | null;
  revision: string | undefined;
  enabled: boolean;
  busy: boolean;
  request?: RequestConversationContext;
}) {
  const { t } = useTranslation();
  const { showError, showInfo, showSuccess } = useToast();
  const [sample, setSample] = useState<{ scope: string; usage: ConversationContextUsage | null }>();
  const [compactingSessions, setCompactingSessions] = useState<ReadonlySet<string>>(() => new Set());
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const activeScope = useRef<{ scope: string; sessionId: string | null } | null>({ scope, sessionId });
  activeScope.current = { scope, sessionId };
  const serial = useRef(0);
  const mutations = useRef(new Set<string>());

  useEffect(() => {
    activeScope.current = { scope, sessionId };
    return () => {
      if (activeScope.current?.scope === scope) activeScope.current = null;
    };
  }, [scope, sessionId]);

  useEffect(() => {
    if (!request || !enabled || busy) return;
    let controller: AbortController | undefined;
    const refresh = () => {
      if (sessionId && mutations.current.has(sessionId)) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const issued = ++serial.current;
      void request(sessionId, profileId, false, current.signal)
        .then((usage) => {
          if (!current.signal.aborted && serial.current === issued && activeScope.current?.scope === scope)
            setSample({ scope, usage });
        })
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller?.abort();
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
    ++serial.current;
    setCompactingSessions(new Set(mutations.current));
    try {
      const result = await request(sessionId, profileId, true, AbortSignal.timeout(35_000));
      if (activeScope.current?.scope !== scope) return;
      if (!result) throw new ConversationContextError(404);
      setSample({ scope, usage: result });
      if (result.outcome === "compacted") showSuccess({ summary: t("chatbot.contextUsage.compacted") });
      else showInfo({ summary: t("chatbot.contextUsage.alreadyCompact") });
    } catch (error) {
      if (activeScope.current?.scope !== scope) return;
      if (error instanceof ConversationContextError && error.status === 409)
        showInfo({ summary: t("chatbot.contextUsage.busy") });
      else showError({ summary: t("chatbot.contextUsage.failed") });
    } finally {
      mutations.current.delete(sessionId);
      if (activeScope.current !== null) {
        setCompactingSessions(new Set(mutations.current));
        if (activeScope.current.sessionId === sessionId && activeScope.current.scope !== scope)
          setRefreshEpoch((epoch) => epoch + 1);
      }
    }
  };
  return { usage, compact, compacting: sessionId !== null && compactingSessions.has(sessionId) };
}
