// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { SessionAttachment } from "@rework/types/attachments";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import { useGetDocumentMetadataKnowledgeFlowV1DocumentsMetadataDocumentUidGetQuery as useDocumentMetadata } from "../../../../../slices/knowledgeFlow/knowledgeFlowOpenApi";
import type {
  ContentNotice,
  ContentPolicyContext,
  TraceFailureCategory,
} from "../../../../../slices/runtime/runtimeOpenApi";
import styles from "./ContentPolicyNotice.module.css";

const POLL_INTERVALS_MS = [1800, 2500, 3500, 5500, 8500, 13000];
const ANALYSIS_LIFETIME_MS = 90_000; // Matches the runtime's content policy job lifetime.

function DocumentName({ uid }: { uid: string }) {
  const { currentData, isFetching, isError } = useDocumentMetadata(
    { documentUid: encodeURIComponent(uid) },
    { refetchOnMountOrArgChange: true },
  );
  const identity = currentData?.identity;
  if (isFetching || isError || !identity || identity.document_uid !== uid) return null;
  return <li>{identity.title || identity.document_name}</li>;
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

function lookupUrl(messagesUrl: string | null | undefined, supportErrorRef: string | null | undefined, rank: number) {
  if (
    !messagesUrl ||
    !supportErrorRef ||
    !/^[0-9a-f]{32}$/.test(supportErrorRef) ||
    !Number.isInteger(rank) ||
    rank < 0
  )
    return null;
  if (!URL.canParse(messagesUrl, window.location.origin)) return null;
  const url = new URL(messagesUrl, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.endsWith("/messages")) return null;
  url.pathname = url.pathname.replace(/\/messages$/, `/content-notices/${rank}/${supportErrorRef}`);
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function ContentPolicyNotice({
  notice,
  context,
  sessionAttachments,
  messagesUrl,
  supportErrorRef,
  rank,
  timestamp,
}: {
  notice: ContentNotice;
  context?: ContentPolicyContext | null;
  sessionAttachments?: readonly SessionAttachment[];
  messagesUrl?: string | null;
  supportErrorRef?: string | null;
  rank: number;
  timestamp: string;
}) {
  const { t } = useTranslation();
  const card = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  const [enriched, setEnriched] = useState<{ url: string; notice: ContentNotice }>();
  const [documentsOpen, setDocumentsOpen] = useState(false);
  const url = lookupUrl(messagesUrl, supportErrorRef, rank);
  const result = url !== null && enriched?.url === url ? enriched.notice : undefined;
  const pending = notice.analysis_state === "pending" && result === undefined;
  const explanation = notice.analysis_state === "pending" ? result?.explanation : notice.explanation;
  useEffect(() => {
    if (!pending || !card.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [pending]);
  useEffect(() => {
    const deadline = Date.parse(timestamp) + ANALYSIS_LIFETIME_MS;
    if (!url || !pending || !visible || !Number.isFinite(deadline) || deadline <= Date.now()) return;
    const controller = new AbortController();
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || controller.signal.aborted) return;
      const delay = POLL_INTERVALS_MS[Math.min(attempt++, POLL_INTERVALS_MS.length - 1)];
      timer = setTimeout(poll, Math.min(delay, remaining));
    };
    const poll = async () => {
      try {
        await KeyCloakService.ensureFreshToken(30);
        if (controller.signal.aborted) return;
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${KeyCloakService.GetToken() ?? ""}` },
          signal: controller.signal,
          redirect: "error",
        });
        if (response.status === 401 || response.status === 403) return;
        if (response.ok) {
          const updated = (await response.json()) as ContentNotice | null;
          if (controller.signal.aborted) return;
          if (updated?.code === "content_policy_blocked" && updated.analysis_state !== "pending") {
            setEnriched({ url, notice: updated });
            return;
          }
        }
      } catch {
        // Keep the base notice while the optional result is unavailable.
      }
      schedule();
    };
    schedule();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [pending, timestamp, url, visible]);
  const message = `rework.contentPolicy.${notice.kind}` as const;
  const categories = notice.categories ?? [];
  const inputs = context?.evaluated_inputs ?? [];
  const uids = context?.related_document_uids ?? [];
  const origin = notice.origin ?? (context?.system_instructions_are_origin ? "system_instructions" : "unknown");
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
            : t(`${message}.description`)}
        </p>
        {notice.kind !== "model_refusal" && origin !== "tool" && <p>{t(`rework.contentPolicy.origin.${origin}`)}</p>}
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
        {(inputs.length > 0 || uids.length > 0) && (
          <details className={styles.context} onToggle={(event) => setDocumentsOpen(event.currentTarget.open)}>
            <summary>{t("rework.contentPolicy.context.title")}</summary>
            {inputs.length > 0 && (
              <ul className={styles.inputs}>
                {inputs.map((input) => (
                  <li key={input}>{t(`rework.contentPolicy.context.inputs.${input}`)}</li>
                ))}
              </ul>
            )}
            {uids.length > 0 && (
              <div className={styles.documents}>
                <span className={styles.label}>
                  {t(
                    notice.origin === "tool"
                      ? "rework.contentPolicy.context.blockedDocuments"
                      : "rework.contentPolicy.context.relatedDocuments",
                  )}
                </span>
                <p>{t("rework.contentPolicy.context.documentAccess")}</p>
                {documentsOpen && (
                  <ul className={styles.inputs}>
                    {uids.map((uid) => {
                      const attachment = sessionAttachments?.find((item) => item.documentUid === uid);
                      return attachment ? <li key={uid}>{attachment.name}</li> : <DocumentName key={uid} uid={uid} />;
                    })}
                  </ul>
                )}
              </div>
            )}
          </details>
        )}
        {explanation && (
          <p>
            {t("rework.contentPolicy.explanation", { category: t(`rework.contentPolicy.categories.${explanation}`) })}
          </p>
        )}
      </div>
    </section>
  );
}
