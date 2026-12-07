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

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Disclosure from "@shared/atoms/Disclosure/Disclosure";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import TextArea from "@shared/atoms/TextArea/TextArea";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { relativeTime } from "@rework/features/tasks/taskLabels";
import {
  useAgentMemoryQuery,
  useDecideAgentMemoryProposalMutation,
  useEditAgentMemoryNoteMutation,
  useForgetAgentMemoryNoteMutation,
  useRememberAgentMemoryNoteMutation,
} from "../../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { AgentMemoryNote, AgentMemoryProposal } from "../../../../../../slices/controlPlane/controlPlaneOpenApi";
import { MemoryNoteTile } from "@rework/features/capabilities/memory/MemoryNoteTile";
import { MemoryProposalTile } from "@rework/features/capabilities/memory/MemoryProposalTile";
import styles from "./MemorySection.module.css";

/** Mirrors the Control Plane limits on one agent's memory. */
const MAX_NOTE_LENGTH = 500;
const MAX_ACTIVE_NOTES = 20;

/** Where focus goes once the list re-renders: one note's or proposal's action
 * button, or the new-note field when it is gone. `waitWhile` keeps the request
 * pending while a stale list still shows the note being replaced. */
type PendingFocus = { noteId: string | null; action: "edit" | "remove" | "approve"; waitWhile?: string };

type MemorySectionProps = {
  spaceId: string;
  agentInstanceId: string;
};

/** The agent's memory, as its editors manage it: the changes members proposed,
 * the active notes, a field to add one, and the recently removed notes.
 * Changes and decisions apply at once, outside the form's Save. */
export function MemorySection({ spaceId, agentInstanceId }: MemorySectionProps) {
  const { t } = useTranslation();
  const { showError } = useToast();
  const scope = { spaceId, agentInstanceId };
  const { currentData, isLoading, isError, refetch } = useAgentMemoryQuery(
    { ...scope, includeForgotten: true },
    { refetchOnMountOrArgChange: true },
  );
  const [remember, { isLoading: adding }] = useRememberAgentMemoryNoteMutation();
  const [forget] = useForgetAgentMemoryNoteMutation();
  const [editNote] = useEditAgentMemoryNoteMutation();
  const [decideProposal] = useDecideAgentMemoryProposalMutation();
  const [deciding, setDeciding] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ noteId: string; draft: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const sectionRef = useRef<HTMLDivElement>(null);
  const newNoteRef = useRef<HTMLTextAreaElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);

  // The server lists notes by their first version's date, so an edited note keeps its place.
  const notes = currentData?.notes ?? [];
  const active = notes.filter((note) => !note.forgotten_at);
  const forgotten = notes.filter((note) => note.forgotten_at);
  const replacedIds = new Set(notes.map((note) => note.revises_note_id).filter(Boolean));
  const full = active.length >= MAX_ACTIVE_NOTES;
  const pending = (currentData?.proposals ?? []).filter((proposal) => !proposal.decision);
  const noteText = (noteId: string | null) => notes.find((note) => note.note_id === noteId)?.content;

  // Focus goes back to the note's action after an edit closes or a removal,
  // since the control that had it is gone or was disabled.
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    const button = target.noteId
      ? sectionRef.current?.querySelector<HTMLButtonElement>(
          `[data-note-id="${CSS.escape(target.noteId)}"][data-note-action="${target.action}"]`,
        )
      : null;
    if (button && !button.disabled) {
      pendingFocus.current = null;
      button.focus();
      return;
    }
    if (target.waitWhile && active.some((note) => note.note_id === target.waitWhile)) return;
    pendingFocus.current = null;
    newNoteRef.current?.focus();
  });

  const who = (name: string | null) => name ?? t("rework.mcp.authorUnavailable");
  const when = (iso: string) => relativeTime(Date.parse(iso), t);

  const add = async () => {
    const content = draft.trim();
    if (!content) return;
    try {
      await remember({ ...scope, rememberAgentMemoryNoteRequest: { content } }).unwrap();
      setDraft("");
    } catch (error) {
      const code = (error as { data?: { code?: string } } | undefined)?.data?.code;
      showError({
        summary: t(code === "memory_full" ? "capability.memory.manage.full" : "capability.memory.manage.addFailed"),
      });
    }
  };

  const remove = async (note: AgentMemoryNote) => {
    setRemoving(note.note_id);
    try {
      await forget({ ...scope, noteId: note.note_id }).unwrap();
      const index = active.findIndex((entry) => entry.note_id === note.note_id);
      const neighbour = active[index + 1] ?? active[index - 1];
      pendingFocus.current = { noteId: neighbour?.note_id ?? null, action: "remove" };
    } catch {
      showError({ summary: t("capability.memory.manage.removeFailed") });
    } finally {
      setRemoving(null);
    }
  };

  /** Approving applies the change with its proposer as author; either way the
   * proposal leaves the list. */
  const decide = async (proposal: AgentMemoryProposal, decision: "approved" | "rejected") => {
    setDeciding(proposal.proposal_id);
    try {
      await decideProposal({
        ...scope,
        proposalId: proposal.proposal_id,
        decideAgentMemoryProposalRequest: { decision },
      }).unwrap();
      const index = pending.findIndex((entry) => entry.proposal_id === proposal.proposal_id);
      const neighbour = pending[index + 1] ?? pending[index - 1];
      pendingFocus.current = { noteId: neighbour?.proposal_id ?? null, action: "approve" };
    } catch (error) {
      const code = (error as { data?: { code?: string } } | undefined)?.data?.code;
      showError({
        summary: t(
          code === "memory_full"
            ? "capability.memory.manage.full"
            : code === "memory_note_forgotten"
              ? "capability.memory.proposal.stale"
              : "capability.memory.proposal.decideFailed",
        ),
      });
    } finally {
      setDeciding(null);
    }
  };

  const cancelEdit = (note: AgentMemoryNote) => {
    pendingFocus.current = { noteId: note.note_id, action: "edit" };
    setEditing(null);
  };

  /** The server replaces the note in one step: the old text moves to the
   * history and the new note keeps its place. */
  const saveEdit = async (note: AgentMemoryNote) => {
    if (!editing) return;
    const content = editing.draft.trim();
    if (!content || content === note.content) {
      cancelEdit(note);
      return;
    }
    setSaving(true);
    try {
      const saved = await editNote({
        ...scope,
        noteId: note.note_id,
        rememberAgentMemoryNoteRequest: { content },
      }).unwrap();
      pendingFocus.current = { noteId: saved?.note_id ?? note.note_id, action: "edit", waitWhile: note.note_id };
      setEditing(null);
    } catch {
      showError({ summary: t("capability.memory.manage.editFailed") });
    } finally {
      setSaving(false);
    }
  };

  if (isLoading) return <Spinner size={20} statusText={t("capability.memory.manage.loading")} />;
  if (isError && !currentData) {
    return (
      <div className={styles.section}>
        <span className={styles.empty}>{t("capability.memory.manage.loadFailed")}</span>
        <div>
          <Button color="primary" variant="text" size="small" onClick={() => void refetch()}>
            {t("capability.memory.manage.retry")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div ref={sectionRef} className={styles.section}>
      {pending.length > 0 && (
        <div className={styles.review}>
          <span className={styles.reviewTitle}>{t("capability.memory.proposal.title")}</span>
          <ul className={styles.list} aria-label={t("capability.memory.proposal.pendingAria")}>
            {pending.map((proposal) => (
              <MemoryProposalTile key={proposal.proposal_id} proposal={proposal} target={noteText(proposal.note_id)}>
                <span className={styles.noteActions}>
                  <IconButton
                    variant="icon"
                    size="medium"
                    color="on-surface-retreat"
                    icon={{ category: "outlined", type: "check" }}
                    title={t("capability.memory.proposal.approve")}
                    data-note-id={proposal.proposal_id}
                    data-note-action="approve"
                    disabled={deciding !== null && deciding !== proposal.proposal_id}
                    loading={deciding === proposal.proposal_id}
                    onClick={() => void decide(proposal, "approved")}
                  />
                  <IconButton
                    variant="icon"
                    size="medium"
                    color="on-surface-retreat"
                    icon={{ category: "outlined", type: "close" }}
                    title={t("capability.memory.proposal.reject")}
                    disabled={deciding !== null}
                    onClick={() => void decide(proposal, "rejected")}
                  />
                </span>
              </MemoryProposalTile>
            ))}
          </ul>
        </div>
      )}
      {active.length === 0 ? (
        <span className={styles.empty}>{t("capability.memory.manage.empty")}</span>
      ) : (
        <ul className={styles.list} aria-label={t("capability.memory.manage.listAria")}>
          {active.map((note) =>
            editing?.noteId === note.note_id ? (
              <li key={note.note_id} className={styles.noteEditing}>
                <TextArea
                  label={t("capability.memory.manage.noteLabel")}
                  value={editing.draft}
                  onChange={(event) => setEditing({ noteId: note.note_id, draft: event.target.value })}
                  rows={2}
                  maxLength={MAX_NOTE_LENGTH}
                  disabled={saving}
                  autoFocus
                />
                <div className={styles.editActions}>
                  <Button
                    color="primary"
                    variant="text"
                    size="small"
                    disabled={saving}
                    onClick={() => cancelEdit(note)}
                  >
                    {t("capability.memory.manage.cancel")}
                  </Button>
                  <Button
                    color="primary"
                    variant="tonal"
                    size="small"
                    disabled={saving || !editing.draft.trim()}
                    onClick={() => void saveEdit(note)}
                  >
                    {t("capability.memory.manage.save")}
                  </Button>
                </div>
              </li>
            ) : (
              <MemoryNoteTile key={note.note_id} note={note}>
                <span className={styles.noteActions}>
                  <IconButton
                    variant="icon"
                    size="medium"
                    color="on-surface-retreat"
                    icon={{ category: "outlined", type: "edit" }}
                    title={t("capability.memory.manage.edit")}
                    data-note-id={note.note_id}
                    data-note-action="edit"
                    disabled={removing === note.note_id || editing !== null}
                    onClick={() => setEditing({ noteId: note.note_id, draft: note.content })}
                  />
                  <IconButton
                    variant="icon"
                    size="medium"
                    color="on-surface-retreat"
                    icon={{ category: "outlined", type: "delete" }}
                    title={t("capability.memory.manage.remove")}
                    data-note-id={note.note_id}
                    data-note-action="remove"
                    loading={removing === note.note_id}
                    onClick={() => void remove(note)}
                  />
                </span>
              </MemoryNoteTile>
            ),
          )}
        </ul>
      )}

      <div className={styles.add}>
        <TextArea
          ref={newNoteRef}
          label={t("capability.memory.manage.newNote")}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          rows={2}
          maxLength={MAX_NOTE_LENGTH}
          disabled={adding || full}
          explanation={full ? t("capability.memory.manage.full") : undefined}
        />
        <div>
          <Button
            color="primary"
            variant="tonal"
            size="small"
            icon={{ category: "outlined", type: "add" }}
            disabled={adding || full || !draft.trim()}
            onClick={() => void add()}
          >
            {t("capability.memory.manage.add")}
          </Button>
        </div>
      </div>

      {forgotten.length > 0 && (
        <Disclosure title={t("capability.memory.manage.history")}>
          <ul className={styles.list} aria-label={t("capability.memory.manage.historyAria")}>
            {forgotten.map((note) => (
              <li key={note.note_id} className={styles.historyItem}>
                <span className={styles.content}>{note.content}</span>
                <span className={styles.meta}>
                  {t(
                    replacedIds.has(note.note_id)
                      ? "capability.memory.manage.replacedBy"
                      : "capability.memory.manage.removedBy",
                    { user: who(note.forgotten_by_name) },
                  )}
                  {` · ${when(note.forgotten_at as string)}`}
                </span>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}
