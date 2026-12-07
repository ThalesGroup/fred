// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { formatBytes } from "@shared/utils/formatBytes";
import { WikiProposalDiff } from "@rework/features/teamWiki/WikiProposalDiff";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import { formatDateTime } from "@rework/utils/formatDateTime";
import { downloadAuthed } from "../../../../utils/downloadUtils";
import {
  useAcceptWikiProposalMutation,
  useWithdrawWikiProposalMutation,
  useWikiProposalQuery,
  useWikiProposalsQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { WikiPageSummary, WikiProposal } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./WikiProposals.module.css";

interface WikiProposalsProps {
  spaceId: string;
  canEdit: boolean;
  ownerAgentInstanceId?: string;
  pages: readonly WikiPageSummary[];
  onClose: () => void;
}

/** Mounted per opening and space: neither cursor nor selection survives a space change. */
export function WikiProposals({ spaceId, canEdit, pages, onClose, ownerAgentInstanceId }: WikiProposalsProps) {
  const { t } = useTranslation();
  const { showSuccess } = useToast();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [conflicted, setConflicted] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const list = useWikiProposalsQuery(
    { spaceId, cursor: cursors[cursors.length - 1], ownerAgentInstanceId },
    { refetchOnMountOrArgChange: true },
  );
  const detail = useWikiProposalQuery(
    { spaceId, proposalId: selected ?? "" },
    { skip: !selected, refetchOnMountOrArgChange: true },
  );
  const [accept, accepting] = useAcceptWikiProposalMutation();
  const [withdraw, withdrawing] = useWithdrawWikiProposalMutation();
  const busy = accepting.isLoading || withdrawing.isLoading || downloading;
  const proposal = selected ? detail.currentData : undefined;
  const pending = proposal?.status === "pending";
  const choose = (id: string | null) => {
    setFailure(null);
    setConflicted(false);
    setSelected(id);
  };
  const decide = async (publish: boolean) => {
    if (!proposal || !pending || busy || detail.isFetching || detail.isError) return;
    setFailure(null);
    try {
      const args = { spaceId, proposalId: proposal.proposal_id };
      if (publish) await accept(args).unwrap();
      else await withdraw(args).unwrap();
      if (!mounted.current) return;
      showSuccess({
        summary: t(
          publish
            ? "rework.wiki.proposal.published"
            : canEdit
              ? "rework.wiki.proposals.refused"
              : "rework.wiki.proposals.withdrawn",
        ),
        detail: proposal.title,
      });
      choose(null);
      setCursors([]);
    } catch (error) {
      const conflict = (error as { status?: number }).status === 409;
      setConflicted(conflict);
      setFailure(conflict ? t("rework.wiki.proposal.outdated") : errorText(error));
      void detail.refetch();
    }
  };
  const download = async () => {
    if (!proposal || busy) return;
    setFailure(null);
    setDownloading(true);
    try {
      await downloadAuthed(
        `/control-plane/v1/spaces/${encodeURIComponent(spaceId)}/wiki/revisions/${encodeURIComponent(proposal.proposal_id)}/content`,
        proposal.title,
      );
    } catch {
      setFailure(t("chatbot.artifactLinks.downloadFailed", { name: proposal.title }));
    } finally {
      setDownloading(false);
    }
  };
  const metadata = (item: WikiProposal) => (
    <span className={styles.metadata}>
      {t(`rework.wiki.proposals.kind.${item.kind}`)} ·{" "}
      {list.currentData?.authors[item.author_user_id] ?? t("rework.wiki.files.unknownAuthor")}
      {item.agent_name ? ` · ${item.agent_name}` : ""} · {formatDateTime(item.created_at)}
    </span>
  );
  const target = pages.find((page) => page.slug === proposal?.slug);
  const existingParent = target?.parent_page_id
    ? pages.find((page) => page.page_id === target.parent_page_id)
    : undefined;
  const destination = target
    ? (existingParent?.title ?? t("rework.wiki.editor.root"))
    : proposal?.parent_slug
      ? (pages.find((page) => page.slug === proposal.parent_slug)?.title ?? proposal.parent_slug)
      : t("rework.wiki.editor.root");
  const query = selected ? detail : list;

  return (
    <Dialog
      open
      title={proposal?.title ?? t("rework.wiki.proposals.title")}
      maxWidth={860}
      initialFocus="dialog"
      busy={busy}
      confirmLabel={t("rework.wiki.proposals.publish")}
      hideConfirm={!canEdit || !pending}
      confirmDisabled={detail.isFetching || detail.isError || proposal?.outdated || conflicted}
      onConfirm={() => void decide(true)}
      cancelLabel={t("rework.wiki.proposal.close")}
      onCancel={onClose}
      footerStart={
        pending && (
          <Button
            color="error"
            variant="text"
            size="small"
            disabled={busy || detail.isFetching || detail.isError}
            onClick={() => void decide(false)}
          >
            {t(canEdit ? "rework.wiki.proposals.refuse" : "rework.wiki.proposals.withdraw")}
          </Button>
        )
      }
    >
      <div className={styles.content}>
        {selected && (
          <Button color="primary" variant="text" size="small" disabled={busy} onClick={() => choose(null)}>
            {t("rework.wiki.proposals.back")}
          </Button>
        )}
        {failure && <p role="alert">{failure}</p>}
        {query.isFetching && <Spinner size={20} />}
        {query.isError ? (
          <div role="alert">
            <p>{t("rework.wiki.proposals.loadError")}</p>
            <Button
              color="primary"
              variant="text"
              size="small"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : selected ? (
          proposal && (
            <>
              {metadata(proposal)}
              {!ownerAgentInstanceId && (
                <p className={styles.metadata}>{t("rework.wiki.proposals.destination", { destination })}</p>
              )}
              {proposal.organizes_project && <p>{t("rework.workspace.confirmProject")}</p>}
              {proposal.outdated && <p role="alert">{t("rework.wiki.proposal.outdated")}</p>}
              {!pending && <p role="status">{t("rework.wiki.proposals.noLongerPending")}</p>}
              {proposal.kind === "file" ? (
                <>
                  <p className={styles.metadata}>
                    {proposal.mime}
                    {proposal.size != null ? ` · ${formatBytes(proposal.size)}` : ""}
                  </p>
                  <Button
                    color="primary"
                    variant="outlined"
                    size="small"
                    disabled={busy}
                    onClick={() => void download()}
                  >
                    {t("documentLibrary.download")}
                  </Button>
                </>
              ) : (
                <WikiProposalDiff before={proposal.current_content_md} after={proposal.content_md} />
              )}
            </>
          )
        ) : (
          <>
            <p className={styles.metadata}>
              {t(canEdit ? "rework.wiki.proposals.editorHint" : "rework.wiki.proposals.memberHint")}
            </p>
            {list.currentData?.proposals.length === 0 && <p>{t("rework.wiki.proposals.empty")}</p>}
            <ul className={styles.list}>
              {list.currentData?.proposals.map((item) => (
                <li key={item.proposal_id} className={styles.entry}>
                  <Button
                    color="primary"
                    variant="text"
                    size="small"
                    className={styles.title}
                    onClick={() => choose(item.proposal_id)}
                  >
                    {item.title}
                  </Button>
                  {metadata(item)}
                </li>
              ))}
            </ul>
          </>
        )}
        {!selected && (
          <div className={styles.pagination}>
            {cursors.length > 0 && (
              <Button
                color="primary"
                variant="text"
                size="small"
                disabled={list.isFetching}
                onClick={() => setCursors((previous) => previous.slice(0, -1))}
              >
                {t("rework.wiki.proposals.previous")}
              </Button>
            )}
            {list.currentData?.next_cursor && (
              <Button
                color="primary"
                variant="text"
                size="small"
                disabled={list.isFetching || list.isError}
                onClick={() => setCursors((previous) => [...previous, list.currentData!.next_cursor!])}
              >
                {t("rework.wiki.proposals.next")}
              </Button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
