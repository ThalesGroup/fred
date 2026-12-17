// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { createContext, useContext, useEffect, useMemo, useState, type PropsWithChildren } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import SearchPanel from "./SearchPanel";

interface GlobalSearch {
  /** Opens the search dialog; a no-op where the search is not mounted. */
  open: () => void;
  /** Whether a search dialog exists here, so a launcher can hide itself otherwise. */
  available: boolean;
}

const GlobalSearchContext = createContext<GlobalSearch>({ open: () => {}, available: false });

export const useGlobalSearch = () => useContext(GlobalSearchContext);

/** Ctrl K on Windows/Linux, ⌘K on macOS: the shortcut and its keycap hint agree. */
export const isMacPlatform = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

/**
 * The application-wide search: one dialog over the working organization's agents,
 * teams and prompts, opened with Ctrl/⌘ K from any page or from a launcher.
 * Leaving the page (a result, a link) closes it.
 */
export function GlobalSearchProvider({ enabled, children }: PropsWithChildren<{ enabled: boolean }>) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const handler = (event: KeyboardEvent) => {
      // An editor that binds Ctrl K itself (a link in rich text) keeps it.
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled]);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  const value = useMemo(() => ({ open: () => enabled && setOpen(true), available: enabled }), [enabled]);
  return (
    <GlobalSearchContext.Provider value={value}>
      {children}
      {enabled && (
        <Dialog
          open={open}
          title={t("rework.globalSearch.title")}
          maxWidth={640}
          hideConfirm
          hideCancel
          confirmLabel=""
          onConfirm={() => {}}
          onCancel={() => setOpen(false)}
        >
          {open && <SearchPanel onNavigate={() => setOpen(false)} />}
        </Dialog>
      )}
    </GlobalSearchContext.Provider>
  );
}
