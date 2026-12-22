// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import Button from "@shared/atoms/Button/Button";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import { useTranslation } from "react-i18next";
import type { ModelInventory, StoredModelOffer } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  runtimeApi,
  type ReasoningTestRequest,
  type TestReasoningApiResponse,
} from "../../../../../slices/runtime/runtimeOpenApi";
import { sameOriginDownloadUrl } from "../../../../../utils/downloadUtils";
import styles from "./ModelCatalog.module.css";

const key = "rework.admin.capabilities.organizationModels.metadata";
const probe = `${key}.probe`;

// As with conversation files, the pod's generated contract has a deployment-specific ingress.
const routed = runtimeApi.injectEndpoints({
  endpoints: (build) => ({
    testModelReasoning: build.mutation<TestReasoningApiResponse, { url: string; body: ReasoningTestRequest }>({
      query: ({ url, body }) => ({ url, body, method: "POST", redirect: "error" }),
      extraOptions: { retryUnauthorized: false },
    }),
  }),
});

const chatFormats = ["reasoning", "reasoning_content", "content_blocks"];

export function suggestReasoning(source: ModelInventory, offer: StoredModelOffer, enabled: boolean) {
  if (!enabled || !offer.uses?.chat || offer.wire === "rerank") return;
  const detected = offer.detected_metadata;
  const responses = offer.wire === "openai_responses";
  const host = new URL(source.api_root).hostname;
  const provider = responses
    ? "responses"
    : source.dialect === "mistral"
      ? "mistral"
      : host === "openrouter.ai"
        ? "openrouter"
        : host === "integrate.api.nvidia.com"
          ? "nvidia"
          : undefined;
  const fallback =
    provider &&
    {
      responses: "responses",
      mistral: "content_blocks",
      openrouter: "reasoning",
      nvidia: "reasoning_content",
    }[provider];
  const read = detected.reasoning_transport ?? fallback;
  const write = detected.reasoning_write_transport ?? read;
  const replay = detected.reasoning_replay ?? (responses ? "opaque_items" : "assistant_message");
  if (!read || !write) return;
  if (
    responses
      ? read !== "responses" || write !== "responses" || !["none", "opaque_items", "server_reference"].includes(replay)
      : !chatFormats.includes(read) || !chatFormats.includes(write) || !["none", "assistant_message"].includes(replay)
  )
    return;
  const origin = detected.reasoning_transport ? (detected.provenance?.reasoning_transport ?? "provider") : provider;
  return {
    read,
    write,
    replay,
    origin,
    detected: !!detected.reasoning_transport,
    replayDetected: !!detected.reasoning_replay,
  };
}

interface Props {
  source: ModelInventory;
  offer: StoredModelOffer;
  enabled: boolean;
  canTest: boolean;
  url?: string | null;
  body: ReasoningTestRequest;
  apply: (patch: Record<string, string>) => void;
}

export function ModelReasoningTest({ source, offer, enabled, canTest, url, body, apply }: Props) {
  const { t } = useTranslation();
  const [test, { data, isLoading, error }] = routed.useTestModelReasoningMutation();
  const suggestion = suggestReasoning(source, offer, enabled);
  const patch: Record<string, string> = {};
  if (suggestion) {
    // An explicit null is also a manual decision. Write already inherits Read.
    if (!offer.detected_metadata.reasoning_transport && !("reasoning_transport" in body.values))
      patch.reasoning_transport = suggestion.read;
    if (!offer.detected_metadata.reasoning_replay && !("reasoning_replay" in body.values))
      patch.reasoning_replay = suggestion.replay;
  }
  const route =
    url && url.endsWith("/agents/reasoning-test") && sameOriginDownloadUrl(url)?.pathname === url ? url : null;
  const available = route && canTest && enabled;
  const option = (value: string) => t(`${key}.options.${value}`);
  const result = isLoading ? undefined : data;
  const partial = result?.turns?.[0]?.received === "structured" && result.sent;
  return (
    <div className={styles.reasoningTest}>
      <div className={styles.reasoningActions}>
        {suggestion ? (
          <div className={styles.proposedSettings}>
            <div>
              <StatusBadge tone="info" label={t(`${probe}.${suggestion.detected ? "detected" : "suggested"}`)} />
              <span>
                {t(`${probe}.read`, {
                  origin: t(`${probe}.sources.${suggestion.origin}`),
                  read: option(suggestion.read),
                })}
              </span>
            </div>
            <div>
              <StatusBadge
                tone="neutral"
                label={t(`${probe}.${suggestion.replayDetected ? "detected" : "suggested"}`)}
              />
              <span>
                {t(`${probe}.exchange`, {
                  write: suggestion.read === suggestion.write ? t(`${key}.sameAsRead`) : option(suggestion.write),
                  replay: option(suggestion.replay),
                })}
              </span>
            </div>
          </div>
        ) : (
          <>
            <StatusBadge tone="neutral" label={t(`${probe}.unknown`)} />
            <span>{t(`${probe}.noSuggestion`)}</span>
          </>
        )}
        {suggestion && (
          <Button
            type="button"
            size="small"
            variant="text"
            color="primary"
            disabled={!Object.keys(patch).length || isLoading}
            onClick={() => apply(patch)}
          >
            {t(`${probe}.apply`)}
          </Button>
        )}
      </div>
      {suggestion && <span className={styles.hint}>{t(`${probe}.manual`)}</span>}
      <div className={styles.reasoningActions}>
        <Button
          type="button"
          size="small"
          color="primary"
          variant="outlined"
          disabled={!available || isLoading}
          onClick={() => {
            if (route) void test({ url: route, body });
          }}
        >
          {t(`${probe}.${isLoading ? "running" : "test"}`)}
        </Button>
        <span className={styles.hint}>{t(`${probe}.${available ? "cost" : "unavailable"}`)}</span>
      </div>
      <div className={styles.reasoningResult} role="status" aria-live="polite">
        {error && <span>{t(`${probe}.${"status" in error && error.status === 409 ? "stale" : "failed"}`)}</span>}
        {result && (
          <>
            <StatusBadge
              label={t(`${probe}.status.${result.status ?? "error"}`)}
              tone={result.status === "verified" ? "success" : "warning"}
            />
            {result.turns?.map((turn, index) => (
              <div key={index}>
                {t(`${probe}.turn`, {
                  number: index + 1,
                  received: t(`${probe}.received.${turn.received ?? "none"}`),
                  display: t(`${key}.${turn.displayable ? "yes" : "no"}`),
                })}
              </div>
            ))}
            <div>
              {t(`${probe}.${partial ? "partial" : "evidence"}`, {
                sent: t(`${key}.${result.sent ? "yes" : "no"}`),
                accepted:
                  result.accepted == null ? t(`${probe}.unconfirmed`) : t(`${key}.${result.accepted ? "yes" : "no"}`),
              })}
            </div>
            <span className={styles.hint}>{t(`${probe}.limit`)}</span>
          </>
        )}
      </div>
    </div>
  );
}
