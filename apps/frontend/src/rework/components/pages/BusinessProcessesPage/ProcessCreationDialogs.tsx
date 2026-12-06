// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import TextInput from "@shared/atoms/TextInput/TextInput";
import Select from "@shared/molecules/Select/Select";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import {
  useBpCreateCaseMutation,
  useBpExamplesQuery,
  type MethodSource,
  type MethodDefinition,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  useCreateWikiPageMutation,
  useMySpacesQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import styles from "./BusinessProcessesPage.module.css";

export function CreateProcessCaseDialog({
  spaceId,
  methods,
  onClose,
  onCreated,
}: {
  spaceId: string;
  methods: MethodSource[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [version, setVersion] = useState("");
  const [methodId, setMethodId] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());
  const [create, state] = useBpCreateCaseMutation();
  const [error, setError] = useState("");
  const method = methods.find((item) => item.page_id === methodId);
  const createCase = async () => {
    if (!method) return;
    setError("");
    try {
      const result = await create({
        spaceId,
        createCase: {
          request_id: requestId,
          name: name.trim(),
          subject: { id: subject.trim(), version: version.trim() },
          method_source: { space_id: method.space_id, page_id: method.page_id, revision_id: method.revision_id },
        },
      }).unwrap();
      onCreated(result.id);
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <Dialog
      open
      title={t("rework.businessProcess.createCase")}
      confirmLabel={t("rework.businessProcess.createCase")}
      onConfirm={() => void createCase()}
      onCancel={onClose}
      busy={state.isLoading}
      confirmDisabled={!name.trim() || !subject.trim() || !version.trim() || !method}
      maxWidth={720}
    >
      <div className={styles.stack}>
        <TextInput
          label={t("rework.businessProcess.caseName")}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={200}
          required
        />
        <Select
          size="medium"
          label={t("rework.businessProcess.method")}
          value={methodId}
          onChange={setMethodId}
          options={methods.map((item) => ({
            key: item.page_id,
            value: item.page_id,
            label: `${item.title} · v${item.method.version}`,
          }))}
        />
        {method && <MethodSummary method={method.method} />}
        <div className={styles.fields}>
          <TextInput
            label={t("rework.businessProcess.subject")}
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            maxLength={200}
            required
          />
          <TextInput
            label={t("rework.businessProcess.version")}
            value={version}
            onChange={(event) => setVersion(event.target.value)}
            maxLength={200}
            required
          />
        </div>
        <p className={styles.hint}>{t("rework.businessProcess.freezeMethod")}</p>
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

export function ExampleMethodDialog({
  spaceId,
  onClose,
  onCreated,
}: {
  spaceId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useTranslation();
  const spaces = useMySpacesQuery().currentData;
  const project = spaces?.find((item) => item.id === spaceId);
  const teams = spaces?.filter((item) => item.kind === "team" && project?.path.includes(item.id)) ?? [];
  const [destination, setDestination] = useState(teams.length === 1 ? teams[0].id : "");
  const access = useSpaceAccess(destination || undefined, "write");
  const examples = useBpExamplesQuery({ spaceId });
  const [exampleId, setExampleId] = useState("");
  const [create, state] = useCreateWikiPageMutation();
  const [created, setCreated] = useState<{ space: string; slug: string } | null>(null);
  const [error, setError] = useState("");
  const example = examples.currentData?.find((item) => item.id === exampleId);
  const createExample = async () => {
    if (!example || !access.allowed) return;
    setError("");
    try {
      const warning = t("rework.businessProcess.exampleWarning");
      // JSON flow mappings are valid YAML. Only author this new envelope; never
      // reconstruct an existing Wiki page's frontmatter in the browser.
      const content = `---\ntype: procedure\ndescription: ${JSON.stringify(warning)}\nx-fred-method: ${JSON.stringify(example)}\n---\n\n# ${example.name}\n\n${warning}\n\n${example.analysis_instructions}\n\n${t("rework.businessProcess.exampleEditHelp")}`;
      const page = await create({
        spaceId: destination,
        createWikiPageRequest: {
          title: `${t("rework.businessProcess.examplePrefix")} - ${example.name}`,
          content_md: content,
        },
      }).unwrap();
      setCreated({ space: destination, slug: page.page.slug });
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <Dialog
      open
      title={t("rework.businessProcess.createExample")}
      confirmLabel={t(created ? "rework.businessProcess.done" : "rework.businessProcess.createExample")}
      onConfirm={() => (created ? onCreated() : void createExample())}
      onCancel={created ? onCreated : onClose}
      busy={state.isLoading}
      confirmDisabled={!created && (!example || !access.allowed)}
      maxWidth={720}
    >
      <div className={styles.stack}>
        <p className={styles.hint}>{t("rework.businessProcess.exampleWarning")}</p>
        {created ? (
          <Link className={styles.link} to={`/team/${created.space}/wiki/${created.slug}`}>
            {t("rework.businessProcess.editMethodWiki")}
          </Link>
        ) : (
          <>
            <Select
              size="medium"
              label={t("rework.businessProcess.methodSpace")}
              value={destination}
              onChange={setDestination}
              options={teams.map((team) => ({ key: team.id, value: team.id, label: team.name }))}
            />
            {(!teams.length || (destination && access.settled && !access.allowed)) && (
              <p role="status">{t("rework.businessProcess.wikiWriteRequired")}</p>
            )}
            <Select
              size="medium"
              label={t("rework.businessProcess.exampleMethod")}
              value={exampleId}
              onChange={setExampleId}
              options={(examples.currentData ?? []).map((item) => ({ key: item.id, value: item.id, label: item.name }))}
            />
            {example && <MethodSummary method={example} />}
            {examples.isError && <p role="alert">{t("rework.businessProcess.loadError")}</p>}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

function MethodSummary({ method }: { method: MethodDefinition }) {
  const { t } = useTranslation();
  const categoryName = (id: string) => method.evidence.find((item) => item.id === id)?.name ?? id;
  return (
    <div className={styles.stack}>
      <p className={styles.hint}>{method.analysis_instructions}</p>
      <p className={styles.hint}>{t("rework.businessProcess.decisionRole", { role: method.decision_role })}</p>
      <details>
        <summary>{t("rework.businessProcess.methodContents")}</summary>
        <div className={styles.picker}>
          <h3>{t("rework.businessProcess.evidence")}</h3>
          <ul>
            {method.evidence.map((item) => (
              <li key={item.id}>
                {item.name} · {t(item.required ? "rework.businessProcess.required" : "rework.businessProcess.optional")}
              </li>
            ))}
          </ul>
          <h3>{t("rework.businessProcess.criterionText")}</h3>
          {method.criteria.kind === "fixed" ? (
            <ul>
              {method.criteria.items.map((item) => (
                <li key={item.id}>
                  <strong>{item.id}</strong> · {item.text}{" "}
                  <span className={styles.hint}>({item.evidence.map(categoryName).join(", ")})</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.hint}>
              {t("rework.businessProcess.extractedCriteria", {
                source: categoryName(method.criteria.evidence),
                evidence: method.criteria.supporting_evidence.map(categoryName).join(", "),
              })}
            </p>
          )}
        </div>
      </details>
    </div>
  );
}
