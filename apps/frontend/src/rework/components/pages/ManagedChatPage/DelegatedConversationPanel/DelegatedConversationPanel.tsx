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

// The conversation another agent held when this one asked it for help (#3799),
// replayed read-only with the chat's own turns. It is loaded like any
// conversation: its session gives the history URL, the runtime serves it.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { MessageBubble } from "@shared/atoms/MessageBubble/MessageBubble";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import ChatSidePanel from "@shared/molecules/ChatSidePanel/ChatSidePanel";
import { TraceDrawerProvider, type TraceDrawerApi } from "@shared/molecules/ThoughtTrace/traceDrawerContext";
import { AssistantTurn } from "@shared/organisms/AssistantTurn/AssistantTurn";
import { UserTurn } from "@shared/organisms/UserTurn/UserTurn";
import { useGetSessionQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import type { DelegationBrief } from "../../../../utils/agentDelegation";
import { toThreadMessages } from "../toThreadMessages";
import { useSessionHistory } from "../useSessionHistory";
import styles from "./DelegatedConversationPanel.module.css";

interface DelegatedConversationPanelProps {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  /** The delegated conversation; kept while the panel slides out. */
  childSessionId: string | null;
  /** The name the delegate result carried, before the session is read. */
  agentName: string | null;
  /** What the caller asked, from its `delegate` call: shown in place of the
   *  first message, the text written for the other agent's model. */
  brief: DelegationBrief | null;
  /** The agent of the conversation that made the call. */
  callerName: string;
}

const NO_MESSAGES: ChatMessage[] = [];
const notTurnActive = () => false;
// Steps of the other agent are not this conversation's: their rows open nothing.
const INERT_TRACE: TraceDrawerApi = { openTrace: () => {} };

export function DelegatedConversationPanel({
  open,
  onClose,
  spaceId,
  childSessionId,
  agentName,
  brief,
  callerName,
}: DelegatedConversationPanelProps) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<ChatMessage[]>(NO_MESSAGES);
  const sessionId = childSessionId ?? "";
  const session = useGetSessionQuery({ spaceId, sessionId }, { skip: !open || !childSessionId });
  const sessionData = session.currentData?.session_id === childSessionId ? session.currentData : undefined;
  const history = useSessionHistory({
    sessionId: open ? childSessionId : null,
    spaceId,
    messagesUrl: sessionData ? sessionData.messages_url : session.isError ? null : undefined,
    onLoaded: setMessages,
    isTurnActive: notTurnActive,
  });
  const shown = useMemo(
    () => messages.filter((message) => message.session_id === childSessionId),
    [messages, childSessionId],
  );
  const thread = useMemo(() => toThreadMessages(shown, false), [shown]);
  const title = agentName ?? sessionData?.agent_display_name ?? t("rework.delegatedConversation.unnamed");

  return (
    <ChatSidePanel
      open={open}
      onClose={onClose}
      title={title}
      closeLabel={t("rework.delegatedConversation.close")}
      persistKey="delegated-conversation-panel"
    >
      <TraceDrawerProvider value={INERT_TRACE}>
        {history.isUnavailable || (session.isError && !sessionData) ? (
          <span className={styles.notice}>{t("rework.delegatedConversation.unavailable")}</span>
        ) : thread.length === 0 ? (
          history.isLoading || session.isFetching ? (
            <span className={styles.loading} aria-live="polite">
              <Spinner size={20} />
              {t("rework.delegatedConversation.loading")}
            </span>
          ) : (
            <span className={styles.notice}>{t("rework.delegatedConversation.empty")}</span>
          )
        ) : (
          <div className={styles.thread}>
            {thread.map((message, index) =>
              message.role === "user" && index === 0 && brief ? (
                <BriefTurn key={message.id} brief={brief} callerName={callerName} />
              ) : message.role === "user" ? (
                <UserTurn key={message.id} text={message.text} />
              ) : message.role === "assistant" ? (
                <AssistantTurn
                  key={message.id}
                  text={message.text}
                  traceMessages={message.traceMessages}
                  sources={message.sources}
                  uiParts={message.uiParts}
                  tokenUsage={message.tokenUsage}
                  marginalTokenUsage={message.marginalTokenUsage}
                  isStreaming={false}
                />
              ) : null,
            )}
          </div>
        )}
      </TraceDrawerProvider>
    </ChatSidePanel>
  );
}

function BriefTurn({ brief, callerName }: { brief: DelegationBrief; callerName: string }) {
  const { t } = useTranslation();
  const sections: [string, string | null][] = [
    ["rework.delegatedConversation.objective", brief.objective],
    ["rework.delegatedConversation.expectedOutput", brief.expectedOutput],
    ["rework.delegatedConversation.constraints", brief.constraints],
  ];
  return (
    <MessageBubble role="user">
      <div className={styles.brief}>
        <span className={styles.briefTitle}>{t("rework.delegatedConversation.requestFrom", { name: callerName })}</span>
        {sections.map(([label, value]) =>
          value ? (
            <div key={label} className={styles.briefSection}>
              <span className={styles.briefLabel}>{t(label)}</span>
              <span className={styles.briefValue}>{value}</span>
            </div>
          ) : null,
        )}
      </div>
    </MessageBubble>
  );
}
