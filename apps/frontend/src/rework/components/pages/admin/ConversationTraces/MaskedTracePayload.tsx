/* Copyright Thales 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  GetConversationTraceMaskedEvidenceApiArg,
  TraceMaskedHttpEndpoint,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ConversationTraces.module.css";
import TraceJson from "./TraceJson";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import { maskedTraceReplayBody, traceReplayAuth } from "./traceHttpReplay";

export function MaskedTracePayload({
  label,
  renderHttpRequestAction,
  ...request
}: GetConversationTraceMaskedEvidenceApiArg & {
  label?: string;
  renderHttpRequestAction?: (body: string, endpoint?: TraceMaskedHttpEndpoint) => ReactNode;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const query = enhancedControlPlaneApi.useGetConversationTraceMaskedEvidenceQuery(request, {
    refetchOnMountOrArgChange: true,
  });
  const evidence = query.currentData;
  useRefetchOnWindowFocus(query.refetch, false);
  if (query.error) return <p>{t("masking.unavailable")}</p>;
  if (!evidence) return <p role="status">{t("masking.loading")}</p>;
  const documents = Object.entries(evidence.documents ?? {});
  if (!documents.length) return <p>{t("masking.unavailable")}</p>;
  const endpoint = request.kind === "http" ? (evidence.http_endpoint ?? undefined) : undefined;
  const replayAuth = traceReplayAuth(endpoint?.replay_auth, endpoint?.bearer_replay);
  const replayGuidance =
    !endpoint || endpoint.path_masked
      ? "http.replay.maskedSetup"
      : replayAuth.scheme === "unknown"
        ? "http.replay.maskedAuthentication"
        : "http.replay.maskedValues";

  return (
    <div className={styles.httpContent}>
      {endpoint && (
        <div>
          <code className={styles.httpTarget}>
            {endpoint.method} {endpoint.target}
          </code>
          {endpoint.path_masked && <p className={styles.help}>{t("http.replay.maskedPath")}</p>}
        </div>
      )}
      <p className={styles.help}>{t(request.kind === "http" ? "masking.diagnosticJson" : "masking.description")}</p>
      {documents.map(([key, document]) => {
        const title = label ?? t("masking.documents." + key);
        const body = document.data;
        const code = JSON.stringify(body, null, 2);
        const httpRequest = request.kind === "http" && key === "request";
        const replayBody =
          httpRequest && renderHttpRequestAction && !document.unavailable ? maskedTraceReplayBody(document) : undefined;
        const action =
          httpRequest && !document.unavailable && body && typeof body === "object" && !Array.isArray(body)
            ? renderHttpRequestAction?.(replayBody ?? code, endpoint)
            : undefined;
        return (
          <section className={styles.httpPayload} key={key} aria-label={title}>
            <header>
              <h4>{title}</h4>
              {action}
            </header>
            {action && <p>{t(replayGuidance)}</p>}
            {action && replayAuth.scheme === "azure_apim" && <p>{t("http.replay.apimSetup")}</p>}
            {action && (endpoint?.path_masked || endpoint?.replay_requires_url) && <p>{t("http.replay.urlSetup")}</p>}
            {action && replayBody && <p>{t("http.replay.maskedToolSchemas")}</p>}
            {document.unavailable ? (
              <p>{t("masking.unavailable")}</p>
            ) : (
              <TraceJson
                code={code}
                label={title}
                annotations={document.annotations}
                modelRequest={request.kind === "model" && key === "model" ? "input" : httpRequest}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}
