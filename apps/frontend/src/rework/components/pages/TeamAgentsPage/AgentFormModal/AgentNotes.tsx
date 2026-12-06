// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { MarkdownRenderer } from "@shared/molecules/MarkdownRenderer/MarkdownRenderer";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useSpaceAccess } from "@hooks/useSpaceAccess";
import { conflictFrom, errorText, type StaleWrite } from "@rework/features/teamWiki/wikiErrors";
import {
  useAgentNotesQuery,
  useProposeAgentNotesMutation,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { ManagedAgentInstanceSummary } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { WikiRevisions } from "../../TeamWikiPage/WikiRevisions";
import { WikiProposals } from "../../TeamWikiPage/WikiProposals";
import styles from "./AgentNotes.module.css";

const WikiEditor = lazy(async () => ({ default: (await import("../../TeamWikiPage/WikiEditor")).WikiEditor }));

/** One document per agent; the Wiki owns revisions and publication decisions. */
export function AgentNotes({ spaceId, instance }: { spaceId: string; instance: ManagedAgentInstanceSummary }) {
  const { t } = useTranslation();
  const { showSuccess } = useToast();
  const access = useSpaceAccess(spaceId, "write");
  const agentInstanceId = instance.agent_instance_id;
  const notes = useAgentNotesQuery({ spaceId, agentInstanceId }, { refetchOnMountOrArgChange: true });
  const [propose, submitting] = useProposeAgentNotesMutation();
  const [draft, setDraft] = useState<{ content: string; revision: string | null; generation: number } | null>(null);
  const [conflict, setConflict] = useState<StaleWrite | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [proposalsOpen, setProposalsOpen] = useState(false);
  const detail = notes.currentData;
  const active = instance.selected_capability_ids?.includes("agent_notes") ?? false;
  const save = async (contentMd: string) => {
    if (!draft) return;
    try {
      const result = await propose({
        spaceId,
        agentInstanceId,
        updateWikiContentRequest: { content_md: contentMd, base_revision_id: draft.revision },
      }).unwrap();
      showSuccess({
        summary: t(result.status === "published" ? "rework.wiki.proposal.published" : "rework.wiki.proposal.submitted"),
      });
      setDraft(null);
      setConflict(null);
    } catch (error) {
      const stale = conflictFrom(error);
      if (stale) setConflict(stale);
      else throw error; // The shared editor keeps the draft and displays the error.
    }
  };
  return (
    <section className={styles.notes} aria-label={t("rework.agentNotes.title")}>
      <p className={styles.hint}>{t("rework.agentNotes.description", { agent: instance.display_name })}</p>
      <p className={styles.hint}>{t(active ? "rework.agentNotes.active" : "rework.agentNotes.inactive")}</p>
      {draft ? (
        <Suspense fallback={<Spinner size={20} />}>
          <WikiEditor
            key={draft.generation}
            title={t("rework.agentNotes.title")}
            initialContent={draft.content}
            maxChars={4000}
            saving={submitting.isLoading}
            conflict={conflict}
            hint={t(access.allowed ? "rework.agentNotes.editorHint" : "rework.agentNotes.memberHint")}
            saveLabel={t(access.allowed ? "rework.wiki.proposals.publish" : "rework.agentNotes.propose")}
            onSave={save}
            onCancel={() => {
              setDraft(null);
              setConflict(null);
            }}
            onTakeTheirs={(content) => {
              setDraft({ content, revision: conflict?.currentRevisionId ?? null, generation: draft.generation + 1 });
              setConflict(null);
            }}
          />
        </Suspense>
      ) : notes.isError ? (
        <div role="alert">
          <p>{errorText(notes.error)}</p>
          <Button color="primary" variant="text" size="small" onClick={() => void notes.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : !detail ? (
        <Spinner size={20} />
      ) : (
        <>
          <div className={styles.actions}>
            <Button
              color="primary"
              variant="outlined"
              size="small"
              disabled={notes.isFetching || !access.settled}
              onClick={() =>
                setDraft({ content: detail.content_md, revision: detail.revision_id ?? null, generation: 0 })
              }
            >
              {t(access.allowed ? "rework.agentNotes.edit" : "rework.agentNotes.propose")}
            </Button>
            <Button color="primary" variant="text" size="small" onClick={() => setProposalsOpen(true)}>
              {t("rework.wiki.proposals.title")}
            </Button>
            <Button
              color="primary"
              variant="text"
              size="small"
              disabled={!detail.revision_id}
              onClick={() => setHistoryOpen(true)}
            >
              {t("rework.wiki.history.title")}
            </Button>
          </div>
          {detail.content_md ? <MarkdownRenderer text={detail.content_md} /> : <p>{t("rework.agentNotes.empty")}</p>}
        </>
      )}
      {detail && (
        <WikiRevisions
          key={detail.revision_id ?? "empty"}
          open={historyOpen}
          spaceId={spaceId}
          pageId={detail.page.page_id}
          currentRevisionId={detail.revision_id ?? null}
          canRestore={access.allowed}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {proposalsOpen && (
        <WikiProposals
          spaceId={spaceId}
          ownerAgentInstanceId={agentInstanceId}
          canEdit={access.allowed}
          pages={detail ? [detail.page] : []}
          onClose={() => setProposalsOpen(false)}
        />
      )}
    </section>
  );
}
