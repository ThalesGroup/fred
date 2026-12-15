// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A checkpoint, selected from its diamond on the band and shown in place of a phase's
// detail: what it decides on (its phases, deciders, criteria, the documents presented
// to it), what it produces (its deliverables, such as its minutes), then either the
// decision form or the recorded decision, which its deciders can reopen. One person
// records the committee's decision; there is no vote per member. A checkpoint is
// decidable at any time: documents not linked yet are shown, never in the way. Until
// it is a Go, the phases after it are locked.

import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import Chip from "@shared/atoms/Chip/Chip";
import Icon from "@shared/atoms/Icon/Icon";
import StatusBadge, { type StatusBadgeTone } from "@shared/atoms/StatusBadge/StatusBadge";
import TextArea from "@shared/atoms/TextArea/TextArea";
import TextInput from "@shared/atoms/TextInput/TextInput";
import Select from "@shared/molecules/Select/Select";
import { ProcessItem, ProcessItemGroup } from "./ProcessItem";
import type { ProcessCheckpoint, ProcessDeliverable } from "./processYaml";
import type { ProcessActionInput, ProcessCheckpointAction, ProcessMember, ProcessViewState } from "./processTypes";
import styles from "./CheckpointDetail.module.css";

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

/** The checkpoint's diamond; its colour and mark carry the decision. */
export function CheckpointDiamond({ state }: { state: CheckpointState }) {
  return (
    <span className={styles.diamond} data-state={state} aria-hidden="true">
      {state !== "upcoming" && (
        <Icon category="outlined" type={state === "no_go" ? "close" : state === "go" ? "check" : "warning"} />
      )}
    </span>
  );
}

/** Today in the person's time zone, as the date field writes it. */
const today = () => {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

export interface CheckpointDetailProps {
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
  /** Under the title: what a deciding role without a member waits for. */
  notices?: ReactNode;
  readOnly: boolean;
  busy: boolean;
  /** The title, focused when the detail opens from the keyboard. */
  titleRef?: Ref<HTMLHeadingElement>;
  /** Link or Unlink a deliverable of the checkpoint, or of what it presents. */
  linkButton: (linked: boolean, onClick: () => void) => ReactNode;
  onLinkDeliverable?: (deliverableKey: string) => void;
  onUnlinkDeliverable?: (deliverableKey: string) => void;
  onOpenDocument?: (documentId: string, fileName?: string) => void;
  /** Records the decision or reopens it; `onDone` runs once the server accepted it. */
  onDecide: (input: ProcessActionInput, onDone: () => void) => void;
}

export function CheckpointDetail({
  checkpoint,
  state,
  phaseName,
  roleName,
  deliverableName,
  holders,
  personName,
  members,
  whyNot,
  notices,
  readOnly,
  busy,
  titleRef,
  linkButton,
  onLinkDeliverable,
  onUnlinkDeliverable,
  onOpenDocument,
  onDecide,
}: CheckpointDetailProps) {
  const { t, i18n } = useTranslation();
  const view = state.checkpoints[checkpoint.key];
  const current = checkpointState(view?.status);
  const record = current === "upcoming" ? null : view?.record;
  const missing = view?.missing ?? [];
  // The form shows to whoever can record a decision now; the others read who decides.
  const deciding = !readOnly && !record && OUTCOMES.some((outcome) => view?.actions.includes(outcome));
  // A recorded decision can be reopened by its deciders, with a reason.
  const offered = [...(view?.actions ?? []), ...(view?.denied ?? []).map((item) => item.action)];
  const canReopen = !readOnly && !!record && offered.includes("reopen_checkpoint");
  const [reopening, setReopening] = useState(false);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const reopenButton = useRef<HTMLButtonElement>(null);
  // Opening the reason moves focus into it; cancelling brings it back to Reopen.
  const opened = useRef(false);
  useEffect(() => {
    if (reopening) reasonField.current?.focus();
    else if (opened.current) reopenButton.current?.focus();
    opened.current = reopening;
  }, [reopening]);

  const [outcome, setOutcome] = useState<Outcome>("decide_go");
  const [decidedOn, setDecidedOn] = useState(today);
  const [conditions, setConditions] = useState("");
  const [participants, setParticipants] = useState<string[]>([]);
  const [comment, setComment] = useState("");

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

  // The form stays as typed on a refusal; a recorded decision redraws the detail.
  const submit = () =>
    onDecide(
      reopening
        ? { action: "reopen_checkpoint", target: checkpoint.key, comment: comment.trim() }
        : {
            action: outcome,
            target: checkpoint.key,
            comment: comment.trim() || undefined,
            decision: {
              decided_on: decidedOn,
              conditions: outcome === "decide_go_with_conditions" ? conditions.trim() : undefined,
              participants,
            },
          },
      () => setReopening(false),
    );

  // A document presented to the committee. Not linked and not missing: its activity
  // was skipped, so it is no longer owed.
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
        {linked && onOpenDocument && (
          <button
            type="button"
            className={styles.textAction}
            onClick={() => onOpenDocument(link.document_id ?? "", link.document_name ?? undefined)}
          >
            {t("rework.processes.project.openDocument")}
          </button>
        )}
      </ProcessItem>
    );
  };

  // What the decision produces, linked like an activity's deliverables at any time.
  const produced = (deliverable: ProcessDeliverable) => {
    const link = state.deliverables[deliverable.key];
    const linked = !!link?.document_id;
    return (
      <ProcessItem
        key={deliverable.key}
        icon="description"
        name={deliverable.name}
        secondary={deliverable.description}
        pending={!linked}
      >
        {linked && (
          <span className={styles.meta}>
            {t("rework.processes.project.linked", { name: link.document_name ?? "" })}
          </span>
        )}
        {linked && onUnlinkDeliverable && !readOnly && linkButton(true, () => onUnlinkDeliverable(deliverable.key))}
        {!linked && onLinkDeliverable && !readOnly && linkButton(false, () => onLinkDeliverable(deliverable.key))}
      </ProcessItem>
    );
  };

  return (
    <>
      <div className={styles.head}>
        <span className={styles.mark}>
          <CheckpointDiamond state={current} />
        </span>
        <div className={styles.title}>
          <span className={styles.kicker}>
            {t("rework.processes.checkpoint.title")} ·{" "}
            {t("rework.processes.checkpoint.after", {
              phases: checkpoint.needs.map(phaseName).join(` ${t("rework.processes.and")} `),
            })}
          </span>
          <span className={styles.titleLine}>
            <h2 ref={titleRef} tabIndex={-1} className={styles.name}>
              {checkpoint.name}
            </h2>
            <StatusBadge label={t(`rework.processes.checkpoint.state.${current}`)} tone={CHECKPOINT_TONES[current]} />
          </span>
          {checkpoint.description && <span className={styles.description}>{checkpoint.description}</span>}
          {notices}
        </div>
      </div>

      <div className={styles.cards}>
        <section className={styles.card} aria-label={t("rework.processes.checkpoint.what")}>
          <span className={styles.line}>
            <span className={styles.label}>{t("rework.processes.checkpoint.deciders")}</span>
            <span className={styles.text}>{deciders}</span>
          </span>
          {checkpoint.by.some((role) => holders(role).length > 0) && (
            <span className={styles.meta}>{named(checkpoint.by.flatMap(holders))}</span>
          )}
          {checkpoint.criteria.length > 0 && (
            <div className={styles.group}>
              <span className={styles.label}>{t("rework.processes.checkpoint.criteria")}</span>
              <ul className={styles.criteria}>
                {checkpoint.criteria.map((criterion) => (
                  <li key={criterion} className={styles.text}>
                    {criterion}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(checkpoint.requires.length > 0 || checkpoint.deliverables.length > 0) && (
            <div className={styles.resources}>
              {checkpoint.requires.length > 0 && (
                <ProcessItemGroup label={t("rework.processes.checkpoint.requires")}>
                  {checkpoint.requires.map(requirement)}
                </ProcessItemGroup>
              )}
              {checkpoint.deliverables.length > 0 && (
                <ProcessItemGroup
                  label={t("rework.processes.project.deliverables", { count: checkpoint.deliverables.length })}
                >
                  {checkpoint.deliverables.map(produced)}
                </ProcessItemGroup>
              )}
            </div>
          )}
        </section>

        <section className={styles.card} aria-label={t("rework.processes.checkpoint.decision")}>
          <span className={styles.cardTitle}>{t("rework.processes.checkpoint.decision")}</span>
          {record && (
            <>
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
            </>
          )}

          {!record && !deciding && (
            <span className={styles.text}>
              {whyNot("decide_go") ?? t("rework.processes.project.decidedBy", { role: deciders })}
            </span>
          )}

          {reopening && (
            <>
              <span className={styles.text}>{t("rework.processes.checkpoint.reopenHint")}</span>
              <TextArea
                ref={reasonField}
                label={t("rework.processes.project.comment")}
                value={comment}
                rows={3}
                required
                onChange={(event) => setComment(event.target.value)}
              />
            </>
          )}

          {deciding && (
            <>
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
            </>
          )}

          {(deciding || reopening || canReopen) && (
            <div className={styles.foot}>
              {reopening && (
                <Button
                  size="small"
                  color="primary"
                  variant="text"
                  onClick={() => {
                    setReopening(false);
                    setComment("");
                  }}
                >
                  {t("common.cancel")}
                </Button>
              )}
              {deciding || reopening ? (
                <Button
                  size="small"
                  color={
                    reopening
                      ? "primary"
                      : outcome === "decide_no_go"
                        ? "error"
                        : outcome === "decide_go"
                          ? "success"
                          : "primary"
                  }
                  variant="filled"
                  disabled={busy || !!reason || !!missingText}
                  disabledReason={reason ?? missingText}
                  onClick={submit}
                >
                  {t(reopening ? "rework.processes.actions.reopen_checkpoint" : "rework.processes.checkpoint.record")}
                </Button>
              ) : (
                <Button
                  ref={reopenButton}
                  size="small"
                  color="primary"
                  variant="outlined"
                  disabled={busy || !!whyNot("reopen_checkpoint")}
                  disabledReason={whyNot("reopen_checkpoint")}
                  onClick={() => setReopening(true)}
                >
                  {t("rework.processes.actions.reopen_checkpoint")}
                </Button>
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
