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
import type { AgentTemplateSummary } from "../../../../../../slices/controlPlane/controlPlaneOpenApi.ts";
import type { TourAnchor } from "@rework/features/onboarding/tourAnchors";
import styles from "./TemplateCard.module.css";

type TemplateCardProps = {
  template: AgentTemplateSummary;
  selected: boolean;
  tourAnchor?: TourAnchor;
  onSelect: () => void;
};

export function TemplateCard({ template, selected, tourAnchor, onSelect }: TemplateCardProps) {
  const { i18n } = useTranslation();
  const lang = i18n.language.split("-")[0];
  const description = template.description_by_lang?.[lang] ?? template.description;
  const unavailable = template.status === "unavailable";
  return (
    <button
      type="button"
      className={styles.card}
      data-selected={selected}
      data-tour={tourAnchor}
      data-unavailable={unavailable}
      onClick={onSelect}
      disabled={unavailable}
    >
      <span className={styles.name} title={template.display_name}>
        {template.display_name}
      </span>
      {description && (
        <span className={styles.description} title={description}>
          {description}
        </span>
      )}
      <div className={styles.cardFooter}>
        {template.category && <span className={styles.category}>{template.category}</span>}
        <span className={styles.podLabel}>{template.source_runtime_id}</span>
      </div>
    </button>
  );
}
