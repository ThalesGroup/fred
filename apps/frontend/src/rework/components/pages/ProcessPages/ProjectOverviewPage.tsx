// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The project overview: a Processus tab (F2 and its actions) when the project has a
// process, its default then, and an Activité tab that is always there; without a
// process the header offers the association (board 3). "Ajuster" opens the shared editor on the
// project draft (saved as it is edited), "Appliquer au projet" previews the
// changes and the agents to create (F4) before applying them.

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ThunkDispatch, UnknownAction } from "@reduxjs/toolkit";
import { useDispatch } from "react-redux";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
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
import { AssistantToggle, ProcessEditorHead, processEditorStatus } from "./ProcessEditorHead";
import { ProcessEditorPanel } from "./ProcessEditorPanel";
import { useProcessAssistant } from "./useProcessAssistant";
import { ProcessJournal } from "./ProcessJournal";
import { LinkDeliverableDialog } from "./LinkDeliverableDialog";
import { initialPromptState } from "../ManagedChatPage/useInitialPrompt";
import { ProjectProcessView } from "./ProjectProcessView";
import { ProjectActivityView } from "./ProjectActivityView";
import { ACTIVITY_PERIODS, overviewTabs, selectedTab, type ActivityPeriod, type OverviewTab } from "./projectActivity";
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
import { parseProcessYaml, activityNumbers } from "./processYaml";
import type { ProcessActionInput, ProcessDiagnostic, ResolvedProcessAgent } from "./processTypes";
import { TYPING_PAUSE_MS, useDraftAutosave } from "./useDraftAutosave";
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
  // The tab the person picked; none yet means the default one.
  const [chosenTab, setChosenTab] = useState<OverviewTab | null>(null);
  const [days, setDays] = useState<ActivityPeriod>(30);
  const panelId = useId();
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
  const [linking, setLinking] = useState<{ key: string; inputsOf?: string } | null>(null);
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
          .then(loadDraft)
          .catch(() => undefined);
      },
      onError: (error) => notifyApiError(error, { summary: t("rework.processes.errors.save"), fallbackDetail: retry }),
    },
  );

  // The assistant edits the project's saved draft.
  const assistant = useProcessAssistant(engine, () => query.refetch().unwrap().then(loadDraft));

  // The server's draft becomes the editor's text; the editor stays open or closed.
  function loadDraft(current: ProjectProcess) {
    engine.reset(current.draft_revision);
    setDraft(current.draft_yaml);
    setChecks({ valid: current.draft_valid, diagnostics: current.draft_diagnostics });
  }

  // The editor opens on the saved draft: the cached one may be older than the last save.
  // A draft in conflict reopens on the server's text, even when its first reload failed;
  // only a failed save keeps the editor closed, its error already shown.
  const adjust = async () => {
    if ((await engine.flush()) === null && !engine.inConflict) return;
    try {
      loadDraft(await query.refetch().unwrap());
      setMode("edit");
    } catch (error) {
      notifyApiError(error, { summary: t("rework.processes.errors.load"), fallbackDetail: retry });
    }
  };

  // Closing keeps the last typing: it is saved without waiting for the pause.
  const closeEditor = () => {
    void engine.flush();
    setMode("view");
  };

  useEffect(() => {
    if (!associating || !available.isError) return;
    setAssociating(false);
    notifyApiError(available.error, { summary: t("rework.processes.errors.available"), fallbackDetail: retry });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [associating, available.isError]);

  // The project's own process is checked by the server as it is written, before it exists.
  // Only the answer for the latest text counts: an older, slower one is dropped.
  const latestCheck = useRef(0);
  useEffect(() => {
    const request = ++latestCheck.current;
    if (mode !== "own" || draft.trim() === "") return;
    const timer = setTimeout(() => {
      validate({ spaceId, validateProcessRequest: { yaml: draft, scope: "project" } })
        .unwrap()
        .then((result) => {
          if (request === latestCheck.current) setChecks({ valid: result.valid, diagnostics: result.diagnostics });
        })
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
  // Anyone who can read the project can take part in a checkpoint decision.
  const participants = useMemo(() => (members.currentData?.items ?? []).map(toMember), [members.currentData]);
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

  /** Sends one action; a refusal is reported unless `onError` handles it. */
  const runAction = (
    input: ProcessActionInput,
    onDone?: () => void,
    onError: (error: unknown) => void = failure(t("rework.processes.errors.action")),
  ) => {
    if (!process) return;
    act({
      spaceId,
      processActionRequest: {
        request_id: crypto.randomUUID(),
        action: input.action,
        target: input.target || null,
        comment: input.comment ?? null,
        document_id: input.document_id ?? null,
        decision: input.decision
          ? {
              decided_on: input.decision.decided_on,
              conditions: input.decision.conditions ?? null,
              participants: input.decision.participants,
            }
          : null,
        expected_state_revision: process.state_revision,
      },
    })
      .unwrap()
      .then((next) => {
        store(next);
        onDone?.();
      })
      .catch(onError);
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
      setAssociating(false);
      setChosenTab(null);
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
      setConfirmingOwn(false);
      setMode("view");
      setChosenTab(null);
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
  // The chat opens with the activity named in its draft, so the agent knows what « cette activité » is.
  // Opening it puts an activity still to do in progress, silently: the chat opens either way.
  const launchAgent = (activityKey: string, agent: ResolvedProcessAgent) => {
    if (!agent.agent_instance_id) return;
    const view = process?.view.phases.flatMap((phase) => phase.activities).find((item) => item.key === activityKey);
    if (view?.status === "todo") {
      runAction({ action: "start_activity", target: activityKey }, undefined, (error) =>
        console.debug(`[ProjectOverviewPage] start_activity ${activityKey} not recorded`, error),
      );
    }
    const activity = applied?.phases.flatMap((phase) => phase.activities).find((item) => item.key === activityKey);
    const number = applied ? activityNumbers(applied).get(activityKey) : undefined;
    const draft =
      activity && number ? t("rework.processes.project.chatDraft", { number, name: activity.name }) : undefined;
    navigate(
      `/team/${spaceId}/managed-chat/${agent.agent_instance_id}`,
      draft ? { state: initialPromptState(draft, { draft: true }) } : undefined,
    );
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
  const tabs = overviewTabs(!!process);
  const tab = selectedTab(tabs, chosenTab);
  // Tabs once the process is known: the default tab depends on it.
  const showTabs = !editing && !query.isLoading && !(query.isError && !none);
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
  const tabsControl = (
    <ButtonGroup
      variant="tabs"
      size="2xs"
      color="secondary"
      aria-label={t("rework.processes.project.tabs.label")}
      selectedIndex={tabs.indexOf(tab)}
      onSelectedIndexChange={(index) => setChosenTab(tabs[index])}
      items={tabs.map((key) => ({
        id: `${panelId}-${key}-tab`,
        "aria-controls": `${panelId}-panel`,
        label: t(`rework.processes.project.tabs.${key}`),
      }))}
    />
  );
  const openAssociation = () => {
    setDialogError(undefined);
    setAssociating(true);
  };
  const activityActions = (
    <>
      <ButtonGroup
        variant="radio"
        size="small"
        color="secondary"
        aria-label={t("rework.processes.project.activity.periodLabel")}
        selectedIndex={ACTIVITY_PERIODS.indexOf(days)}
        onSelectedIndexChange={(index) => setDays(ACTIVITY_PERIODS[index])}
        items={ACTIVITY_PERIODS.map((count) => ({ label: t("rework.processes.project.activity.period", { count }) }))}
      />
      {!process && access.offered && (
        <Button
          color="primary"
          variant="filled"
          size="small"
          icon={{ category: "outlined", type: "account_tree" }}
          // The dialog opens once the published processes are loaded.
          disabled={!access.allowed || associating}
          onClick={openAssociation}
        >
          {t("rework.processes.associate.title")}
        </Button>
      )}
    </>
  );
  const headerActions = !editing ? (
    !showTabs ? undefined : tab === "process" ? (
      historyAction || undefined
    ) : (
      activityActions
    )
  ) : (
    <>
      <Button color="primary" variant="text" size="small" onClick={closeEditor}>
        {t("rework.processes.project.closeEditor")}
      </Button>
      {mode === "edit" && access.allowed && <AssistantToggle assistant={assistant} />}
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
            readOnly={!access.allowed || assistant.busy}
          />
          {mode === "edit" && access.allowed && (
            <ProcessAssistantPanel
              spaceId={spaceId}
              open={assistant.open}
              onClose={assistant.close}
              onBusyChange={assistant.onBusyChange}
              beforeTurn={assistant.beforeTurn}
              onLeave={assistant.leave}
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
          action={{ label: t("rework.processes.errors.reload"), icon: "refresh", onClick: () => void query.refetch() }}
        />
      );
    }
    if (tab === "activity" || !process) return <ProjectActivityView spaceId={spaceId} days={days} />;
    if (!applied) return null;
    return (
      <>
        <ProjectProcessView
          definition={applied}
          state={toViewState(process.view, process.linked_documents, process.wiki_pages)}
          agents={toAgentDirectory(process.agents)}
          roleAssignments={process.role_assignments}
          personName={personName}
          roleEditing={{ members: roleHolders, onAssign: assignRole, busy: assigning.isLoading }}
          readOnly={!access.allowed}
          busy={acting.isLoading || openingPage.isLoading}
          onAction={(input, onDone) => runAction(input, onDone)}
          onAdjust={() => void adjust()}
          onLaunchAgent={launchAgent}
          onLinkDeliverable={(key, inputsOf) => setLinking({ key, inputsOf })}
          onUnlinkDeliverable={(key) => runAction({ action: "link_deliverable", target: key })}
          onOpenDocument={(documentUid, fileName) => setReading({ documentUid, fileName })}
          onOpenWikiPage={(pageId) => void openWikiPage(pageId)}
          onCreateActivityPage={createActivityPage}
          members={participants}
          renderDocumentPicker={({ onPick, onCancel }) => (
            <LinkDeliverableDialog
              open
              spaceId={spaceId}
              title={t("rework.processes.checkpoint.pickMinutes")}
              deliverableName={t("rework.processes.checkpoint.minutes")}
              subtitle={t("rework.processes.checkpoint.minutesHint")}
              onCancel={onCancel}
              onLink={onPick}
            />
          )}
        />
      </>
    );
  };

  return (
    // Reading, the header stays in place and the tab's content scrolls under it with its own bottom air.
    <div
      className={`${styles.page} ${styles.overviewPage} ${editing ? "" : styles.readingPage}`}
      data-shell-scroll={editing ? undefined : "none"}
    >
      {editing ? (
        <ProcessEditorHead
          title={parsedDraft.definition?.name || applied?.name || t("rework.processes.editor.untitled")}
          status={processEditorStatus(t, {
            invalid: draft.trim() !== "" && !(parsedDraft.ok && checks.valid),
            saveStatus: mode === "edit" && access.allowed ? status : undefined,
            assistantBusy: assistant.busy,
          })}
          actions={headerActions}
        />
      ) : (
        <PageHeader
          title={t("rework.processes.project.title")}
          subtitle={
            projectName
              ? t("rework.processes.project.subtitleNamed", { name: projectName })
              : t("rework.processes.project.subtitle")
          }
          // The tabs sit right next to the title.
          titleAction={showTabs ? <span className={styles.titleTabs}>{tabsControl}</span> : undefined}
          actions={headerActions}
        />
      )}
      {editing ? (
        renderBody()
      ) : (
        <div
          className={styles.readingScroll}
          {...(showTabs
            ? { id: `${panelId}-panel`, role: "tabpanel", "aria-labelledby": `${panelId}-${tab}-tab` }
            : {})}
        >
          {renderBody()}
        </div>
      )}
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
          deliverableName={labels.get(linking.key) ?? linking.key}
          folderId={
            linking.inputsOf
              ? process.folders?.activities?.[linking.inputsOf]?.inputs_folder_id
              : applied
                ? deliverableFolderId(applied, process.folders, linking.key)
                : undefined
          }
          busy={acting.isLoading}
          onCancel={() => setLinking(null)}
          onLink={(documentId) =>
            runAction({ action: "link_deliverable", target: linking.key, document_id: documentId }, () =>
              setLinking(null),
            )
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
