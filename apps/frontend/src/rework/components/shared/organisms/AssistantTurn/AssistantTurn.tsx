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

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatMessage, VectorSearchHit } from "../../../../../slices/runtime/runtimeOpenApi";
import type { RawUiPart } from "@rework/types/parts";
import type { HitlAnswerSummary } from "@rework/utils/hitlAnswerSummary";
import { toEmailHtml, toPlainText, writeRichClipboard } from "@rework/utils/clipboardUtils";
import { useCopyConfirmation } from "@hooks/useCopyConfirmation";
import { ThoughtTrace } from "@shared/molecules/ThoughtTrace/ThoughtTrace";
import { AssistantMessage } from "@shared/molecules/AssistantMessage/AssistantMessage";
import { UiParts } from "@shared/molecules/UiParts/UiParts";
import { HorizontalScrollRow } from "@shared/molecules/HorizontalScrollRow/HorizontalScrollRow";
import { SourceCard } from "@shared/molecules/SourceCard/SourceCard";
import { SourceDetailModal } from "@shared/molecules/SourcesPanel/SourceDetailModal/SourceDetailModal";
import { ActionBar } from "@shared/molecules/ActionBar/ActionBar";
import { TokenUsageBadge } from "@shared/molecules/TokenUsageBadge/TokenUsageBadge";
import { hitToSource } from "../../../../utils/conversationUtils";
import { uiPartsOf } from "../../../../utils/traceUtils";
import type { Action } from "@shared/molecules/ActionBar/ActionBar";
import type { TokenUsage } from "@rework/types/conversation";
import styles from "./AssistantTurn.module.css";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

interface AssistantTurnProps {
  text: string;
  searchMatch?: boolean;
  searchMatchCall?: { callId: string; key: string };
  traceMessages: ChatMessage[];
  hitlAnswerSummariesByCallId?: Record<string, HitlAnswerSummary>;
  sources: VectorSearchHit[];
  /** Raw chat parts (#1977); rendering dispatches through the part-renderer registry. */
  uiParts: RawUiPart[];
  /** Billed usage for the turn (every model call summed). Shown only as a
   *  fallback when the marginal figure below could not be computed. */
  tokenUsage?: TokenUsage | null;
  /** What this turn genuinely ADDED (#2403) — the badge's normal content.
   *  The conversation header carries the billed running total, so repeating
   *  it per message told the reader nothing they could act on. */
  marginalTokenUsage?: TokenUsage | null;
  isStreaming: boolean;
  forkExchangeId?: string;
  onFork?: (exchangeId: string) => void;
  forkBusy?: boolean;
  /** Keep replayed file references inert; conversation grants do not authorize owner files. */
  localLinksAsText?: boolean;
  /** call_ids of every tool call currently gated behind an unanswered HITL prompt, if any — see statusForEntry(). */
  pendingToolCallIds?: readonly string[] | null;
}

// Memoized: sibling turns in a long thread must not re-render on unrelated
// parent renders (e.g. a composer keystroke, or a streaming delta on a
// different message) — see #2221.
export const AssistantTurn = memo(function AssistantTurn({
  text,
  searchMatch,
  searchMatchCall,
  traceMessages,
  hitlAnswerSummariesByCallId,
  sources,
  uiParts,
  tokenUsage,
  marginalTokenUsage,
  isStreaming,
  forkExchangeId,
  onFork,
  forkBusy = false,
  pendingToolCallIds,
  localLinksAsText = false,
}: AssistantTurnProps) {
  const { t } = useTranslation();
  const [activeSourceIndex, setActiveSourceIndex] = useState<number | null>(null);
  const [selected, setSelected] = useState<{ source: VectorSearchHit; index: number } | null>(null);
  const { copied, confirmCopied } = useCopyConfirmation();
  const contentRef = useRef<HTMLDivElement>(null);

  // All hooks before any conditional returns.
  const uiSources = useMemo(() => sources.map((h, i) => hitToSource(h, i)), [sources]);
  // A search hit already presents this document with richer metadata.
  const visibleParts = uiParts.filter(
    (part) =>
      !(part.type === "link" && part.kind === "citation" && sources.some((hit) => hit.uid === part.document_uid)),
  );
  // Tool results carry references before the final frame copies them to uiParts.
  // History restores that final copy; both paths stay scoped to this turn.
  const artifactParts = useMemo(
    () => [...uiParts, ...traceMessages.filter((message) => message.channel === "tool_result").flatMap(uiPartsOf)],
    [uiParts, traceMessages],
  );

  useEffect(() => {
    if (activeSourceIndex == null) return;
    const i = activeSourceIndex - 1;
    const source = sources[i];
    if (!source) return;
    setSelected({ source, index: activeSourceIndex });
  }, [activeSourceIndex, sources]);

  const copyAction = useCallback(() => {
    // Copy from the rendered markdown, not the raw `text` prop, so the
    // clipboard gets real bold/lists/tables/links instead of literal
    // markdown syntax — same email-safe serialisation as manual selection.
    const node = contentRef.current;
    const write = node ? writeRichClipboard(toEmailHtml(node), toPlainText(node)) : writeRichClipboard("", text);
    write.then((success) => {
      if (success) confirmCopied();
    });
  }, [text, confirmCopied]);

  const actions: Action[] = useMemo(
    () => [
      {
        id: "copy",
        icon: copied ? "check" : "content_copy",
        label: copied ? t("chatbot.copyMessage.copied") : t("chatbot.copyMessage.response"),
        onClick: copyAction,
      },
      ...(onFork && forkExchangeId
        ? [
            {
              id: "fork",
              icon: "fork_right" as const,
              label: t("chatbot.fork.action"),
              onClick: () => onFork(forkExchangeId),
              disabled: forkBusy,
            },
          ]
        : []),
    ],
    [copied, copyAction, t, onFork, forkExchangeId, forkBusy],
  );

  const hasContent = traceMessages.length > 0 || text.length > 0 || uiParts.length > 0 || isStreaming;
  if (!hasContent) return null;

  return (
    // Anchored once complete: a tour waits for the whole answer before pointing at it.
    <div className={styles.turn} data-tour={!isStreaming && text ? TOUR_ANCHORS.chatAnswer : undefined}>
      {/* ThoughtTrace owns its own expand/collapse — no wrapper needed */}
      {/* pendingToolCallIds is forwarded regardless of isStreaming: the SSE
          stream itself ends the instant the backend pauses for HITL approval
          (the interrupt closes the response), so isStreaming/waitResponse is
          already false by the time the confirmation prompt is showing — the
          exact moment this status needs to apply. Safe unconditionally: it
          can only ever match a combo entry that both shares one of these
          globally-unique call_ids AND still has no result, which a genuinely
          completed historical turn never does. */}
      {traceMessages.length > 0 && (
        <ThoughtTrace
          messages={traceMessages}
          done={!isStreaming}
          pendingToolCallIds={pendingToolCallIds}
          hitlAnswerSummariesByCallId={hitlAnswerSummariesByCallId}
          searchMatchCall={searchMatchCall}
        />
      )}

      <AssistantMessage
        ref={contentRef}
        text={text}
        searchMatch={searchMatch}
        isStreaming={isStreaming}
        uiParts={artifactParts}
        sources={sources}
        localLinksAsText={localLinksAsText}
        onSourceClick={!localLinksAsText && uiSources.length > 0 ? setActiveSourceIndex : undefined}
      />

      {!isStreaming && uiSources.length > 0 && (
        <div data-tour={TOUR_ANCHORS.chatSources}>
          <HorizontalScrollRow className={styles.sources}>
            {uiSources.map((src, i) => (
              <SourceCard
                key={src.id}
                source={src}
                index={i + 1}
                onClick={
                  localLinksAsText
                    ? undefined
                    : () => {
                        setActiveSourceIndex(i + 1);
                        setSelected({ source: sources[i], index: i + 1 });
                      }
                }
              />
            ))}
          </HorizontalScrollRow>
        </div>
      )}

      {!isStreaming && visibleParts.length > 0 && <UiParts parts={visibleParts} />}

      {!isStreaming && (text || (onFork && forkExchangeId)) && (
        <div className={styles.footer}>
          <ActionBar actions={actions} alwaysVisible />
          {/* Marginal by default; the billed total only when the marginal
              figure is not computable (Graph agents, pre-#2403 history). */}
          {marginalTokenUsage ? (
            <TokenUsageBadge usage={marginalTokenUsage} />
          ) : (
            tokenUsage && <TokenUsageBadge usage={tokenUsage} />
          )}
        </div>
      )}

      {selected && (
        <SourceDetailModal
          source={selected.source}
          index={selected.index}
          onClose={() => {
            setSelected(null);
            setActiveSourceIndex(null);
          }}
        />
      )}
    </div>
  );
});
