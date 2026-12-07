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
  type WorkspaceView,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { useSpaceMembersQuery, useWikiPagesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import { KeyCloakService } from "../../../../security/KeycloakService";
import { initialPromptState } from "../ManagedChatPage/useInitialPrompt";
import { WorkspaceSummary } from "./WorkspaceSummary";
import { WorkspaceStateEditor } from "./WorkspaceStateEditor";
import styles from "./BusinessProcessesPage.module.css";

export function WorkspaceRegister({
  spaceId,
  detail,
  onReload,
}: {
  spaceId: string;
  detail: WorkspaceDetail;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  const access = useSpaceAccess(spaceId, "write");
  const sourcePages = useWikiPagesQuery({ spaceId: detail.framework_source.space_id });
  const projectPages = useWikiPagesQuery({ spaceId });
  const sourcePage = sourcePages.currentData?.pages.find((page) => page.page_id === detail.framework_source.page_id);
  const [dialog, setDialog] = useState<"edit" | "decision" | "reset" | null>(null);
  const self = KeyCloakService.GetUserId();
  const contexts = detail.state.contexts.map(
    (id) => detail.definition.contexts.find((item) => item.id === id)?.title ?? id,
  );
  const roles = detail.state.roles
    .filter((item) => item.user_id === self)
    .map((item) => detail.definition.roles.find((role) => role.id === item.role_id)?.title ?? item.role_id);
  const openQuestions = detail.definition.questions.filter(
    (question) => detail.state.questions.find((answer) => answer.question_id === question.id)?.status !== "resolved",
  ).length;
  return (
    <div className={styles.stack}>
      <dl className={styles.overview}>
        <div>
          <dt>{t("rework.businessProcess.method")}</dt>
          <dd>
            {detail.definition.title} · v{detail.definition.version}
          </dd>
        </div>
        <div>
          <dt>{t("rework.workspace.currentContext")}</dt>
          <dd>{contexts.join(", ") || t("rework.workspace.toConfirm")}</dd>
        </div>
        <div>
          <dt>{t("rework.workspace.myRole")}</dt>
          <dd>{roles.join(", ") || t("rework.workspace.unassigned")}</dd>
        </div>
      </dl>
      <div className={styles.row}>
        <WorkspaceAssistantAction spaceId={spaceId} />
        {access.offered && (
          <>
            <Button
              color="primary"
              variant="outlined"
              size="small"
              disabled={!access.allowed}
              onClick={() => setDialog("edit")}
            >
              {t("rework.workspace.editState")}
            </Button>
          </>
        )}
      </div>
      {detail.issues.map((issue, index) => (
        <p role="status" key={index}>
          {issue.message}
        </p>
      ))}
      <div className={styles.row}>
        <Link className={styles.link} to={`/team/${spaceId}/resources`}>
          {t("rework.workspace.resources")}
        </Link>
        <Link className={styles.link} to={`/team/${spaceId}/wiki`}>
          {t("rework.workspace.openWiki")}
        </Link>
        <Button color="primary" variant="text" size="small" onClick={onReload}>
          {t("rework.businessProcess.reload")}
        </Button>
      </div>
      {(["case", "evidence", "questions", "decisions"] as const).map((view) => (
        <details key={view} className={styles.section}>
          <summary>
            {t(`rework.workspace.views.${view}`)}
            {view === "questions" ? ` (${openQuestions})` : view === "decisions" ? ` (${detail.decisions.length})` : ""}
          </summary>
          <WorkspaceStateView spaceId={spaceId} detail={detail} view={view} />
          {view === "decisions" && access.offered && (
            <Button
              color="primary"
              variant="outlined"
              size="small"
              disabled={!access.allowed}
              onClick={() => setDialog("decision")}
            >
              {t("rework.workspace.recordDecision")}
            </Button>
          )}
        </details>
      ))}
      <details className={styles.section}>
        <summary>{t("rework.workspace.organization")}</summary>
        <ul>
          {detail.definition.workspace.folders.map((folder) => (
            <li key={folder.id}>{folder.title}</li>
          ))}
        </ul>
        <ul>
          {detail.pages.map((page) => {
            const wikiPage = projectPages.currentData?.pages.find((item) => item.page_id === page.page_id);
            const title = detail.definition.workspace.pages.find((item) => item.id === page.id)?.title ?? page.id;
            return (
              <li key={page.id}>
                {wikiPage ? (
                  <Link className={styles.link} to={`/team/${spaceId}/wiki/${wikiPage.slug}`}>
                    {title}
                  </Link>
                ) : (
                  <span>
                    {title} · {t("rework.workspace.pageUnavailable")}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </details>
      <details className={styles.section}>
        <summary>{t("rework.workspace.contents")}</summary>
        {access.allowed && (
          <div className={styles.row}>
            <WorkspaceAssistantAction spaceId={spaceId} edit />
            <Button color="primary" variant="text" size="small" onClick={() => setDialog("reset")}>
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
        <WorkspaceSummary definition={detail.definition} />
      </details>
      {dialog === "reset" && <WorkspaceResetDialog spaceId={spaceId} detail={detail} onClose={() => setDialog(null)} />}
      {dialog === "edit" && (
        <WorkspaceStateEditor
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

/** Read-only projections always read canonical register data, never Wiki text. */
export function WorkspaceStateView({
  spaceId,
  detail,
  view,
}: {
  spaceId: string;
  detail: WorkspaceDetail;
  view: WorkspaceView;
}) {
  const { t } = useTranslation();
  const { definition, state } = detail;
  const members = useSpaceMembersQuery(
    { id: spaceId },
    { skip: (view !== "case" && view !== "decisions") || (!state.roles.length && !detail.decisions.length) },
  );
  const memberName = (id: string | undefined) => {
    if (!id) return t("rework.workspace.unset");
    const user = members.currentData?.items.find((member) => member.user.id === id)?.user;
    return user ? [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || id : id;
  };
  const contextTitle = (id: string) => definition.contexts.find((item) => item.id === id)?.title ?? id;
  const evidenceTitle = (id: string) =>
    detail.evidence_documents.find((item) => item.id === id)?.name ??
    t("rework.businessProcess.unavailableEvidence", { id });
  if (view === "case")
    return (
      <div className={styles.stack}>
        <p>
          {t("rework.workspace.contexts")}: {state.contexts.map(contextTitle).join(", ") || t("rework.workspace.unset")}
        </p>
        <dl>
          {definition.case_fields.map((field) => {
            const answer = state.fields.find((item) => item.field_id === field.id);
            return (
              <div key={field.id}>
                <dt>{field.title}</dt>
                <dd>
                  {answer
                    ? `${answer.value} · ${t(`rework.workspace.fieldStatuses.${answer.status}`)}`
                    : t("rework.workspace.unset")}
                </dd>
              </div>
            );
          })}
        </dl>
        <dl>
          {definition.roles.map((role) => (
            <div key={role.id}>
              <dt>{role.title}</dt>
              <dd>{memberName(state.roles.find((item) => item.role_id === role.id)?.user_id)}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  if (view === "evidence")
    return (
      <div className={styles.stack}>
        <p>{t("rework.workspace.evidenceHelp")}</p>
        {definition.documents.map((category) => (
          <div key={category.id} className={styles.stack}>
            <strong>{category.title}</strong>
            <p>{category.guidance}</p>
            <ul>
              {category.uses.map((use) => (
                <li key={use.context}>
                  {contextTitle(use.context)} · {t(`rework.workspace.expectations.${use.expectation}`)}
                  {use.note && ` · ${use.note}`}
                </li>
              ))}
            </ul>
            {state.evidence
              .filter((item) => item.category_id === category.id)
              .map((item, index) => (
                <div key={index} className={styles.text}>
                  {evidenceTitle(item.document_id)} · {contextTitle(item.context_id)} ·{" "}
                  {t(`rework.workspace.evidenceStatuses.${item.status}`)}
                  <p>{item.note}</p>
                  <details>
                    <summary>{t("rework.businessProcess.version")}</summary>
                    {item.sha256}
                  </details>
                </div>
              ))}
            {!state.evidence.some((item) => item.category_id === category.id) && (
              <p>{t("rework.businessProcess.noEvidence")}</p>
            )}
          </div>
        ))}
      </div>
    );
  if (view === "questions")
    return (
      <dl>
        {definition.questions.map((question) => {
          const answer = state.questions.find((item) => item.question_id === question.id);
          return (
            <div key={question.id}>
              <dt>{question.text}</dt>
              <dd>
                {question.contexts.length
                  ? question.contexts.map(contextTitle).join(", ")
                  : t("rework.workspace.generalScope")}
              </dd>
              <dd>
                {t(`rework.workspace.questionStatuses.${answer?.status ?? "open"}`)}
                {answer?.answer && ` · ${answer.answer}`}
              </dd>
            </div>
          );
        })}
      </dl>
    );
  return (
    <div className={styles.stack}>
      {!detail.decisions.length && <p>{t("rework.workspace.noDecisions")}</p>}
      {detail.decisions.map((decision) => (
        <div key={decision.id} className={styles.stack}>
          <strong>
            {decision.title} · {decision.outcome}
          </strong>
          <p>
            {t("rework.businessProcess.decidedBy", {
              person: memberName(decision.actor_user_id),
              date: new Date(decision.decided_at).toLocaleString(),
            })}{" "}
            · {t("rework.businessProcess.revision", { revision: decision.workspace_revision })}
          </p>
          <p className={styles.text}>{decision.comment}</p>
          <p>{decision.contexts.map(contextTitle).join(", ")}</p>
          <ul>
            {decision.evidence.map((item, index) => (
              <li key={index} className={styles.text}>
                {evidenceTitle(item.document_id)}
                <details>
                  <summary>{t("rework.businessProcess.version")}</summary>
                  {item.sha256}
                </details>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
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
