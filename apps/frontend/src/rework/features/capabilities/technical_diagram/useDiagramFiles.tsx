// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useDispatch } from "react-redux";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { downloadFile } from "../../../../utils/downloadUtils";
import { requestSidePanelOpen } from "../sidePanelOpenRequestSlice";
import type { CapabilityConversationFiles } from "../types";
import { DIAGRAM_CAPABILITY, selectDiagram } from "./diagramState";
import {
  useDiagramBaseUrl,
  useListTechnicalDiagramsQuery,
  useLazyGetTechnicalDiagramRevisionQuery,
} from "./api/technicalDiagramQueries";

export function useDiagramFiles(sessionId: string): CapabilityConversationFiles {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const { showError } = useToast();
  const capabilityBaseUrl = useDiagramBaseUrl();
  const query = useListTechnicalDiagramsQuery(
    { sessionId, ...{ capabilityBaseUrl } },
    { skip: !sessionId || !capabilityBaseUrl, refetchOnMountOrArgChange: true },
  );
  const [readRevision] = useLazyGetTechnicalDiagramRevisionQuery();
  return {
    title: t("capability.technical_diagram.name"),
    loading: query.isFetching,
    error: query.error || !capabilityBaseUrl,
    errorLabel: t("capability.technical_diagram.unavailable"),
    emptyLabel: t("capability.technical_diagram.empty"),
    retry: sessionId && capabilityBaseUrl ? query.refetch : undefined,
    items: (query.currentData ?? []).map((ref) => ({
      id: ref.diagram_id,
      name: `${ref.title}.drawio`,
      mime: "application/vnd.jgraph.mxfile",
      actions: (
        <>
          <IconButton
            size="small"
            variant="icon"
            icon={{ category: "outlined", type: "visibility" }}
            title={t("capability.technical_diagram.open", { title: ref.title })}
            onClick={() => {
              dispatch(selectDiagram({ sessionId, ref }));
              dispatch(requestSidePanelOpen({ capabilityId: DIAGRAM_CAPABILITY, widget: DIAGRAM_CAPABILITY }));
            }}
          />
          <IconButton
            size="small"
            variant="icon"
            icon={{ category: "outlined", type: "download" }}
            title={t("capability.technical_diagram.formatDrawio")}
            onClick={async () => {
              try {
                const args = { sessionId, capabilityBaseUrl, diagramId: ref.diagram_id, revisionId: ref.revision_id };
                const xml = await readRevision(args, false).unwrap();
                downloadFile(
                  new Blob([xml], { type: "application/vnd.jgraph.mxfile" }),
                  `${ref.title.replace(/[\\/:*?"<>|]/g, "_")}.drawio`,
                );
              } catch {
                showError({ summary: t("capability.technical_diagram.downloadError") });
              }
            }}
          />
        </>
      ),
    })),
  };
}
