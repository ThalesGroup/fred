// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Why a write to a space's documents or folders did not happen, in the person's words:
// one sentence per Control Plane code, whether the person wrote (an import, a version,
// a restore) or accepted an agent's proposal. Every surface says the same thing.

import type { TFunction } from "i18next";
import { normalizeApiError } from "@core/errors/normalizeApiError";

const KEYS = "rework.writeFailure";
/** The codes worded for a folder, which holds the documents they are about. */
const FOLDER_WORDS = new Set(["knowledge_base_managed", "processing_active"]);

export interface WriteFailureOptions {
  /** The write was on a folder; the default is a document. */
  folder?: boolean;
  /** The write was an agent's proposal: a stale one is for the agent to propose again. */
  agent?: boolean;
}

/** The sentence for `code`; a code without one gets the generic "try again". */
export function writeFailure(
  code: string | null | undefined,
  t: TFunction,
  { folder = false, agent = false }: WriteFailureOptions = {},
): string {
  const key = folder && code && FOLDER_WORDS.has(code) ? `${code}_folder` : (code ?? "other");
  return t(`${KEYS}.${key}`, { context: agent ? "agent" : undefined, defaultValue: t(`${KEYS}.other`) });
}

/** The sentence for a refused Control Plane request. */
export const writeRefusal = (error: unknown, t: TFunction, options?: WriteFailureOptions) =>
  writeFailure(normalizeApiError(error).code, t, options);
