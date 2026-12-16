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

import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { memo, useEffect, useId, useRef, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { skillTooltip } from "@rework/utils/skillPresentation";
import type { MaterialIconType } from "@shared/utils/Type";
import styles from "./CommandMenu.module.css";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { isTourDemoPrompt } from "@rework/features/onboarding/runTour";

export const CHAT_ACTIONS = ["new", "clear", "fork"] as const;
export type ChatAction = (typeof CHAT_ACTIONS)[number];

/** A conversation action, a library prompt command, a platform skill, or an agent to mention. */
export type CommandMenuEntry = {
  /** Where the entry comes from, which is also the section it is listed under. */
  source: CommandMenuSource;
  promptId: string;
  command: string;
  name: string;
  description?: string | null;
  emoji?: string | null;
  /** The entry's own icon (an agent's), instead of its kind's. */
  icon?: MaterialIconType;
  /** A finer section within the source, with its own heading (an agent's space). */
  section?: { key: string; title: string };
} & (
  | { kind: "skill"; skillId: string; spaceId: string }
  | { kind: "prompt"; promptTeamId: string }
  | { kind: "agent"; agentInstanceId: string }
  | { kind: "action"; command: ChatAction }
);

type CommandMenuSource = "team" | "personal" | "platform" | "agents" | "actions";

/** Why the menu has no row: still loading, a catalog that could not be read,
 *  nothing exists, or nothing matches. */
export type CommandMenuEmptyReason = "loading" | "error" | "none" | "noMatch";

// Display order of the sections. `entries` arrives in this same order, so each
// section is a contiguous slice and the flat index stays the visual order.
const SECTION_ORDER: readonly CommandMenuSource[] = ["team", "personal", "platform", "agents", "actions"];

interface CommandMenuProps {
  prefix?: string;
  /** Id the composer points at with `aria-controls`. */
  id: string;
  entries: CommandMenuEntry[];
  /** Index of the focused entry — the composer keeps the caret, this the focus. */
  activeIndex: number;
  /** Which line to show when `entries` is empty. */
  empty: CommandMenuEmptyReason;
  /** Name of the conversation's team, shown in its section heading. */
  teamName?: string;
  /** The listbox's accessible name; the commands' one by default. */
  ariaLabel?: string;
  /** Builds the id the composer's active-descendant names. */
  optionId: (index: number) => string;
  /** Pointer activation: runs actions; completes prompts and skills without sending. */
  onActivate: (index: number) => void;
  /** Hovering an entry focuses it, so pointer and keyboard share one highlight. */
  onFocusEntry: (index: number) => void;
}

export const CommandMenu = memo(function CommandMenu({
  prefix = "/",
  id,
  entries,
  activeIndex,
  empty,
  teamName,
  ariaLabel,
  optionId,
  onActivate,
  onFocusEntry,
}: CommandMenuProps) {
  const { t } = useTranslation();
  const headingIdPrefix = useId();
  const listRef = useRef<HTMLDivElement>(null);

  // The list scrolls past 40vh, and the focus is conveyed by id rather than by
  // moving the caret — so nothing brings the focused row into view on its own.
  // Instant rather than smooth (unlike `Menu`): a held arrow key would queue
  // animations behind the focus it is already past.
  useEffect(() => {
    const list = listRef.current;
    const focused = list?.querySelector(`[data-active="true"]`);
    // The first row of a section brings its heading along, and the very first
    // row takes the list to the end of its scroll.
    const heading = focused?.previousElementSibling;
    if (heading && heading.getAttribute("role") !== "option") heading.scrollIntoView({ block: "nearest" });
    focused?.scrollIntoView({ block: "nearest" });
    if (list && activeIndex === 0) list.scrollTop = 0;
  }, [activeIndex, entries]);

  // Activating on mousedown, with the default suppressed: a click that first
  // blurred the textarea would take the caret out of the composer.
  const activate = (index: number) => (event: MouseEvent) => {
    event.preventDefault();
    onActivate(index);
  };

  // Nothing to offer: a status line rather than a listbox with no options, the
  // same swap `Menu` makes. The panel still shows — the placeholder has just
  // invited the user to type `/`, so vanishing would read as a broken hint.
  if (entries.length === 0) {
    return (
      <div id={id} className={styles.menu} role="status">
        <p className={styles.empty}>{t(`chatbot.commandMenu.${empty}`)}</p>
      </div>
    );
  }

  const headings: Record<CommandMenuSource, string> = {
    team: teamName
      ? t("chatbot.commandMenu.sections.team", { name: teamName })
      : t("chatbot.commandMenu.sections.teamFallback"),
    personal: t("chatbot.commandMenu.sections.personal"),
    platform: t("chatbot.commandMenu.sections.platform"),
    agents: t("chatbot.mentions.section"),
    actions: t("chatbot.commandMenu.sections.actions"),
  };
  // Rows keep their index in `entries`: option ids and the focus are global.
  const indexed = entries.map((entry, index) => ({ entry, index }));
  // Within a source, entries with a finer section split into one group per
  // section, in order of appearance (the caller keeps each one contiguous).
  const sections = SECTION_ORDER.flatMap((source) => {
    const groups: { key: string; source: CommandMenuSource; title: string; rows: typeof indexed }[] = [];
    for (const row of indexed.filter(({ entry }) => entry.source === source)) {
      const key = row.entry.section ? `${source}:${row.entry.section.key}` : source;
      let group = groups.find((candidate) => candidate.key === key);
      if (!group) {
        group = { key, source, title: row.entry.section?.title ?? headings[source], rows: [] };
        groups.push(group);
      }
      group.rows.push(row);
    }
    return groups;
  });

  return (
    <div
      id={id}
      ref={listRef}
      className={styles.menu}
      role="listbox"
      aria-label={ariaLabel ?? t("chatbot.commandMenu.ariaLabel")}
      data-tour={TOUR_ANCHORS.chatCommandMenu}
    >
      {sections.map(({ key, source, title, rows }, position) => (
        <div
          key={key}
          className={styles.group}
          role="group"
          aria-labelledby={`${headingIdPrefix}-${position}`}
          data-source={source}
          data-tour={source === "platform" ? TOUR_ANCHORS.chatSkills : undefined}
        >
          <Tooltip content={title} asChild>
            <div tabIndex={0} id={`${headingIdPrefix}-${position}`} className={styles.groupTitle}>
              {title}
            </div>
          </Tooltip>
          {rows.map(({ entry, index }) => (
            <Tooltip
              content={
                entry.kind === "skill"
                  ? skillTooltip(entry.name, entry.description)
                  : entry.description?.trim() || entry.name
              }
              asChild
              key={`${entry.kind === "prompt" ? entry.promptTeamId : entry.kind === "agent" ? "agent" : "platform"}:${entry.promptId}`}
            >
              <div
                id={optionId(index)}
                className={styles.row}
                role="option"
                data-tour-demo-choice={entry.kind === "prompt" && isTourDemoPrompt(entry.promptId) ? "" : undefined}
                aria-selected={index === activeIndex}
                data-active={index === activeIndex}
                onMouseMove={() => onFocusEntry(index)}
                onMouseDown={activate(index)}
              >
                <span className={styles.rowIcon} aria-hidden>
                  {entry.kind === "skill" ? (
                    <Icon category="outlined" type="customPlatformSkill" />
                  ) : entry.kind === "action" ? (
                    <Icon
                      category="outlined"
                      type={entry.command === "new" ? "add" : entry.command === "fork" ? "fork_right" : "delete"}
                    />
                  ) : entry.kind === "agent" ? (
                    <Icon category="outlined" type={entry.icon ?? "support_agent"} />
                  ) : (
                    <Icon category="outlined" type="chat" />
                  )}
                </span>
                <span className={styles.rowText}>
                  <span className={styles.rowLabel}>
                    {entry.kind === "skill"
                      ? entry.name !== entry.command
                        ? `${entry.name} (${entry.command})`
                        : entry.command
                      : entry.kind === "agent"
                        ? `@${entry.name}`
                        : `${prefix}${entry.command}`}
                  </span>
                  <em className={styles.rowDescription}>{entry.description?.trim() || entry.name}</em>
                </span>
              </div>
            </Tooltip>
          ))}
        </div>
      ))}
    </div>
  );
});
