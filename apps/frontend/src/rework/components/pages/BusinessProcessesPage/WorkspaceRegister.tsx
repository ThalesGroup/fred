// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import TextInput from "@shared/atoms/TextInput/TextInput";
import TextArea from "@shared/atoms/TextArea/TextArea";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import {
  useBpRecordWorkspaceDecisionMutation,
  useBpResetWorkspaceMutation,
  useListAgentInstancesQuery,
  type WorkspaceDetail,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { useWikiPagesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import { initialPromptState } from "../ManagedChatPage/useInitialPrompt";
import { WorkspaceDashboard } from "./WorkspaceDashboard";
import { WorkspaceSummary } from "./WorkspaceSummary";
import { WorkspaceStateEditor, type WorkspaceEditTarget } from "./WorkspaceStateEditor";
import styles from "./BusinessProcessesPage.module.css";

export function WorkspaceRegister({
  spaceId,
  detail,
  onReload,
  projectName,
  refreshing,
}: {
  spaceId: string;
  detail: WorkspaceDetail;
  onReload: () => void;
  projectName?: string;
  refreshing?: boolean;
}) {
  const { t } = useTranslation();
  const access = useSpaceAccess(spaceId, "write");
  const sourcePages = useWikiPagesQuery({ spaceId: detail.framework_source.space_id });
  const projectPages = useWikiPagesQuery({ spaceId });
  const sourcePage = sourcePages.currentData?.pages.find((page) => page.page_id === detail.framework_source.page_id);
  const [editTarget, setEditTarget] = useState<WorkspaceEditTarget>();
  const [dialog, setDialog] = useState<"edit" | "decision" | "reset" | "definition" | null>(null);
  return (
    <div className={styles.stack}>
      <WorkspaceDashboard
        spaceId={spaceId}
        detail={detail}
        onEdit={
          access.allowed
            ? (target) => {
                setEditTarget(target);
                setDialog("edit");
              }
            : undefined
        }
        onDecision={access.allowed ? () => setDialog("decision") : undefined}
        onDefinition={() => setDialog("definition")}
        onReload={onReload}
        projectName={projectName}
        refreshing={refreshing}
        assistant={<WorkspaceAssistantAction spaceId={spaceId} />}
      />
      {dialog === "definition" && (
        <Dialog
          open
          title={t("rework.workspace.contents")}
          hideConfirm
          confirmLabel=""
          onConfirm={() => {}}
          onCancel={() => setDialog(null)}
          maxWidth={900}
        >
          <div className={styles.stack}>
            {access.allowed && (
              <div className={styles.row}>
                <WorkspaceAssistantAction spaceId={spaceId} edit />
                <Button color="error" variant="text" size="small" onClick={() => setDialog("reset")}>
                  {t("rework.workspace.reset")}
                </Button>
              </div>
            )}
            <p>{t("rework.workspace.snapshot", { revision: detail.revision })}</p>
            {sourcePage && (
              <Link className={styles.link} to={`/team/${detail.framework_source.space_id}/wiki/${sourcePage.slug}`}>
                {t("rework.workspace.openDefinition")}
              </Link>
            )}
            <div className={styles.row}>
              <Link className={styles.link} to={`/team/${spaceId}/resources`}>
                {t("rework.workspace.resources")}
              </Link>
              <Link className={styles.link} to={`/team/${spaceId}/wiki`}>
                {t("rework.workspace.openWiki")}
              </Link>
            </div>
            {detail.pages.map((page) => {
              const wikiPage = projectPages.currentData?.pages.find((item) => item.page_id === page.page_id);
              const title = detail.definition.workspace.pages.find((item) => item.id === page.id)?.title ?? page.id;
              return wikiPage ? (
                <Link key={page.id} className={styles.link} to={`/team/${spaceId}/wiki/${wikiPage.slug}`}>
                  {title}
                </Link>
              ) : (
                <span key={page.id}>
                  {title} · {t("rework.workspace.pageUnavailable")}
                </span>
              );
            })}
            <WorkspaceSummary definition={detail.definition} />
          </div>
        </Dialog>
      )}
      {dialog === "reset" && <WorkspaceResetDialog spaceId={spaceId} detail={detail} onClose={() => setDialog(null)} />}
      {dialog === "edit" && (
        <WorkspaceStateEditor
          target={editTarget}
          spaceId={spaceId}
          detail={detail}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            onReload();
          }}
        />
      )}
      {dialog === "decision" && (
        <WorkspaceDecisionDialog
          spaceId={spaceId}
          detail={detail}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            onReload();
          }}
        />
      )}
    </div>
  );
}

/** No configured default: ask only when more than one eligible assistant exists. */
export function WorkspaceAssistantAction({
  spaceId,
  author = false,
  edit = false,
}: {
  spaceId: string;
  author?: boolean;
  edit?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [choosing, setChoosing] = useState(false);
  const agents = useListAgentInstancesQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  const candidates =
    agents.currentData?.items.filter(
      (agent) =>
        agent.status === "enabled" &&
        agent.preparation_state !== "pending" &&
        agent.preparation_state !== "failed" &&
        agent.selected_capability_ids?.includes("business_process"),
    ) ?? [];
  const complete = !agents.isError && !!agents.currentData && !agents.currentData.next_cursor;
  const open = (id: string) => {
    setChoosing(false);
    navigate(`/team/${spaceId}/managed-chat/${id}`, {
      state: initialPromptState(
        t(
          edit
            ? "rework.workspace.editOrganizationPrompt"
            : author
              ? "rework.workspace.organizePrompt"
              : "rework.workspace.checkInPrompt",
        ),
      ),
    });
  };
  return (
    <>
      <Button
        color="primary"
        variant={author || edit ? "text" : "filled"}
        size={author || edit ? "small" : "medium"}
        disabled={agents.isLoading}
        onClick={() => {
          if (complete && candidates.length === 1) open(candidates[0].agent_instance_id);
          else if (complete && candidates.length > 1) setChoosing(true);
          else navigate(`/team/${spaceId}/agents`);
        }}
      >
        {t(
          edit
            ? "rework.workspace.editOrganization"
            : author
              ? "rework.workspace.author"
              : complete && candidates.length === 1
                ? "rework.workspace.checkIn"
                : "rework.workspace.chooseAssistant",
        )}
      </Button>
      {choosing && (
        <Dialog
          open
          title={t("rework.workspace.chooseAssistant")}
          hideConfirm
          confirmLabel=""
          onConfirm={() => {}}
          onCancel={() => setChoosing(false)}
          maxWidth={420}
        >
          <div className={styles.stack}>
            {candidates.map((agent) => (
              <Button
                key={agent.agent_instance_id}
                color="primary"
                variant="text"
                size="small"
                onClick={() => open(agent.agent_instance_id)}
              >
                {agent.display_name}
              </Button>
            ))}
          </div>
        </Dialog>
      )}
    </>
  );
}

function WorkspaceDecisionDialog({
  spaceId,
  detail,
  onClose,
  onSaved,
}: {
  spaceId: string;
  detail: WorkspaceDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [outcome, setOutcome] = useState("");
  const [comment, setComment] = useState("");
  const [contexts, setContexts] = useState<string[]>([]);
  const [evidence, setEvidence] = useState<string[]>([]);
  const [requestId] = useState(() => crypto.randomUUID());
  const [revision] = useState(detail.revision);
  const [instanceId] = useState(detail.instance_id);
  const [record, result] = useBpRecordWorkspaceDecisionMutation();
  const [error, setError] = useState("");
  const documents = [
    ...new Map(detail.state.evidence.map((item) => [`${item.document_id}:${item.sha256}`, item])).entries(),
  ];
  const save = async () => {
    setError("");
    try {
      await record({
        spaceId,
        recordWorkspaceDecision: {
          request_id: requestId,
          expected_instance_id: instanceId,
          expected_revision: revision,
          title: title.trim(),
          outcome: outcome.trim(),
          comment: comment.trim(),
          contexts,
          evidence: documents
            .filter(([key]) => evidence.includes(key))
            .map(([, item]) => ({ document_id: item.document_id, sha256: item.sha256 })),
        },
      }).unwrap();
      onSaved();
    } catch (failure) {
      setError((failure as { status?: number }).status === 409 ? t("rework.workspace.conflict") : errorText(failure));
    }
  };
  return (
    <Dialog
      open
      title={t("rework.workspace.recordDecision")}
      confirmLabel={t("rework.workspace.recordDecision")}
      onConfirm={() => void save()}
      onCancel={onClose}
      busy={result.isLoading}
      confirmDisabled={
        !title.trim() ||
        !outcome.trim() ||
        !comment.trim() ||
        revision !== detail.revision ||
        instanceId !== detail.instance_id
      }
      maxWidth={800}
    >
      <div className={styles.stack}>
        <p>{t("rework.workspace.decisionHelp")}</p>
        <TextInput
          label={t("rework.workspace.decisionTitle")}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          required
          maxLength={200}
        />
        <TextInput
          label={t("rework.workspace.outcome")}
          value={outcome}
          onChange={(event) => setOutcome(event.target.value)}
          required
          maxLength={200}
        />
        <TextArea
          label={t("rework.businessProcess.decisionComment")}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          required
          rows={4}
        />
        <h3>{t("rework.workspace.contexts")}</h3>
        {detail.definition.contexts.map((context) => (
          <div className={styles.checkbox} key={context.id}>
            <Checkbox
              aria-label={context.title}
              checked={contexts.includes(context.id)}
              onChange={(event) =>
                setContexts(
                  event.target.checked ? [...contexts, context.id] : contexts.filter((id) => id !== context.id),
                )
              }
            />
            <span>{context.title}</span>
          </div>
        ))}
        <h3>{t("rework.workspace.documents")}</h3>
        {documents.map(([key, item]) => (
          <div className={styles.checkbox} key={key}>
            <Checkbox
              aria-label={item.document_id}
              checked={evidence.includes(key)}
              onChange={(event) =>
                setEvidence(event.target.checked ? [...evidence, key] : evidence.filter((id) => id !== key))
              }
            />
            <span>
              {detail.evidence_documents.find((document) => document.id === item.document_id)?.name ?? item.document_id}{" "}
              <details>
                <summary>{t("rework.businessProcess.version")}</summary>
                {item.sha256}
              </details>
            </span>
          </div>
        ))}
        {(revision !== detail.revision || instanceId !== detail.instance_id) && (
          <p role="alert">{t("rework.workspace.conflict")}</p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

function WorkspaceResetDialog({
  spaceId,
  detail,
  onClose,
}: {
  spaceId: string;
  detail: WorkspaceDetail;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [expected] = useState({ expected_instance_id: detail.instance_id, expected_revision: detail.revision });
  const [reset, result] = useBpResetWorkspaceMutation();
  const [error, setError] = useState("");
  const stale = expected.expected_instance_id !== detail.instance_id || expected.expected_revision !== detail.revision;
  const confirm = async () => {
    setError("");
    try {
      await reset({ spaceId, resetWorkspace: expected }).unwrap();
      navigate(`/team/${spaceId}/agents`, { replace: true });
      onClose();
    } catch (failure) {
      setError((failure as { status?: number }).status === 409 ? t("rework.workspace.conflict") : errorText(failure));
    }
  };
  return (
    <Dialog
      open
      title={t("rework.workspace.reset")}
      confirmLabel={t("rework.workspace.reset")}
      confirmColor="error"
      onConfirm={() => void confirm()}
      onCancel={onClose}
      busy={result.isLoading}
      confirmDisabled={stale}
    >
      <p>{t("rework.workspace.resetHelp")}</p>
      {(error || stale) && <p role="alert">{error || t("rework.workspace.conflict")}</p>}
    </Dialog>
  );
}
