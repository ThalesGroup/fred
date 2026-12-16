// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy at http://www.apache.org/licenses/LICENSE-2.0

import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { skillPresentation, skillTooltip } from "@rework/utils/skillPresentation";
import styles from "./SkillBadge.module.css";

interface SkillBadgeProps {
  name: string;
  prefix?: string;
  spaceName?: string;
  description?: string | null;
  builtin?: boolean;
  onOpen?: (name: string) => void;
}

export function SkillBadge({ name, prefix, spaceName, description, builtin, onOpen }: SkillBadgeProps) {
  const { t } = useTranslation();
  const display = skillPresentation(t, { name, description, builtin, space_name: spaceName });
  const hint = skillTooltip(display.title, display.description);
  const content = (
    <>
      <Icon category="outlined" type="customPlatformSkill" />
      <span className={styles.name} data-skill-name={name} data-skill-prefix={prefix}>
        {display.title}
      </span>
    </>
  );
  if (onOpen) {
    return (
      <Tooltip content={hint} asChild>
        <button
          type="button"
          className={`${styles.badge} ${styles.action}`}
          data-kind="skill"
          data-surface="bubble"
          onClick={() => onOpen(name)}
          aria-label={t("chatbot.skills.open", { name: display.title })}
        >
          {content}
        </button>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={hint} asChild>
      <span
        className={styles.badge}
        data-kind="skill"
        data-surface="bubble"
        role="group"
        tabIndex={0}
        aria-label={t("chatbot.skills.badge", { name: display.title })}
      >
        {content}
      </span>
    </Tooltip>
  );
}
