// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment, UploadReceipt } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { enhancedControlPlaneApi as api } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useChatAttachments } from "./useChatAttachments";
import { useComposerDraft } from "./useComposerDraft";
import { managerImportsSnapshot } from "../../../features/imports/managerImportRun";

vi.mock("../../../features/capabilities/chatAttachmentRegistry", () => ({
  chatAttachmentHandlersForCapabilities: () => [],
}));

const identity = vi.hoisted(() => ({ actor: "" }));
const notify = vi.hoisted(() => vi.fn());
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: {
    GetSessionIdentity: () => identity.actor,
    GetUserId: () => identity.actor,
    GetToken: () => identity.actor,
    ensureFreshToken: async () => true,
    CallLogout: vi.fn(),
  },
}));
vi.mock("../../../../common/platformAccess", () => ({ handlePlatformAccessDenial: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@core/hooks/useApiErrorToast.ts", () => ({ useApiErrorToast: () => ({ notifyApiError: notify }) }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: notify }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const NativeRequest = globalThis.Request;
const reply = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const file = () => new File(["bytes"], "table.csv", { type: "text/csv" });
function document(ready = false, status: "running" | "succeeded" | "failed" = "running"): Attachment {
  return {
    document_id: "doc",
    name: "table.csv",
    mime: "text/csv",
    size: 5,
    ready,
    created_at: "2026-10-29T10:00:00Z",
    processing: {
      id: "process",
      document_id: "doc",
      status,
      profile: "fast",
      stage: status === "running" ? "extraction" : "done",
      chunks: 0,
      vectors: 0,
      revision: 1,
      created_at: "2026-10-29T10:00:00Z",
    },
  };
}
function receipt(key: string): UploadReceipt {
  return {
    request_key: key,
    document_id: "doc",
    name: "table.csv",
    mime: "text/csv",
    size: 5,
    status: "stored",
    folder_id: null,
    session_id: null,
    draft_id: "private",
    draft_generation: 0,
    upload_id: "doc",
    ready: false,
    space_id: "personal-space",
    sha256: "a".repeat(64),
    created_at: "2026-10-29T10:00:00Z",
  };
}
type Hook = ReturnType<typeof useChatAttachments>;
function Host({
  onRender,
  sessionId,
  enabled,
  canUpload,
}: {
  onRender: (value: Hook) => void;
  sessionId: string;
  enabled: boolean;
  canUpload: boolean;
}) {
  const { visit } = useComposerDraft("personal-space", "agent", sessionId, enabled);
  onRender(
    useChatAttachments({
      spaceId: "personal-space",
      sessionId,
      enabled,
      canUpload,
      scope: visit.scope,
      onRemove: visit.changed,
    }),
  );
  return null;
}
function makeStore() {
  return configureStore({ reducer: { [api.reducerPath]: api.reducer }, middleware: (d) => d().concat(api.middleware) });
}

describe("conversation attachment transport and server state", () => {
  let root: Root;
  let container: HTMLDivElement;
  let store: ReturnType<typeof makeStore>;
  let latest: Hook;
  let documents: Attachment[];
  let fetcher: ReturnType<typeof vi.fn<(request: Request) => Promise<Response>>>;
  const render = async (sessionId = "conversation", enabled = true, canUpload = true) => {
    await act(async () => {
      root.render(
        <Provider store={store}>
          <Host
            canUpload={canUpload}
            sessionId={sessionId}
            enabled={enabled}
            onRender={(h) => {
              latest = h;
            }}
          />
        </Provider>,
      );
    });
  };
  const refresh = async () => {
    await act(async () => {
      await latest.refreshAttachments();
    });
  };
  beforeEach(() => {
    identity.actor = crypto.randomUUID();
    localStorage.clear();
    notify.mockClear();
    documents = [];
    vi.stubGlobal(
      "Request",
      class extends NativeRequest {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(typeof input === "string" ? new URL(input, "http://localhost") : input, init);
        }
      },
    );
    fetcher = vi.fn(async (request) =>
      request.url.endsWith("/draft")
        ? reply({ generation: 0, text: "", files: [] })
        : request.method === "GET"
          ? reply(documents)
          : reply(receipt(request.headers.get("Idempotency-Key") ?? ""), 201),
    );
    vi.stubGlobal("fetch", fetcher);
    store = makeStore();
    container = window.document.createElement("div");
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => {
      root.unmount();
      store.dispatch(api.util.resetApiState());
    });
    vi.unstubAllGlobals();
    vi.useRealTimers();
    container.remove();
  });
  it("reads a conversation not created yet as one without attachments", async () => {
    fetcher.mockImplementation(async () => reply({ detail: "session not found" }, 404));
    await render();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fetcher.mock.calls.some(([request]) => request.method === "GET")).toBe(true);
    expect(latest.listError).toBeUndefined();
    expect(latest.attachments).toEqual([]);
    expect(latest.hasUploadingAttachments).toBe(false);
  });
  it("still reports a list that failed for another reason", async () => {
    fetcher.mockImplementation(async () => reply({ detail: "boom" }, 500));
    await render();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(latest.listError).toBeDefined();
  });
  it("polls a private receipt until ready, without publishing or touching Drive", async () => {
    vi.useFakeTimers();
    await render();
    await act(async () => {
      await latest.addFiles([file()], "picker");
    });
    const post = fetcher.mock.calls.map(([r]) => r).find((r) => r.method === "POST")!;
    expect(new URL(post.url).pathname).toBe(
      "/control-plane/v1/spaces/personal-space/sessions/conversation/draft/attachments",
    );
    expect(post.headers.get("content-type")).toContain("multipart/form-data");
    const key = post.headers.get("Idempotency-Key")!;
    expect(latest.attachments[0].status).toBe("ingesting");
    fetcher.mockImplementation(async (request) => {
      expect(request.url).toContain("/document-uploads/" + key);
      return reply({ ...receipt(key), ...document(true, "succeeded") });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(latest.attachments[0].status).toBe("ready");
    expect(latest.persistedAttachments).toEqual([]);
    expect(managerImportsSnapshot()).toEqual([]);
    const calls = fetcher.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(fetcher).toHaveBeenCalledTimes(calls);
  });
  it.each(["succeeded", "failed", "running"] as const)(
    "restores a %s private file and allows removal",
    async (status) => {
      fetcher.mockImplementation(async (r) =>
        r.url.endsWith("/draft")
          ? reply({ text: "", generation: 0, files: [{ ...receipt("private"), ...document(false, status) }] })
          : reply([]),
      );
      await render();
      await refresh();
      expect(latest.attachments[0].status).toBe(status === "running" ? "ingesting" : "error");
      expect(latest.attachments[0].canRemove).toBe(true);
      await act(async () => latest.removeAttachment("private"));
      expect(latest.attachments).toEqual([]);
      expect(fetcher.mock.calls.some(([r]) => r.method === "DELETE")).toBe(false);
    },
  );
  it("keeps sent files in the drawer and out of the composer", async () => {
    documents = [document(true, "succeeded")];
    await render();
    await refresh();
    expect(latest.attachments).toEqual([]);
    expect(latest.persistedAttachments).toHaveLength(1);
  });
  it("keeps the persisted list's identity across renders with unchanged documents", async () => {
    documents = [document(true, "succeeded")];
    await render();
    await refresh();
    const persisted = latest.persistedAttachments;
    await render();
    expect(latest.persistedAttachments).toBe(persisted);
  });
  it.each(["processing_active", "network"])("retains the document when deletion fails: %s", async (failure) => {
    documents = [document(true, "succeeded")];
    await render();
    await refresh();
    fetcher.mockImplementation(async (r) => {
      if (r.method === "DELETE") {
        if (failure === "network") throw new TypeError("offline");
        return reply({ code: failure }, 409);
      }
      return reply(documents);
    });
    await act(async () => {
      await latest.deletePersistedAttachment("doc");
    });
    expect(latest.persistedAttachments).toHaveLength(1);
    expect(notify).toHaveBeenCalled();
  });
  it("removes a document after accepted deletion even while physical purge continues", async () => {
    documents = [document(true, "succeeded")];
    await render();
    await refresh();
    fetcher.mockImplementation(async (r) => {
      if (r.method === "DELETE") {
        documents = [];
        return reply({ status: "pending", id: "deletion" }, 202);
      }
      return reply(documents);
    });
    await act(async () => {
      await latest.deletePersistedAttachment("doc");
    });
    await refresh();
    expect(latest.persistedAttachments).toEqual([]);
  });
  it("ignores a late upload in the current conversation after navigation", async () => {
    let finish!: (response: Response) => void;
    fetcher.mockImplementation(async (r) =>
      r.method === "POST"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : r.url.endsWith("/draft")
          ? reply({ text: "", generation: 0, files: [] })
          : reply([]),
    );
    await render();
    let upload!: Promise<void>;
    await act(async () => {
      upload = latest.addFiles([file()], "drop");
    });
    const post = fetcher.mock.calls.map(([r]) => r).find((r) => r.method === "POST")!;
    await render("other");
    await refresh();
    await act(async () => {
      finish(reply(receipt(post.headers.get("Idempotency-Key")!)));
      await upload;
    });
    expect(latest.attachments).toEqual([]);
    fetcher.mockImplementation(async (r) =>
      r.url.endsWith("/draft") ? reply({ text: "", generation: 0, files: [receipt("late")] }) : reply([]),
    );
    await render("conversation");
    await refresh();
    expect(latest.attachments[0].status).toBe("ingesting");
  });
  it("does not send or fetch attachments when disabled", async () => {
    await render("conversation", false);
    await act(async () => {
      await latest.addFiles([file()], "paste");
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("keeps files readable but neither uploads nor blocks sending when attachments=false", async () => {
    documents = [document()];
    await render("conversation", true, false);
    await refresh();
    await act(async () => {
      await latest.addFiles([file()], "picker");
    });
    expect(latest.persistedAttachments).toHaveLength(1);
    expect(latest.hasUploadingAttachments).toBe(false);
    expect(fetcher.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
  });
  it("ignores an old actor's late upload response", async () => {
    let finish!: (response: Response) => void;
    fetcher.mockImplementation(async (r) =>
      r.method === "POST"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : r.url.endsWith("/draft")
          ? reply({ text: "", generation: 0, files: [] })
          : reply([]),
    );
    await render();
    let uploading!: Promise<void>;
    await act(async () => {
      uploading = latest.addFiles([file()], "picker");
    });
    const post = fetcher.mock.calls.map(([r]) => r).find((r) => r.method === "POST")!;
    identity.actor = crypto.randomUUID();
    await render();
    await act(async () => {
      finish(reply(receipt(post.headers.get("Idempotency-Key")!)));
      await uploading;
    });
    expect(latest.attachments).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });
});
