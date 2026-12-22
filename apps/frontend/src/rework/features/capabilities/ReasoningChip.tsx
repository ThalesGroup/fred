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

import IconButton from "@shared/atoms/IconButton/IconButton";
import StepSlider from "@shared/atoms/StepSlider/StepSlider";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import MenuPopover from "@shared/molecules/MenuPopover/MenuPopover.tsx";
import MenuPopoverItem from "@shared/molecules/MenuPopover/MenuPopoverItem.tsx";
import type { ChatControlDescriptor, PreparationModels } from "../../../slices/controlPlane/controlPlaneOpenApi";
import type { ChatTurnControlComposerState } from "./types";
import {
  type ComposerReasoningEffort,
  currentModelRow,
  effectiveReasoningEffort,
  offersReasoning,
  modelChoiceKey,
  offerLabel,
  offerModelName,
  parseModelChoice,
  modelUsageNotice,
  reportedUsageFirst,
} from "./modelChoice";
import styles from "./ReasoningChip.module.css";
import { TOUR_ANCHORS } from "../onboarding/tourAnchors";
import { useModelDrag } from "./useModelDrag";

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

const bars: Record<ComposerReasoningEffort, number> = {
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
};

export function ReasoningChip({
  chatControls,
  composer,
  disabled = false,
  effectiveModel,
  chatProfileId = null,
  onChatProfileChange,
}: ReasoningChipProps) {
  const { t } = useTranslation();
  const [view, setView] = useState<"effort" | "models" | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const current = currentModelRow(effectiveModel, chatProfileId);
  const rows = reportedUsageFirst(
    effectiveModel?.offers.filter((offer) => offer.selectable) ?? [],
    (offer) => offer.unverified_usage,
  );
  const canPickModel = rows.length > 0 && !!onChatProfileChange;
  const efforts: ComposerReasoningEffort[] = [];
  if (current && offersReasoning(chatControls, effectiveModel, chatProfileId)) {
    if (!current.metadata?.reasoning_required) efforts.push("none");
    efforts.push(...current.reasoning_efforts);
  }
  const showReasoning = efforts.length > 0;
  const showModels = canPickModel && (!showReasoning || view === "models");
  const open = !!view && !disabled && (showModels || showReasoning);
  const modelsTitle = t("chatbot.composerSettings.reasoningModelsSection");
  const title = t("chatbot.composerSettings.reasoningRowLabel");
  const retainedKey = effectiveModel?.recommendation ?? effectiveModel?.default;
  const displayLabel = current
    ? offerLabel(current)
    : ((chatProfileId && savedChoiceLabel(chatProfileId)) ??
      retainedKey?.upstream_model_id ??
      (rows.length ? modelsTitle : null));
  const modelName = current ? offerModelName(current) : displayLabel;
  const effort = effectiveReasoningEffort(current, composer.reasoningEffort);
  const stateLabel = t(`chatbot.composerSettings.reasoningEffort.${effort}`);
  const unavailable = !!displayLabel && !!effectiveModel && (!current || !current.candidate);
  const unavailableLabel = t("chatbot.composerSettings.modelNotEnabledForTeam");
  const modelKey = current && modelChoiceKey(current.key);
  const modelDrag = useModelDrag(open && showModels, (index) => {
    setView("models");
    onChatProfileChange?.(modelChoiceKey(rows[index].key));
  });

  useEffect(() => {
    if (!open) {
      if (view) setView(null);
      return;
    }
    const outside = (event: Event) => {
      if (!containerRef.current?.contains(event.target as Node)) setView(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setView(showModels && showReasoning ? "effort" : null);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, view, showModels, showReasoning]);

  useLayoutEffect(() => {
    const anchor = containerRef.current;
    if (!anchor) return;
    const slot = anchor.querySelector<HTMLElement>(`.${styles.trigger} .${styles.model}`);
    const name = slot?.firstElementChild;
    if (!slot || !name) return;
    const position = () => {
      if (open) anchor.style.setProperty("--anchor-right", `${anchor.getBoundingClientRect().right}px`);
      // Ignore rounding at the slot edge. Only move a genuinely clipped name.
      const overflow = name.getBoundingClientRect().width - slot.getBoundingClientRect().width;
      slot.toggleAttribute("data-overflow", overflow > 1);
      slot.style.setProperty("--name-offset", overflow > 1 ? `${-overflow}px` : null);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(slot);
    observer.observe(name);
    if (open) {
      observer.observe(anchor);
      window.addEventListener("resize", position);
    }
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [open, modelName, showReasoning, canPickModel]);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const target =
      surface.querySelector<HTMLElement>('input[type="range"], [aria-selected="true"]') ??
      surface.querySelector<HTMLElement>("button");
    target?.focus({ preventScroll: true });
    if (showModels) target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [open, showModels, modelKey]);

  if (!showReasoning && !displayLabel) return null;
  const model = (
    <>
      <span className={styles.model} data-unavailable={unavailable || undefined} title={modelName ?? undefined}>
        <span key={modelName}>{modelName}</span>
      </span>
      {unavailable && (
        <span className={styles.warning}>
          <Icon category="outlined" type="error_outline" />
        </span>
      )}
    </>
  );
  const provider = current?.source_name && <span className={styles.provider}>{current.source_name}</span>;
  const label = showReasoning ? `${displayLabel}, ${title}: ${stateLabel}` : displayLabel;
  const ariaLabel = unavailable ? `${label} — ${unavailableLabel}` : (label ?? undefined);

  const body = !open ? null : showModels ? (
    <div key="models" className={styles.list}>
      <div className={styles.sectionTitle}>
        {showReasoning && (
          <IconButton
            title={t("chatbot.composerSettings.back")}
            variant="icon"
            size="small"
            icon={{ category: "outlined", type: "arrow_back" }}
            onClick={() => setView("effort")}
          />
        )}
        {modelsTitle}
      </div>
      <div
        role="listbox"
        aria-label={modelsTitle}
        {...modelDrag}
        onKeyDown={(event) => {
          const options = event.currentTarget.children;
          const active = event.target as HTMLElement;
          let next: Element | null;
          switch (event.key) {
            case "ArrowDown":
              next = active.nextElementSibling ?? options[0];
              break;
            case "ArrowUp":
              next = active.previousElementSibling ?? options[options.length - 1];
              break;
            case "Home":
              next = options[0];
              break;
            case "End":
              next = options[options.length - 1];
              break;
            default:
              return;
          }
          event.preventDefault();
          if (next instanceof HTMLElement) next.focus();
        }}
      >
        {rows.map((row) => {
          const id = modelChoiceKey(row.key);
          const selected = id === modelKey;
          const notice = modelUsageNotice(
            row.unverified_usage,
            t("rework.admin.capabilities.organizationModels.usages.unverifiedHint"),
          );
          const name = offerLabel(row);
          const hint = notice.tooltip ? `${name} — ${notice.tooltip}` : name;
          return (
            <Tooltip key={id} content={notice.tooltip} asChild>
              <MenuPopoverItem
                role="option"
                label={offerModelName(row)}
                description={row.source_name ?? undefined}
                inlineDescription
                icon={notice.icon}
                aria-label={hint}
                selected={selected}
                trailingIcon={selected && rows.length > 1 ? "drag_indicator" : undefined}
                onClick={() => {
                  if (id !== chatProfileId) onChatProfileChange?.(id);
                  setView(offersReasoning(chatControls, effectiveModel, id) ? "effort" : null);
                }}
              />
            </Tooltip>
          );
        })}
      </div>
      {!showReasoning && <div className={styles.sectionEmpty}>{t("chatbot.composerSettings.reasoningEffortNone")}</div>}
    </div>
  ) : (
    <EffortPicker
      key={JSON.stringify([modelKey, efforts])}
      efforts={efforts}
      value={effort}
      onChange={composer.onReasoningEffortChange}
      defaultEffort={effectiveReasoningEffort(current, null)}
      model={
        canPickModel ? (
          <button
            type="button"
            aria-label={modelsTitle}
            aria-description={displayLabel ?? undefined}
            className={styles.picker}
            onClick={() => setView("models")}
          >
            {model}
            {provider}
            <Icon category="outlined" type="chevron_right" />
          </button>
        ) : (
          <span className={styles.picker}>
            {model}
            {provider}
          </span>
        )
      }
    />
  );

  return (
    <div ref={containerRef} className={styles.wrap} data-tour={TOUR_ANCHORS.chatReasoning}>
      <Tooltip content={unavailable && !open ? unavailableLabel : undefined} asChild>
        {showReasoning || canPickModel ? (
          <button
            type="button"
            className={styles.trigger}
            disabled={disabled}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={ariaLabel}
            onClick={() => setView(open ? null : "effort")}
          >
            {model}
            {showReasoning && <span className={styles.state}>{stateLabel}</span>}
            <span className={styles.chevron}>
              <Icon category="outlined" type="keyboard_arrow_down" />
            </span>
          </button>
        ) : (
          <span tabIndex={0} className={styles.static} aria-label={ariaLabel}>
            {model}
            {provider}
          </span>
        )}
      </Tooltip>
      {open && (
        <div className={styles.menu}>
          <MenuPopover
            ref={surfaceRef}
            role="dialog"
            className={styles.menuSurface}
            dense
            aria-label={
              canPickModel && showReasoning
                ? t("chatbot.composerSettings.modelAndReasoningMenu")
                : showModels
                  ? modelsTitle
                  : title
            }
            groups={[[body]]}
          />
        </div>
      )}
    </div>
  );
}

interface EffortPickerProps {
  efforts: ComposerReasoningEffort[];
  value: ComposerReasoningEffort;
  defaultEffort: ComposerReasoningEffort;
  onChange: (effort: ComposerReasoningEffort) => void;
  model: React.ReactNode;
}

function EffortPicker({ efforts, value, defaultEffort, onChange, model }: EffortPickerProps) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<number | null>(null);
  const labels = efforts.map((effort) => t(`chatbot.composerSettings.reasoningEffort.${effort}`));
  const index = efforts.indexOf(value);
  const selected = preview ?? index;
  const adjustable = efforts.length > 1;
  return (
    <div className={styles.effort}>
      <div className={styles.heading}>
        <span className={styles.level}>{labels[selected]}</span>
        {model}
        {adjustable && (
          <IconButton
            className={styles.reset}
            variant="icon"
            size="small"
            icon={{ category: "outlined", type: "refresh" }}
            title={t("chatbot.composerSettings.resetReasoningEffort", {
              level: labels[efforts.indexOf(defaultEffort)],
            })}
            onClick={() => onChange(defaultEffort)}
          />
        )}
      </div>
      {adjustable && (
        <StepSlider
          label={t("chatbot.composerSettings.reasoningEffortSection")}
          labels={labels}
          value={selected}
          onPreview={setPreview}
          onChange={(next) => onChange(efforts[next])}
        >
          {efforts[selected] === "none" ? (
            <Icon category="outlined" type="block" />
          ) : (
            <span className={styles.bars}>
              {Object.values(bars)
                .slice(1)
                .map((strength) => (
                  <i key={strength} data-lit={strength <= bars[efforts[selected]]} />
                ))}
            </span>
          )}
        </StepSlider>
      )}
    </div>
  );
}
