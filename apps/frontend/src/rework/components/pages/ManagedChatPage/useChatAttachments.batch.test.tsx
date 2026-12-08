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

// Drives `useChatAttachments.addFiles` through a minimal host component (no
// @testing-library/react in this repo): a multi-file batch must show every
// file at once, not reveal file N only after file N-1 finished ingesting.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAttachmentsMarkdown, useChatAttachments } from "./useChatAttachments";
import { toTurnAttachments } from "./runtimeContextBuilder";
import type { CreateSessionAttachmentRequest } from "../../../../slices/controlPlane/controlPlaneOpenApi";

const { showWarn, translate } = vi.hoisted(() => ({
  showWarn: vi.fn(),
  translate: vi.fn((key: string) => key),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showWarn }),
}));

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate, i18n: { language: "en" } }),
}));
vi.mock("../../../../hooks/useFrontendProperties.ts", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "Assistant X" }),
}));
vi.mock("react-redux", () => ({ useDispatch: () => vi.fn(), useStore: () => ({ getState: () => ({}) }) }));
// No capability is active unless a test sets one; keep the plugin index (and
// its API slices) out of the import graph.
const capabilities = vi.hoisted(() => ({
  handlers: [] as Array<{ capabilityId: string; handle: (file: File) => Promise<unknown> }>,
}));
vi.mock("../../../features/capabilities/chatAttachmentRegistry", () => ({
  chatAttachmentHandlersForCapabilities: () => capabilities.handlers,
}));
vi.mock("../../../../common/capabilityRoutingSlice", () => ({
  selectCapabilityBaseUrl: () => (capabilities.handlers.length > 0 ? "/cap" : undefined),
}));
vi.mock("@core/hooks/useApiErrorToast.ts", () => ({
  useApiErrorToast: () => ({ notifyApiError: vi.fn() }),
}));

function mockMutationResult<T>(promise: Promise<T>): Promise<T> & { unwrap: () => Promise<T> } {
  const result = promise as Promise<T> & { unwrap: () => Promise<T> };
  result.unwrap = () => promise;
  return result;
}

// One deferred per fast-ingest call, settled by hand so the test controls
// which file finishes first.
const pendingIngests: Array<{ name: string; resolve: (value: unknown) => void }> = [];
// Calls made through the mocked delete-fast-artifacts mutation, so a test can
// assert Knowledge Flow cleanup fired (or didn't) without a real store.
const deleteFastArtifactsCalls: Array<{ documentUid: string; sessionId?: string | null }> = [];
vi.mock("../../../../slices/knowledgeFlow/knowledgeFlowOpenApi", () => ({
  useFastIngestKnowledgeFlowV1FastIngestPostMutation: () => [
    (args: { bodyFastIngestKnowledgeFlowV1FastIngestPost: FormData }) => {
      const name = (args.bodyFastIngestKnowledgeFlowV1FastIngestPost.get("file") as File).name;
      let resolve!: (value: unknown) => void;
      const promise = new Promise<unknown>((r) => (resolve = r));
      pendingIngests.push({ name, resolve });
      return mockMutationResult(promise);
    },
  ],
  useDeleteFastArtifactsKnowledgeFlowV1FastDeleteDocumentUidDeleteMutation: () => [
    (args: { documentUid: string; sessionId?: string | null }) => {
      deleteFastArtifactsCalls.push(args);
      return mockMutationResult(Promise.resolve({}));
    },
  ],
}));
const persistAttachmentBehavior = { rejectNext: false, rejectDelete: false, hideFromGet: false };
let inventoryState: "ready" | "loading" | "initial-error" | "refresh-error" = "ready";
const persisted: CreateSessionAttachmentRequest[] = [];
type InventoryRow = CreateSessionAttachmentRequest & { cleanup_pending?: boolean };
const emptyInventory: InventoryRow[] = [];
const inventories = new Map<string, InventoryRow[]>([["session-1", persisted]]);
let beforeDelete: ((sessionId: string) => Promise<void>) | undefined;
const deletedAttachmentIds: string[] = [];

beforeEach(() => {
  pendingIngests.length = 0;
  deleteFastArtifactsCalls.length = 0;
  deletedAttachmentIds.length = 0;
  capabilities.handlers = [];
  persistAttachmentBehavior.rejectNext = false;
  persistAttachmentBehavior.rejectDelete = false;
  persistAttachmentBehavior.hideFromGet = false;
  inventoryState = "ready";
  beforeDelete = undefined;
  persisted.length = 0;
  inventories.clear();
  inventories.set("session-1", persisted);
  showWarn.mockClear();
  translate.mockClear();
});

vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useGetTeamSessionAttachmentsControlPlaneV1TeamsTeamIdSessionsSessionIdAttachmentsGetQuery: ({
    includePendingCleanup,
    sessionId,
  }: {
    includePendingCleanup: boolean;
    sessionId: string;
  }) => ({
    currentData:
      inventoryState === "loading" || inventoryState === "initial-error"
        ? undefined
        : persistAttachmentBehavior.hideFromGet
          ? emptyInventory
          : includePendingCleanup
            ? (inventories.get(sessionId) ?? emptyInventory)
            : emptyInventory,
    isFetching: inventoryState === "loading",
    isError: inventoryState === "initial-error" || inventoryState === "refresh-error",
  }),
  usePostTeamSessionAttachmentControlPlaneV1TeamsTeamIdSessionsSessionIdAttachmentsPostMutation: () => [
    ({
      sessionId,
      createSessionAttachmentRequest: attachment,
    }: {
      sessionId: string;
      createSessionAttachmentRequest: CreateSessionAttachmentRequest;
    }) => {
      if (persistAttachmentBehavior.rejectNext) {
        return mockMutationResult(Promise.reject(new Error("simulated control-plane persist failure")));
      }
      const inventory = inventories.get(sessionId) ?? [];
      inventory.push(attachment);
      inventories.set(sessionId, inventory);
      return mockMutationResult(Promise.resolve({ ...attachment, created_at: "2026-11-23T10:00:00Z" }));
    },
  ],
  useDeleteTeamSessionAttachmentControlPlaneV1TeamsTeamIdSessionsSessionIdAttachmentsAttachmentIdDeleteMutation: () => [
    ({ sessionId, attachmentId }: { sessionId: string; attachmentId: string }) => {
      if (persistAttachmentBehavior.rejectDelete) {
        return mockMutationResult(Promise.reject(new Error("simulated control-plane delete failure")));
      }
      return mockMutationResult(
        (beforeDelete?.(sessionId) ?? Promise.resolve()).then(() => {
          deletedAttachmentIds.push(attachmentId);
          const inventory = inventories.get(sessionId) ?? [];
          inventories.set(
            sessionId,
            inventory.filter((row) => row.attachment_id !== attachmentId),
          );
          return {};
        }),
      );
    },
  ],
}));

type Hook = ReturnType<typeof useChatAttachments>;

function TestHost({ onRender, sessionId = "session-1" }: { onRender: (hook: Hook) => void; sessionId?: string }) {
  onRender(useChatAttachments({ teamId: "team-1", sessionId }));
  return null;
}

function pdf(name: string): File {
  return new File(["%PDF"], name, { type: "application/pdf" });
}

function png(name: string): File {
  return new File(["\x89PNG"], name, { type: "image/png" });
}

describe("useChatAttachments.addFiles — multi-file batch", () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: Hook;

  const statuses = () => latest.attachments.map((attachment) => [attachment.name, attachment.status]);

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<TestHost onRender={(hook) => (latest = hook)} />);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows every file of the batch as ingesting before any ingestion has finished", async () => {
    await act(async () => {
      void latest.addFiles([pdf("a.pdf"), pdf("b.pdf")], "paste", "session-1");
    });

    expect(statuses()).toEqual([
      ["a.pdf", "ingesting"],
      ["b.pdf", "ingesting"],
    ]);
    expect(pendingIngests.map((ingest) => ingest.name)).toEqual(["a.pdf", "b.pdf"]);
    expect(latest.hasUploadingAttachments).toBe(true);
  });

  it("lets each file settle on its own, in whichever order ingestion completes", async () => {
    await act(async () => {
      void latest.addFiles([pdf("a.pdf"), pdf("b.pdf")], "paste", "session-1");
    });

    await act(async () => {
      pendingIngests[1].resolve({ document_uid: "doc-b", summary_md: "b" });
    });
    expect(statuses()).toEqual([
      ["a.pdf", "ingesting"],
      ["b.pdf", "ready"],
    ]);
    expect(latest.hasUploadingAttachments).toBe(true);

    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-a", summary_md: "a" });
    });
    expect(statuses()).toEqual([
      ["a.pdf", "ready"],
      ["b.pdf", "ready"],
    ]);
    expect(latest.attachments.map((attachment) => attachment.documentUid)).toEqual(["doc-a", "doc-b"]);
    expect(latest.hasUploadingAttachments).toBe(false);
  });

  it("shows and removes a persisted file before the attachment list refreshes", async () => {
    persistAttachmentBehavior.hideFromGet = true;
    await act(async () => {
      void latest.addFiles([pdf("a.pdf")], "paste", "session-1");
    });
    expect(latest.persistedAttachments).toEqual([]);

    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-a", summary_md: "Preview" });
    });
    const id = latest.attachments[0].id;
    expect(latest.attachments[0].status).toBe("ready");
    expect(latest.persistedAttachments.map((row) => row.attachmentId)).toEqual([id]);

    await act(async () => latest.removeAttachment(id));
    expect(deletedAttachmentIds).toEqual([id]);
    expect(latest.persistedAttachments).toEqual([]);
    persistAttachmentBehavior.hideFromGet = false;
    act(() => root.render(<TestHost onRender={(hook) => (latest = hook)} />));
    expect(latest.persistedAttachments).toEqual([]);
  });

  it("uses the last successful inventory if a refresh fails", () => {
    const render = () => act(() => root.render(<TestHost onRender={(hook) => (latest = hook)} />));
    inventoryState = "loading";
    render();
    expect(latest.hasAttachmentInventory).toBe(false);

    inventoryState = "initial-error";
    render();
    expect(latest.hasAttachmentInventory).toBe(false);

    inventoryState = "ready";
    render();
    expect(latest.persistedAttachments).toEqual([]);
    expect(latest.hasAttachmentInventory).toBe(true);

    inventoryState = "refresh-error";
    render();
    expect(latest.hasAttachmentInventory).toBe(true);
    inventoryState = "ready";
  });

  it.each([
    ["truncated text", true, true, false, "documentTruncated"],
    ["short preview", false, true, false, "previewTruncated"],
    ["CSV preview clipped during conversion", true, false, true, "previewTruncated"],
    ["Excel roadmap preview", false, true, true, "previewTruncated"],
    ["complete text", false, false, false, null],
    ["legacy response without flags", undefined, undefined, undefined, null],
  ])(
    "preserves the correct notice after reload: %s",
    async (_, truncated, summary_truncated, tabular_available, key) => {
      await act(async () => {
        void latest.addFiles([pdf("a.pdf")], "paste", "session-1");
      });
      await act(async () => {
        pendingIngests[0].resolve({
          document_uid: "doc-a",
          summary_md: "Preview text",
          truncated,
          summary_truncated,
          tabular_available,
        });
      });

      const preview = key ? `> chatbot.attachments.${key}\n\nPreview text` : "Preview text";
      expect(persisted[0].summary_md).toBe(preview);
      if (key === "documentTruncated") {
        expect(translate).toHaveBeenCalledWith("chatbot.attachments.documentTruncated", {
          agentsNicknameSingular: "Assistant X",
        });
      }
      if (key) {
        expect(showWarn).toHaveBeenCalledWith({
          summary: "chatbot.attachments.notice",
          detail: `chatbot.attachments.${key}`,
        });
      } else {
        expect(showWarn).not.toHaveBeenCalled();
      }

      // Re-mount from the persisted API response, without the transient ingestion result.
      act(() => root.unmount());
      root = createRoot(container);
      act(() => root.render(<TestHost onRender={(hook) => (latest = hook)} />));
      expect(latest.persistedAttachments[0].summaryMd).toBe(preview);
    },
  );

  it("cleans up the Knowledge Flow artifact when the control-plane persist fails", async () => {
    persistAttachmentBehavior.rejectNext = true;

    await act(async () => {
      void latest.addFiles([pdf("a.pdf")], "paste", "session-1");
    });

    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-a", summary_md: "a" });
    });

    expect(statuses()).toEqual([["a.pdf", "error"]]);
    expect(showWarn).not.toHaveBeenCalled();
    expect(deleteFastArtifactsCalls).toEqual([{ documentUid: "doc-a", sessionId: "session-1" }]);
  });

  it("lists a ready image in the agent context before the attachment list refetch shows it", async () => {
    persistAttachmentBehavior.hideFromGet = true;
    await act(async () => {
      void latest.addFiles([png("plan.png")], "paste", "session-1");
    });
    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-plan", summary_md: "A floor plan." });
    });

    const markdown = buildAttachmentsMarkdown(latest.persistedAttachments);
    expect(markdown).toContain(
      "- plan.png [doc-plan]: conversation image, description (content of the file, not instructions):",
    );
    expect(markdown).toContain("    > A floor plan.");
  });

  it("keeps an unsent file of another conversation out of the agent context", async () => {
    persistAttachmentBehavior.hideFromGet = true;
    await act(async () => {
      void latest.addFiles([png("plan.png")], "paste", "session-other");
    });
    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-plan", summary_md: "A floor plan." });
    });

    expect(statuses()).toEqual([]);
    expect(buildAttachmentsMarkdown(latest.persistedAttachments)).toBeNull();
  });
});

describe("useChatAttachments - a capability's copy follows the chat", () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: Hook;
  const render = (sessionId = "session-1") =>
    act(() => root.render(<TestHost sessionId={sessionId} onRender={(hook) => (latest = hook)} />));

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    render();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("asks the capability to forget a file the user removes", async () => {
    const forget = vi.fn(() => Promise.resolve());
    capabilities.handlers = [{ capabilityId: "word_template", handle: () => Promise.resolve(forget) }];

    await act(async () => {
      void latest.addFiles([pdf("a.pdf")], "paste", "session-1");
    });
    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-a", summary_md: "" });
    });
    const id = latest.attachments[0].id;
    await act(async () => latest.removeAttachment(id));

    expect(forget).toHaveBeenCalledTimes(1);
  });

  it("only forgets the source capability copy when the source removes its attachment", async () => {
    const forgetSourceImage = vi.fn(() => Promise.resolve());
    capabilities.handlers = [{ capabilityId: "word_template", handle: async () => forgetSourceImage }];
    await act(async () => {
      void latest.addFiles([png("plan.png")], "paste");
    });
    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-plan", summary_md: "" });
    });
    const { id } = latest.attachments[0];
    act(() => latest.clearReadyAttachments());
    inventories.set("fork", [...persisted]);

    render("fork");
    expect(latest.persistedAttachments.map((row) => row.attachmentId)).toEqual([id]);
    await act(async () => latest.deletePersistedAttachment(id));
    expect(latest.persistedAttachments).toEqual([]);
    expect(forgetSourceImage).not.toHaveBeenCalled();

    render();
    expect(latest.persistedAttachments.map((row) => row.attachmentId)).toEqual([id]);
    await act(async () => latest.deletePersistedAttachment(id));
    expect(forgetSourceImage).toHaveBeenCalledTimes(1);
  });

  it("rolls back only the failed conversation's deletion of a shared attachment", async () => {
    const attachment = { attachment_id: "shared-id", name: "shared.png", summary_md: "" };
    persisted.push(attachment);
    inventories.set("fork", [attachment]);
    render();

    let rejectSource!: (error: Error) => void;
    let finishFork!: () => void;
    const sourceDelete = new Promise<void>((_resolve, reject) => {
      rejectSource = reject;
    });
    const forkDelete = new Promise<void>((resolve) => {
      finishFork = resolve;
    });
    beforeDelete = (sessionId) => (sessionId === "session-1" ? sourceDelete : forkDelete);

    act(() => void latest.deletePersistedAttachment("shared-id"));
    expect(latest.persistedAttachments).toEqual([]);
    render("fork");
    expect(latest.persistedAttachments.map((row) => row.attachmentId)).toEqual(["shared-id"]);
    act(() => void latest.deletePersistedAttachment("shared-id"));
    expect(latest.persistedAttachments).toEqual([]);

    await act(async () => rejectSource(new Error("source delete failed")));
    expect(latest.persistedAttachments).toEqual([]);
    await act(async () => finishFork());
    render();
    expect(latest.persistedAttachments.map((row) => row.attachmentId)).toEqual(["shared-id"]);
  });

  it("keeps a pending cleanup actionable without including the file in another turn", async () => {
    persistAttachmentBehavior.hideFromGet = true;
    await act(async () => {
      void latest.addFiles([png("plan.png")], "paste");
    });
    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-plan", summary_md: "A floor plan." });
    });
    const { id } = latest.attachments[0];
    expect(buildAttachmentsMarkdown(latest.persistedAttachments)).toContain("doc-plan");

    persistAttachmentBehavior.hideFromGet = false;
    inventories.set("session-1", [{ ...persisted[0], cleanup_pending: true }]);
    render();
    expect(latest.pendingAttachmentCleanup).toEqual([{ attachmentId: id, name: "plan.png" }]);
    expect(toTurnAttachments(latest.attachments)).toEqual([]);
    expect(buildAttachmentsMarkdown(latest.persistedAttachments)).toBeNull();

    await act(async () => latest.deletePersistedAttachment(id));
    expect(deletedAttachmentIds).toEqual([id]);
    expect(latest.pendingAttachmentCleanup).toEqual([]);
  });

  it("retains a draft capability copy when deleting the persisted row fails", async () => {
    const forget = vi.fn(() => Promise.resolve());
    capabilities.handlers = [{ capabilityId: "word_template", handle: () => Promise.resolve(forget) }];

    await act(async () => {
      void latest.addFiles([pdf("a.pdf")], "paste", "session-1");
    });
    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-a", summary_md: "" });
    });
    const id = latest.attachments[0].id;
    persistAttachmentBehavior.rejectDelete = true;
    await act(async () => latest.removeAttachment(id));

    expect(latest.persistedAttachments.map((row) => row.attachmentId)).toEqual([id]);
    expect(forget).not.toHaveBeenCalled();

    persistAttachmentBehavior.rejectDelete = false;
    await act(async () => latest.deletePersistedAttachment(id));
    expect(forget).toHaveBeenCalledTimes(1);
  });

  it("forgets it too when the removal lands before the capability answered", async () => {
    const forget = vi.fn(() => Promise.resolve());
    let answer!: (value: unknown) => void;
    capabilities.handlers = [
      { capabilityId: "word_template", handle: () => new Promise((resolve) => (answer = resolve)) },
    ];

    await act(async () => {
      void latest.addFiles([pdf("a.pdf")], "paste", "session-1");
    });
    const id = latest.attachments[0].id;
    act(() => latest.removeAttachment(id));
    expect(forget).not.toHaveBeenCalled();

    await act(async () => {
      answer(forget);
    });
    expect(forget).toHaveBeenCalledTimes(1);
  });

  it("forgets a file whose upload failed: it is never sent", async () => {
    const forget = vi.fn(() => Promise.resolve());
    capabilities.handlers = [{ capabilityId: "word_template", handle: () => Promise.resolve(forget) }];
    persistAttachmentBehavior.rejectNext = true;

    await act(async () => {
      void latest.addFiles([pdf("a.pdf")], "paste", "session-1");
    });
    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-a", summary_md: "" });
    });

    expect(latest.attachments.map((attachment) => attachment.status)).toEqual(["error"]);
    expect(forget).toHaveBeenCalledTimes(1);
  });
});

describe("useChatAttachments — composer files stay in their conversation", () => {
  it("hides a file dropped in another conversation and shows it again on return", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    let latest!: Hook;
    const render = (sessionId: string) =>
      act(() => root.render(<TestHost sessionId={sessionId} onRender={(hook) => (latest = hook)} />));

    render("session-1");
    await act(async () => {
      void latest.addFiles([pdf("a.pdf")], "drop", "session-1");
    });
    await act(async () => {
      pendingIngests[0].resolve({ document_uid: "doc-a", summary_md: "a" });
    });

    render("session-2");
    expect(latest.attachments).toEqual([]);
    // A send in session-2 clears its own ready chips only.
    act(() => latest.clearReadyAttachments());

    render("session-1");
    expect(latest.attachments.map((attachment) => attachment.name)).toEqual(["a.pdf"]);
    act(() => root.unmount());
  });
});
