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

// The composer's model and reasoning control: a text button at the right edge
// of the composer naming the current model and reasoning mode, whose menu lists
// the selectable models and the two reasoning modes (never an effort level).
// `COMPOSER_CHIP_WIDGETS` keeps its widget ids out of the "tune" popover.

import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import MenuPopover from "@shared/molecules/MenuPopover/MenuPopover.tsx";
import MenuPopoverItem from "@shared/molecules/MenuPopover/MenuPopoverItem.tsx";
import type { ChatControlDescriptor, PreparationModels } from "../../../slices/controlPlane/controlPlaneOpenApi";
import type { ChatTurnControlComposerState } from "./types";
import {
  currentModelRow,
  offersReasoning,
  modelChoiceKey,
  offerLabel,
  parseModelChoice,
  modelUsageNotice,
  reportedUsageFirst,
} from "./modelChoice";
import styles from "./ReasoningChip.module.css";
import { TOUR_ANCHORS } from "../onboarding/tourAnchors";

export const COMPOSER_CHIP_WIDGETS = new Set(["reasoning_toggle"]);

/** The model name the button shows: whatever ops authored as
 *  `model_display_name` in `models_catalog.yaml`, else the derived guess
 *  below. Ops win because only they know whether a hyphen is a version
 *  separator ("claude-sonnet-4-6") or a variant one ("gpt-4.1-mini").
 *  Exported for tests. */
export function modelLabel(displayName: unknown, modelName: unknown, modelId: unknown): string | null {
  if (typeof displayName === "string" && displayName.trim()) return displayName.trim();
  // The real model name before the capability id, because `model_capability_id`
  // normalizes characters outside the id charset to `-`: derived from the id,
  // "mistral:latest" would read "Mistral Latest" (#2387).
  if (typeof modelName === "string" && modelName.trim()) return prettifyModelName(modelName.trim());
  return modelLabelFromCapabilityId(modelId);
}

/** The model name available before the catalogue offers load. */
const savedChoiceLabel = (choice: string): string => {
  try {
    return parseModelChoice(choice).upstream_model_id;
  } catch {
    return choice;
  }
};

/** Fallback label derived from a `model__{provider}__{name}` capability id —
 *  "model__openai__gpt-4.1-mini" → "GPT 4.1 Mini". Used only when the catalog
 *  names no `model_display_name`; it is a guess, and ops override it per
 *  model rather than grow another special case here. Exported for tests. */
export function modelLabelFromCapabilityId(modelId: unknown): string | null {
  if (typeof modelId !== "string") return null;
  const parts = modelId.split("__");
  if (parts.length < 3 || parts[0] !== "model") return null;
  return prettifyModelName(parts.slice(2).join("__"));
}

/** Turn a raw model name into a display label — "gpt-4.1-mini" → "GPT 4.1 Mini".
 *  Shared by the `name` and capability-id paths above so both prettify
 *  identically. Exported for tests. */
export function prettifyModelName(rawName: string): string | null {
  // Split on hyphens ONLY: dots are version numbers (gpt-4.1, gemini-2.5-pro)
  // and must survive. Anthropic-style 8-digit date stamps (…-20251001) are
  // release plumbing, not identity — dropped. "latest" is kept: it is part of
  // how ops pinned the model and says something true about it.
  const words = rawName.split("-").filter((word) => word.length > 0 && !/^\d{8}$/.test(word));
  if (words.length === 0) return null;
  const acronyms: Record<string, string> = { gpt: "GPT", chatgpt: "ChatGPT", deepseek: "DeepSeek" };
  return words
    .map((word) => {
      const lower = word.toLowerCase();
      if (acronyms[lower]) return acronyms[lower];
      // Size tokens read better uppercased: 8b → 8B, 70b → 70B, 8x7b → 8x7B.
      if (/^\d+(?:x\d+)?b$/.test(lower)) return lower.toUpperCase().replace("X", "x");
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

interface ReasoningChipProps {
  /** `ExecutionPreparation.chat_controls` — same list ComposerControlSlot reads. */
  chatControls: readonly ChatControlDescriptor[];
  /** Shared composer state (same object passed to ComposerControlSlot). */
  composer: ChatTurnControlComposerState;
  /** Mirrors the add/tune menu buttons: no picking while a response streams. */
  disabled?: boolean;
  /** The agent's resolved model and the models a member may pick. */
  effectiveModel?: PreparationModels;
  /** The conversation's model choice; null runs the recommended model. */
  chatProfileId?: string | null;
  onChatProfileChange?: (profileId: string) => void;
}

/**
 * One compact composer control: the current model, a menu listing the
 * selectable models and, when the current model can reason, the reasoning row.
 * Read-only text when nothing can be picked.
 */
export function ReasoningChip({
  chatControls,
  composer,
  disabled = false,
  effectiveModel,
  chatProfileId = null,
  onChatProfileChange,
}: ReasoningChipProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Click outside or Escape closes; MenuPopover gives focus back to the trigger.
  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const rows = reportedUsageFirst(
    effectiveModel?.offers.filter((offer) => offer.selectable) ?? [],
    (offer) => offer.unverified_usage,
  );
  const current = currentModelRow(effectiveModel, chatProfileId);
  // A model the routed turn would strip reasoning from gets no reasoning row.
  const showReasoning = offersReasoning(chatControls, effectiveModel, chatProfileId);

  const on = composer.reasoning;
  const title = t("chatbot.composerSettings.reasoningRowLabel");
  // Two modes, never a level: the effort is the pod's ops-authored setting.
  const onLabel = t("chatbot.composerSettings.reasoningOn");
  const offLabel = t("chatbot.composerSettings.reasoningOff");
  // The "(Raisonnement)" wording lives in the menu only.
  const onMenuLabel = t("chatbot.composerSettings.reasoningOnMenu");
  const retainedKey = effectiveModel?.recommendation ?? effectiveModel?.default;
  const displayLabel = current
    ? offerLabel(current)
    : ((chatProfileId && savedChoiceLabel(chatProfileId)) ??
      retainedKey?.upstream_model_id ??
      (rows.length ? t("chatbot.composerSettings.reasoningModelsSection") : null));
  const stateLabel = on ? onLabel : offLabel;
  // No models yet means not prepared, not refused.
  const unavailable = !!displayLabel && !!effectiveModel && (!current || !current.candidate);
  const unavailableLabel = t("chatbot.composerSettings.modelNotEnabledForTeam");
  const canPickModel = rows.length > 0 && !!onChatProfileChange;

  if (!showReasoning && !displayLabel) return null;

  // Nothing to pick: a plain statement of which model answers, not a disabled button.
  if (!showReasoning && !canPickModel) {
    return (
      <div className={styles.wrap} data-tour={TOUR_ANCHORS.chatReasoning}>
        <Tooltip content={unavailable ? unavailableLabel : undefined} asChild>
          <span
            tabIndex={0}
            className={styles.static}
            aria-label={unavailable ? `${displayLabel} — ${unavailableLabel}` : (displayLabel ?? undefined)}
          >
            <span className={styles.model} data-unavailable={unavailable || undefined}>
              {displayLabel}
            </span>
            {unavailable && (
              <span className={styles.warning} aria-hidden="true">
                <Icon category="outlined" type="error_outline" />
              </span>
            )}
          </span>
        </Tooltip>
      </div>
    );
  }

  const close = () => setOpen(false);
  const pick = (next: boolean) => {
    composer.onReasoningChange(next);
    close();
  };
  const pickModel = (profileId: string) => {
    onChatProfileChange?.(profileId);
    close();
  };
  const ariaLabel = showReasoning
    ? `${displayLabel ? `${displayLabel}, ` : ""}${title}: ${stateLabel}`
    : (displayLabel ?? title);

  // Model rows: the selectable models, or (older backend) the resolved model
  // as one read-only row. A locked choice lists none.
  const modelRows = rows.length
    ? rows.map((row) => {
        const id = modelChoiceKey(row.key);
        const selected = id === (current ? modelChoiceKey(current.key) : null);
        const label = offerLabel(row);
        const notice = modelUsageNotice(
          row.unverified_usage,
          t("rework.admin.capabilities.organizationModels.usages.unverifiedHint"),
        );
        return (
          <Tooltip key={id} content={notice.tooltip} asChild>
            <MenuPopoverItem
              role="option"
              label={label}
              icon={notice.icon}
              aria-label={notice.tooltip ? `${label} — ${notice.tooltip}` : undefined}
              selected={selected}
              accentSelected
              trailingIcon={selected ? "check_circle" : undefined}
              onClick={canPickModel ? () => pickModel(id) : undefined}
            />
          </Tooltip>
        );
      })
    : displayLabel
      ? [
          <MenuPopoverItem
            key="model"
            role="option"
            label={displayLabel}
            selected
            accentSelected
            trailingIcon="check_circle"
          />,
        ]
      : [];

  // The menu is named after the sections it shows.
  const menuLabel =
    modelRows.length && showReasoning
      ? t("chatbot.composerSettings.modelAndReasoningMenu")
      : modelRows.length
        ? t("chatbot.composerSettings.reasoningModelsSection")
        : title;

  return (
    <div ref={containerRef} className={styles.wrap} data-tour={TOUR_ANCHORS.chatReasoning}>
      <Tooltip content={unavailable ? unavailableLabel : undefined} asChild>
        <button
          type="button"
          className={styles.trigger}
          data-open={open}
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={unavailable ? `${ariaLabel} — ${unavailableLabel}` : ariaLabel}
          onClick={() => setOpen((value) => !value)}
        >
          {displayLabel ? (
            <>
              <span className={styles.model} data-unavailable={unavailable || undefined}>
                {displayLabel}
              </span>
              {unavailable && (
                <span className={styles.warning} aria-hidden="true">
                  <Icon category="outlined" type="error_outline" />
                </span>
              )}
              {showReasoning && <span className={styles.state}>{stateLabel}</span>}
            </>
          ) : (
            <span className={styles.value}>{on ? onLabel : title}</span>
          )}
          <span className={styles.chevron}>
            <Icon category="outlined" type="keyboard_arrow_down" />
          </span>
        </button>
      </Tooltip>

      {open && (
        <div className={styles.menu}>
          <MenuPopover
            dense
            quietUnselected
            aria-label={menuLabel}
            groups={[
              ...(modelRows.length
                ? [
                    [
                      <div key="models-title" className={styles.sectionTitle}>
                        {t("chatbot.composerSettings.reasoningModelsSection")}
                      </div>,
                      ...modelRows,
                    ],
                  ]
                : []),
              ...(showReasoning
                ? [
                    [
                      <div key="effort-title" className={styles.sectionTitle}>
                        {t("chatbot.composerSettings.reasoningEffortSection")}
                      </div>,
                      <MenuPopoverItem
                        key="off"
                        role="option"
                        label={offLabel}
                        selected={!on}
                        accentSelected
                        trailingIcon={!on ? "check_circle" : undefined}
                        onClick={() => pick(false)}
                      />,
                      <MenuPopoverItem
                        key="on"
                        role="option"
                        label={onMenuLabel}
                        selected={on}
                        accentSelected
                        trailingIcon={on ? "check_circle" : undefined}
                        onClick={() => pick(true)}
                      />,
                    ],
                  ]
                : modelRows.length
                  ? [
                      // The section stays, so the menu reads the same for every model.
                      [
                        <div key="effort-title" className={styles.sectionTitle}>
                          {t("chatbot.composerSettings.reasoningEffortSection")}
                        </div>,
                        <div key="effort-none" className={styles.sectionEmpty}>
                          {t("chatbot.composerSettings.reasoningEffortNone")}
                        </div>,
                      ],
                    ]
                  : []),
            ]}
          />
        </div>
      )}
    </div>
  );
}
