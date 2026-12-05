// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// The approval card's wiki half (WIKI-04): what an agent is asking to write.
//
// The gate hands us a tool name and a truncated argument preview. That preview
// holds the proposal id — short by design, which is exactly why the write is
// two steps — and the proposal itself is fetched here, with the text it would
// replace, so the person deciding sees the change rather than an id. Their
// choice submits or deletes the draft with their own token before the run
// resumes; the tool then only reads what became of it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { useParams } from "react-router-dom";
import { resolveAgentSpace } from "../../../components/pages/TeamAgentsPage/weaverAgents";
import { useMySpacesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  useSubmitWikiProposalMutation,
  useWikiProposalQuery,
  useWithdrawWikiProposalMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import { diffStat, lineDiff } from "@rework/features/teamWiki/lineDiff";
import type { CapabilityHitlRendererProps } from "../types";
import styles from "./WikiProposalReview.module.css";

/** The proposal id out of the gate's argument preview.
 *
 * The preview is the tool call's arguments rendered as text and cut at 1 200
 * characters. `wiki_submit_proposal` takes one short id, so it always
 * survives the cut — the whole reason submitting is its own call. */
function proposalIdFrom(preview: string | undefined): string | null {
  if (!preview) return null;
  const match = /"?proposal_id"?\s*[:=]\s*"?([A-Za-z0-9_-]+)"?/.exec(preview);
  return match ? match[1] : null;
}

/** Changed lines shown in the card itself; the dialog keeps the full diff. */
const MAX_INLINE_LINES = 8;

export function WikiProposalReview({ call, onDecide }: CapabilityHitlRendererProps) {
  const { t } = useTranslation();
  const { teamId } = useParams<{ teamId: string }>();
  const memberships = useMySpacesQuery();
  const spaceId = resolveAgentSpace(memberships.currentData, teamId)?.id;
  const [open, setOpen] = useState(false);
  const proposalId = proposalIdFrom(call.args_preview);

  const {
    currentData: proposal,
    isFetching,
    refetch,
  } = useWikiProposalQuery(
    { spaceId: spaceId ?? "", proposalId: proposalId ?? "" },
    { skip: !spaceId || !proposalId, refetchOnMountOrArgChange: true },
  );
  const [submit] = useSubmitWikiProposalMutation();
  const [withdraw] = useWithdrawWikiProposalMutation();
  const [failure, setFailure] = useState<string | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [working, setWorking] = useState(false);
  const deciding = useRef(false);
  const status = proposal?.status;

  const decide = useCallback(
    async (choiceId: string, preflight?: boolean) => {
      // A local withdrawal and the batch decision must not run this call together.
      if (deciding.current) return false;
      setFailure(null);
      if (!spaceId || !proposalId) {
        setFailure(t("rework.wiki.proposal.unavailable"));
        return false;
      }
      deciding.current = true;
      setWorking(true);
      try {
        // Refresh before the batch mutates anything, and again at execution.
        // A previous submit can have succeeded even when resuming the run failed.
        const current = await refetch().unwrap();
        if (choiceId === "cancel" && current.status === "published") {
          setOutdated(false);
          setFailure(t("rework.wiki.proposal.alreadyPublished"));
          return false;
        }
        if (preflight) return true;
        if (choiceId === "proceed" && current.status !== "pending" && current.status !== "published")
          await submit({ spaceId, proposalId }).unwrap();
        if (choiceId === "cancel") {
          await withdraw({ spaceId, proposalId }).unwrap();
          setFailure(t("rework.wiki.proposal.closed"));
        }
        setOutdated(false);
        return true;
      } catch (error) {
        const code = (error as { status?: number } | undefined)?.status;
        if (choiceId === "proceed" && code === 404) {
          setOutdated(false);
          setFailure(t("rework.wiki.proposal.closed"));
          return true; // The status-only tool closes the withdrawn call without writing.
        }
        if (choiceId === "cancel" && code === 404) {
          // DELETE also returns 404 for a published proposal. Only a fresh GET
          // that confirms absence can establish that there is nothing to withdraw.
          try {
            const current = await refetch().unwrap();
            if (current.status === "published") setOutdated(false);
            setFailure(
              t(
                current.status === "published"
                  ? "rework.wiki.proposal.alreadyPublished"
                  : "rework.wiki.proposal.unavailable",
              ),
            );
            return false;
          } catch (readError) {
            if ((readError as { status?: number })?.status === 404) {
              setOutdated(false);
              setFailure(t("rework.wiki.proposal.closed"));
              return true;
            }
            setFailure(errorText(readError));
            return false;
          }
        }
        if (code === 409) setOutdated(true);
        setFailure(code === 409 ? t("rework.wiki.proposal.outdated") : errorText(error));
        return false;
      } finally {
        deciding.current = false;
        setWorking(false);
      }
    },
    [spaceId, proposalId, refetch, submit, withdraw, t],
  );

  useEffect(() => {
    if (!onDecide) return;
    onDecide(decide);
    return () => onDecide(undefined);
  }, [onDecide, decide]);

  // One pass, on render rather than on open: the summary line needs the
  // added/removed counts before anyone opens anything. What keeps that
  // affordable is `MAX_DIFF_CELLS`, not laziness — see lineDiff.ts.
  const lines = useMemo(
    () => (proposal ? lineDiff(proposal.current_content_md ?? "", proposal.content_md) : []),
    [proposal],
  );
  const stat = useMemo(() => diffStat(lines), [lines]);
  // #3767: an edit that changes or removes existing text shows those lines
  // right in the card. Folded behind "see changes", a rewritten line next to
  // the one the user asked for went unnoticed and was approved.
  const changedLines = useMemo(
    () => (stat.removed > 0 ? lines.filter((line) => line.op !== "same").slice(0, MAX_INLINE_LINES) : []),
    [lines, stat.removed],
  );

  return (
    <div className={styles.review}>
      <span className={styles.summary}>
        {isFetching && !proposal ? (
          <Spinner size={16} />
        ) : proposal ? (
          t(
            `rework.wiki.proposal.${proposal.kind === "page" ? "newPage" : proposal.kind === "file" ? "file" : "edit"}`,
            {
              title: proposal.title,
              added: stat.added,
              removed: stat.removed,
            },
          )
        ) : (
          t("rework.wiki.proposal.unavailable")
        )}
      </span>
      {(status === "pending" || status === "published") && (
        <span className={styles.summary} role="status">
          {t(status === "published" ? "rework.wiki.proposal.published" : "rework.wiki.proposal.submitted")}
        </span>
      )}
      {failure && (
        <span className={styles.summary} role="alert">
          {failure}
        </span>
      )}
      {outdated && onDecide && (
        <Button color="primary" variant="text" size="small" disabled={working} onClick={() => void decide("cancel")}>
          {t("rework.wiki.proposal.withdrawOutdated")}
        </Button>
      )}
      {proposal && proposal.kind !== "file" && (
        <Button color="primary" variant="text" size="small" onClick={() => setOpen(true)}>
          {t("rework.wiki.proposal.seeChanges")}
        </Button>
      )}

      {proposal?.kind !== "file" && changedLines.length > 0 && (
        <pre className={`${styles.diff} ${styles.inline}`}>
          {changedLines.map((line, index) => (
            <span key={index} className={styles[line.op]}>
              {line.op === "added" ? "+ " : "- "}
              {line.text || " "}
              {"\n"}
            </span>
          ))}
        </pre>
      )}

      <Dialog
        open={open}
        title={t("rework.wiki.proposal.dialogTitle", { title: proposal?.title ?? "" })}
        confirmLabel={t("rework.wiki.proposal.close")}
        hideCancel
        maxWidth={860}
        onConfirm={() => setOpen(false)}
        onCancel={() => setOpen(false)}
      >
        {/* Read-only on purpose: approving is one decision on the whole change
            (RFC §8.2). Amending in the modal needs an editor and a call on who
            is then the author — deferred, not forgotten. */}
        <pre className={styles.diff}>
          {lines.map((line, index) => (
            <span key={index} className={styles[line.op]}>
              {line.op === "added" ? "+ " : line.op === "removed" ? "- " : "  "}
              {line.text || " "}
              {"\n"}
            </span>
          ))}
        </pre>
      </Dialog>
    </div>
  );
}
