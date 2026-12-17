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

import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup.tsx";
import PageHeader from "@shared/molecules/PageHeader/PageHeader.tsx";
import AssistantPromptPane from "./AssistantPromptPane";
import PlatformSystemPromptPane from "./PlatformSystemPromptPane";
import styles from "./PlatformPromptPage.module.css";

const TABS = ["system", "creation-assistant", "process-assistant"] as const;
type Tab = (typeof TABS)[number];

/** Organization prompts; `?tab=` keeps the selected editor on reload. */
export default function PlatformPromptPage({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("tab");
  const tab: Tab = TABS.find((candidate) => candidate === requested) ?? "system";

  const selectTab = (next: Tab) =>
    setSearchParams(
      (params) => {
        if (next === "system") params.delete("tab");
        else params.set("tab", next);
        return params;
      },
      { replace: true },
    );

  return (
    <div className={styles.page} data-shell-scroll="contained">
      <PageHeader
        title={t("rework.platformPrompt.title")}
        subtitle={t("rework.platformPrompt.pageSubtitle")}
        tabs={
          <ButtonGroup
            size="small"
            color="secondary"
            variant="tabs"
            aria-label={t("rework.platformPrompt.tabs.aria")}
            selectedIndex={TABS.indexOf(tab)}
            onSelectedIndexChange={(index) => selectTab(TABS[index])}
            items={[
              { label: t("rework.platformPrompt.tabs.system") },
              { label: t("rework.platformPrompt.tabs.creationAssistant") },
              { label: t("rework.platformPrompt.tabs.processAssistant") },
            ]}
          />
        }
      />
      {tab === "system" ? (
        <PlatformSystemPromptPane key={organizationId} organizationId={organizationId} />
      ) : (
        <AssistantPromptPane key={`${organizationId}:${tab}`} organizationId={organizationId} assistant={tab} />
      )}
    </div>
  );
}
