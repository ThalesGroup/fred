// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { afterEach, expect, it, vi } from "vitest";
import type {
  ConversationTraceCatalog,
  ExportConversationTracesRequest,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { downloadManyAsZip } from "../../../../../utils/downloadUtils";
import { downloadFilteredTraceArchive, type TraceContentExportMode } from "./traceExport";

vi.mock("../../../../../security/KeycloakService", () => ({
  KeyCloakService: { GetToken: () => "test-token" },
}));
vi.mock("../../../../../common/platformAccess", () => ({ handlePlatformAccessResponse: vi.fn() }));
vi.mock("../../../../../utils/downloadUtils", () => ({
  downloadManyAsZip: vi.fn(),
  filenameFromDisposition: () => null,
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function page(ids: string[], next_cursor: string | null): ConversationTraceCatalog {
  return {
    conversations: ids.map((session_id) => ({
      session_id,
      agent_display_name: "Test agent",
      team_id: "team",
      team_name: "Support",
      access: "shared",
      latest_started_at: "2026-12-01T10:00:00Z",
      outcome: "failed",
      availability: "captured",
    })),
    next_cursor,
  };
}

it.each([
  { mode: "masked_content", reason: "size limit", failure: () => new Response(null, { status: 413 }) },
  {
    mode: "shared_content",
    reason: "assembly timeout",
    failure: () => Response.json({ detail: "trace_export_timeout" }, { status: 503 }),
  },
] satisfies { mode: TraceContentExportMode; reason: string; failure: () => Response }[])(
  "exports every catalog page in $mode after a $reason",
  async ({ mode, failure }) => {
    const first = Array.from({ length: 100 }, (_, index) => `session-${index}`);
    const last = ["session-100"];
    const readPage = vi.fn(async (cursor: string | undefined) => (cursor ? page(last, null) : page(first, "next")));
    const sent: ExportConversationTracesRequest[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const request: ExportConversationTracesRequest = JSON.parse(String(init.body));
        sent.push(request);
        return request.session_ids.length > 50 ? failure() : new Response(request.session_ids.join(","));
      }),
    );
    const progress = vi.fn();
    const { signal } = new AbortController();

    await downloadFilteredTraceArchive(readPage, mode, progress, signal);

    expect(readPage.mock.calls).toEqual([
      [undefined, 100],
      ["next", 100],
    ]);
    expect(sent).toEqual(
      [first, first.slice(0, 50), first.slice(50), last].map((session_ids) => ({ session_ids, mode })),
    );
    expect(progress.mock.calls).toEqual([
      [0, 101],
      [50, 101],
      [100, 101],
      [101, 101],
    ]);
    expect(downloadManyAsZip).toHaveBeenCalledOnce();
    const [files, filename] = vi.mocked(downloadManyAsZip).mock.calls[0];
    expect(files.map((file) => file.filename)).toEqual(
      ["001", "002", "003"].map((part) => filename.replace(/\.zip$/, `-part-${part}.zip`)),
    );
    const contents = await Promise.all(files.map(async (file) => (await file.fetchBlob()).text()));
    expect(contents.join(",").split(",")).toEqual([...first, ...last]);
  },
);

it("does not download partial results when a matching conversation cannot be exported", async () => {
  const first = Array.from({ length: 100 }, (_, index) => `session-${index}`);
  const readPage = async (cursor: string | undefined) => (cursor ? page(["too-large"], null) : page(first, "next"));
  const fetchArchive = vi.fn(async (_url: string, init: RequestInit) =>
    String(init.body).includes("too-large") ? new Response(null, { status: 413 }) : new Response("zip"),
  );
  vi.stubGlobal("fetch", fetchArchive);

  await expect(
    downloadFilteredTraceArchive(readPage, "masked_content", vi.fn(), new AbortController().signal),
  ).rejects.toMatchObject({ key: "exportAllSingleTooLarge", sessionId: "too-large" });
  expect(fetchArchive).toHaveBeenCalledTimes(2);
  expect(downloadManyAsZip).not.toHaveBeenCalled();
});
