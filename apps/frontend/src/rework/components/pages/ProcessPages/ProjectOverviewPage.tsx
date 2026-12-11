// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The project overview: no process yet → association (board 3); with a
// process → F2 and its actions. "Ajuster" opens the shared editor on the
// project draft (saved as it is edited), "Appliquer au projet" previews the
// changes and the agents to create (F4) before applying them.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ThunkDispatch, UnknownAction } from "@reduxjs/toolkit";
import { useDispatch } from "react-redux";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import DocumentPreviewDrawer, {
  type DocumentPreviewTarget,
} from "@shared/molecules/DocumentPreviewDrawer/DocumentPreviewDrawer";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { normalizeApiError } from "@core/errors/normalizeApiError.ts";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import type { ProcessApplyPreview, ProjectProcess } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  enhancedControlPlaneApi,
  useListAgentInstancesQuery,
  useListInheritedAgentInstancesQuery,
  useMySpacesQuery,
  useProcessActMutation,
  useProcessApplyMutation,
  useProcessAssignRolesMutation,
  useProcessAssociateMutation,
  useProcessAvailableQuery,
  useProcessGetProjectQuery,
  useProcessOpenActivityPageMutation,
  useProcessPreviewApplyMutation,
  useProcessSaveProjectDraftMutation,
  useProcessValidateMutation,
  useSpaceMembersQuery,
  useWikiPagesQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { ApplyToProjectDialog } from "./ApplyToProjectDialog";
import { AssociateProcessDialog, type AssociateProcessInput } from "./AssociateProcessDialog";
import { ProcessAssistantPanel } from "./ProcessAssistantPanel";
import { ProcessEditorPanel } from "./ProcessEditorPanel";
import { ProcessJournal } from "./ProcessJournal";
import { LinkDeliverableDialog } from "./LinkDeliverableDialog";
import { ProjectProcessView } from "./ProjectProcessView";
import {
  deliverableFolderId,
  errorStatus,
  instanceDirectory,
  ownProcessOption,
  processLabels,
  toAgentDirectory,
  toApplyPlan,
  toAvailableOption,
  toMember,
  toRoleHolders,
  toViewState,
} from "./processApi";
import { parseProcessYaml } from "./processYaml";
import type { ProcessActionInput, ProcessDiagnostic, ResolvedProcessAgent } from "./processTypes";
import { SAVE_STATUS_KEYS, TYPING_PAUSE_MS, useDraftAutosave } from "./useDraftAutosave";
import styles from "./ProcessPages.module.css";

type Mode = "view" | "edit" | "own";

export default function ProjectOverviewPage() {
  const { teamId: spaceId = "" } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dispatch = useDispatch<ThunkDispatch<unknown, unknown, UnknownAction>>();
  const { showSuccess, showWarn } = useToast();
  const { notifyApiError } = useApiErrorToast();
  const access = useSpaceAccess(spaceId, "write");
  const query = useProcessGetProjectQuery({ spaceId }, { skip: !spaceId, refetchOnMountOrArgChange: true });
  const none = errorStatus(query.error) === 404;
  const projectName = useMySpacesQuery().currentData?.find((space) => space.id === spaceId)?.name;
  const process = none ? undefined : query.currentData;
  const [mode, setMode] = useState<Mode>("view");
  const [associating, setAssociating] = useState(false);
  const [showingHistory, setShowingHistory] = useState(false);
  // An activity input being read, beside the process.
  const [reading, setReading] = useState<DocumentPreviewTarget | null>(null);
  const available = useProcessAvailableQuery({ spaceId }, { skip: !associating, refetchOnMountOrArgChange: true });
  const members = useSpaceMembersQuery({ id: spaceId }, { skip: !spaceId });
  const projectAgents = useListAgentInstancesQuery({ spaceId }, { skip: mode === "view" });
  const inheritedAgents = useListInheritedAgentInstancesQuery({ spaceId }, { skip: mode === "view" });
  const [associate, association] = useProcessAssociateMutation();
  const [assignRoles, assigning] = useProcessAssignRolesMutation();
  // The confirmation of the project's own process (roles and agents) is open.
  const [confirmingOwn, setConfirmingOwn] = useState(false);
  // The deliverable a document is being linked to.
  const [linking, setLinking] = useState<string | null>(null);
  const [act, acting] = useProcessActMutation();
  const [openActivityPage, openingPage] = useProcessOpenActivityPageMutation();
  // The project wiki's pages: a process page is opened by its slug.
  const wikiPages = useWikiPagesQuery({ spaceId }, { skip: !process });
  const [saveDraft] = useProcessSaveProjectDraftMutation();
  const [previewApply, previewing] = useProcessPreviewApplyMutation();
  const [apply, applying] = useProcessApplyMutation();
  const [validate] = useProcessValidateMutation();
  const [draft, setDraft] = useState<string>("");
  const [checks, setChecks] = useState<{ valid: boolean; diagnostics: ProcessDiagnostic[] }>({
    valid: false,
    diagnostics: [],
  });
  const [preview, setPreview] = useState<ProcessApplyPreview | null>(null);
  const [dialogError, setDialogError] = useState<string>();

  const store = (next: ProjectProcess) =>
    dispatch(enhancedControlPlaneApi.util.upsertQueryData("processGetProject", { spaceId }, next));
  const retry = t("rework.processes.errors.retry");

  const { engine, status } = useDraftAutosave(
    (text, base) => saveDraft({ spaceId, saveProcessDraftRequest: { yaml: text, base_revision: base } }).unwrap(),
    {
      onSaved: (result) => setChecks({ valid: result.draft_valid, diagnostics: result.diagnostics }),
      onConflict: () => {
        showWarn({ summary: t("rework.processes.editor.conflict") });
        void query
          .refetch()
          .unwrap()
          .then(openDraft)
          .catch(() => undefined);
      },
      onError: (error) => notifyApiError(error, { summary: t("rework.processes.errors.save"), fallbackDetail: retry }),
    },
  );

  // The assistant edits the project's saved draft: a turn starts from it, and its
  // changes are reloaded once the turn ends.
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [assistantBusy, setAssistantBusy] = useState(false);
  const wasBusy = useRef(false);
  const reloadRef = useRef<() => void>(() => undefined);
  reloadRef.current = () =>
    void query
      .refetch()
      .unwrap()
      .then(openDraft)
      .catch(() => undefined);
  const onAssistantBusy = useCallback(
    (busy: boolean) => {
      setAssistantBusy(busy);
      if (busy && !wasBusy.current) void engine.flush();
      if (!busy && wasBusy.current) reloadRef.current();
      wasBusy.current = busy;
    },
    [engine],
  );

  function openDraft(current: ProjectProcess) {
    engine.reset(current.draft_revision);
    setDraft(current.draft_yaml);
    setChecks({ valid: current.draft_valid, diagnostics: current.draft_diagnostics });
    setMode("edit");
  }

  useEffect(() => {
    if (!associating || !available.isError) return;
    setAssociating(false);
    notifyApiError(available.error, { summary: t("rework.processes.errors.available"), fallbackDetail: retry });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [associating, available.isError]);

  // The project's own process is checked by the server as it is written, before it exists.
  useEffect(() => {
    if (mode !== "own" || draft.trim() === "") return;
    const timer = setTimeout(() => {
      validate({ spaceId, validateProcessRequest: { yaml: draft, scope: "project" } })
        .unwrap()
        .then((result) => setChecks({ valid: result.valid, diagnostics: result.diagnostics }))
        .catch(() => undefined);
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [mode, draft, spaceId, validate]);

  const roleHolders = useMemo(() => toRoleHolders(members.currentData?.items ?? []), [members.currentData]);
  const memberNames = useMemo(
    () => new Map((members.currentData?.items ?? []).map((member) => [member.user.id, toMember(member).name])),
    [members.currentData],
  );
  const personName = (subject: string) => memberNames.get(subject) ?? subject;
  const applied = useMemo(
    () => (process ? parseProcessYaml(process.applied_yaml).definition : undefined),
    [process?.applied_yaml],
  );
  const parsedDraft = useMemo(() => parseProcessYaml(draft), [draft]);
  const labels = useMemo(() => processLabels(applied, parsedDraft.definition), [applied, parsedDraft.definition]);
  const editorAgents = useMemo(
    () => ({
      ...instanceDirectory("team", inheritedAgents.currentData?.items ?? []),
      ...instanceDirectory("project", projectAgents.currentData?.items ?? []),
      ...toAgentDirectory(process?.agents ?? []),
    }),
    [inheritedAgents.currentData, projectAgents.currentData, process?.agents],
  );

  const failure = (summary: string) => (error: unknown) => {
    if (errorStatus(error) === 409) {
      showWarn({ summary: t("rework.processes.project.stateChanged") });
      void query.refetch();
    } else {
      notifyApiError(error, { summary, fallbackDetail: retry });
    }
  };

  const runAction = (input: ProcessActionInput, onDone?: () => void) => {
    if (!process) return;
    act({
      spaceId,
      processActionRequest: {
        request_id: crypto.randomUUID(),
        action: input.action,
        target: input.target || null,
        comment: input.comment ?? null,
        document_id: input.document_id ?? null,
        expected_state_revision: process.state_revision,
      },
    })
      .unwrap()
      .then((next) => {
        store(next);
        onDone?.();
      })
      .catch(failure(t("rework.processes.errors.action")));
  };

  const submitAssociation = async (input: AssociateProcessInput) => {
    setDialogError(undefined);
    try {
      const created = await associate({
        spaceId,
        associateProcessRequest: {
          source: { definition_id: input.definition_id, version: input.version },
          role_assignments: input.role_assignments,
          create_agents: input.create_agents,
        },
      }).unwrap();
      store(created);
      void query.refetch();
      setAssociating(false);
      showSuccess({ summary: t("rework.processes.associate.done") });
    } catch (error) {
      setDialogError(normalizeApiError(error).detail || retry);
    }
  };

  const associateOwn = async (input: AssociateProcessInput) => {
    setDialogError(undefined);
    try {
      const created = await associate({
        spaceId,
        associateProcessRequest: {
          source: { yaml: draft },
          role_assignments: input.role_assignments,
          create_agents: input.create_agents,
        },
      }).unwrap();
      store(created);
      void query.refetch();
      setConfirmingOwn(false);
      setMode("view");
      showSuccess({ summary: t("rework.processes.associate.done") });
    } catch (error) {
      setDialogError(normalizeApiError(error).detail || retry);
    }
  };

  // One role changes in place; a role may be left without a member.
  const assignRole = (role: string, ids: string[]) => {
    if (!process) return;
    const assignments = Object.fromEntries(
      Object.entries({ ...process.role_assignments, [role]: ids }).filter(([, holders]) => holders.length > 0),
    );
    assignRoles({ spaceId, assignProcessRolesRequest: { role_assignments: assignments } })
      .unwrap()
      .then(store)
      .catch(failure(t("rework.processes.errors.roles")));
  };

  // The Wiki page's route, by slug; a page just created is not listed yet.
  const openWikiPage = async (pageId: string) => {
    const find = (pages?: { page_id: string; slug: string }[]) => pages?.find((page) => page.page_id === pageId);
    const page =
      find(wikiPages.currentData?.pages) ??
      find(
        (
          await wikiPages
            .refetch()
            .unwrap()
            .catch(() => undefined)
        )?.pages,
      );
    if (page) navigate(`/team/${spaceId}/wiki/${page.slug}`);
    else showWarn({ summary: t("rework.processes.errors.wikiPage") });
  };

  const createActivityPage = (activityKey: string) => {
    openActivityPage({ spaceId, activityKey })
      .unwrap()
      .then((next) => {
        store(next);
        const pageId = next.wiki_pages.activities?.[activityKey];
        if (pageId) void openWikiPage(pageId);
      })
      .catch(failure(t("rework.processes.errors.wikiPage")));
  };

  // The same route as the Agents page's chat button, in this project.
  const launchAgent = (_activity: string, agent: ResolvedProcessAgent) => {
    if (agent.agent_instance_id) navigate(`/team/${spaceId}/managed-chat/${agent.agent_instance_id}`);
  };

  const openApply = async () => {
    const revision = await engine.flush();
    if (revision === null) return;
    try {
      setDialogError(undefined);
      setPreview(await previewApply({ spaceId }).unwrap());
    } catch (error) {
      notifyApiError(error, { summary: t("rework.processes.errors.preview"), fallbackDetail: retry });
    }
  };

  const confirmApply = async (createAgents: string[]) => {
    if (!preview) return;
    try {
      const next = await apply({
        spaceId,
        applyProcessRequest: { base_revision: preview.draft_revision, create_agents: createAgents },
      }).unwrap();
      store(next);
      setPreview(null);
      setMode("view");
      showSuccess({ summary: t("rework.processes.apply.done") });
    } catch (error) {
      if (errorStatus(error) === 409) {
        setPreview(null);
        engine.handlers.onConflict();
        return;
      }
      setDialogError(normalizeApiError(error).detail || retry);
    }
  };

  const editing = mode !== "view";
  const draftReady = parsedDraft.ok && checks.valid && status !== "failed";
  const historyAction = process && applied && process.journal.length > 0 && (
    <Button
      color="primary"
      variant="outlined"
      size="small"
      icon={{ category: "outlined", type: "history" }}
      onClick={() => setShowingHistory(true)}
    >
      {t("rework.processes.journal.title")}
    </Button>
  );
  const headerActions = !editing ? (
    historyAction || undefined
  ) : (
    <>
      <Button color="primary" variant="text" size="small" onClick={() => setMode("view")}>
        {t("rework.processes.project.closeEditor")}
      </Button>
      {mode === "edit" && access.allowed && !assistantOpen && (
        <Button
          color="primary"
          variant="outlined"
          size="small"
          icon={{ category: "outlined", type: "auto_awesome", filled: false }}
          onClick={() => setAssistantOpen(true)}
        >
          {t("rework.processes.assistant.open")}
        </Button>
      )}
      {mode === "edit" ? (
        <Button
          color="primary"
          variant="filled"
          size="small"
          disabled={!access.allowed || !draftReady || previewing.isLoading}
          onClick={() => void openApply()}
        >
          {t("rework.processes.apply.confirm")}
        </Button>
      ) : (
        <Button
          color="primary"
          variant="filled"
          size="small"
          disabled={!access.allowed || !draftReady || association.isLoading}
          onClick={() => {
            setDialogError(undefined);
            setConfirmingOwn(true);
          }}
        >
          {t("rework.processes.associate.confirm")}
        </Button>
      )}
    </>
  );

  const renderBody = () => {
    if (query.isLoading) {
      return (
        <div className={styles.loading}>
          <Spinner />
        </div>
      );
    }
    if (editing) {
      return (
        <div className={styles.workspace}>
          <ProcessEditorPanel
            yaml={draft}
            onChange={(text, source) => {
              setDraft(text);
              if (mode === "edit") engine.change(text, source === "view");
            }}
            agents={editorAgents}
            diagnostics={checks.diagnostics}
            readOnly={!access.allowed || assistantBusy}
          />
          {mode === "edit" && access.allowed && assistantOpen && (
            <ProcessAssistantPanel
              spaceId={spaceId}
              onClose={() => setAssistantOpen(false)}
              onBusyChange={onAssistantBusy}
            />
          )}
        </div>
      );
    }
    if (query.isError && !none) {
      return (
        <PageEmptyState
          icon="error"
          message={t("rework.processes.errors.load")}
          action={{ label: t("rework.processes.errors.reload"), onClick: () => void query.refetch() }}
        />
      );
    }
    if (!process) {
      return (
        <PageEmptyState
          icon="account_tree"
          message={t("rework.processes.project.empty")}
          description={t("rework.processes.project.emptyHelp")}
          action={
            access.offered
              ? {
                  label: t("rework.processes.associate.title"),
                  onClick: () => {
                    setDialogError(undefined);
                    setAssociating(true);
                  },
                  // The dialog opens once the published processes are loaded.
                  disabled: !access.allowed || associating,
                }
              : undefined
          }
        />
      );
    }
    if (!applied) return null;
    return (
      <>
        <ProjectProcessView
          definition={applied}
          state={toViewState(process.view, process.journal, personName, process.linked_documents, process.wiki_pages)}
          agents={toAgentDirectory(process.agents)}
          roleAssignments={process.role_assignments}
          personName={personName}
          spaceId={spaceId}
          roleEditing={{ members: roleHolders, onAssign: assignRole, busy: assigning.isLoading }}
          readOnly={!access.allowed}
          busy={acting.isLoading || openingPage.isLoading}
          onAction={(input) => runAction(input)}
          onAdjust={() => openDraft(process)}
          onLaunchAgent={launchAgent}
          onLinkDeliverable={setLinking}
          onUnlinkDeliverable={(key) => runAction({ action: "link_deliverable", target: key })}
          onOpenDocument={(documentUid, fileName) => setReading({ documentUid, fileName })}
          onOpenWikiPage={(pageId) => void openWikiPage(pageId)}
          onCreateActivityPage={createActivityPage}
        />
      </>
    );
  };

  return (
    // Reading, the page grows with its content so the card's bottom air follows the last card.
    <div className={`${styles.page} ${styles.overviewPage} ${editing ? "" : styles.growingPage}`}>
      <PageHeader
        title={t("rework.processes.project.title")}
        subtitle={
          mode === "edit" && access.allowed
            ? `${t("rework.processes.project.subtitle")} · ${
                assistantBusy ? t("rework.processes.assistant.working") : t(SAVE_STATUS_KEYS[status])
              }`
            : t("rework.processes.project.subtitle")
        }
        actions={headerActions}
      />
      {renderBody()}
      {associating && available.currentData && (
        <AssociateProcessDialog
          open
          options={available.currentData.map(toAvailableOption)}
          members={roleHolders}
          busy={association.isLoading}
          error={dialogError}
          onCancel={() => setAssociating(false)}
          onAssociate={(input) => void submitAssociation(input)}
          onCreateOwn={() => {
            setAssociating(false);
            setDraft("");
            setChecks({ valid: false, diagnostics: [] });
            setMode("own");
          }}
        />
      )}
      {confirmingOwn && parsedDraft.definition && (
        <AssociateProcessDialog
          open
          options={[]}
          process={ownProcessOption(parsedDraft.definition)}
          members={roleHolders}
          busy={association.isLoading}
          error={dialogError}
          onCancel={() => setConfirmingOwn(false)}
          onAssociate={(input) => void associateOwn(input)}
        />
      )}
      <DocumentPreviewDrawer target={reading} onClose={() => setReading(null)} />
      {showingHistory && process && (
        <Dialog
          open
          title={t("rework.processes.journal.title")}
          confirmLabel=""
          hideConfirm
          cancelLabel={t("rework.processes.journal.close")}
          onConfirm={() => setShowingHistory(false)}
          onCancel={() => setShowingHistory(false)}
          maxWidth={600}
          dividers
        >
          <ProcessJournal entries={process.journal} labels={labels} personName={personName} />
        </Dialog>
      )}
      {linking && process && (
        <LinkDeliverableDialog
          open
          spaceId={spaceId}
          deliverableName={labels.get(linking) ?? linking}
          folderId={applied ? deliverableFolderId(applied, process.folders, linking) : undefined}
          busy={acting.isLoading}
          onCancel={() => setLinking(null)}
          onLink={(documentId) =>
            runAction({ action: "link_deliverable", target: linking, document_id: documentId }, () => setLinking(null))
          }
        />
      )}
      {preview && (
        <ApplyToProjectDialog
          open
          projectName={projectName ?? t("rework.processes.project.title")}
          sourceName={process?.source_definition_id ? applied?.name : undefined}
          plan={toApplyPlan(preview.plan, preview.corpus, labels, t)}
          busy={applying.isLoading}
          error={dialogError}
          onCancel={() => setPreview(null)}
          onApply={(createAgents) => void confirmApply(createAgents)}
        />
      )}
    </div>
  );
}
