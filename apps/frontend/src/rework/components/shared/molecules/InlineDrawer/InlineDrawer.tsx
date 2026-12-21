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

import { PropsWithChildren, ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef } from "react";
import IconButton, { type IconButtonProps } from "../../atoms/IconButton/IconButton.tsx";
import { usePaneResize } from "../../../../core/hooks/usePaneResize.ts";
import styles from "./InlineDrawer.module.css";
import { useFocusHandoff } from "../../utils/useFocusHandoff";
import { isTopmostModal } from "../../utils/Portal";

export interface InlineDrawerResizeSpec {
  /** localStorage identity for the persisted width — one key per drawer family. */
  persistKey: string;
  label?: string;
  /** Drag bounds (px). Default 320–900, the legacy chat pane's bounds. */
  minWidth?: number;
  maxWidth?: number;
  /** Viewport-width cap as a fraction (0–1). Default 0.45; raise it for a drawer
   * meant to take most of the page (e.g. a full-height document preview). */
  maxViewportFraction?: number;
  /** Share (0–1) of the parent's width taken on every opening, whatever was dragged before. */
  openFraction?: number;
  /** Runs before each opening is sized; returns the width it is freeing in the parent. */
  onOpening?: (parentWidth: number) => number;
}

export interface InlineDrawerProps {
  open: boolean;
  onClose: () => void;
  onOpen?: () => void;
  title: string;
  titleSize?: "small" | "large";
  closeLabel?: string;
  /** Guided tour anchor exposed while the drawer is open. */
  tourAnchor?: string;
  /** Optional content rendered immediately after the visible title. */
  titleAccessory?: ReactNode;
  /** Optional action(s) rendered in the header, immediately left of the close button. */
  headerActions?: ReactNode;
  /** Width in CSS units. Defaults to "480px". */
  width?: string;
  /** Drawer shell background (CSS color/token). Defaults to `--surface-floating`, or `--surface-main` for a push panel. */
  background?: string;
  /**
   * Open/close duration for the push layout (any CSS time, ideally a
   * `--duration-*` token). Defaults to `--duration-medium-1` (250ms).
   */
  duration?: string;
  /** Tightens the title band (12px above, 8px below) for a narrow panel. */
  compactHeader?: boolean;
  /**
   * Layout mode.
   * - `"overlay"` (default): floats over the page with a dimming backdrop.
   * - `"push"`: a card of its own on the right; the host's main column reflows.
   * - `"rail"`: an in-flow left panel with a persistent collapsed launcher.
   *
   * `push` only reflows siblings when the drawer's parent is a flex row and the
   * rest of the content lives in a sibling `flex: 1` column.
   */
  layout?: "overlay" | "push" | "rail";
  /** Fill the parent row while open (push layout). */
  fullWidth?: boolean;
  /** Icon shown by a rail's launcher while collapsed. */
  railIcon?: IconButtonProps["icon"];
  railExpandLabel?: string;
  railCollapseLabel?: string;
  /** Removes the collapsed rail when its opener lives outside this drawer. */
  hideRailLauncher?: boolean;
  resizeLabel?: string;
  /**
   * Drag-to-resize (push or rail layout): renders a grab handle on the outer
   * edge and persists the chosen width under `persistKey`. `width` seeds the
   * first-ever width.
   */
  resizable?: InlineDrawerResizeSpec;
  /**
   * Drop the body's default padding so full-bleed content (a PDF page, an image)
   * can use the whole width. The content then owns its own insets.
   */
  flushBody?: boolean;
  /**
   * Drop the drawer's own title band for content that already has one (a
   * capability pane naming the artefact it holds). The drawer then contributes no
   * chrome at all, so the content MUST offer its own close affordance — `title`
   * still names the panel, as the drawer's accessible name. `headerActions` are
   * not rendered.
   */
  hideHeader?: boolean;
}

export function InlineDrawer({
  open,
  onClose,
  onOpen,
  title,
  titleSize = "small",
  closeLabel = "Close panel",
  tourAnchor,
  titleAccessory,
  headerActions,
  width = "480px",
  background,
  duration,
  compactHeader = false,
  layout = "overlay",
  fullWidth = false,
  railIcon,
  railExpandLabel,
  railCollapseLabel,
  hideRailLauncher = false,
  resizeLabel = "Resize panel",
  resizable,
  flushBody = false,
  hideHeader = false,
  children,
}: PropsWithChildren<InlineDrawerProps>) {
  const titleId = useId();
  const drawerRef = useRef<HTMLElement | null>(null);
  useFocusHandoff(open && layout !== "rail", drawerRef);
  // Hooks must run unconditionally — without `resizable` the hook only reads a
  // never-written storage key and its handlers are never attached.
  const seedWidthPx = Number.parseInt(width, 10);
  const resize = usePaneResize({
    storageKey: `inline-drawer:${resizable?.persistKey ?? "unused"}:width`,
    initialWidth: Number.isFinite(seedWidthPx) ? seedWidthPx : 480,
    minWidth: resizable?.minWidth,
    maxWidth: resizable?.maxWidth,
    maxViewportFraction: resizable?.maxViewportFraction,
    anchor: layout === "rail" ? "left" : "right",
    paneRef: drawerRef,
  });
  const resizeEnabled = resizable !== undefined && (layout === "push" || layout === "rail");
  const fillsRow = layout === "push" && open && fullWidth;
  const openFraction = resizable?.openFraction;
  const onOpening = resizable?.onOpening;
  const { setWidth } = resize;
  useLayoutEffect(() => {
    const parentWidth = drawerRef.current?.parentElement?.clientWidth;
    if (!open || !openFraction || !parentWidth) return;
    setWidth(Math.round((parentWidth + (onOpening?.(parentWidth) ?? 0)) * openFraction));
  }, [open, openFraction, onOpening, setWidth]);
  const capVw = (resizable?.maxViewportFraction ?? 0.45) * 100;
  // Push drawers take real layout space from the flex row they sit in — cap
  // at a fraction of the viewport so a wide `width` can't force the sibling
  // main column below a usable size on narrow windows. Overlay
  // drawers float over content and don't need the same guard. (The resized
  // width is already clamped to the same 45vw in JS; the CSS min() stays as a
  // guard against window shrinks between renders.)
  const drawerWidth = resizeEnabled
    ? `min(${resize.width}px, ${capVw}vw)`
    : layout === "push" || layout === "rail"
      ? `min(${width}, 45vw)`
      : width;

  // Blur before telling the host to close: closing sets aria-hidden={true} on
  // `aside` (below), and if the currently focused element is still inside it
  // at that point, the browser blocks the aria-hidden change and logs
  // "Blocked aria-hidden on an element because its descendant retained
  // focus." Blurring synchronously, before `onClose` triggers the state
  // update, guarantees focus has already left the subtree by the time React
  // commits `aria-hidden="true"`.
  const handleClose = useCallback(() => {
    if (layout === "rail") {
      drawerRef.current?.querySelector<HTMLButtonElement>(`.${styles.railHeader} button`)?.focus();
      onClose();
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && drawerRef.current?.contains(active)) {
      active.blur();
    }
    onClose();
  }, [layout, onClose]);

  useEffect(() => {
    if (!open || layout === "rail") return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !isTopmostModal(drawerRef.current)) return;
      // An overlay can be opened from a push panel; its Escape takes precedence.
      const overlays = document.querySelectorAll('aside[data-layout="overlay"][data-open="true"]');
      if (overlays.length && overlays[overlays.length - 1] !== drawerRef.current) return;
      e.preventDefault();
      handleClose();
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [open, layout, handleClose]);

  return (
    <>
      {layout === "overlay" && (
        <div className={styles.backdrop} data-open={open} aria-hidden={!open} onClick={handleClose} />
      )}
      <aside
        ref={drawerRef}
        className={styles.drawer}
        data-open={open}
        data-tour={open ? tourAnchor : undefined}
        data-layout={layout}
        data-full-width={fillsRow || undefined}
        data-compact-header={compactHeader ? "true" : undefined}
        data-title-size={titleSize}
        data-dragging={resizeEnabled && resize.dragging ? "true" : undefined}
        data-hide-rail-launcher={hideRailLauncher || undefined}
        aria-hidden={layout === "rail" && !hideRailLauncher ? undefined : !open}
        aria-labelledby={hideHeader || (layout === "rail" && !open) ? undefined : titleId}
        aria-label={hideHeader || (layout === "rail" && !open) ? title : undefined}
        style={
          {
            "--drawer-width": drawerWidth,
            ...(background ? { "--drawer-background": background } : {}),
            ...(duration ? { "--drawer-duration": duration } : {}),
          } as React.CSSProperties
        }
      >
        {resizeEnabled && !fillsRow && (layout !== "rail" || open) && (
          <div
            className={styles.resizeHandle}
            role="separator"
            aria-orientation="vertical"
            aria-label={resizable?.label ?? resizeLabel}
            {...resize.handleProps}
          />
        )}
        {layout === "rail" ? (
          <>
            {(open || !hideRailLauncher) && (
              <div className={styles.railHeader}>
                <IconButton
                  variant="icon"
                  size="small"
                  icon={open ? { category: "outlined", type: "left_panel_close" } : (railIcon ?? { type: "folder" })}
                  aria-label={open ? (railCollapseLabel ?? `Collapse ${title}`) : (railExpandLabel ?? `Open ${title}`)}
                  aria-expanded={open}
                  disabled={!open && !onOpen}
                  onClick={open ? handleClose : onOpen}
                />
                {open && (
                  <span id={titleId} className={styles.railTitle}>
                    {title}
                  </span>
                )}
              </div>
            )}
            {open && <div className={`${styles.body}${flushBody ? ` ${styles.bodyFlush}` : ""}`}>{children}</div>}
          </>
        ) : (
          <div className={styles.panel}>
            {!hideHeader && (
              <div className={styles.header}>
                <div className={styles.titleGroup}>
                  <span id={titleId} className={styles.title}>
                    {title}
                  </span>
                  {titleAccessory}
                </div>
                <div className={styles.headerActions}>
                  {headerActions}
                  <IconButton
                    type="button"
                    variant="icon"
                    size="small"
                    icon={{ category: "outlined", type: "close" }}
                    aria-label={closeLabel}
                    onClick={handleClose}
                  />
                </div>
              </div>
            )}
            <div className={`${styles.body}${flushBody ? ` ${styles.bodyFlush}` : ""}`}>{children}</div>
          </div>
        )}
      </aside>
    </>
  );
}
