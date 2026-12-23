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

// Transformation layer between runtime API types and the UI conversation model.
// No business logic here — only shape mapping. Keeps UI components free of
// knowledge about the wire format.

import type { ChatMessage, LinkPart, VectorSearchHit } from "../../slices/runtime/runtimeOpenApi";
import type { Conversation, Message, MessageContent, Source, TraceMessage } from "../types/conversation.ts";
import type { RawUiPart } from "../types/parts";
import { conversationArtifactForHref } from "../../utils/downloadUtils";
import { isSafeRootPath, resolveSourceHref } from "./frontendPath";
import { sourceRepositoryLabel } from "./documentViewerUtils";
import { isFinalChannel, isTraceChannel, textOf, uiPartsOf } from "./traceUtils.ts";

// ── Source mapping ────────────────────────────────────────────────────────────

export function hasSourceText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function sourceName(hit: VectorSearchHit): Pick<Source, "title" | "isFileName"> {
  const title = hasSourceText(hit.title) ? hit.title.trim() : "";
  if ((hit.type === "document-segment" && title) || !hasSourceText(hit.file_name)) {
    return { title, isFileName: false };
  }
  return { title: hit.file_name, isFileName: true };
}

export function getSourceProvenance(hit: VectorSearchHit) {
  const folderPaths = [
    ...new Set(
      [hit.folder_path, ...(Array.isArray(hit.tag_full_paths) ? hit.tag_full_paths : [])].filter(hasSourceText),
    ),
  ];
  const repository = sourceRepositoryLabel(hit.repository);
  return { folderPaths, repository, isAttachment: hit.is_attachment === true };
}

export function hitToSource(hit: VectorSearchHit, index: number): Source {
  const { folderPaths, repository, isAttachment } = getSourceProvenance(hit);
  return {
    id: `${hit.uid}-${index}`,
    ...sourceName(hit),
    domain: folderPaths[0] ?? repository,
    isAttachment,
    faviconUrl: undefined,
    url: hit.citation_url ?? hit.repo_url ?? undefined,
    restricted: hit.confidential ?? false,
    score: hit.score,
    hit,
  };
}

/** Only structured documentary references join Sources; downloads and web links keep their renderers. */
export function documentSource(part: RawUiPart): Source | undefined {
  if (part.type !== "link" || !hasSourceText(part.document_uid) || typeof part.href !== "string") return;
  const attachment =
    part.kind === "download" && part.href.includes("/attachments/")
      ? conversationArtifactForHref(part.href, [part])
      : undefined;
  const document =
    part.kind === "citation" &&
    isSafeRootPath(part.href) &&
    part.href.split(/[?#]/)[0] === `/documents/${encodeURIComponent(part.document_uid)}`;
  if (!document && !attachment) return;
  const url = resolveSourceHref(part.href);
  const reference: LinkPart = {
    type: "link",
    kind: attachment ? "download" : "citation",
    href: part.href,
    document_uid: part.document_uid,
    title: hasSourceText(part.title) ? part.title : undefined,
    file_name: hasSourceText(part.file_name) ? part.file_name : undefined,
    mime: hasSourceText(part.mime) ? part.mime : undefined,
  };
  return {
    id: `document-${part.document_uid}`,
    title: reference.file_name || reference.title || "",
    isFileName: !!reference.file_name,
    isAttachment: !!attachment,
    url,
    restricted: false,
    reference,
  };
}

/** Preserve RAG order/indices and every passage; only generic document references are collapsed. */
export function turnSources(hits: readonly VectorSearchHit[], parts: readonly RawUiPart[]): Source[] {
  const sources = hits.map(hitToSource);
  const documents = new Set(hits.map((hit) => hit.uid));
  for (const part of parts) {
    const source = documentSource(part);
    const uid = source?.reference?.document_uid;
    if (!source || !uid) continue;
    if (documents.has(uid)) {
      if (source.isAttachment) {
        for (const existing of sources) {
          if (existing.hit?.uid === uid && existing.isAttachment && !existing.hit.unavailable) {
            existing.reference = source.reference;
            existing.url = source.url;
          }
        }
      }
      continue;
    }
    documents.add(uid);
    sources.push(source);
  }
  return sources;
}

// ── Message mapping ───────────────────────────────────────────────────────────

function contentFromChatMessage(msg: ChatMessage): MessageContent {
  const isStreaming = (msg.metadata?.extras as { streaming_delta?: boolean } | undefined)?.streaming_delta === true;
  if (isStreaming) {
    return { kind: "streaming", partial: textOf(msg) };
  }
  if (msg.channel === "error") {
    return { kind: "error", text: textOf(msg) };
  }
  return { kind: "text", text: textOf(msg) };
}

function traceFromMessages(msgs: ChatMessage[]): TraceMessage[] {
  return msgs
    .filter((m) => isTraceChannel(m.channel))
    .map((m, i) => ({
      id: `trace-${m.exchange_id ?? "x"}-${i}`,
      role: m.channel === "thought" || m.channel === "plan" ? ("thought" as const) : ("tool" as const),
      content: textOf(m),
      timestamp: m.timestamp ?? new Date().toISOString(),
    }));
}

// Groups a flat ChatMessage[] (one exchange) into a single UI Message.
// The exchange is identified by its exchange_id.
export function chatMessagesToMessage(exchangeMessages: ChatMessage[], parentId: string | null = null): Message | null {
  // Final message is the authoritative reply — take the highest-rank final.
  const finals = exchangeMessages
    .filter((m) => isFinalChannel(m.channel) && m.role === "assistant")
    .sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0));

  const userMsg = exchangeMessages.find((m) => m.role === "user");
  const finalMsg = finals[0];

  if (!userMsg && !finalMsg) return null;

  // Prefer the user message as the authoritative source for the exchange ID.
  const id = userMsg?.exchange_id ?? finalMsg?.exchange_id ?? crypto.randomUUID();
  const timestamp = userMsg?.timestamp ?? finalMsg?.timestamp ?? new Date().toISOString();

  const sources = turnSources(finalMsg?.metadata?.sources ?? [], finalMsg ? uiPartsOf(finalMsg) : []);

  const role = userMsg ? "user" : "assistant";
  const primaryMsg = userMsg ?? finalMsg!;
  const content = contentFromChatMessage(primaryMsg);
  const trace = traceFromMessages(exchangeMessages);

  return {
    id,
    role,
    content,
    sources,
    trace,
    timestamp,
    parentId,
    childrenIds: [],
    activeChildId: null,
  };
}

// ── Conversation assembly ─────────────────────────────────────────────────────

// Groups a flat ChatMessage[] (all messages in a session) into a Conversation.
// Pairs user + assistant frames that share the same exchange_id.
export function buildConversation(sessionId: string, title: string, allMessages: ChatMessage[]): Conversation {
  const byExchange = new Map<string, ChatMessage[]>();
  for (const m of allMessages) {
    const key = m.exchange_id ?? m.session_id ?? "orphan";
    const group = byExchange.get(key) ?? [];
    group.push(m);
    byExchange.set(key, group);
  }

  const messages: Record<string, Message> = {};
  const rootMessageIds: string[] = [];

  for (const [, group] of byExchange) {
    // Build the user message first.
    const userMsgs = group.filter((m) => m.role === "user");
    const assistantMsgs = group.filter((m) => m.role === "assistant");

    if (userMsgs.length > 0) {
      const userUiMsg = chatMessagesToMessage(userMsgs, null);
      if (userUiMsg) {
        messages[userUiMsg.id] = userUiMsg;
        rootMessageIds.push(userUiMsg.id);

        if (assistantMsgs.length > 0) {
          const assistantUiMsg = chatMessagesToMessage(assistantMsgs, userUiMsg.id);
          if (assistantUiMsg) {
            // Give the assistant reply a non-colliding ID — user and assistant
            // share the same exchange_id so a suffix is needed to keep both
            // entries distinct in the messages Record.
            const replyId = `${assistantUiMsg.id}:reply`;
            const reply: Message = { ...assistantUiMsg, id: replyId };
            messages[replyId] = reply;
            userUiMsg.childrenIds.push(replyId);
            userUiMsg.activeChildId = replyId;
          }
        }
      }
    }
  }

  const now = new Date().toISOString();
  return {
    id: sessionId,
    title,
    createdAt: now,
    updatedAt: now,
    rootMessageIds,
    messages,
  };
}

// Walks the active branch of the message tree in display order.
export function activeThread(conversation: Conversation): Message[] {
  const result: Message[] = [];

  const visit = (id: string) => {
    const msg = conversation.messages[id];
    if (!msg) return;
    result.push(msg);
    if (msg.activeChildId) visit(msg.activeChildId);
  };

  for (const rootId of conversation.rootMessageIds) {
    visit(rootId);
  }

  return result;
}
