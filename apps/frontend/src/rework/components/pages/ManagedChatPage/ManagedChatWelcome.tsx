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
import { v5 } from "uuid";
import {
  canUseWelcomeName,
  getHomeGreetingUsedTime,
  localWelcomeTime,
  rememberWelcomeName,
} from "@rework/utils/welcomeContext";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import Icon from "@shared/atoms/Icon/Icon";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import { KeyCloakService } from "../../../../security/KeycloakService";
import type { ManagedAgentInstanceSummary } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ManagedChatPage.module.scss";

const LAST_WELCOME_VARIANT = "chat.welcome.lastVariant";
const WELCOME_TEXT_NAMESPACE = v5(LAST_WELCOME_VARIANT, v5.URL);
const textEncoder = new TextEncoder();

type WelcomeTime = ReturnType<typeof localWelcomeTime>;

interface WelcomeVariant {
  prompt: string;
  moment?: "weekday" | WelcomeTime["moment"];
}

const CONTEXTUAL_PROMPTS = ["start", "explore", "prepare"];

function welcomeText(
  t: TFunction,
  { prompt, moment }: WelcomeVariant,
  { date, timeZone }: WelcomeTime,
  firstName?: string,
) {
  const address =
    firstName !== undefined && (!moment || prompt === "start")
      ? t("chatbot.welcome.address", { username: firstName })
      : "";
  if (!moment) {
    // Existing theme translations can interpolate the name in any of the original lines.
    return t(prompt, { address, username: firstName ?? t("chatbot.welcomeFallback") });
  }

  return t("chatbot.welcome.question", {
    prompt: t(`chatbot.welcome.prompts.${prompt}`),
    moment: t(`chatbot.welcome.moments.${moment}`, { date, formatParams: { date: { timeZone } } }),
    address,
  });
}

// Remember the rendered line across reloads without storing its text.
function welcomeTextId(text: string): string {
  return v5(textEncoder.encode(text.replace(/\s+/g, " ").trim()), WELCOME_TEXT_NAMESPACE);
}

function pickWelcomeVariant(
  t: TFunction,
  time: WelcomeTime,
  preferWeekday: boolean,
  firstName?: string,
): WelcomeVariant {
  const moment = preferWeekday ? "weekday" : time.moment;
  const candidates: WelcomeVariant[] = [
    { prompt: "chatbot.startConversationVariantDraft" },
    { prompt: "chatbot.startConversationVariantExplore" },
    { prompt: "chatbot.startConversationVariantAnalyze" },
    { prompt: "chatbot.startConversationVariantSearch" },
    ...CONTEXTUAL_PROMPTS.map((prompt) => ({ prompt, moment })),
  ];

  let previousPrompt: string | undefined;
  let previousTextId: string | undefined;
  try {
    [previousPrompt, previousTextId] = sessionStorage.getItem(LAST_WELCOME_VARIANT)?.split("|") ?? [];
  } catch {
    // The browser can block tab storage.
  }
  const distinct = previousTextId
    ? candidates.filter((variant) => welcomeTextId(welcomeText(t, variant, time, firstName)) !== previousTextId)
    : candidates;
  const eligible = distinct.length ? distinct : candidates;
  const newPrompts = eligible.filter((variant) => variant.prompt !== previousPrompt);
  const choices = newPrompts.length ? newPrompts : eligible;
  const contextual = choices.filter((variant) => variant.moment);
  const weighted = [...choices, ...contextual, ...contextual];
  return weighted[Math.floor(Math.random() * weighted.length)];
}

// The header's agent name is easy to miss, so the empty chat restates which
// agent the conversation will be with.
export function ManagedChatWelcome({ agent }: { agent?: ManagedAgentInstanceSummary }) {
  const { t } = useTranslation();
  const { agentIconName } = useFrontendProperties();
  const [{ firstName, time, variant }] = useState(() => {
    const name = KeyCloakService.GetUserGivenName()?.trim();
    const firstName = name && canUseWelcomeName("chat") ? name : undefined;
    const time = localWelcomeTime();
    return { firstName, time, variant: pickWelcomeVariant(t, time, getHomeGreetingUsedTime(), firstName) };
  });
  const text = welcomeText(t, variant, time, firstName);
  // Keep static theme address text when checking whether the name changes the greeting.
  const greetingUsesName = Boolean(firstName) && text !== welcomeText(t, variant, time, "");

  useEffect(() => {
    if (greetingUsesName) rememberWelcomeName("chat");
    try {
      sessionStorage.setItem(LAST_WELCOME_VARIANT, `${variant.prompt}|${welcomeTextId(text)}`);
    } catch {
      // Remembering the variant is optional when storage is unavailable.
    }
  }, [greetingUsesName, variant.prompt, text]);

  return (
    <div className={styles.welcomeBlock}>
      {agent && (
        <div className={styles.welcomeAgent} data-chat-welcome-agent>
          <span className={styles.welcomeAgentIcon} data-chat-agent-icon>
            <Icon category="outlined" type={resolveAgentIcon(agent, agentIconName)} />
          </span>
          <span className={styles.welcomeAgentIdentity}>
            <Tooltip content={agent.display_name} asChild>
              <span tabIndex={0} className={styles.welcomeAgentName}>
                {agent.display_name}
              </span>
            </Tooltip>
            <Tooltip content={agent.role} asChild>
              <span tabIndex={0} className={styles.welcomeAgentRole}>
                {agent.role}
              </span>
            </Tooltip>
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
