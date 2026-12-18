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

import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import type { Action } from "@shared/molecules/ActionBar/ActionBar";
import type { TokenUsage } from "@rework/types/conversation";
import styles from "./AssistantTurn.module.css";
import { forkResources } from "./forkResources";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { groupTraceEntries, textOf, toolCallId } from "@rework/utils/traceUtils";
import { documentReadTraceSteps } from "@rework/utils/toolDetailProjection";
import { splitAssistantActivity } from "./activitySections";

interface AssistantTurnProps {
  text: string;
  searchMatch?: boolean;
  searchMatchProgressRank?: number;
  activityCards?: readonly { rank: number; id: string; content: ReactNode }[];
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
  inheritedLocalDocuments?: ReadonlySet<string>;
  forkBusy?: boolean;
  onFork?: (exchangeId: string) => void;
  /** call_ids of every tool call currently gated behind an unanswered HITL prompt, if any — see statusForEntry(). */
  pendingToolCallIds?: readonly string[] | null;
}

// Memoized: sibling turns in a long thread must not re-render on unrelated
// parent renders (e.g. a composer keystroke, or a streaming delta on a
// different message) — see #2221.
export const AssistantTurn = memo(function AssistantTurn({
  text,
  searchMatch,
  searchMatchProgressRank,
  activityCards,
  searchMatchCall,
  traceMessages,
  hitlAnswerSummariesByCallId,
  sources,
  uiParts,
  tokenUsage,
  marginalTokenUsage,
  isStreaming,
  forkExchangeId,
  inheritedLocalDocuments,
  forkBusy,
  onFork,
  pendingToolCallIds,
}: AssistantTurnProps) {
  const { t } = useTranslation();
  const [activeSourceIndex, setActiveSourceIndex] = useState<number | null>(null);
  const [selected, setSelected] = useState<{ source: VectorSearchHit; index: number } | null>(null);
  const { copied, confirmCopied } = useCopyConfirmation();
  const contentRef = useRef<HTMLDivElement>(null);

  // All hooks before any conditional returns.
  const activitySections = useMemo(() => splitAssistantActivity(traceMessages), [traceMessages]);
  const turnOpen = useMemo(() => {
    if (activitySections.length === 1) return undefined;
    if (isStreaming) return true;
    const pending = new Set(pendingToolCallIds ?? []);
    return traceMessages.some((message) => pending.has(toolCallId(message)));
  }, [activitySections.length, isStreaming, pendingToolCallIds, traceMessages]);
  const getDocumentReadSteps = useMemo(() => {
    if (activitySections.length < 2) return undefined;
    let steps: ReturnType<typeof documentReadTraceSteps> | undefined;
    return () => (steps ??= documentReadTraceSteps(groupTraceEntries(traceMessages)));
  }, [activitySections.length, traceMessages]);
  const inheritedResources = useMemo(
    () => (inheritedLocalDocuments ? forkResources(sources, inheritedLocalDocuments) : undefined),
    [inheritedLocalDocuments, sources],
  );
  const uiSources = useMemo(
    () =>
      sources.flatMap((source, i) =>
        inheritedResources?.hiddenCitations.has(i + 1)
          ? []
          : [{ hit: source, card: hitToSource(source, i), index: i + 1 }],
      ),
    [sources, inheritedResources],
  );
  const visibleParts = useMemo(
    () =>
      inheritedResources
        ? uiParts.filter(
            (part) =>
              part.type !== "link" || typeof part.href !== "string" || !inheritedResources.omitResource(part.href),
          )
        : uiParts,
    [inheritedResources, uiParts],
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
      ...(text
        ? [
            {
              id: "copy",
              icon: copied ? ("check" as const) : ("content_copy" as const),
              label: copied ? t("chatbot.copyMessage.copied") : t("chatbot.copyMessage.response"),
              onClick: copyAction,
            },
          ]
        : []),
      ...(onFork && forkExchangeId
        ? [
            {
              id: "fork",
              icon: "call_split" as const,
              label: t("chatbot.fork.action"),
              onClick: () => onFork(forkExchangeId),
              disabled: forkBusy,
            },
          ]
        : []),
    ],
    [text, copied, copyAction, t, onFork, forkExchangeId, forkBusy],
  );

  const hasContent =
    traceMessages.length > 0 || text.length > 0 || sources.length > 0 || uiParts.length > 0 || isStreaming;
  if (!hasContent) return null;

  let nextCardIndex = 0;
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
      {activitySections.map((section, index) => {
        const running = isStreaming && index === activitySections.length - 1;
        const firstCardIndex = nextCardIndex;
        while (
          activityCards &&
          nextCardIndex < activityCards.length &&
          (!section.progressAfter || activityCards[nextCardIndex].rank < section.progressAfter.rank)
        ) {
          nextCardIndex += 1;
        }
        return (
          <Fragment key={section.key}>
            {(section.messages.length > 0 || running) && (
              <ThoughtTrace
                messages={section.messages}
                done={!running}
                groupToolAttempts
                turnOpen={turnOpen}
                showCollapsedReasoningPreview={activitySections.length === 1}
                showInitialSkillPins={index === 0}
                getDocumentReadSteps={getDocumentReadSteps}
                pendingToolCallIds={pendingToolCallIds}
                hitlAnswerSummariesByCallId={hitlAnswerSummariesByCallId}
                searchMatchCall={
                  searchMatchCall && section.messages.some((message) => toolCallId(message) === searchMatchCall.callId)
                    ? searchMatchCall
                    : undefined
                }
              />
            )}
            {activityCards
              ?.slice(firstCardIndex, nextCardIndex)
              .map((card) => <Fragment key={card.id}>{card.content}</Fragment>)}
            {section.progressAfter && (
              <AssistantMessage
                text={textOf(section.progressAfter)}
                isStreaming={false}
                searchMatch={section.progressAfter.rank === searchMatchProgressRank}
                onSourceClick={uiSources.length > 0 ? setActiveSourceIndex : undefined}
                hiddenCitations={inheritedResources?.hiddenCitations}
                omitResource={inheritedResources?.omitResource}
              />
            )}
          </Fragment>
        );
      })}

      <AssistantMessage
        ref={contentRef}
        text={text}
        searchMatch={searchMatch}
        isStreaming={isStreaming}
        onSourceClick={uiSources.length > 0 ? setActiveSourceIndex : undefined}
        hiddenCitations={inheritedResources?.hiddenCitations}
        omitResource={inheritedResources?.omitResource}
      />

      {!isStreaming && uiSources.length > 0 && (
        <div data-tour={TOUR_ANCHORS.chatSources}>
          <HorizontalScrollRow className={styles.sources}>
            {uiSources.map(({ card, hit, index }) => (
              <SourceCard
                key={card.id}
                source={card}
                index={index}
                onClick={() => {
                  setActiveSourceIndex(index);
                  setSelected({ source: hit, index });
                }}
              />
            ))}
          </HorizontalScrollRow>
        </div>
      )}

      {!isStreaming && visibleParts.length > 0 && <UiParts parts={visibleParts} />}

      {!isStreaming && actions.length > 0 && (
        <div className={styles.footer} data-tour={forkExchangeId ? TOUR_ANCHORS.chatFork : undefined}>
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
