// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import Icon from "@shared/atoms/Icon/Icon";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import Select, { type SelectOption } from "@shared/molecules/Select/Select";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import TeamDescriptionField from "@shared/organisms/TeamSettingsPanel/TeamSettingsParameters/TeamDescriptionField";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { isValidTeamDescription, MAX_TEAM_NAME_LENGTH } from "@core/utils/teamFields";
import {
  useCreateSpaceMutation,
  useProcessAssociateMutation,
  useProcessAvailableQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { AvailableProcess as AvailableProcessResponse } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { KeyCloakService } from "../../../../security/KeycloakService";
import SpaceMemberPicker, { type PendingMember } from "./SpaceMemberPicker";
import styles from "./SpaceCreationDialog.module.css";

// Keep project creation's explicit editing grant; a team starts with its chosen owners only.
const OWNER_ROLES: Record<"team" | "project", PendingMember["roles"]> = {
  team: ["owner"],
  project: ["owner", "editor"],
};
const NO_PROCESS = "";

type StepState = "waiting" | "running" | "done";

/** The creator is proposed explicitly as the first owner and can be removed. */
function creator(roles: PendingMember["roles"]): PendingMember[] {
  const id = KeyCloakService.GetUserId();
  if (!id) return [];
  const user = { id, first_name: KeyCloakService.GetUserFullName(), username: KeyCloakService.GetUserName() };
  return [{ user, roles }];
}

/** Teams and projects share identity fields and the choice of initial owners from their parent. */
export default function SpaceCreationDialog({
  kind,
  parentId,
  onClose,
}: {
  kind: "team" | "project";
  parentId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showError, showSuccess } = useToast();
  const access = useSpaceAccess(parentId, "manage");
  const project = kind === "project";
  const keys = project ? "rework.projectCreation" : "rework.teamCreation";
  const nameKeys = project ? "rework.projectParameters.name" : "rework.teamSettings.parameters.name";
  const ownerRoles = OWNER_ROLES[kind];
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [processId, setProcessId] = useState(NO_PROCESS);
  const [owners, setOwners] = useState<PendingMember[]>(() => creator(ownerRoles));
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string>();
  const [steps, setSteps] = useState<StepState[]>();
  const [create] = useCreateSpaceMutation();
  const [associate] = useProcessAssociateMutation();
  // Published processes of the team, latest version each (organization ones later).
  const available = useProcessAvailableQuery(
    { spaceId: parentId },
    { skip: !project, refetchOnMountOrArgChange: true },
  );
  const processes = project ? (available.currentData ?? []) : [];
  const chosen = processes.find((process) => process.definition_id === processId);

  const trimmedName = name.trim();
  const nameValid = [...trimmedName].length > 0 && [...trimmedName].length <= MAX_TEAM_NAME_LENGTH;
  const descriptionValid = isValidTeamDescription(description);
  const hasOwner = owners.length > 0;
  const creatorIsOwner = owners.some((owner) => owner.user.id === KeyCloakService.GetUserId());
  const processNeedsCreator = !!chosen && !creatorIsOwner;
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
    t(project ? "rework.projectCreation.steps.project" : "rework.teamCreation.creating"),
    ...(chosen
      ? [
          chosenToCreate.length > 0
            ? t("rework.projectCreation.steps.processAgents", { name: chosen.name, count: chosenToCreate.length })
            : t("rework.projectCreation.steps.process", { name: chosen.name }),
        ]
      : []),
  ];

  const submit = async () => {
    if (busy || !access.allowed) return;
    setAttempted(true);
    setError(undefined);
    if (!nameValid || !descriptionValid || !hasOwner || processNeedsCreator) return;
    setSteps(stepLabels.map((_, index) => (index === 0 ? "running" : "waiting")));
    let spaceId: string;
    try {
      spaceId = (
        await create({
          createSpace: {
            kind,
            parent_id: parentId,
            name: trimmedName,
            description: description.trim(),
            // The new space is visible in its parent and joined on invitation.
            visibility: "visible",
            joining_mode: "invite_only",
            members: owners.map((owner) => ({ user: owner.user.id, roles: ownerRoles })),
          },
        }).unwrap()
      ).id;
    } catch (failure) {
      if (!mounted.current) return;
      setSteps(undefined);
      const { status, detail } = normalizeApiError(failure);
      if (status === 409 && detail?.startsWith("a space with this name")) {
        setError(t(`${nameKeys}.alreadyTaken`));
      } else if (status === 409 && detail?.startsWith("the user must first be a member")) {
        setError(t(`${keys}.notEligible`));
      } else if (status === 403) {
        setError(t("rework.spaceMembers.forbidden"));
      } else {
        setError(t(`${keys}.failed`));
      }
      return;
    }
    if (!mounted.current) return;
    if (!project || !creatorIsOwner) {
      showSuccess({ summary: t(`${keys}.created`, { name: trimmedName }) });
      // Creating for others grants no access to the new space.
      onClose();
      return;
    }
    // A failed association leaves the project without a process: its settings offer it again.
    let landing = chosen ? "overview" : "agents";
    if (chosen) {
      setSteps(["done", "running"]);
      try {
        await associate({
          spaceId,
          associateProcessRequest: {
            source: { definition_id: chosen.definition_id, version: chosen.version },
            // Process roles are given to members afterwards, on the overview.
            role_assignments: Object.fromEntries(chosen.roles.map((role) => [role.key, []])),
            create_agents: chosenToCreate.map((agent) => agent.key),
          },
        }).unwrap();
      } catch {
        showError({ summary: t("rework.projectCreation.processFailed") });
        landing = "settings/process";
      }
    }
    if (!mounted.current) return;
    onClose();
    navigate(`/team/${spaceId}/${landing}`);
  };

  return (
    <Dialog
      open
      title={t(`${keys}.title`)}
      confirmLabel={t("rework.create")}
      onConfirm={() => void submit()}
      // Removing the last owner leaves nobody to manage the project: creation waits for one.
      confirmDisabled={!hasOwner || !access.allowed || processNeedsCreator}
      onCancel={onClose}
      busy={busy}
      maxWidth={project ? 960 : 640}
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
        <div className={project ? styles.form : styles.column}>
          <div className={styles.column}>
            <TextInput
              label={t(`${nameKeys}.label`)}
              size="small"
              value={name}
              required
              error={attempted && !nameValid ? t("rework.projectCreation.nameRequired") : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            <TeamDescriptionField
              project={project}
              rows={3}
              value={description}
              disabled={false}
              invalid={(attempted || description !== "") && !descriptionValid}
              onChange={setDescription}
            />
            {project && (
              <div className={styles.field}>
                <Select<string>
                  size="small"
                  label={t("rework.projectCreation.process.label")}
                  options={processOptions}
                  value={processId}
                  onChange={setProcessId}
                />
              </div>
            )}
          </div>
          <div className={styles.field}>
            <span className={styles.label}>{t(`${keys}.owners.label`)}</span>
            <SpaceMemberPicker
              spaceId={parentId}
              source="roster"
              roles={[]}
              eligibility={t(`${keys}.owners.hint`)}
              pending={owners}
              onPendingChange={(selection) => setOwners(selection.map((owner) => ({ ...owner, roles: ownerRoles })))}
              disabled={false}
              size="small"
            />
            {!hasOwner && (
              <span role="alert" className={styles.error}>
                {t(`${keys}.ownerRequired`)}
              </span>
            )}
          </div>
          {processNeedsCreator && (
            <span role="alert" className={`${styles.error} ${styles.fullRow}`}>
              {t("rework.projectCreation.processNeedsCreator")}
            </span>
          )}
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
