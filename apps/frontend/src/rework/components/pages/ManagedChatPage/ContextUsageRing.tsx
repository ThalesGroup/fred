import { memo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import type { ConversationContextUsage } from "../../../../slices/runtime/runtimeOpenApi";
import styles from "./ContextUsageRing.module.css";

/** Show retained context in the composer with exact counts in the tooltip. */
export const ContextUsageRing = memo(function ContextUsageRing({ usage }: { usage: ConversationContextUsage }) {
  const { t, i18n } = useTranslation();
  const ratio = usage.used_tokens / usage.input_budget_tokens;
  const fill = Math.min(1, ratio) * 100;
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const numbers = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const title = t("chatbot.contextUsage.label");
  const detail = t("chatbot.contextUsage.detail", {
    used: numbers.format(usage.used_tokens / 1000),
    budget: numbers.format(usage.input_budget_tokens / 1000),
    remaining: percent.format(Math.max(0, 1 - ratio)),
  });
  return (
    <Tooltip
      content={
        <span className={styles.detail}>
          <strong>{title}</strong>
          <span>{detail}</span>
          <span className={styles.hint}>{t("chatbot.contextUsage.hint")}</span>
        </span>
      }
    >
      <span
        className={styles.meter}
        role="meter"
        tabIndex={0}
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={fill}
        aria-valuetext={detail}
        style={{ "--context-fill": `${fill}%` } as CSSProperties}
      />
    </Tooltip>
  );
});
