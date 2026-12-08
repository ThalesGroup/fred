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

import { useEffect } from "react";
import { useDispatch } from "react-redux";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import Button from "@shared/atoms/Button/Button";
import { requestSidePanelOpen } from "../sidePanelOpenRequestSlice";
import { useMountSessionId } from "../useOpenSessionId";
import type { UiPartRendererProps } from "../types";
import type { WritableDocumentCardData, WritableDocumentPartData } from "./types";
import { selectWritableDocument, upsertFromPart } from "./writableDocumentSlice";
import { CAPABILITY_ID } from "./api/writableDocumentCapabilityApi";
import WritableDocumentDownloadButton from "./WritableDocumentDownloadButton";
import styles from "./WritableDocumentCardRenderer.module.css";

// Module-level so the heuristic survives card remounts within one page load.
const seenKeys = new Set<string>();
const pageLoadedAt = Date.now();
const AUTO_OPEN_MIN_AGE_MS = 5000;

export function WritableDocumentCardRenderer({ part }: UiPartRendererProps) {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const sessionId = useMountSessionId();
  const doc = part as unknown as WritableDocumentCardData | WritableDocumentPartData;
  const snapshot = "content_md" in doc ? doc : undefined;

  const key = `${doc.document_id}:${doc.updated_at}`;

  // Fork history carries references. The pane reads their bodies from the API.
  useEffect(() => {
    if (sessionId && snapshot) dispatch(upsertFromPart({ sessionId, doc: snapshot }));
    // Keyed on the identity and version of the snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, snapshot && key]);

  // Opening = select the doc AND signal the page to open the writable_document pane.
  const openPane = () => {
    if (sessionId && snapshot) dispatch(upsertFromPart({ sessionId, doc: snapshot }));
    dispatch(selectWritableDocument(doc.document_id));
    dispatch(requestSidePanelOpen({ capabilityId: CAPABILITY_ID, widget: "writable_document_pane" }));
  };

  useEffect(() => {
    if (!snapshot || seenKeys.has(key)) return;
    const isLiveWrite = Date.now() - pageLoadedAt > AUTO_OPEN_MIN_AGE_MS;
    // Mark seen regardless, so a history-replay mount never auto-opens later and a
    // live write only pops the pane the first time its part arrives.
    seenKeys.add(key);
    if (isLiveWrite) openPane();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot && key]);

  const title = doc.title || t("capability.writable_document.untitled");
  const caption =
    doc.updated_by === "user"
      ? t("capability.writable_document.card.updatedByUser")
      : t("capability.writable_document.card.updatedByAgent");

  return (
    <div className={styles.card} role="note" aria-label={t("capability.writable_document.card.aria")}>
      <div className={styles.header}>
        <span className={styles.icon} aria-hidden>
          <Icon category="outlined" type="edit_document" />
        </span>
        <span className={styles.title} title={title}>
          {title}
        </span>
        {sessionId && (
          <WritableDocumentDownloadButton sessionId={sessionId} documentId={doc.document_id} title={title} />
        )}
      </div>
      <div className={styles.footer}>
        <span className={styles.caption}>{caption}</span>
        <Button
          color="primary"
          variant="text"
          size="small"
          icon={{ category: "outlined", type: "edit_document" }}
          onClick={openPane}
        >
          {t("capability.writable_document.card.open")}
        </Button>
      </div>
    </div>
  );
}
