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

import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import { KeyCloakService } from "../../../../security/KeycloakService";
import type { ManagedAgentInstanceSummary } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ManagedChatPage.module.scss";

const LAST_WELCOME_VARIANT = "chat.welcome.lastVariant";

const WEEKLY_VARIANTS: Partial<Record<number, string>> = {
  0: "chatbot.startConversationVariantWeekend",
  1: "chatbot.startConversationVariantMonday",
  5: "chatbot.startConversationVariantFriday",
  6: "chatbot.startConversationVariantWeekend",
};

interface WelcomeContext {
  date: Date;
  timeZone: string;
  firstName?: string;
}

function welcomeText(t: TFunction, key: string, { date, timeZone, firstName }: WelcomeContext): string {
  return t(key, {
    date,
    // Per-field options keep the formatter cache independent of the timestamp.
    formatParams: { date: { timeZone } },
    context: firstName ? "named" : undefined,
    // Existing theme translations can interpolate the name in any of the original lines.
    username: firstName || t("chatbot.welcomeFallback"),
  });
}

function periodVariant(hour: number): string {
  if (hour < 5 || hour >= 22) return "chatbot.startConversationVariantNight";
  if (hour < 12) return "chatbot.startConversationVariantMorning";
  if (hour < 13) return "chatbot.startConversationVariantLunch";
  if (hour < 18) return "chatbot.startConversationVariantAfternoon";
  return "chatbot.startConversationVariantEvening";
}

function pickWelcomeVariant(t: TFunction, context: WelcomeContext): string {
  const { date, firstName } = context;
  const candidates = [
    "chatbot.startConversationVariantDraft",
    "chatbot.startConversationVariantExplore",
    "chatbot.startConversationVariantWeekday",
  ];
  if (firstName) {
    candidates.push("chatbot.startConversationVariantAnalyze", "chatbot.startConversationVariantSearch");
  }
  const weeklyVariant = WEEKLY_VARIANTS[date.getDay()];
  if (weeklyVariant) candidates.push(weeklyVariant);
  candidates.push(periodVariant(date.getHours()));

  let previous: string | null = null;
  try {
    previous = sessionStorage.getItem(LAST_WELCOME_VARIANT);
  } catch {
    // The browser can block tab storage.
  }
  const eligible = candidates.filter((key) => key !== previous);
  const comparableText = (key: string) => welcomeText(t, key, context).replace(/\s+/g, " ").trim();
  const previousText = previous ? comparableText(previous) : null;
  const distinct = eligible.filter((key) => previousText === null || comparableText(key) !== previousText);
  const choices = distinct.length ? distinct : eligible;
  return choices[Math.floor(Math.random() * choices.length)];
}

// The header's agent name is easy to miss, so the empty chat restates which
// agent the conversation will be with.
export function ManagedChatWelcome({ agent }: { agent?: ManagedAgentInstanceSummary }) {
  const { t } = useTranslation();
  const { agentIconName } = useFrontendProperties();
  const [{ context, variant }] = useState(() => {
    const context: WelcomeContext = {
      date: new Date(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      firstName: KeyCloakService.GetUserGivenName()?.trim(),
    };
    return { context, variant: pickWelcomeVariant(t, context) };
  });

  useEffect(() => {
    try {
      sessionStorage.setItem(LAST_WELCOME_VARIANT, variant);
    } catch {
      // Remembering the variant is optional when storage is unavailable.
    }
  }, [variant]);

  return (
    <div className={styles.welcomeBlock}>
      {agent && (
        <div className={styles.welcomeAgent} data-chat-welcome-agent>
          <span className={styles.welcomeAgentIcon} data-chat-agent-icon>
            <Icon category="outlined" type={resolveAgentIcon(agent, agentIconName)} />
          </span>
          <span className={styles.welcomeAgentIdentity}>
            <span className={styles.welcomeAgentName} title={agent.display_name}>
              {agent.display_name}
            </span>
            <span className={styles.welcomeAgentRole} title={agent.role}>
              {agent.role}
            </span>
          </span>
          {agent.description && (
            <span
              className={styles.welcomeAgentDescription}
              data-chat-welcome-agent-description
              tabIndex={0}
              title={agent.description}
            >
              {agent.description}
            </span>
          )}
        </div>
      )}
      <p className={styles.welcomeTitle}>{welcomeText(t, variant, context)}</p>
    </div>
  );
}
