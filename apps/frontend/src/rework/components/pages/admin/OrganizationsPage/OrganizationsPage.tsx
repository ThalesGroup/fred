// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import DataTable from "@shared/molecules/DataTable/LocalizedDataTable";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useManagerPlatformAdmin } from "@core/hooks/useManagerPlatformAdmin";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import {
  useDeleteSpaceMutation,
  useOrganizationRegistryQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Space } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import OrganizationFormDialog from "./OrganizationFormDialog";
import styles from "../AdminTeamsPage/AdminTeamsPage.module.css";

export default function OrganizationsPage() {
  const { t } = useTranslation();
  const access = useManagerPlatformAdmin();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const after = cursors[cursors.length - 1];
  const registry = useOrganizationRegistryQuery({ after }, { skip: !access.isAdmin, refetchOnMountOrArgChange: true });
  // `null`: closed; `"create"`: a new organization; an organization: its edit.
  const [form, setForm] = useState<Space | "create" | null>(null);
  const [deleting, setDeleting] = useState<Space | null>(null);
  const [deleteError, setDeleteError] = useState<string>();
  const [deleteSpace, { isLoading: isDeleting }] = useDeleteSpaceMutation();
  const deletePending = useRef(false);
  const createButton = useRef<HTMLButtonElement>(null);
  const { showSuccess } = useToast();
  const page = !registry.isError && !registry.isFetching ? registry.currentData : undefined;
  const deleteKeys = "rework.organizations.deleteOrganization";
  const canDelete =
    access.isAdmin && !access.isError && !access.isLoading && !(access.isFetching && !access.currentData);

  const handleDelete = async () => {
    if (!deleting || deletePending.current || !canDelete) return;
    deletePending.current = true;
    setDeleteError(undefined);
    try {
      // Organization deletion uses the existing retention policy, never immediate purge.
      await deleteSpace({ id: deleting.id }).unwrap();
      showSuccess({ summary: t(`${deleteKeys}.successSummary`, { name: deleting.name }) });
      // Finish the dialog's focus restoration before focusing a surviving control.
      flushSync(() => {
        setDeleting(null);
        setCursors([undefined]);
      });
      createButton.current?.focus();
    } catch (error) {
      const { status } = normalizeApiError(error);
      const reason =
        status === 403 ? "forbidden" : status === 404 ? "notFound" : status === 409 ? "conflict" : "fallback";
      setDeleteError(`${deleteKeys}.errors.${reason}`);
    } finally {
      deletePending.current = false;
    }
  };

  // A new organization can land on any page: go back to the first one. An edit patches
  // the cached rows itself.
  const handleSaved = () => {
    if (form !== "create") return;
    setCursors([undefined]);
    if (!after) void registry.refetch();
  };

  return (
    <div className={styles.adminTeamsPage}>
      <PageHeader
        title={t("rework.organizations.title")}
        subtitle={t("rework.organizations.subtitle")}
        actions={
          access.isAdmin && (
            <Button
              ref={createButton}
              data-tour={TOUR_ANCHORS.organizationCreate}
              color="primary"
              variant="filled"
              size="medium"
              icon={{ category: "outlined", type: "add" }}
              onClick={() => setForm("create")}
            >
              {t("rework.organizations.createOrganization.open")}
            </Button>
          )
        }
      />
      {access.isLoading || (access.isFetching && !access.currentData) ? (
        <p role="status">{t("common.loading")}</p>
      ) : access.isError ? (
        <div role="alert">
          <p>{t("rework.provisioning.authorityUnavailable")}</p>
          <Button color="primary" variant="outlined" size="medium" onClick={() => void access.refetch()}>
            {t("rework.provisioning.retryAuthority")}
          </Button>
        </div>
      ) : !access.isAdmin ? (
        <p role="alert">{t("rework.provisioning.forbidden")}</p>
      ) : (
        <section className={styles.existingTeamsSection} data-tour={TOUR_ANCHORS.organizationRegistry}>
          <h2 className={styles.sectionTitle}>{t("rework.organizations.existing")}</h2>
          {registry.isError ? (
            <div role="alert">
              <p>{t("rework.organizations.loadFailed")}</p>
              <Button color="primary" variant="outlined" size="medium" onClick={() => void registry.refetch()}>
                {t("rework.provisioning.retryAuthority")}
              </Button>
            </div>
          ) : !page ? (
            <p role="status">{t("common.loading")}</p>
          ) : page.items.length === 0 ? (
            <p className={styles.emptyTeamsMessage}>{t("rework.organizations.empty")}</p>
          ) : (
            <DataTable
              data={page.items}
              columns={[
                {
                  label: t("rework.organizations.name"),
                  cellRenderer: (organization) => <span>{organization.name}</span>,
                },
                {
                  label: "",
                  // Cell padding plus the 40px medium button: narrower squeezes it into an oval.
                  size: "4rem",
                  cellRenderer: (organization) => (
                    <IconButton
                      variant="icon"
                      size="medium"
                      color="on-surface-retreat"
                      icon={{ category: "outlined", type: "edit" }}
                      aria-label={t("rework.organizations.editOrganization.openAria", { name: organization.name })}
                      onClick={() => setForm(organization)}
                    />
                  ),
                },
                {
                  label: "",
                  size: "4rem",
                  cellRenderer: (organization) => (
                    <IconButton
                      variant="icon"
                      size="medium"
                      color="error"
                      icon={{ category: "outlined", type: "delete" }}
                      aria-label={t(`${deleteKeys}.openAria`, { name: organization.name })}
                      onClick={() => {
                        setDeleteError(undefined);
                        setDeleting(organization);
                      }}
                    />
                  ),
                },
              ]}
            />
          )}
          <div className={styles.actions}>
            <Button
              color="on-surface"
              variant="outlined"
              size="small"
              disabled={cursors.length < 2 || registry.isFetching}
              onClick={() => setCursors((previous) => previous.slice(0, -1))}
            >
              {t("dataTable.pagination.prev")}
            </Button>
            <Button
              color="on-surface"
              variant="outlined"
              size="small"
              disabled={!page?.next_cursor}
              onClick={() => {
                if (page?.next_cursor) setCursors((previous) => [...previous, page.next_cursor!]);
              }}
            >
              {t("dataTable.pagination.next")}
            </Button>
          </div>
        </section>
      )}
      {form && (
        <OrganizationFormDialog
          organization={form === "create" ? undefined : form}
          onSaved={handleSaved}
          onClose={() => setForm(null)}
        />
      )}
      <ConfirmationDialog
        open={!!deleting}
        title={t(`${deleteKeys}.title`, { name: deleting?.name })}
        message={t(`${deleteKeys}.message`)}
        details={
          <>
            <p>{t(`${deleteKeys}.documentsHint`)}</p>
            {deleteError && <p role="alert">{t(deleteError)}</p>}
          </>
        }
        criticalAction
        confirmLabel={t(isDeleting ? "common.loading" : `${deleteKeys}.submit`)}
        cancelLabel={t("common.cancel")}
        confirmDisabled={isDeleting || !canDelete}
        showCancel={!isDeleting}
        dismissible={!isDeleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => {
          if (!deletePending.current) setDeleting(null);
        }}
      />
    </div>
  );
}
