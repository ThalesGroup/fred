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

// Right-side push panel housing the document-scope picker (#2259). Replaces the
// former inline popover the `document_scope` tune-menu row used to expand: the
// tree now takes a full-height panel instead of a cramped anchored popover.
// Mounted at the ManagedChatPage level as a sibling of the main column so its
// `InlineDrawer layout="push"` reflows the conversation left, sharing the page's
// single-open push-drawer slot with the attachments / capability panels.

import {
  type DocumentLibrarySelection,
  DOCUMENT_SELECTION_SUPPORTED,
} from "@shared/molecules/DocumentLibraryScopePicker/documentLibrarySelection";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip.tsx";
import ChatSidePanel from "@shared/molecules/ChatSidePanel/ChatSidePanel.tsx";
import { DocumentLibraryScopePicker } from "@shared/molecules/DocumentLibraryScopePicker/DocumentLibraryScopePicker";
import styles from "./DocumentScopePanel.module.css";

interface DocumentScopePanelProps {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  /** The agent's own space, which holds its configured folders: an agent of a
   * parent space runs in `spaceId` but chose its folders in its own space. */
  agentSpaceId: string;
  /** Name of the agent's own space when it differs from `spaceId`: the configured
   * folders then belong to that space, which the panel names. */
  agentSpaceName?: string;
  showLibraries: boolean;
  showDocuments: boolean;
  /** Non-null when the agent binds specific libraries at creation — the library
   * tree is then read-only and pinned to this set (reset returns here). */
  boundLibraryIds: string[] | null;
  configuredSelection: DocumentLibrarySelection | null;
  selection: DocumentLibrarySelection | null;
  onSelectionChange: (selection: DocumentLibrarySelection) => void;
  /** Reverts the per-turn selection to the agent's configured scope. */
  onReset: () => void;
  /** False when the current selection already equals the agent's scope (nothing to reset). */
  canReset: boolean;
}

export function DocumentScopePanel({
  open,
  onClose,
  spaceId,
  agentSpaceId,
  agentSpaceName,
  showLibraries,
  showDocuments,
  boundLibraryIds,
  configuredSelection,
  selection,
  onSelectionChange,
  onReset,
  canReset,
}: DocumentScopePanelProps) {
  const { t } = useTranslation();

  const hasBound = boundLibraryIds !== null;
  // Agent restrictions remain read-only above the separate turn selection.
  // Copying bound folders into the turn union would defeat document narrowing.
  const displayedSelection = selection ?? { folderIds: [], documentIds: [] };

  return (
    <ChatSidePanel
      open={open}
      onClose={onClose}
      title={t("chatbot.documentScopePanel.title")}
      persistKey="document-scope-panel"
      headerActions={
        <Tooltip text={t("chatbot.documentScopePanel.resetTooltip")}>
          <IconButton
            variant="icon"
            size="small"
            icon={{ category: "outlined", type: "refresh" }}
            aria-label={t("chatbot.documentScopePanel.resetTooltip")}
            disabled={!DOCUMENT_SELECTION_SUPPORTED || !canReset}
            onClick={onReset}
          />
        </Tooltip>
      }
    >
      {!DOCUMENT_SELECTION_SUPPORTED && (
        <span className={styles.caption}>{t("rework.weaverAgents.documentSelectionUnavailable")}</span>
      )}
      {/* Mount the picker only while open so its directory queries don't
            fire for every chat that merely exposes the control. The InlineDrawer
            shell still animates; the body is briefly empty during the close
            transition, which is imperceptible. */}
      {selection === null && <span className={styles.caption}>{t("chatbot.documentScopePanel.agentScope")}</span>}
      {open && configuredSelection !== null && (
        <>
          <span className={styles.caption}>
            {agentSpaceName && agentSpaceId !== spaceId
              ? t("chatbot.documentScopePanel.boundScopeIn", { space: agentSpaceName })
              : t("chatbot.documentScopePanel.boundScope")}
          </span>
          <DocumentLibraryScopePicker
            currentSpaceOnly
            spaceId={agentSpaceId}
            value={configuredSelection}
            onChange={() => {}}
            disabled
          />
        </>
      )}
      {open && <span className={styles.caption}>{t("chatbot.documentScopePanel.turnScope")}</span>}
      {open && (
        <DocumentLibraryScopePicker
          currentSpaceOnly
          spaceId={spaceId}
          value={displayedSelection}
          onChange={onSelectionChange}
          showDocuments={showDocuments}
          disabled={!DOCUMENT_SELECTION_SUPPORTED}
          disableLibrarySelection={hasBound || !showLibraries}
        />
      )}
    </ChatSidePanel>
  );
}
