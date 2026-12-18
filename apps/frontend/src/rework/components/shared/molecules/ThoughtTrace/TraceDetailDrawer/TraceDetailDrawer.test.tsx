// @vitest-environment happy-dom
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

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, ToolFailure } from "../../../../../../slices/runtime/runtimeOpenApi";
import { groupTraceEntries, type TraceEntry } from "../../../../../utils/traceUtils";
import { TraceDetailDrawer } from "./TraceDetailDrawer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (
      key: string,
      options?: {
        answer?: string;
        count?: number;
        duration?: string;
        name?: string;
        number?: number;
        status?: number;
      },
    ) => {
      if (key === "chatbot.hitlOtherAnswerWithText") return `Other: ${options?.answer ?? ""}`;
      if (key === "rework.chatTrace.sqlQuery") return "Query";
      if (key === "rework.chatTrace.sqlResponse") return "Response";
      if (key === "rework.chatTrace.emptyQuerySuccess")
        return "Query executed successfully: 0 rows matched the conditions.";
      if (key === "rework.chatTrace.failure.arguments") return "Call arguments:";
      if (key === "rework.chatTrace.failure.error") return "Error:";
      if (key === "rework.chatTrace.failure.unexpected") return "This step failed unexpectedly.";
      if (key === "rework.chatTrace.failure.httpStatus") return `HTTP status ${options?.status ?? ""}`;
      if (key === "rework.chatTrace.failure.reference") return "Reference:";
      if (key === "rework.chatTrace.tabular.keyword") return "Search term:";
      if (key === "rework.chatTrace.tabular.catalogForDocument")
        return `Reading the summary of document “${options?.name}”.`;
      if (key === "rework.chatTrace.tabular.catalogForWorkbook") return "Reading the workbook summary.";
      if (key === "rework.chatTrace.rows") return `${options?.count ?? 0} rows`;
      if (key === "rework.chatTrace.partialRows") return `Partial result: first ${options?.count ?? 0} rows`;
      if (key === "rework.chatTrace.tables")
        return `${options?.count ?? 0} ${options?.count === 1 ? "table" : "tables"}`;
      if (key === "rework.chatTrace.tabular.tableNumber") return `Table ${options?.number ?? 0}`;
      if (key === "rework.chatTrace.toolLabels.mcp.tabular.readQuery") return "Reading data";
      if (key === "rework.chatTrace.toolLabels.mcp.tabular.documents") return "Listing data files";
      if (key === "rework.chatTrace.toolLabels.mcp.tabular.markdown") return "Reading the workbook catalog";
      if (key === "rework.chatTrace.toolLabels.mcp.tabular.schemas") return "Reading tabular schemas";
      if (key === "rework.chatTrace.toolLabels.mcp.tabular.descriptions") return "Reading data structure";
      if (key === "rework.chatTrace.toolLabels.mcp.tabular.search") return "Searching data";
      if (key === "rework.chatTrace.readDocument.documentLabel") return `Reading ${options?.name}`;
      if (key === "rework.chatTrace.readDocument.folderLabel") return `Reading the folder ${options?.name}`;
      if (key === "rework.chatTrace.toolStatus.failure") return "Failed";
      if (key === "rework.chatTrace.toolStatus.success") return "Success";
      if (key === "rework.chatTrace.executionTime") return `Execution time: ${options?.duration ?? ""}`;
      if (key.startsWith("rework.chatTrace.conversationFile.labels."))
        return `${key.split(".").pop()} ${options?.name}`;
      return key;
    },
    i18n: { language: "en" },
  }),
}));

vi.mock("../../CodeBlock/CodeBlock", () => ({
  CodeBlock: ({
    code,
    copyText,
    language,
    hideCopy,
  }: {
    code: string;
    copyText?: string;
    language?: string;
    hideCopy?: boolean;
  }) => (
    <div>
      <pre data-language={language} data-copy-text={copyText}>
        {code}
      </pre>
      {!hideCopy && <button aria-label="Copy code">Copy</button>}
    </div>
  ),
}));

vi.mock("../../../../../../common/config", () => ({ getConfig: () => ({ frontend_basename: "/fred" }) }));
vi.mock("../../MermaidBlock/MermaidBlock", () => ({ MermaidBlock: () => null }));
vi.mock("../../MindMapBlock", () => ({ MindMapBlock: () => null }));

vi.mock("../../InlineDrawer/InlineDrawer", () => ({
  InlineDrawer: ({
    title,
    titleAccessory,
    children,
  }: {
    title: string;
    titleAccessory?: ReactNode;
    children: ReactNode;
  }) => (
    <section aria-label={title}>
      <header>
        {title}
        {titleAccessory}
      </header>
      {children}
    </section>
  ),
}));

const INVALID: ToolFailure = { code: "invalid_arguments", status: 400 };
const UNEXPECTED: ToolFailure = { code: "unexpected" };

function message(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    session_id: "s1",
    exchange_id: "e1",
    rank: 0,
    timestamp: "2026-01-01T00:00:00.000Z",
    role: "assistant",
    channel: "final",
    parts: [],
    ...overrides,
  };
}

describe("TraceDetailDrawer inactive HITL", () => {
  it.each(["unavailable", "unknown"])("does not show %s questions as running", (status) => {
    const entry: TraceEntry = {
      kind: "combo",
      call: message({
        channel: "tool_call",
        metadata: { extras: { hitl_resume_status: status } },
        parts: [{ type: "tool_call", call_id: "question", name: "ask_user", args: { question: "Choose" } }],
      }),
    };
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain(`data-status="${status}"`);
    expect(html).toContain(`rework.chatTrace.toolStatus.${status}`);
    expect(html).not.toContain('data-status="running"');
    expect(html).not.toContain("running");
  });
});

describe("TraceDetailDrawer query_tabular_documents failure", () => {
  it("shows the submitted SQL and engine error without HTTP transport details", () => {
    const entry: TraceEntry = {
      kind: "combo",
      call: message({
        channel: "tool_call",
        parts: [
          {
            type: "tool_call",
            call_id: "call-1",
            name: "query_tabular_documents",
            args: { sql: "SELECT amount_typo FROM d_sales" },
          },
        ],
      }),
      result: message({
        channel: "tool_result",
        role: "tool",
        parts: [
          {
            type: "tool_result",
            call_id: "call-1",
            failure: { code: "invalid_arguments", status: 400 },
            content:
              'Binder Error: Referenced column "amount_typo" not found in FROM clause!\n' +
              'Candidate bindings: "amount"\n\n' +
              "LINE 1: SELECT amount_typo FROM d_sales\n" +
              "                       ^",
            latency_ms: 42,
          },
        ],
      }),
    };

    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);

    expect(html).toContain('data-status="failure"');
    expect(html).toContain('aria-label="Execution time: 42ms"');
    expect(html).toContain("Query");
    expect(html).toContain("SELECT\n  amount_typo\nFROM\n  d_sales");
    expect(html).toContain('data-copy-text="SELECT amount_typo FROM d_sales"');
    expect(html).toContain("Error:");
    expect(html).toContain("Referenced column &quot;amount_typo&quot; not found in FROM clause!");
    expect(html).not.toContain("Binder Error");
    expect(html).not.toContain("Candidate bindings");
    expect(html).not.toContain("LINE 1");
    expect(html).toContain("HTTP status 400");
    expect(html).not.toContain("0 row");
    expect(html.match(/aria-label="Copy code"/g)).toHaveLength(1);
  });

  it("always shows an explicit response block when the query returns zero rows", () => {
    const entry: TraceEntry = {
      kind: "combo",
      call: message({
        channel: "tool_call",
        parts: [
          {
            type: "tool_call",
            call_id: "call-2",
            name: "mcp__knowledge_flow__query_tabular_documents",
            args: { sql: "SELECT * FROM d_sales WHERE 1 = 0" },
          },
        ],
      }),
      result: message({
        channel: "tool_result",
        role: "tool",
        parts: [
          {
            type: "tool_result",
            call_id: "call-2",
            content: JSON.stringify({
              sql_query: "SELECT * FROM d_sales WHERE 1 = 0",
              rows: [],
              error: null,
            }),
            latency_ms: 12,
          },
        ],
      }),
    };

    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);

    expect(html).toContain("Query");
    expect(html).toContain("SELECT\n  *\nFROM\n  d_sales\nWHERE\n  1 = 0");
    expect(html).toContain('data-copy-text="SELECT * FROM d_sales WHERE 1 = 0"');
    expect(html).toContain("Response");
    expect(html).toContain('data-status="success"');
    expect(html).toContain('aria-label="Execution time: 12ms"');
    expect(html).toContain("Query executed successfully: 0 rows matched the conditions.");
    expect(html).toContain("0 rows");
    expect(html).toMatch(/<pre data-language="json"[^>]*>\[\]<\/pre>/);
    expect(html.match(/aria-label="Copy code"/g)).toHaveLength(2);
  });

  it("says a result cut at the row limit is partial", () => {
    const sqlEntry = (truncated: boolean): TraceEntry => ({
      kind: "combo",
      call: message({
        channel: "tool_call",
        parts: [
          {
            type: "tool_call",
            call_id: "call-3",
            name: "mcp__knowledge_flow__query_tabular_documents",
            args: { sql: "SELECT * FROM d_sales" },
          },
        ],
      }),
      result: message({
        channel: "tool_result",
        role: "tool",
        parts: [
          {
            type: "tool_result",
            call_id: "call-3",
            content: JSON.stringify({
              sql_query: "SELECT * FROM d_sales",
              rows: [{ a: 1 }, { a: 2 }],
              truncated,
              row_limit: 2,
            }),
            latency_ms: 5,
          },
        ],
      }),
    });

    const partial = renderToStaticMarkup(<TraceDetailDrawer entry={sqlEntry(true)} onClose={() => undefined} />);
    expect(partial).toContain("Partial result: first 2 rows");
    const complete = renderToStaticMarkup(<TraceDetailDrawer entry={sqlEntry(false)} onClose={() => undefined} />);
    expect(complete).toContain("2 rows");
    expect(complete).not.toContain("Partial result");
  });
});

function tabularEntry(
  name: string,
  content: unknown,
  failure: ToolFailure | null = null,
  callId = "tabular-1",
): Extract<TraceEntry, { kind: "combo" }> {
  return {
    kind: "combo",
    call: message({
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: callId, name, args: {} }],
    }),
    result: message({
      channel: "tool_result",
      role: "tool",
      parts: [
        {
          type: "tool_result",
          call_id: callId,
          failure,
          content: typeof content === "string" ? content : JSON.stringify(content),
          latency_ms: 18,
        },
      ],
    }),
  };
}

describe("TraceDetailDrawer safe tabular diagnostics", () => {
  it("keeps unrecognized envelope fields out of an unrelated tool's curated SQL view", () => {
    const entry = tabularEntry("mcp__other__custom_query", {
      sql_query: "SELECT amount FROM data",
      rows: [{ amount: 1 }],
      private_metadata: "do-not-copy-this-field",
    });
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("SELECT");
    expect(html).not.toContain("do-not-copy-this-field");
    expect(html).not.toContain("tokenEstimates");
  });
  it.each([
    "Exactly one SQL statement is allowed",
    "Query exceeded the per-query memory budget. Add filters, aggregate, or select fewer columns.",
    "Out of Range Error: overflow in addition",
  ])("preserves existing curated SQL errors: %s", (content) => {
    const entry = webEntry("query_tabular_documents", { sql: "SELECT 1", dataset_uids: ["bad-id"] }, content, INVALID);
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain(content);
    expect(html).not.toContain("failed unexpectedly");
  });

  it.each([42, null])("keeps invalid SQL arguments inspectable: %s", (sql) => {
    const entry = webEntry("query_tabular_documents", { sql }, "", INVALID);
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("rework.chatTrace.toolDetail.fields.sql");
    expect(html).toContain(sql === null ? "rework.chatTrace.toolDetail.noValue" : ">42<");
  });

  it.each([
    "AUTHENTICATION_REQUIRED: unrelated malformed provider content",
    "Provider Error: password=example-secret",
    "Authentication Error: access_token=example-token",
    "AUTHENTICATION_REQUIRED: Authentication was refused (HTTP 401). Authentication must be restored before retrying. extra provider text",
  ])("never derives a diagnosis or the SQL view from the result text: %s", (content) => {
    const html = renderToStaticMarkup(
      <TraceDetailDrawer
        entry={webEntry("query_tabular_documents", { sql: "SELECT 1" }, content, UNEXPECTED)}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("failed unexpectedly");
    expect(html).not.toContain("Authentication was refused");
    expect(html).not.toContain("provider content");
    expect(html).not.toContain("example-secret");
    expect(html).not.toContain("example-token");
  });

  it("shows the actual submitted arguments and a safe cause without recovery advice", () => {
    const entry = webEntry(
      "mcp__knowledge_flow__describe_tabular_documents_2",
      {
        document_uids: ["invalid-workbook.xlsx"],
        table_names: ["Commandes"],
        access_token: "private-token",
        team_id: "hidden-team",
      },
      "",
      UNEXPECTED,
    );
    if (entry.result)
      entry.result.parts = [
        {
          type: "tool_result",
          call_id: "web-1",
          failure: { code: "authentication_required", status: 401, message: "Authentication was refused." },
          content: "Authentication must be restored before retrying.",
        },
      ];
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("rework.chatTrace.toolDetail.request");
    expect(html).toContain("invalid-workbook.xlsx");
    expect(html).toContain("table_names");
    expect(html).toContain("Commandes");
    expect(html).toContain("Authentication was refused.");
    expect(html).toContain("HTTP status 401");
    for (const hidden of [
      "private-token",
      "hidden-team",
      "access_token",
      "team_id",
      "restored",
      "retrying",
      "Reconnect",
      "Suite",
    ]) {
      expect(html).not.toContain(hidden);
    }
  });

  it.each(["", "private exception https://internal.example/?token=secret"])(
    "keeps no-argument failures understandable and redacted: %s",
    (content) => {
      const entry = tabularEntry("list_tabular_documents", content, UNEXPECTED);
      const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
      expect(html).toContain("failed unexpectedly");
      expect(html).not.toContain('data-language="json"');
      expect(html).not.toContain("private exception");
      expect(html).not.toContain("internal.example");
    },
  );
});

describe("TraceDetailDrawer ask_user choices", () => {
  it("highlights the selected choice and keeps descriptions in the drawer", () => {
    const call = message({
      channel: "tool_call",
      parts: [
        {
          type: "tool_call",
          call_id: "call-bread",
          name: "ask_user",
          args: {
            choices: [
              { id: "baguette", label: "Baguette", description: "Crispy bread" },
              { id: "complet", label: "Pain complet", description: "High in fibre" },
            ],
          },
        },
      ],
    });
    const messages = [
      message({
        channel: "hitl_request",
        role: "system",
        parts: [
          {
            type: "hitl_request",
            question: "Which bread?",
            stage: "agent_question",
            occurrence_id: "call-bread",
            choices: [
              { id: "baguette", label: "Baguette" },
              { id: "complet", label: "Pain complet" },
            ],
          },
        ],
      }),
      message({
        channel: "hitl_response",
        role: "user",
        parts: [
          {
            type: "hitl_response",
            occurrence_id: "call-bread",
            choice_id: "complet",
          },
        ],
      }),
    ];
    const html = renderToStaticMarkup(
      <TraceDetailDrawer entry={{ kind: "combo", call }} messages={messages} onClose={() => undefined} />,
    );
    expect(html).toContain("Which bread?");
    expect(html).toContain("High in fibre");
    expect(html).toMatch(/data-selected="true"[^>]*>.*Pain complet/s);
    expect(html).not.toMatch(/data-selected="true"[^>]*>.*Baguette/s);
  });
});

describe("TraceDetailDrawer free-text question answer", () => {
  it("shows the user's text as the highlighted Other choice", () => {
    const call = message({
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "call-hotel", name: "ask_user", args: {} }],
    });
    const messages = [
      message({
        channel: "hitl_request",
        role: "system",
        parts: [
          {
            type: "hitl_request",
            question: "Which accommodation?",
            stage: "agent_question",
            occurrence_id: "call-hotel",
            choices: [
              { id: "hotel", label: "Hotel" },
              { id: "other", label: "Autre" },
            ],
          },
        ],
      }),
      message({
        channel: "hitl_response",
        role: "user",
        parts: [
          {
            type: "hitl_response",
            occurrence_id: "call-hotel",
            choice_id: null,
            text: "hotel avec piscine",
          },
        ],
      }),
    ];
    const html = renderToStaticMarkup(
      <TraceDetailDrawer entry={{ kind: "combo", call }} messages={messages} onClose={() => undefined} />,
    );
    expect(html).toMatch(/data-selected="true"[^>]*>.*Other: hotel avec piscine/s);
    expect(html.match(/role="listitem"/g)).toHaveLength(3);
    expect(html.match(/hotel avec piscine/g)).toHaveLength(1);
  });
});

describe("TraceDetailDrawer tabular tools", () => {
  it.each(["Audit", 'Sales "Q1"', "Sales\nQ1"])(
    "renders MCP-wrapped results with identifiers hidden for %s",
    (sheet) => {
      const documents = [
        {
          document_uid: "private-uid",
          document_name: "Audit.xlsx",
          kind: "spreadsheet",
          markdown: `# Audit\n- "${sheet}.t1"  query_alias="d_private_alias"  range=A1:B10`,
          tables: [{ query_alias: "d_private_alias", sheet: "Audit", columns: [{ name: "Amount", dtype: "float" }] }],
        },
      ];
      for (const name of ["list_tabular_documents", "describe_tabular_documents"]) {
        const entry = tabularEntry(name, { result: documents });
        const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
        expect(html).toContain("Audit.xlsx");
        if (name === "describe_tabular_documents") expect(html).toContain("Amount");
        expect(html).not.toContain("private-uid");
        expect(html).not.toContain("d_private_alias");
        expect(html).not.toContain("query_alias");
        if (name === "describe_tabular_documents") expect(html).toContain("range=A1:B10");
        expect(html).not.toContain("&quot;action&quot;");
      }
    },
  );

  it("groups CSV and workbook tables under readable document names", () => {
    const entry = tabularEntry("mcp__knowledge_flow__list_tabular_documents", [
      {
        document_uid: "uid-csv",
        document_name: "Sales.csv",
        kind: "csv",
        tables: [{ query_alias: "d_secret_csv", row_count: 12 }],
      },
      {
        document_uid: "uid-book",
        document_name: "Budget.xlsx",
        kind: "spreadsheet",
        tables: [
          { query_alias: "d_secret_q1", sheet: "Q1", title: "Revenue", row_count: 24 },
          { query_alias: "d_secret_q1_second", sheet: "Q1", title: "Q1", row_count: 7 },
          { query_alias: "d_secret_q1_margin", sheet: "Q1", title: "Margin", row_count: 10 },
          { query_alias: "d_secret_q2", sheet: "Q2", title: "Costs", row_count: 8 },
          { query_alias: "d_secret_history", sheet: "History", row_count: 12 },
        ],
      },
    ]);
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("Listing data files");
    expect(html).toContain("Sales.csv");
    expect(html).toContain("Budget.xlsx");
    expect(html).toContain("Revenue");
    expect(html).toContain("Margin");
    expect(html).toContain("Costs");
    expect(html).toContain("Table 2");
    expect(html).toContain("Table 1");
    expect(html.match(/<strong>Q1<\/strong>/g)).toHaveLength(1);
    expect(html.match(/<strong>Q2<\/strong>/g)).toHaveLength(1);
    expect(html.match(/History/g)).toHaveLength(1);
    expect(html).not.toContain("<details");
    expect(html).not.toContain("d_secret");
    expect(html).not.toContain("uid-csv");
  });

  it("shows every sheet and table in a workbook without an expand action", () => {
    const entry = tabularEntry("list_tabular_documents", [
      {
        document_uid: "uid-book",
        document_name: "Budget.xlsx",
        kind: "spreadsheet",
        tables: Array.from({ length: 12 }, (_, index) => ({
          query_alias: `d_secret_${index}`,
          sheet: `Sheet ${index + 1}`,
          row_count: index + 1,
        })),
      },
    ]);
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("Sheet 12");
    expect(html).toContain("12 rows");
    expect(html).not.toContain("rework.chatTrace.tabular.showMore");
  });

  it("shows a compact MCP list without technical identifiers or CSV table details", () => {
    const entry = tabularEntry("list_tabular_documents", [
      { document_uid: "csv-uid", document_name: "Sales.csv" },
      {
        document_uid: "excel-uid",
        document_name: "Budget.xlsx",
        tables: [{ query_alias: "private-q1", sheet: "Q1", title: "Revenue" }],
      },
    ]);
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("Sales.csv");
    expect(html).toContain("Budget.xlsx");
    expect(html).toContain("Q1");
    expect(html).toContain("Revenue");
    expect(html).not.toContain("csv-uid");
    expect(html).not.toContain("excel-uid");
    expect(html).not.toContain("private-q1");
    expect(html).not.toContain("0 rows");
  });

  it("renders the first 20 catalog lines with a control for more", () => {
    const content = ["# Workbook", ...Array.from({ length: 44 }, (_, index) => `line-${index + 1}`)].join("\n");
    const entry = tabularEntry("get_tabular_document_markdown", { document_uid: "uid-book", content });
    const list = tabularEntry(
      "list_tabular_documents",
      [{ document_uid: "uid-book", document_name: "Budget.xlsx", kind: "spreadsheet", tables: [] }],
      null,
      "list-1",
    );
    const laterList = tabularEntry(
      "list_tabular_documents",
      [{ document_uid: "uid-book", document_name: "Renamed.xlsx", kind: "spreadsheet", tables: [] }],
      null,
      "list-2",
    );
    const html = renderToStaticMarkup(
      <TraceDetailDrawer
        entry={entry}
        entries={groupTraceEntries([
          list.call,
          list.result!,
          entry.call,
          entry.result!,
          laterList.call,
          laterList.result!,
        ])}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Reading the workbook catalog");
    expect(html).toContain("Reading the summary of document “Budget.xlsx”.");
    expect(html).not.toContain("Renamed.xlsx");
    expect(html).toContain("Workbook");
    expect(html).toContain("line-19");
    expect(html).not.toContain("line-20");
    expect(html).toContain("rework.chatTrace.tabular.catalogPreview");
    expect(html).toContain("rework.chatTrace.tabular.showFullCatalog");
    expect(html).not.toContain("line-44");
    expect(html).not.toContain("uid-book");

    const withoutDocumentName = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(withoutDocumentName).toContain("Reading the workbook summary.");
  });

  it("shows table columns and sample values without leaking aliases", () => {
    const entry = tabularEntry("get_tabular_documents_schemas", [
      {
        document_uid: "uid-book",
        document_name: "Budget.xlsx",
        kind: "spreadsheet",
        tables: [
          {
            query_alias: "d_secret_q1",
            sheet: "Q1",
            title: "Revenue",
            columns: [{ name: "amount", dtype: "DOUBLE", sample_values: ["10", "20"] }],
          },
          { query_alias: "d_secret_q2", sheet: "Q2", title: "Costs", columns: [] },
        ],
      },
    ]);
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("Reading tabular schemas");
    expect(html).toContain("Revenue");
    expect(html).toContain("Costs");
    expect(html).toContain("amount");
    expect(html).toContain("DOUBLE");
    expect(html).toContain("10 / 20");
    expect(html).not.toContain("d_secret");
  });

  it("shows the workbook catalog before its typed tables in a combined description", () => {
    const entry = tabularEntry("describe_tabular_documents", [
      {
        document_uid: "uid-book",
        document_name: "Budget.xlsx",
        kind: "spreadsheet",
        markdown: "# Catalog marker\nQ1 revenue",
        tables: [
          {
            query_alias: "d_secret_q1",
            sheet: "Q1",
            title: "Revenue",
            columns: [{ name: "amount", dtype: "float" }],
          },
        ],
      },
      {
        document_uid: "uid-csv",
        document_name: "Sales.csv",
        kind: "csv",
        markdown: null,
        tables: [{ query_alias: "d_secret_csv", columns: [{ name: "city", dtype: "string" }] }],
      },
    ]);
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("Reading data structure");
    expect(html.indexOf("Catalog marker")).toBeLessThan(html.indexOf("amount"));
    expect(html.indexOf("Catalog marker")).toBeLessThan(html.indexOf("rework.chatTrace.tabular.tablesHeading"));
    expect(html).toContain("Sales.csv");
    expect(html).toContain("city");
    expect(html).not.toContain("d_secret");
  });

  it("shows search matches and both partial-result warnings", () => {
    const entry = tabularEntry("search_tabular_values", {
      keyword: "Acme",
      normalized_keyword: "acme",
      matches: [
        {
          document_uid: "uid-book",
          document_name: "Budget.xlsx",
          query_alias: "d_secret_q1",
          sheet: "Q1",
          title: "Revenue",
          matched_columns: ["customer"],
          rows: [{ customer: "Acme" }],
          row_truncated: true,
        },
      ],
      tables_truncated: true,
      searched_dataset_uids: ["uid-book"],
    });
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("Searching data");
    expect(html).toContain("Search term: <strong>Acme</strong>");
    expect(html).toContain("Response");
    expect(html.match(/data-language="json"/g)).toHaveLength(1);
    expect(html).toContain("Budget.xlsx");
    expect(html).toContain("Revenue");
    expect(html).toContain("customer");
    expect(html).toContain("rework.chatTrace.tabular.tablesTruncated");
    expect(html).toContain("rework.chatTrace.tabular.rowsTruncated");
    expect(html).not.toContain("d_secret_q1");
  });

  it("bounds search row previews by row, column and cell size", () => {
    const row = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`column_${index}`, "x".repeat(300)]));
    const entry = tabularEntry("search_tabular_values", {
      keyword: "x",
      normalized_keyword: "x",
      matches: [
        {
          document_uid: "uid-book",
          document_name: "Budget.xlsx",
          query_alias: "d_secret_q1",
          matched_columns: ["column_0"],
          rows: Array.from({ length: 6 }, () => row),
          row_truncated: false,
        },
      ],
      tables_truncated: false,
      searched_dataset_uids: ["uid-book"],
    });
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("rework.chatTrace.tabular.rowsPreview");
    expect(html).toContain("rework.chatTrace.tabular.fieldsPreview");
    expect(html).not.toContain("column_8");
    expect(html).not.toContain("x".repeat(300));
  });

  it("shows accurate empty states and keeps failed or malformed responses redacted", () => {
    const emptyList = renderToStaticMarkup(
      <TraceDetailDrawer entry={tabularEntry("list_tabular_documents", [])} onClose={() => undefined} />,
    );
    expect(emptyList).toContain("rework.chatTrace.tabular.noDocuments");
    const emptySchemas = renderToStaticMarkup(
      <TraceDetailDrawer entry={tabularEntry("get_tabular_documents_schemas", [])} onClose={() => undefined} />,
    );
    expect(emptySchemas).toContain("rework.chatTrace.tabular.noSchemas");
    const emptySearch = renderToStaticMarkup(
      <TraceDetailDrawer
        entry={tabularEntry("search_tabular_values", {
          keyword: "none",
          normalized_keyword: "none",
          matches: [],
          tables_truncated: false,
          searched_dataset_uids: [],
        })}
        onClose={() => undefined}
      />,
    );
    expect(emptySearch).toContain("rework.chatTrace.tabular.noMatches");

    const opaque = { sql_query: "SELECT secret", rows: [{ secret: "private" }] };
    for (const entry of [
      tabularEntry("list_tabular_documents", opaque),
      tabularEntry("list_tabular_documents", opaque, UNEXPECTED),
    ]) {
      const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
      expect(html).not.toContain("private");
      expect(html).not.toContain("SELECT secret");
      expect(html).toContain(
        entry.result?.parts.some((part) => part.type === "tool_result" && part.failure)
          ? "failed unexpectedly"
          : "rework.chatTrace.toolDetail.messages.noResultDetails",
      );
    }
    const failed = renderToStaticMarkup(
      <TraceDetailDrawer
        entry={tabularEntry("list_tabular_documents", opaque, UNEXPECTED)}
        onClose={() => undefined}
      />,
    );
    expect(failed).toContain("Failed");
  });
});

function webEntry(name: string, args: Record<string, unknown>, content: unknown, failure: ToolFailure | null = null) {
  const entry = tabularEntry(name, content, failure, "web-1");
  return {
    ...entry,
    call: message({ channel: "tool_call", parts: [{ type: "tool_call", call_id: "web-1", name, args }] }),
  };
}

describe("TraceDetailDrawer web research", () => {
  it("shows the query and each page as a safe external link with its extract", () => {
    const entry = webEntry(
      "web_search",
      { query: "python release" },
      {
        results: [
          {
            url: "https://www.python.org/",
            title: "Welcome to Python",
            snippet: "Official site",
            content: "Python 3.14 released",
            truncated: true,
          },
          { url: "javascript:alert(1)", title: "Bad link" },
          { url: "https://example.org/x", error_code: "http_error" },
        ],
        untrusted_content: true,
      },
    );
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("rework.chatTrace.toolLabels.capabilities.webResearch.webSearch");
    expect(html).toContain("python release");
    expect(html).toContain('href="https://www.python.org/"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("Welcome to Python");
    expect(html).toContain("Python 3.14 released");
    expect(html).toContain("rework.chatTrace.webResearch.truncated");
    expect(html).toContain("rework.chatTrace.webResearch.errors.http_error");
    expect(html).not.toContain("javascript:");
  });

  it("shows the page URL and a localized failure instead of the raw payload", () => {
    const entry = webEntry(
      "fetch_url",
      { url: "http://169.254.169.254/" },
      { error_code: "unsafe_destination" },
      UNEXPECTED,
    );
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
    expect(html).toContain("rework.chatTrace.webResearch.page");
    expect(html).toContain("http://169.254.169.254/");
    expect(html).toContain("rework.chatTrace.webResearch.errors.unsafe_destination");
    expect(html).not.toContain("error_code");
  });

  it.each(["unrecognized provider failure", { results: [{ snippet: "private provider content" }] }])(
    "keeps unrecognized failed web payloads behind the safe failure view",
    (content) => {
      const entry = webEntry("web_search", { query: "python" }, content, UNEXPECTED);
      const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
      expect(html).toContain("This step failed unexpectedly.");
      expect(html).not.toContain("unrecognized provider failure");
      expect(html).not.toContain("private provider content");
    },
  );

  it("says which daily quota is spent", () => {
    const search = webEntry("web_search", { query: "python" }, { error_code: "quota_exceeded" }, UNEXPECTED);
    const fetch = webEntry("fetch_url", { url: "https://python.org/" }, { error_code: "quota_exceeded" }, UNEXPECTED);
    const searchHtml = renderToStaticMarkup(<TraceDetailDrawer entry={search} onClose={() => undefined} />);
    const fetchHtml = renderToStaticMarkup(<TraceDetailDrawer entry={fetch} onClose={() => undefined} />);
    expect(searchHtml).toContain("rework.chatTrace.webResearch.errors.quota_exceeded<");
    expect(fetchHtml).toContain("rework.chatTrace.webResearch.errors.quota_exceeded_fetch");
  });

  it("shows the remaining daily quota only when the deployment caps the operation", () => {
    const capped = webEntry(
      "web_search",
      { query: "python" },
      { results: [], daily_quota: { limit: 10, remaining: 7 }, untrusted_content: true },
    );
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={capped} onClose={() => undefined} />);
    expect(html).toContain("rework.chatTrace.webResearch.quotaSearches");
    const uncapped = webEntry("web_search", { query: "python" }, { results: [], untrusted_content: true });
    expect(renderToStaticMarkup(<TraceDetailDrawer entry={uncapped} onClose={() => undefined} />)).not.toContain(
      "quotaSearches",
    );
  });

  it("tells when the quota resets, on the remaining count and on the refusal", () => {
    const resetsAt = "2027-01-01T00:00:00+00:00";
    const capped = webEntry(
      "web_search",
      { query: "python" },
      { results: [], daily_quota: { limit: 10, remaining: 7, resets_at: resetsAt }, untrusted_content: true },
    );
    const refused = webEntry(
      "web_search",
      { query: "python" },
      { error_code: "quota_exceeded", resets_at: resetsAt },
      { code: "rate_limited" },
    );
    for (const entry of [capped, refused]) {
      expect(renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />)).toContain(
        "rework.chatTrace.webResearch.quotaResets",
      );
    }
  });
});

describe("TraceDetailDrawer execution error", () => {
  const error = (text: string, marked: boolean): TraceEntry => ({
    kind: "solo",
    message: message({
      channel: "error",
      parts: [{ type: "text", text }],
      ...(marked ? { metadata: { extras: { platform_written: true } } } : {}),
    }),
  });

  it.each([
    "Le fournisseur du modèle limite le nombre de requêtes. Réessayez dans un instant.",
    "The model provider did not answer in time. Please try again.",
  ])("shows the platform's sentence verbatim: %s", (sentence) => {
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={error(sentence, true)} onClose={() => undefined} />);
    expect(html).toContain(sentence);
    expect(html).not.toContain("failed unexpectedly");
  });

  it("hides the raw provider dump of an older row", () => {
    const dump = "openai.APIError: 500 Bearer sk-upstream-secret";
    const html = renderToStaticMarkup(<TraceDetailDrawer entry={error(dump, false)} onClose={() => undefined} />);
    expect(html).toContain("This step failed unexpectedly.");
    expect(html).not.toContain("upstream-secret");
  });
});

describe("TraceDetailDrawer SQL result limits", () => {
  it.each([{ rows: [] }, { rows: [{ id: 1 }] }])("shows the tool explanation after row data for %j", ({ rows }) => {
    const notice = "The data volume was limited to avoid saturating the model context.";
    const entry = tabularEntry("query_tabular_documents", {
      sql_query: "SELECT * FROM d_sales",
      rows,
      error: null,
      message: notice,
    });
    for (const recorded of [entry, JSON.parse(JSON.stringify(entry)) as typeof entry]) {
      const html = renderToStaticMarkup(<TraceDetailDrawer entry={recorded} onClose={() => undefined} />);
      expect(html).toContain(notice);
      expect(html.indexOf(notice)).toBeGreaterThan(html.indexOf('data-language="json"'));
      expect(html).not.toContain("0 rows matched the conditions");
      expect(html).toContain('data-status="success"');
    }
  });
});

describe("TraceDetailDrawer read_document", () => {
  const tree = [
    JSON.stringify({ folder: "Research" }),
    "  " + JSON.stringify({ folder: "public-tender", folder_id: "private-folder-id" }),
    "    " + JSON.stringify({ uid: "private-doc-uid", name: "01-consultation-overview.md", mime: "text/markdown" }),
  ].join("\n");
  const listing = tabularEntry("list_document_tree", tree, null, "tree");
  const read = (uid: string, content: string, failure: ToolFailure | null = null) => ({
    ...tabularEntry("read_document", content, failure, "read"),
    call: message({
      channel: "tool_call",
      parts: [{ type: "tool_call", call_id: "read", name: "read_document", args: { document_uid: uid } }],
    }),
  });
  const render = (entry: ReturnType<typeof read>) =>
    renderToStaticMarkup(
      <TraceDetailDrawer
        entry={entry}
        entries={groupTraceEntries([listing.call, listing.result!, entry.call, entry.result!])}
        onClose={() => undefined}
      />,
    );

  it("names the document and its folder, never its text or uid", () => {
    const html = render(read("private-doc-uid", "Confidential body"));
    expect(html).toContain('aria-label="rework.chatTrace.toolLabels.capabilities.documents.read_document"');
    expect(html).toContain("01-consultation-overview.md");
    expect(html).toContain("Research/public-tender");
    expect(html).toContain('data-status="success"');
    expect(html).toContain("18ms");
    expect(html).not.toContain("Confidential body");
    expect(html).not.toContain("private-doc-uid");
    expect(html).not.toContain("&quot;action&quot;");
  });

  it("marks a folder target and keeps the failure message verbatim", () => {
    const failure: ToolFailure = {
      code: "resource_unavailable",
      status: 404,
      message: "No readable document has this id.",
    };
    const html = render(read("private-folder-id", "Could not read the document", failure));
    expect(html).toContain('aria-label="rework.chatTrace.readDocument.folderAction"');
    expect(html).toContain("No readable document has this id.");
    expect(html).not.toContain("private-folder-id");
  });

  it("keeps the generic label for an unlisted document", () => {
    const html = render(read("unlisted-uid", "Text"));
    expect(html).toContain('aria-label="rework.chatTrace.toolLabels.capabilities.documents.read_document"');
    expect(html).toContain("rework.chatTrace.readDocument.unnamed");
    expect(html).not.toContain("unlisted-uid");
  });
});

describe("TraceDetailDrawer conversation filesystem", () => {
  const render = (name: string, args: Record<string, unknown>) => {
    const entry = tabularEntry(name, "     1\tConfidential,row", null, "fs");
    entry.call = message({ channel: "tool_call", parts: [{ type: "tool_call", call_id: "fs", name, args }] });
    return renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
  };

  it("shows the written path and size, never the written or returned text", () => {
    const html = render("write_file", { file_path: "/outputs/matrix.csv", content: "Confidential draft" });
    expect(html).toContain('aria-label="write_file matrix.csv"');
    expect(html).toContain("rework.chatTrace.conversationFile.file");
    expect(html).toContain("/outputs/matrix.csv");
    expect(html).toContain("rework.chatTrace.conversationFile.size");
    expect(html).toContain("18 byte");
    expect(html).toContain('data-status="success"');
    expect(html).not.toContain("Confidential");
    expect(html).not.toContain("&quot;action&quot;");
  });

  it("shows the requested lines of a read and the workspace copy of a delivered file, never its uid", () => {
    expect(render("read_file", { file_path: "/notes.md", offset: 0, limit: 50 })).toContain("1–50");
    const html = render("read_conversation_file", { document_id: "private-doc-uid", workspace_path: "/report.md" });
    expect(html).toContain('aria-label="read_conversation_file report.md"');
    expect(html).toContain("/report.md");
    expect(html).not.toContain("private-doc-uid");
    expect(html).not.toContain("Confidential");
  });

  it("names a stored tool result by a phrase, never its call id", () => {
    const html = render("read_file", { file_path: "/.deep/large_tool_results/call_abc123" });
    expect(html).toContain("rework.chatTrace.conversationFile.storedResult");
    expect(html).not.toContain("call_abc123");
  });

  it("shows no facts, and no generic payload, for the delivered-file listing", () => {
    const html = render("list_conversation_files", {});
    expect(html).toContain('aria-label="rework.chatTrace.toolLabels.deep.list_conversation_files"');
    expect(html).not.toContain("rework.chatTrace.conversationFile.");
    expect(html).not.toContain("&quot;action&quot;");
    expect(html).not.toContain("Confidential");
  });
});

it("uses filename cards for every search chunk, keeping full paths and attachment origins", () => {
  const base = {
    uid: "same-doc",
    title: "Anonymous template",
    file_name: "report.PDF",
    content: "First chunk",
    score: 0.9,
  };
  const entry = tabularEntry("search_documents", {
    query: "report",
    hits: [
      { ...base, folder_path: "Research / Reports", repository: "manual" },
      { ...base, content: "Second chunk", is_attachment: true },
      { ...base, uid: "segment", type: "document-segment", title: "Section 4", file_name: "preview.md" },
    ],
  });
  const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
  expect(html.match(/title="report.PDF"/g)).toHaveLength(2);
  expect(html).toContain("First chunk");
  expect(html).toContain("Second chunk");
  expect(html).toContain("Research / Reports");
  expect(html).toContain("chatbot.sourceDetails.attachment");
  expect(html).toContain("Section 4");
  expect(html).not.toContain("preview.md");
  expect(html).not.toContain("Anonymous template");
  expect(html).not.toContain("manual");
});

describe("recorded tool details without an approved result", () => {
  it.each([undefined, { code: "not_approved" } as ToolFailure])(
    "does not render proposed inputs in the drawer or title: %s",
    (failure) => {
      const entry = webEntry("read_file", { file_path: "PENDING_INPUT_SECRET.txt" }, "", failure ?? null);
      if (!failure) delete entry.result;
      const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
      expect(html).not.toContain("PENDING_INPUT_SECRET");
      expect(html).not.toContain("file_path");
      expect(html).toContain(
        failure ? "rework.chatTrace.failure.declined" : "rework.chatTrace.toolDetail.messages.pending",
      );
    },
  );
});

it.each(["reasoning", "summary"])("blocks invented links in the %s detail", (kind) => {
  const text = "[Invented](/team/x/managed-chat/id) [Web](https://example.com)";
  const entry: TraceEntry =
    kind === "reasoning"
      ? { kind: "solo", message: message({ channel: "thought", parts: [{ type: "text", text }] }) }
      : {
          kind: "combo",
          call: message({
            channel: "tool_call",
            parts: [{ type: "tool_call", call_id: "call", name: "summarize_document", args: {} }],
          }),
          result: message({
            role: "tool",
            channel: "tool_result",
            parts: [{ type: "tool_result", call_id: "call", content: text }],
          }),
        };
  const doc = document.createElement("div");
  doc.innerHTML = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
  expect(doc.textContent).toContain("Invented");
  const links = doc.querySelectorAll("a");
  expect(links).toHaveLength(1);
  expect(links[0].href).toBe("https://example.com/");
  expect(links[0].target).toBe("_blank");
});

it("shows the runtime's sanitized MCP connection, category and diagnostic", () => {
  const entry: TraceEntry = {
    kind: "combo",
    call: message({
      channel: "tool_call",
      parts: [
        {
          type: "tool_call",
          call_id: "call",
          name: "mcp_opaque_identity",
          display_name: "Service Public · rechercher_entreprise",
          args: {},
        },
      ],
    }),
    result: message({
      role: "tool",
      channel: "tool_result",
      parts: [
        {
          type: "tool_result",
          call_id: "call",
          content: "Error",
          failure: {
            code: "service_error",
            message: "Service Public - erreur du serveur: 429 Too Many Requests [redacted]",
          },
        },
      ],
    }),
  };
  const html = renderToStaticMarkup(<TraceDetailDrawer entry={entry} onClose={() => undefined} />);
  expect(html).toContain("Service Public - erreur du serveur: 429 Too Many Requests [redacted]");
  expect(html).not.toContain("rework.chatTrace.failure.unexpected");
});
