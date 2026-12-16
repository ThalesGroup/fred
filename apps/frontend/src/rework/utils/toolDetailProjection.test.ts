// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import type { ChatMessage, ToolFailure } from "../../slices/runtime/runtimeOpenApi";
import { documentReadTraceSteps, decodeToolDetail, projectToolDetail, toolRequestFacts } from "./toolDetailProjection";
import { groupTraceEntries, toolResultContent, entryLabel, type TraceEntry } from "./traceUtils";
import en from "../../locales/en/translation.json";
import fr from "../../locales/fr/translation.json";

function entry(
  name: string,
  args: Record<string, unknown> = {},
  content = "",
  failure: ToolFailure | null = null,
): Extract<TraceEntry, { kind: "combo" }> {
  const base: ChatMessage = {
    session_id: "session",
    exchange_id: "turn",
    rank: 1,
    timestamp: "2026-12-01T10:00:00Z",
    role: "assistant",
    channel: "tool_call",
    parts: [],
  };
  return {
    kind: "combo",
    call: { ...base, parts: [{ type: "tool_call", call_id: "call", name, args }] },
    result: {
      ...base,
      rank: 2,
      role: "tool",
      channel: "tool_result",
      parts: [{ type: "tool_result", call_id: "call", content, failure }],
    },
  };
}

const project = (value: Extract<TraceEntry, { kind: "combo" }>) => projectToolDetail(value, [value]);

describe("recorded tool business details", () => {
  it("keeps credentials, internal scope and arbitrary custom inputs out", () => {
    const args = {
      title: "Report password=hidden-secret https://internal/?token=hidden-url",
      content_markdown: "private-content",
      headers: { authorization: "private-header" },
      api_key: "private-key",
    };
    const known = JSON.stringify(project(entry("write_document", args)));
    expect(known).toContain("Report");
    for (const hidden of ["hidden-secret", "hidden-url", "private-content", "private-header", "private-key"])
      expect(known).not.toContain(hidden);
    expect(project(entry("mcp__custom__write_document", args)).request).toEqual([]);
    expect(project(entry("custom_tool", args, JSON.stringify(args))).result).toEqual([]);
  });

  it.each([undefined, { code: "not_approved" } as ToolFailure])(
    "does not reveal unapproved inputs in title or details: %s",
    (failure) => {
      const value = entry("read_file", { file_path: "PENDING_INPUT_SECRET.txt" });
      if (!failure) delete value.result;
      else value.result!.parts = [{ type: "tool_result", call_id: "call", content: "", failure }];
      expect(toolRequestFacts(value)).toEqual([]);
      expect(entryLabel(value, (key, values) => key + JSON.stringify(values))).not.toContain("PENDING_INPUT_SECRET");
    },
  );

  it("retains complete SQL and safe malformed identifiers on first-party failures", () => {
    const sql = "select " + "column, ".repeat(300) + "last_column from data";
    const value = entry(
      "mcp__knowledge_flow__query_tabular_documents_2",
      { sql, dataset_uids: ["missing-dataset"], authorization: "private" },
      "provider password=private",
      { code: "invalid_arguments" },
    );
    expect(toolRequestFacts(value)).toContainEqual({ label: "sql", value: sql });
    expect(toolRequestFacts(value)).toContainEqual({ label: "dataset_uids", value: "missing-dataset" });
    expect(project(value).result).toEqual([]);
    expect(JSON.stringify(project(value))).not.toContain("private");
  });

  it("uses extraction counts actually recorded, including zero and truncation", () => {
    const footer = "\n\n[Document extraction: 0 matching items in 3 processed text chunks.]";
    const zero = project(
      entry(
        "extract_from_document",
        { what_to_extract: "requirements" },
        "No items matching 'requirements' were found in the processed text." + footer,
      ),
    );
    expect(zero.result).toEqual([
      { label: "item_count", value: 0 },
      { label: "chunks_processed", value: 3 },
    ]);
    expect(zero.notice).toBe("emptyExtraction");
    const limited = project(
      entry(
        "extract_from_document",
        {},
        "- requirement\n\n[Document extraction: 1 matching items in 3 processed text chunks.]\n\n[Note: the document exceeded the processing cap and was read head+tail; some middle content may be omitted.]",
      ),
    );
    expect(limited.excerpt).toBe("- requirement");
    expect(limited.notice).toBe("extractionLimited");
    expect(project(entry("extract_from_document", {}, "older result without counts")).result).toEqual([]);
  });

  it("reads the recorded pagination footer and bounds the excerpt", () => {
    const content =
      "A".repeat(2000) +
      "\n\n[More text remains — chars 0–2000 of 4000 read. You have NOT seen the whole document yet; do not present this page as the complete document. You may call this tool again with offset=2000 to continue reading.]";
    const detail = project(entry("read_document", { offset: 0 }, content));
    expect(detail.result).toContainEqual({ label: "next_offset", value: 2000 });
    expect(detail.result).toContainEqual({ label: "total_chars", value: 4000 });
    expect(detail.excerpt).toHaveLength(1203);
    expect(project(entry("read_document", {}, "[The document has no readable text content.]")).notice).toBe(
      "emptyDocument",
    );
  });

  it("unwraps a graph result without exposing its private block metadata or errors", () => {
    const wrapped = JSON.stringify({
      tool_ref: "write_document",
      is_error: false,
      blocks: [{ kind: "json", data: { title: "Report", version: 2 }, metadata: { secret: "private" } }],
    });
    expect(project(entry("write_document", {}, wrapped)).result).toEqual([
      { label: "title", value: "Report" },
      { label: "version", value: 2 },
    ]);
    expect(
      decodeToolDetail(
        JSON.stringify({
          tool_ref: "write_document",
          is_error: true,
          blocks: [{ kind: "text", text: "provider password=private" }],
        }),
      ),
    ).toEqual({ content: "", data: null });
  });

  it("recovers saved delivery facts from this call, without borrowing another file", () => {
    expect(project(entry("build_presentation", {}, "Delivered: 'report.pptx', 7 slides.")).result).toEqual([
      { label: "file_name", value: "report.pptx" },
      { label: "slide_count", value: 7 },
    ]);
    expect(project(entry("build_presentation", {}, "Plan proposed: nothing was built yet.")).notice).toBe(
      "presentationPlan",
    );
    expect(
      project(entry("list_images_in_folder", { folder: "Images" }, '[{"document_id":"private-id","name":"logo.png"}]'))
        .result,
    ).toEqual([{ label: "image_count", value: 1 }]);
  });

  it("keeps field and message labels aligned in both catalogues", () => {
    const english = en.rework.chatTrace.toolDetail;
    const french = fr.rework.chatTrace.toolDetail;
    expect(Object.keys(english.fields).sort()).toEqual(Object.keys(french.fields).sort());
    expect(Object.keys(english.messages).sort()).toEqual(Object.keys(french.messages).sort());
  });
});

// Exact suffixes emitted by document_read_common.document_tool_result and
// team_wiki._ok, after their pagination/extraction banners.
const sourceReference =
  '\n\nSource reference (use this exact link; never display internal identifiers): {"title": "Report", "href": "/spaces/space/documents/report"}';
const wikiCitation =
  "\n\n[Canonical citation URL: /spaces/space/wiki/overview\nUse this exact URL when citing this source. It is relative to Fred; do not invent a host or rebuild the path from the title.]";

describe("producer citation suffixes", () => {
  it("keeps document pagination and excerpts when followed by the canonical source", () => {
    const content =
      "Hello" +
      "\n\n[More text remains — chars 0–5 of 10 read. You have NOT seen the whole document yet; do not present this page as the complete document. You may call this tool again with offset=5 to continue reading.]" +
      sourceReference;
    const detail = project(entry("read_document", {}, content));
    expect(detail.excerpt).toBe("Hello");
    expect(detail.result).toContainEqual({ label: "read_range", value: "0-5" });
    expect(detail.result).toContainEqual({ label: "next_offset", value: 5 });
    expect(detail.result).toContainEqual({ label: "total_chars", value: 10 });
  });

  it("recognizes end and empty document banners before their source reference", () => {
    const end = project(entry("read_document", {}, "Hello\n\n[End of document (5 chars total).]" + sourceReference));
    expect(end.excerpt).toBe("Hello");
    expect(end.notice).toBe("endOfDocument");
    expect(
      project(entry("read_document", {}, "\n\n[The document has no readable text content.]" + sourceReference)).notice,
    ).toBe("emptyDocument");
  });

  it("keeps extraction counts and truncation with the producer's trailing source", () => {
    const detail = project(
      entry(
        "extract_from_document",
        {},
        "- requirement\n\n[Document extraction: 1 matching items in 3 processed text chunks.]\n\n[Note: the document exceeded the processing cap and was read head+tail; some middle content may be omitted.]" +
          sourceReference,
      ),
    );
    expect(detail.excerpt).toBe("- requirement");
    expect(detail.notice).toBe("extractionLimited");
    expect(detail.result).toContainEqual({ label: "item_count", value: 1 });
    expect(detail.result).toContainEqual({ label: "chunks_processed", value: 3 });
  });

  it.each([false, true])("keeps summary prose without model citation instructions (wrapped: %s)", (wrapped) => {
    const content = "A useful summary." + sourceReference;
    const recorded = wrapped
      ? JSON.stringify({ tool_ref: "summarize_document", is_error: false, blocks: [{ kind: "text", text: content }] })
      : content;
    expect(decodeToolDetail(recorded).content).toBe("A useful summary.");
  });

  it.each(["wiki_read_page", "wiki_read_file"])(
    "recognizes actual complete and partial wiki segments for %s",
    (name) => {
      const end = project(entry(name, {}, "# Overview\n\nHello\n\n[End reached (5 chars total).]" + wikiCitation));
      expect(end.excerpt).toBe("# Overview\n\nHello");
      const partial = project(
        entry(
          name,
          {},
          `Hello\n\n[Read chars 0-5 of 10. MORE TEXT REMAINS — you have NOT seen all of it yet. Call ${name}('Overview', offset=5) to keep reading before relying on or replacing its content.]` +
            wikiCitation,
        ),
      );
      expect(partial.excerpt).toBe("Hello");
    },
  );
});

describe("document read progression from recorded results", () => {
  const read = (rank: number, start = 0, body = "abc", total = 12) => {
    const end = start + [...body].length;
    const footer =
      end < total
        ? `\n\n[More text remains — chars ${start}–${end} of ${total} read. You have NOT seen the whole document yet; do not present this page as the complete document. You may call this tool again with offset=${end} to continue reading.]`
        : `\n\n[End of document (${total} chars total).]`;
    const value = entry("read_document", { document_uid: "doc", offset: start }, body + footer);
    value.call.rank = rank;
    value.result!.rank = rank + 1;
    value.call.parts = [
      {
        type: "tool_call",
        call_id: `read-${rank}`,
        name: "read_document",
        args: { document_uid: "doc", offset: start },
      },
    ];
    value.result!.parts = [{ type: "tool_result", call_id: `read-${rank}`, content: body + footer }];
    return value;
  };
  const steps = (entries: TraceEntry[], partial = false) => [...documentReadTraceSteps(entries, partial).values()];

  it("reconstructs the start, another passage and exact reread after saving", () => {
    const entries = [read(1), read(3, 3), read(5, 3), read(7, 3, "xyz")];
    expect(steps(entries)).toEqual(["start", "otherPassage", "readAgain", "otherPassage"]);
    const saved = groupTraceEntries(JSON.parse(JSON.stringify(entries.flatMap((item) => [item.call, item.result!]))));
    expect(steps(saved)).toEqual(steps(entries));
    // Same body at a different range is a different passage.
    expect(steps([read(1), read(3, 3)])).toEqual(["start", "otherPassage"]);
  });

  it("uses completion ranks, including a parallel call completing first", () => {
    const slow = read(1);
    slow.result!.rank = 8;
    expect(steps([slow, read(2), read(4)])).toEqual(["start", "passage", "readAgain"]);
    delete slow.result;
    expect(steps([slow, read(2), read(4)])).toEqual(["passage", "readAgain"]);
  });

  it("does not infer an initial read from a partial history", () => {
    expect(steps([read(5)], true)).toEqual(["passage"]);
    expect(steps([read(5), read(7, 3), read(9, 3)], true)).toEqual(["passage", "otherPassage", "readAgain"]);
  });

  it("isolates documents, sessions and exchanges", () => {
    const otherTurn = read(3);
    otherTurn.call.exchange_id = otherTurn.result!.exchange_id = "other-turn";
    const otherSession = read(5);
    otherSession.call.session_id = otherSession.result!.session_id = "other-session";
    const otherDocument = read(7);
    otherDocument.call.parts = [
      { type: "tool_call", call_id: "other-doc", name: "read_document", args: { document_uid: "other-doc" } },
    ];
    expect(steps([read(1), otherTurn, otherSession, otherDocument])).toEqual(["start", "start", "start", "start"]);
  });

  it("counts Unicode code points in the last passage and leaves one-call reads unchanged", () => {
    expect(steps([read(1, 0, "abc", 3)])).toEqual([]);
    expect(steps([read(1, 0, "abc", 5), read(3, 3, "😀é", 5), read(5, 3, "😀é", 5)])).toEqual([
      "start",
      "otherPassage",
      "readAgain",
    ]);
  });

  it.each([sourceReference, wikiCitation])("reuses the producer decoder for direct and Graph pages: %s", (suffix) => {
    const direct = read(1);
    const content = toolResultContent(direct.result!) + suffix;
    direct.result!.parts = [{ type: "tool_result", call_id: "read-1", content }];
    const graph = read(3);
    graph.result!.parts = [
      {
        type: "tool_result",
        call_id: "read-3",
        content: JSON.stringify({
          tool_ref: "read_document",
          is_error: false,
          blocks: [{ kind: "text", text: content }],
        }),
      },
    ];
    expect(steps([direct, graph])).toEqual(["start", "readAgain"]);
  });

  it("keeps failed, empty, unrecognized and third-party reads without a cue", () => {
    const failed = read(1);
    failed.result!.parts = [
      {
        type: "tool_result",
        call_id: "read-1",
        content: toolResultContent(failed.result!),
        failure: { code: "not_approved" },
      },
    ];
    expect(
      steps([
        failed,
        entry("read_document", { document_uid: "doc" }, "unrecognized"),
        entry("read_document", { document_uid: "doc" }, "\n\n[The document has no readable text content.]"),
        entry("mcp__external__read_document", { document_uid: "doc" }, toolResultContent(read(3).result!)),
      ]),
    ).toEqual([]);
    expect(steps([read(1, 0, "", 12), read(3, -1), read(5, 0, "abc", 2)])).toEqual([]);
  });
});
