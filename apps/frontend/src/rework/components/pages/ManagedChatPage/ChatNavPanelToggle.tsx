// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useChatNavPanel, usePageNavFold } from "@core/hooks/useChatNavPanel";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { useTranslation } from "react-i18next";

/** Its own component so that toggling never re-renders the whole conversation page. */
export function ChatNavPanelToggle() {
  const { collapsed, toggle } = useChatNavPanel();
  return <NavPanelToggle collapsed={collapsed} onToggle={toggle} />;
}

/** The same toggle for a page that folds the panel for itself (the process editor). */
export function PageNavPanelToggle() {
  const { folded, toggle } = usePageNavFold();
  return <NavPanelToggle collapsed={folded} onToggle={toggle} />;
}

function NavPanelToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const label = t(collapsed ? "chatbot.showNavPanel" : "chatbot.hideNavPanel");
  return (
    <Tooltip text={label}>
      <IconButton
        variant="icon"
        size="medium"
        color="on-surface-retreat"
        icon={{ category: "outlined", type: collapsed ? "left_panel_open" : "left_panel_close" }}
        aria-label={label}
        aria-expanded={!collapsed}
        onClick={onToggle}
      />
    </Tooltip>
  );
}
