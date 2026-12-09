// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { json, jsonLanguage } from "@codemirror/lang-json";
import { foldEffect, foldGutter, foldKeymap, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, keymap, lineNumbers, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { SyntaxNode } from "@lezer/common";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import type { TraceMaskedField } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { TraceCodeViewer, TraceTextContent } from "./TraceCodeViewer";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import styles from "./ConversationTraces.module.css";

const traceSyntax = HighlightStyle.define([
  { tag: tags.propertyName, color: "var(--primary)" },
  { tag: tags.string, color: "var(--success)" },
  { tag: tags.number, color: "var(--tertiary)" },
  { tag: [tags.bool, tags.null], color: "var(--error)" },
]);

const traceEditorTheme = EditorView.theme({
  "&": {
    fontSize: "0.8125rem",
    color: "var(--on-surface)",
    background: "var(--surface-container-low)",
  },
  ".cm-scroller": { overflow: "auto", maxHeight: "var(--trace-code-max-height, 32lh)" },
  ".cm-content": { padding: "var(--spacing-xs) 0" },
  ".cm-gutters": {
    color: "var(--on-surface-retreat)",
    background: "var(--surface-container-low)",
    borderColor: "var(--outline-muted)",
  },
  ".cm-foldGutter .cm-gutterElement, .cm-foldPlaceholder": { cursor: "pointer" },
  ".cm-foldPlaceholder": {
    color: "var(--primary)",
    background: "var(--surface-container)",
    borderColor: "var(--outline-variant)",
  },
  ".cm-line[data-message-role]": { boxShadow: "inset var(--spacing-2xs) 0 var(--trace-message-role-color)" },
  ".cm-line[data-message-role=system]": { "--trace-message-role-color": "var(--info)" },
  ".cm-line[data-message-role=user]": { "--trace-message-role-color": "var(--warning)" },
  ".cm-line[data-message-role=assistant]": { "--trace-message-role-color": "var(--secondary)" },
  ".cm-line[data-message-role=tool]": { "--trace-message-role-color": "var(--success)" },
  ".cm-line.trace-wrap-indent": {
    paddingInlineStart: "calc(6px + var(--trace-line-indent))",
    textIndent: "calc(-1 * var(--trace-line-indent))",
  },
  ".trace-multiline-string": { color: "var(--success)" },
  ".trace-multiline-string-body": {
    display: "block",
    paddingInlineStart: "2ch",
    textIndent: "0",
  },
  ".cm-scroller:focus-visible": { outline: "1px solid var(--outline)", outlineOffset: "-1px" },
});

class MultilineStringWidget extends WidgetType {
  private readonly contentLineCount: number;

  constructor(readonly text: string) {
    super();
    this.contentLineCount = text.split("\n").length;
  }

  eq(other: MultilineStringWidget) {
    return this.text === other.text;
  }

  get lineBreaks() {
    // The string contents sit between a separate opening and closing quote.
    return this.contentLineCount + 1;
  }

  toDOM() {
    const widget = document.createElement("span");
    widget.className = "trace-multiline-string";
    const body = document.createElement("span");
    body.className = "trace-multiline-string-body";
    body.textContent = this.text;
    // A final empty content line should not collapse into the closing quote.
    if (this.text.endsWith("\n")) body.append(document.createElement("br"));
    widget.append('"', body, '"');
    return widget;
  }
}

class MaskedFieldWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly indent: number,
  ) {
    super();
  }

  eq(other: MaskedFieldWidget) {
    return this.text === other.text && this.indent === other.indent;
  }

  toDOM() {
    const widget = document.createElement("div");
    widget.className = styles.jsonAnnotation;
    widget.textContent = this.text;
    widget.style.paddingInlineStart = this.indent + "ch";
    widget.contentEditable = "false";
    return widget;
  }
}

function jsonProperty(node: SyntaxNode | null, code: string, key: string) {
  const quoted = JSON.stringify(key);
  return node?.getChildren("Property").find((property) => {
    const name = property.getChild("PropertyName");
    return name && code.slice(name.from, name.to) === quoted;
  });
}

function annotationLayout(
  view: EditorView,
  root: SyntaxNode | null,
  code: string,
  annotations: TraceMaskedField[],
  label: (field: TraceMaskedField) => string,
) {
  const elementNames = new Set(["Array", "Object", "String", "Number", "True", "False", "Null"]);
  function child(node: SyntaxNode, key: string | number) {
    if (typeof key === "string") {
      return jsonProperty(node, code, key)?.lastChild;
    }
    let index = 0;
    for (let item = node.firstChild; item; item = item.nextSibling) {
      if (elementNames.has(item.name) && index++ === key) return item;
    }
    return null;
  }
  return Decoration.set(
    annotations.flatMap((field) => {
      const parent = field.parent.reduce<SyntaxNode | null>(
        (node, key) => (node ? (child(node, key) ?? null) : null),
        root,
      );
      if (!parent || parent.name !== "Object") return [];
      const next = parent.getChildren("Property")[field.position];
      const offset = next?.from ?? parent.to - 1;
      const line = view.state.doc.lineAt(offset);
      const indent = (line.text.match(/^ */)?.[0].length ?? 0) + (next ? 0 : 2);
      // Empty objects occupy one line. Place their annotations after the line.
      const after = !next && line.number === view.state.doc.lineAt(parent.from).number;
      return [
        Decoration.widget({
          widget: new MaskedFieldWidget(label(field), indent),
          block: true,
          side: after ? 1 : -1,
        }).range(after ? line.to : line.from),
      ];
    }),
    true,
  );
}

const messageRoleStyles = {
  system: Decoration.line({ attributes: { "data-message-role": "system" } }),
  user: Decoration.line({ attributes: { "data-message-role": "user" } }),
  assistant: Decoration.line({ attributes: { "data-message-role": "assistant" } }),
  tool: Decoration.line({ attributes: { "data-message-role": "tool" } }),
};

function messageRole(object: SyntaxNode, code: string): keyof typeof messageRoleStyles | undefined {
  const field = jsonProperty(object, code, "role")?.getChild("String");
  switch (field && code.slice(field.from, field.to)) {
    case '"system"':
      return "system";
    case '"user"':
      return "user";
    case '"assistant"':
      return "assistant";
    case '"tool"':
      return "tool";
  }
  const langChainType = jsonProperty(object, code, "type")?.getChild("String");
  if (!langChainType || !jsonProperty(object, code, "content")) return;
  switch (code.slice(langChainType.from, langChainType.to)) {
    case '"system"':
      return "system";
    case '"human"':
      return "user";
    case '"ai"':
      return "assistant";
    case '"tool"':
      return "tool";
  }
}

function multilineString(token: string) {
  if (!/\\(?:[nr]|u000[ad])/i.test(token)) return;
  try {
    const value = JSON.parse(token) as string;
    if (/[\r\n]/.test(value)) {
      return Decoration.replace({ widget: new MultilineStringWidget(value.replace(/\r\n?/g, "\n")) });
    }
  } catch {
    // Keep an invalid or partial string as captured.
  }
}

function traceLineLayout(
  code: string,
  tree: ReturnType<typeof jsonLanguage.parser.parse>,
  wrapLines: boolean,
  showRoleMarkers: boolean,
) {
  const roles = new Map<number, keyof typeof messageRoleStyles | undefined>();
  const multilineStrings = new Map<number, Decoration | undefined>();

  function decorateVisibleLines(view: EditorView) {
    const { doc } = view.state;
    const decorations: Range<Decoration>[] = [];
    let lastDecoratedLine = 0;
    let lastDecoratedString = -1;
    for (const { from, to } of view.visibleRanges) {
      const first = Math.max(lastDecoratedLine + 1, doc.lineAt(from).number);
      const last = doc.lineAt(to).number;
      lastDecoratedLine = last;
      for (let lineNumber = first; lineNumber <= last; lineNumber++) {
        const line = doc.line(lineNumber);
        const indent = line.text.length - line.text.trimStart().length;
        if (indent === line.text.length) continue;

        const token = showRoleMarkers ? tree.resolveInner(line.from + indent, 1) : null;
        for (let node = token; node; node = node.parent) {
          if (node.name !== "Object") continue;
          if (!roles.has(node.from)) roles.set(node.from, messageRole(node, code));
          const role = roles.get(node.from);
          if (!role) continue;
          decorations.push(messageRoleStyles[role].range(line.from));
          break;
        }

        if (wrapLines && indent) {
          decorations.push(
            Decoration.line({
              class: "trace-wrap-indent",
              attributes: { style: `--trace-line-indent: min(${indent}ch, 30%)` },
            }).range(line.from),
          );
        }
      }

      if (!wrapLines) continue;
      tree.iterate({
        from,
        to,
        enter(node) {
          if (node.name !== "String" || node.from <= lastDecoratedString) return;
          lastDecoratedString = node.from;
          if (!multilineStrings.has(node.from)) {
            multilineStrings.set(node.from, multilineString(code.slice(node.from, node.to)));
          }
          const decoration = multilineStrings.get(node.from);
          if (decoration) decorations.push(decoration.range(node.from, node.to));
        },
      });
    }
    return Decoration.set(decorations, true);
  }

  return ViewPlugin.fromClass(
    class {
      decorations;

      constructor(view: EditorView) {
        this.decorations = decorateVisibleLines(view);
      }

      update(update: ViewUpdate) {
        if (update.viewportChanged) this.decorations = decorateVisibleLines(update.view);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

export default function TraceJson({
  code = "",
  label,
  copyText = code,
  modelRequest = false,
  showRoleMarkers = true,
  annotations,
  toolbarLeading,
  toolbarActions,
  rawText,
  placeholder,
}: {
  code?: string;
  label: string;
  copyText?: string;
  modelRequest?: boolean | "input";
  showRoleMarkers?: boolean;
  annotations?: TraceMaskedField[];
  toolbarLeading?: ReactNode;
  toolbarActions?: ReactNode;
  rawText?: string;
  placeholder?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const [annotationLayer] = useState(() => new Compartment());
  const [layoutLayer] = useState(() => new Compartment());
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [wrapLines, setWrapLines] = useState(false);
  const isRaw = rawText !== undefined;
  const hasPlaceholder = placeholder != null;
  // Match CodeMirror's line endings so syntax node offsets refer to the displayed document.
  const displayCode = useMemo(() => code.replace(/\r\n?/g, "\n"), [code]);
  const tree = useMemo(() => jsonLanguage.parser.parse(displayCode), [displayCode]);
  const foldLabel = t("rework.admin.conversationTraces.http.foldJson");
  const unfoldLabel = t("rework.admin.conversationTraces.http.unfoldJson");

  useEffect(() => {
    if (!host.current || hasPlaceholder) return;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: displayCode,
        extensions: [
          json(),
          lineNumbers(),
          foldGutter({ openText: "▾", closedText: "▸" }),
          keymap.of(foldKeymap),
          EditorState.phrases.of({ "Fold line": foldLabel, "Unfold line": unfoldLabel, unfold: unfoldLabel }),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.contentAttributes.of({
            "aria-readonly": "true",
            lang: i18n.language,
          }),
          syntaxHighlighting(traceSyntax),
          traceEditorTheme,
          layoutLayer.of([]),
          annotationLayer.of([]),
        ],
      }),
    });
    view.scrollDOM.tabIndex = 0;
    view.scrollDOM.setAttribute("role", "region");
    view.scrollDOM.setAttribute("aria-label", label);
    view.scrollDOM.dataset.traceNavigation = "code";
    const root = modelRequest ? tree.topNode.getChild("Object") : null;
    const request =
      modelRequest === "input" ? (jsonProperty(root, displayCode, "input")?.getChild("Object") ?? null) : root;
    const toolsProperty = jsonProperty(request, displayCode, "tools");
    const tools = toolsProperty?.getChild("Array") ?? toolsProperty?.getChild("Object");
    if (tools && tools.to - tools.from > 2) {
      view.dispatch({ effects: foldEffect.of({ from: tools.from + 1, to: tools.to - 1 }) });
    }
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [
    displayCode,
    label,
    i18n.language,
    foldLabel,
    unfoldLabel,
    modelRequest,
    tree,
    annotationLayer,
    layoutLayer,
    hasPlaceholder,
  ]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    if (!wrapLines && !showRoleMarkers) {
      view.dispatch({ effects: layoutLayer.reconfigure([]) });
      return;
    }
    const lineLayout = traceLineLayout(displayCode, tree, wrapLines, showRoleMarkers);
    view.dispatch({ effects: layoutLayer.reconfigure(wrapLines ? [EditorView.lineWrapping, lineLayout] : lineLayout) });
  }, [
    displayCode,
    foldLabel,
    hasPlaceholder,
    i18n.language,
    label,
    layoutLayer,
    modelRequest,
    showRoleMarkers,
    tree,
    unfoldLabel,
    wrapLines,
  ]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    const extension =
      showAnnotations && annotations?.length
        ? EditorView.decorations.of(
            annotationLayout(view, tree.topNode.firstChild, displayCode, annotations, (field) =>
              t(
                `rework.admin.conversationTraces.masking.${
                  field.invalid_json == null ? "field" : field.invalid_json ? "invalidArguments" : "validArguments"
                }`,
                {
                  field: field.key,
                  type: t(`rework.admin.conversationTraces.masking.types.${field.value_type}`),
                },
              ),
            ),
          )
        : [];
    view.dispatch({ effects: annotationLayer.reconfigure(extension) });
  }, [
    annotations,
    annotationLayer,
    displayCode,
    foldLabel,
    hasPlaceholder,
    i18n.language,
    label,
    modelRequest,
    showAnnotations,
    t,
    tree,
    unfoldLabel,
  ]);

  return (
    <TraceCodeViewer
      label={label}
      language={isRaw ? "text" : "json"}
      copyText={hasPlaceholder ? undefined : (rawText ?? copyText)}
      toolbarLeading={toolbarLeading}
      toolbarActions={
        <>
          {toolbarActions}
          {!isRaw && (
            <Button
              type="button"
              size="2xs"
              variant={wrapLines ? "tonal" : "text"}
              color={wrapLines ? "primary" : "on-surface"}
              aria-pressed={wrapLines}
              onClick={() => setWrapLines((current) => !current)}
            >
              {t(`${TRACE_TRANSLATION_PREFIX}.fullscreen.wrapLines`)}
            </Button>
          )}
          {!isRaw && !!annotations?.length && (
            <label className={styles.annotationToggle}>
              <input
                type="checkbox"
                checked={showAnnotations}
                onChange={(event) => setShowAnnotations(event.target.checked)}
              />
              {t("rework.admin.conversationTraces.masking.toggle")}
            </label>
          )}
        </>
      }
    >
      <div key={label} ref={host} hidden={isRaw || hasPlaceholder} />
      {placeholder ?? (isRaw && <TraceTextContent code={rawText} label={label} />)}
    </TraceCodeViewer>
  );
}
