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
import KpiStatCard, { type KpiStatCardProps } from "./KpiStatCard.tsx";
import InfoButton from "@shared/molecules/InfoButton/InfoButton";

export default function LocalizedKpiStatCard(props: KpiStatCardProps) {
  const { t } = useTranslation();
  return (
    <KpiStatCard
      loadingLabel={t("common.loading")}
      errorLabel={t("common.loadingError")}
      noDataLabel={t("common.noData")}
      labelAction={
        props.hint && (
          <InfoButton title={props.label}>
            <p>{props.hint}</p>
          </InfoButton>
        )
      }
      {...props}
    />
  );
}
