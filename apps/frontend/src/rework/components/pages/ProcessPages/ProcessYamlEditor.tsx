// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The YAML tab: CodeMirror with the YAML language, mounted once and fed from
// outside like PromptEditor (an incoming value replaces the document only when
// it differs, so typing never rebuilds the editor). `goToLine` lets the checks
// panel move the cursor to a finding.

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { Annotation, Compartment, EditorState, Transaction } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { type Ref, useEffect, useImperativeHandle, useRef } from "react";
import styles from "./ProcessYamlEditor.module.css";

export interface ProcessYamlEditorHandle {
  /** Moves the cursor to the start of a 1-based line, scrolls to it and focuses the editor. */
  goToLine: (line: number) => void;
}

const externalSync = Annotation.define<boolean>();

const yamlHighlighting = HighlightStyle.define([
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], class: styles.key },
  { tag: [tags.string, tags.content, tags.special(tags.string)], class: styles.value },
  { tag: [tags.number, tags.bool, tags.null, tags.keyword], class: styles.literal },
  { tag: tags.comment, class: styles.comment },
  { tag: [tags.punctuation, tags.separator, tags.squareBracket, tags.brace, tags.meta], class: styles.punctuation },
]);

const editState = (readOnly: boolean) => [
  EditorState.readOnly.of(readOnly),
  EditorView.contentAttributes.of({ "aria-readonly": String(readOnly) }),
];

export function ProcessYamlEditor({
  value,
  onChange,
  ariaLabel,
  readOnly = false,
  ref,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  readOnly?: boolean;
  ref?: Ref<ProcessYamlEditorHandle>;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const editable = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          lineNumbers(),
          highlightActiveLine(),
          drawSelection(),
          yaml(),
          indentUnit.of("  "),
          syntaxHighlighting(yamlHighlighting),
          EditorView.contentAttributes.of({ "aria-label": ariaLabel, spellcheck: "false" }),
          editable.current.of(editState(readOnly)),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (update.transactions.some((tr) => tr.annotation(externalSync))) return;
            onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
      parent: host,
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Mount once; value and readOnly are reconfigured by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    // A view edit is a real change of the document: kept in the undo history.
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      annotations: [externalSync.of(true), Transaction.addToHistory.of(true)],
    });
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: editable.current.reconfigure(editState(readOnly)) });
  }, [readOnly]);

  useImperativeHandle(
    ref,
    () => ({
      goToLine: (line: number) => {
        const view = viewRef.current;
        if (!view) return;
        const target = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
        view.dispatch({
          selection: { anchor: target.from },
          effects: EditorView.scrollIntoView(target.from, { y: "center" }),
        });
        view.focus();
      },
    }),
    [],
  );

  return <div ref={hostRef} className={styles.host} />;
}
