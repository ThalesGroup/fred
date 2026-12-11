// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The team process editor (F3, E2 when empty): the draft is saved as it is
// edited, checked by the server on each save, and published as a new
// immutable version through F5.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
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
  useProcessGetQuery,
  useProcessListQuery,
  useProcessPublishMutation,
  useProcessSaveDraftMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { ProcessAssistantPanel } from "./ProcessAssistantPanel";
import { ProcessEditorPanel } from "./ProcessEditorPanel";
import { PublishProcessDialog } from "./PublishProcessDialog";
import { diffProcesses, errorStatus, instanceDirectory } from "./processApi";
import { parseProcessYaml } from "./processYaml";
import type { ProcessDiagnostic } from "./processTypes";
import { SAVE_STATUS_KEYS, useDraftAutosave } from "./useDraftAutosave";
import styles from "./ProcessPages.module.css";

export default function ProcessEditorPage() {
  const { teamId = "", processId = "" } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showSuccess, showWarn } = useToast();
  const { notifyApiError } = useApiErrorToast();
  const access = useSpaceAccess(teamId, "write");
  const query = useProcessGetQuery({ spaceId: teamId, processId }, { refetchOnMountOrArgChange: true });
  const summary = useProcessListQuery({ spaceId: teamId }).currentData?.find((item) => item.id === processId);
  const teamAgents = useListAgentInstancesQuery({ spaceId: teamId }, { skip: !teamId });
  const [saveDraft] = useProcessSaveDraftMutation();
  const [publish, publication] = useProcessPublishMutation();
  const [info, setInfo] = useState<ProcessDetail | null>(null);
  const [yaml, setYaml] = useState<string | null>(null);
  const [checks, setChecks] = useState<{ valid: boolean; diagnostics: ProcessDiagnostic[] }>({
    valid: false,
    diagnostics: [],
  });
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string>();
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [assistantBusy, setAssistantBusy] = useState(false);

  const { engine, status } = useDraftAutosave(
    (text, base) =>
      saveDraft({ spaceId: teamId, processId, saveProcessDraftRequest: { yaml: text, base_revision: base } }).unwrap(),
    {
      onSaved: (result) => setChecks({ valid: result.draft_valid, diagnostics: result.diagnostics }),
      onConflict: () => {
        showWarn({ summary: t("rework.processes.editor.conflict") });
        void query
          .refetch()
          .unwrap()
          .then(load)
          .catch(() => undefined);
      },
      onError: (error) =>
        notifyApiError(error, {
          summary: t("rework.processes.errors.save"),
          fallbackDetail: t("rework.processes.errors.retry"),
        }),
    },
  );

  function load(detail: ProcessDetail) {
    engine.reset(detail.draft_revision);
    setInfo(detail);
    setYaml(detail.draft_yaml);
    setChecks({ valid: detail.draft_valid, diagnostics: detail.diagnostics });
  }

  // A turn starts from the saved draft and the editor waits for it; the
  // assistant's changes are then reloaded from the server.
  const wasBusy = useRef(false);
  const reloadRef = useRef<() => void>(() => undefined);
  reloadRef.current = () =>
    void query
      .refetch()
      .unwrap()
      .then(load)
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

  // The server text is loaded once, from a fresh answer (a cached one may hold an
  // older draft revision); later answers come from saves and publications.
  useEffect(() => {
    if (query.currentData && !query.isFetching && (info === null || info.id !== query.currentData.id)) {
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

  if (query.isError && !info) {
    return (
      <div className={styles.page}>
        <PageEmptyState
          icon="error"
          message={
            errorStatus(query.error) === 404 ? t("rework.processes.errors.notFound") : t("rework.processes.errors.load")
          }
          action={{ label: t("rework.processes.editor.back"), onClick: () => navigate(`/team/${teamId}/processes`) }}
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

  const definition = parsed.ok ? parsed.definition : undefined;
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
      const detail = await publish({
        spaceId: teamId,
        processId,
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
      <header className={styles.editorHead}>
        <IconButton
          variant="icon"
          size="medium"
          color="on-surface-retreat"
          icon={{ category: "outlined", type: "arrow_back" }}
          title={t("rework.processes.editor.back")}
          onClick={() => navigate(`/team/${teamId}/processes`)}
        />
        <div className={styles.titleBlock}>
          <h1 className={styles.editorTitle}>
            {definition?.name || info.name || t("rework.processes.editor.untitled")}
          </h1>
          <span className={styles.editorSubtitle}>
            {[
              t("rework.processes.editor.draftOf", { version }),
              definition && checks.valid ? t("rework.processes.editor.valid") : t("rework.processes.editor.invalid"),
              access.allowed && (assistantBusy ? t("rework.processes.assistant.working") : t(SAVE_STATUS_KEYS[status])),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        {access.allowed && !assistantOpen && (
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
        {access.offered && (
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
      </header>
      <div className={styles.workspace}>
        <ProcessEditorPanel
          yaml={yaml}
          onChange={(text, source) => {
            setYaml(text);
            engine.change(text, source === "view");
          }}
          agents={agents}
          diagnostics={checks.diagnostics}
          readOnly={!access.allowed || assistantBusy}
        />
        {access.allowed && assistantOpen && (
          <ProcessAssistantPanel
            spaceId={teamId}
            processId={processId}
            onClose={() => setAssistantOpen(false)}
            onBusyChange={onAssistantBusy}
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
          busy={publication.isLoading}
          error={publishError}
          onCancel={() => setPublishing(false)}
          onPublish={() => void confirmPublish()}
        />
      )}
    </div>
  );
}
