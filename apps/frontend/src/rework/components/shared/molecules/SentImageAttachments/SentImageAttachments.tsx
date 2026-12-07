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
import IconButton from "@shared/atoms/IconButton/IconButton";
import {
  fetchAttachmentImagePreview,
  type AttachmentImagePreviewRequest,
} from "@core/utils/fetchAttachmentImagePreview";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { Dialog } from "../Dialog/Dialog";
import styles from "./SentImageAttachments.module.css";

interface SentImage {
  id: string;
  name: string;
  preview: AttachmentImagePreviewRequest;
}

interface PreviewRead {
  controller: AbortController;
  result: Promise<string>;
  readers: number;
  objectUrl?: string;
}

type PreviewReads = Map<string, PreviewRead>;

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

/** Share one private preview between the fan, thumbnail strip and selected image. */
function usePreviewUrl(
  { documentUid, sessionId }: AttachmentImagePreviewRequest,
  reads: PreviewReads,
  enabled: boolean,
) {
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    setUrl(undefined);
    if (!enabled) return;

    const key = `${sessionId}/${documentUid}`;
    let read = reads.get(key);
    if (!read) {
      const controller = new AbortController();
      const current: PreviewRead = {
        controller,
        readers: 0,
        result: fetchAttachmentImagePreview({ documentUid, sessionId }, controller.signal)
          .then((blob) => {
            controller.signal.throwIfAborted();
            current.objectUrl = URL.createObjectURL(blob);
            return current.objectUrl;
          })
          .catch((error: unknown) => {
            if (reads.get(key) === current) reads.delete(key);
            throw error;
          }),
      };
      reads.set(key, current);
      read = current;
    }

    let active = true;
    read.readers += 1;
    void read.result.then(
      (result) => {
        if (active) setUrl(result);
      },
      () => {
        if (active) setUrl(null);
      },
    );
    return () => {
      active = false;
      read.readers -= 1;
      if (read.readers > 0) return;
      if (reads.get(key) === read) reads.delete(key);
      read.controller.abort();
      if (read.objectUrl) URL.revokeObjectURL(read.objectUrl);
    };
  }, [documentUid, sessionId, reads, enabled]);
  return enabled ? url : undefined;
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
  const url = usePreviewUrl(image.preview, reads, visible);
  const [broken, setBroken] = useState<string>();
  return url && url !== broken ? (
    <span className={styles.fanPhoto} data-position={position} aria-hidden="true">
      <img src={url} alt="" onError={() => setBroken(url)} />
      {count !== undefined && <span className={styles.count}>{count}</span>}
    </span>
  ) : null;
}

function SelectedImage({ image, reads }: { image: SentImage; reads: PreviewReads }) {
  const { t } = useTranslation();
  const url = usePreviewUrl(image.preview, reads, true);
  const [broken, setBroken] = useState(false);
  return (
    <div className={styles.stage}>
      {url && !broken ? (
        <img className={styles.fullImage} src={url} alt={image.name} onError={() => setBroken(true)} />
      ) : (
        <p className={styles.status} role="status">
          {t(
            url === null || broken
              ? "chatbot.sentImageAttachments.unavailable"
              : "chatbot.sentImageAttachments.loading",
          )}
        </p>
      )}
    </div>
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
  const url = usePreviewUrl(image.preview, reads, visible || selected);
  const [broken, setBroken] = useState<string>();
  useEffect(() => {
    if (selected) button.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);

  return (
    <button
      ref={button}
      type="button"
      className={styles.stripThumbnail}
      aria-label={t("chatbot.sentImageAttachments.select", { name: image.name })}
      aria-pressed={selected}
      title={image.name}
      onClick={onSelect}
    >
      {url && url !== broken ? (
        <img src={url} alt="" onError={() => setBroken(url)} />
      ) : (
        <span aria-hidden="true">{image.name}</span>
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
          <li key={`${image.id}/${image.preview.documentUid}`}>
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

/** At most three real previews lead into the full set in Fred's standard dialog. */
export function SentImageAttachments({ images }: { images: readonly SentImage[] }) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const fanVisible = useInView(trigger);
  const reads = useRef<PreviewReads>(new Map());
  const [selectedId, setSelectedId] = useState<string>();
  const first = images[0];
  if (!first) return null;
  const multiple = images.length > 1;
  const selectedIndex = images.findIndex((image) => image.id === selectedId);
  const selected = images[selectedIndex];
  const close = () => setSelectedId(undefined);
  const label = multiple
    ? t("chatbot.sentImageAttachments.openGallery", { count: images.length })
    : t("chatbot.sentImageAttachments.open", { name: first.name });

  return (
    <div className={styles.gallery} data-tour={TOUR_ANCHORS.chatSentImages}>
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
          setSelectedId(first.id);
        }}
      >
        {images.slice(0, 3).map((image, position) => (
          <FanPhoto
            key={`${image.id}/${image.preview.documentUid}`}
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
          <SelectedImage
            key={`${selected.id}/${selected.preview.documentUid}`}
            image={selected}
            reads={reads.current}
          />
        </Dialog>
      )}
    </div>
  );
}
