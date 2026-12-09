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
import Icon from "@shared/atoms/Icon/Icon";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { useParams } from "react-router-dom";
import { resolveAgentSpace } from "../../../components/pages/TeamAgentsPage/weaverAgents";
import { useMySpacesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  useListInheritedAgentInstancesQuery,
  useSubmitWikiProposalMutation,
  useWikiProposalQuery,
  useWithdrawWikiProposalMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import { WikiProposalDiff } from "@rework/features/teamWiki/WikiProposalDiff";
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

/** The wiki receiving the proposal, as the gate names it. Older approvals
 * carry nothing, and the card then finds the proposal by itself. */
function targetFrom(metadata: CapabilityHitlRendererProps["metadata"]) {
  const id = metadata?.wiki_space_id;
  const name = metadata?.wiki_space_name;
  const kind = metadata?.wiki_space_kind;
  if (typeof id !== "string" || !id || typeof name !== "string") return null;
  return { id, name, kind: typeof kind === "string" ? kind : "" };
}

/** Team and project wikis are named as such: a person confirming from a
 * project must see when a change goes to the whole team. */
function audienceKey(kind: string | undefined) {
  if (kind === "team") return "rework.wiki.proposal.audienceTeam";
  if (kind === "project") return "rework.wiki.proposal.audienceProject";
  return "rework.wiki.proposal.audience";
}

/** Split the server-validated native envelope for display only. YAML stays opaque;
 * these are the exact line delimiters accepted by fred-wiki's Page::parse. */
function displayParts(source: string) {
  const lines = source.split(/\r?\n/);
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end !== -1) return { header: lines.slice(0, end + 1).join("\n"), body: lines.slice(end + 1).join("\n") };
  }
  return { header: "", body: source };
}

function previewExcerpt(text: string, limit: number) {
  if (text.length <= limit) return text;
  const half = Math.floor((limit - 1) / 2);
  return `${text.slice(0, half)}…${text.slice(-half)}`;
}

export function WikiProposalReview({ call, metadata, onDecide }: CapabilityHitlRendererProps) {
  const { t } = useTranslation();
  const { teamId, agentInstanceId } = useParams<{ teamId: string; agentInstanceId: string }>();
  const memberships = useMySpacesQuery();
  const space = resolveAgentSpace(memberships.currentData, teamId);
  const target = targetFrom(metadata);
  // The gate names the receiving wiki; otherwise it is first sought here.
  const lookupSpaceId = target?.id ?? space?.id;
  const [open, setOpen] = useState(false);
  const proposalId = proposalIdFrom(call.args_preview);

  const here = useWikiProposalQuery(
    { spaceId: lookupSpaceId ?? "", proposalId: proposalId ?? "" },
    { skip: !lookupSpaceId || !proposalId, refetchOnMountOrArgChange: true },
  );
  // A team agent run in a project proposes to the project's wiki or, when the
  // user asked for it, to its team's: without the gate's target, a proposal
  // missing here is looked up there.
  const missingHere = !target && (here.error as { status?: number } | undefined)?.status === 404;
  const inherited = useListInheritedAgentInstancesQuery(
    { spaceId: space?.id ?? "" },
    { skip: !missingHere || !space?.id || !agentInstanceId },
  );
  const agentSpaceId = inherited.currentData?.items.find(
    (item) => item.agent_instance_id === agentInstanceId,
  )?.space_id;
  const inAgentSpace = missingHere && !!agentSpaceId;
  const there = useWikiProposalQuery(
    { spaceId: agentSpaceId ?? "", proposalId: proposalId ?? "" },
    { skip: !inAgentSpace || !proposalId, refetchOnMountOrArgChange: true },
  );
  const spaceId = inAgentSpace ? agentSpaceId : lookupSpaceId;
  // The audience names the wiki that receives the change, not the conversation's.
  const audience = target ?? (inAgentSpace ? resolveAgentSpace(memberships.currentData, agentSpaceId) : space);
  const { currentData: proposal, isFetching, refetch } = inAgentSpace ? there : here;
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

  const { preview, metadataChanged } = useMemo(() => {
    const before = displayParts(proposal?.current_content_md ?? "");
    const after = displayParts(proposal?.content_md ?? "");
    const changes = lineDiff(before.body, after.body);
    // Each side gets its own budget, including its end: a long removal must
    // not hide the addition, especially a fact appended to a long paragraph.
    const preview =
      proposal?.kind === "page"
        ? previewExcerpt(after.body, 500)
        : (["removed", "added"] as const)
            .map((op) =>
              previewExcerpt(
                changes
                  .filter((line) => line.op === op)
                  .map((line) => `${op === "added" ? "+ " : "- "}${line.text}`)
                  .join("\n"),
                250,
              ),
            )
            .filter(Boolean)
            .join("\n");
    return {
      preview,
      metadataChanged: before.header !== after.header,
    };
  }, [proposal]);

  return (
    <div className={styles.review}>
      <span className={styles.icon} aria-hidden>
        <Icon category="outlined" type="book_2" />
      </span>
      <div className={styles.content}>
        {audience && <span className={styles.summary}>{t(audienceKey(audience.kind), { space: audience.name })}</span>}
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
        {proposal?.organizes_project && space && (
          <span className={styles.summary}>{t("rework.workspace.confirmProject")}</span>
        )}
        {proposal && proposal.kind !== "file" && preview && <pre className={styles.preview}>{preview}</pre>}
        {proposal && proposal.kind !== "file" && metadataChanged && (
          <span className={styles.summary}>{t("rework.wiki.proposal.metadataChanged")}</span>
        )}
        {(status === "draft" || status === "pending" || status === "published") && (
          <span className={styles.summary} role="status">
            {t(
              `rework.wiki.proposal.${status === "draft" ? "draft" : status === "published" ? "published" : "submitted"}`,
            )}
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
      </div>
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
        <WikiProposalDiff before={proposal?.current_content_md ?? ""} after={proposal?.content_md ?? ""} />
      </Dialog>
    </div>
  );
}
