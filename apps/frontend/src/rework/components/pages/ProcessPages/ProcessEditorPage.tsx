// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The team process editor (F3, E2 when empty): the draft is saved as it is
// edited, checked by the server on each save, and published as a new
// immutable version through F5. A new process exists only from its first
// change, typed or asked of the assistant: opening and leaving creates nothing.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { normalizeApiError } from "@core/errors/normalizeApiError.ts";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import type { ProcessDetail } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  useListAgentInstancesQuery,
  useLazyProcessGetQuery,
  useProcessCreateMutation,
  useProcessGetQuery,
  useProcessListQuery,
  useProcessPublishMutation,
  useProcessSaveDraftMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { ProcessAssistantPanel } from "./ProcessAssistantPanel";
import { AssistantToggle, ProcessEditorHead, processEditorStatus } from "./ProcessEditorHead";
import { ProcessEditorPanel } from "./ProcessEditorPanel";
import { useProcessAssistant } from "./useProcessAssistant";
import { PublishProcessDialog } from "./PublishProcessDialog";
import { NEW_PROCESS, diffProcesses, errorStatus, instanceDirectory } from "./processApi";
import { parseProcessYaml } from "./processYaml";
import type { ProcessDiagnostic } from "./processTypes";
import { useDraftAutosave } from "./useDraftAutosave";
import styles from "./ProcessPages.module.css";

/** What the editor shows of a process not created yet. */
const UNWRITTEN: ProcessDetail = {
  agents: [],
  description: null,
  diagnostics: [],
  draft_revision: 0,
  draft_valid: false,
  draft_yaml: "",
  id: "",
  key: null,
  name: "",
  published_yaml: null,
  updated_at: "",
  versions: [],
};

export default function ProcessEditorPage() {
  const { teamId = "", processId = "" } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showSuccess, showWarn } = useToast();
  const { notifyApiError } = useApiErrorToast();
  const access = useSpaceAccess(teamId, "write");
  const isNew = processId === NEW_PROCESS;
  const query = useProcessGetQuery({ spaceId: teamId, processId }, { skip: isNew, refetchOnMountOrArgChange: true });
  const teamAgents = useListAgentInstancesQuery({ spaceId: teamId }, { skip: !teamId });
  const [saveDraft] = useProcessSaveDraftMutation();
  const [createDraft] = useProcessCreateMutation();
  const [fetchDraft] = useLazyProcessGetQuery();
  // The draft's id: the address's, or the one its first change created.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const id = isNew ? createdId : processId;
  const idRef = useRef(id);
  idRef.current = id;
  const creation = useRef<Promise<ProcessDetail> | null>(null);
  const summary = useProcessListQuery({ spaceId: teamId }).currentData?.find((item) => item.id === id);
  const [publish, publication] = useProcessPublishMutation();
  const [info, setInfo] = useState<ProcessDetail | null>(null);
  const [yaml, setYaml] = useState<string | null>(null);
  const [checks, setChecks] = useState<{ valid: boolean; diagnostics: ProcessDiagnostic[] }>({
    valid: false,
    diagnostics: [],
  });
  const [yamlOpen, setYamlOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string>();

  // Creates the draft once, with the text it starts from.
  const ensureCreated = (text: string) => {
    creation.current ??= createDraft({ spaceId: teamId, createProcessRequest: { yaml: text } })
      .unwrap()
      .then(
        (detail) => {
          setInfo(detail);
          setCreatedId(detail.id);
          return detail;
        },
        (error: unknown) => {
          creation.current = null;
          throw error;
        },
      );
    return creation.current;
  };

  const { engine, status } = useDraftAutosave(
    async (text, base) => {
      let target = idRef.current;
      if (!target) {
        // The first change creates the draft with it; a later one saves on it.
        const first = creation.current === null;
        const created = await ensureCreated(text);
        if (first) return created;
        target = created.id;
        base ||= created.draft_revision;
      }
      return saveDraft({
        spaceId: teamId,
        processId: target,
        saveProcessDraftRequest: { yaml: text, base_revision: base },
      }).unwrap();
    },
    {
      onSaved: (result) => setChecks({ valid: result.draft_valid, diagnostics: result.diagnostics }),
      onConflict: () => {
        showWarn({ summary: t("rework.processes.editor.conflict") });
        reload().catch(() => undefined);
      },
      onError: (error) =>
        notifyApiError(error, {
          summary: t("rework.processes.errors.save"),
          fallbackDetail: t("rework.processes.errors.retry"),
        }),
    },
    access.allowed,
  );

  function load(detail: ProcessDetail) {
    engine.reset(detail.draft_revision);
    setInfo(detail);
    setYaml(detail.draft_yaml);
    setChecks({ valid: detail.draft_valid, diagnostics: detail.diagnostics });
  }

  // The server's draft again; by its id, read fresh, as the address may still say "new".
  const reload = () => {
    const target = idRef.current;
    if (!target) return Promise.resolve();
    return fetchDraft({ spaceId: teamId, processId: target }, false).unwrap().then(load);
  };
  const assistant = useProcessAssistant(engine, reload, isNew);
  const yamlRef = useRef(yaml);
  yamlRef.current = yaml;
  // A first message to the assistant needs the draft it edits: the autosave creates
  // it, as for a first change, so typing meanwhile saves on it in order.
  const ensureProcessNow = async () => {
    if (idRef.current) return idRef.current;
    if (!creation.current) engine.change(yamlRef.current ?? "", true);
    await engine.flush();
    if (!creation.current) throw new Error("The process could not be created.");
    return (await creation.current).id;
  };
  const ensureProcessRef = useRef(ensureProcessNow);
  ensureProcessRef.current = ensureProcessNow;
  const ensureProcess = useCallback(() => ensureProcessRef.current(), []);

  // A new process starts empty, without asking the server.
  useEffect(() => {
    if (isNew && info === null) {
      setInfo(UNWRITTEN);
      setYaml("");
      setChecks({ valid: false, diagnostics: [] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew]);
  // Once created, the address names the draft: a reload or a link opens it.
  useEffect(() => {
    // The search read now: the assistant may have just named its conversation there.
    if (isNew && createdId) {
      navigate(`/team/${teamId}/processes/${createdId}${window.location.search}`, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createdId]);

  // The server text is loaded once, from a fresh answer (a cached one may hold an
  // older draft revision); later answers come from saves and publications.
  useEffect(() => {
    if (!isNew && query.currentData && !query.isFetching && (info === null || info.id !== query.currentData.id)) {
      load(query.currentData);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.currentData, query.isFetching]);

  const parsed = useMemo(() => parseProcessYaml(yaml ?? ""), [yaml]);
  const published = useMemo(
    () => (info?.published_yaml ? parseProcessYaml(info.published_yaml).definition : undefined),
    [info?.published_yaml],
  );
  const agents = useMemo(
    () => instanceDirectory("team", teamAgents.currentData?.items ?? []),
    [teamAgents.currentData],
  );

  const definition = parsed.ok ? parsed.definition : undefined;
  // The first message already has a draft id, but there may be several turns before a flow exists.
  // Keep the panel's last valid view available in read-only mode during a YAML syntax error.
  const lastHasView = useRef(false);
  if (definition) lastHasView.current = !!(definition.phases.length || definition.checkpoints.length);
  const hasView = lastHasView.current;
  const primary = yaml !== null && access.visible && !hasView && !yamlOpen;
  const showYaml = yamlOpen || (!hasView && !access.visible);
  const { show } = assistant;
  useEffect(() => {
    if (primary) show();
  }, [primary, show]);

  if (query.isError && !info) {
    return (
      <div className={styles.page}>
        <PageEmptyState
          icon="error"
          message={
            errorStatus(query.error) === 404 ? t("rework.processes.errors.notFound") : t("rework.processes.errors.load")
          }
          action={{
            label: t("rework.processes.editor.back"),
            icon: "arrow_back",
            onClick: () => navigate(`/team/${teamId}/processes`),
          }}
        />
      </div>
    );
  }
  if (!info || yaml === null) {
    return (
      <div className={`${styles.page} ${styles.editorPage} ${styles.loading}`} data-shell-scroll="contained">
        <Spinner />
      </div>
    );
  }

  const version = (info.versions[0]?.version ?? 0) + 1;
  const canPublish = access.allowed && !!definition && checks.valid && status !== "failed";

  const openPublish = async () => {
    const revision = await engine.flush();
    if (revision === null) return;
    setPublishError(undefined);
    setPublishing(true);
  };
  const confirmPublish = async () => {
    try {
      if (!id || !canPublish) return;
      const detail = await publish({
        spaceId: teamId,
        processId: id,
        publishProcessRequest: { base_revision: engine.baseRevision },
      }).unwrap();
      load(detail);
      setPublishing(false);
      showSuccess({ summary: t("rework.processes.publish.done", { version }) });
    } catch (error) {
      if (errorStatus(error) === 409) {
        setPublishing(false);
        engine.handlers.onConflict();
        return;
      }
      setPublishError(normalizeApiError(error).detail || t("rework.processes.errors.retry"));
    }
  };

  return (
    <div className={`${styles.page} ${styles.editorPage}`} data-shell-scroll="contained">
      <ProcessEditorHead
        title={
          definition?.name ||
          info.name ||
          t(primary ? "rework.processes.list.create" : "rework.processes.editor.untitled")
        }
        status={processEditorStatus(t, {
          invalid: yaml.trim() !== "" && !(definition && checks.valid),
          // Nothing to say before the draft exists.
          saveStatus: access.visible && id ? status : undefined,
          assistantBusy: assistant.busy,
        })}
        leading={
          <IconButton
            variant="icon"
            size="medium"
            color="on-surface-retreat"
            icon={{ category: "outlined", type: "arrow_back" }}
            title={t("rework.processes.editor.back")}
            onClick={() => navigate(`/team/${teamId}/processes`)}
          />
        }
        actions={
          <>
            {(hasView || access.visible) && (
              <Button
                data-tour={!showYaml ? TOUR_ANCHORS.processYaml : undefined}
                variant="text"
                size="small"
                color="secondary"
                onClick={() => {
                  if (primary) assistant.close();
                  setYamlOpen(!showYaml);
                }}
              >
                {!showYaml
                  ? t("rework.processes.editor.tabYaml")
                  : t(hasView ? "rework.processes.editor.tabView" : "rework.processes.assistant.title")}
              </Button>
            )}
            {access.visible && hasView && <AssistantToggle assistant={assistant} />}
            {access.offered && hasView && (
              <Button
                color="primary"
                variant="filled"
                size="small"
                disabled={!canPublish}
                onClick={() => void openPublish()}
              >
                {t("rework.processes.publish.title", { version })}
              </Button>
            )}
          </>
        }
      />
      <div className={styles.workspace}>
        {!primary && (
          <ProcessEditorPanel
            mode={showYaml ? "yaml" : "view"}
            yaml={yaml}
            parsed={parsed}
            onChange={(text, source) => {
              setYaml(text);
              engine.change(text, source === "view");
            }}
            agents={agents}
            diagnostics={checks.diagnostics}
            readOnly={!access.visible || assistant.busy}
          />
        )}
        {access.visible && (primary || assistant.mounted) && (
          <ProcessAssistantPanel
            spaceId={teamId}
            processId={id ?? undefined}
            ensureProcess={ensureProcess}
            primary={primary}
            open={primary || assistant.open}
            onClose={assistant.close}
            onBusyChange={assistant.onBusyChange}
            beforeTurn={access.allowed ? assistant.beforeTurn : async () => false}
            onLeave={assistant.leave}
          />
        )}
      </div>
      {publishing && definition && (
        <PublishProcessDialog
          open
          processName={definition.name}
          version={version}
          changes={diffProcesses(published, definition)}
          agentsToProposeCount={definition.agents.length}
          projectsOnPrevious={summary?.projects_count ?? 0}
          confirmDisabled={!canPublish}
          busy={publication.isLoading}
          error={publishError}
          onCancel={() => setPublishing(false)}
          onPublish={() => void confirmPublish()}
        />
      )}
    </div>
  );
}
