// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch, useSelector } from "react-redux";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import IconButtonMenu from "@shared/molecules/IconButtonMenu/IconButtonMenu";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import {
  useDiagramBaseUrl,
  useGetTechnicalDiagramRevisionQuery,
  useListTechnicalDiagramsQuery,
} from "./api/technicalDiagramQueries";
import { downloadFile } from "../../../../utils/downloadUtils";
import { useOpenSessionId } from "../useOpenSessionId";
import { markCurrentDiagram, selectDiagram, selectDiagramSession } from "./diagramState";
import styles from "./DiagramPane.module.css";

const VIEW_ACTIONS = [
  ["zoomOut", "zoom_out"],
  ["zoomIn", "zoom_in"],
  ["fit", "fit_screen"],
] as const;

async function requestPng(frame: Window, signal: AbortSignal): Promise<Blob> {
  const { port1, port2 } = new MessageChannel();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort = () => {};
  try {
    return await new Promise<Blob>((resolve, reject) => {
      abort = () => reject(new DOMException("Export cancelled", "AbortError"));
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) {
        abort();
        return;
      }
      timeout = setTimeout(() => reject(new Error("Diagram export timed out")), 10000);
      port1.onmessage = ({ data }) => {
        if (data instanceof Blob && data.type === "image/png" && data.size) resolve(data);
        else reject(new Error("Diagram export failed"));
      };
      // The sandboxed viewer has an opaque origin. A dedicated port scopes the reply to this request.
      frame.postMessage({ type: "fred-diagram-png" }, "*", [port2]);
    });
  } finally {
    signal.removeEventListener("abort", abort);
    clearTimeout(timeout);
    port1.close();
    port2.close();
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
  const capabilityBaseUrl = useDiagramBaseUrl();
  const listArgs = { sessionId, capabilityBaseUrl };
  const { currentData, isError, isFetching } = useListTechnicalDiagramsQuery(listArgs, {
    skip: !sessionId || !capabilityBaseUrl,
    refetchOnMountOrArgChange: true,
  });

  const selection = state?.selection;
  const head = currentData?.find((item) => item.diagram_id === selection?.ref.diagram_id);
  const shown = selection?.historical ? selection.ref : (head ?? selection?.ref ?? currentData?.[0]);
  const tabs =
    !shown || currentData?.some((item) => item.diagram_id === shown.diagram_id)
      ? (currentData ?? [])
      : [...(currentData ?? []), shown];
  const activeId = shown?.diagram_id;
  const tabList = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (activeId)
      tabList.current
        ?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  useEffect(() => {
    if (shown && (!selection || (!selection.historical && shown.revision_id !== selection.ref.revision_id)))
      dispatch(selectDiagram({ sessionId, ref: shown }));
    if (shown && selection?.historical && head?.revision_id === shown.revision_id) {
      dispatch(markCurrentDiagram(sessionId));
    }
  }, [dispatch, sessionId, selection, shown, head]);

  const xmlKey = shown ? `${capabilityBaseUrl}:${sessionId}:${shown.diagram_id}:${shown.revision_id}` : null;
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const [loadedFrame, setLoadedFrame] = useState<HTMLIFrameElement | null>(null);
  const viewer = frame && loadedFrame === frame && capabilityBaseUrl && !isError ? frame.contentWindow : null;
  const exportRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    setExporting(false);
    return () => exportRequest.current?.abort();
  }, [xmlKey]);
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
    if (!shown || !xml || revisionError || isError || !capabilityBaseUrl) return;
    const filename = `${shown.title.replace(/[\\/:*?"<>|]/g, "_")}.${format}`;
    if (format === "drawio") {
      downloadFile(new Blob([xml], { type: "application/vnd.jgraph.mxfile" }), filename);
      return;
    }
    if (!viewer || exporting) return;
    const request = new AbortController();
    exportRequest.current = request;
    setExporting(true);
    try {
      const png = await requestPng(viewer, request.signal);
      if (!request.signal.aborted) downloadFile(png, filename);
    } catch {
      if (!request.signal.aborted) showError({ summary: t("capability.technical_diagram.downloadError") });
    } finally {
      if (!request.signal.aborted) setExporting(false);
    }
  };
  return (
    <div className={styles.pane}>
      {tabs.length > 0 && (
        <div ref={tabList} className={styles.tabs} role="tablist" aria-label={t("capability.technical_diagram.tabs")}>
          {tabs.map((tab) => (
            <Button
              size="small"
              variant="text"
              color={tab.diagram_id === activeId ? "primary" : "on-surface-retreat"}
              key={tab.diagram_id}
              id={`${panelId}-${tab.diagram_id}`}
              className={styles.tab}
              type="button"
              role="tab"
              aria-controls={panelId}
              aria-selected={tab.diagram_id === activeId}
              tabIndex={tab.diagram_id === activeId ? 0 : -1}
              title={tab.title}
              onKeyDown={(event) => {
                const nextOffset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                if (!nextOffset && event.key !== "Home" && event.key !== "End") return;
                event.preventDefault();
                const index = tabs.findIndex((item) => item.diagram_id === tab.diagram_id);
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? tabs.length - 1
                      : (index + nextOffset + tabs.length) % tabs.length;
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
                dispatch(selectDiagram({ sessionId, ref: tabs[next] }));
              }}
              onClick={() => dispatch(selectDiagram({ sessionId, ref: tab }))}
            >
              <span className={styles.label}>{tab.title}</span>
            </Button>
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
                      onClick={() => {
                        tabList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
                        dispatch(selectDiagram({ sessionId, ref: head }));
                      }}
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
                    disabled: !xml || revisionError || isError || !capabilityBaseUrl,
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
        {xml && shown && capabilityBaseUrl && !revisionError && !isError ? (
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
              `capability.technical_diagram.${isError || revisionError || !capabilityBaseUrl ? "unavailable" : !isFetching && !shown ? "empty" : "loading"}`,
            )}
          </p>
        )}
      </div>
    </div>
  );
}
