// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import type { WorkspaceDefinition, WorkspaceReference } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./BusinessProcessesPage.module.css";

/** A human-readable definition, shared by the catalogue and adoption preview. */
export function WorkspaceSummary({ definition }: { definition: WorkspaceDefinition }) {
  const { t } = useTranslation();
  const provenance = (item: { origin: string; references: WorkspaceReference[] }) => (
    <span className={styles.hint}>
      {t(`rework.workspace.origin.${item.origin}`)}
      {item.references
        .map(
          (reference) =>
            ` · ${definition.sources.find((source) => source.id === reference.source)?.title ?? reference.source}, ${reference.locator}`,
        )
        .join("")}
    </span>
  );
  return (
    <div className={styles.stack}>
      <h3>
        {definition.title} · v{definition.version}
      </h3>
      <p>{t("rework.workspace.previewHelp")}</p>
      <h3>{t("rework.workspace.sources")}</h3>
      <ul>
        {definition.sources.map((item) => (
          <li key={item.id}>
            <strong>{item.title}</strong> {!item.document_id && t("rework.workspace.unbound")}
            <details>
              <summary>{t("rework.businessProcess.version")}</summary>
              <p className={styles.text}>
                {item.document_id}
                <br />
                {item.sha256}
              </p>
            </details>
          </li>
        ))}
      </ul>
      <h3>{t("rework.workspace.organization")}</h3>
      {provenance(definition.workspace)}
      <ul>
        {definition.workspace.folders.map((item) => (
          <li key={item.id}>
            <strong>{item.title}</strong> · {item.purpose}
          </li>
        ))}
      </ul>
      {definition.workspace.pages.map((page) => (
        <div key={page.id} className={styles.stack}>
          <strong>{page.title}</strong>
          <ul>
            {page.sections.map((section) => (
              <li key={section.id}>
                {section.title} ·{" "}
                {section.view
                  ? t("rework.workspace.projected", { view: t(`rework.workspace.views.${section.view}`) })
                  : t("rework.workspace.editable")}{" "}
                {section.text && <p className={styles.text}>{section.text}</p>}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <h3>{t("rework.workspace.contexts")}</h3>
      <ul>
        {definition.contexts.map((item) => (
          <li key={item.id}>
            <strong>{item.title}</strong> · {item.purpose}
            <p>{provenance(item)}</p>
          </li>
        ))}
      </ul>
      <h3>{t("rework.workspace.roles")}</h3>
      <ul>
        {definition.roles.map((item) => (
          <li key={item.id}>
            <strong>{item.title}</strong> · {item.description}
            <p>{provenance(item)}</p>
          </li>
        ))}
      </ul>
      <h3>{t("rework.workspace.fields")}</h3>
      <ul>
        {definition.case_fields.map((item) => (
          <li key={item.id}>
            <strong>{item.title}</strong> · {item.prompt}
            {item.options.length > 0 && <p>{item.options.join(" / ")}</p>}
            <p>{provenance(item)}</p>
          </li>
        ))}
      </ul>
      <h3>{t("rework.workspace.documents")}</h3>
      {definition.documents.map((item) => (
        <div key={item.id} className={styles.stack}>
          <strong>
            {item.title} · {definition.workspace.folders.find((folder) => folder.id === item.folder)?.title}
          </strong>
          <p>{item.guidance}</p>
          {provenance(item)}
          <ul>
            {item.uses.map((use) => (
              <li key={use.context}>
                {definition.contexts.find((context) => context.id === use.context)?.title} ·{" "}
                {t(`rework.workspace.expectations.${use.expectation}`)}
                {use.note && ` · ${use.note}`}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <h3>{t("rework.workspace.guidance")}</h3>
      <ul>
        {definition.guidance.map((item) => (
          <li key={item.id}>
            {item.text}
            <p>{provenance(item)}</p>
          </li>
        ))}
      </ul>
      <h3>{t("rework.workspace.views.questions")}</h3>
      <ul>
        {definition.questions.map((item) => (
          <li key={item.id}>
            {item.text}
            {item.contexts.length > 0 ? (
              <p>
                {item.contexts
                  .map((id) => definition.contexts.find((context) => context.id === id)?.title ?? id)
                  .join(", ")}
              </p>
            ) : (
              <p>{t("rework.workspace.generalScope")}</p>
            )}
            <p>{provenance(item)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
