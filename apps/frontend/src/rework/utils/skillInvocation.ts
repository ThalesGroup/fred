// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0.

import type {
  CommandDescriptor,
  CommandPromptDescriptor,
  SkillInvocation,
  TurnCommand,
} from "../../slices/runtime/runtimeOpenApi";
import { isMentionTokenAt } from "./agentMentions";

/** Most prompt commands one message may hold. Mirrors `MAX_TURN_PROMPTS` in
 *  fred-sdk (`contracts/context.py`): the runtime refuses a longer list. */
export const MAX_TURN_PROMPTS = 16;

/** A prompt command of the typed line, with the text read from its library. */
export interface ResolvedPromptCommand {
  command: string;
  promptId: string;
  promptName: string;
  /** Position of the `/command` token in the typed line. */
  from: number;
  to: number;
  text: string;
}

/**
 * The text to send for a line holding prompt commands, and its descriptor.
 * Each command is replaced in place by its prompt; the list records where each
 * prompt's text sits, so the transcript can show one prompt on its own.
 */
export function assemblePromptTurn(
  draft: string,
  prompts: readonly ResolvedPromptCommand[],
): { text: string; command: TurnCommand } {
  const ordered = [...prompts].sort((a, b) => a.from - b.from);
  const own: string[] = [];
  const listed: NonNullable<TurnCommand["prompts"]> = [];
  let text = "";
  const push = (segment: string) => {
    const offset = text ? text.length + 2 : 0;
    text = text ? `${text}\n\n${segment}` : segment;
    return offset;
  };
  let cursor = 0;
  for (const prompt of ordered) {
    const before = draft.slice(cursor, prompt.from).trim();
    if (before) {
      own.push(before);
      push(before);
    }
    const body = prompt.text;
    listed.push({
      command: prompt.command,
      prompt_id: prompt.promptId,
      prompt_name: prompt.promptName,
      draft_offset: prompt.from,
      text_offset: push(body),
      text_length: body.length,
    });
    cursor = prompt.to;
  }
  const after = draft.slice(cursor).trim();
  if (after) {
    own.push(after);
    push(after);
  }
  const first = ordered[0];
  const appended = own.join("\n\n");
  return {
    text,
    command: {
      command: first.command,
      ...(appended ? { appended_text: appended } : {}),
      prompt_id: first.promptId,
      prompt_name: first.promptName,
      draft_text: draft,
      draft_command_offset: first.from,
      prompts: listed,
    },
  };
}

/**
 * The prompt list of a stored descriptor, when it fits the turn it came with.
 * The list is client-supplied and unchecked by the runtime: one that does not
 * fit is ignored whole and the turn renders from the single fields.
 */
export function usablePromptList(
  command: CommandDescriptor | null | undefined,
  text: string,
): CommandPromptDescriptor[] | null {
  const list = command?.prompts;
  const draft = command?.draft_text;
  if (!Array.isArray(list) || !list.length || list.length > MAX_TURN_PROMPTS || typeof draft !== "string") return null;
  const index = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
  let draftEnd = 0;
  let textEnd = 0;
  for (const entry of list) {
    if (typeof entry?.command !== "string" || !entry.command) return null;
    if (!index(entry.draft_offset) || !index(entry.text_offset) || !index(entry.text_length)) return null;
    if (entry.text_length < 1 || entry.draft_offset < draftEnd || entry.text_offset < textEnd) return null;
    if (!findSkillInvocations(draft, [entry.command]).some((token) => token.from === entry.draft_offset)) return null;
    draftEnd = entry.draft_offset + entry.command.length + 1;
    textEnd = entry.text_offset + entry.text_length;
    if (textEnd > text.length) return null;
  }
  return list;
}

/** Every `/name` or `$name`: a name delimited by whitespace or a text boundary. */
export function findCommandWords(value: string) {
  const result: { name: string; from: number; to: number }[] = [];
  for (const match of value.matchAll(/(?:^|\s)[/$]([a-z0-9_-]+)(?=\s|$)/g)) {
    const from = match.index + match[0].length - match[1].length - 1;
    // A price must not trigger catalog loading or run a numeric prompt.
    if (!isCommandTokenAt(value, from, match[1])) continue;
    result.push({ name: match[1], from, to: from + match[1].length + 1 });
  }
  return result;
}

/** The one rule for a token: `/name` or `$name` at `from`, delimited on both sides by
 *  whitespace or a text boundary. A character glued to it makes it plain text. */
export function isCommandTokenAt(value: string, from: number, name: string): boolean {
  const to = from + name.length + 1;
  return (
    (value[from] === "/" || (value[from] === "$" && !/^-?\d+$/.test(name))) &&
    value.slice(from + 1, to) === name &&
    (from === 0 || /\s/.test(value[from - 1])) &&
    (to === value.length || /\s/.test(value[to]))
  );
}

/** Whether a composer choice still stands where it was made: `/name` for a
 *  command, `@name` for an agent mention. */
export function isChoiceTokenAt(value: string, choice: { kind: string; from: number; name: string }): boolean {
  return choice.kind === "mention"
    ? isMentionTokenAt(value, choice.from, choice.name)
    : isCommandTokenAt(value, choice.from, choice.name);
}

/** Resolve only complete, whitespace-delimited names in the current catalog. */
export function findSkillInvocations(value: string, names: readonly string[], requireDelimiter = false) {
  return findCommandWords(value).filter(
    (word) => names.includes(word.name) && (!requireDelimiter || word.to < value.length),
  );
}

export function findSkillInvocation(value: string, names: readonly string[], requireDelimiter = false) {
  return findSkillInvocations(value, names, requireDelimiter)[0] ?? null;
}

/** Older turns stored the request separately from the skill's name. */
export function skillInvocationText(text: string, name?: string | null): string {
  if (!name) return text;
  const legacy = `/skill ${name}`;
  if (text === legacy || text.startsWith(legacy + " ") || text.startsWith(legacy + "\n"))
    return `/${name}${text.slice(legacy.length)}`;
  if (findSkillInvocation(text, [name])) return text;
  return `/${name}${text ? " " + text : ""}`;
}

/** Reconstruct mixed legacy turns from their descriptors; canonical drafts win. */
export function skillInvocationsText(
  text: string,
  names: readonly string[],
  command?: CommandDescriptor | null,
): string {
  if (command?.draft_text != null) return command.draft_text;
  if (command && names.length) {
    const request = skillInvocationsText(command.appended_text ?? "", names);
    return `/${command.command}${request ? " " + request : ""}`;
  }
  return [...names].reverse().reduce((value, name) => skillInvocationText(value, name), text);
}

function skillLabelText(label: HTMLElement): string {
  return `${label.dataset.skillPrefix ?? "/"}${label.dataset.skillName}`;
}

/** Preserve native cross-message separators, replacing only the selected badge labels. */
function nativeSkillSelectionText(range: Range, container: HTMLElement, selection: Selection): string | null {
  const labels = Array.from(container.querySelectorAll<HTMLElement>("[data-skill-name]")).filter(
    (label) => range.intersectsNode(label) && label.textContent !== skillLabelText(label),
  );
  if (!labels.length || selection.rangeCount !== 1) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const nativeText = selection.toString();
  const serialize = (slice: Range) => {
    selection.removeAllRanges();
    selection.addRange(slice);
    return selection.toString();
  };
  try {
    const edits: { from: number; to: number; text: string }[] = [];
    for (const label of labels) {
      const selected = range.cloneRange();
      selected.selectNodeContents(label);
      if (selected.compareBoundaryPoints(Range.START_TO_START, range) < 0)
        selected.setStart(range.startContainer, range.startOffset);
      if (selected.compareBoundaryPoints(Range.END_TO_END, range) > 0)
        selected.setEnd(range.endContainer, range.endOffset);
      if (selected.collapsed) continue;
      const prefix = range.cloneRange();
      prefix.setEnd(selected.startContainer, selected.startOffset);
      const before = serialize(prefix).trimEnd();
      const text = serialize(selected);
      if (!text || !nativeText.startsWith(before)) return null;
      const from = nativeText.indexOf(text, before.length);
      if (from < 0) return null;
      edits.push({ from, to: from + text.length, text: skillLabelText(label) });
    }
    return edits
      .sort((a, b) => b.from - a.from)
      .reduce((text, edit) => text.slice(0, edit.from) + edit.text + text.slice(edit.to), nativeText);
  } finally {
    if (anchorNode && focusNode) selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }
}

/** Same-turn copies omit icon glyphs and use canonical skill names. */
export function selectedSkillText(range: Range, container: HTMLElement, selection?: Selection): string | null {
  if (!container.contains(range.commonAncestorContainer)) return null;
  const regionOf = (node: Node) =>
    (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)?.closest("[data-skill-message]");
  const region = regionOf(range.startContainer);
  if (!region || region !== regionOf(range.endContainer))
    return selection ? nativeSkillSelectionText(range, container, selection) : null;
  const copiedRange = range.cloneRange();
  for (const label of Array.from(region.querySelectorAll("[data-skill-name]"))) {
    if (label.contains(copiedRange.startContainer)) copiedRange.setStartBefore(label);
    if (label.contains(copiedRange.endContainer)) copiedRange.setEndAfter(label);
  }
  const fragment = copiedRange.cloneContents();
  fragment.querySelectorAll('.material-symbols-outlined[aria-hidden="true"]').forEach((icon) => icon.remove());
  fragment.querySelectorAll<HTMLElement>("[data-skill-name]").forEach((label) => {
    label.textContent = skillLabelText(label);
  });
  const text = fragment.textContent ?? "";
  const touchesBadge = Array.from(region.querySelectorAll("[data-skill-name]")).some((label) =>
    range.intersectsNode(label),
  );
  return touchesBadge || text !== range.toString() ? text : null;
}

/** An occurrence keeps its resource identity even when another skill has the same name. */
export function skillReferenceAt(
  references: readonly SkillInvocation[] | undefined,
  token: { name: string; from: number },
) {
  const candidates = (references ?? []).filter((s) => s.name === token.name);
  const exact = candidates.find((s) => s.draft_offset === token.from);
  if (exact) return exact;
  return candidates.length === 1 && candidates[0].draft_offset == null ? candidates[0] : undefined;
}
