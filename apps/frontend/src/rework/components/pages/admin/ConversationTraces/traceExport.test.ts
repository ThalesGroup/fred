// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { afterEach, expect, it, vi } from "vitest";
import type { ExportConversationTracesRequest } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { downloadManyAsZip } from "../../../../../utils/downloadUtils";
import { downloadTraceArchives, type TraceContentExportMode } from "./traceExport";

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

it.each([
  { mode: "masked_content", reason: "size limit", failure: () => new Response(null, { status: 413 }) },
  {
    mode: "shared_content",
    reason: "assembly timeout",
    failure: () => Response.json({ code: "trace_export_timeout" }, { status: 503 }),
  },
] satisfies { mode: TraceContentExportMode; reason: string; failure: () => Response }[])(
  "exports every selected conversation in $mode after a $reason",
  async ({ mode, failure }) => {
    const first = Array.from({ length: 100 }, (_, index) => `session-${index}`);
    const last = ["session-100"];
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

    await downloadTraceArchives("organization", [...first, ...last], mode, progress, signal);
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

it("aborts the whole download when a selected conversation cannot be exported", async () => {
  const first = Array.from({ length: 100 }, (_, index) => `session-${index}`);
  const fetchArchive = vi.fn(async (_url: string, init: RequestInit) =>
    String(init.body).includes("too-large") ? new Response(null, { status: 413 }) : new Response("zip"),
  );
  vi.stubGlobal("fetch", fetchArchive);

  await expect(
    downloadTraceArchives(
      "organization",
      [...first, "too-large"],
      "masked_content",
      vi.fn(),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ key: "exportAllSingleTooLarge", sessionId: "too-large" });
  expect(fetchArchive).toHaveBeenCalledTimes(2);
  expect(downloadManyAsZip).not.toHaveBeenCalled();
});
