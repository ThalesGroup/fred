// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import type { PriorityLevel, ProcessWorkItem, ProcessViewEdit } from "./processYaml";
import styles from "./ProcessDialogs.module.css";

const hexColor = /^#[0-9a-f]{6}$/i;

export function PriorityBadge({ level }: { level?: PriorityLevel }) {
  const { t } = useTranslation();
  if (!level) return null;
  return (
    <span className={styles.priority} title={t("rework.processes.editor.priority") + " · " + level.name}>
      <span className={styles.dot} style={{ backgroundColor: hexColor.test(level.color) ? level.color : undefined }} />
      {level.name}
    </span>
  );
}

const addLevel = (): PriorityLevel => ({
  key: "level_" + crypto.randomUUID().slice(0, 8),
  name: "",
  color: "#2563eb",
});

export function ProcessPriorities({
  levels,
  items,
  onEdit,
}: {
  levels: PriorityLevel[];
  items: ProcessWorkItem[];
  onEdit: (edit: ProcessViewEdit) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<PriorityLevel[] | null>(null);
  const title = t("rework.processes.editor.priorities");
  return (
    <>
      <Button
        size="small"
        variant="filled"
        color="primary"
        icon={{ category: "outlined", type: "palette" }}
        onClick={() => setDraft(levels.length ? levels : [addLevel()])}
      >
        {title}
      </Button>
      {draft && renderDialog(draft)}
    </>
  );

  function renderDialog(draft: PriorityLevel[]) {
    const used = new Set(items.map(({ work }) => work.priority));
    const names = draft.map((level) => level.name.trim().toLowerCase());
    const duplicate = new Set(names).size !== names.length;
    const update = (index: number, patch: Partial<PriorityLevel>) =>
      setDraft(draft.map((level, i) => (i === index ? { ...level, ...patch } : level)));
    const move = (from: number, to: number) => {
      const next = [...draft];
      [next[from], next[to]] = [next[to], next[from]];
      setDraft(next);
    };
    return (
      <Dialog
        open
        title={title}
        maxWidth={520}
        dismissible={false}
        confirmLabel={t("common.save")}
        confirmDisabled={
          duplicate || names.includes("") || draft.some((level) => !hexColor.test(level.color)) || draft === levels
        }
        onCancel={() => setDraft(null)}
        onConfirm={() => {
          onEdit({ kind: "set_priorities", levels: draft.map((level) => ({ ...level, name: level.name.trim() })) });
          setDraft(null);
        }}
      >
        <div className={styles.body}>
          <span className={styles.muted}>{t("rework.processes.editor.priorityHelp")}</span>
          {draft.map(({ key, name, color }, i) => {
            const remove = t("rework.processes.editor.deletePriority", { name });
            return (
              <div key={key} className={styles.priorityRow}>
                <TextInput
                  size="small"
                  required
                  aria-label={t("rework.processes.editor.priorityName")}
                  placeholder={t("rework.processes.editor.priorityName")}
                  value={name}
                  onChange={(event) => update(i, { name: event.target.value })}
                />
                <input
                  type="color"
                  value={color}
                  aria-label={t("rework.processes.editor.priorityColor") + " " + name}
                  onChange={(event) => update(i, { color: event.target.value })}
                />
                {([-1, 1] as const).map((offset) => {
                  const label = t(
                    offset === -1 ? "rework.processes.editor.raisePriority" : "rework.processes.editor.lowerPriority",
                    { name },
                  );
                  return (
                    <IconButton
                      key={offset}
                      variant="icon"
                      size="small"
                      color="on-surface-retreat"
                      icon={{ category: "outlined", type: offset === -1 ? "arrow_upward" : "arrow_downward" }}
                      aria-label={label}
                      title={label}
                      disabled={!draft[i + offset]}
                      onClick={() => move(i, i + offset)}
                    />
                  );
                })}
                <IconButton
                  variant="icon"
                  size="small"
                  color="on-surface-retreat"
                  icon={{ category: "outlined", type: "delete" }}
                  aria-label={remove}
                  title={used.has(key) ? t("rework.processes.editor.priorityUsed") : remove}
                  disabled={used.has(key)}
                  onClick={() => setDraft(draft.filter((level) => level.key !== key))}
                />
              </div>
            );
          })}
          {duplicate && (
            <span role="alert" className={styles.error}>
              {t("rework.processes.editor.duplicatePriority")}
            </span>
          )}
          <Button
            size="small"
            variant="text"
            color="primary"
            icon={{ category: "outlined", type: "add" }}
            onClick={() => setDraft([...draft, addLevel()])}
          >
            {t("rework.processes.editor.addPriority")}
          </Button>
        </div>
      </Dialog>
    );
  }
}
