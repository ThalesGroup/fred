// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configureStore } from "@reduxjs/toolkit";
import type { UploadReceipt } from "../../../slices/controlPlane/controlPlaneOpenApi";
const identity = vi.hoisted(() => ({ uid: "", expired: false }));
vi.mock("../../../security/KeycloakService", () => ({
  KeyCloakService: {
    GetSessionIdentity: () => JSON.stringify(["fixture", identity.uid]),
    GetUserId: () => (identity.expired ? null : identity.uid),
    GetTokenParsed: () => ({ iss: "fixture" }),
    GetToken: () => identity.uid,
    ensureFreshToken: vi.fn().mockResolvedValue(true),
    CallLogout: vi.fn(),
  },
}));
vi.mock("../../../common/platformAccess", () => ({ handlePlatformAccessDenial: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showSuccess: vi.fn(), showError: vi.fn() }),
}));
import { DocumentVersionsDialog } from "../../components/pages/TeamResourcesPage/DocumentVersionsDialog/DocumentVersionsDialog";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import { enhancedControlPlaneApi as api } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  runManagerImport,
  managerImportsSnapshot,
  managerFileHeld,
  retryManagerImport,
  dismissManagerImport,
  refreshManagerImports,
  cancelManagerImport,
  managerAwaitsFile,
  managerVersionFailed,
  managerCanRetryWithoutFile,
} from "./managerImportRun";

const NativeRequest = globalThis.Request;
const reply = (value: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
function receipt(key: string, status: UploadReceipt["status"] = "stored"): UploadReceipt {
  return {
    request_key: key,
    kind: "upload",
    space_id: "space",
    folder_id: "folder",
    session_id: null,
    name: "original.txt",
    size: 5,
    sha256: "a".repeat(64),
    mime: "text/plain",
    status,
    created_at: new Date().toISOString(),
    completed_at: status === "pending" ? null : new Date().toISOString(),
    document_id: status === "stored" ? key : null,
    content_id: status === "stored" ? key : null,
    error_code: status === "failed" ? "storage_unavailable" : null,
    acknowledged_at: null,
    successor_key: null,
  };
}
let fetcher: ReturnType<typeof vi.fn<(request: Request) => Promise<Response>>>;
let store: ReturnType<typeof makeStore>;
const invalidated: unknown[] = [];
function makeStore() {
  return configureStore({
    reducer: { [api.reducerPath]: api.reducer },
    middleware: (defaults) =>
      defaults().concat(api.middleware, () => (next) => (action) => {
        if (api.util.invalidateTags.match(action)) invalidated.push(action.payload);
        return next(action);
      }),
  });
}
beforeEach(() => {
  identity.uid = crypto.randomUUID();
  identity.expired = false;
  localStorage.clear();
  invalidated.length = 0;
  vi.stubGlobal(
    "Request",
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, "http://localhost") : input, init);
      }
    },
  );
  fetcher = vi.fn(async () => reply({ code: "not_found" }, 404));
  vi.stubGlobal("fetch", fetcher);
  store = makeStore();
  managerImportsSnapshot();
});
afterEach(() => {
  store.dispatch(api.util.resetApiState());
  vi.unstubAllGlobals();
});
const selection = () => [{ file: new File(["bytes"], "original.txt"), folderId: "folder" }];

it("resolves a lost upload acknowledgement through its receipt without a second POST", async () => {
  let key = "";
  fetcher.mockImplementation(async (request) => {
    if (request.method === "POST") {
      key = request.headers.get("idempotency-key")!;
      throw new TypeError("connection reset");
    }
    return reply(receipt(key));
  });
  await runManagerImport(store.dispatch, "space", selection());
  expect(fetcher.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1);
  expect(managerImportsSnapshot()).toEqual([expect.objectContaining({ key, phase: "stored" })]);
  expect(managerFileHeld(key)).toBe(false);
});

it("asks the device again only for a file the person sent, never for a copy", async () => {
  const failed = (key: string, kind: UploadReceipt["kind"]) => ({ ...receipt(key, "failed"), kind });
  const version = { ...failed("version", "upload"), document_id: "document" };
  const listed = [failed("upload", "upload"), failed("copy", "copy"), version];
  fetcher.mockImplementation(async (request) => {
    const path = new URL(request.url).pathname;
    return reply(path.endsWith("/document-uploads") ? listed : listed.find((r) => path.endsWith(r.request_key)));
  });
  await refreshManagerImports(store.dispatch, "space");
  expect(listed.map(({ request_key }) => managerAwaitsFile(request_key))).toEqual([true, false, false]);
});

it("sends a file that replaces a document as a new version of it, tracked like an upload", async () => {
  fetcher.mockImplementation(async (request) =>
    reply({ ...receipt(request.headers.get("idempotency-key")!), document_id: "doc-1" }, 201),
  );
  await runManagerImport(store.dispatch, "space", [{ ...selection()[0], documentId: "doc-1" }]);
  const [[sent]] = fetcher.mock.calls;
  expect([sent.method, new URL(sent.url).pathname]).toEqual(["POST", "/control-plane/v1/documents/doc-1/versions"]);
  expect(managerImportsSnapshot()).toEqual([expect.objectContaining({ documentId: "doc-1", phase: "stored" })]);
});

it("resolves an uncertain version before allowing a different file with the same name and size", async () => {
  const keys: string[] = [];
  let offline = true;
  fetcher.mockImplementation(async (request) => {
    if (request.method === "POST") {
      keys.push(request.headers.get("idempotency-key")!);
      if (offline) throw new TypeError("lost acknowledgement");
      return reply({ ...receipt(keys[keys.length - 1]), document_id: "doc-1" });
    }
    if (offline) throw new TypeError("offline");
    const stored = { ...receipt(keys[0]), document_id: "doc-1" };
    return reply(new URL(request.url).pathname.endsWith("/document-uploads") ? [stored] : stored);
  });
  const choose = (bytes = "bytes") =>
    runManagerImport(store.dispatch, "space", [
      {
        file: new File([bytes], "original.txt"),
        folderId: "folder",
        documentId: "doc-1",
      },
    ]);
  await choose();
  expect(managerImportsSnapshot()[0].phase).toBe("uncertain");
  const actor = identity.uid;
  identity.uid = "other";
  managerImportsSnapshot();
  identity.uid = actor;
  managerImportsSnapshot();
  expect(() => choose("other")).toThrow("upload_in_progress");
  expect(() => choose()).toThrow("upload_in_progress");
  expect(keys).toHaveLength(1);
  offline = false;
  await refreshManagerImports(store.dispatch, "space");
  expect(managerImportsSnapshot()[0].phase).toBe("stored");
  await choose("other");
  expect(keys).toHaveLength(2);
  expect(keys[1]).not.toBe(keys[0]);
  await choose("other");
  expect(keys).toHaveLength(3);
  expect(keys[2]).not.toBe(keys[1]);
});

it("requires a manual new version after a known failure instead of retrying it", async () => {
  let key = "";
  let attempts = 0;
  const failed = () => ({ ...receipt(key, "failed"), document_id: "doc-1" });
  fetcher.mockImplementation(async (request) => {
    if (request.method === "POST") {
      key = request.headers.get("idempotency-key")!;
      attempts++;
      return reply({ code: "upload_timeout" }, 408);
    }
    return reply(new URL(request.url).pathname.endsWith("/document-uploads") ? [failed()] : failed());
  });
  const choose = () => runManagerImport(store.dispatch, "space", [{ ...selection()[0], documentId: "doc-1" }]);
  await choose();
  const first = key;
  expect(managerVersionFailed(first)).toBe(true);
  expect(managerCanRetryWithoutFile(first)).toBe(false);
  expect(managerAwaitsFile(first)).toBe(false);
  await retryManagerImport(store.dispatch, first);
  expect(attempts).toBe(1);
  await choose();
  expect(attempts).toBe(2);
  expect(key).not.toBe(first);
});

it("does not offer or send a processing retry for a failed version candidate after reload", async () => {
  const failed: UploadReceipt = {
    ...receipt("version"),
    document_id: "doc-1",
    content_id: "candidate",
    processing_profile: "fast",
    processing: {
      id: "processing",
      document_id: "doc-1",
      profile: "fast",
      status: "failed",
      stage: "extraction",
      revision: 3,
      created_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      error_code: "worker_failed",
      retry_of: null,
      chunks: 0,
      vectors: 0,
      rows: null,
    },
  };
  fetcher.mockImplementation(async (request) =>
    reply(new URL(request.url).pathname.endsWith("/document-uploads") ? [failed] : failed),
  );
  await refreshManagerImports(store.dispatch, "space");
  expect(managerVersionFailed("version")).toBe(true);
  expect(managerCanRetryWithoutFile("version")).toBe(false);
  expect(managerAwaitsFile("version")).toBe(false);
  await retryManagerImport(store.dispatch, "version");
  expect(fetcher.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
  // A stored-only version processed later uses its current original; its retry remains valid.
  fetcher.mockImplementation(async () => reply([{ ...failed, request_key: "current", processing_profile: null }]));
  await refreshManagerImports(store.dispatch, "space");
  expect(managerVersionFailed("current")).toBe(false);
  expect(managerCanRetryWithoutFile("current")).toBe(true);
  fetcher.mockImplementation(async (request) =>
    reply({
      ...receipt(request.headers.get("idempotency-key")!),
      document_id: "doc-1",
    }),
  );
  await runManagerImport(store.dispatch, "space", [{ ...selection()[0], documentId: "doc-1" }]);
  const posts = fetcher.mock.calls.filter(([request]) => request.method === "POST");
  expect(posts).toHaveLength(1);
  expect(new URL(posts[0][0].url).pathname).toBe("/control-plane/v1/documents/doc-1/versions");
  expect(posts[0][0].headers.get("idempotency-key")).not.toBe("version");
});

it("retries a terminal failure with one successor and durably acknowledges dismissal", async () => {
  let predecessor = "";
  let successor = "";
  let acknowledged = false;
  fetcher.mockImplementation(async (request) => {
    if (request.method === "POST") {
      const key = request.headers.get("idempotency-key")!;
      if (!predecessor) {
        predecessor = key;
        return reply({ code: "storage_unavailable" }, 503);
      }
      successor = key;
      expect(new URL(request.url).searchParams.get("retry_of")).toBe(predecessor);
      expect(key).not.toBe(predecessor);
      return reply(receipt(key));
    }
    if (request.method === "PUT") {
      acknowledged = true;
      return reply(null, 204);
    }
    return reply(
      receipt(
        request.url.includes(predecessor) ? predecessor : successor,
        request.url.includes(predecessor) ? "failed" : "stored",
      ),
    );
  });
  await runManagerImport(store.dispatch, "space", selection());
  expect(managerImportsSnapshot()[0].phase).toBe("failed");
  await Promise.all([retryManagerImport(store.dispatch, predecessor), retryManagerImport(store.dispatch, predecessor)]);
  expect(fetcher.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(2);
  expect(managerImportsSnapshot()).toEqual([expect.objectContaining({ key: successor, phase: "stored" })]);
  await dismissManagerImport(store.dispatch, successor);
  expect(acknowledged).toBe(true);
  expect(managerImportsSnapshot()).toEqual([]);
});

it("bounds uploads across batches, preserves queued cancellation and isolates an account change", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  fetcher.mockImplementation(async (request) => {
    if (request.method !== "POST") return reply([]);
    await held;
    return reply(receipt(request.headers.get("idempotency-key")!));
  });
  const first = runManagerImport(store.dispatch, "space", [
    ...selection(),
    ...selection(),
    ...selection(),
    ...selection(),
  ]);
  const second = runManagerImport(store.dispatch, "space", selection());
  await vi.waitFor(() => expect(fetcher.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(3));
  await refreshManagerImports(store.dispatch, "space");
  const queued = managerImportsSnapshot().filter((e) => e.phase === "queued");
  expect(queued).toHaveLength(2);
  expect(cancelManagerImport(queued[0].key)).toBe(true);
  identity.uid = "other-account";
  expect(managerImportsSnapshot()).toEqual([]);
  release();
  await Promise.all([first, second]);
  expect(fetcher.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(3);
  expect(managerImportsSnapshot()).toEqual([]);
});

it("invalidates directory and quota when polling discovers publication after reload", async () => {
  const key = crypto.randomUUID();
  let status: UploadReceipt["status"] = "pending";
  fetcher.mockImplementation(async () => reply([receipt(key, status)]));
  await refreshManagerImports(store.dispatch, "space");
  expect(managerImportsSnapshot()[0].phase).toBe("uncertain");
  expect(invalidated).toHaveLength(0);
  status = "stored";
  await refreshManagerImports(store.dispatch, "space");
  expect(managerImportsSnapshot()[0].phase).toBe("stored");
  expect(invalidated).toEqual([["Documents"]]);
  await refreshManagerImports(store.dispatch, "space");
  expect(invalidated).toHaveLength(1);
});

it("recovers older server receipts after browser storage loss using a bounded cursor scan", async () => {
  const latest = Array.from({ length: 200 }, () => receipt(crypto.randomUUID(), "failed"));
  const old = receipt(crypto.randomUUID(), "failed");
  fetcher.mockImplementation(async (request) =>
    reply(new URL(request.url).searchParams.has("before") ? [old] : latest),
  );
  await refreshManagerImports(store.dispatch, "space");
  await refreshManagerImports(store.dispatch, "space");
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(managerImportsSnapshot()).toHaveLength(201);
  expect(managerImportsSnapshot().find((e) => e.key === old.request_key)?.phase).toBe("failed");
});

it("keeps retry bytes and queue identity while the same session renews an expired bearer", async () => {
  let key = "";
  fetcher.mockImplementation(async (request) => {
    if (request.method === "POST") {
      key = request.headers.get("idempotency-key")!;
      return reply({ code: "storage_unavailable" }, 503);
    }
    return reply(receipt(key, "failed"));
  });
  await runManagerImport(store.dispatch, "space", selection());
  identity.expired = true;
  expect(managerImportsSnapshot()[0].key).toBe(key);
  expect(managerFileHeld(key)).toBe(true);
  identity.expired = false;
  expect(managerFileHeld(key)).toBe(true);
  expect(managerImportsSnapshot()[0].phase).toBe("failed");
});

it("keeps active processing visible across stale acknowledged receipts and older revisions", async () => {
  const key = crypto.randomUUID();
  const processing = {
    id: "attempt",
    document_id: key,
    profile: "fast" as const,
    status: "running" as const,
    stage: "indexing" as const,
    revision: 5,
    created_at: new Date().toISOString(),
    completed_at: null,
    error_code: null,
    retry_of: null,
    chunks: 0,
    vectors: 0,
    rows: null,
  };
  let current = {
    ...receipt(key),
    processing_profile: "fast" as const,
    processing,
    acknowledged_at: new Date().toISOString(),
  };
  fetcher.mockImplementation(async () => reply([current]));
  await refreshManagerImports(store.dispatch, "space");
  expect(managerImportsSnapshot()[0].receipt?.processing?.stage).toBe("indexing");
  current = { ...current, processing: { ...processing, status: "failed" as never, revision: 3 } };
  await refreshManagerImports(store.dispatch, "space");
  expect(managerImportsSnapshot()[0].receipt?.processing?.revision).toBe(5);
});

it("submits the selected profile and retries failed processing from the retained original without a File", async () => {
  let stored: UploadReceipt | undefined;
  const operation = crypto.randomUUID();
  fetcher.mockImplementation(async (request) => {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname.endsWith("/documents")) {
      expect(url.searchParams.get("profile")).toBe("rich");
      stored = {
        ...receipt(request.headers.get("idempotency-key")!),
        processing_profile: "rich",
        processing: {
          id: operation,
          document_id: "document",
          profile: "rich",
          status: "failed",
          stage: "indexing",
          revision: 3,
          created_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
          error_code: "indexing_failed",
          retry_of: null,
          chunks: 0,
          vectors: 0,
          rows: null,
        },
      };
      return reply(stored);
    }
    if (request.method === "POST") {
      expect(url.pathname.endsWith("/processing")).toBe(true);
      expect(await request.json()).toEqual({ profile: "rich", retry_of: operation });
      stored = {
        ...stored!,
        processing: {
          ...stored!.processing!,
          id: "retry",
          status: "pending",
          revision: 1,
          created_at: new Date(Date.now() + 1).toISOString(),
        },
      };
      return reply(stored.processing);
    }
    return reply(stored);
  });
  await runManagerImport(store.dispatch, "space", selection(), "rich");
  const key = managerImportsSnapshot()[0].key;
  expect(managerFileHeld(key)).toBe(false);
  await retryManagerImport(store.dispatch, key);
  expect(managerImportsSnapshot()[0].receipt?.processing?.id).toBe("retry");
  expect(fetcher.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(2);
});

it("binds ambiguous processing retry keys to their predecessor after a recovered successor also fails", async () => {
  const key = crypto.randomUUID();
  let stored: UploadReceipt = {
    ...receipt(key),
    processing: {
      id: "A",
      document_id: key,
      profile: "fast",
      status: "failed",
      stage: "extraction",
      revision: 4,
      created_at: "2026-10-19T10:00:00Z",
      completed_at: "2026-10-19T10:01:00Z",
      error_code: "worker_failed",
      retry_of: null,
      chunks: 0,
      vectors: 0,
      rows: null,
    },
  };
  const keys: string[] = [];
  fetcher.mockImplementation(async (request) => {
    if (request.method === "POST") {
      keys.push(request.headers.get("idempotency-key")!);
      const body = await request.json();
      expect(body.retry_of).toBe(keys.length === 1 ? "A" : "B");
      if (keys.length === 1) {
        stored = {
          ...stored,
          processing: { ...stored.processing!, id: "B", retry_of: "A", created_at: "2026-10-19T10:02:00Z" },
        };
        throw new TypeError("lost accepted response");
      }
      stored = {
        ...stored,
        processing: {
          ...stored.processing!,
          id: "C",
          retry_of: "B",
          status: "pending",
          created_at: "2026-10-19T10:03:00Z",
        },
      };
      return reply(stored.processing);
    }
    return reply(request.url.includes("/document-uploads/") ? stored : [stored]);
  });
  await refreshManagerImports(store.dispatch, "space");
  await expect(retryManagerImport(store.dispatch, key)).rejects.toBeDefined();
  await refreshManagerImports(store.dispatch, "space");
  await retryManagerImport(store.dispatch, key);
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe(keys[1]);
  expect(managerImportsSnapshot()[0].receipt?.processing?.id).toBe("C");
});

it("blocks both file addition and restoration while the real journal has no receipt, including after reload", async () => {
  let offline = true;
  let key = "";
  const versions = [true, false].map((current, index) => ({
    id: `v${index}`,
    current,
    size: 5,
    mime: "text/plain",
    sha256: "a".repeat(64),
    added_at: "2026-12-13T10:00:00Z",
    added_by: "alice",
    added_by_name: "Alice",
    agent_name: null,
    kept_until: current ? null : "2026-12-20T10:00:00Z",
  }));
  fetcher.mockImplementation(async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path.endsWith("/versions")) return reply(versions);
    if (request.method === "POST") key = request.headers.get("idempotency-key")!;
    if (offline) throw new TypeError("lost response");
    const stored = { ...receipt(key), document_id: "doc-1" };
    return reply(path.endsWith("/document-uploads") ? [stored] : stored);
  });
  const host = document.createElement("div");
  document.body.append(host);
  let root = createRoot(host);
  const render = () =>
    act(async () => {
      root.render(
        createElement(Provider, {
          store,
          children: createElement(DocumentVersionsDialog, {
            document: { id: "doc-1", name: "original.txt", space_id: "space", folder_id: "folder" },
            canWrite: true,
            onClose: vi.fn(),
          }),
        }),
      );
    });
  const input = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const restore = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="rework.resources.versions.restore"]')!;
  try {
    await render();
    await act(async () => {
      Object.defineProperty(input(), "files", { value: [new File(["bytes"], "original.txt")], configurable: true });
      input().dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(managerImportsSnapshot()[0]).toMatchObject({ documentId: "doc-1", phase: "uncertain" });
    expect(managerImportsSnapshot()[0].receipt).toBeUndefined();
    expect(input().closest("button")?.disabled).toBe(true);
    await vi.waitFor(() => expect(restore()).not.toBeNull());
    expect(restore().disabled).toBe(true);
    expect(document.querySelector('[role="status"]')?.textContent).toBe("rework.resources.versions.checking");
    await act(async () => restore().click());
    expect(fetcher.mock.calls.filter(([request]) => request.method === "POST")).toHaveLength(1);

    await act(async () => root.unmount());
    const actor = identity.uid;
    identity.uid = "other";
    managerImportsSnapshot();
    identity.uid = actor;
    managerImportsSnapshot();
    root = createRoot(host);
    await render();
    expect(input().closest("button")?.disabled).toBe(true);
    expect(restore().disabled).toBe(true);

    offline = false;
    await act(async () => refreshManagerImports(store.dispatch, "space"));
    expect(input().closest("button")?.disabled).toBe(false);
    expect(restore().disabled).toBe(false);
    expect(fetcher.mock.calls.filter(([request]) => request.method === "POST")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
