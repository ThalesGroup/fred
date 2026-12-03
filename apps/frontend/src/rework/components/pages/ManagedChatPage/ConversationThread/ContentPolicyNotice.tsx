// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0.

import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { SessionAttachment } from "@rework/types/attachments";
import { readOnce } from "@rework/core/utils/readOnce";
import { useLazyGetDocumentMetadataKnowledgeFlowV1DocumentsMetadataDocumentUidGetQuery as useDocumentMetadata } from "../../../../../slices/knowledgeFlow/knowledgeFlowOpenApi";
import type {
  ContentNotice,
  ContentPolicyContext,
  ChatMetadata,
  TraceFailureCategory,
} from "../../../../../slices/runtime/runtimeOpenApi";
import styles from "./ContentPolicyNotice.module.css";

function DocumentName({ uid }: { uid: string }) {
  const [loadMetadata] = useDocumentMetadata();
  const [name, setName] = useState<string>();
  useEffect(() => {
    let active = true;
    void readOnce(({ forceRefetch }) => loadMetadata({ documentUid: encodeURIComponent(uid) }, !forceRefetch)).then(
      ({ identity }) => {
        if (active && identity.document_uid === uid) setName(identity.title || identity.document_name);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [loadMetadata, uid]);
  return name ? <li>{name}</li> : null;
}

export function TechnicalFailureNotice({ category }: { category?: TraceFailureCategory | null }) {
  const { t } = useTranslation();
  return (
    <section className={styles.notice} role="alert">
      <span className={styles.icon}>
        <Icon type="error" />
      </span>
      <div className={styles.body}>
        <h2>{t("rework.contentPolicy.technical.title")}</h2>
        <p>
          {t(
            category === "http_400"
              ? "rework.contentPolicy.technical.badRequest"
              : "rework.contentPolicy.technical.description",
          )}
        </p>
      </div>
    </section>
  );
}

export function ContentPolicyNotice({
  notice,
  context,
  reason,
  explanation,
  sessionAttachments,
}: {
  notice: ContentNotice;
  context?: ContentPolicyContext | null;
  reason?: ChatMetadata["content_policy_reason"];
  explanation?: ChatMetadata["content_policy_explanation"];
  sessionAttachments?: readonly SessionAttachment[];
}) {
  const { t } = useTranslation();
  const card = useRef<HTMLElement>(null);
  const documentLabelId = useId();
  const [documentsVisible, setDocumentsVisible] = useState(
    typeof window !== "undefined" && typeof IntersectionObserver === "undefined",
  );
  const uids = context?.related_document_uids ?? [];
  const hasDocuments = uids.length > 0;
  useEffect(() => {
    if (!hasDocuments || documentsVisible || !card.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setDocumentsVisible(true);
    });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [documentsVisible, hasDocuments]);
  const message = `rework.contentPolicy.${notice.kind}` as const;
  const categories = notice.categories ?? [];
  const origin = notice.origin ?? (context?.system_instructions_are_origin ? "system_instructions" : "unknown");
  const isThalesBlock = reason === "thales_data_protection";
  let cause: string | undefined;
  if (isThalesBlock) {
    cause = t("rework.contentPolicy.origin.unknown");
  } else if (notice.kind !== "model_refusal" && origin !== "tool") {
    const possibleCauses = (context?.evaluated_inputs ?? []).map((input) =>
      t(`rework.contentPolicy.context.inputs.${input}`),
    );
    if (hasDocuments) possibleCauses.push(t("rework.contentPolicy.context.documents", { count: uids.length }));
    const lastCause = possibleCauses.pop();
    const inputs = possibleCauses.length
      ? t("rework.contentPolicy.context.alternatives", { others: possibleCauses.join(", "), last: lastCause })
      : lastCause;
    cause =
      origin === "unknown" && inputs
        ? t("rework.contentPolicy.context.possibleCause", { inputs })
        : t(`rework.contentPolicy.origin.${origin}`);
  }
  return (
    <section className={styles.notice} ref={card} role="alert">
      <span className={styles.icon}>
        <Icon type="error" />
      </span>
      <div className={styles.body}>
        <h2>{t(`${message}.title`)}</h2>
        <p>
          {notice.origin === "tool"
            ? context?.tool_name
              ? t("rework.contentPolicy.toolDescriptionNamed", { name: context.tool_name })
              : t("rework.contentPolicy.toolDescription")
            : isThalesBlock
              ? t("rework.contentPolicy.thalesDataProtection")
              : t(`${message}.description`)}
        </p>
        {cause && <p>{cause}</p>}
        {isThalesBlock && explanation && <p>{t(`rework.contentPolicy.explanation.${explanation}`)}</p>}
        {documentsVisible && hasDocuments && (
          <div className={styles.documentContext}>
            <p className={styles.label} id={documentLabelId}>
              {t(
                origin === "tool"
                  ? "rework.contentPolicy.context.blockedDocuments"
                  : "rework.contentPolicy.context.relatedDocuments",
              )}
            </p>
            <ul className={styles.documents} aria-labelledby={documentLabelId}>
              {uids.map((uid) => {
                const attachment = sessionAttachments?.find((item) => item.documentUid === uid);
                return attachment ? <li key={uid}>{attachment.name}</li> : <DocumentName key={uid} uid={uid} />;
              })}
            </ul>
          </div>
        )}
        {categories.length > 0 && (
          <div className={styles.fact}>
            <span className={styles.label}>{t("rework.contentPolicy.filtersLabel")}</span>
            <ul className={styles.tags}>
              {categories.map((category) => (
                <li key={category}>{t(`rework.contentPolicy.categories.${category}`)}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
