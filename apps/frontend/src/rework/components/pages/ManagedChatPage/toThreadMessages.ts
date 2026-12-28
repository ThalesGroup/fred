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

// Pure view-model fold: ChatMessage stream → ThreadMessage rows.
// Extracted from useManagedChat so the fold is unit-testable (#1977) — it is
// the exact place chat parts used to be pre-folded lossily (links only) and
// must now retain every ui_part raw, unknown kinds included.

import type {
  ChatMessage,
  HitlRequestPart,
  HitlResponsePart,
  VectorSearchHit,
} from "../../../../slices/runtime/runtimeOpenApi";
import type { RuntimeAwaitingHumanEvent } from "@hooks/useChatSse";
import type { ModelOfferKey, PreparationModelOffer } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { modelChoiceKey, offerModelName } from "@rework/features/capabilities/modelChoice";
import type { SessionAttachment } from "@rework/types/attachments";
import type { RawUiPart } from "@rework/types/parts";
import type { ThreadMessage } from "@rework/types/thread";
import { storedMentions } from "@rework/utils/agentMentions";
import type { TokenUsage } from "@rework/types/conversation";
import {
  canonicalPart,
  humanizeToolName,
  isTraceChannel,
  skillLoadOf,
  textOf,
  toolCallId,
  uiPartsOf,
} from "../../../utils/traceUtils";
import { hitlAnswerSummary, type HitlAnswerSummary } from "../../../utils/hitlAnswerSummary";
import { AGENT_ACTION_STAGE } from "@rework/features/agentActions/agentActionStage";

function isUserMessage(m: ChatMessage): boolean {
  return m.role === "user" && (m.channel as string) !== "hitl_response";
}

/** The displayed user messages' timestamps as one string: streamed frames leave it equal, so a memo on it holds. */
export function userMessageTimes(messages: ChatMessage[]): string {
  return messages
    .filter(isUserMessage)
    .map((m) => m.timestamp)
    .join("\n");
}

/** Validate persisted references; their names survive removal and fork-copy failures. */
export function messageAttachments(message: ChatMessage): SessionAttachment[] | undefined {
  const extras = message.metadata?.extras;
  if (!extras || !("attachments" in extras)) return undefined;
  const refs: unknown = extras.attachments;
  if (!Array.isArray(refs)) return [];
  return refs.flatMap((ref: unknown, index) => {
    if (
      !ref ||
      typeof ref !== "object" ||
      !("name" in ref) ||
      typeof ref.name !== "string" ||
      !("mime" in ref) ||
      typeof ref.mime !== "string"
    )
      return [];
    const documentUid = "document_id" in ref && typeof ref.document_id === "string" ? ref.document_id : undefined;
    return [
      {
        attachmentId: documentUid ?? `unavailable:${message.rank}:${index}`,
        sessionId: message.session_id,
        documentUid,
        contentId: "content_id" in ref && typeof ref.content_id === "string" ? ref.content_id : null,
        name: ref.name,
        mime: ref.mime,
        summaryMd: "",
        status: "ready" as const,
        ...(!documentUid ? { availability: "unavailable" as const } : {}),
      },
    ];
  });
}

// Old messages retain names only: a date match cannot establish an image reference.
export function attachmentsByMessageTime(
  userTimes: string,
  attachments: SessionAttachment[],
): Map<string, SessionAttachment[]> {
  const times = userTimes.split("\n");
  const placed = new Map<string, SessionAttachment[]>();
  for (const attachment of attachments) {
    if (attachment.status !== "ready") continue;
    const created = Date.parse(attachment.createdAt ?? "");
    const time = times.find((candidate) => Date.parse(candidate) >= created);
    if (time)
      placed.set(time, [
        ...(placed.get(time) ?? []),
        { attachmentId: attachment.attachmentId, name: attachment.name, summaryMd: "", status: "ready" },
      ]);
  }
  return placed;
}

function isPauseMetadata(m: ChatMessage): boolean {
  return m.channel === "system_note" && m.metadata?.extras?.pause_metadata === true;
}

function hasLegacyPauseMetadata(m: ChatMessage): boolean {
  const metadata = m.metadata;
  return (
    m.channel === "hitl_request" &&
    Boolean(
      metadata?.sources?.length ||
        metadata?.ui_parts?.length ||
        metadata?.token_usage ||
        metadata?.context_tokens != null ||
        metadata?.model,
    )
  );
}

function hitlRequestPart(m: ChatMessage): HitlRequestPart | undefined {
  return m.parts?.[0] as HitlRequestPart | undefined;
}

function hitlResponsePart(m: ChatMessage): HitlResponsePart | undefined {
  return m.parts?.[0] as HitlResponsePart | undefined;
}

type HitlHistoryPair = {
  request: ChatMessage;
  response?: ChatMessage;
};

function pairHitlHistory(messages: ChatMessage[]): HitlHistoryPair[] {
  const requests = messages.filter((m) => (m.channel as string) === "hitl_request");
  const responses = messages.filter((m) => (m.channel as string) === "hitl_response");
  const legacyResponses = responses.filter((candidate) => !hitlResponsePart(candidate)?.occurrence_id);
  // In order: a node looping in one exchange, or a reused tool call id, pauses again
  // with the same occurrence, and its answer is the next one for that occurrence.
  const responsesByOccurrence = new Map<string, ChatMessage[]>();
  for (const response of responses) {
    const occurrenceId = hitlResponsePart(response)?.occurrence_id;
    if (!occurrenceId) continue;
    const answers = responsesByOccurrence.get(occurrenceId);
    if (answers) answers.push(response);
    else responsesByOccurrence.set(occurrenceId, [response]);
  }
  let legacyResponseIndex = 0;

  return requests.map((request) => {
    const occurrenceId = hitlRequestPart(request)?.occurrence_id;
    const response = occurrenceId
      ? responsesByOccurrence.get(occurrenceId)?.shift()
      : legacyResponses[legacyResponseIndex++];
    return { request, response };
  });
}

// Groups messages by exchange_id, preserving first-appearance order — the exact
// grouping `toThreadMessages` folds over. Shared so `reconstructPendingHitl`
// (which needs only the LAST exchange) can never drift from that grouping.
function groupByExchange(messages: ChatMessage[]): { order: string[]; groups: Map<string, ChatMessage[]> } {
  const order: string[] = [];
  const groups = new Map<string, ChatMessage[]>();
  for (const msg of messages) {
    const eid = msg.exchange_id;
    if (!groups.has(eid)) {
      order.push(eid);
      groups.set(eid, []);
    }
    groups.get(eid)!.push(msg);
  }
  return { order, groups };
}

// Only confirmed pending questions (or legacy unannotated history) offer actions.
export function reconstructPendingHitls(messages: ChatMessage[]): RuntimeAwaitingHumanEvent[] {
  const { order, groups } = groupByExchange(
    messages.filter((message) => message.metadata?.extras?.steering_state !== "pending"),
  );
  const lastEid = order[order.length - 1];
  if (lastEid === undefined) return [];

  return pairHitlHistory(groups.get(lastEid)!)
    .filter(({ response }) => response === undefined)
    .flatMap(({ request }) => {
      const part = hitlRequestPart(request);
      if (!part || (part.resume_status && part.resume_status !== "pending")) return [];
      return [
        {
          type: "awaiting_human" as const,
          session_id: request.session_id,
          exchange_id: lastEid,
          payload: {
            title: part.title ?? null,
            question: part.question ?? null,
            choices: part.choices ?? [],
            free_text: part.free_text ?? false,
            stage: part.stage ?? null,
            interrupt_id: part.interrupt_id ?? null,
            occurrence_id: part.occurrence_id ?? null,
            pending_calls: (part.pending_calls ?? []).map((c) => ({
              tool_call_id: c.tool_call_id ?? "",
              tool_name: c.tool_name ?? "",
              args_preview: c.args_preview ?? "",
            })),
          },
        },
      ];
    });
}

export function reconstructPendingHitl(messages: ChatMessage[]): RuntimeAwaitingHumanEvent | null {
  return reconstructPendingHitls(messages)[0] ?? null;
}

/**
 * Maps a persisted HITL choice id (`HitlResponsePart.choice_id`) to an i18n key
 * for display in the chat, or `null` for an id this map doesn't know.
 *
 * Why this exists: the backend's `make_hitl_response` never populates `label`
 * (see `agent_app.py`'s history-persist path) — only the raw `choice_id`
 * ("proceed"/"cancel", the ONLY ids the tool-approval gate uses today) survives
 * into history, so without this the chat bubble showed the literal untranslated
 * id. This stays a plain function (not `useTranslation()`) because
 * `toThreadMessages` is a pure, hookless fold — the caller resolves the key via
 * `t()` at render time. An unrecognized id (e.g. a future bespoke Graph-authored
 * question) returns `null` so the caller can fall back to the raw text instead
 * of showing nothing.
 */
// A tool-approval reply recalls which tools the decision was about.
function toolApprovalSummary(request: HitlRequestPart, response: HitlResponsePart): HitlAnswerSummary {
  return {
    ...hitlAnswerSummary(request, response),
    toolNames: (request.pending_calls ?? []).map((call) => humanizeToolName(call.tool_name)),
    answerKey: response.choice_id ? hitlResponseKey(response.choice_id) : null,
  };
}

export function hitlResponseKey(choiceId: string): string | null {
  if (choiceId === "proceed") return "rework.hitlPrompt.accepted";
  if (choiceId === "cancel") return "rework.hitlPrompt.refused";
  return null;
}

/**
 * What a turn genuinely ADDED, as opposed to what it was billed (#2403).
 *
 * Within a conversation the context only grows, so a turn's new input is the
 * context it ends with minus the context the PREVIOUS turn ended with. That
 * span covers the previous answer as it is re-sent, the new question, and the
 * growth from this turn's tool rounds. Everything else in the billed figure is
 * older history being re-sent — real cost, shown in the header, but not new.
 *
 * The anchor is the previous `contextTokens` ALONE — deliberately not
 * `+ output(T-1)`. Adding the previous turn's output assumes all of it comes
 * back in the next prompt, and it does not: reasoning tokens are counted in
 * `output_tokens` but dropped from replay (`checkpoint_hygiene.py` —
 * "reasoning from closed turns is dropped"). That over-subtracted by however
 * much the model had reasoned, understating the turn and, on a short answer
 * with a long reasoning block, driving the figure negative. Live case: a turn
 * whose two tool rows read +2254 and +332 displayed 2534 new input tokens —
 * the parts visibly exceeded the whole.
 *
 * The previous answer therefore counts as output when produced and as input
 * when re-sent. That is not double counting: both are real, at different
 * rates.
 *
 * `previousContextTokens` is `0` before the first turn (nothing in context
 * yet, so a first turn's whole prompt is genuinely new) and `null` once the
 * chain is broken by a turn that reported no `contextTokens` — there, the
 * honest answer is "unknown", and the caller falls back to the billed total
 * rather than subtracting a stale anchor and understating the turn.
 */
export function marginalTokenUsage(
  contextTokens: number | null | undefined,
  billed: TokenUsage | null,
  previousContextTokens: number | null,
): TokenUsage | null {
  if (contextTokens == null || billed == null || previousContextTokens == null) return null;
  // Clamped: history trimming can leave a turn ending on a smaller context
  // than the one before it, and a negative "new tokens" reads as a bug.
  const newInput = Math.max(0, contextTokens - previousContextTokens);
  return {
    input_tokens: newInput,
    output_tokens: billed.output_tokens,
    total_tokens: newInput + billed.output_tokens,
    // Deliberately no cache_read_tokens: caching is a property of a whole
    // prompt, not of a delta. The header still reports it.
  };
}

/**
 * Conversation-level total for the chat header (#2403).
 *
 * Sums exactly what the per-message badges show, so the header reconciles with
 * the thread: a reader adding up the messages lands on the header figure.
 * Summing the provider's per-call usage there instead put 72 595 above two
 * messages reading 16 871 and 3 136 — the same parts-versus-whole mismatch
 * that made the per-tool badges unreadable, one level up.
 *
 * Because each turn's displayed input is `contextTokens(T) - contextTokens(T-1)`,
 * the sum telescopes to `contextTokens(last) + every output` — the tokens the
 * conversation actually holds.
 */
export function conversationTokenTotals(messages: ThreadMessage[]): TokenUsage {
  const total: TokenUsage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };

  for (const message of messages) {
    // Same fallback the badge applies: a turn with no marginal figure shows
    // its billed one, so the header must add the same number the reader sees.
    const shown = message.marginalTokenUsage ?? message.tokenUsage;
    if (!shown) continue;
    total.input_tokens += shown.input_tokens;
    total.output_tokens += shown.output_tokens;
    total.total_tokens += shown.total_tokens;
  }

  return total;
}

function dialogueText(message: ChatMessage): string {
  if (
    message.channel !== "final" ||
    (message.role !== "user" && message.role !== "assistant") ||
    !message.parts.some((part) => part.type === "code")
  )
    return textOf(message);
  return message.parts
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type !== "code") return "";
      if (message.role === "user") return part.code;
      let fenceLength = 3;
      for (const run of part.code.matchAll(/~+/g)) fenceLength = Math.max(fenceLength, run[0].length + 1);
      const fence = "~".repeat(fenceLength);
      const language = (part.language ?? "").replace(/[^\w+-]/g, "");
      return "\n\n" + fence + language + "\n" + part.code + "\n" + fence + "\n\n";
    })
    .join("");
}

export function toThreadMessages(
  messages: ChatMessage[],
  isStreaming: boolean,
  attachmentsByTime?: ReadonlyMap<string, SessionAttachment[]>,
  attachmentInventory?: readonly SessionAttachment[],
  inventoryVerified = false,
  deletedAttachmentIds?: ReadonlySet<string>,
  offers?: readonly PreparationModelOffer[],
  selectedModel?: ModelOfferKey,
): ThreadMessage[] {
  const pending = messages
    .filter((message) => message.metadata?.extras?.steering_state === "pending")
    .sort((a, b) => b.rank - a.rank);
  const exchanges = groupByExchange([
    ...messages.filter((message) => message.metadata?.extras?.steering_state !== "pending"),
    ...pending,
  ]);
  // A steered user message starts a new display segment inside its persisted exchange.
  const order: string[] = [];
  const groups = new Map<string, ChatMessage[]>();
  const segmentOrigins = new Map<string, string>();
  for (const eid of exchanges.order) {
    let segmentId = eid;
    let hasUser = false;
    let splitAfterReplyRank: number | null = null;
    for (const message of exchanges.groups.get(eid)!) {
      if (splitAfterReplyRank !== null) {
        segmentId = `${eid}:after-steer-reply:${splitAfterReplyRank}`;
        splitAfterReplyRank = null;
      } else if (isUserMessage(message) && hasUser) {
        segmentId = `${eid}:steer:${message.rank}`;
      }
      if (isUserMessage(message)) hasUser = true;
      if (!groups.has(segmentId)) {
        order.push(segmentId);
        groups.set(segmentId, []);
        segmentOrigins.set(segmentId, eid);
      }
      groups.get(segmentId)!.push(message);
      if (Array.isArray(message.metadata?.extras?.steered_reply_for)) splitAfterReplyRank = message.rank;
    }
  }

  const result: ThreadMessage[] = [];
  const offersByKey = new Map<string, PreparationModelOffer>();
  const byReportedName = new Map<string, PreparationModelOffer | null>();
  for (const offer of offers ?? []) {
    offersByKey.set(modelChoiceKey(offer.key), offer);
    // Older replies can contain the ID twice. Neither spelling identifies a
    // source if multiple catalogues match.
    const id = offer.key.upstream_model_id;
    for (const name of [id, id + id]) byReportedName.set(name, byReportedName.has(name) ? null : offer);
  }
  let previousReply: { choice: ModelOfferKey; row: ThreadMessage } | undefined;
  function markModelChange(next?: ModelOfferKey) {
    if (!previousReply || !next) return;
    const { choice, row } = previousReply;
    const key = modelChoiceKey(choice);
    if (key === modelChoiceKey(next)) return;
    const offer = offersByKey.get(key);
    const name = offer ? offerModelName(offer) : choice.upstream_model_id;
    row.modelLabel = `${name} | ${offer?.source_name || choice.source_id}`;
  }
  const lastEid = [...order]
    .reverse()
    .find((eid) => groups.get(eid)!.some((message) => message.metadata?.extras?.steering_state !== "pending"));
  // Rolling anchor for the marginal computation above. Exchanges are walked
  // in order, so each turn sees the context the previous one ended on.
  //
  // Starting at 0 assumes `messages` is the WHOLE conversation, which the
  // history store currently guarantees (it has no pagination). If windowed
  // loading is ever added, the first loaded exchange would be a mid-
  // conversation turn measured against an empty context and would report its
  // entire prompt as new — seed this from the turn before the window instead
  // of 0, or pass null to fall back to the billed total.
  let previousContextTokens: number | null = 0;

  for (const [segmentIndex, eid] of order.entries()) {
    const msgs = groups.get(eid)!;
    const isLast = eid === lastEid;

    const userMsg = msgs.find(isUserMessage);
    if (userMsg) {
      const loaded = msgs.map(skillLoadOf).find((load) => load?.origin === "user" && !load.child);
      const invocation: unknown = userMsg.metadata?.extras?.skill_invocation;
      const name =
        loaded?.name ??
        (invocation && typeof invocation === "object" && "name" in invocation && typeof invocation.name === "string"
          ? invocation.name
          : null);
      const selections: unknown = userMsg.metadata?.extras?.skill_invocations;
      const skillNames = Array.isArray(selections)
        ? [
            ...new Set(
              selections.flatMap((item: unknown) =>
                item && typeof item === "object" && "name" in item && typeof item.name === "string" ? [item.name] : [],
              ),
            ),
          ]
        : name
          ? [name]
          : [];
      result.push({
        id: `${eid}:user`,
        historyRanks: userMsg.channel === "final" ? [userMsg.rank] : undefined,
        role: "user",
        text: dialogueText(userMsg),
        isStreaming: false,
        steeringState: userMsg.metadata?.extras?.steering_state === "pending" ? "pending" : undefined,
        pendingMessageId:
          userMsg.metadata?.extras?.steering_state === "pending" &&
          typeof userMsg.metadata?.extras?.steered_message_id === "string"
            ? userMsg.metadata.extras.steered_message_id
            : undefined,
        traceMessages: [],
        sources: [],
        uiParts: [],
        command: userMsg.metadata?.command ?? null,
        mentions: storedMentions(userMsg.metadata?.mentions),
        skillName: skillNames[0] ?? null,
        skillNames,
        skillInvocations: Array.isArray(selections)
          ? selections.filter(
              (item): item is { skill_id: string; space_id: string; name: string } =>
                !!item &&
                typeof item === "object" &&
                typeof item.skill_id === "string" &&
                typeof item.space_id === "string" &&
                typeof item.name === "string",
            )
          : [],
        builtinSkillIds: msgs.flatMap((message) => {
          const load = skillLoadOf(message);
          return load?.origin === "user" && !load.child && load.builtin ? [load.skill_id] : [];
        }),
        attachments:
          messageAttachments(userMsg)?.map((reference) => {
            const current = attachmentInventory?.find((item) => item.documentUid === reference.documentUid);
            return {
              ...current,
              ...reference,
              previewPath: current?.previewPath,
              availability: !reference.documentUid
                ? "unavailable"
                : current
                  ? undefined
                  : inventoryVerified || deletedAttachmentIds?.has(reference.documentUid)
                    ? "deleted"
                    : "unavailable",
            };
          }) ?? attachmentsByTime?.get(userMsg.timestamp),
      });
    }

    let traceMessages = msgs.filter((m) => isTraceChannel(m.channel) && !isPauseMetadata(m));
    const resolvedCallIds = new Set(
      traceMessages.flatMap((m) => m.parts.flatMap((p) => (p.type === "tool_result" ? [p.call_id] : []))),
    );
    const traceCallIds = new Set(traceMessages.map(toolCallId).filter(Boolean));
    const hitlAnswerSummariesByCallId: Record<string, ReturnType<typeof hitlAnswerSummary>> = {};
    const pairs = pairHitlHistory(msgs);
    for (const { request: hitlReqMsg, response: hitlRespMsg } of pairs) {
      const requestPart = hitlRequestPart(hitlReqMsg);
      const pairId = requestPart?.occurrence_id ?? String(hitlReqMsg.rank);
      const resumeStatus = !hitlRespMsg ? requestPart?.resume_status : undefined;
      const inactive = resumeStatus === "unavailable" || resumeStatus === "unknown";
      if (inactive) {
        const callIds = new Set((requestPart?.pending_calls ?? []).map((call) => call.tool_call_id));
        if (requestPart?.stage === "agent_question" && requestPart.occurrence_id) {
          callIds.add(requestPart.occurrence_id);
        }
        traceMessages = traceMessages.map((message) =>
          message.channel === "tool_call" && callIds.has(toolCallId(message))
            ? {
                ...message,
                metadata: {
                  ...message.metadata,
                  extras: { ...message.metadata?.extras, hitl_resume_status: resumeStatus },
                },
              }
            : message,
        );
      }
      if (
        requestPart?.stage === "agent_question" &&
        hitlRespMsg &&
        requestPart.occurrence_id &&
        traceCallIds.has(requestPart.occurrence_id)
      ) {
        hitlAnswerSummariesByCallId[requestPart.occurrence_id] = {
          ...hitlAnswerSummary(requestPart, hitlResponsePart(hitlRespMsg)!),
          historyRank: hitlRespMsg.rank,
        };
        continue;
      }
      // An unanswered trailing request is live state reconstructed below the
      // thread, not a second read-only copy of the same prompt.
      if (!(isLast && !hitlRespMsg && !inactive) && !(requestPart?.stage === "agent_question" && hitlRespMsg)) {
        result.push({
          id: `${eid}:hitl_req:${pairId}`,
          role: "hitl_request",
          text: requestPart?.question ?? "",
          isStreaming: false,
          traceMessages: [],
          sources: [],
          uiParts: [],
          hitlRequest: requestPart,
          hitlDecision: hitlRespMsg ? hitlResponsePart(hitlRespMsg)?.choice_id : undefined,
          hitlResumeStatus: inactive ? resumeStatus : undefined,
        });
      }

      if (hitlRespMsg) {
        const responsePart = hitlResponsePart(hitlRespMsg);
        // Rebuild cancellations after reload; real or optimistic results take precedence.
        // A refused agent action has the tool's own result.
        if (responsePart?.choice_id === "cancel" && requestPart?.stage !== AGENT_ACTION_STAGE) {
          for (const call of requestPart?.pending_calls ?? []) {
            if (!call.tool_call_id || resolvedCallIds.has(call.tool_call_id)) continue;
            traceMessages.push({
              ...hitlRespMsg,
              role: "tool",
              channel: "tool_result",
              parts: [
                { type: "tool_result", call_id: call.tool_call_id, failure: { code: "not_approved" }, content: "" },
              ],
            });
            resolvedCallIds.add(call.tool_call_id);
          }
        }
        // An agent action's past card shows how it ended; the choice alone would read
        // Accepted for a failure, or Refused for a card that was only closed.
        if (requestPart?.stage === AGENT_ACTION_STAGE) continue;
        result.push({
          id: `${eid}:hitl_resp:${pairId}`,
          historyRanks: [hitlRespMsg.rank],
          role: "hitl_response",
          text:
            responsePart?.choice_id && responsePart?.text
              ? `${responsePart.label ?? responsePart.choice_id}: ${responsePart.text}`
              : (responsePart?.label ?? responsePart?.choice_id ?? responsePart?.text ?? ""),
          hitlSkipped: responsePart?.skipped === true,
          hitlAnswerSummary:
            requestPart?.stage === "agent_question" && responsePart
              ? hitlAnswerSummary(requestPart, responsePart)
              : requestPart?.stage === "tool_approval" && responsePart
                ? toolApprovalSummary(requestPart, responsePart)
                : undefined,
          isStreaming: false,
          traceMessages: [],
          sources: [],
          uiParts: [],
        });
      }
    }

    const pairedResponses = new Set(pairs.map((pair) => pair.response));
    for (const message of msgs) {
      if (message.role !== "user" || message.channel !== "hitl_response" || pairedResponses.has(message)) continue;
      const response = hitlResponsePart(message);
      if (!response?.text || response.skipped) continue;
      result.push({
        id: `${eid}:hitl_resp_rank:${message.rank}`,
        historyRanks: [message.rank],
        role: "hitl_response",
        text: response.text,
        isStreaming: false,
        traceMessages: [],
        sources: [],
        uiParts: [],
      });
    }

    const finalMessages: ChatMessage[] = [];
    const metadataMessages: ChatMessage[] = [];
    for (const message of msgs) {
      const channel = message.channel as string;
      if (isPauseMetadata(message) || hasLegacyPauseMetadata(message)) {
        metadataMessages.push(message);
      } else if (
        message.role !== "user" &&
        channel !== "hitl_request" &&
        channel !== "hitl_response" &&
        !isTraceChannel(message.channel)
      ) {
        finalMessages.push(message);
        metadataMessages.push(message);
      }
    }

    if (
      traceMessages.length > 0 ||
      finalMessages.length > 0 ||
      metadataMessages.length > 0 ||
      (isStreaming && isLast)
    ) {
      const sources: VectorSearchHit[] = [];
      const sourceKeys = new Set<string>();
      const uiParts: RawUiPart[] = [];
      const partKeys = new Set<string>();
      let tokenUsage: TokenUsage | null = null;
      let contextTokens: number | null = null;
      let replyMetadata: ChatMessage["metadata"];
      for (const message of metadataMessages) {
        const meta = message.metadata;
        if (message.role === "assistant" && message.channel === "final") replyMetadata = meta;
        if (meta?.token_usage) {
          const usage = meta.token_usage;
          tokenUsage ??= { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
          tokenUsage.input_tokens += usage.input_tokens ?? 0;
          tokenUsage.output_tokens += usage.output_tokens ?? 0;
          tokenUsage.total_tokens += usage.total_tokens ?? 0;
        }
        if (typeof meta?.context_tokens === "number") {
          contextTokens = meta.context_tokens;
        }
        for (const part of uiPartsOf(message)) {
          const key = canonicalPart(part);
          if (partKeys.has(key)) continue;
          partKeys.add(key);
          uiParts.push(part);
        }
      }
      // A pause is only a snapshot: resumed tool results can add sources before the final frame.
      const sourceMessages = finalMessages.some((message) => message.metadata?.sources?.length)
        ? metadataMessages
        : [...metadataMessages, ...traceMessages];
      for (const message of sourceMessages) {
        for (const source of message.metadata?.sources ?? []) {
          const key = JSON.stringify([
            source.uid,
            source.rank,
            source.content,
            source.title,
            source.page,
            source.section,
            source.chunk_index,
            source.citation_url,
          ]);
          if (sourceKeys.has(key)) continue;
          sourceKeys.add(key);
          sources.push(source);
        }
      }
      const marginal = marginalTokenUsage(contextTokens, tokenUsage, previousContextTokens);
      const nextSegmentId = order[segmentIndex + 1];
      if (contextTokens !== null || !nextSegmentId || segmentOrigins.get(nextSegmentId) !== segmentOrigins.get(eid)) {
        previousContextTokens = contextTokens;
      }
      // Raw retention (#1977): every ui_part — link, geo, capability kinds,
      // and kinds this build does not know — survives into the view model.
      const reply: ThreadMessage = {
        id: `${eid}:assistant`,
        historyRanks: finalMessages.flatMap((message) =>
          message.role === "assistant" && message.channel === "final" ? [message.rank] : [],
        ),
        role: "assistant",
        text: finalMessages.map(dialogueText).join(""),
        forkExchangeId: finalMessages.find(
          (message) => message.role === "assistant" && message.channel === "final" && message.metadata?.forkable,
        )?.exchange_id,
        isStreaming:
          isStreaming && isLast && !finalMessages.some((m) => Array.isArray(m.metadata?.extras?.steered_reply_for)),
        traceMessages,
        hitlAnswerSummariesByCallId,
        sources,
        uiParts,
        tokenUsage,
        contextTokens,
        marginalTokenUsage: marginal,
      };
      if (!reply.isStreaming && reply.text) {
        const choice =
          replyMetadata?.model_choice ??
          replyMetadata?.fork_settings?.model_choice ??
          byReportedName.get(replyMetadata?.model?.trim() ?? "")?.key;
        markModelChange(choice);
        previousReply = choice ? { choice, row: reply } : undefined;
      }
      result.push(reply);
    }
  }

  // The composer already names the active model. Its selection can end the
  // last run before a new question is sent, without relabelling older runs.
  markModelChange(selectedModel);
  return result;
}
