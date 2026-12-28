// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import TextArea from "@shared/atoms/TextArea/TextArea";
import TextInput from "@shared/atoms/TextInput/TextInput";
import Select from "@shared/molecules/Select/Select";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import {
  terminalKeys,
  type ActivityPosition,
  type ProcessWork,
  type PriorityLevel,
  type ProcessCheckpoint,
  type ProcessViewEdit,
} from "./processYaml";
import { ActivityPositionField } from "./ActivityPositionField";
import dialogStyles from "./ProcessDialogs.module.css";

export function StepForm({
  step,
  priorities,
  parent,
  count = parent?.activities.length ?? 0,
  onEdit,
}: {
  step?: ProcessWork | ProcessCheckpoint;
  priorities?: PriorityLevel[];
  /** The containing phase or activity, for both new and existing activities. */
  parent?: ProcessWork;
  count?: number;
  onEdit: (edit: ProcessViewEdit) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<{ name: string; description: string; priority?: string } | null>(null);
  const [parallel, setParallel] = useState(false);
  const [position, setPosition] = useState<ActivityPosition>();
  const moved =
    position?.mode === "below" ||
    (position?.mode === "first" && !!step?.needs.length) ||
    (position?.mode === "after" &&
      (position.keys.length !== step?.needs.length || position.keys.some((key) => !step?.needs.includes(key))));
  const incomplete = position?.mode === "after" && !position.keys.length;
  const title = step
    ? t("rework.processes.editor.editStep", { name: step.name })
    : !parent
      ? t("rework.processes.editor.addPhase")
      : t("required" in parent ? "rework.processes.editor.addSubactivity" : "rework.processes.editor.addActivity");
  const description = step?.description ?? "";
  const priority = step && "priority" in step ? step.priority : undefined;
  const moveResources =
    !step &&
    parent &&
    !count &&
    (parent.agent.length || parent.deliverables.length || parent.inputs.length || parent.updates.length);
  const open = () => {
    setParallel(false);
    if (parent && count > (step ? 1 : 0)) {
      const keys = step?.needs ?? terminalKeys([...parent.activities, ...parent.checkpoints]);
      setPosition(keys.length ? { mode: "after", keys } : { mode: "first" });
    } else setPosition(undefined);
    setDraft({ name: step?.name ?? "", description, priority });
  };
  return (
    <>
      {step ? (
        <IconButton
          variant="icon"
          size="small"
          color="on-surface-retreat"
          icon={{ category: "outlined", type: "edit" }}
          title={title}
          aria-label={title}
          onClick={open}
        />
      ) : (
        <Button
          data-tour={!parent ? TOUR_ANCHORS.processAddPhase : undefined}
          variant={parent ? "text" : "outlined"}
          color="primary"
          size="small"
          icon={{ category: "outlined", type: "add" }}
          disabled={count >= 30}
          aria-label={parent ? t("rework.processes.editor.addActivityTo", { name: parent.name }) : title}
          onClick={open}
        >
          {title}
        </Button>
      )}
      {draft && (
        <Dialog
          open
          title={title}
          maxWidth={520}
          dismissible={false}
          confirmLabel={t("common.save")}
          confirmDisabled={
            incomplete ||
            !draft.name.trim() ||
            (!moved &&
              draft.name.trim() === step?.name &&
              draft.description === description &&
              (draft.priority ?? "") === (priority ?? ""))
          }
          onCancel={() => setDraft(null)}
          onConfirm={() => {
            onEdit(
              step
                ? { kind: "set_step_details", key: step.key, ...draft, ...(moved && { position }) }
                : { kind: "add_work", parentKey: parent?.key, ...draft, ...(parent ? { position } : { parallel }) },
            );
            setDraft(null);
          }}
        >
          <div className={dialogStyles.body}>
            <TextInput
              label={t("rework.processes.editor.stepTitle")}
              required
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
            <TextArea
              label={t("common.description")}
              rows={3}
              value={draft.description}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
            {!!priorities?.length && (
              <Select
                size="small"
                label={t("rework.processes.editor.priority")}
                value={draft.priority ?? ""}
                onChange={(value) => setDraft({ ...draft, priority: value })}
                options={[
                  { key: "", value: "", label: t("rework.processes.editor.noPriority") },
                  ...priorities.map(({ key, name }) => ({ key, value: key, label: name })),
                ]}
              />
            )}
            {parent && position && (
              <ActivityPositionField parent={parent} current={step?.key} value={position} onChange={setPosition} />
            )}
            {!step && !parent && count > 0 && (
              <Select
                size="small"
                ariaLabel={t("rework.processes.editor.position")}
                label={t("rework.processes.editor.position")}
                value={parallel ? "parallel" : "after"}
                onChange={(value) => setParallel(value === "parallel")}
                options={[
                  { key: "after", value: "after", label: t("rework.processes.editor.append") },
                  { key: "parallel", value: "parallel", label: t("rework.processes.editor.parallelPhase") },
                ]}
              />
            )}
            {!!moveResources && (
              <span className={dialogStyles.muted}>{t("rework.processes.editor.moveResources")}</span>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
