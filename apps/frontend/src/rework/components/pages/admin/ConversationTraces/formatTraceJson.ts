// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { jsonLanguage } from "@codemirror/lang-json";
import type { SyntaxNode } from "@lezer/common";

const parser = jsonLanguage.parser.configure({ strict: true });
const maxFormattedLength = 4 * 1024 * 1024;

function jsonProperty(source: string, object: SyntaxNode | null, name: string) {
  const property = object?.getChildren("Property").find((item) => {
    const key = item.getChild("PropertyName");
    return key && JSON.parse(source.slice(key.from, key.to)) === name;
  });
  return property?.lastChild;
}

/** Project the original arguments without rounding numbers or re-encoding values. */
export function formatMcpToolArguments(source: string): string | undefined {
  try {
    const root = parser.parse(source).topNode.getChild("Object");
    const method = jsonProperty(source, root, "method");
    if (method?.name !== "String" || JSON.parse(source.slice(method.from, method.to)) !== "tools/call") return;
    const params = jsonProperty(source, root, "params");
    if (params?.name !== "Object" || jsonProperty(source, params, "name")?.name !== "String") return;
    const args = jsonProperty(source, params, "arguments");
    if (!args) return "{}";
    if (args.name === "Object") return formatTraceJson(source.slice(args.from, args.to));
  } catch {
    return undefined;
  }
}

/** Add indentation between tokens without interpreting any captured values. */
export function formatTraceJson(raw: string): string | undefined {
  const source = raw.replace(/^\uFEFF/, "");
  try {
    const token = parser.parse(source).cursor();
    let depth = 0;
    let previous = "";
    let formatted = "";
    while (token.next()) {
      const { name, from, to } = token;
      if (name === "Object" || name === "Array" || name === "Property") continue;

      const closes = name === "}" || name === "]";
      if (closes) depth--;
      const afterOpening = previous === "{" || previous === "[";
      if (previous === "," || (afterOpening && !closes) || (closes && !afterOpening)) {
        formatted += "\n" + "  ".repeat(Math.min(depth, 20));
      } else if (previous === ":") {
        formatted += " ";
      }
      formatted += source.slice(from, to);
      if (formatted.length > maxFormattedLength) return source;
      if (name === "{" || name === "[") depth++;
      previous = name;
    }
    return formatted;
  } catch {
    // Partial JSON and plain text are displayed as received.
    return undefined;
  }
}
