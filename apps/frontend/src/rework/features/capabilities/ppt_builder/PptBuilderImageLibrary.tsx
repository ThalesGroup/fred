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

// The company image library (ZIP of pictograms and pictures): the platform's in the
// admin panel, the agent's own in its form. The agent's ZIP replaces the platform's.

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSelector } from "react-redux";
import Button from "@shared/atoms/Button/Button";
import Chip from "@shared/atoms/Chip/Chip.tsx";
import Icon from "@shared/atoms/Icon/Icon";
import { Spinner } from "@shared/atoms/Spinner/Spinner.tsx";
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
  type ImageLibraryResponse,
} from "./api/pptBuilderCapabilityOpenApi";
import styles from "./PptBuilderTemplatePanel.module.css";

const K = "capability.ppt_builder.images";
export const IMAGES_SLOT = "images";
const IMAGES_SHA_KEY = "images_sha256";
const POLL_MS = 3000;

const preparing = (library?: ImageLibraryResponse) => library?.state === "pending" || library?.state === "running";

interface LibraryProps {
  library?: ImageLibraryResponse;
  disabled: boolean;
  /** The chip when no library of this level is in place. */
  fallback: string;
  stagedName?: string;
  onPick?: (file: File) => void;
  onRemove?: () => void;
}

function ImageLibrary({ library, disabled, fallback, stagedName, onPick, onRemove }: LibraryProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const name = stagedName ?? library?.filename ?? null;
  const images = library?.images ?? [];
  const rejected = library?.rejected ?? [];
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
                if (file) onPick(file);
                event.target.value = "";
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
              {t(name ? `${K}.replace` : `${K}.upload`)}
            </Button>
          </>
        )}
        <Chip
          label={name ?? fallback}
          leading={<Icon category="outlined" type="image" />}
          onRemove={name && onRemove && !disabled ? onRemove : undefined}
          removeAriaLabel={t(`${K}.remove`)}
        />
      </div>
      {stagedName ? (
        <p className={styles.status}>{t(`${K}.staged`)}</p>
      ) : preparing(library) ? (
        <p className={styles.status} role="status">
          <Spinner size={16} /> {t(`${K}.preparing`)}
        </p>
      ) : library?.state === "failed" ? (
        <p className={styles.error} role="alert">
          {t(`${K}.failed`)} {library.error}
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
              <li key={item.name}>
                {item.name} — {item.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// Multipart upload: the sanctioned raw-fetch exception, typed with the generated response.
async function uploadPlatformImages(baseUrl: string, file: File): Promise<ImageLibraryResponse> {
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
  return (await response.json()) as ImageLibraryResponse;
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
    <ImageLibrary
      library={query.data}
      disabled={!canManage || uploading || resetting}
      fallback={t(`${K}.none`)}
      onPick={canManage ? (file) => void handlePick(file) : undefined}
      onRemove={canManage ? () => void reset().then(() => query.refetch()) : undefined}
    />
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
  const platform = useGetPptBuilderPlatformImagesQuery(undefined, {
    skip: !routed || saved || !!staged || props.ownTemplate,
  });
  if (polling !== preparing(own.data)) setPolling(preparing(own.data));
  if (own.isError || platform.isError) return null; // no shared preparation on this server

  const fallback = props.ownTemplate
    ? t(`${K}.noneWithOwnTemplate`)
    : t(`${K}.platformApplies`, { count: platform.data?.images?.length ?? 0 });
  return (
    <ImageLibrary
      library={saved && !staged ? own.data : undefined}
      disabled={props.disabled}
      fallback={fallback}
      stagedName={staged instanceof File ? staged.name : undefined}
      onPick={(file) => props.onAssetFileChange(IMAGES_SLOT, file)}
      onRemove={() =>
        staged ? props.onAssetFileChange(IMAGES_SLOT, null) : props.onConfigChange(IMAGES_SHA_KEY, null)
      }
    />
  );
}
