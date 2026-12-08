// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState } from "react";
import type { SessionDetails } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  useResolveDocumentScopeMutation,
  type DocumentScopeSelection,
} from "../../../../slices/knowledgeFlow/knowledgeFlowOpenApi";

type ForkSettings = NonNullable<SessionDetails["fork_composer_settings"]>;
export type UnverifiedForkScope = { libraries: ReadonlySet<string>; documents: ReadonlySet<string> };
const BATCH_SIZE = 256;

function ids(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string"))] : [];
}

export function useForkComposerScope(teamId: string, snapshot?: ForkSettings | null) {
  const selection = useMemo(
    () => ({
      libraries: ids(snapshot?.selected_document_libraries_ids),
      documents: ids(snapshot?.selected_document_uids),
    }),
    [snapshot],
  );
  const needsScope = Boolean(selection.libraries.length || selection.documents.length);
  const [resolve] = useResolveDocumentScopeMutation();
  const [resolved, setResolved] = useState<{ teamId: string; snapshot: ForkSettings; data: DocumentScopeSelection }>();
  useEffect(() => {
    if (!snapshot || !needsScope) return;
    let active = true;
    let pending: ReturnType<typeof resolve> | undefined;
    async function check() {
      if (!snapshot) return;
      const libraries: string[] = [];
      const documents: string[] = [];
      const count = Math.max(selection.libraries.length, selection.documents.length);
      try {
        for (let offset = 0; active && offset < count; offset += BATCH_SIZE) {
          pending = resolve({
            resolveDocumentScopeRequest: {
              team_id: teamId,
              library_ids: selection.libraries.slice(offset, offset + BATCH_SIZE),
              document_uids: selection.documents.slice(offset, offset + BATCH_SIZE),
            },
          });
          const allowed = await pending.unwrap();
          libraries.push(...(allowed.library_ids ?? []));
          documents.push(...(allowed.document_uids ?? []));
        }
      } catch {
        // A failed batch has no verified selections.
      }
      if (active) setResolved({ teamId, snapshot, data: { library_ids: libraries, document_uids: documents } });
    }
    void check();
    return () => {
      active = false;
      pending?.abort();
    };
  }, [needsScope, resolve, selection, snapshot, teamId]);

  const verified = resolved?.teamId === teamId && resolved.snapshot === snapshot ? resolved.data : undefined;
  const settings = useMemo(
    () =>
      !snapshot || !needsScope
        ? (snapshot ?? undefined)
        : {
            ...snapshot,
            selected_document_libraries_ids: verified?.library_ids ?? [],
            selected_document_uids: verified?.document_uids ?? [],
          },
    [needsScope, snapshot, verified],
  );
  const unverifiedScope = useMemo((): UnverifiedForkScope | undefined => {
    if (!needsScope) return undefined;
    const libraries = new Set(verified?.library_ids);
    const documents = new Set(verified?.document_uids);
    return {
      libraries: new Set(selection.libraries.filter((id) => !libraries.has(id))),
      documents: new Set(selection.documents.filter((uid) => !documents.has(uid))),
    };
  }, [needsScope, selection, verified]);
  return {
    settings,
    unverifiedScope,
    loading: needsScope && !verified,
    unavailable: needsScope && Boolean(verified && !verified.document_uids?.length && !verified.library_ids?.length),
  };
}
