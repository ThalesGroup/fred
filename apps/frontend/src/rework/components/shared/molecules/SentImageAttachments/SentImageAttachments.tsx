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

import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import type { AttachmentImagePreviewRequest } from "@core/utils/fetchAttachmentImagePreview";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { AttachmentImagePreview } from "../AttachmentImagePreview/AttachmentImagePreview";
import { useAttachmentPreviewUrl, type PreviewReads } from "../AttachmentImagePreview/useAttachmentPreviewUrl";
import { Dialog } from "../Dialog/Dialog";
import styles from "./SentImageAttachments.module.css";

export interface SentImage {
  id: string;
  name: string;
  preview?: AttachmentImagePreviewRequest;
  deleted: boolean;
}

function useInView(elementRef: RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!elementRef.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(elementRef.current);
    return () => observer.disconnect();
  }, [elementRef]);
  return visible;
}

function FanPhoto({
  image,
  reads,
  visible,
  position,
  count,
}: {
  image: SentImage;
  reads: PreviewReads;
  visible: boolean;
  position: number;
  count?: number;
}) {
  const url = useAttachmentPreviewUrl(image.preview, reads, visible && !image.deleted);
  const [broken, setBroken] = useState<string>();
  const thumbnail = url && url !== broken ? url : undefined;
  if (!thumbnail && !image.deleted) return null;

  return (
    <span className={styles.fanPhoto} data-position={position} aria-hidden="true">
      {image.deleted ? (
        position === 0 && <Icon type="broken_image" />
      ) : (
        <img src={thumbnail} alt="" onError={() => setBroken(thumbnail)} />
      )}
      {count !== undefined && <span className={styles.count}>{count}</span>}
    </span>
  );
}

function StripThumbnail({
  image,
  reads,
  selected,
  onSelect,
}: {
  image: SentImage;
  reads: PreviewReads;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  const visible = useInView(button);
  const url = useAttachmentPreviewUrl(image.preview, reads, (visible || selected) && !image.deleted);
  const [broken, setBroken] = useState<string>();
  useEffect(() => {
    if (selected) button.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);
  const unavailable = !image.preview || url === null || (url !== undefined && url === broken);
  const thumbnailLabel = t(
    image.deleted
      ? "chatbot.sentImageAttachments.selectDeleted"
      : unavailable
        ? "chatbot.sentImageAttachments.selectUnavailable"
        : "chatbot.sentImageAttachments.select",
    { name: image.name },
  );

  return (
    <button
      ref={button}
      type="button"
      className={styles.stripThumbnail}
      data-unavailable={image.deleted || unavailable || undefined}
      aria-label={thumbnailLabel}
      aria-pressed={selected}
      title={image.deleted || unavailable ? thumbnailLabel : image.name}
      onClick={onSelect}
    >
      {url && !unavailable ? (
        <img src={url} alt="" onError={() => setBroken(url)} />
      ) : (
        <Icon type={image.deleted || unavailable ? "broken_image" : "image"} />
      )}
    </button>
  );
}

interface FilmstripProps {
  images: readonly SentImage[];
  reads: PreviewReads;
  selectedIndex: number;
  onSelect: (id: string) => void;
}

function Filmstrip({ images, reads, selectedIndex, onSelect }: FilmstripProps) {
  const { t } = useTranslation();
  const previous = images[selectedIndex - 1];
  const next = images[selectedIndex + 1];

  return (
    <div className={styles.filmstrip}>
      <IconButton
        variant="icon"
        size="small"
        icon={{ category: "outlined", type: "chevron_left" }}
        aria-label={t("chatbot.sentImageAttachments.previous")}
        aria-disabled={!previous}
        onClick={() => {
          if (previous) onSelect(previous.id);
        }}
      />
      <ul className={styles.thumbnails} aria-label={t("chatbot.sentImageAttachments.label")}>
        {images.map((image, index) => (
          <li key={image.id}>
            <StripThumbnail
              image={image}
              reads={reads}
              selected={index === selectedIndex}
              onSelect={() => onSelect(image.id)}
            />
          </li>
        ))}
      </ul>
      <IconButton
        variant="icon"
        size="small"
        icon={{ category: "outlined", type: "chevron_right" }}
        aria-label={t("chatbot.sentImageAttachments.next")}
        aria-disabled={!next}
        onClick={() => {
          if (next) onSelect(next.id);
        }}
      />
    </div>
  );
}

export function SentImageAttachments({ images }: { images: readonly SentImage[] }) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const fanVisible = useInView(trigger);
  const reads = useRef<PreviewReads>(new Map());
  const [selectedId, setSelectedId] = useState<string>();
  const first = images[0];
  if (!first) return null;
  const multiple = images.length > 1;
  const allDeleted = images.every((image) => image.deleted);
  const covers = (allDeleted ? images : images.filter((image) => image.preview && !image.deleted)).slice(0, 3);
  const selectedIndex = images.findIndex((image) => image.id === selectedId);
  const selected = images[selectedIndex];
  const close = () => setSelectedId(undefined);
  const label = multiple
    ? t(allDeleted ? "chatbot.sentImageAttachments.openDeletedGallery" : "chatbot.sentImageAttachments.openGallery", {
        count: images.length,
      })
    : t(allDeleted ? "chatbot.sentImageAttachments.selectDeleted" : "chatbot.sentImageAttachments.open", {
        name: first.name,
      });

  return (
    <div className={styles.gallery} data-deleted={allDeleted || undefined} data-tour={TOUR_ANCHORS.chatSentImages}>
      {allDeleted && (
        <span className={styles.deletedLabel}>
          {t(multiple ? "chatbot.sentImageAttachments.allDeleted" : "chatbot.sentImageAttachments.deleted")}
        </span>
      )}
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        data-fan={multiple || undefined}
        aria-haspopup="dialog"
        aria-label={label}
        title={multiple ? label : first.name}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setSelectedId((covers[0] ?? first).id);
        }}
      >
        {covers.map((image, position) => (
          <FanPhoto
            key={`${image.id}/${image.preview?.documentUid ?? ""}`}
            image={image}
            reads={reads.current}
            visible={fanVisible}
            position={position}
            count={multiple ? images.length : undefined}
          />
        ))}
        <span className={styles.fallback} aria-hidden="true">
          {multiple ? label : first.name}
        </span>
      </button>
      {selected && (
        <Dialog
          open
          title={t("chatbot.sentImageAttachments.previewTitle")}
          titleAddon={
            <>
              <span className={styles.fileName} title={selected.name} aria-live="polite" aria-atomic="true">
                {selected.name}
              </span>
              {multiple && (
                <IconButton
                  variant="icon"
                  size="small"
                  icon={{ category: "outlined", type: "close" }}
                  aria-label={t("common.close")}
                  onClick={close}
                />
              )}
            </>
          }
          onCancel={close}
          onConfirm={close}
          confirmLabel=""
          cancelLabel={t("common.close")}
          hideConfirm
          hideCancel={multiple}
          dense
          maxWidth={1040}
          className={styles.previewDialog}
          scrollMode="children"
          footerStart={
            multiple ? (
              <Filmstrip images={images} reads={reads.current} selectedIndex={selectedIndex} onSelect={setSelectedId} />
            ) : undefined
          }
        >
          <div className={styles.stage}>
            <AttachmentImagePreview
              key={`${selected.id}/${selected.preview?.documentUid ?? ""}`}
              name={selected.name}
              preview={selected.preview}
              deleted={selected.deleted}
              reads={reads.current}
              className={styles.fullImage}
            />
          </div>
        </Dialog>
      )}
    </div>
  );
}
