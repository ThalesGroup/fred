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

import { useCopyConfirmation } from "@hooks/useCopyConfirmation";
import { writeRichClipboard } from "@rework/utils/clipboardUtils";
import { ActionBar } from "@shared/molecules/ActionBar/ActionBar";
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Translate } from "./runTour";

interface Suggestion {
  field: string;
  label: string;
  value: string;
}

export interface TourSuggestionsContent {
  target: HTMLElement;
  tooltipRoot: HTMLElement;
  items: Suggestion[];
  refresh: () => void;
}

function SuggestionRow({ item, content, t }: { item: Suggestion; content: TourSuggestionsContent; t: Translate }) {
  const { copied, confirmCopied } = useCopyConfirmation();
  const [failed, setFailed] = useState(false);

  const copy = async () => {
    const success = await writeRichClipboard("", item.value);
    if (!content.target.isConnected) return;
    setFailed(!success);
    if (success) confirmCopied();
  };

  return (
    <div className="fred-tour-suggestion">
      <span className="fred-tour-suggestion-label">{item.label}</span>
      <span className="fred-tour-suggestion-value">{item.value}</span>
      <ActionBar
        alwaysVisible
        tooltipRoot={content.tooltipRoot}
        actions={[
          {
            id: "copy",
            icon: failed ? "error" : copied ? "check" : "content_copy",
            label: t(
              failed ? "rework.onboarding.copyFailed" : copied ? "rework.onboarding.copied" : "rework.onboarding.copy",
            ),
            onClick: copy,
          },
        ]}
      />
    </div>
  );
}

export function TourSuggestions({ content, t }: { content: TourSuggestionsContent; t: Translate }) {
  // The driver first positions the popover before the portal has its full height.
  useLayoutEffect(() => content.refresh(), [content]);

  return createPortal(
    <div className="fred-tour-suggestions">
      {content.items.map((item) => (
        <SuggestionRow key={item.field} item={item} content={content} t={t} />
      ))}
    </div>,
    content.target,
  );
}
