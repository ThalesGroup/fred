// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useState } from "react";
import { Link, useBeforeUnload, useBlocker, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import TextInput from "@shared/atoms/TextInput/TextInput";
import TextArea from "@shared/atoms/TextArea/TextArea";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import Select from "@shared/molecules/Select/Select";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import {
  useMeQuery,
  useSpaceMembersQuery,
  useWikiPageQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  useBpCaseQuery,
  useBpPreviewMutation,
  useBpUpdateReviewMutation,
  useBpStartReviewMutation,
  useBpSubmitReviewMutation,
  useBpDecideReviewMutation,
  type CaseDetail,
  type Diagnostic,
  type Review,
  type ReviewInput,
  type ProposedOutcome,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { ProcessReviewEditor } from "./ProcessReviewEditor";
import styles from "./BusinessProcessesPage.module.css";

export function ProcessCaseDetail({ spaceId, caseId }: { spaceId: string; caseId: string }) {
  const { t } = useTranslation();
  const query = useBpCaseQuery({ spaceId, caseId }, { refetchOnMountOrArgChange: true });
  const [params, setParams] = useSearchParams();
  const [generation, setGeneration] = useState(0);
  const detail = query.currentData;
  const review = detail?.reviews.find((item) => item.id === (params.get("review") ?? detail.current_review_id));
  if (query.isError && !detail)
    return (
      <div className={styles.page}>
        <Link to={`/team/${spaceId}/processes`}>{t("rework.businessProcess.back")}</Link>
        <p role="alert">{t("rework.businessProcess.loadError")}</p>
        <Button color="primary" variant="outlined" size="small" onClick={() => void query.refetch()}>
          {t("rework.businessProcess.reload")}
        </Button>
      </div>
    );
  if (!detail) return <p role="status">{t("common.loading")}</p>;
  if (!review) return <p role="alert">{t("rework.businessProcess.loadError")}</p>;
  return (
    <ReviewDetail
      key={`${review.id}:${review.revision}:${generation}`}
      spaceId={spaceId}
      detail={detail}
      review={review}
      onRefresh={async () => {
        await query.refetch().unwrap();
        setGeneration((current) => current + 1);
      }}
      onSelect={(id) => setParams(id === detail.current_review_id ? {} : { review: id })}
    />
  );
}

function ReviewDetail({
  spaceId,
  detail,
  review,
  onRefresh,
  onSelect,
}: {
  spaceId: string;
  detail: CaseDetail;
  review: Review;
  onRefresh: () => Promise<void>;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const access = useSpaceAccess(spaceId, "write");
  const me = useMeQuery();
  const methodPage = useWikiPageQuery({ spaceId: detail.method_source.space_id, pageId: detail.method_source.page_id });
  const [input, setInput] = useState<ReviewInput>(() => structuredClone(review.input));
  const [documents, setDocuments] = useState(detail.evidence_documents);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"submit" | "new" | "reload" | ProposedOutcome | null>(null);
  const [reviewer, setReviewer] = useState("");
  const [comment, setComment] = useState("");
  const [save] = useBpUpdateReviewMutation();
  const [preview] = useBpPreviewMutation();
  const [validationErrors, setValidationErrors] = useState<Diagnostic[]>([]);
  const [start] = useBpStartReviewMutation();
  const [submit] = useBpSubmitReviewMutation();
  const [decide] = useBpDecideReviewMutation();
  const current = review.id === detail.current_review_id;
  const editable = current && review.status === "preparing" && access.allowed;
  const canDecide = current && review.status === "submitted" && me.currentData?.user_id === review.reviewer_user_id;
  const blocked = review.preview.approval_blockers.length > 0 || !review.preview.input_valid;
  const readyToSubmit =
    review.preview.input_valid &&
    review.preview.stage === "human_review" &&
    !review.preview.issues.some((issue) => issue.code === "evidence_unavailable");
  const blocker = useBlocker(dirty);
  useBeforeUnload(
    useCallback(
      (event) => {
        if (dirty) event.preventDefault();
      },
      [dirty],
    ),
  );

  const run = async (action?: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (action) await action();
      await onRefresh();
      setDirty(false);
      setDialog(null);
    } catch (failure) {
      setError(
        (failure as { status?: number }).status === 409 ? t("rework.businessProcess.conflict") : errorText(failure),
      );
    } finally {
      setBusy(false);
    }
  };
  const writeArgs = { spaceId, caseId: detail.id, reviewId: review.id };
  const confirm = () => {
    if (dialog === "reload") void run();
    else if (dialog === "new")
      void run(() =>
        start({
          spaceId,
          caseId: detail.id,
          startReview: { expected_review_id: review.id, expected_revision: review.revision },
        }).unwrap(),
      );
    else if (dialog === "submit")
      void run(() =>
        submit({
          ...writeArgs,
          submitReview: { expected_revision: review.revision, reviewer_user_id: reviewer },
        }).unwrap(),
      );
    else if (dialog)
      void run(() =>
        decide({
          ...writeArgs,
          decideReview: { expected_revision: review.revision, outcome: dialog, comment },
        }).unwrap(),
      );
  };
  return (
    <div className={styles.page} data-shell-scroll="none">
      <Link className={styles.link} to={`/team/${spaceId}/processes`}>
        {t("rework.businessProcess.back")}
      </Link>
      <PageHeader
        title={detail.name}
        subtitle={t("rework.businessProcess.caseSubtitle", {
          method: detail.method.name,
          version: detail.method.version,
        })}
        actions={
          <div className={styles.row}>
            <Button
              color="primary"
              variant="text"
              size="small"
              disabled={busy || dirty}
              onClick={() => (dirty ? setDialog("reload") : void run())}
            >
              {t("rework.businessProcess.reload")}
            </Button>
            {editable && (
              <Button
                color="primary"
                variant="filled"
                size="small"
                disabled={busy || !dirty}
                onClick={() =>
                  void run(async () => {
                    const checked = await preview({
                      spaceId,
                      previewRequest: { method: detail.method, ...input },
                    }).unwrap();
                    setValidationErrors(checked.errors);
                    if (!checked.input_valid) throw new Error(t("rework.businessProcess.invalidPreparation"));
                    await save({ ...writeArgs, updateReview: { expected_revision: review.revision, input } }).unwrap();
                  })
                }
              >
                {t("rework.businessProcess.save")}
              </Button>
            )}
            {editable && (
              <Button
                color="primary"
                variant="outlined"
                size="small"
                disabled={busy || dirty || !readyToSubmit}
                disabledReason={
                  dirty
                    ? t("rework.businessProcess.saveFirst")
                    : !readyToSubmit
                      ? t("rework.businessProcess.finishPreparation")
                      : undefined
                }
                onClick={() => setDialog("submit")}
              >
                {t("rework.businessProcess.submit")}
              </Button>
            )}
            {current && access.offered && review.status !== "preparing" && (
              <Button
                color="primary"
                variant="outlined"
                size="small"
                disabled={busy || !access.allowed}
                onClick={() => setDialog("new")}
              >
                {t("rework.businessProcess.newReview")}
              </Button>
            )}
          </div>
        }
      />
      <div className={styles.fields}>
        <Select
          size="medium"
          label={t("rework.businessProcess.history")}
          value={review.id}
          onChange={onSelect}
          disabled={busy}
          options={detail.reviews.map((item) => ({
            key: item.id,
            value: item.id,
            label: `${t("rework.businessProcess.reviewNumber", { number: item.number })} · ${t(`rework.businessProcess.statuses.${item.status}`)}`,
          }))}
        />
        <div className={styles.stack}>
          <div className={styles.row}>
            <StatusBadge
              tone={review.status === "submitted" ? "info" : "neutral"}
              label={t(`rework.businessProcess.statuses.${review.status}`)}
            />
            <span className={styles.hint}>{t("rework.businessProcess.revision", { revision: review.revision })}</span>
          </div>
          <p className={styles.hint}>{t(`rework.businessProcess.stages.${review.preview.stage}`)}</p>
        </div>
      </div>
      <section className={styles.section}>
        <h2>{t("rework.businessProcess.method")}</h2>
        <p>{t("rework.businessProcess.methodFrozen")}</p>
        {methodPage.currentData && (
          <Link
            className={styles.link}
            to={`/team/${detail.method_source.space_id}/wiki/${methodPage.currentData.page.slug}`}
            target="_blank"
            rel="noreferrer"
          >
            {t("rework.businessProcess.openMethodWiki")}
          </Link>
        )}
        <p>{t("rework.businessProcess.decisionRole", { role: detail.method.decision_role })}</p>
      </section>
      {error && (
        <div role="alert" className={styles.stack}>
          <p>{error}</p>
          {validationErrors.length > 0 && (
            <ul>
              {validationErrors.map((item) => (
                <li key={`${item.code}:${item.path}`}>
                  {item.path}: {item.message}
                </li>
              ))}
            </ul>
          )}
          <Button
            color="primary"
            variant="text"
            size="small"
            disabled={busy}
            onClick={() => (dirty ? setDialog("reload") : void run())}
          >
            {t("rework.businessProcess.reload")}
          </Button>
        </div>
      )}
      {dirty && (
        <p role="status" className={styles.hint}>
          {t("rework.businessProcess.unsaved")}
        </p>
      )}
      {!dirty && (
        <section className={styles.section}>
          <h2>{t("rework.businessProcess.nextAction")}</h2>
          <p>{review.preview.next_action}</p>
          {[...review.preview.errors, ...review.preview.issues, ...review.preview.approval_blockers].length > 0 && (
            <ul>
              {[...review.preview.errors, ...review.preview.issues, ...review.preview.approval_blockers]
                .filter(
                  (item, index, list) =>
                    list.findIndex(
                      (other) => other.code === item.code && other.path === item.path && other.message === item.message,
                    ) === index,
                )
                .map((item) => (
                  <li key={`${item.code}:${item.path}:${item.message}`}>{item.message}</li>
                ))}
            </ul>
          )}
          {review.preview.warnings.length > 0 && (
            <ul>
              {review.preview.warnings.map((item) => (
                <li key={`${item.code}:${item.path}`}>{item.message}</li>
              ))}
            </ul>
          )}
        </section>
      )}
      <ProcessReviewEditor
        spaceId={spaceId}
        method={detail.method}
        input={input}
        documents={documents}
        disabled={!editable || busy}
        onChange={(next) => {
          setInput(next);
          setDirty(true);
        }}
        onDocuments={(next) =>
          setDocuments((previous) => [
            ...previous.filter((item) => !next.some((added) => added.id === item.id)),
            ...next,
          ])
        }
      />
      {review.status === "submitted" && (
        <section className={styles.section}>
          <h2>{t("rework.businessProcess.humanDecision")}</h2>
          <p>{t("rework.businessProcess.frozenReview")}</p>
          {canDecide ? (
            <div className={styles.row}>
              {(["approved", "changes_requested", "rejected"] as const).map((outcome) => (
                <Button
                  key={outcome}
                  color="primary"
                  variant={outcome === "approved" ? "filled" : "outlined"}
                  size="small"
                  disabled={busy || (outcome === "approved" && blocked)}
                  disabledReason={
                    outcome === "approved" && blocked ? t("rework.businessProcess.approvalBlocked") : undefined
                  }
                  onClick={() => setDialog(outcome)}
                >
                  {t(`rework.businessProcess.outcomes.${outcome}`)}
                </Button>
              ))}
            </div>
          ) : (
            <p>{t("rework.businessProcess.waitingReviewer", { reviewer: review.reviewer_user_id })}</p>
          )}
        </section>
      )}
      {review.decision && (
        <section className={styles.section}>
          <h2>{t("rework.businessProcess.recordedDecision")}</h2>
          <StatusBadge
            tone={review.decision.outcome === "approved" ? "success" : "warning"}
            label={t(`rework.businessProcess.outcomes.${review.decision.outcome}`)}
          />
          <p>
            {t("rework.businessProcess.decidedBy", {
              person: review.decision.actor_user_id,
              date: new Date(review.decision.decided_at).toLocaleString(),
            })}
          </p>
          <p className={styles.text}>{review.decision.comment}</p>
        </section>
      )}
      {dialog === "reload" && (
        <Dialog
          open
          title={t("rework.businessProcess.reloadTitle")}
          confirmLabel={t("rework.businessProcess.reload")}
          onConfirm={confirm}
          onCancel={() => setDialog(null)}
          busy={busy}
        >
          <p>{t("rework.businessProcess.reloadHelp")}</p>
        </Dialog>
      )}
      {dialog && dialog !== "reload" && (
        <Dialog
          open
          title={t(
            dialog === "new"
              ? "rework.businessProcess.newReview"
              : dialog === "submit"
                ? "rework.businessProcess.submit"
                : "rework.businessProcess.humanDecision",
          )}
          confirmLabel={t(
            dialog === "new"
              ? "rework.businessProcess.newReview"
              : dialog === "submit"
                ? "rework.businessProcess.submit"
                : `rework.businessProcess.outcomes.${dialog}`,
          )}
          onConfirm={confirm}
          onCancel={() => setDialog(null)}
          busy={busy}
          confirmDisabled={dialog === "submit" ? !reviewer : dialog === "new" ? false : !comment.trim()}
          maxWidth={720}
        >
          <div className={styles.stack}>
            {dialog === "new" ? (
              <p>{t("rework.businessProcess.newReviewHelp")}</p>
            ) : dialog === "submit" ? (
              <>
                <p className={styles.hint}>{t("rework.businessProcess.submitHelp")}</p>
                <ReviewerPicker spaceId={spaceId} value={reviewer} onChange={setReviewer} />
              </>
            ) : (
              <>
                <p className={styles.hint}>
                  {t("rework.businessProcess.decisionHelp", { number: review.number, revision: review.revision })}
                </p>
                <TextArea
                  label={t("rework.businessProcess.decisionComment")}
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  required
                  rows={4}
                />
              </>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        </Dialog>
      )}
      {blocker.state === "blocked" && (
        <Dialog
          open
          title={t("rework.businessProcess.unsavedTitle")}
          confirmLabel={t("rework.businessProcess.leave")}
          onConfirm={() => blocker.proceed()}
          onCancel={() => blocker.reset()}
        >
          <p>{t("rework.businessProcess.unsaved")}</p>
        </Dialog>
      )}
    </div>
  );
}

function ReviewerPicker({
  spaceId,
  value,
  onChange,
}: {
  spaceId: string;
  value: string;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const members = useSpaceMembersQuery({ id: spaceId, search }, { refetchOnMountOrArgChange: true });
  return (
    <div className={styles.stack}>
      <TextInput
        label={t("rework.businessProcess.searchReviewer")}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <Select
        size="medium"
        label={t("rework.businessProcess.reviewer")}
        value={value}
        onChange={onChange}
        options={(members.currentData?.items ?? []).map(({ user }) => ({
          key: user.id,
          value: user.id,
          label: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || user.id,
        }))}
      />
      {members.currentData?.next_cursor && <p className={styles.hint}>{t("rework.businessProcess.refineReviewer")}</p>}
      {members.isError && <p role="alert">{t("rework.businessProcess.membersError")}</p>}
    </div>
  );
}
