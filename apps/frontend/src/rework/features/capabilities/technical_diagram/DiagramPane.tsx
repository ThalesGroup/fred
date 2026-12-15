// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useContext, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch, useSelector } from "react-redux";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import IconButtonMenu from "@shared/molecules/IconButtonMenu/IconButtonMenu";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import type { CapabilityFetchArgs } from "../../../../common/capabilityBaseQuery";
import { downloadFile } from "../../../../utils/downloadUtils";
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
      listTechnicalDiagrams: (definition) => {
        bindSessionRoute(definition);
        definition.providesTags = (_result, _error, { sessionId }) => [{ type: "DiagramList", id: sessionId }];
      },
      getTechnicalDiagramRevision: bindSessionRoute,
    },
  });

const VIEW_ACTIONS = [
  ["zoomOut", "zoom_out"],
  ["zoomIn", "zoom_in"],
  ["fit", "fullscreen"],
] as const;

async function requestPng(frame: Window): Promise<Blob> {
  const { port1, port2 } = new MessageChannel();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<Blob>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("Diagram export timed out")), 10000);
      port1.onmessage = ({ data }) => {
        if (data instanceof Blob && data.type === "image/png" && data.size) resolve(data);
        else reject(new Error("Diagram export failed"));
      };
      // The sandboxed viewer has an opaque origin. A dedicated port scopes the reply to this request.
      frame.postMessage({ type: "fred-diagram-png" }, "*", [port2]);
    });
  } finally {
    clearTimeout(timeout);
    port1.close();
  }
}

export function DiagramPane() {
  const sessionId = useOpenSessionId();
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const { showError } = useToast();
  const [exporting, setExporting] = useState(false);
  const state = useSelector((root: Parameters<typeof selectDiagramSession>[0]) =>
    selectDiagramSession(root, sessionId),
  );
  const historyUrl = useContext(DiagramHistoryUrlContext);
  const runtime = historyUrl?.match(/^((?:\/[^/?#]+)*)\/agents\/sessions\/[^/?#]+\/messages$/)?.[1];
  const capabilityBaseUrl = runtime === undefined ? "" : `${runtime}/capabilities/${DIAGRAM_CAPABILITY}`;
  const listArgs = { sessionId, capabilityBaseUrl };
  const { currentData, isError } = useListTechnicalDiagramsQuery(listArgs, {
    skip: !sessionId || !capabilityBaseUrl,
    refetchOnMountOrArgChange: true,
  });

  const selection = state?.selection;
  const head = currentData?.find((item) => item.diagram_id === selection?.ref.diagram_id);
  const shown = selection?.ref ?? currentData?.[0];
  const tabs = head || !shown ? (currentData ?? []) : [...(currentData ?? []), shown];
  const activeId = shown?.diagram_id;
  const activeTab = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (activeId) activeTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  useEffect(() => {
    if (shown && !selection) dispatch(selectDiagram({ sessionId, ref: shown }));
    if (shown && selection?.historical && head?.revision_id === shown.revision_id) {
      dispatch(markCurrentDiagram(sessionId));
    }
  }, [dispatch, sessionId, selection, shown, head]);

  const xmlKey = shown ? `${capabilityBaseUrl}:${sessionId}:${shown.diagram_id}:${shown.revision_id}` : null;
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const [loadedFrame, setLoadedFrame] = useState<HTMLIFrameElement | null>(null);
  const viewer = frame && loadedFrame === frame ? frame.contentWindow : null;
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
  const download = async (format: "drawio" | "png") => {
    if (!shown || !xml) return;
    const filename = `${shown.title.replace(/[\\/:*?"<>|]/g, "_")}.${format}`;
    if (format === "drawio") {
      downloadFile(new Blob([xml], { type: "application/vnd.jgraph.mxfile" }), filename);
      return;
    }
    if (!viewer || exporting) return;
    setExporting(true);
    try {
      downloadFile(await requestPng(viewer), filename);
    } catch {
      showError({ summary: t("capability.technical_diagram.downloadError") });
    } finally {
      setExporting(false);
    }
  };
  return (
    <div className={styles.pane}>
      {tabs.length > 0 && (
        <div className={styles.tabs} role="tablist" aria-label={t("capability.technical_diagram.tabs")}>
          {tabs.map((tab) => (
            <button
              key={tab.diagram_id}
              id={`${panelId}-${tab.diagram_id}`}
              ref={tab.diagram_id === activeId ? activeTab : undefined}
              className={styles.tab}
              type="button"
              role="tab"
              aria-controls={panelId}
              aria-selected={tab.diagram_id === activeId}
              tabIndex={tab.diagram_id === activeId ? 0 : -1}
              title={tab.title}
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
      )}
      <div
        id={panelId}
        className={styles.panel}
        role={shown ? "tabpanel" : undefined}
        aria-labelledby={shown ? `${panelId}-${shown.diagram_id}` : undefined}
      >
        {shown && (
          <div className={styles.tools} role="group" aria-label={t("capability.technical_diagram.tools")}>
            {VIEW_ACTIONS.map(([action, icon]) => {
              const label = t(`capability.technical_diagram.${action}`);
              return (
                <Tooltip key={action} text={label}>
                  <IconButton
                    variant="icon"
                    size="small"
                    icon={{ category: "outlined", type: icon }}
                    aria-label={label}
                    disabled={!viewer}
                    onClick={() => viewer?.postMessage({ type: "fred-diagram-view", value: action }, "*")}
                  />
                </Tooltip>
              );
            })}
            <div className={styles.fileTools}>
              {head && shown.revision_id !== head.revision_id && (
                <>
                  <span className={styles.history}>{t("capability.technical_diagram.historical")}</span>
                  <Tooltip text={t("capability.technical_diagram.latest")}>
                    <IconButton
                      variant="icon"
                      size="small"
                      icon={{ category: "outlined", type: "arrow_forward" }}
                      aria-label={t("capability.technical_diagram.latest")}
                      onClick={() => dispatch(selectDiagram({ sessionId, ref: head }))}
                    />
                  </Tooltip>
                </>
              )}
              <Tooltip text={t("capability.technical_diagram.download")}>
                <IconButtonMenu<"drawio" | "png">
                  iconButton={{
                    variant: "icon",
                    size: "small",
                    icon: { category: "outlined", type: "download" },
                    "aria-label": t("capability.technical_diagram.download"),
                    disabled: !xml,
                    "aria-busy": exporting,
                  }}
                  options={[
                    { key: "drawio", value: "drawio", label: t("capability.technical_diagram.formatDrawio") },
                    {
                      key: "png",
                      value: "png",
                      label: t("capability.technical_diagram.formatPng"),
                      disabled: !viewer || exporting,
                    },
                  ]}
                  onSelect={(format) => void download(format)}
                />
              </Tooltip>
            </div>
          </div>
        )}
        {xml && shown ? (
          <iframe
            key={xmlKey}
            ref={setFrame}
            className={styles.preview}
            sandbox="allow-scripts"
            src={`${import.meta.env.BASE_URL}technical-diagram/frame.html`}
            title={shown.title}
            onLoad={({ currentTarget }) => {
              currentTarget.contentWindow?.postMessage({ type: "fred-diagram-load", value: xml }, "*");
              setLoadedFrame(currentTarget);
            }}
          />
        ) : (
          <p role="status" className={styles.status}>
            {t(
              `capability.technical_diagram.${isError || revisionError || historyUrl === null ? "unavailable" : "loading"}`,
            )}
          </p>
        )}
      </div>
    </div>
  );
}
