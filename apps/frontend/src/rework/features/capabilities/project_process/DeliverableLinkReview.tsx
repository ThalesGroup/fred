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

// The approval card of `propose_deliverable_link`: the agent asks to link a
// document to a deliverable of the project's process. The card names the
// document, the deliverable and the activity, and on "Link" makes the same
// process action as the project page's link dialog, with the person's own
// token, before the run resumes. The tool then only reads whether the link is
// there. "Refuse" changes nothing.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import Icon from "@shared/atoms/Icon/Icon";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { errorStatus } from "@rework/components/pages/ProcessPages/processApi";
import { parseProcessYaml } from "@rework/components/pages/ProcessPages/processYaml";
import { resolveAgentSpace } from "../../../components/pages/TeamAgentsPage/weaverAgents";
import {
  useMySpacesQuery,
  useProcessActMutation,
  useProcessGetProjectQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { CapabilityHitlRendererProps } from "../types";
import { linkArgsFrom, resolveDeliverableLink } from "./deliverableLink";
import styles from "./DeliverableLinkReview.module.css";

export function DeliverableLinkReview({ call, metadata, onDecide }: CapabilityHitlRendererProps) {
  const { t } = useTranslation();
  const { teamId } = useParams<{ teamId: string }>();
  const space = resolveAgentSpace(useMySpacesQuery().currentData, teamId);
  const spaceId = space?.kind === "project" ? space.id : undefined;
  const args = useMemo(() => linkArgsFrom(call.args_preview), [call.args_preview]);
  const query = useProcessGetProjectQuery(
    { spaceId: spaceId ?? "" },
    { skip: !spaceId || !args, refetchOnMountOrArgChange: true },
  );
  const process = query.currentData;
  const { refetch } = query;
  const [act] = useProcessActMutation();
  const [failure, setFailure] = useState<string | null>(null);
  const deciding = useRef(false);

  const link = useMemo(() => {
    const definition = process ? parseProcessYaml(process.applied_yaml).definition : undefined;
    return definition && args ? resolveDeliverableLink(definition, args) : null;
  }, [process, args]);

  const known = process?.linked_documents.find((document) => document.id === args?.documentId)?.name;
  const declared = typeof metadata?.document_name === "string" ? metadata.document_name : undefined;
  const documentName = known ?? declared ?? t("capability.project_process.approval.thisDocument");

  const decide = useCallback(
    async (choiceId: string, preflight?: boolean) => {
      // Refusing changes nothing; the tool reports the deliverable as not linked.
      if (choiceId !== "proceed") return true;
      if (deciding.current) return false;
      setFailure(null);
      if (!spaceId || !args || !link) {
        setFailure(t("capability.project_process.approval.unavailable"));
        return false;
      }
      deciding.current = true;
      try {
        // A fresh state: the revision the action expects, and a link already made.
        const current = await refetch().unwrap();
        const linked = current.view.deliverables.find((deliverable) => deliverable.key === link.deliverableKey);
        if (linked?.document_id === args.documentId) return true;
        if (preflight) return true;
        await act({
          spaceId,
          processActionRequest: {
            request_id: crypto.randomUUID(),
            action: "link_deliverable",
            target: link.deliverableKey,
            comment: null,
            document_id: args.documentId,
            expected_state_revision: current.state_revision,
          },
        }).unwrap();
        return true;
      } catch (error) {
        const status = errorStatus(error);
        setFailure(
          t(
            status === 403
              ? "capability.project_process.approval.readOnly"
              : status === 409
                ? "capability.project_process.approval.changed"
                : "capability.project_process.approval.failed",
          ),
        );
        return false;
      } finally {
        deciding.current = false;
      }
    },
    [spaceId, args, link, refetch, act, t],
  );

  useEffect(() => {
    if (!onDecide) return;
    onDecide(decide);
    return () => onDecide(undefined);
  }, [onDecide, decide]);

  return (
    <div className={styles.review}>
      <span className={styles.icon} aria-hidden>
        <Icon category="outlined" type="account_tree" />
      </span>
      <div className={styles.content}>
        {query.isFetching && !process ? (
          <Spinner size={16} />
        ) : link ? (
          <span className={styles.question}>
            {t("capability.project_process.approval.link", {
              document: documentName,
              deliverable: link.deliverableName,
              number: link.number,
              activity: link.activityName,
            })}
          </span>
        ) : (
          <span className={styles.summary}>{t("capability.project_process.approval.unavailable")}</span>
        )}
        {failure && (
          <span className={styles.summary} role="alert">
            {failure}
          </span>
        )}
      </div>
    </div>
  );
}
