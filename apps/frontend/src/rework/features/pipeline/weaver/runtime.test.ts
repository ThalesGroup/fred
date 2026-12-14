// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkConversationRuntime, runRuntimeProbe, runRuntimeTurn } from "./runtime";
import type { WeaverChecks } from "./checks";
import { collect } from "../scenarios/fakePlatform";
import type { ManagedAgentInstanceSummary } from "../../../../slices/controlPlane/controlPlaneOpenApi";

vi.mock("../sessionCredential", () => ({
  captureSessionCredential: () => ({ credential: "private-test-value", secondsLeft: 40 }),
}));
vi.mock("../../imports/managerImportRun", () => ({ managerActor: () => "operator" }));
vi.mock("../../../components/pages/ManagedChatPage/attachmentUploads", () => ({
  attachmentUploadScope: () => ({ entries: [] }),
  uploadAttachments: async (_dispatch: unknown, scope: { entries: unknown[] }) => {
    scope.entries.push({ key: "upload", receipt: { status: "stored", document_id: "doc" } });
  },
  forgetAttachmentUpload: vi.fn(),
}));
const api = vi.hoisted(() =>
  Object.fromEntries(
    [
      "prepareExecution",
      "getAgentDraft",
      "getSessionDraft",
      "receipt",
      "deleteSession",
      "getSession",
      "listSessions",
      "listAttachments",
      "deleteAttachment",
    ].map((name) => [name, { initiate: (args: unknown) => ({ name, args }) }]),
  ),
);
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  enhancedControlPlaneApi: { endpoints: api },
}));
const dispatch = vi.fn();
const checks = {
  spaceId: "space",
  userId: "operator",
  dispatch: (action: unknown) => ({ unwrap: () => dispatch(action) }),
} as unknown as WeaverChecks;

function response(content: string) {
  return new Response(`data: ${JSON.stringify({ kind: "final", content })}\n\n`, { status: 200 });
}

describe("bound runtime diagnostic", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    dispatch.mockReset().mockImplementation(async ({ name, args }) => {
      if (name === "getAgentDraft" || name === "getSessionDraft") return { text: "", files: [], generation: 0 };
      if (name === "prepareExecution")
        return { execute_stream_url: "/control-plane/v1/agents/execute/stream", agent_configuration_revision: 3 };

      if (name === "deleteSession")
        return {
          id: "deletion",
          target_id: args.sessionId,
          target_parent_id: args.spaceId,
          target_kind: "session",
          actor_subject: "operator",
          status: "completed",
          due_at: new Date().toISOString(),
        };
      if (name === "getSession") throw { status: 404 };
      if (name === "listSessions") return [];
      throw new Error("Unexpected operation");
    });
  });
  it("creates the conversation on acceptance and removes it after the turn", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, options) => {
      const body = JSON.parse(options!.body as string);
      expect(body.agent_instance_id).toBe("agent");
      expect(body.composer).toMatchObject({ first_message: true, generation: 0, revision: 3 });
      expect(body.session_id).toBeTruthy();
      expect(dispatch.mock.calls.some(([call]) => call.name === "deleteSession")).toBe(false);
      return response("Echo: diagnostic");
    });
    await runRuntimeTurn(checks, "agent", new AbortController().signal, "echo diagnostic");
    const sessionId = JSON.parse(fetch.mock.calls[0][1]!.body as string).session_id;
    expect(dispatch).toHaveBeenCalledWith({
      name: "deleteSession",
      args: { spaceId: "space", sessionId, immediate: true },
    });
    expect(dispatch.mock.calls.map(([call]) => call.name)).toEqual([
      "prepareExecution",
      "getAgentDraft",
      "deleteSession",
      "getSession",
      "listSessions",
    ]);
  });
  it("does not execute when reading the draft fails", async () => {
    const original = dispatch.getMockImplementation()!;
    dispatch.mockImplementation((call) => {
      if (call.name === "getAgentDraft") throw new Error("Draft unavailable");
      return original(call);
    });
    const fetch = vi.spyOn(globalThis, "fetch");
    await expect(runRuntimeTurn(checks, "agent", new AbortController().signal, "echo diagnostic")).rejects.toThrow(
      "Draft unavailable",
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["rejected", "stream error", "aborted"])("cleans its conversation after execution is %s", async (failure) => {
    const controller = new AbortController();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      if (failure === "rejected") return new Response(null, { status: 403 });
      if (failure === "aborted") controller.abort();
      return new Response('data: {"kind":"execution_error"}\n\n');
    });
    await expect(runRuntimeTurn(checks, "agent", controller.signal, "echo diagnostic")).rejects.toThrow();
    expect(dispatch.mock.calls.some(([call]) => call.name === "deleteSession")).toBe(failure !== "rejected");
  });
  it("reuses a caller-owned conversation without creating or deleting it", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(response("Echo: diagnostic"));
    await runRuntimeTurn(checks, "agent", new AbortController().signal, "echo diagnostic", { sessionId: "existing" });
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string).session_id).toBe("existing");
    expect(dispatch.mock.calls.map(([call]) => call.name)).toEqual(["prepareExecution", "getSessionDraft"]);
  });
  it("reports unsuccessful conversation cleanup", async () => {
    const original = dispatch.getMockImplementation()!;
    dispatch.mockImplementation((call) => {
      if (call.name === "deleteSession") throw new Error("Cleanup failed");
      return original(call);
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response("Echo: diagnostic"));
    await expect(runRuntimeTurn(checks, "agent", new AbortController().signal, "echo diagnostic")).rejects.toThrow(
      "Cleanup failed",
    );
  });
  it("derives a bounded hold from the credential used for admission without returning it", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(response('RUNTIME-PROBE {"mode":"expiry","before":true,"after":true}'));
    const value = await runRuntimeProbe(checks, "agent", new AbortController().signal, { mode: "expiry" });
    const body = JSON.parse(fetch.mock.calls[0][1]!.body as string);
    expect(JSON.parse(body.input.slice("runtime probe ".length)).hold_seconds).toBe(55);
    expect(body.runtime_context.space_id).toBe("space");
    expect(JSON.stringify(value)).not.toContain("private-test-value");
  });
  it("does not copy a malformed diagnostic answer into failures", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response("private-test-value"));
    await expect(runRuntimeProbe(checks, "agent", new AbortController().signal, { mode: "web" })).rejects.toThrow(
      "The agent did not return the diagnostic contract.",
    );
  });
  it("reports unavailable web research as skipped", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response('RUNTIME-PROBE {"mode":"web","unavailable":true}'));
    await expect(runRuntimeProbe(checks, "agent", new AbortController().signal, { mode: "web" })).rejects.toThrow(
      "Web research is unavailable",
    );
  });
});

describe("conversation attachment diagnostic", () => {
  const agent = { agent_instance_id: "agent" } as ManagedAgentInstanceSummary;
  let attached: boolean;
  let deletionRefused: boolean;
  beforeEach(() => {
    vi.restoreAllMocks();
    attached = false;
    deletionRefused = false;
    dispatch.mockReset().mockImplementation(async ({ name, args }) => {
      if (name === "getAgentDraft" || name === "getSessionDraft") return { text: "", files: [], generation: 0 };
      if (name === "prepareExecution")
        return { execute_stream_url: "/control-plane/v1/agents/execute/stream", agent_configuration_revision: 3 };
      if (name === "receipt") return { document_id: "doc", ready: true };
      if (name === "listAttachments") return attached ? [{ document_id: "doc", ready: true }] : [];
      if (name === "deleteAttachment") {
        expect(args).toEqual({ spaceId: "space", sessionId: "own", documentId: "doc" });
        attached = deletionRefused;
        return null;
      }
      throw new Error("Unexpected operation");
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, options) => {
      const own = JSON.parse(options!.body as string).session_id === "own";
      if (own) attached = true;
      return response(`RUNTIME-PROBE {"mode":"retrieval","before":${own}}`);
    });
  });
  async function run() {
    const reports = collect();
    await checkConversationRuntime(checks, reports.report, new AbortController().signal, agent, ["own", "other"]);
    return reports;
  }
  it("deletes the attachment through the Control Plane after the isolation checks", async () => {
    const reports = await run();
    expect(reports.status("runtime-attachment-isolation")).toBe("passed");
    const names = dispatch.mock.calls.map(([call]) => call.name);
    expect(names.slice(-2)).toEqual(["deleteAttachment", "listAttachments"]);
  });
  it("fails when the deleted attachment is still listed", async () => {
    deletionRefused = true;
    const reports = await run();
    expect(reports.status("runtime-attachment-isolation")).toBe("failed");
    expect(reports.steps[0].error).toContain("The deleted attachment is still listed.");
  });
});

// Scenario fixtures mock transport; the shared read helper has its own RTK invalidation cases.
vi.mock("@rework/core/utils/readOnce", () => ({
  readOnce: (start: (options: { forceRefetch: boolean }) => { unwrap: () => Promise<unknown> }) =>
    start({ forceRefetch: true }).unwrap(),
}));
