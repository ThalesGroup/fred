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

import { memo, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton";
import Switch from "@shared/atoms/Switch/Switch";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { writeRichClipboard } from "@rework/utils/clipboardUtils";
import { useCopyConfirmation } from "@hooks/useCopyConfirmation";
import type { ThreadMessage } from "@rework/types/thread";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { TraceEntryRow } from "../ThoughtTrace/TraceEntryRow/TraceEntryRow";
import { TraceDrawerProvider, useTraceDrawer } from "../ThoughtTrace/traceDrawerContext";
import { useTraceRowFocusReturn } from "../ThoughtTrace/useTraceRowFocusReturn";
import { formatLatencyMs } from "../../../../utils/traceUtils";
import ChatSidePanel from "../ChatSidePanel/ChatSidePanel";
import { MarkdownRenderer } from "../MarkdownRenderer/MarkdownRenderer";
import { fullReasoning, fullReasoningMarkdown, type ReasoningTurn } from "./fullReasoning";
import styles from "./FullReasoningPanel.module.css";

interface FullReasoningPanelProps {
  open: boolean;
  onClose: () => void;
  thread: readonly ThreadMessage[];
  scopeEntryKey?: string;
  pendingToolCallIds?: readonly string[] | null;
}

const NO_TURNS: ReasoningTurn[] = [];

// Memoized so a streamed token re-renders only the block it lands in, not the
// markdown of every earlier block in the conversation.
const ReasoningBlock = memo(function ReasoningBlock({
  text,
  title,
  conclusion,
  durationMs,
  streaming,
  restatedLabel,
}: {
  text: string;
  title?: string | null;
  conclusion?: string | null;
  durationMs: number | null;
  streaming: boolean;
  /** Set when the block said nothing new, shown in place of its text. */
  restatedLabel: string | null;
}) {
  return (
    <div className={styles.block}>
      {title && <div className={styles.blockTitle}>{title}</div>}
      {restatedLabel ? (
        <span className={styles.restated}>{restatedLabel}</span>
      ) : (
        <MarkdownRenderer text={text} streaming={streaming} />
      )}
      {conclusion && <MarkdownRenderer text={conclusion} />}
      {durationMs != null && !streaming && <span className={styles.duration}>{formatLatencyMs(durationMs)}</span>}
    </div>
  );
});

/** One activity or the whole conversation, using the same reasoning and tool rows. */
export function FullReasoningPanel({
  open,
  onClose,
  thread,
  scopeEntryKey,
  pendingToolCallIds,
}: FullReasoningPanelProps) {
  const { t } = useTranslation();
  const { copied, confirmCopied } = useCopyConfirmation();
  const { openTrace } = useTraceDrawer();
  const compactDrawerApi = useMemo(() => ({ openTrace }), [openTrace]);
  const [hideRestatements, setHideRestatements] = useState(false);
  const switchId = useId();
  const rememberFocus = useTraceRowFocusReturn(switchId);
  // Computed only while open: `messages` changes on every streamed token. Closed,
  // it keeps the last result, which the drawer still shows while it slides out.
  const lastTurns = useRef(NO_TURNS);
  const turns = useMemo(
    () => (open ? fullReasoning(thread, hideRestatements, scopeEntryKey, pendingToolCallIds) : lastTurns.current),
    [open, thread, hideRestatements, scopeEntryKey, pendingToolCallIds],
  );
  lastTurns.current = turns;
  const restatedLabel = t("rework.chatTrace.restatedReasoning");
  const hideLabel = t("chatbot.fullReasoning.hideRestatements");

  const handleCopy = () => {
    // Copies what the panel shows, restatements hidden or not.
    writeRichClipboard("", fullReasoningMarkdown(turns, restatedLabel, t, pendingToolCallIds)).then((ok) => {
      if (ok) confirmCopied();
    });
  };

  const copyLabel = t(copied ? "chatbot.fullReasoning.copied" : "chatbot.fullReasoning.copy");

  return (
    <ChatSidePanel
      open={open}
      onClose={onClose}
      title={t(scopeEntryKey ? "chatbot.fullReasoning.activityTitle" : "chatbot.fullReasoning.title")}
      tourAnchor={TOUR_ANCHORS.chatTraceReasoningDetails}
      closeLabel={t("common.close")}
      resizeLabel={t("chatbot.debugRaw.resizePanel")}
      persistKey="full-reasoning-panel"
      fill
      headerActions={
        <Tooltip text={copyLabel}>
          <IconButton
            variant="icon"
            size="small"
            icon={{ category: "outlined", type: copied ? "check_circle" : "content_copy" }}
            aria-label={copyLabel}
            disabled={turns.length === 0}
            onClick={handleCopy}
          />
        </Tooltip>
      }
    >
      <div className={styles.toolbar}>
        <Switch
          id={switchId}
          checked={hideRestatements}
          onChange={(event) => setHideRestatements(event.target.checked)}
          aria-label={hideLabel}
        />
        <span className={styles.toolbarLabel}>{hideLabel}</span>
      </div>
      {turns.length === 0 ? (
        <p className={styles.empty}>{t("chatbot.fullReasoning.empty")}</p>
      ) : (
        <TraceDrawerProvider value={compactDrawerApi}>
          <div className={styles.turns}>
            {turns.map((turn) => (
              <section key={turn.id} className={styles.turn}>
                {turn.question && <h3 className={styles.question}>{turn.question}</h3>}
                <div className={styles.steps}>
                  {turn.steps.map((step) =>
                    step.kind === "reasoning" ? (
                      <ReasoningBlock
                        key={step.key}
                        text={step.text}
                        title={step.title}
                        conclusion={step.conclusion}
                        durationMs={step.durationMs}
                        streaming={step.streaming}
                        restatedLabel={step.restated ? restatedLabel : null}
                      />
                    ) : (
                      <TraceEntryRow
                        key={step.key}
                        entry={step.entry}
                        presentation="compact"
                        turnOpen={turn.turnOpen}
                        pendingToolCallIds={pendingToolCallIds}
                        focusReturnId={switchId}
                        onRowDetached={rememberFocus}
                      />
                    ),
                  )}
                </div>
              </section>
            ))}
          </div>
        </TraceDrawerProvider>
      )}
    </ChatSidePanel>
  );
}
