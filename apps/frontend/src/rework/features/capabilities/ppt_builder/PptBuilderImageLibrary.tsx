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

// The image library (ZIP of pictograms and pictures): the platform's in the
// admin panel, the agent's own in its form. The agent's ZIP replaces the platform's.

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSelector } from "react-redux";
import Button from "@shared/atoms/Button/Button";
import Chip from "@shared/atoms/Chip/Chip.tsx";
import Icon from "@shared/atoms/Icon/Icon";
import { Spinner } from "@shared/atoms/Spinner/Spinner.tsx";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { handlePlatformAccessResponse } from "../../../../common/platformAccess";
import { KeyCloakService } from "../../../../security/KeycloakService";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { selectCapabilityBaseUrl, type CapabilityRoutingState } from "../../../../common/capabilityRoutingSlice";
import { useCapabilityRouted } from "../useCapabilityRouted";
import type { StagedAssetFile } from "../types";
import { CAPABILITY_ID } from "./api/pptBuilderCapabilityApi";
import {
  useDeletePptBuilderPlatformImagesMutation,
  useGetPptBuilderAgentImagesQuery,
  useGetPptBuilderPlatformImagesQuery,
  type ImageLibraryResponseRead,
} from "./api/pptBuilderCapabilityOpenApi";
import styles from "./PptBuilderTemplatePanel.module.css";

const K = "capability.ppt_builder.images";
export const IMAGES_SLOT = "images";
const IMAGES_SHA_KEY = "images_sha256";
const POLL_MS = 3000;

const MB = 1024 * 1024;

const preparing = (library?: ImageLibraryResponseRead) =>
  library?.replacement?.state === "pending" || library?.replacement?.state === "running";

interface LibraryProps {
  library?: ImageLibraryResponseRead;
  disabled: boolean;
  /** The chip when no library of this level is in place. */
  fallback: string;
  stagedName?: string;
  /** The upload limit, when no library of this card says it. */
  maxBytes?: number;
  onPick?: (file: File) => void;
  onRemove?: () => void;
}

/** The ZIP in use and its catalogue; a newer upload is shown apart, under it. */
function ImageLibrary({ library, disabled, fallback, stagedName, onPick, onRemove, ...props }: LibraryProps) {
  const { t } = useTranslation();
  const { showError } = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const name = library?.filename ?? null;
  const images = library?.images ?? [];
  const rejected = library?.rejected ?? [];
  const replacement = library?.replacement;
  const maxBytes = library?.max_upload_bytes ?? props.maxBytes;
  return (
    <div className={styles.settingCard}>
      <p className={styles.summary}>{t(`${K}.title`)}</p>
      <div className={styles.uploadRow}>
        {onPick && (
          <>
            <input
              ref={inputRef}
              className={styles.fileInput}
              type="file"
              accept=".zip"
              disabled={disabled}
              aria-label={t(`${K}.uploadAria`)}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                if (maxBytes && file.size > maxBytes) {
                  showError({ summary: t(`${K}.tooLarge`, { size: Math.round(maxBytes / MB) }) });
                  return;
                }
                onPick(file);
              }}
            />
            <Button
              color="primary"
              variant="outlined"
              size="small"
              disabled={disabled}
              icon={{ category: "outlined", type: "upload" }}
              onClick={() => inputRef.current?.click()}
            >
              {t(name || stagedName ? `${K}.replace` : `${K}.upload`)}
            </Button>
          </>
        )}
        <Chip
          label={stagedName ?? name ?? fallback}
          leading={<Icon category="outlined" type="image" />}
          onRemove={(stagedName ?? name) && onRemove && !disabled ? onRemove : undefined}
          removeAriaLabel={t(`${K}.remove`)}
        />
      </div>
      {onPick && maxBytes ? (
        <p className={styles.status}>{t(`${K}.limit`, { size: Math.round(maxBytes / MB) })}</p>
      ) : null}
      {stagedName ? (
        <p className={styles.status}>{t(`${K}.staged`, { name: stagedName })}</p>
      ) : preparing(library) ? (
        <p className={styles.status} role="status">
          <Spinner size={16} /> {t(`${K}.replacementPreparing`, { name: replacement?.filename })}
        </p>
      ) : replacement?.state === "failed" ? (
        <p className={styles.error} role="alert">
          {t(`${K}.replacementFailed`, { name: replacement.filename })} {replacement.error}
        </p>
      ) : null}
      {images.length > 0 && (
        <details>
          <summary className={styles.summary}>{t(`${K}.count`, { count: images.length })}</summary>
          <ul>
            {images.map((image) => (
              <li key={image.path}>{image.path}</li>
            ))}
          </ul>
        </details>
      )}
      {rejected.length > 0 && (
        <details>
          <summary className={styles.error}>{t(`${K}.rejected`, { count: library?.rejected_count ?? 0 })}</summary>
          <ul>
            {rejected.map((item) => (
              <li key={item.name} title={item.reason}>
                {item.name} — {item.code ? t(`${K}.reasons.${item.code}`) : item.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// Multipart upload: the sanctioned raw-fetch exception, typed with the generated response.
async function uploadPlatformImages(baseUrl: string, file: File): Promise<ImageLibraryResponseRead> {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`${baseUrl}/platform/images`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${KeyCloakService.GetToken() ?? ""}` },
    body: form,
  });
  await handlePlatformAccessResponse(response);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    throw new Error(typeof body?.detail === "string" ? body.detail : "");
  }
  return (await response.json()) as ImageLibraryResponseRead;
}

export function PptBuilderPlatformImages({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation();
  const { showError } = useToast();
  const routed = useCapabilityRouted(CAPABILITY_ID);
  const baseUrl = useSelector((state: { capabilityRouting: CapabilityRoutingState }) =>
    selectCapabilityBaseUrl(state, CAPABILITY_ID),
  );
  const [polling, setPolling] = useState(false);
  const query = useGetPptBuilderPlatformImagesQuery(undefined, {
    skip: !routed,
    pollingInterval: polling ? POLL_MS : 0,
  });
  const [reset, { isLoading: resetting }] = useDeletePptBuilderPlatformImagesMutation();
  const [uploading, setUploading] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  if (polling !== preparing(query.data)) setPolling(preparing(query.data));
  if (query.isError) return null; // no shared preparation on this server

  const handlePick = async (file: File) => {
    if (!baseUrl) return;
    setUploading(true);
    try {
      await uploadPlatformImages(baseUrl, file);
      await query.refetch();
    } catch (error) {
      showError({ summary: t(`${K}.uploadError`), detail: error instanceof Error ? error.message : "" });
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <ImageLibrary
        library={query.data}
        disabled={!canManage || uploading || resetting}
        fallback={t(`${K}.none`)}
        onPick={canManage ? (file) => void handlePick(file) : undefined}
        onRemove={canManage ? () => setConfirmRemove(true) : undefined}
      />
      <ConfirmationDialog
        open={confirmRemove}
        title={t(`${K}.removeConfirm.title`)}
        message={t(`${K}.removeConfirm.message`, { name: query.data?.filename })}
        confirmLabel={t(`${K}.removeConfirm.confirm`)}
        cancelLabel={t(`${K}.removeConfirm.cancel`)}
        criticalAction
        onConfirm={() => {
          setConfirmRemove(false);
          void reset().then(() => query.refetch());
        }}
        onCancel={() => setConfirmRemove(false)}
      />
    </>
  );
}

interface AgentProps {
  teamId?: string | null;
  agentInstanceId?: string | null;
  disabled: boolean;
  configValues: Record<string, unknown>;
  onConfigChange: (key: string, value: unknown) => void;
  assetFiles: Record<string, StagedAssetFile | undefined>;
  onAssetFileChange: (slotKey: string, file: StagedAssetFile | null) => void;
  /** The agent has its own template: without its own ZIP it gets no image. */
  ownTemplate: boolean;
}

export function PptBuilderAgentImages(props: AgentProps) {
  const { t } = useTranslation();
  const { teamId, agentInstanceId, configValues, assetFiles } = props;
  const routed = useCapabilityRouted(CAPABILITY_ID);
  const saved = typeof configValues[IMAGES_SHA_KEY] === "string";
  const staged = assetFiles[IMAGES_SLOT];
  const [polling, setPolling] = useState(false);
  const own = useGetPptBuilderAgentImagesQuery(
    { instanceId: agentInstanceId ?? "", teamId: teamId ?? "" },
    { skip: !routed || !saved || !agentInstanceId || !teamId, pollingInterval: polling ? POLL_MS : 0 },
  );
  // Also read for its upload limit, so the card shows it before any agent ZIP.
  const platform = useGetPptBuilderPlatformImagesQuery(undefined, { skip: !routed });
  if (polling !== preparing(own.data)) setPolling(preparing(own.data));
  if (own.isError || platform.isError) return null; // no shared preparation on this server

  const fallback = props.ownTemplate
    ? t(`${K}.noneWithOwnTemplate`)
    : t(`${K}.platformApplies`, { count: platform.data?.images?.length ?? 0 });
  return (
    <ImageLibrary
      library={saved ? own.data : undefined}
      disabled={props.disabled}
      fallback={fallback}
      stagedName={staged instanceof File ? staged.name : undefined}
      maxBytes={platform.data?.max_upload_bytes}
      onPick={(file) => props.onAssetFileChange(IMAGES_SLOT, file)}
      onRemove={() =>
        staged ? props.onAssetFileChange(IMAGES_SLOT, null) : props.onConfigChange(IMAGES_SHA_KEY, null)
      }
    />
  );
}
