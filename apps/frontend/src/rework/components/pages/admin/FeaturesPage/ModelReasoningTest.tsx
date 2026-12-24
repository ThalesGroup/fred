// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { skipToken } from "@reduxjs/toolkit/query";
import Button from "@shared/atoms/Button/Button";
import Disclosure from "@shared/atoms/Disclosure/Disclosure";
import { MaterialIcon } from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import { useTranslation } from "react-i18next";
import type { ModelInventory, StoredModelOffer } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  runtimeApi,
  type ReasoningFormatResult,
  type ReasoningPreview,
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
    previewModelReasoning: build.query<ReasoningFormatResult, { url: string; body: ReasoningPreview }>({
      query: ({ url, body }) => ({ url: `${url}/preview`, body, method: "POST", redirect: "error" }),
    }),
    testModelReasoning: build.mutation<TestReasoningApiResponse, { url: string; body: ReasoningTestRequest }>({
      query: ({ url, body }) => ({ url, body, method: "POST", redirect: "error" }),
      extraOptions: { retryUnauthorized: false },
    }),
  }),
});

function probeRoute(url?: string | null) {
  return url?.endsWith("/agents/reasoning-test") && sameOriginDownloadUrl(url)?.pathname === url ? url : null;
}

export function useReasoningPreview(
  url: string | null | undefined,
  source: ModelInventory | undefined,
  offer: StoredModelOffer,
  settings: Pick<
    ReasoningPreview,
    "reasoning" | "reasoning_transport" | "reasoning_write_transport" | "reasoning_replay"
  >,
) {
  const route = probeRoute(url);
  return routed.usePreviewModelReasoningQuery(
    route && source && offer.wire !== "rerank"
      ? {
          url: route,
          body: {
            hostname: new URL(source.api_root).hostname,
            dialect: source.dialect,
            wire: offer.wire,
            upstream_model_id: offer.upstream_model_id,
            ...settings,
          },
        }
      : skipToken,
  );
}

export function probeTarget(organizationId: string, source: ModelInventory, offer: StoredModelOffer) {
  return {
    organization_id: organizationId,
    key: { source_id: offer.source_id, upstream_model_id: offer.upstream_model_id },
    source_revision: source.observation.source_revision,
    snapshot_revision: source.observation.snapshot_revision,
    metadata_revision: offer.metadata_revision,
  };
}

export function ModelConnectionTest({
  target,
  url,
  disabled,
}: {
  target: ReturnType<typeof probeTarget>;
  url?: string | null;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [test, { data, isLoading, error }] = routed.useTestModelReasoningMutation();
  const route = probeRoute(url);
  const available = route && !disabled;
  const status = !isLoading && available ? data?.status : undefined;
  const success = status === "pong" || status === "message_received";
  const failed = !isLoading && available && (error || (data && !success));
  const result = error
    ? "status" in error && error.status === 409
      ? "stale"
      : "failed"
    : status
      ? `status.${status}`
      : undefined;
  const action = t(`${probe}.connect`, { name: target.key.upstream_model_id });
  const detail = isLoading ? "running" : !available ? "connectionUnavailable" : result;
  return (
    <IconButton
      variant="icon"
      size="small"
      icon={{ category: "outlined", type: success ? "check_circle" : failed ? "error" : "send" }}
      color={success ? "success" : failed ? "error" : "on-surface-retreat"}
      title={[action, detail && t(`${probe}.${detail}`)].filter(Boolean).join(" · ")}
      loading={isLoading}
      disabled={!available}
      onClick={() => {
        if (route) void test({ url: route, body: { ...target, connection_only: true, values: {} } });
      }}
    />
  );
}

const chatFormats = ["reasoning", "reasoning_content", "content_blocks"];

export function thinkingPath(format: unknown, write = false) {
  if (typeof format !== "string") return;
  if (write && format === "opaque_items") return "input[].encrypted_content";
  if (write && format === "server_reference") return "previous_response_id";
  if (format === "opaque") return write ? undefined : "output[].encrypted_content";
  if (format === "responses") return write ? undefined : "output[]";
  if (format === "text_tags") return write ? undefined : "choices[0].delta.content";
  if (!chatFormats.includes(format) && !format.startsWith("field:")) return;
  const field = format === "content_blocks" ? "content[]" : format.replace(/^field:/, "");
  if (field) return `${write ? "messages[]" : "choices[0].delta"}.${field}`;
}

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
  const replay = detected.reasoning_replay ?? "auto";
  if (!read || !write) return;
  if (
    responses
      ? read !== "responses" ||
        write !== "responses" ||
        !["auto", "none", "opaque_items", "server_reference"].includes(replay)
      : !chatFormats.includes(read) ||
        !chatFormats.includes(write) ||
        !["auto", "none", "assistant_message"].includes(replay)
  )
    return;
  const origin = detected.reasoning_transport ? (detected.provenance?.reasoning_transport ?? "provider") : provider;
  return {
    read,
    write,
    replay,
    origin,
    detected: !!detected.reasoning_transport,
  };
}

interface Props {
  source: ModelInventory;
  offer: StoredModelOffer;
  enabled: boolean;
  canTest: boolean;
  url?: string | null;
  body: ReasoningTestRequest;
  effective?: ReasoningFormatResult;
  resolving?: boolean;
  apply: (patch: Record<string, string>, detected: boolean) => void;
}

export function ModelReasoningTest({ source, offer, enabled, canTest, url, body, effective, resolving, apply }: Props) {
  const { t } = useTranslation();
  const [test, { data, isLoading, error, originalArgs }] = routed.useTestModelReasoningMutation();
  const route = probeRoute(url);
  const available = route && canTest && enabled;
  const responses = offer.wire === "openai_responses";
  const result = isLoading || error ? undefined : data;
  const received = result?.turns?.[0]?.received;
  const current = { ...offer.detected_metadata, ...body.values };
  const currentRead = effective ? effective.read_transport : current.reasoning_transport;
  const read = received === "custom" ? currentRead : received;
  const path = thinkingPath(read);
  const detected = result?.status === "detected";
  const detecting = originalArgs?.body.detect_only;
  const suggestion = suggestReasoning(source, offer, enabled && !resolving);
  const patch: Record<string, string> = {};
  // Only an explicit click on the observed format can replace a previous read choice.
  const locked = offer.detected_metadata.provenance?.reasoning_transport === "provider";
  const sameRead = detected && !!read && read === currentRead;
  const sameFields = sameRead && effective?.target === read;
  if (detected && read && path && !locked && !sameRead) patch.reasoning_transport = read;
  else if (!detected && suggestion && !currentRead && !("reasoning_transport" in body.values))
    patch.reasoning_transport = suggestion.read;
  const conflict = detected && locked && !sameRead;
  if (
    (suggestion || detected) &&
    !conflict &&
    (!effective?.target || patch.reasoning_transport) &&
    !current.reasoning_replay &&
    !("reasoning_replay" in body.values)
  )
    patch.reasoning_replay = suggestion?.replay ?? "auto";
  const proposedWrite = thinkingPath(current.reasoning_write_transport ?? read, true);
  // On a fresh Responses offer, exercise the suggestion without saving or enabling replay for chats.
  const preview =
    responses &&
    patch.reasoning_replay === "auto" &&
    (!current.reasoning_transport || current.reasoning_transport === "responses") &&
    (!current.reasoning_write_transport || current.reasoning_write_transport === "responses");
  const changes = [
    patch.reasoning_transport &&
      (responses
        ? t(`${probe}.summary`)
        : t(`${probe}.read`, { read: t(`${key}.options.${patch.reasoning_transport}`) })),
    patch.reasoning_replay && t(`${key}.options.${responses ? "opaque_items" : patch.reasoning_replay}`),
  ].filter(Boolean);
  const status =
    responses && result?.status === "verified"
      ? result.sent_path === "previous_response_id"
        ? "referenceVerified"
        : "transportVerified"
      : result?.status === "missing" && received === "tokens_only"
        ? "tokensOnly"
        : responses && result?.status === "missing" && received === "responses"
          ? "noEncryptedBlock"
          : result?.status;
  const success = result?.status === "verified" || detected || result?.status === "received";
  const recalls = [
    { mode: "withThinking", result: result?.recall_with_thinking, expected: "exact" },
    { mode: "withoutThinking", result: result?.recall_without_thinking, expected: "absent" },
  ];
  return (
    <div className={styles.reasoningTest}>
      {!detected && suggestion && changes.length > 0 && (
        <div className={styles.reasoningActions}>
          <div className={styles.proposedSettings}>
            <span>
              {t(`${probe}.suggested`, { origin: t(`${probe}.sources.${suggestion.origin}`) })} · {changes.join(" · ")}
            </span>
            <span className={styles.hint}>{t(`${probe}.manual`)}</span>
          </div>
          <Button
            type="button"
            size="small"
            variant="text"
            color="primary"
            disabled={isLoading}
            onClick={() => apply(patch, false)}
          >
            {t(`${probe}.apply`)}
          </Button>
        </div>
      )}
      {!responses && (
        <div className={styles.reasoningActions}>
          <Button
            type="button"
            size="small"
            color="primary"
            variant="outlined"
            disabled={!available || isLoading}
            onClick={() => {
              if (route) void test({ url: route, body: { ...body, detect_only: true } });
            }}
          >
            {t(`${probe}.${isLoading && detecting ? "running" : "detect"}`)}
          </Button>
          <span className={styles.hint}>{t(`${probe}.detectCost`)}</span>
        </div>
      )}
      <div className={styles.reasoningActions}>
        <Button
          type="button"
          size="small"
          color="primary"
          variant="outlined"
          disabled={!available || isLoading}
          onClick={() => {
            if (route)
              void test({ url: route, body: preview ? { ...body, values: { ...body.values, ...patch } } : body });
          }}
        >
          {t(`${probe}.${isLoading && !detecting ? "running" : preview ? "preview" : "test"}`)}
        </Button>
        <span className={styles.hint}>
          {resolving
            ? t(`${key}.resolving`)
            : t(
                `${probe}.${!available ? "unavailable" : preview ? "previewCost" : responses ? "responsesCost" : "cost"}`,
              )}
        </span>
      </div>
      <div className={styles.reasoningResult} role="status" aria-live="polite">
        {error && <span>{t(`${probe}.${"status" in error && error.status === 409 ? "stale" : "failed"}`)}</span>}
        {result && (
          <>
            {success ? (
              <strong className={styles.reasoningSuccess}>
                <MaterialIcon type="check_circle" />
                {t(`${probe}.status.${sameFields ? "alreadyUsed" : sameRead ? "alreadyRead" : status}`)}
              </strong>
            ) : (
              <StatusBadge label={t(`${probe}.status.${status ?? "error"}`)} tone="warning" />
            )}
            {path && (
              <span>
                {t(`${probe}.receivedPath`)} <code>{path}</code>
              </span>
            )}
            {result.sent_path && (
              <span>
                {t(`${probe}.sentPath`)} <code>{result.sent_path}</code>
              </span>
            )}
            {detected && (
              <>
                {sameFields ? (
                  <span>
                    {t(`${probe}.activeWrite`)} <code>{proposedWrite}</code>
                  </span>
                ) : conflict ? (
                  <span>{t(`${probe}.locked`)}</span>
                ) : (
                  proposedWrite && (
                    <span>
                      {t(`${probe}.${current.reasoning_write_transport ? "keptWrite" : "proposedWrite"}`)}{" "}
                      <code>{proposedWrite}</code>
                    </span>
                  )
                )}
                {!conflict && (
                  <span className={styles.hint}>
                    {t(
                      `${probe}.${sameFields ? "unchanged" : current.reasoning_replay === "none" ? "replayOff" : "unverified"}`,
                    )}
                  </span>
                )}
                {changes.length > 0 && (
                  <Button
                    type="button"
                    size="small"
                    color="primary"
                    variant="outlined"
                    onClick={() => apply(patch, true)}
                  >
                    {t(`${probe}.${sameRead ? "enableReplay" : "applyDetected"}`)}
                  </Button>
                )}
              </>
            )}
            {responses && result.status === "verified" && (
              <span className={styles.hint}>{t(`${probe}.transportOnly`)}</span>
            )}
            {recalls.some((recall) => recall.result) &&
              recalls.map(({ mode, result: reply, expected }) => {
                const matched = reply === expected;
                const label = matched && reply === "absent" ? "expectedAbsence" : (reply ?? "pending");
                return (
                  <StatusBadge
                    key={mode}
                    tone={!reply ? "neutral" : matched ? "success" : "error"}
                    label={`${t(`${probe}.${mode}`)} · ${t(`${probe}.recall.${label}`)}`}
                  />
                );
              })}
            {result.tools_declared && <span className={styles.hint}>{t(`${probe}.toolsDeclared`)}</span>}
            {result.sent && !success && result.status !== "recall_failed" && (
              <span>
                {t(`${probe}.evidence`, {
                  sent: t(`${key}.yes`),
                  accepted:
                    result.accepted == null ? t(`${probe}.unconfirmed`) : t(`${key}.${result.accepted ? "yes" : "no"}`),
                })}
              </span>
            )}
            {!!result.turns?.length && !detected && (
              <Disclosure title={t(`${probe}.details`)}>
                {result.turns.map((turn, index) => (
                  <div key={index}>
                    {t(`${probe}.turn`, {
                      number: index + 1,
                      received: t(`${probe}.received.${turn.received ?? "none"}`),
                      display: t(`${key}.${turn.displayable ? "yes" : "no"}`),
                    })}
                  </div>
                ))}
              </Disclosure>
            )}
          </>
        )}
      </div>
    </div>
  );
}
