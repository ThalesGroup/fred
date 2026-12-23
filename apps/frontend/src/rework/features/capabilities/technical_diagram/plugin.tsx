// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { lazy, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch, useSelector } from "react-redux";
import ArtifactCard from "@shared/molecules/ArtifactCard/ArtifactCard";
import { requestSidePanelOpen } from "../sidePanelOpenRequestSlice";
import type { CapabilityUiPlugin, UiPartRendererProps } from "../types";
import { useMountSessionId, useOpenSessionId } from "../useOpenSessionId";
import { DIAGRAM_CAPABILITY, diagramPart, observeDiagram, selectDiagram, selectDiagramSession } from "./diagramState";

const DiagramPane = lazy(async () => ({ default: (await import("./DiagramPane")).DiagramPane }));

function DiagramCard({ part }: UiPartRendererProps) {
  const ref = diagramPart(part);
  const sessionId = useMountSessionId();
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const valid = !!ref;
  useEffect(() => {
    if (sessionId && valid) dispatch(observeDiagram(sessionId));
  }, [dispatch, sessionId, valid]);
  if (!ref || !sessionId) return null;
  return (
    <ArtifactCard
      title={ref.title}
      ariaLabel={t("capability.technical_diagram.cardAria")}
      icon="schema"
      openLabel={t("capability.technical_diagram.openAction")}
      openAriaLabel={t("capability.technical_diagram.open", { title: ref.title })}
      onOpen={() => {
        dispatch(selectDiagram({ sessionId, ref, historical: true }));
        dispatch(requestSidePanelOpen({ sessionId, capabilityId: DIAGRAM_CAPABILITY, widget: DIAGRAM_CAPABILITY }));
      }}
    />
  );
}

function useHasDiagrams(): boolean {
  const sessionId = useOpenSessionId();
  return useSelector(
    (state: Parameters<typeof selectDiagramSession>[0]) => !!selectDiagramSession(state, sessionId)?.known,
  );
}

export const technicalDiagramCapability: CapabilityUiPlugin = {
  id: DIAGRAM_CAPABILITY,
  partRenderers: { technical_diagram: DiagramCard },
  partIdentities: {
    technical_diagram: (part) => {
      const ref = diagramPart(part);
      return ref && `${ref.diagram_id}:${ref.revision_id}`;
    },
  },
  sidePanels: {
    technical_diagram: { Component: DiagramPane, icon: "schema", useHasContent: useHasDiagrams },
  },
};
