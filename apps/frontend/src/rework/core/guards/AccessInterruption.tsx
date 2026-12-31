// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState, type PropsWithChildren } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import styles from "./AccessInterruption.module.css";
import { Blocked, useAccessInterrupted } from "../hooks/accessInterruption";

type Retry = () => unknown;

export function AccessNotice({
  message,
  retry,
  role = "alert",
  busy = false,
}: {
  message: string;
  retry: Retry;
  role?: "alert" | "status";
  busy?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div role={role}>
      <p>{message}</p>
      <Button color="primary" variant="outlined" size="medium" disabled={busy} onClick={() => void retry()}>
        {t("rework.provisioning.retryAuthority")}
      </Button>
    </div>
  );
}

function openModal(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  dialog.showModal();
  return () => dialog.close();
}

// A modal blocks interaction even in portals, without tearing down the draft.
// A confirmed refusal takes the ordinary guard path and unmounts the content.
export function AccessInterruption({
  children,
  interrupted,
  retry,
  checking = false,
}: PropsWithChildren<{ interrupted: boolean; retry: Retry; checking?: boolean }>) {
  const { t } = useTranslation();
  const blocked = useAccessInterrupted();
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!checking) return;
    const timer = setTimeout(() => setDelayed(true), 800);
    return () => {
      clearTimeout(timer);
      setDelayed(false);
    };
  }, [checking]);
  const message = t("rework.manager.interruptedAccess");
  return (
    <Blocked.Provider value={blocked || interrupted}>
      {children}
      {checking && delayed && !blocked && !interrupted && (
        <span className={styles.checking} role="status">
          {t("rework.manager.checkingAccess")}
        </span>
      )}
      {interrupted && !blocked && (
        <dialog
          className={styles.interruption}
          ref={openModal}
          onCancel={(event) => event.preventDefault()}
          aria-label={message}
        >
          <AccessNotice message={message} retry={retry} />
        </dialog>
      )}
    </Blocked.Provider>
  );
}
