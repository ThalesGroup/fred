// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy at http://www.apache.org/licenses/LICENSE-2.0

import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { mentionHint, mentionIcon, type MentionableAgent } from "@rework/utils/agentMentions";
import type { MaterialIconType } from "@shared/utils/Type";
import styles from "../SkillBadge/SkillBadge.module.css";

interface MentionBadgeProps {
  kind: string;
  /** The mentioned object's own icon; the kind's icon when absent. */
  icon?: MaterialIconType;
  name: string;
  description?: string | null;
  /** The agent's space, told in the tooltip: two agents may share a name. */
  space?: MentionableAgent["space"];
}

/** An agent mentioned with `@` in a sent message (#3799): the same container
 *  as a skill or prompt badge, so the composer token reads the same once sent. */
export function MentionBadge({ kind, icon, name, description, space }: MentionBadgeProps) {
  const { t } = useTranslation();
  return (
    <Tooltip content={mentionHint(t, { name, description, space })} asChild>
      <span
        className={styles.badge}
        data-kind={kind}
        data-surface="bubble"
        role="group"
        tabIndex={0}
        aria-label={t("chatbot.mentions.badge", { name })}
      >
        <Icon category="outlined" type={icon ?? mentionIcon(kind)} />
        <span className={styles.name}>{name}</span>
      </span>
    </Tooltip>
  );
}
