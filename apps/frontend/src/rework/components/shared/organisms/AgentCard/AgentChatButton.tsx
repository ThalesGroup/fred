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

import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button.tsx";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import styles from "./AgentChatButton.module.scss";

interface AgentChatButtonProps {
  /** Chat route. Without it (nor onClick) the button shows disabled. */
  to?: string;
  /** Opens the chat itself, when the caller routes it. */
  onClick?: () => void;
  "aria-label"?: string;
  /** The icon alone, in its outlined round button, for a compact row. */
  iconOnly?: boolean;
}

/** The agent card's "Chat" button, spectrum border on hover; shared with the home page. */
export default function AgentChatButton({ to, onClick, "aria-label": ariaLabel, iconOnly }: AgentChatButtonProps) {
  const { t } = useTranslation();
  const button = iconOnly ? (
    <IconButton
      color="primary"
      variant="outlined"
      size="medium"
      icon={{ category: "outlined", type: "reviews" }}
      className={styles.chatButton}
      disabled={!to && !onClick}
      onClick={to ? undefined : onClick}
      title={t("rework.agentCard.chat")}
      aria-label={to ? undefined : ariaLabel}
    />
  ) : (
    <Button
      color="primary"
      variant="outlined"
      size="medium"
      icon={{ category: "outlined", type: "reviews" }}
      className={styles.chatButton}
      disabled={!to && !onClick}
      onClick={to ? undefined : onClick}
      aria-label={to ? undefined : ariaLabel}
    >
      {t("rework.agentCard.chat")}
    </Button>
  );
  return to ? (
    <Link to={to} className={styles.chatLink} aria-label={ariaLabel}>
      {button}
    </Link>
  ) : (
    button
  );
}
