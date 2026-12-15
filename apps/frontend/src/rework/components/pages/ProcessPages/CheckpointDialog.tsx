// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A checkpoint, opened from its diamond on the band: what it decides on (its
// phases, criteria, required deliverables, deciders), then either the decision
// form or the recorded decision, which its deciders can reopen. One person records
// the committee's decision; there is no vote per member. A checkpoint is decidable at
// any time: deliverables not linked yet are shown, never in the way.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import Chip from "@shared/atoms/Chip/Chip";
import StatusBadge, { type StatusBadgeTone } from "@shared/atoms/StatusBadge/StatusBadge";
import TextArea from "@shared/atoms/TextArea/TextArea";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import Select from "@shared/molecules/Select/Select";
import { ProcessItem, ProcessItemGroup } from "./ProcessItem";
import type { ProcessCheckpoint } from "./processYaml";
import type { ProcessActionInput, ProcessCheckpointAction, ProcessMember, ProcessViewState } from "./processTypes";
import styles from "./CheckpointDialog.module.css";

type Outcome = Exclude<ProcessCheckpointAction, "reopen_checkpoint">;
const OUTCOMES: Outcome[] = ["decide_go", "decide_go_with_conditions", "decide_no_go"];
/** The diamond's and the badge's state: upcoming until a decision is recorded. */
export type CheckpointState = "upcoming" | "go" | "go_with_conditions" | "no_go";
export const CHECKPOINT_TONES: Record<CheckpointState, StatusBadgeTone> = {
  upcoming: "neutral",
  go: "success",
  go_with_conditions: "warning",
  no_go: "error",
};

export function checkpointState(status: string | undefined): CheckpointState {
  return status === "go" || status === "go_with_conditions" || status === "no_go" ? status : "upcoming";
}

/** Today in the person's time zone, as the date field writes it. */
const today = () => {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

export interface CheckpointDialogProps {
  checkpoint: ProcessCheckpoint;
  state: ProcessViewState;
  phaseName: (key: string) => string;
  roleName: (key: string) => string;
  deliverableName: (key: string) => string;
  holders: (roleKey: string) => string[];
  personName: (id: string) => string;
  /** Project members who can take part in a decision. */
  members: ProcessMember[];
  /** Why this person cannot take the action now; undefined when they can. */
  whyNot: (action: ProcessCheckpointAction) => string | undefined;
  readOnly: boolean;
  busy: boolean;
  /** Opens a project document picker for the minutes, drawn above this dialog. */
  renderDocumentPicker?: (picker: { onPick: (id: string, name: string) => void; onCancel: () => void }) => ReactNode;
  onOpenDocument?: (documentId: string, fileName?: string) => void;
  /** Records the decision or reopens it; `onDone` runs once the server accepted it. */
  onDecide: (input: ProcessActionInput, onDone: () => void) => void;
  onClose: () => void;
}

export function CheckpointDialog({
  checkpoint,
  state,
  phaseName,
  roleName,
  deliverableName,
  holders,
  personName,
  members,
  whyNot,
  readOnly,
  busy,
  renderDocumentPicker,
  onOpenDocument,
  onDecide,
  onClose,
}: CheckpointDialogProps) {
  const { t, i18n } = useTranslation();
  const view = state.checkpoints[checkpoint.key];
  const current = checkpointState(view?.status);
  const record = current === "upcoming" ? null : view?.record;
  const deciding = !readOnly && view?.status === "pending";
  const missing = view?.missing ?? [];
  // A recorded decision can be reopened by its deciders, with a reason.
  const offered = [...(view?.actions ?? []), ...(view?.denied ?? []).map((item) => item.action)];
  const canReopen = !readOnly && !!record && offered.includes("reopen_checkpoint");
  const [reopening, setReopening] = useState(false);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (reopening) reasonField.current?.focus();
  }, [reopening]);

  const [outcome, setOutcome] = useState<Outcome>("decide_go");
  const [decidedOn, setDecidedOn] = useState(today);
  const [conditions, setConditions] = useState("");
  const [participants, setParticipants] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [minutes, setMinutes] = useState<{ id: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const pickButton = useRef<HTMLButtonElement>(null);

  const reason = whyNot(reopening ? "reopen_checkpoint" : outcome);
  const missingText = reopening
    ? (!comment.trim() && t("rework.processes.checkpoint.reopenReason")) || undefined
    : (!decidedOn && t("rework.processes.checkpoint.dateRequired")) ||
      (outcome === "decide_go_with_conditions" &&
        !conditions.trim() &&
        t("rework.processes.checkpoint.conditionsRequired")) ||
      (outcome === "decide_no_go" && !comment.trim() && t("rework.processes.checkpoint.commentRequired")) ||
      undefined;
  const deciders = checkpoint.by.length
    ? checkpoint.by.map(roleName).join(", ")
    : t("rework.processes.editor.everyone");
  const named = (ids: string[]) => ids.map(personName).join(", ");
  const free = members.filter((member) => !participants.includes(member.id));

  // The dialog stays open on a refusal, with what the person typed.
  const submit = () =>
    onDecide(
      reopening
        ? { action: "reopen_checkpoint", target: checkpoint.key, comment: comment.trim() }
        : {
            action: outcome,
            target: checkpoint.key,
            comment: comment.trim() || undefined,
            document_id: minutes?.id,
            decision: {
              decided_on: decidedOn,
              conditions: outcome === "decide_go_with_conditions" ? conditions.trim() : undefined,
              participants,
            },
          },
      onClose,
    );
  const acting = deciding || reopening;

  // Not linked and not missing: its activity was skipped, so it is no longer owed.
  const requirement = (key: string) => {
    const link = state.deliverables[key];
    const linked = !!link?.document_id;
    return (
      <ProcessItem key={key} icon="description" name={deliverableName(key)} pending={missing.includes(key)}>
        <span className={styles.meta}>
          {linked
            ? t("rework.processes.project.linked", { name: link.document_name ?? "" })
            : missing.includes(key)
              ? t("rework.processes.project.inputMissing")
              : t("rework.processes.checkpoint.excused")}
        </span>
      </ProcessItem>
    );
  };

  return (
    <>
      <Dialog
        open
        inactive={picking}
        title={checkpoint.name}
        titleAddon={
          <StatusBadge label={t(`rework.processes.checkpoint.state.${current}`)} tone={CHECKPOINT_TONES[current]} />
        }
        confirmLabel={t(
          reopening ? "rework.processes.actions.reopen_checkpoint" : "rework.processes.checkpoint.record",
        )}
        confirmColor={
          reopening ? "primary" : outcome === "decide_no_go" ? "error" : outcome === "decide_go" ? "success" : "primary"
        }
        hideConfirm={!acting}
        cancelLabel={acting ? undefined : t("rework.processes.roles.close")}
        confirmDisabled={!!reason || !!missingText}
        footerStart={
          acting && (reason || missingText) ? <span className={styles.meta}>{reason ?? missingText}</span> : undefined
        }
        busy={busy}
        maxWidth={560}
        onCancel={onClose}
        onConfirm={submit}
      >
        <div className={styles.body}>
          <section className={styles.section} aria-label={t("rework.processes.checkpoint.what")}>
            <span className={styles.kicker}>
              {t("rework.processes.checkpoint.after", {
                phases: checkpoint.needs.map(phaseName).join(` ${t("rework.processes.and")} `),
              })}
            </span>
            {checkpoint.description && <span className={styles.text}>{checkpoint.description}</span>}
            <span className={styles.line}>
              <span className={styles.label}>{t("rework.processes.checkpoint.deciders")}</span>
              <span className={styles.text}>{deciders}</span>
            </span>
            {checkpoint.by.some((role) => holders(role).length > 0) && (
              <span className={styles.meta}>{named(checkpoint.by.flatMap(holders))}</span>
            )}
            {checkpoint.criteria.length > 0 && (
              <div className={styles.group}>
                <span className={styles.kicker}>{t("rework.processes.checkpoint.criteria")}</span>
                <ul className={styles.criteria}>
                  {checkpoint.criteria.map((criterion) => (
                    <li key={criterion} className={styles.text}>
                      {criterion}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {checkpoint.requires.length > 0 && (
              <ProcessItemGroup label={t("rework.processes.checkpoint.requires")}>
                {checkpoint.requires.map(requirement)}
              </ProcessItemGroup>
            )}
          </section>

          {record && (
            <section className={styles.section} aria-label={t("rework.processes.checkpoint.decision")}>
              <span className={styles.kicker}>{t("rework.processes.checkpoint.decision")}</span>
              <span className={styles.text}>
                {t("rework.processes.checkpoint.recordedBy", {
                  date: new Date(`${record.decided_on}T00:00:00`).toLocaleDateString(i18n?.language),
                  name: personName(record.recorded_by),
                })}
              </span>
              {record.conditions && (
                <span className={styles.line}>
                  <span className={styles.label}>{t("rework.processes.checkpoint.conditions")}</span>
                  <span className={styles.text}>{record.conditions}</span>
                </span>
              )}
              {record.participants.length > 0 && (
                <span className={styles.line}>
                  <span className={styles.label}>{t("rework.processes.checkpoint.participants")}</span>
                  <span className={styles.text}>{named(record.participants)}</span>
                </span>
              )}
              {record.comment && (
                <span className={styles.line}>
                  <span className={styles.label}>{t("rework.processes.project.comment")}</span>
                  <span className={styles.text}>{record.comment}</span>
                </span>
              )}
              {record.minutes_document_id && (
                <ProcessItem
                  icon="description"
                  name={view?.minutes_name ?? t("rework.processes.checkpoint.minutes")}
                  secondary={t("rework.processes.checkpoint.minutes")}
                >
                  {onOpenDocument && (
                    <Button
                      size="small"
                      color="primary"
                      variant="text"
                      onClick={() => onOpenDocument(record.minutes_document_id ?? "", view?.minutes_name ?? undefined)}
                    >
                      {t("rework.processes.project.openDocument")}
                    </Button>
                  )}
                </ProcessItem>
              )}
              {canReopen && !reopening && (
                <span>
                  <Button size="small" color="primary" variant="outlined" onClick={() => setReopening(true)}>
                    {t("rework.processes.actions.reopen_checkpoint")}
                  </Button>
                </span>
              )}
            </section>
          )}

          {reopening && (
            <section className={styles.section} aria-label={t("rework.processes.actions.reopen_checkpoint")}>
              <span className={styles.text}>{t("rework.processes.checkpoint.reopenHint")}</span>
              <TextArea
                ref={reasonField}
                label={t("rework.processes.project.comment")}
                value={comment}
                rows={3}
                required
                onChange={(event) => setComment(event.target.value)}
              />
            </section>
          )}

          {deciding && (
            <section className={styles.section} aria-label={t("rework.processes.checkpoint.form")}>
              <ButtonGroup
                size="small"
                color="primary"
                variant="radio"
                fullWidth
                aria-label={t("rework.processes.checkpoint.outcome")}
                selectedIndex={OUTCOMES.indexOf(outcome)}
                onSelectedIndexChange={(index) => setOutcome(OUTCOMES[index])}
                items={OUTCOMES.map((item) => ({
                  label: t(`rework.processes.actions.${item}`),
                  selectedColor: item === "decide_go" ? "success" : item === "decide_no_go" ? "error" : undefined,
                }))}
              />
              {missing.length > 0 && (
                <span className={styles.meta}>
                  {t("rework.processes.checkpoint.missing", { names: missing.map(deliverableName).join(", ") })}
                </span>
              )}
              {outcome === "decide_no_go" && (
                <span className={styles.text}>{t("rework.processes.project.noGoConfirm")}</span>
              )}
              <TextInput
                type="date"
                label={t("rework.processes.checkpoint.decidedOn")}
                value={decidedOn}
                max={today()}
                required
                onChange={(event) => setDecidedOn(event.target.value)}
              />
              {outcome === "decide_go_with_conditions" && (
                <TextArea
                  label={t("rework.processes.checkpoint.conditions")}
                  value={conditions}
                  rows={3}
                  required
                  onChange={(event) => setConditions(event.target.value)}
                />
              )}
              <div className={styles.group}>
                <span className={styles.label}>{t("rework.processes.checkpoint.participants")}</span>
                {participants.length > 0 && (
                  <div className={styles.chips}>
                    {participants.map((id) => (
                      <Chip
                        key={id}
                        label={personName(id)}
                        onRemove={() => setParticipants(participants.filter((item) => item !== id))}
                        removeAriaLabel={t("rework.processes.associate.removeMember", { name: personName(id) })}
                      />
                    ))}
                  </div>
                )}
                {free.length > 0 && (
                  <Select<string>
                    size="xs"
                    compact
                    placeholder={t("rework.processes.checkpoint.addParticipant")}
                    ariaLabel={t("rework.processes.checkpoint.addParticipant")}
                    options={free.map((member) => ({ value: member.id, key: member.id, label: member.name }))}
                    onChange={(id) => setParticipants([...participants, id])}
                  />
                )}
              </div>
              <TextArea
                label={t("rework.processes.project.comment")}
                value={comment}
                rows={3}
                required={outcome === "decide_no_go"}
                onChange={(event) => setComment(event.target.value)}
              />
              {renderDocumentPicker && (
                <div className={styles.group}>
                  <span className={styles.label}>{t("rework.processes.checkpoint.minutes")}</span>
                  {minutes && (
                    <ProcessItem
                      icon="description"
                      name={minutes.name}
                      removeLabel={t("rework.processes.editor.remove", { name: minutes.name })}
                      onRemove={() => {
                        setMinutes(null);
                        pickButton.current?.focus();
                      }}
                    />
                  )}
                  {/* Always there, so focus comes back to it when the picker closes. */}
                  <span>
                    <Button
                      ref={pickButton}
                      size="small"
                      color="primary"
                      variant="outlined"
                      icon={{ category: "outlined", type: "attach_file" }}
                      onClick={() => setPicking(true)}
                    >
                      {t(`rework.processes.checkpoint.${minutes ? "changeMinutes" : "pickMinutes"}`)}
                    </Button>
                  </span>
                </div>
              )}
            </section>
          )}
        </div>
      </Dialog>
      {picking &&
        renderDocumentPicker?.({
          onPick: (id, name) => {
            setMinutes({ id, name });
            setPicking(false);
          },
          onCancel: () => setPicking(false),
        })}
    </>
  );
}
