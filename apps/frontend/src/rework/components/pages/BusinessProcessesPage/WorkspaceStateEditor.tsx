// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import TextInput from "@shared/atoms/TextInput/TextInput";
import TextArea from "@shared/atoms/TextArea/TextArea";
import Select from "@shared/molecules/Select/Select";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { DocumentLibraryScopePicker } from "@shared/molecules/DocumentLibraryScopePicker/DocumentLibraryScopePicker";
import type { DocumentLibrarySelection } from "@shared/molecules/DocumentLibraryScopePicker/documentLibrarySelection";
import {
  useBpUpdateWorkspaceMutation,
  type WorkspaceDetail,
  type WorkspaceState,
  type Document,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { useSpaceMembersQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import styles from "./BusinessProcessesPage.module.css";

export type WorkspaceEditTarget =
  | { view: "case" }
  | { view: "evidence"; categoryId: string; contextId: string }
  | { view: "questions"; questionId: string };

export function WorkspaceStateEditor({
  spaceId,
  detail,
  onClose,
  onSaved,
  target,
}: {
  spaceId: string;
  detail: WorkspaceDetail;
  onClose: () => void;
  onSaved: () => void;
  target?: WorkspaceEditTarget;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<WorkspaceState>(detail.state);
  const [revision] = useState(detail.revision);
  const [instanceId] = useState(detail.instance_id);
  const [saveState, result] = useBpUpdateWorkspaceMutation();
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const members = useSpaceMembersQuery({ id: spaceId, search }, { skip: !!target && target.view !== "case" });
  const [category, setCategory] = useState(target?.view === "evidence" ? target.categoryId : "");
  const [context, setContext] = useState(target?.view === "evidence" ? target.contextId : "");
  const [selection, setSelection] = useState<DocumentLibrarySelection>({ folderIds: [], documentIds: [] });
  const [documents, setDocuments] = useState<Record<string, Document>>({});
  const chosen = selection.documentIds.flatMap((id) => (documents[id] ? [documents[id]] : []));
  const categoryDefinition = detail.definition.documents.find((item) => item.id === category);
  const save = async () => {
    setError("");
    try {
      await saveState({
        spaceId,
        updateWorkspace: { expected_instance_id: instanceId, expected_revision: revision, state },
      }).unwrap();
      onSaved();
    } catch (failure) {
      setError((failure as { status?: number }).status === 409 ? t("rework.workspace.conflict") : errorText(failure));
    }
  };
  const changeEvidence = (index: number, patch: Partial<WorkspaceState["evidence"][number]>) =>
    setState({
      ...state,
      evidence: state.evidence.map((item, position) => (position === index ? { ...item, ...patch } : item)),
    });
  return (
    <Dialog
      open
      title={t(
        target?.view === "evidence"
          ? "rework.workspace.dashboard.updateEvidence"
          : target?.view === "questions"
            ? "rework.workspace.dashboard.answer"
            : "rework.workspace.editState",
      )}
      confirmLabel={t("rework.workspace.save")}
      onConfirm={() => void save()}
      onCancel={onClose}
      busy={result.isLoading}
      confirmDisabled={revision !== detail.revision || instanceId !== detail.instance_id}
      maxWidth={900}
    >
      <div className={styles.stack}>
        <p>{t("rework.workspace.editHelp")}</p>
        {(!target || target.view === "case") && (
          <>
            <h3>{t("rework.workspace.contexts")}</h3>
            {detail.definition.contexts.map((item) => (
              <div className={styles.checkbox} key={item.id}>
                <Checkbox
                  disabled={result.isLoading}
                  aria-label={item.title}
                  checked={state.contexts.includes(item.id)}
                  onChange={(event) =>
                    setState({
                      ...state,
                      contexts: event.target.checked
                        ? [...state.contexts, item.id]
                        : state.contexts.filter((id) => id !== item.id),
                    })
                  }
                />
                <span>{item.title}</span>
              </div>
            ))}
            <h3>{t("rework.workspace.fields")}</h3>
            {detail.definition.case_fields.map((field) => {
              const answer = state.fields.find((item) => item.field_id === field.id);
              const change = (value: string) =>
                setState({
                  ...state,
                  fields: [
                    ...state.fields.filter((item) => item.field_id !== field.id),
                    ...(value ? [{ field_id: field.id, value, status: "adopted" as const }] : []),
                  ],
                });
              return (
                <div key={field.id} className={styles.stack}>
                  <p>{field.prompt}</p>
                  {field.options.length ? (
                    <Select
                      disabled={result.isLoading}
                      size="medium"
                      label={field.title}
                      value={answer?.value ?? ""}
                      onChange={change}
                      options={[
                        { key: "", value: "", label: t("rework.workspace.unset") },
                        ...field.options.map((value) => ({ key: value, value, label: value })),
                      ]}
                    />
                  ) : (
                    <TextInput
                      disabled={result.isLoading}
                      label={field.title}
                      value={answer?.value ?? ""}
                      onChange={(event) => change(event.target.value)}
                    />
                  )}
                  {answer?.status === "proposed" && (
                    <Button
                      disabled={result.isLoading}
                      color="primary"
                      variant="text"
                      size="small"
                      onClick={() => change(answer.value)}
                    >
                      {t("rework.workspace.adoptAnswer")}
                    </Button>
                  )}
                </div>
              );
            })}
            <h3>{t("rework.workspace.roles")}</h3>
            <p>{t("rework.workspace.roleHelp")}</p>
            {detail.definition.roles.length > 0 && (
              <TextInput
                disabled={result.isLoading}
                label={t("rework.businessProcess.searchReviewer")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            )}
            {detail.definition.roles.map((role) => {
              const userId = state.roles.find((item) => item.role_id === role.id)?.user_id ?? "";
              const options = (members.currentData?.items ?? []).map(({ user }) => ({
                key: user.id,
                value: user.id,
                label: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || user.id,
              }));
              if (userId && !options.some((item) => item.value === userId))
                options.push({ key: userId, value: userId, label: userId });
              return (
                <div className={styles.stack} key={role.id}>
                  <Select
                    disabled={result.isLoading}
                    size="medium"
                    label={role.title}
                    value={userId}
                    onChange={(value) =>
                      setState({
                        ...state,
                        roles: [
                          ...state.roles.filter((item) => item.role_id !== role.id),
                          ...(value ? [{ role_id: role.id, user_id: value }] : []),
                        ],
                      })
                    }
                    options={[{ key: "", value: "", label: t("rework.workspace.unset") }, ...options]}
                  />
                </div>
              );
            })}
            {members.isError && <p role="alert">{t("rework.businessProcess.membersError")}</p>}
            {members.currentData?.next_cursor && <p>{t("rework.businessProcess.refineReviewer")}</p>}
          </>
        )}
        {(!target || target.view === "evidence") && (
          <>
            <h3>{t("rework.workspace.documents")}</h3>
            <p>{t("rework.workspace.evidenceHelp")}</p>
            {state.evidence.map(
              (item, index) =>
                (!target ||
                  target.view !== "evidence" ||
                  (item.category_id === target.categoryId && item.context_id === target.contextId)) && (
                  <div
                    className={styles.stack}
                    key={`${item.document_id}:${item.sha256}:${item.category_id}:${item.context_id}`}
                  >
                    <strong>
                      {documents[item.document_id]?.name ??
                        detail.evidence_documents.find((document) => document.id === item.document_id)?.name ??
                        t("rework.businessProcess.unavailableEvidence", { id: item.document_id })}
                    </strong>
                    <p className={styles.text}>
                      {detail.definition.documents.find((category) => category.id === item.category_id)?.title} ·{" "}
                      {detail.definition.contexts.find((context) => context.id === item.context_id)?.title}
                    </p>
                    <details>
                      <summary>{t("rework.businessProcess.version")}</summary>
                      <p className={styles.text}>{item.sha256}</p>
                    </details>
                    <Select
                      disabled={result.isLoading}
                      size="medium"
                      label={t("rework.businessProcess.status")}
                      value={item.status}
                      onChange={(status) => changeEvidence(index, { status: status as typeof item.status })}
                      options={(["present", "to_review", "validated", "not_applicable"] as const).map((value) => ({
                        key: value,
                        value,
                        label: t(`rework.workspace.evidenceStatuses.${value}`),
                      }))}
                    />
                    <TextArea
                      disabled={result.isLoading}
                      label={t("rework.businessProcess.explanation")}
                      value={item.note}
                      onChange={(event) => changeEvidence(index, { note: event.target.value })}
                      rows={2}
                    />
                    <Button
                      color="primary"
                      variant="text"
                      size="small"
                      disabled={result.isLoading}
                      onClick={() =>
                        setState({ ...state, evidence: state.evidence.filter((_, position) => position !== index) })
                      }
                    >
                      {t("rework.businessProcess.remove")}
                    </Button>
                  </div>
                ),
            )}
            <details open={target?.view === "evidence" ? true : undefined}>
              <summary>{t("rework.businessProcess.addEvidence")}</summary>
              <div className={styles.stack}>
                <Select
                  disabled={result.isLoading}
                  size="medium"
                  label={t("rework.businessProcess.category")}
                  value={category}
                  onChange={(value) => {
                    setCategory(value);
                    setContext("");
                  }}
                  options={detail.definition.documents.map((item) => ({
                    key: item.id,
                    value: item.id,
                    label: item.title,
                  }))}
                />
                <Select
                  disabled={result.isLoading}
                  size="medium"
                  label={t("rework.workspace.context")}
                  value={context}
                  onChange={setContext}
                  options={(categoryDefinition?.uses ?? []).map((use) => ({
                    key: use.context,
                    value: use.context,
                    label: detail.definition.contexts.find((item) => item.id === use.context)?.title ?? use.context,
                  }))}
                />
                <div className={styles.picker}>
                  <DocumentLibraryScopePicker
                    disabled={result.isLoading}
                    spaceId={spaceId}
                    value={selection}
                    disableLibrarySelection
                    onChange={setSelection}
                    onDocumentMetadata={(resolved) =>
                      setDocuments((current) => ({
                        ...current,
                        ...Object.fromEntries(resolved.map((item) => [item.id, item])),
                      }))
                    }
                  />
                </div>
                <Button
                  color="primary"
                  variant="outlined"
                  size="small"
                  disabled={
                    result.isLoading ||
                    !category ||
                    !context ||
                    chosen.length === 0 ||
                    chosen.length !== selection.documentIds.length
                  }
                  onClick={() => {
                    setState({
                      ...state,
                      evidence: [
                        ...state.evidence,
                        ...chosen
                          .filter(
                            (document) =>
                              !state.evidence.some(
                                (item) =>
                                  item.document_id === document.id &&
                                  item.sha256 === document.sha256 &&
                                  item.category_id === category &&
                                  item.context_id === context,
                              ),
                          )
                          .map((document) => ({
                            document_id: document.id,
                            sha256: document.sha256,
                            category_id: category,
                            context_id: context,
                            status: "present" as const,
                            note: "",
                          })),
                      ],
                    });
                    setSelection({ folderIds: [], documentIds: [] });
                  }}
                >
                  {t("rework.businessProcess.adoptEvidence")}
                </Button>
              </div>
            </details>
          </>
        )}
        {(!target || target.view === "questions") && (
          <>
            <h3>{t("rework.workspace.views.questions")}</h3>
            {detail.definition.questions
              .filter((q) => !target || target.view !== "questions" || q.id === target.questionId)
              .map((question) => {
                const answer = state.questions.find((item) => item.question_id === question.id) ?? {
                  question_id: question.id,
                  answer: "",
                  status: "open" as const,
                };
                const change = (patch: Partial<typeof answer>) =>
                  setState({
                    ...state,
                    questions: [
                      ...state.questions.filter((item) => item.question_id !== question.id),
                      { ...answer, ...patch },
                    ],
                  });
                return (
                  <div className={styles.stack} key={question.id}>
                    <p>
                      {question.contexts.length
                        ? question.contexts
                            .map((id) => detail.definition.contexts.find((context) => context.id === id)?.title ?? id)
                            .join(", ")
                        : t("rework.workspace.generalScope")}
                    </p>
                    <TextArea
                      disabled={result.isLoading}
                      label={question.text}
                      value={answer.answer}
                      onChange={(event) => change({ answer: event.target.value })}
                      rows={2}
                    />
                    <Select
                      disabled={result.isLoading}
                      size="medium"
                      label={t("rework.businessProcess.status")}
                      value={answer.status}
                      onChange={(status) => change({ status: status as typeof answer.status })}
                      options={(["open", "resolved"] as const).map((value) => ({
                        key: value,
                        value,
                        label: t(`rework.workspace.questionStatuses.${value}`),
                      }))}
                    />
                  </div>
                );
              })}
          </>
        )}
        {(revision !== detail.revision || instanceId !== detail.instance_id) && (
          <p role="alert">{t("rework.workspace.conflict")}</p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
