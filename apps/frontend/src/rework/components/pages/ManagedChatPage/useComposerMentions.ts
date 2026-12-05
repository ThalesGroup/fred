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

import { useCallback, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CommandMenuEntry } from "@shared/molecules/CommandMenu/CommandMenu";
import type { CommandKeyEvent, CommandTriggerBinding } from "@shared/molecules/RichInputField/RichInputField";
import type { InlineMentionToken } from "@shared/molecules/RichInputField/InlineSkillInput";
import { AGENT_MENTION, findMentions, type MentionableAgent } from "@rework/utils/agentMentions";
import type { ComposerCommandsMenu } from "./useComposerCommands";

const NO_AGENTS: readonly MentionableAgent[] = [];

/**
 * The composer's `@` menu (#3799): the agents the current agent may ask.
 *
 * It layers over the command trigger rather than beside it: the same field,
 * the same menu component and the same keys, so `/` and `@` behave alike.
 * Picking an agent writes `@Name` in the line, where it shows as a token; the
 * line's tokens are what the message mentions.
 */
export function useComposerMentions(params: {
  /** None while the agent is unknown or has no delegation. */
  agents: readonly MentionableAgent[] | undefined;
  enabled: boolean;
  value: string;
  onChange: (value: string) => void;
  trigger: CommandTriggerBinding;
}): {
  trigger: CommandTriggerBinding;
  menu: ComposerCommandsMenu | null;
  tokens: InlineMentionToken[];
} {
  const { t } = useTranslation();
  const { enabled, value, trigger } = params;
  const agents = params.agents ?? NO_AGENTS;
  const [query, setQuery] = useState<string | null>(null);
  const [range, setRange] = useState<{ start: number; end: number }>();
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  const [ownRequest, setOwnRequest] = useState<{ id: number; caret: number }>();
  const listboxId = useId();
  const optionIdPrefix = useId();

  const mentions = useMemo(() => (enabled ? findMentions(value, agents) : []), [enabled, value, agents]);
  const tokens = useMemo(
    () =>
      mentions.map(({ from, to, agent }) => ({
        kind: AGENT_MENTION,
        from,
        to,
        name: agent.name,
        description: agent.description,
        icon: agent.icon,
      })),
    [mentions],
  );

  const entries = useMemo<CommandMenuEntry[]>(() => {
    if (query === null) return [];
    const needle = query.toLowerCase();
    const hits = agents.filter((agent) => agent.name.toLowerCase().includes(needle));
    const starts = (agent: MentionableAgent) => agent.name.toLowerCase().startsWith(needle);
    // One section per space level (project, team, organization), kept in the
    // agents' order so each stays contiguous; best matches first within it.
    const spaces = [...new Set(agents.map((agent) => agent.space?.id))];
    const rank = (agent: MentionableAgent) => spaces.indexOf(agent.space?.id) * 2 + (starts(agent) ? 0 : 1);
    return [...hits]
      .sort((a, b) => rank(a) - rank(b))
      .map((agent) => ({
        kind: "agent",
        source: "agents",
        icon: agent.icon,
        section: agent.space && {
          key: agent.space.id,
          title: t(`chatbot.mentions.groups.${agent.space.kind}`, { name: agent.space.name }),
        },
        agentInstanceId: agent.id,
        promptId: agent.id,
        command: agent.name,
        name: agent.name,
        description: agent.description,
      }));
  }, [agents, query, t]);
  const safeIndex = entries.length === 0 ? 0 : Math.min(activeIndex, entries.length - 1);
  // A completed mention under the caret is not a query: the menu stays shut.
  const open =
    enabled &&
    focused &&
    query !== null &&
    query !== dismissedQuery &&
    entries.length > 0 &&
    !mentions.some((token) => token.from === range?.start);

  const state = useRef({ open, entries, safeIndex, range, value, query });
  state.current = { open, entries, safeIndex, range, value, query };
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const onMentionQueryChange = useCallback((next: string | null, nextRange?: { start: number; end: number }) => {
    setQuery(next);
    setRange(next === null ? undefined : nextRange);
    setActiveIndex(0);
    setDismissedQuery((dismissed) => (dismissed === next ? dismissed : null));
  }, []);

  const complete = useCallback((entry: CommandMenuEntry) => {
    const { range: active, value: input } = state.current;
    if (!active || entry.kind !== "agent") return;
    // The rest of the word under the caret goes too, as with a command.
    const end = active.end + (/^[^\s@]*/.exec(input.slice(active.end))?.[0].length ?? 0);
    const token = `@${entry.name}`;
    const trailing = input.slice(end);
    const separator = /^\s/.test(trailing) ? "" : " ";
    const next = input.slice(0, active.start) + token + separator + trailing;
    paramsRef.current.trigger.onDraftEdit?.([{ from: active.start, to: end, insert: token.length + separator.length }]);
    paramsRef.current.onChange(next);
    setOwnRequest((previous) => ({ id: (previous?.id ?? 0) + 1, caret: active.start + token.length + 1 }));
  }, []);

  const onKeyDown = useCallback(
    (event: CommandKeyEvent): boolean => {
      const current = state.current;
      if (!current.open) return false;
      const count = current.entries.length;
      switch (event.key) {
        case "Escape":
          event.preventDefault();
          setDismissedQuery(current.query);
          return true;
        case "ArrowDown":
          event.preventDefault();
          setActiveIndex((index) => Math.min(index + 1, count - 1));
          return true;
        case "ArrowUp":
          event.preventDefault();
          setActiveIndex((index) => Math.max(Math.min(index, count - 1) - 1, 0));
          return true;
        case "Tab":
        case "Enter":
          if (event.key === "Enter" && (event.shiftKey || event.nativeEvent.isComposing)) return false;
          event.preventDefault();
          complete(current.entries[current.safeIndex]);
          return true;
        default:
          return false;
      }
    },
    [complete],
  );

  const onActivate = useCallback(
    (index: number) => {
      const entry = state.current.entries[index];
      if (entry) complete(entry);
    },
    [complete],
  );
  const onFocusEntry = useCallback((index: number) => setActiveIndex(index), []);
  const optionId = useCallback((index: number) => `${optionIdPrefix}-${index}`, [optionIdPrefix]);

  // One caret request for the field: whichever of the two menus moved last.
  const lastCommandRequest = useRef(trigger.selectionRequest);
  const lastOwnRequest = useRef(ownRequest);
  const selectionRequest = useRef(trigger.selectionRequest);
  if (trigger.selectionRequest !== lastCommandRequest.current) {
    lastCommandRequest.current = trigger.selectionRequest;
    selectionRequest.current = trigger.selectionRequest;
  }
  if (ownRequest !== lastOwnRequest.current) {
    lastOwnRequest.current = ownRequest;
    selectionRequest.current = ownRequest;
  }

  const commandKeyDown = trigger.onKeyDown;
  const commandFocusChange = trigger.onFocusChange;
  const combined: CommandTriggerBinding = {
    ...trigger,
    selectionRequest: selectionRequest.current,
    onMentionQueryChange: enabled && agents.length > 0 ? onMentionQueryChange : undefined,
    onKeyDown: (event) => onKeyDown(event) || commandKeyDown(event),
    onFocusChange: (next) => {
      setFocused(next);
      commandFocusChange(next);
    },
    ...(open ? { listboxId, open: true, activeDescendantId: optionId(safeIndex) } : {}),
  };

  const menu = useMemo<ComposerCommandsMenu | null>(
    () =>
      open
        ? { id: listboxId, entries, activeIndex: safeIndex, empty: "noMatch", optionId, onActivate, onFocusEntry }
        : null,
    [open, listboxId, entries, safeIndex, optionId, onActivate, onFocusEntry],
  );

  return { trigger: combined, menu, tokens };
}
