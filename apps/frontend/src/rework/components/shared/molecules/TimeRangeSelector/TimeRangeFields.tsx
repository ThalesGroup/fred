// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import DateTimeInput from "@shared/atoms/DateTimeInput/DateTimeInput";

interface TimeRangeFieldsProps {
  since: string;
  until: string | null;
  onSinceChange: (since: string) => void;
  onUntilChange: (until: string) => void;
  type?: "date" | "datetime-local";
  sinceLabel?: string;
  untilLabel?: string;
  max?: string;
  disabled?: boolean;
}

export default function TimeRangeFields({
  since,
  until,
  onSinceChange,
  onUntilChange,
  type,
  sinceLabel,
  untilLabel,
  max,
  disabled,
}: TimeRangeFieldsProps) {
  const { t } = useTranslation();
  return (
    <>
      <DateTimeInput
        type={type}
        label={sinceLabel ?? t("rework.analytics.timeRange.since")}
        value={since}
        max={until || max}
        disabled={disabled}
        onChange={(event) => onSinceChange(event.target.value)}
      />
      {until !== null && (
        <DateTimeInput
          type={type}
          label={untilLabel ?? t("rework.analytics.timeRange.until")}
          value={until}
          min={since || undefined}
          max={max}
          disabled={disabled}
          onChange={(event) => onUntilChange(event.target.value)}
        />
      )}
    </>
  );
}
