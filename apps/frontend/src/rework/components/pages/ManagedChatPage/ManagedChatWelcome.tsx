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

interface WelcomeVariant {
  prompt: string;
  moment?: string;
}

const CONTEXTUAL_PROMPTS = ["start", "explore", "prepare", "clarify"];
const WEEKLY_VARIANTS: Partial<Record<number, WelcomeVariant>> = {
  0: { prompt: "explore", moment: "weekend" },
  1: { prompt: "start", moment: "weekStart" },
  5: { prompt: "review", moment: "weekEnd" },
  6: { prompt: "explore", moment: "weekend" },
};

interface WelcomeContext {
  date: Date;
  timeZone: string;
  firstName?: string;
}

function welcomeText(
  t: TFunction,
  { prompt, moment }: WelcomeVariant,
  { date, timeZone, firstName }: WelcomeContext,
): string {
  const address = firstName ? t("chatbot.welcome.address", { username: firstName }) : "";
  if (!moment) {
    // Existing theme translations can interpolate the name in any of the original lines.
    return t(prompt, { address, username: firstName || t("chatbot.welcomeFallback") });
  }

  const localizedMoment = t(`chatbot.welcome.moments.${moment}`, {
    date,
    // Per-field options keep the formatter cache independent of the timestamp.
    formatParams: { date: { timeZone } },
  });
  return t("chatbot.welcome.question", {
    prompt: t(`chatbot.welcome.prompts.${prompt}`),
    moment: localizedMoment,
    address: prompt === "start" ? address : "",
  });
}

function momentForHour(hour: number): string {
  if (hour < 5 || hour >= 22) return "night";
  if (hour < 12) return "morning";
  if (hour < 13) return "lunch";
  if (hour < 18) return "afternoon";
  return "evening";
}

// Fingerprint visible copy across reloads without keeping the text in tab storage.
function textFingerprint(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < normalized.length; index += 1) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(normalized.charCodeAt(index))) * 0x100000001b3n);
  }
  return hash.toString(36);
}

function pickWelcomeVariant(t: TFunction, context: WelcomeContext): WelcomeVariant {
  const { date } = context;
  const candidates: WelcomeVariant[] = [
    { prompt: "chatbot.startConversationVariantDraft" },
    { prompt: "chatbot.startConversationVariantExplore" },
    { prompt: "chatbot.startConversationVariantAnalyze" },
    { prompt: "chatbot.startConversationVariantSearch" },
    ...CONTEXTUAL_PROMPTS.map((prompt) => ({ prompt, moment: "weekday" })),
  ];
  const weeklyVariant = WEEKLY_VARIANTS[date.getDay()];
  if (weeklyVariant) candidates.push(weeklyVariant);
  const moment = momentForHour(date.getHours());
  candidates.push(...CONTEXTUAL_PROMPTS.map((prompt) => ({ prompt, moment })));

  let previousPrompt: string | undefined;
  let previousFingerprint: string | undefined;
  try {
    [previousPrompt, previousFingerprint] = sessionStorage.getItem(LAST_WELCOME_VARIANT)?.split("|") ?? [];
  } catch {
    // The browser can block tab storage.
  }
  const distinct = previousFingerprint
    ? candidates.filter((variant) => textFingerprint(welcomeText(t, variant, context)) !== previousFingerprint)
    : candidates;
  const eligible = distinct.length ? distinct : candidates;
  const newPrompts = eligible.filter((variant) => variant.prompt !== previousPrompt);
  const choices = newPrompts.length ? newPrompts : eligible;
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
  const text = welcomeText(t, variant, context);

  useEffect(() => {
    try {
      sessionStorage.setItem(LAST_WELCOME_VARIANT, `${variant.prompt}|${textFingerprint(text)}`);
    } catch {
      // Remembering the variant is optional when storage is unavailable.
    }
  }, [variant.prompt, text]);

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
      <p className={styles.welcomeTitle}>{text}</p>
    </div>
  );
}
