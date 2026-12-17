import type { ConversationContextUsage } from "../../../slices/runtime/runtimeOpenApi";

export type RequestConversationContext = (
  sessionId: string | null,
  chatProfileId: string | null,
  compact: boolean,
  signal: AbortSignal,
) => Promise<ConversationContextUsage | null>;

export class ConversationContextError extends Error {
  readonly status: number;
  readonly detail?: string;

  constructor(status: number, detail?: string) {
    super("Conversation context request failed");
    this.status = status;
    this.detail = detail;
  }
}
