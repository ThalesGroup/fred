// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { errorText } from "@rework/features/teamWiki/wikiErrors";
import { useImportWikiMutation } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { WikiImportPage } from "../../../../slices/controlPlane/controlPlaneOpenApi";

function ImportTree({ pages, parent = null }: { pages: WikiImportPage[]; parent?: string | null }) {
  const children = pages.filter((page) => (page.parent_path ?? null) === parent);
  if (!children.length) return null;
  return (
    <ul>
      {children.map((page) => (
        <li key={page.path}>
          {page.title}
          <ImportTree pages={pages} parent={page.path} />
        </li>
      ))}
    </ul>
  );
}

export function WikiImport({
  spaceId,
  canImport,
  onClose,
  onImported,
}: {
  spaceId: string;
  canImport: boolean;
  onClose: () => void;
  onImported: (slug: string) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const busy = useRef(false);
  const [importWiki, { isLoading }] = useImportWikiMutation();
  const [selection, setSelection] = useState<{ file: File; pages: WikiImportPage[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const submit = async (file: File, preview: boolean) => {
    if (busy.current || (!preview && !canImport)) return;
    busy.current = true;
    setError("");
    if (preview) setSelection(null);
    try {
      const report = await importWiki({ spaceId, preview, fileUpload: { file } }).unwrap();
      if (!alive.current) return;
      if (preview) setSelection({ file, pages: report.pages });
      else if (report.root_slug) onImported(report.root_slug);
    } catch (failure) {
      if (!alive.current) return;
      const detail =
        (failure as { status?: number }).status === 409 ? t("rework.wiki.import.conflict") : errorText(failure);
      setError(preview ? detail : `${detail} ${t("rework.wiki.import.checkAfterFailure")}`);
    } finally {
      busy.current = false;
    }
  };

  return (
    <Dialog
      open
      title={t("rework.wiki.import.title")}
      confirmLabel={t("rework.wiki.import.confirm")}
      confirmDisabled={!selection || !canImport}
      busy={isLoading}
      onCancel={onClose}
      onConfirm={() => {
        if (selection) void submit(selection.file, false);
      }}
    >
      <p>{t("rework.wiki.import.description")}</p>
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          if (file.size > 4 * 1024 * 1024) {
            setSelection(null);
            setError(t("rework.wiki.import.tooLarge"));
          } else void submit(file, true);
        }}
      />
      <Button
        color="primary"
        variant="outlined"
        size="small"
        disabled={isLoading}
        onClick={() => input.current?.click()}
      >
        {t("rework.wiki.import.choose")}
      </Button>
      {isLoading && (
        <div role="status" aria-label={t("rework.wiki.import.loading")}>
          <Spinner />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {selection && (
        <>
          <p>{t("rework.wiki.import.preview", { name: selection.file.name, count: selection.pages.length })}</p>
          <ImportTree pages={selection.pages} />
        </>
      )}
    </Dialog>
  );
}
