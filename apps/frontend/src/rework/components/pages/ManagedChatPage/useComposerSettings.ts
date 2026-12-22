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

import type { DocumentLibrarySelection } from "@shared/molecules/DocumentLibraryScopePicker/documentLibrarySelection";
import { KeyCloakService } from "../../../../security/KeycloakService";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SearchPolicyName } from "../../../../slices/legacyKnowledgeFlow/knowledgeFlowOpenApi";
import type { ChatControlDescriptor, PreparationModels } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  type ComposerReasoningEffort,
  currentModelRow,
  effectiveReasoningEffort,
  modelChoiceKey,
  offerLabel,
} from "../../../features/capabilities/modelChoice";

import type { ChatMessage } from "../../../../slices/runtime/runtimeOpenApi";

type RagScope = "corpus_only" | "hybrid" | "general_only";

interface ComposerState {
  agentConfigurationRevision: number | null;
  searchPolicy: SearchPolicyName;
  ragScope: RagScope;
  /** null inherits the agent scope; empty arrays deliberately select nothing. */
  documentSelection: DocumentLibrarySelection | null;
  /** null follows the selected offer's default. "none" is an explicit choice. */
  reasoningEffort: ComposerReasoningEffort | null;
  askUser: boolean;
  /** The conversation's model choice; null runs the agent's recommended model. */
  chatProfileId: string | null;
  /** Its display name, kept to name it once it is no longer offered. */
  chatModelLabel: string | null;
}

/** `state` without a model choice the offers no longer hold or permit; `dropped` names it.
 *  An empty list proves nothing, and a withdrawn offer stays: the server runs its fallback. */
function withoutStaleChoice(
  state: ComposerState,
  model: PreparationModels | undefined,
): { state: ComposerState; dropped: string | null } {
  const rows = model?.offers ?? [];
  const kept = rows.some((row) => modelChoiceKey(row.key) === state.chatProfileId && row.permitted);
  if (!state.chatProfileId || rows.length === 0 || kept) return { state, dropped: null };
  return {
    state: { ...state, chatProfileId: null, chatModelLabel: null, reasoningEffort: null },
    dropped: state.chatModelLabel ?? state.chatProfileId,
  };
}

/** Reads a stock widget's `params.default` (RFC §3.3), e.g. `search_policy` /
 * `rag_scope`, from the ordered `chat_controls` list. */
function findDefault<T>(chatControls: readonly ChatControlDescriptor[], widget: string): T | undefined {
  const params = chatControls.find((c) => c.widget === widget)?.params as { default?: T } | undefined;
  return params?.default;
}

/** A remembered scope the `rag_scope` control no longer offers (e.g. "Your
 *  documents" on an attachments-only agent) falls back to the control default. */
function offeredRagScope(scope: RagScope, chatControls: readonly ChatControlDescriptor[]): RagScope {
  const params = chatControls.find((c) => c.widget === "rag_scope")?.params as
    | { default?: RagScope; options?: RagScope[] | null }
    | undefined;
  if (!params?.options || params.options.includes(scope)) return scope;
  return params.default ?? "hybrid";
}

function storageKey(sessionId: string): string {
  return `chat.composer.${KeyCloakService.GetSessionIdentity()}.${sessionId}`;
}

function readStorage(sessionId: string | null): Partial<ComposerState> {
  if (!sessionId) return {};
  try {
    const raw = sessionStorage.getItem(storageKey(sessionId));
    return raw ? (JSON.parse(raw) as Partial<ComposerState>) : {};
  } catch {
    return {};
  }
}

// Marks a stored state holding choices the user made, as opposed to the defaults
// and agent revision a mere visit records.
function hasStoredChoices(sessionId: string | null): boolean {
  return (readStorage(sessionId) as { choicesMade?: boolean }).choicesMade === true;
}

function writeStorage(sessionId: string, state: ComposerState, choicesMade = hasStoredChoices(sessionId)): void {
  try {
    sessionStorage.setItem(storageKey(sessionId), JSON.stringify(choicesMade ? { ...state, choicesMade } : state));
  } catch {
    // sessionStorage quota exceeded — silently ignore
  }
}

function buildInitial(sessionId: string | null, chatControls: readonly ChatControlDescriptor[]): ComposerState {
  const defaults: ComposerState = {
    agentConfigurationRevision: null,
    searchPolicy: findDefault<SearchPolicyName>(chatControls, "search_policy") ?? "hybrid",
    ragScope: findDefault<RagScope>(chatControls, "rag_scope") ?? "hybrid",
    documentSelection: null,
    reasoningEffort: null,
    askUser: findDefault<boolean>(chatControls, "ask_user_toggle") ?? true,
    chatProfileId: null,
    chatModelLabel: null,
  };
  const {
    choicesMade: _,
    reasoning,
    ...stored
  } = readStorage(sessionId) as Partial<ComposerState> & {
    reasoning?: boolean;
    choicesMade?: boolean;
  };
  // Older session choices recorded the on/off toggle. On requested high effort.
  if (stored.reasoningEffort === undefined && reasoning !== undefined) {
    stored.reasoningEffort = reasoning ? "high" : "none";
  }
  return { ...defaults, ...stored };
}

/**
 * Owns the per-session composer settings: search policy, RAG scope,
 * library selection, selected documents, reasoning and the model choice.
 *
 * Initialises from sessionStorage (user, space, agent, session or draft) when available,
 * otherwise from the `search_policy`/`rag_scope` chat-control descriptors'
 * `params.default` (CAPAB-01 #1976 — supersedes the retired
 * `EffectiveChatOptions.default_search_policy`/`default_search_rag_scope`).
 * Writes through to sessionStorage on every change so state survives
 * navigation within the same browser tab.
 *
 * Call reset() when the session changes to reinitialise from storage/defaults,
 * and bindSession() when a session id is minted for a conversation that had
 * none — that is the moment a pick made before the first message becomes
 * durable (#2369).
 */
export function useComposerSettings(
  sessionId: string | null,
  chatControls: readonly ChatControlDescriptor[],
  effectiveModel?: PreparationModels,
  scopeKey = "",
  onChoiceDropped?: (modelLabel: string) => void,
) {
  const scopedSession = useCallback((id: string | null) => `${scopeKey}:${id ?? "draft"}`, [scopeKey]);
  const [state, setState] = useState<ComposerState>(() => buildInitial(scopedSession(sessionId), chatControls));

  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = scopedSession(sessionId);
  const effectiveModelRef = useRef(effectiveModel);
  effectiveModelRef.current = effectiveModel;
  const onChoiceDroppedRef = useRef(onChoiceDropped);
  onChoiceDroppedRef.current = onChoiceDropped;
  // Read by bindSession() below, which fires from a callback and so cannot
  // close over the render-time state.
  const stateRef = useRef(state);
  stateRef.current = state;

  // Fresh preparation descriptors must not overwrite an explicit choice,
  // including one made before the first session id exists.
  const userEditedRef = useRef(false);
  // Choices restored from storage (e.g. a reload) were made for the revision they carry.
  const restoredChoicesRef = useRef(hasStoredChoices(scopedSession(sessionId)));

  // chatControls arrives async (an eager prepare-execution call, RFC §3.7). If
  // it was empty at mount and no sessionStorage data exists for this session,
  // apply the resolved defaults now. Defaults only ever fill a gap: a resolved
  // value the user chose themselves outranks them.
  useEffect(() => {
    if (chatControls.length === 0) return;
    if (userEditedRef.current) return;
    if (Object.keys(readStorage(sessionIdRef.current)).length > 0) return;
    setState(buildInitial(sessionIdRef.current, chatControls));
  }, [chatControls]);

  // The offers arrive or refresh after mount: a choice they no longer hold goes, visibly.
  useEffect(() => {
    const { state: checked, dropped } = withoutStaleChoice(stateRef.current, effectiveModel);
    if (dropped === null) return;
    stateRef.current = checked;
    writeStorage(sessionIdRef.current, checked);
    setState(checked);
    onChoiceDroppedRef.current?.(dropped);
  }, [effectiveModel]);

  const update = useCallback(
    (patch: Partial<ComposerState>) => {
      userEditedRef.current = true;
      const next = { ...stateRef.current, ...patch };
      stateRef.current = next;
      writeStorage(scopedSession(sessionId), next, true);
      setState(next);
    },
    [sessionId, scopedSession],
  );

  const reset = useCallback(
    (nextSessionId: string | null, nextChatControls: readonly ChatControlDescriptor[]) => {
      userEditedRef.current = false;
      sessionIdRef.current = scopedSession(nextSessionId);
      restoredChoicesRef.current = hasStoredChoices(scopedSession(nextSessionId));
      const initial = buildInitial(scopedSession(nextSessionId), nextChatControls);
      stateRef.current = initial;
      setState(initial);
    },
    [scopedSession],
  );

  const acceptPreparation = useCallback((revision: number, controls: readonly ChatControlDescriptor[]) => {
    const previous = stateRef.current.agentConfigurationRevision;
    if (previous === revision) return;
    // A conversation, or a draft holding choices made for the old agent, stays
    // pinned. A draft the user has not touched simply follows an agent edited meanwhile.
    const untouchedDraft =
      !userEditedRef.current && !restoredChoicesRef.current && sessionIdRef.current.endsWith(":draft");
    if (previous !== null && !untouchedDraft) {
      throw { status: 409, data: { code: "agent_configuration_changed" } };
    }
    const next = {
      ...((previous === null &&
        !userEditedRef.current &&
        Object.keys(readStorage(sessionIdRef.current)).length === 0) ||
      untouchedDraft
        ? buildInitial(null, controls)
        : stateRef.current),
      agentConfigurationRevision: revision,
    };
    stateRef.current = next;
    if (sessionIdRef.current) writeStorage(sessionIdRef.current, next);
    setState(next);
  }, []);

  const discardDraft = useCallback(() => {
    try {
      sessionStorage.removeItem(storageKey(scopedSession(null)));
    } catch {
      // Same best-effort browser persistence as readStorage/writeStorage.
    }
  }, [scopedSession]);

  // Move the scoped draft to its assigned session before router binding.
  // An untouched draft must not freeze asynchronous control defaults.
  const bindSession = useCallback(
    (nextSessionId: string) => {
      if (!userEditedRef.current && Object.keys(readStorage(scopedSession(null))).length === 0) return;
      writeStorage(
        scopedSession(nextSessionId),
        stateRef.current,
        userEditedRef.current || hasStoredChoices(scopedSession(null)),
      );
      discardDraft();
    },
    [scopedSession, discardDraft],
  );

  const restoreForkSettings = useCallback(
    (saved: NonNullable<ChatMessage["metadata"]>["fork_settings"], models: PreparationModels | undefined) => {
      // Browser choices made on this copy take precedence on later visits.
      if (!saved || userEditedRef.current || hasStoredChoices(sessionIdRef.current)) return;
      const choice = saved.model_choice ? modelChoiceKey(saved.model_choice) : null;
      const offer = models?.offers.find((entry) => modelChoiceKey(entry.key) === choice);
      const initial: ComposerState = {
        ...stateRef.current,
        chatProfileId: choice,
        chatModelLabel: offer ? offerLabel(offer) : choice,
        reasoningEffort: saved.reasoning_effort ?? (saved.reasoning == null ? null : saved.reasoning ? "high" : "none"),
        askUser: saved.ask_user ?? stateRef.current.askUser,
        searchPolicy: saved.search_policy ?? stateRef.current.searchPolicy,
        ragScope: saved.search_rag_scope ?? stateRef.current.ragScope,
        documentSelection:
          saved.selected_document_libraries_ids != null || saved.selected_document_uids != null
            ? {
                folderIds: saved.selected_document_libraries_ids ?? [],
                documentIds: saved.selected_document_uids ?? [],
              }
            : null,
      };
      const dropped = choice && !offer?.permitted ? initial.chatModelLabel : null;
      const checked = dropped
        ? { ...initial, chatProfileId: null, chatModelLabel: null, reasoningEffort: null }
        : initial;
      stateRef.current = checked;
      restoredChoicesRef.current = true;
      writeStorage(sessionIdRef.current, checked, true);
      setState(checked);
      if (dropped) onChoiceDroppedRef.current?.(dropped);
    },
    [],
  );

  const setSearchPolicy = useCallback((p: SearchPolicyName) => update({ searchPolicy: p }), [update]);

  const setRagScope = useCallback((s: RagScope) => update({ ragScope: s }), [update]);

  const setDocumentSelection = useCallback(
    (selection: DocumentLibrarySelection | null) => update({ documentSelection: selection }),
    [update],
  );

  const setReasoningEffort = useCallback(
    (reasoningEffort: ComposerReasoningEffort) => update({ reasoningEffort }),
    [update],
  );
  const setAskUser = useCallback((value: boolean) => update({ askUser: value }), [update]);

  // An effort selected for one model does not override another model's default.
  const setChatProfileId = useCallback(
    (profileId: string) => {
      const model = effectiveModelRef.current;
      const row = model?.offers.find((entry) => modelChoiceKey(entry.key) === profileId && entry.selectable);
      if (!row) return;
      const current = currentModelRow(model, stateRef.current.chatProfileId);
      update({
        chatProfileId: profileId,
        chatModelLabel: offerLabel(row),
        reasoningEffort: current === row ? stateRef.current.reasoningEffort : null,
      });
    },
    [update],
  );

  return {
    restoreForkSettings,
    agentConfigurationRevision: state.agentConfigurationRevision,
    acceptPreparation,
    searchPolicy: state.searchPolicy,
    ragScope: offeredRagScope(state.ragScope, chatControls),
    documentSelection: state.documentSelection,
    reasoningEffort: effectiveReasoningEffort(
      currentModelRow(effectiveModel, state.chatProfileId),
      state.reasoningEffort,
    ),
    setReasoningEffort,
    askUser: state.askUser,
    setAskUser,
    chatProfileId: state.chatProfileId,
    setChatProfileId,
    setSearchPolicy,
    setRagScope,
    setDocumentSelection,
    reset,
    bindSession,
    discardDraft,
  };
}
