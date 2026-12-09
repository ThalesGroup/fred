// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import IconButton from "@shared/atoms/IconButton/IconButton";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import UserAvatar from "@shared/atoms/UserAvatar/UserAvatar";
import { MaterialIcon } from "@shared/atoms/Icon/Icon";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import { BetaBadge } from "@shared/atoms/BetaBadge/BetaBadge";
import KpiStatCard from "@shared/molecules/KpiStatCard/KpiStatCard";
import SelectableCard from "@shared/molecules/SelectableCard/SelectableCard";
import DataTable from "@shared/molecules/DataTable/LocalizedDataTable";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { KeyCloakService } from "../../../../security/KeycloakService";
import { useSpaceMembersQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { WorkspaceDetail, WorkspaceEvidenceStatus } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { WorkspaceEditTarget } from "./WorkspaceStateEditor";
import { WorkspaceStateView } from "./WorkspaceStateView";
import styles from "./BusinessProcessesPage.module.css";

/** Local filtering only: viewing a context never advances the shared process. */
export function workspaceDashboard(detail: WorkspaceDetail, context: string) {
  const { definition, state } = detail;
  const evidence = state.evidence.filter((item) => !context || item.context_id === context);
  const available = (item: (typeof evidence)[number]) =>
    detail.evidence_documents.some((document) => document.id === item.document_id && document.version === item.sha256);
  const uses = definition.documents.flatMap((category) =>
    category.uses
      .filter((use) => !context || use.context === context)
      .map((use) => ({
        key: `${category.id}:${use.context}`,
        category,
        use,
        evidence: evidence.filter((item) => item.category_id === category.id && item.context_id === use.context),
      })),
  );
  const expected = uses.filter(({ use }) => use.expectation === "expected");
  const questions = definition.questions.filter((q) => !context || !q.contexts.length || q.contexts.includes(context));
  const openQuestions = questions.filter(
    (q) => state.questions.find((a) => a.question_id === q.id)?.status !== "resolved",
  );
  const decisions = detail.decisions
    .filter((d) => !context || !d.contexts.length || d.contexts.includes(context))
    .sort((a, b) => b.decided_at.localeCompare(a.decided_at) || b.id.localeCompare(a.id));
  return {
    uses,
    questions,
    openQuestions,
    decisions,
    available,
    expected: expected.length,
    linked: expected.filter((row) => row.evidence.some(available)).length,
    toReview: evidence.filter((item) => item.status === "to_review" || !available(item)).length,
  };
}

const tones = { present: "info", to_review: "warning", validated: "success", not_applicable: "neutral" } as const;
const tabs = ["overview", "evidence", "questions", "decisions", "case"] as const;

export function WorkspaceDashboard({
  spaceId,
  detail,
  onEdit,
  onDecision,
  onDefinition,
  onReload,
  assistant,
  projectName,
  refreshing = false,
}: {
  spaceId: string;
  detail: WorkspaceDetail;
  onEdit?: (target?: WorkspaceEditTarget) => void;
  onDecision?: () => void;
  onDefinition: () => void;
  onReload: () => void;
  assistant: ReactNode;
  projectName?: string;
  refreshing?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const { definition, state } = detail;
  const [selectedContext, setContext] = useState<string | null>(null);
  const [tab, setTab] = useState(0);
  const [allActions, setAllActions] = useState(false);
  const [inspection, setInspection] = useState<{ view: "evidence"; categoryId: string; contextId: string } | null>(
    null,
  );
  const context =
    selectedContext !== null && (!selectedContext || definition.contexts.some((c) => c.id === selectedContext))
      ? selectedContext
      : (state.contexts.find((id) => definition.contexts.some((c) => c.id === id)) ?? "");
  const model = workspaceDashboard(detail, context);
  const self = KeyCloakService.GetUserId();
  const members = useSpaceMembersQuery({ id: spaceId }, { skip: !state.roles.length && !detail.decisions.length });
  const contextTitle = (id: string) => definition.contexts.find((c) => c.id === id)?.title ?? id;
  const memberName = (id: string) => {
    const user = members.currentData?.items.find((member) => member.user.id === id)?.user;
    return user ? [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || id : id;
  };
  const roles = state.roles
    .filter((r) => r.user_id === self)
    .map((r) => definition.roles.find((d) => d.id === r.role_id)?.title ?? r.role_id);
  const scoped: WorkspaceDetail = {
    ...detail,
    decisions: model.decisions,
    definition: { ...definition, questions: model.questions },
  };
  const actions: { key: string; title: string; hint: string; label?: string; target: WorkspaceEditTarget }[] = [
    ...(!state.contexts.length || !roles.length
      ? [
          {
            key: "setup",
            title: t("rework.workspace.dashboard.setup"),
            hint: t("rework.workspace.dashboard.setupHint"),
            target: { view: "case" as const },
          },
        ]
      : []),
    ...model.uses
      .filter(
        (row) =>
          row.evidence.some((e) => e.status === "to_review" || !model.available(e)) ||
          (row.use.expectation === "expected" && !row.evidence.length),
      )
      .map((row) => ({
        key: row.key,
        title: row.category.title,
        hint: `${contextTitle(row.use.context)} · ${t(`rework.workspace.dashboard.${row.evidence.length ? "review" : "unlinked"}`)}`,
        label: row.evidence.length ? "examine" : "link",
        target: { view: "evidence" as const, categoryId: row.category.id, contextId: row.use.context },
      })),
    ...model.openQuestions.map((q) => ({
      key: q.id,
      title: q.text,
      hint: t("rework.workspace.questionStatuses.open"),
      target: { view: "questions" as const, questionId: q.id },
    })),
  ];
  const status = (value: WorkspaceEvidenceStatus) => (
    <StatusBadge label={t(`rework.workspace.evidenceStatuses.${value}`)} tone={tones[value]} />
  );
  const latest = model.decisions[0];
  return (
    <div className={styles.dashboard}>
      <PageHeader
        title={definition.title}
        titleAction={<BetaBadge />}
        breadcrumb={[projectName, t("rework.businessProcess.method")].filter(Boolean).join(" / ")}
        actions={
          <div className={styles.row}>
            <IconButton
              variant="icon"
              size="small"
              icon={{ type: "refresh", category: "outlined" }}
              title={t("rework.businessProcess.reload")}
              loading={refreshing}
              onClick={onReload}
            />
            <IconButton
              variant="icon"
              size="small"
              icon={{ type: "info", category: "outlined" }}
              title={t("rework.workspace.contents")}
              onClick={onDefinition}
            />
          </div>
        }
      />
      <dl className={styles.overview}>
        <div>
          <dt>{t("rework.workspace.currentContext")}</dt>
          <dd>{state.contexts.map(contextTitle).join(", ") || t("rework.workspace.toConfirm")}</dd>
        </div>
        <div>
          <dt>{t("rework.workspace.myRole")}</dt>
          <dd>{roles.join(", ") || t("rework.workspace.unassigned")}</dd>
        </div>
        <div>
          <dt>{t("rework.businessProcess.version")}</dt>
          <dd>
            {definition.version} · {t("rework.businessProcess.revision", { revision: detail.revision })}
          </dd>
        </div>
      </dl>
      <div className={styles.row}>
        {assistant}
        {onEdit && (
          <Button
            color="primary"
            variant="text"
            size="small"
            icon={{ type: "tune", category: "outlined" }}
            onClick={() => onEdit({ view: "case" })}
          >
            {t("rework.workspace.editState")}
          </Button>
        )}
      </div>
      {detail.issues.length > 0 && (
        <div role="status" className={styles.stack}>
          {detail.issues.map((issue, index) => (
            <p key={index} className={styles.hint}>
              {issue.message}
            </p>
          ))}
        </div>
      )}
      <section className={styles.stack} aria-label={t("rework.workspace.dashboard.contextFilter")}>
        <div className={styles.dashboardHeading}>
          <h3>{t("rework.workspace.dashboard.contextFilter")}</h3>
          <Button
            color="primary"
            variant="text"
            size="small"
            aria-pressed={!context}
            onClick={() => {
              setContext("");
              setAllActions(false);
            }}
          >
            {t("rework.workspace.dashboard.allContexts")}
          </Button>
        </div>
        <div className={styles.contextCards}>
          {definition.contexts.map((c) => (
            <SelectableCard
              key={c.id}
              title={c.title}
              description={t(`rework.workspace.dashboard.${state.contexts.includes(c.id) ? "active" : "consult"}`)}
              selected={context === c.id}
              onSelect={() => {
                setContext(c.id);
                setAllActions(false);
              }}
            />
          ))}
        </div>
      </section>
      <div className={styles.kpis}>
        <KpiStatCard
          label={t("rework.workspace.dashboard.linked")}
          value={model.linked}
          caption={t("rework.workspace.dashboard.expectedUses", { count: model.expected })}
          hint={t("rework.workspace.dashboard.linkedHint")}
          isLoading={false}
          isError={false}
        />
        <KpiStatCard
          label={t("rework.workspace.dashboard.review")}
          value={model.toReview}
          caption={t("rework.workspace.dashboard.evidenceUses")}
          isLoading={false}
          isError={false}
        />
        <KpiStatCard
          label={t("rework.workspace.dashboard.openQuestions")}
          value={model.openQuestions.length}
          isLoading={false}
          isError={false}
        />
      </div>
      <div className={styles.tabStrip}>
        <ButtonGroup
          variant="tabs"
          size="small"
          color="primary"
          aria-label={t("rework.workspace.title")}
          selectedIndex={tab}
          onSelectedIndexChange={setTab}
          items={tabs.map((view) => ({
            label: t(view === "overview" ? "rework.workspace.dashboard.overview" : `rework.workspace.views.${view}`),
            id: `${id}-${view}`,
            "aria-controls": `${id}-panel`,
          }))}
        />
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tabs[tab]}`}>
        {tab === 0 && (
          <div className={styles.dashboardColumns}>
            <section className={styles.stack}>
              <div className={styles.dashboardHeading}>
                <h3>{t("rework.workspace.dashboard.attention")}</h3>
                <span className={styles.hint}>{actions.length}</span>
              </div>
              {(allActions ? actions : actions.slice(0, 3)).map((action) => (
                <div key={action.key} className={styles.actionRow}>
                  <MaterialIcon
                    type={
                      action.target.view === "questions"
                        ? "help"
                        : action.target.view === "case"
                          ? "tune"
                          : "description"
                    }
                  />
                  <div className={styles.stack}>
                    <strong>{action.title}</strong>
                    <span className={styles.hint}>{action.hint}</span>
                  </div>
                  <Button
                    color="primary"
                    variant="text"
                    size="small"
                    onClick={() => (onEdit ? onEdit(action.target) : setTab(tabs.indexOf(action.target.view)))}
                  >
                    {t(
                      `rework.workspace.dashboard.${onEdit ? (action.target.view === "questions" ? "answer" : action.target.view === "case" ? "configure" : (action.label ?? "examine")) : "consult"}`,
                    )}
                  </Button>
                </div>
              ))}
              {!actions.length && <p className={styles.hint}>{t("rework.workspace.dashboard.noAttention")}</p>}
              {actions.length > 3 && (
                <Button color="primary" variant="text" size="small" onClick={() => setAllActions(!allActions)}>
                  {t(`rework.workspace.dashboard.${allActions ? "less" : "more"}`, { count: actions.length })}
                </Button>
              )}
            </section>
            <aside className={styles.stack}>
              <section className={styles.stack}>
                <h3>{t("rework.workspace.dashboard.recentDecision")}</h3>
                {latest ? (
                  <div className={styles.decisionSummary}>
                    <strong>{latest.title}</strong>
                    <StatusBadge tone="neutral" label={latest.outcome} />
                    <span className={styles.hint}>
                      {memberName(latest.actor_user_id)} · {new Date(latest.decided_at).toLocaleString(i18n.language)}
                    </span>
                    <Button color="primary" variant="text" size="small" onClick={() => setTab(3)}>
                      {t("rework.workspace.dashboard.consult")}
                    </Button>
                  </div>
                ) : (
                  <p className={styles.hint}>{t("rework.workspace.noDecisions")}</p>
                )}
              </section>
              <section className={styles.stack}>
                <h3>{t("rework.workspace.roles")}</h3>
                <ul className={styles.memberList}>
                  {definition.roles.map((role) => {
                    const userId = state.roles.find((r) => r.role_id === role.id)?.user_id;
                    return (
                      <li className={styles.memberRow} key={role.id}>
                        <div className={styles.memberName}>
                          {userId ? (
                            <>
                              <UserAvatar name={memberName(userId)} size="small" />
                              <strong>{memberName(userId)}</strong>
                            </>
                          ) : (
                            <span className={styles.hint}>{t("rework.workspace.unassigned")}</span>
                          )}
                        </div>
                        <span className={styles.memberRole}>{role.title}</span>
                      </li>
                    );
                  })}
                </ul>
                {members.isError && <p role="alert">{t("rework.businessProcess.membersError")}</p>}
              </section>
            </aside>
          </div>
        )}
        {tab === 1 && (
          <div className={styles.tableArea}>
            <DataTable
              size="small"
              rowKey={(row) => row.key}
              data={model.uses}
              columns={[
                {
                  label: t("rework.workspace.documents"),
                  size: "2fr",
                  cellRenderer: (row) => (
                    <div className={styles.stack}>
                      <strong>{row.category.title}</strong>
                      <span className={styles.hint}>
                        {contextTitle(row.use.context)} · {t(`rework.workspace.expectations.${row.use.expectation}`)}
                      </span>
                    </div>
                  ),
                },
                {
                  label: t("rework.businessProcess.status"),
                  size: "2fr",
                  cellRenderer: (row) => (
                    <div className={styles.row}>
                      {row.evidence.length ? (
                        [
                          ...new Set(
                            row.evidence.map((e) => (model.available(e) ? e.status : ("unavailable" as const))),
                          ),
                        ].map((s) => (
                          <span key={s}>
                            {s === "unavailable" ? (
                              <StatusBadge tone="warning" label={t("rework.workspace.dashboard.unavailable")} />
                            ) : (
                              status(s)
                            )}
                          </span>
                        ))
                      ) : (
                        <StatusBadge tone="neutral" label={t("rework.workspace.dashboard.unlinked")} />
                      )}
                    </div>
                  ),
                },
                {
                  label: t("rework.workspace.dashboard.actions"),
                  size: "8rem",
                  cellRenderer: (row) => (
                    <Button
                      color="primary"
                      variant="text"
                      size="small"
                      onClick={() =>
                        setInspection({ view: "evidence", categoryId: row.category.id, contextId: row.use.context })
                      }
                    >
                      {t("rework.workspace.dashboard.consult")}
                    </Button>
                  ),
                },
              ]}
            />
            {!model.uses.length && <p className={styles.hint}>{t("rework.workspace.dashboard.noEvidenceUses")}</p>}
          </div>
        )}
        {tab === 2 && (
          <div className={styles.stack}>
            {model.questions.map((q) => {
              const answer = state.questions.find((a) => a.question_id === q.id);
              return (
                <div className={styles.actionRow} key={q.id}>
                  <StatusBadge
                    tone={answer?.status === "resolved" ? "success" : "neutral"}
                    label={t(`rework.workspace.questionStatuses.${answer?.status ?? "open"}`)}
                  />
                  <div className={styles.stack}>
                    <strong>{q.text}</strong>
                    {answer?.answer && <p className={styles.text}>{answer.answer}</p>}
                  </div>
                  {onEdit && (
                    <Button
                      color="primary"
                      variant="text"
                      size="small"
                      onClick={() => onEdit({ view: "questions", questionId: q.id })}
                    >
                      {t("rework.workspace.dashboard.answer")}
                    </Button>
                  )}
                </div>
              );
            })}
            {!model.questions.length && <p className={styles.hint}>{t("rework.workspace.dashboard.noQuestions")}</p>}
          </div>
        )}
        {tab === 3 && (
          <div className={styles.stack}>
            {onDecision && (
              <Button color="primary" variant="outlined" size="small" onClick={onDecision}>
                {t("rework.workspace.recordDecision")}
              </Button>
            )}
            <WorkspaceStateView spaceId={spaceId} detail={scoped} view="decisions" />
          </div>
        )}
        {tab === 4 && (
          <div className={styles.stack}>
            {onEdit && (
              <Button color="primary" variant="text" size="small" onClick={() => onEdit({ view: "case" })}>
                {t("rework.workspace.editState")}
              </Button>
            )}
            <WorkspaceStateView spaceId={spaceId} detail={detail} view="case" />
          </div>
        )}
      </div>
      {inspection && (
        <Dialog
          open
          title={
            definition.documents.find((d) => d.id === inspection.categoryId)?.title ?? t("rework.workspace.documents")
          }
          hideConfirm
          confirmLabel=""
          onConfirm={() => {}}
          onCancel={() => setInspection(null)}
          maxWidth={800}
        >
          <div className={styles.stack}>
            <WorkspaceStateView
              spaceId={spaceId}
              view={inspection.view}
              detail={{
                ...detail,
                definition: {
                  ...definition,
                  documents: definition.documents
                    .filter((d) => d.id === inspection.categoryId)
                    .map((d) => ({ ...d, uses: d.uses.filter((u) => u.context === inspection.contextId) })),
                },
                state: {
                  ...state,
                  evidence: state.evidence.filter(
                    (e) => e.category_id === inspection.categoryId && e.context_id === inspection.contextId,
                  ),
                },
              }}
            />
            {onEdit && (
              <Button
                color="primary"
                variant="outlined"
                size="small"
                onClick={() => {
                  onEdit({ view: "evidence", categoryId: inspection.categoryId, contextId: inspection.contextId });
                  setInspection(null);
                }}
              >
                {t("rework.workspace.dashboard.updateEvidence")}
              </Button>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
