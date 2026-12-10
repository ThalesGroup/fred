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

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import {
  type MarketplacePromptSummary,
  useGetMarketplacePromptDetailControlPlaneV1MarketplacePromptsPromptIdGetQuery,
  useGetMarketplacePromptsControlPlaneV1MarketplacePromptsGetQuery,
  usePostMarketplacePromptUseControlPlaneV1MarketplacePromptsPromptIdUsePostMutation,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import PromptViewDialog from "../../PromptsPage/PromptViewDialog/PromptViewDialog.tsx";
import styles from "./MarketplaceTopPrompts.module.scss";

const TOP_N = 8;

/** Most-used community prompts, ranked by their recorded total uses. */
export default function MarketplaceTopPrompts() {
  const { t } = useTranslation();
  const {
    data: prompts = [],
    isLoading,
    isError,
  } = useGetMarketplacePromptsControlPlaneV1MarketplacePromptsGetQuery({ limit: TOP_N });
  const top = [...prompts]
    .filter((prompt) => (prompt.session_count ?? 0) > 0)
    .sort((a, b) => (b.session_count ?? 0) - (a.session_count ?? 0))
    .slice(0, TOP_N);

  const [viewingPrompt, setViewingPrompt] = useState<MarketplacePromptSummary | null>(null);
  const [recordUse] = usePostMarketplacePromptUseControlPlaneV1MarketplacePromptsPromptIdUsePostMutation();

  // Same read-only view as the marketplace: fetch the full text on demand when a
  // card is opened, guarding against a stale previous-prompt result.
  const { data: rawViewDetail } = useGetMarketplacePromptDetailControlPlaneV1MarketplacePromptsPromptIdGetQuery(
    { promptId: viewingPrompt?.id || "" },
    { skip: !viewingPrompt },
  );
  const viewDetail = rawViewDetail && rawViewDetail.id === viewingPrompt?.id ? rawViewDetail : undefined;

  return (
    <section className={styles.section} aria-label={t("rework.marketplace.prompts.popularTitle")}>
      <div className={styles.head}>
        <Icon category="outlined" type="storefront" />
        <h2 className={styles.title}>{t("rework.marketplace.prompts.popularTitle")}</h2>
      </div>

      {isLoading ? (
        <div role="status">{t("rework.marketplace.prompts.loading")}</div>
      ) : isError ? (
        <div role="alert">{t("rework.serviceNotice.controlPlane.description")}</div>
      ) : top.length === 0 ? (
        <div className={styles.empty}>{t("rework.marketplace.prompts.popularEmpty")}</div>
      ) : (
        <div className={styles.grid}>
          {top.map((prompt) => {
            const uses = prompt.session_count ?? 0;
            return (
              <button key={prompt.id} type="button" className={styles.card} onClick={() => setViewingPrompt(prompt)}>
                <span className={styles.team}>{prompt.team_name}</span>
                <span className={styles.name}>{prompt.name}</span>
                <div className={styles.foot}>
                  <div>
                    <div className={styles.uses}>
                      <span className={styles.usesNum}>{uses.toLocaleString("fr-FR")}</span>{" "}
                      <span className={styles.usesLbl}>{t("rework.home.topPrompts.uses")}</span>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      <PromptViewDialog
        open={!!viewingPrompt}
        preloadedDetail={
          viewDetail
            ? {
                id: viewDetail.id,
                name: viewDetail.name,
                description: viewDetail.description,
                text: viewDetail.text,
                command: viewDetail.command,
              }
            : null
        }
        chipLabel={viewingPrompt?.team_name ?? null}
        onCopied={() => {
          if (viewingPrompt) recordUse({ promptId: viewingPrompt.id });
        }}
        onClose={() => setViewingPrompt(null)}
      />
    </section>
  );
}
