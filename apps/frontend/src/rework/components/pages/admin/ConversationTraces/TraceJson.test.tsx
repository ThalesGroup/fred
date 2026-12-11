// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { formatTraceJson } from "./formatTraceJson";
import TraceJson from "./TraceJson";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@core/hooks/useConversationTraceAccess", () => ({
  useConversationTraceAccess: () => ({
    organizationId: "organization",
    canRead: true,
    canManage: true,
    isLoading: false,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const writeRichClipboard = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@rework/utils/clipboardUtils", () => ({ writeRichClipboard }));

it("indents captured JSON without changing number or string tokens and copies the original text", async () => {
  const raw = ' \r\n{"id":9223372036854775807,"id":-0,"array":[1e900,{},[],"x\\u0020y,]"]}\r\n';
  const code = formatTraceJson(raw);
  expect(code).toBe(
    '{\n  "id": 9223372036854775807,\n  "id": -0,\n  "array": [\n    1e900,\n    {},\n    [],\n    "x\\u0020y,]"\n  ]\n}',
  );

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<TraceJson code={code!} label="Captured payload" copyText={raw} />));
    const editor = host.querySelector<HTMLElement>(".cm-editor");
    expect(EditorView.findFromDOM(editor!)?.state.doc.toString()).toBe(code);
    expect(host.querySelector(".cm-foldGutter [title]")).toBeTruthy();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="common.copyCode"]')?.click());
    expect(writeRichClipboard).toHaveBeenCalledWith("", raw);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each(['{"truncated":1', "[DONE]", "upstream unavailable"])("keeps non-JSON evidence in the raw view (%s)", (raw) => {
  expect(formatTraceJson(raw)).toBeUndefined();
});

it("folds only the root tools and marks message objects by their recorded roles", () => {
  const code = formatTraceJson(
    '{"messages":[{"role":"system","content":"Instructions"},{"role":"user","tools":["in message"]},{"type":"ai","content":"Response","nested":{"role":"tool","content":"Nested result"}}],"tools":["root tool"]}',
  )!;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<TraceJson label="Request" code={code} modelRequest />));
    expect(host.querySelectorAll(".cm-foldPlaceholder")).toHaveLength(1);
    expect(host.querySelector(".cm-content")?.textContent).not.toContain("root tool");
    expect(host.querySelector(".cm-content")?.textContent).toContain("in message");
    function markedLines(role: string) {
      return [...host.querySelectorAll(`[data-message-role="${role}"]`)].map((line) => line.textContent).join(" ");
    }
    expect(markedLines("system")).toContain('"Instructions"');
    expect(markedLines("user")).toContain('"in message"');
    expect(markedLines("assistant")).toContain('"Response"');
    expect(markedLines("assistant")).not.toContain('"Nested result"');
    expect(markedLines("tool")).toContain('"Nested result"');
    act(() => host.querySelector<HTMLElement>(".cm-foldPlaceholder")?.click());
    expect(host.querySelector(".cm-content")?.textContent).toContain("root tool");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("wraps multiline strings as plain text in place and keeps the original evidence available", async () => {
  const content = "# Review\r\n\r\n  - Use the original **text**.";
  const code = JSON.stringify(
    { message: { content, literal: "Keep \\n untouched" }, tools: [{ name: "test" }] },
    null,
    2,
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <TraceJson label="Captured payload" code={code} modelRequest toolbarActions={<button>Raw</button>} />,
      ),
    );
    const scrollRegion = host.querySelector<HTMLElement>('[data-trace-navigation="code"]')!;
    const editorElement = host.querySelector<HTMLElement>(".cm-editor")!;
    const editor = EditorView.findFromDOM(editorElement);
    const [raw, wrap] = [...host.querySelectorAll<HTMLButtonElement>("button")];
    expect(scrollRegion.tabIndex).toBe(0);
    expect(scrollRegion.getAttribute("aria-label")).toBe("Captured payload");
    expect(raw.textContent).toBe("Raw");
    expect(wrap.getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector(".trace-multiline-string-body")).toBeNull();
    expect(host.querySelectorAll(".cm-foldPlaceholder")).toHaveLength(1);

    act(() => wrap.click());
    const value = host.querySelector(".trace-multiline-string-body");
    expect(value?.textContent).toBe(content.replace(/\r/g, ""));
    expect(host.querySelector(".cm-lineWrapping")).toBeTruthy();
    expect(host.querySelector(".cm-content")?.textContent).toContain('"Keep \\\\n untouched"');
    expect(host.querySelectorAll(".cm-foldPlaceholder")).toHaveLength(1);
    expect(EditorView.findFromDOM(editorElement)).toBe(editor);
    expect(editor?.state.doc.toString()).toBe(code);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="common.copyCode"]')?.click());
    expect(writeRichClipboard).toHaveBeenLastCalledWith("", code);

    act(() => wrap.click());
    expect(host.querySelector(".trace-multiline-string-body")).toBeNull();
    expect(host.querySelector(".cm-lineWrapping")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
