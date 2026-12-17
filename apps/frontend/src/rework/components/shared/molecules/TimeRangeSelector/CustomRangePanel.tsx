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
import Button from "@shared/atoms/Button/Button";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import TimeRangeFields from "./TimeRangeFields";
import styles from "./TimeRangeSelector.module.scss";

interface CustomRangePanelProps {
  initialSince: string;
  initialUntil: string;
  today?: string;
  onApply: (since: string, until: string) => void;
}

function toDateTimeLocal(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function CustomRangePanel({ initialSince, initialUntil, today, onApply }: CustomRangePanelProps) {
  const { t } = useTranslation(undefined, { keyPrefix: "rework.analytics.timeRange" });
  const [since, setSince] = useState(() => (today ? initialSince : toDateTimeLocal(initialSince)));
  const [until, setUntil] = useState(() => {
    if (!today) return toDateTimeLocal(initialUntil);
    return initialUntil === "now" ? today : initialUntil;
  });
  const [untilNow, setUntilNow] = useState(initialUntil === "now");

  const endDate = untilNow ? today : until;
  const invalidDateRange = Boolean(today && (since > today || (endDate && (endDate > today || since > endDate))));
  const isValid = since && endDate && (today ? !invalidDateRange : since < endDate);

  const apply = () => {
    if (!isValid) return;
    if (today) onApply(since, untilNow ? "now" : until);
    else onApply(new Date(since).toISOString(), new Date(until).toISOString());
  };

  return (
    <div className={styles.customPanel}>
      <TimeRangeFields
        type={today ? "date" : undefined}
        since={since}
        until={untilNow ? null : until}
        sinceLabel={today ? t("sinceDate") : undefined}
        untilLabel={today ? t("untilDate") : undefined}
        max={today}
        onSinceChange={setSince}
        onUntilChange={setUntil}
      />
      {today && (
        <Checkbox
          className={styles.untilNow}
          label={t("untilNow")}
          checked={untilNow}
          onChange={(event) => setUntilNow(event.target.checked)}
        />
      )}
      {invalidDateRange && (
        <p role="alert" className={styles.rangeError}>
          {t("invalidDates")}
        </p>
      )}
      <Button color="primary" variant="filled" size="small" disabled={!isValid} onClick={apply}>
        {t("apply")}
      </Button>
    </div>
  );
}
