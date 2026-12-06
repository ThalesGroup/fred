// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import TextInput from "@shared/atoms/TextInput/TextInput";
import TextArea from "@shared/atoms/TextArea/TextArea";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import Select from "@shared/molecules/Select/Select";
import DataTable from "@shared/molecules/DataTable/LocalizedDataTable";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { DocumentLibraryScopePicker } from "@shared/molecules/DocumentLibraryScopePicker/DocumentLibraryScopePicker";
import type { DocumentLibrarySelection } from "@shared/molecules/DocumentLibraryScopePicker/documentLibrarySelection";
import type {
  Document,
  EvidenceRef,
  CriteriaInventory,
  EvidenceDocument,
  Finding,
  MethodDefinition,
  ReviewInput,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { downloadAuthed } from "../../../../utils/downloadUtils";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import styles from "./BusinessProcessesPage.module.css";

// Match the core's evidence set and inventory map comparison: order is not
// part of an analysis basis, including work saved by an assistant.
function evidenceKey(evidence: EvidenceRef[]) {
  return JSON.stringify(
    [...new Set(evidence.map((item) => JSON.stringify([item.id, item.category, item.version])))].sort(),
  );
}
function inventoryKey(inventory: CriteriaInventory | null | undefined) {
  if (!inventory) return "null";
  const items = new Map(
    inventory.items.map((item) => [item.id, [item.text, item.source.evidence_id, item.source.locator]] as const),
  );
  return JSON.stringify([
    inventory.complete,
    [...items].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  ]);
}

export function ProcessReviewEditor({
  spaceId,
  method,
  input,
  documents,
  disabled,
  onChange,
  onDocuments,
}: {
  spaceId: string;
  method: MethodDefinition;
  input: ReviewInput;
  documents: EvidenceDocument[];
  disabled: boolean;
  onChange: (input: ReviewInput) => void;
  onDocuments: (documents: EvidenceDocument[]) => void;
}) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  const [findingId, setFindingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const basisChanged = (next: ReviewInput) => onChange({ ...next, analysis: null });
  const basis = input.analysis?.based_on;
  const analysisCurrent =
    !!basis &&
    basis.method_id === method.id &&
    basis.method_version === method.version &&
    basis.subject.id === input.subject.id &&
    basis.subject.version === input.subject.version &&
    evidenceKey(basis.evidence) === evidenceKey(input.evidence) &&
    inventoryKey(basis.criteria_inventory) === inventoryKey(input.criteria_inventory);
  const criteria = method.criteria.kind === "fixed" ? method.criteria.items : (input.criteria_inventory?.items ?? []);
  const documentName = (id: string) =>
    documents.find(
      (item) => item.id === id && item.version === input.evidence.find((evidence) => evidence.id === id)?.version,
    )?.name ?? t("rework.businessProcess.unavailableEvidence", { id });
  const sourceCategory = method.criteria.kind === "from_evidence" ? method.criteria.evidence : null;
  const sourceEvidence = input.evidence.filter((item) => item.category === sourceCategory);
  const changeEvidence = (evidence: EvidenceRef[]) =>
    basisChanged({
      ...input,
      evidence,
      criteria_inventory:
        sourceCategory &&
        evidenceKey(sourceEvidence) !== evidenceKey(evidence.filter((item) => item.category === sourceCategory))
          ? null
          : input.criteria_inventory,
    });
  const download = async (id: string) => {
    setError("");
    try {
      await downloadAuthed(`/control-plane/v1/documents/${encodeURIComponent(id)}/content`, documentName(id));
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <>
      <section className={styles.section}>
        <h2>{t("rework.businessProcess.subjectTitle")}</h2>
        <div className={styles.fields}>
          <TextInput
            label={t("rework.businessProcess.subject")}
            value={input.subject.id}
            disabled={disabled}
            onChange={(event) => basisChanged({ ...input, subject: { ...input.subject, id: event.target.value } })}
            maxLength={200}
          />
          <TextInput
            label={t("rework.businessProcess.version")}
            value={input.subject.version}
            disabled={disabled}
            onChange={(event) => basisChanged({ ...input, subject: { ...input.subject, version: event.target.value } })}
            maxLength={200}
          />
        </div>
      </section>
      <section className={styles.section}>
        <h2>{t("rework.businessProcess.evidence")}</h2>
        <p>{t("rework.businessProcess.evidenceHelp")}</p>
        <ul>
          {method.evidence.map((category) => (
            <li key={category.id}>
              {category.name} ·{" "}
              {t(category.required ? "rework.businessProcess.required" : "rework.businessProcess.optional")}
            </li>
          ))}
        </ul>
        <div className={styles.row}>
          {!disabled && (
            <Button color="primary" variant="outlined" size="small" onClick={() => setPicking(true)}>
              {t("rework.businessProcess.addEvidence")}
            </Button>
          )}
          <Link className={styles.link} to={`/team/${spaceId}/resources`} target="_blank" rel="noreferrer">
            {t("rework.businessProcess.uploadDrive")}
          </Link>
        </div>
        {input.evidence.length > 0 ? (
          <div className={styles.table}>
            <DataTable
              data={input.evidence}
              rowKey={(item) => item.id}
              columns={[
                {
                  label: t("rework.businessProcess.document"),
                  size: "2fr",
                  cellRenderer: (item) => (
                    <Button
                      color="primary"
                      variant="text"
                      size="small"
                      onClick={() => void download(item.id)}
                      disabled={!documents.some((doc) => doc.id === item.id && doc.version === item.version)}
                    >
                      {documentName(item.id)}
                    </Button>
                  ),
                },
                {
                  label: t("rework.businessProcess.category"),
                  size: "1fr",
                  cellRenderer: (item) =>
                    method.evidence.find((category) => category.id === item.category)?.name ?? item.category,
                },
                {
                  label: t("rework.businessProcess.version"),
                  size: "1fr",
                  cellRenderer: (item) => <span title={item.version}>{item.version.slice(0, 12)}</span>,
                },
                {
                  label: "",
                  size: "7rem",
                  cellRenderer: (item) =>
                    !disabled && (
                      <Button
                        color="primary"
                        variant="text"
                        size="small"
                        onClick={() => changeEvidence(input.evidence.filter((evidence) => evidence.id !== item.id))}
                      >
                        {t("rework.businessProcess.remove")}
                      </Button>
                    ),
                },
              ]}
            />
          </div>
        ) : (
          <p>{t("rework.businessProcess.noEvidence")}</p>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
      {method.criteria.kind === "from_evidence" && (
        <section className={styles.section}>
          <h2>{t("rework.businessProcess.inventory")}</h2>
          <p>{t("rework.businessProcess.inventoryHelp")}</p>
          {(input.criteria_inventory?.items ?? []).map((criterion, index) => {
            const changeCriterion = (patch: Partial<typeof criterion>) =>
              basisChanged({
                ...input,
                criteria_inventory: {
                  complete: false,
                  items: (input.criteria_inventory?.items ?? []).map((item, position) =>
                    position === index ? { ...item, ...patch } : item,
                  ),
                },
              });
            return (
              <div key={index} className={styles.finding}>
                <div className={styles.stack}>
                  <TextInput
                    label={t("rework.businessProcess.criterionId")}
                    value={criterion.id}
                    disabled={disabled}
                    onChange={(event) => changeCriterion({ id: event.target.value })}
                    maxLength={120}
                  />
                  <TextArea
                    label={t("rework.businessProcess.criterionText")}
                    value={criterion.text}
                    disabled={disabled}
                    rows={3}
                    onChange={(event) => changeCriterion({ text: event.target.value })}
                  />
                </div>
                <div className={styles.stack}>
                  <Select
                    size="small"
                    label={t("rework.businessProcess.sourceDocument")}
                    value={criterion.source.evidence_id}
                    disabled={disabled}
                    options={sourceEvidence.map((item) => ({
                      key: item.id,
                      value: item.id,
                      label: documentName(item.id),
                    }))}
                    onChange={(id) => changeCriterion({ source: { ...criterion.source, evidence_id: id } })}
                  />
                  <TextInput
                    label={t("rework.businessProcess.locator")}
                    value={criterion.source.locator}
                    disabled={disabled}
                    onChange={(event) =>
                      changeCriterion({ source: { ...criterion.source, locator: event.target.value } })
                    }
                    maxLength={500}
                  />
                  {!disabled && (
                    <Button
                      color="primary"
                      variant="text"
                      size="small"
                      onClick={() =>
                        basisChanged({
                          ...input,
                          criteria_inventory: {
                            complete: false,
                            items: (input.criteria_inventory?.items ?? []).filter((_, position) => position !== index),
                          },
                        })
                      }
                    >
                      {t("rework.businessProcess.remove")}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          {!disabled && (
            <Button
              color="primary"
              variant="outlined"
              size="small"
              onClick={() =>
                basisChanged({
                  ...input,
                  criteria_inventory: {
                    complete: false,
                    items: [
                      ...(input.criteria_inventory?.items ?? []),
                      { id: "", text: "", source: { evidence_id: "", locator: "" } },
                    ],
                  },
                })
              }
            >
              {t("rework.businessProcess.addCriterion")}
            </Button>
          )}
          <div className={styles.checkbox}>
            <Checkbox
              aria-label={t("rework.businessProcess.inventoryComplete")}
              checked={input.criteria_inventory?.complete ?? false}
              disabled={disabled || !input.criteria_inventory?.items.length}
              onChange={(event) =>
                basisChanged({
                  ...input,
                  criteria_inventory: { items: input.criteria_inventory?.items ?? [], complete: event.target.checked },
                })
              }
            />
            <span>{t("rework.businessProcess.inventoryComplete")}</span>
          </div>
        </section>
      )}
      <section className={styles.section}>
        <h2>{t("rework.businessProcess.findings")}</h2>
        <p>{method.analysis_instructions}</p>
        <p>{t("rework.businessProcess.analysisHelp")}</p>
        {input.analysis && !analysisCurrent && <p role="status">{t("rework.businessProcess.analysisObsolete")}</p>}
        <div className={styles.table}>
          <DataTable<(typeof criteria)[number]>
            data={criteria}
            rowKey={(item) => item.id}
            columns={[
              {
                label: t("rework.businessProcess.criterionText"),
                size: "2fr",
                cellRenderer: (item) => (
                  <span className={styles.text} title={item.text}>
                    {item.id} · {item.text}
                  </span>
                ),
              },
              {
                label: t("rework.businessProcess.result"),
                size: "1fr",
                cellRenderer: (item) => {
                  const result = input.analysis?.findings.find((finding) => finding.criterion_id === item.id)?.result;
                  return (
                    <StatusBadge
                      tone={result === "supported" ? "success" : result === "gap" ? "error" : "warning"}
                      label={t(`rework.businessProcess.results.${result ?? "missing"}`)}
                    />
                  );
                },
              },
              {
                label: t("rework.businessProcess.explanation"),
                size: "2fr",
                cellRenderer: (item) => (
                  <span
                    title={input.analysis?.findings.find((finding) => finding.criterion_id === item.id)?.explanation}
                  >
                    {input.analysis?.findings.find((finding) => finding.criterion_id === item.id)?.explanation ?? "—"}
                  </span>
                ),
              },
              {
                label: "",
                size: "7rem",
                cellRenderer: (item) => (
                  <Button
                    color="primary"
                    variant="text"
                    size="small"
                    disabled={!item.id.trim()}
                    onClick={() => setFindingId(item.id)}
                  >
                    {t(disabled ? "rework.businessProcess.inspect" : "rework.businessProcess.edit")}
                  </Button>
                ),
              },
            ]}
          />
        </div>
      </section>
      {picking && (
        <EvidencePicker
          spaceId={spaceId}
          method={method}
          onClose={() => setPicking(false)}
          onAdd={(category, selected) => {
            const selectedIds = new Set(selected.map((item) => item.id));
            changeEvidence([
              ...input.evidence.filter(
                (item) =>
                  !selectedIds.has(item.id) &&
                  (method.evidence.find((spec) => spec.id === category)?.multiple || item.category !== category),
              ),
              ...selected.map((item) => ({ id: item.id, category, version: item.sha256 })),
            ]);
            onDocuments(
              selected.map((item) => ({ id: item.id, name: item.name, space_id: item.space_id, version: item.sha256 })),
            );
            setPicking(false);
          }}
        />
      )}
      {findingId !== null && (
        <FindingDialog
          key={findingId}
          disabled={disabled}
          criterion={criteria.find((item) => item.id === findingId)?.text ?? findingId}
          existing={input.analysis?.findings.find((item) => item.criterion_id === findingId)}
          evidence={input.evidence.map((item) => ({ id: item.id, name: documentName(item.id) }))}
          onClose={() => setFindingId(null)}
          onSave={(finding) => {
            onChange({
              ...input,
              analysis: {
                based_on: {
                  method_id: method.id,
                  method_version: method.version,
                  subject: input.subject,
                  evidence: input.evidence,
                  criteria_inventory: input.criteria_inventory,
                },
                findings: [
                  ...(analysisCurrent ? (input.analysis?.findings ?? []) : []).filter(
                    (item) => item.criterion_id !== findingId,
                  ),
                  { ...finding, criterion_id: findingId },
                ],
              },
            });
            setFindingId(null);
          }}
        />
      )}
    </>
  );
}

function EvidencePicker({
  spaceId,
  method,
  onClose,
  onAdd,
}: {
  spaceId: string;
  method: MethodDefinition;
  onClose: () => void;
  onAdd: (category: string, documents: Document[]) => void;
}) {
  const { t } = useTranslation();
  const [category, setCategory] = useState("");
  const [selection, setSelection] = useState<DocumentLibrarySelection>({ folderIds: [], documentIds: [] });
  const [documents, setDocuments] = useState<Record<string, Document>>({});
  const chosen = selection.documentIds.flatMap((id) => (documents[id] ? [documents[id]] : []));
  const spec = method.evidence.find((item) => item.id === category);
  const tooMany = spec && !spec.multiple && chosen.length > 1;
  return (
    <Dialog
      open
      title={t("rework.businessProcess.addEvidence")}
      confirmLabel={t("rework.businessProcess.adoptEvidence")}
      onConfirm={() => onAdd(category, chosen)}
      onCancel={onClose}
      confirmDisabled={!spec || chosen.length === 0 || chosen.length !== selection.documentIds.length || !!tooMany}
      maxWidth={800}
    >
      <div className={styles.stack}>
        <Select
          size="medium"
          label={t("rework.businessProcess.category")}
          value={category}
          onChange={setCategory}
          options={method.evidence.map((item) => ({ key: item.id, value: item.id, label: item.name }))}
        />
        {spec && !spec.multiple && <p className={styles.hint}>{t("rework.businessProcess.replaceSingleEvidence")}</p>}
        {tooMany && <p role="alert">{t("rework.businessProcess.oneDocument")}</p>}
        <div className={styles.picker}>
          <DocumentLibraryScopePicker
            spaceId={spaceId}
            value={selection}
            disableLibrarySelection
            onChange={setSelection}
            onDocumentMetadata={(resolved) =>
              setDocuments((current) => ({
                ...current,
                ...Object.fromEntries(resolved.map((item) => [item.id, item])),
              }))
            }
          />
        </div>
      </div>
    </Dialog>
  );
}

function FindingDialog({
  criterion,
  existing,
  evidence,
  disabled,
  onClose,
  onSave,
}: {
  criterion: string;
  existing: Finding | undefined;
  evidence: { id: string; name: string }[];
  disabled: boolean;
  onClose: () => void;
  onSave: (finding: Omit<Finding, "criterion_id">) => void;
}) {
  const { t } = useTranslation();
  const [result, setResult] = useState<Finding["result"] | "">(existing?.result ?? "");
  const [explanation, setExplanation] = useState(existing?.explanation ?? "");
  const [ids, setIds] = useState(existing?.evidence_ids ?? []);
  return (
    <Dialog
      open
      title={t("rework.businessProcess.finding")}
      confirmLabel={t(disabled ? "rework.businessProcess.done" : "rework.businessProcess.keepFinding")}
      onConfirm={() => (disabled ? onClose() : result && onSave({ result, explanation, evidence_ids: ids }))}
      onCancel={onClose}
      confirmDisabled={!disabled && (!result || !explanation.trim())}
      maxWidth={800}
    >
      <div className={styles.stack}>
        <p className={styles.text}>{criterion}</p>
        <Select
          size="medium"
          label={t("rework.businessProcess.result")}
          value={result}
          disabled={disabled}
          onChange={(value) => setResult(value)}
          options={(["supported", "gap", "uncertain"] as const).map((value) => ({
            key: value,
            value,
            label: t(`rework.businessProcess.results.${value}`),
          }))}
        />
        <TextArea
          label={t("rework.businessProcess.explanation")}
          value={explanation}
          disabled={disabled}
          rows={5}
          onChange={(event) => setExplanation(event.target.value)}
        />
        <p className={styles.hint}>{t("rework.businessProcess.citedEvidence")}</p>
        {evidence.map((item) => (
          <div key={item.id} className={styles.checkbox}>
            <Checkbox
              aria-label={item.name}
              checked={ids.includes(item.id)}
              disabled={disabled}
              onChange={(event) =>
                setIds(event.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id))
              }
            />
            <span>{item.name}</span>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
