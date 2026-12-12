// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// What an agent's `create_folder` or `save_to_folder` call asks, read from the
// approval's argument preview, and the request key its card writes with.

import { v5 as uuidv5 } from "uuid";
import type { DocumentCopy } from "../../../../slices/controlPlane/controlPlaneOpenApi";

export type DocumentAction =
  | { kind: "create"; parentId: string | null; name: string }
  | {
      kind: "save";
      folderId: string;
      name: string | null;
      /** The copy's source, as the folder copy route takes it. */
      source: Pick<DocumentCopy, "source_document_id" | "draft">;
      /** A name to show when the agent gave none: a workspace file's own. */
      sourceName: string | null;
      sourceKind: "document" | "written" | "word" | "workspace";
    };

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/** The call's arguments; the short ones always survive the preview's 1 200-character cut. */
export function documentActionFrom(tool: string, preview: string | undefined): DocumentAction | null {
  let args: Record<string, unknown>;
  try {
    args = preview ? (JSON.parse(preview) as Record<string, unknown>) : {};
  } catch {
    return null;
  }
  if (tool === "create_folder") {
    const name = text(args.name);
    return name ? { kind: "create", parentId: text(args.parent_id), name } : null;
  }
  if (tool !== "save_to_folder") return null;
  const folderId = text(args.folder_id);
  const document = text(args.document_id);
  const written = text(args.writable_document_id);
  const word = args.word_template_document === true;
  const path = text(args.workspace_path)?.replace(/^\/+/, "") ?? null;
  if (!folderId || [document, written, word || null, path].filter(Boolean).length !== 1) return null;
  const common = { kind: "save" as const, folderId, name: text(args.name) };
  if (document)
    return { ...common, source: { source_document_id: document }, sourceName: null, sourceKind: "document" };
  if (written)
    return {
      ...common,
      source: { draft: { kind: "writable_document", document_id: written } },
      sourceName: null,
      sourceKind: "written",
    };
  if (word) return { ...common, source: { draft: { kind: "word_template" } }, sourceName: null, sourceKind: "word" };
  return {
    ...common,
    source: { draft: { kind: "workspace_file", path: path! } },
    sourceName: path!.split("/").pop() ?? null,
    sourceKind: "workspace",
  };
}

/** The key Control Plane expects for this accepted call; the agent's tool reads the outcome by it. */
export function agentActionKey(sessionId: string, toolCallId: string): string {
  return uuidv5(`fred:agent-action:${sessionId}:${toolCallId}`, uuidv5.URL);
}
