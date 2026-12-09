// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import { useTranslation } from "react-i18next";
import type { WorkspaceDetail, WorkspaceView } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { useSpaceMembersQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import styles from "./BusinessProcessesPage.module.css";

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
              .map((item) => (
                <div
                  key={`${item.document_id}:${item.sha256}:${item.category_id}:${item.context_id}`}
                  className={styles.text}
                >
                  {evidenceTitle(item.document_id)} · {contextTitle(item.context_id)} ·{" "}
                  {t(`rework.workspace.evidenceStatuses.${item.status}`)}
                  {!detail.evidence_documents.some((d) => d.id === item.document_id && d.version === item.sha256) && (
                    <StatusBadge tone="warning" label={t("rework.workspace.dashboard.historical")} />
                  )}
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
          <p>{decision.contexts.map((id) => decision.context_titles[id] ?? id).join(", ")}</p>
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
