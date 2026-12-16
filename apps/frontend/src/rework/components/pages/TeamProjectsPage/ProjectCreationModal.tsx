// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import Icon from "@shared/atoms/Icon/Icon";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import Select, { type SelectOption } from "@shared/molecules/Select/Select";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import TeamDescriptionField from "@shared/organisms/TeamSettingsPanel/TeamSettingsParameters/TeamDescriptionField";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { isValidTeamDescription, MAX_TEAM_NAME_LENGTH } from "@core/utils/teamFields";
import {
  useCreateSpaceMutation,
  useProcessAssociateMutation,
  useProcessAvailableQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { AvailableProcess as AvailableProcessResponse } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { KeyCloakService } from "../../../../security/KeycloakService";
import SpaceMemberPicker, { type PendingMember } from "../TeamSettingsPage/SpaceMemberPicker";
import styles from "./ProjectCreationModal.module.css";

// Responsables own the project and edit it from the start.
const OWNER_ROLES: PendingMember["roles"] = ["owner", "editor"];
const NO_PROCESS = "";

type StepState = "waiting" | "running" | "done";

/** The person creating the project, proposed as its first responsable. */
function creator(): PendingMember[] {
  const id = KeyCloakService.GetUserId();
  if (!id) return [];
  const user = { id, first_name: KeyCloakService.GetUserFullName(), username: KeyCloakService.GetUserName() };
  return [{ user, roles: OWNER_ROLES }];
}

/**
 * Creates a project in one dialog: name, description, an optional team process
 * and its responsables. Everything else lives in the project's settings.
 * Creating then runs in steps: the project, then the process and its agents.
 */
export default function ProjectCreationModal({ teamId, onClose }: { teamId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showError } = useToast();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [processId, setProcessId] = useState(NO_PROCESS);
  const [owners, setOwners] = useState<PendingMember[]>(creator);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string>();
  const [steps, setSteps] = useState<StepState[]>();
  const [create] = useCreateSpaceMutation();
  const [associate] = useProcessAssociateMutation();
  // Published processes of the team, latest version each (organization ones later).
  const available = useProcessAvailableQuery({ spaceId: teamId }, { refetchOnMountOrArgChange: true });
  const processes = available.currentData ?? [];
  const chosen = processes.find((process) => process.definition_id === processId);

  const trimmedName = name.trim();
  const nameValid = [...trimmedName].length > 0 && [...trimmedName].length <= MAX_TEAM_NAME_LENGTH;
  const descriptionValid = isValidTeamDescription(description);
  const hasOwner = owners.length > 0;
  const busy = steps !== undefined;

  const processOptions: SelectOption<string>[] = [
    { key: "none", value: NO_PROCESS, label: t("rework.projectCreation.process.none") },
    ...processes.map((process) => ({
      key: process.definition_id,
      value: process.definition_id,
      label: process.name,
      section: t("rework.projectCreation.process.teamSection"),
    })),
  ];
  // An entry naming an existing team agent adds it to the project instead of creating one.
  const toCreate = (process: AvailableProcessResponse) => process.agents.filter((agent) => !agent.team_agent);
  const preview = (process: AvailableProcessResponse) => {
    const created = toCreate(process).length;
    const added = process.agents.length - created;
    return [
      t("rework.processes.count.phases", { count: process.phases_count }),
      created > 0 && t("rework.projectCreation.process.agents", { count: created }),
      added > 0 && t("rework.projectCreation.process.teamAgents", { count: added }),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const chosenToCreate = chosen ? toCreate(chosen) : [];
  const stepLabels = [
    t("rework.projectCreation.steps.project"),
    ...(chosen
      ? [
          chosenToCreate.length > 0
            ? t("rework.projectCreation.steps.processAgents", { name: chosen.name, count: chosenToCreate.length })
            : t("rework.projectCreation.steps.process", { name: chosen.name }),
        ]
      : []),
  ];

  const submit = async () => {
    if (busy) return;
    setAttempted(true);
    setError(undefined);
    if (!nameValid || !descriptionValid || !hasOwner) return;
    setSteps(stepLabels.map((_, index) => (index === 0 ? "running" : "waiting")));
    let projectId: string;
    try {
      projectId = (
        await create({
          createSpace: {
            kind: "project",
            parent_id: teamId,
            name: trimmedName,
            description: description.trim(),
            // A new project is visible in its team and joined on invitation, whatever the team's own settings.
            visibility: "visible",
            joining_mode: "invite_only",
            members: owners.map((owner) => ({ user: owner.user.id, roles: OWNER_ROLES })),
          },
        }).unwrap()
      ).id;
    } catch (failure) {
      setSteps(undefined);
      const { status, detail } = normalizeApiError(failure);
      if (status === 409 && detail?.startsWith("a space with this name")) {
        setError(t("rework.projectParameters.name.alreadyTaken"));
      } else if (status === 409 && detail?.startsWith("the user must first be a member")) {
        setError(t("rework.projectCreation.notEligible"));
      } else {
        setError(t("rework.projectCreation.failed"));
      }
      return;
    }
    if (chosen) {
      setSteps(["done", "running"]);
      try {
        await associate({
          spaceId: projectId,
          associateProcessRequest: {
            source: { definition_id: chosen.definition_id, version: chosen.version },
            // Process roles are given to members afterwards, on the overview.
            role_assignments: Object.fromEntries(chosen.roles.map((role) => [role.key, []])),
            create_agents: chosenToCreate.map((agent) => agent.key),
          },
        }).unwrap();
      } catch {
        // The project stays: its overview offers to associate the process again.
        showError({ summary: t("rework.projectCreation.processFailed") });
      }
    }
    onClose();
    // With a process, its overview; even after a failed association, which it offers again.
    navigate(`/team/${projectId}/${chosen ? "overview" : "agents"}`);
  };

  return (
    <Dialog
      open
      title={t("rework.projectCreation.title")}
      confirmLabel={t("rework.create")}
      onConfirm={() => void submit()}
      // Removing the last owner leaves nobody to manage the project: creation waits for one.
      confirmDisabled={!hasOwner}
      onCancel={onClose}
      busy={busy}
      maxWidth={960}
      // A filled form is costly to lose to a stray click; Escape and Cancel still close it.
      scrimDismissible={false}
      // What the chosen process will create reads next to the button that creates it.
      actionsAddon={chosen && !steps ? <span className={styles.hint}>{preview(chosen)}</span> : undefined}
      dividers
    >
      {steps ? (
        <ol className={styles.steps} aria-label={t("rework.projectCreation.steps.label")}>
          {stepLabels.map((label, index) => (
            <li key={label} className={styles.step} data-state={steps[index]}>
              <span className={styles.stepIcon}>
                {steps[index] === "running" ? (
                  <Spinner size={20} decorative />
                ) : (
                  <Icon
                    category="outlined"
                    type={steps[index] === "done" ? "check_circle" : "radio_button_unchecked"}
                  />
                )}
              </span>
              <span>{label}</span>
            </li>
          ))}
        </ol>
      ) : (
        <div className={styles.form}>
          <div className={styles.column}>
            <TextInput
              label={t("rework.projectParameters.name.label")}
              size="small"
              value={name}
              required
              error={attempted && !nameValid ? t("rework.projectCreation.nameRequired") : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            <TeamDescriptionField
              project
              rows={3}
              value={description}
              disabled={false}
              invalid={(attempted || description !== "") && !descriptionValid}
              onChange={setDescription}
            />
            <div className={styles.field}>
              <Select<string>
                size="small"
                label={t("rework.projectCreation.process.label")}
                options={processOptions}
                value={processId}
                onChange={setProcessId}
              />
            </div>
          </div>
          <div className={styles.field}>
            <span className={styles.label}>{t("rework.projectCreation.owners.label")}</span>
            <SpaceMemberPicker
              spaceId={teamId}
              source="roster"
              roles={[]}
              eligibility={t("rework.projectCreation.owners.hint")}
              pending={owners}
              onPendingChange={(selection) => setOwners(selection.map((owner) => ({ ...owner, roles: OWNER_ROLES })))}
              disabled={false}
              size="small"
            />
            {!hasOwner && (
              <span role="alert" className={styles.error}>
                {t("rework.projectCreation.ownerRequired")}
              </span>
            )}
          </div>
          {error && (
            <span role="alert" className={`${styles.error} ${styles.fullRow}`}>
              {error}
            </span>
          )}
        </div>
      )}
    </Dialog>
  );
}
