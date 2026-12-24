// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";
import { useOrganizationSupervisionAccess } from "@core/hooks/useOrganizationSupervisionAccess";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import TextArea from "@shared/atoms/TextArea/TextArea";
import DateTimeInput from "@shared/atoms/DateTimeInput/DateTimeInput";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import DataTable, { type DataTableColumn } from "@shared/molecules/DataTable/LocalizedDataTable";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { KeyCloakService } from "../../../security/KeycloakService";
import { sessionQueryArgs } from "../../../slices/controlPlane/controlPlaneApi";
import {
  useManageNoticesQuery,
  useCreateNoticeMutation,
  useUpdateNoticeMutation,
  useDeleteNoticeMutation,
} from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Notice, NoticeWrite, NoticeSeverity } from "../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./notices.module.css";

export function OrganizationNoticesRoute() {
  const scope = useOrganizationSupervisionAccess();
  const owner = useSpaceAccess(scope.organizationId, "manage");
  const admin = useSpaceAccess(scope.organizationId, "administer_organization");
  const { t } = useTranslation();
  if (scope.memberships.isError || owner.error || admin.error)
    return <ServiceNotice title={t("rework.notices.loadFailed")} />;
  if (!scope.organizationId && !scope.memberships.isLoading) return <Navigate to="/unauthorized" replace />;
  if (!owner.offered && !admin.offered && (!owner.settled || !admin.settled))
    return <p role="status">{t("common.loading")}</p>;
  if (!scope.organizationId || !(owner.offered || admin.offered)) return <Navigate to="/unauthorized" replace />;
  return <NoticesPage organizationId={scope.organizationId} writable={owner.allowed || admin.allowed} />;
}

export default function NoticesPage({
  organizationId,
  writable = true,
}: {
  organizationId?: string;
  writable?: boolean;
}) {
  return (
    <NoticeManager
      key={`${KeyCloakService.GetSessionIdentity()}:${organizationId ?? "platform"}`}
      organizationId={organizationId}
      writable={writable}
    />
  );
}

function NoticeManager({ organizationId, writable }: { organizationId?: string; writable: boolean }) {
  const { t, i18n } = useTranslation();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [editor, setEditor] = useState<Notice | "new" | null>(null);
  const [removing, setRemoving] = useState<Notice | null>(null);
  const [remove, deletion] = useDeleteNoticeMutation();
  const query = useManageNoticesQuery(sessionQueryArgs({ organizationId, after: cursors[cursors.length - 1] }), {
    refetchOnMountOrArgChange: true,
  });
  useRefetchOnWindowFocus(query.refetch, false);
  const locked = !writable || query.isFetching || query.isError || deletion.isLoading;
  useEffect(() => {
    if (query.isError) {
      setEditor(null);
      setRemoving(null);
    }
  }, [query.isError]);
  const columns: DataTableColumn<Notice>[] = [
    {
      label: t("rework.notices.text"),
      size: "3fr",
      cellRenderer: (notice) => <span className={styles.text}>{notice.body}</span>,
    },
    {
      label: t("rework.notices.severity"),
      size: "1fr",
      cellRenderer: (notice) => t(`rework.notices.${notice.severity}`),
    },
    {
      label: t("rework.notices.window"),
      size: "2fr",
      cellRenderer: (notice) => (
        <span>
          {new Date(notice.starts_at).toLocaleString(i18n.language)} –{" "}
          {new Date(notice.ends_at).toLocaleString(i18n.language)}
        </span>
      ),
    },
    {
      label: t("rework.notices.actions"),
      size: "1fr",
      cellRenderer: (notice) => (
        <div className={styles.actions}>
          <Button size="small" color="primary" variant="text" disabled={locked} onClick={() => setEditor(notice)}>
            {t("rework.notices.edit")}
          </Button>
          <Button
            size="small"
            color="error"
            variant="text"
            disabled={locked}
            onClick={() => {
              deletion.reset();
              setRemoving(notice);
            }}
          >
            {t("rework.notices.delete")}
          </Button>
        </div>
      ),
    },
  ];
  return (
    <div className={styles.page}>
      <PageHeader
        title={t("rework.notices.title")}
        subtitle={t(organizationId ? "rework.notices.organization" : "rework.notices.platform")}
        actions={
          <Button size="medium" color="primary" variant="filled" disabled={locked} onClick={() => setEditor("new")}>
            {t("rework.notices.create")}
          </Button>
        }
      />
      {query.isError ? (
        <ServiceNotice
          title={t("rework.notices.loadFailed")}
          action={
            <Button size="small" color="primary" variant="text" onClick={() => void query.refetch()}>
              {t("rework.notices.retry")}
            </Button>
          }
        />
      ) : query.isFetching ? (
        <p role="status">{t("common.loading")}</p>
      ) : !query.currentData?.items.length ? (
        <p>{t("rework.notices.empty")}</p>
      ) : (
        <DataTable columns={columns} data={query.currentData.items} />
      )}
      <div className={styles.actions}>
        <Button
          size="small"
          color="primary"
          variant="outlined"
          disabled={locked || cursors.length === 1}
          onClick={() => setCursors((value) => value.slice(0, -1))}
        >
          {t("rework.notices.previous")}
        </Button>
        <Button
          size="small"
          color="primary"
          variant="outlined"
          disabled={locked || !query.currentData?.next_cursor}
          onClick={() => setCursors((value) => [...value, query.currentData?.next_cursor ?? undefined])}
        >
          {t("rework.notices.next")}
        </Button>
      </div>
      {!query.isError && editor && (
        <NoticeEditor
          writable={!locked}
          organizationId={organizationId}
          notice={editor === "new" ? undefined : editor}
          onClose={() => setEditor(null)}
        />
      )}
      {!query.isError && removing && (
        <Dialog
          open
          title={t("rework.notices.delete")}
          confirmLabel={t("rework.notices.delete")}
          busy={deletion.isLoading}
          confirmDisabled={locked}
          confirmColor="error"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            void remove({ id: removing.id })
              .unwrap()
              .then(
                () => setRemoving(null),
                () => undefined,
              );
          }}
        >
          <p className={styles.text}>{removing.body}</p>
          <p>{t("rework.notices.deleteHint")}</p>
          {deletion.isError && <p role="alert">{t("rework.notices.saveFailed")}</p>}
        </Dialog>
      )}
    </div>
  );
}

/** datetime-local represents local wall time; do not slice a UTC ISO timestamp. */
export function localInput(value: string) {
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function NoticeEditor({
  notice,
  organizationId,
  onClose,
  writable,
}: {
  writable: boolean;
  notice?: Notice;
  organizationId?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [body, setBody] = useState(notice?.body ?? "");
  const [severity, setSeverity] = useState<NoticeSeverity>(notice?.severity ?? "info");
  const [start, setStart] = useState(localInput(notice?.starts_at ?? new Date().toISOString()));
  const [end, setEnd] = useState(localInput(notice?.ends_at ?? new Date(Date.now() + 86_400_000).toISOString()));
  const [create, creation] = useCreateNoticeMutation();
  const [update, updating] = useUpdateNoticeMutation();
  // Completion belongs to this mounted editor, never to a later instance's draft.
  useEffect(() => {
    if (creation.isSuccess || updating.isSuccess) onClose();
  }, [creation.isSuccess, updating.isSuccess, onClose]);
  const busy = creation.isLoading || updating.isLoading;
  const started = !!notice && Date.parse(notice.starts_at) <= Date.now();
  const startTime = Date.parse(start);
  const startsAt =
    notice && (started || start === localInput(notice.starts_at))
      ? notice.starts_at
      : Number.isFinite(startTime)
        ? new Date(startTime).toISOString()
        : "";
  const valid =
    body.trim().length > 0 &&
    [...body.trim()].length <= 1000 &&
    Number.isFinite(Date.parse(start)) &&
    Number.isFinite(Date.parse(end)) &&
    Date.parse(end) > Date.parse(startsAt);
  const save = () => {
    if (!valid || busy || !writable) return;
    const noticeWrite: NoticeWrite = { body, severity, starts_at: startsAt, ends_at: new Date(end).toISOString() };
    void (notice ? update({ id: notice.id, noticeWrite }) : create({ organizationId, noticeWrite }));
  };
  const severities = ["info", "warning", "error"] as const;
  return (
    <Dialog
      open
      title={t(notice ? "rework.notices.edit" : "rework.notices.create")}
      confirmLabel={t("rework.notices.save")}
      onConfirm={save}
      onCancel={onClose}
      confirmDisabled={!valid || !writable}
      busy={busy}
    >
      <div className={styles.form}>
        {started && <p>{t("rework.notices.startedHint")}</p>}
        <TextArea
          label={t("rework.notices.text")}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          disabled={started || busy}
          required
        />
        <ButtonGroup
          variant="radio"
          size="small"
          color="primary"
          aria-label={t("rework.notices.severity")}
          items={severities.map((value) => ({ label: t(`rework.notices.${value}`), disabled: started || busy }))}
          selectedIndex={severities.indexOf(severity)}
          onSelectedIndexChange={(index) => setSeverity(severities[index])}
        />
        <DateTimeInput
          label={t("rework.notices.start")}
          value={start}
          step="1"
          onChange={(event) => setStart(event.target.value)}
          disabled={started || busy}
          required
        />
        <DateTimeInput
          label={t("rework.notices.end")}
          value={end}
          step="1"
          onChange={(event) => setEnd(event.target.value)}
          disabled={busy}
          required
        />
        {!valid && <p role="status">{t("rework.notices.validation")}</p>}
        {(creation.isError || updating.isError) && <p role="alert">{t("rework.notices.saveFailed")}</p>}
      </div>
    </Dialog>
  );
}
