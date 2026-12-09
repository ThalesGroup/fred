// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useContext, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch, useSelector } from "react-redux";
import Button from "@shared/atoms/Button/Button";
import type { CapabilityFetchArgs } from "../../../../common/capabilityBaseQuery";
import { downloadFile } from "../../../../utils/downloadUtils";
import { TOUR_ANCHORS } from "../../onboarding/tourAnchors";
import { useOpenSessionId } from "../useOpenSessionId";
import {
  DIAGRAM_CAPABILITY,
  DiagramHistoryUrlContext,
  markCurrentDiagram,
  selectDiagram,
  selectDiagramSession,
} from "./diagramState";
import { technicalDiagramCapabilityApi } from "./api/technicalDiagramCapabilityOpenApi";
import styles from "./DiagramPane.module.css";

function bindSessionRoute<Arg>(endpoint: { query?: (arg: Arg) => CapabilityFetchArgs | string }) {
  const query = endpoint.query;
  if (!query) return;
  endpoint.query = (arg) => {
    const request = query(arg);
    const { capabilityBaseUrl } = arg as Arg & { capabilityBaseUrl: string };
    return typeof request === "string" ? { url: request, capabilityBaseUrl } : { ...request, capabilityBaseUrl };
  };
}

const { useGetTechnicalDiagramRevisionQuery, useListTechnicalDiagramsQuery } =
  technicalDiagramCapabilityApi.enhanceEndpoints({
    endpoints: {
      listTechnicalDiagrams: bindSessionRoute,
      getTechnicalDiagramRevision: bindSessionRoute,
    },
  });

export function DiagramPane() {
  const sessionId = useOpenSessionId();
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const state = useSelector((root: Parameters<typeof selectDiagramSession>[0]) =>
    selectDiagramSession(root, sessionId),
  );
  const historyUrl = useContext(DiagramHistoryUrlContext);
  const runtime = historyUrl?.match(/^((?:\/[^/?#]+)*)\/agents\/sessions\/[^/?#]+\/messages$/)?.[1];
  const capabilityBaseUrl = runtime === undefined ? "" : `${runtime}/capabilities/${DIAGRAM_CAPABILITY}`;
  // The key changes when the conversation route or its list of committed diagrams changes.
  const listArgs = { sessionId, capabilityBaseUrl, deliveryCount: state?.deliveryCount };
  const { currentData, isError } = useListTechnicalDiagramsQuery(listArgs, {
    skip: !sessionId || !capabilityBaseUrl,
    refetchOnMountOrArgChange: true,
  });

  const selection = state?.selection;
  const head = currentData?.find((item) => item.diagram_id === selection?.ref.diagram_id);
  const shown = selection?.ref ?? currentData?.[0];
  const tabs = head || !shown ? (currentData ?? []) : [...(currentData ?? []), shown];
  useEffect(() => {
    if (shown && !selection) dispatch(selectDiagram({ sessionId, ref: shown }));
    if (shown && selection?.historical && head?.revision_id === shown.revision_id) {
      dispatch(markCurrentDiagram(sessionId));
    }
  }, [dispatch, sessionId, selection, shown, head]);

  const xmlKey = shown ? `${capabilityBaseUrl}:${sessionId}:${shown.diagram_id}:${shown.revision_id}` : null;
  const frame = useRef<HTMLIFrameElement>(null);
  const revisionArgs = {
    sessionId,
    diagramId: shown?.diagram_id ?? "",
    revisionId: shown?.revision_id ?? "",
    capabilityBaseUrl,
  };
  const { currentData: xml, isError: revisionError } = useGetTechnicalDiagramRevisionQuery(revisionArgs, {
    skip: !capabilityBaseUrl || !shown || !sessionId,
    refetchOnMountOrArgChange: true,
  });
  const message = (type: string, value: string) => frame.current?.contentWindow?.postMessage({ type, value }, "*");
  return (
    <div className={styles.pane} data-tour={TOUR_ANCHORS.diagramPane}>
      <div className={styles.tabs} role="tablist" aria-label={t("capability.technical_diagram.tabs")}>
        {tabs.map((tab) => (
          <button
            key={tab.diagram_id}
            type="button"
            role="tab"
            aria-selected={tab.diagram_id === shown?.diagram_id}
            tabIndex={tab.diagram_id === shown?.diagram_id ? 0 : -1}
            onKeyDown={(event) => {
              const nextOffset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
              if (!nextOffset) return;
              event.preventDefault();
              const index = tabs.findIndex((item) => item.diagram_id === tab.diagram_id);
              const next = (index + nextOffset + tabs.length) % tabs.length;
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
              dispatch(selectDiagram({ sessionId, ref: tabs[next] }));
            }}
            onClick={() => dispatch(selectDiagram({ sessionId, ref: tab }))}
          >
            {tab.title}
          </button>
        ))}
      </div>
      {head && shown?.revision_id !== head.revision_id && (
        <div className={styles.tools}>
          <span>{t("capability.technical_diagram.historical")}</span>
          <Button
            size="small"
            variant="outlined"
            color="primary"
            onClick={() => dispatch(selectDiagram({ sessionId, ref: head }))}
          >
            {t("capability.technical_diagram.latest")}
          </Button>
        </div>
      )}
      {shown && (
        <div className={styles.tools}>
          {(["zoomIn", "zoomOut", "fit"] as const).map((action) => (
            <Button
              key={action}
              size="small"
              variant="outlined"
              color="primary"
              disabled={!xml}
              onClick={() => message("fred-diagram-view", action)}
            >
              {t(`capability.technical_diagram.${action}`)}
            </Button>
          ))}
          <Button
            size="small"
            variant="outlined"
            color="primary"
            disabled={!xml}
            onClick={() => {
              if (xml)
                downloadFile(
                  new Blob([xml], { type: "application/vnd.jgraph.mxfile" }),
                  `${shown.title.replace(/[\\/:*?"<>|]/g, "_")}.drawio`,
                );
            }}
          >
            {t("capability.technical_diagram.download")}
          </Button>
        </div>
      )}
      {xml && shown ? (
        <iframe
          key={xmlKey}
          ref={frame}
          className={styles.preview}
          sandbox="allow-scripts"
          src={`${import.meta.env.BASE_URL}technical-diagram/frame.html`}
          title={shown.title}
          onLoad={() => message("fred-diagram-load", xml)}
        />
      ) : (
        <p role="status" className={styles.status}>
          {t(
            `capability.technical_diagram.${isError || revisionError || historyUrl === null ? "unavailable" : "loading"}`,
          )}
        </p>
      )}
    </div>
  );
}
