// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The one editor (team process or project draft): Vue and YAML tabs on the same
// YAML text. The Vue tab shows the last valid parse while the YAML is broken.
// The page places the assistant panel on its right.

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import { ProcessChecksPanel } from "./ProcessChecksPanel";
import { ProcessEditorView } from "./ProcessEditorView";
import { ProcessYamlEditor, type ProcessYamlEditorHandle } from "./ProcessYamlEditor";
import { applyProcessEdit, type ProcessDefinition, type ProcessParseResult } from "./processYaml";
import type { ProcessDiagnostic, ResolvedProcessAgent } from "./processTypes";
import styles from "./ProcessEditorPanel.module.css";

export interface ProcessEditorPanelProps {
  /** The team editor chooses the display in its toolbar. Projects keep the tabs. */
  mode?: "view" | "yaml";
  yaml: string;
  parsed: ProcessParseResult;
  /** `view` for a Vue tab edit (saved at once), `yaml` for typing (saved after a pause). */
  onChange: (yaml: string, source: "view" | "yaml") => void;
  agents: Record<string, ResolvedProcessAgent>;
  /** Server findings for the current YAML; a local syntax error is added in front. */
  diagnostics?: ProcessDiagnostic[];
  readOnly?: boolean;
}

export function ProcessEditorPanel({
  mode,
  yaml,
  parsed,
  onChange,
  agents,
  diagnostics = [],
  readOnly = false,
}: ProcessEditorPanelProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState(0);
  const showView = mode ? mode === "view" : tab === 0;
  const editor = useRef<ProcessYamlEditorHandle>(null);
  const lastValid = useRef<ProcessDefinition | null>(null);
  // An empty draft (a new process) is not an error: there is nothing to check yet.
  const empty = yaml.trim() === "";
  if (parsed.ok) lastValid.current = parsed.definition;
  const findings: ProcessDiagnostic[] = empty
    ? []
    : parsed.ok
      ? diagnostics
      : [
          {
            severity: "error",
            path: "",
            line: parsed.error.line,
            rule: "yaml_syntax",
            message: parsed.error.message,
            suggestions: [],
          },
        ];

  return (
    <section className={styles.pane} aria-label={t("rework.processes.editor.title")}>
      {!mode && (
        <div className={styles.head}>
          <ButtonGroup
            variant="tabs"
            size="2xs"
            color="secondary"
            aria-label={t("rework.processes.editor.tabsLabel")}
            selectedIndex={tab}
            onSelectedIndexChange={setTab}
            items={[
              { label: t("rework.processes.editor.tabView") },
              { label: t("rework.processes.editor.tabYaml"), hasError: !parsed.ok && !empty },
            ]}
          />
          <span className={styles.sync}>{t("rework.processes.editor.synced")}</span>
        </div>
      )}
      <div className={showView ? `${styles.body} ${styles.viewBody}` : styles.body}>
        {showView ? (
          lastValid.current ? (
            <>
              {!parsed.ok && <span className={styles.warning}>{t("rework.processes.editor.staleView")}</span>}
              <ProcessEditorView
                definition={lastValid.current}
                agents={agents}
                readOnly={readOnly || !parsed.ok}
                onEdit={(edit) => onChange(applyProcessEdit(yaml, edit), "view")}
              />
            </>
          ) : (
            <span className={styles.warning}>
              {empty ? t("rework.processes.editor.emptyView") : t("rework.processes.editor.noView")}
            </span>
          )
        ) : (
          <>
            <div className={styles.yaml}>
              <ProcessYamlEditor
                ref={editor}
                value={yaml}
                onChange={(value) => onChange(value, "yaml")}
                readOnly={readOnly}
                ariaLabel={t("rework.processes.editor.yamlLabel")}
              />
            </div>
            <ProcessChecksPanel diagnostics={findings} onSelectLine={(line) => editor.current?.goToLine(line)} />
          </>
        )}
      </div>
    </section>
  );
}
