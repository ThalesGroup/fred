// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import type { Draft } from "../../slices/controlPlane/controlPlaneOpenApi";

/**
 * What a conversation file is when it is copied into the Wiki or a folder: one of
 * the conversation's stored files, as the person saw it, or a draft that Control
 * Plane exports from the capability holding it, under `name` when given.
 */
export type ConversationFileSource =
  | { document_id: string; expected_content_id?: string | null }
  | { draft: Draft; name?: string };

/** A selected conversation file; its source is read only when it is copied. */
export interface CopyableConversationFile {
  key: string;
  name: string;
  prepareSource: () => Promise<ConversationFileSource>;
}

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
