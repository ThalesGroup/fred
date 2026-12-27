// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { useComposerCommands } from "../../rework/components/pages/ManagedChatPage/useComposerCommands";
import { afterEach, describe, expect, it, vi } from "vitest";
import { promptFixture, promptSummaryFixture } from "../../rework/components/pages/PromptsPage/weaverPromptFixtures";
import { INSTANCE } from "../../rework/components/pages/TeamAgentsPage/weaverAgentFixtures";
import { configureStore } from "@reduxjs/toolkit";
import type {
  ImportBlueprintApiResponse,
  MeApiResponse,
  MySpacesApiResponse,
  Space,
  TeamDirectoryPage,
} from "./controlPlaneOpenApi";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../legacyControlPlane/legacyControlPlaneOpenApi", () => ({
  useGetAgentInstanceSkillsQuery: (_args: unknown, options: { skip: boolean }) => {
    expect(options.skip).toBe(true);
    return { isFetching: false, isError: false };
  },
}));
vi.mock("../../security/KeycloakService", () => ({
  KeyCloakService: {
    GetToken: () => "operator-token",
    GetUserId: vi.fn(() => "operator" as string | null),
    GetSessionIdentity: vi.fn(() => "fixture/operator"),
    ensureFreshToken: vi.fn().mockResolvedValue(true),
    CallLogout: vi.fn(),
  },
}));
vi.mock("../../common/platformAccess", () => ({ handlePlatformAccessDenial: vi.fn() }));

import { KeyCloakService } from "../../security/KeycloakService";

import * as managerApi from "./controlPlaneApiEnhancements";
import { enhancedControlPlaneApi as api } from "./controlPlaneApiEnhancements";

const NativeRequest = globalThis.Request;
const report: ImportBlueprintApiResponse = {
  identities_resolved: 15,
  identities_created: 15,
  spaces_reconciled: 4,
  grants_acknowledged: 44,
  skills_created: 0,
  skills_kept: 0,
  prompts_created: 0,
  prompts_kept: 0,
};

function setup(reply: unknown, status = 200) {
  // Browser Request resolves same-origin paths; Node's implementation needs a base.
  vi.stubGlobal(
    "Request",
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, "http://localhost") : input, init);
      }
    },
  );
  const fetch = vi.fn(
    async (_request: Request) =>
      new Response(JSON.stringify(reply), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const store = configureStore({
    reducer: { [api.reducerPath]: api.reducer },
    middleware: (defaults) => defaults().concat(api.middleware),
  });
  return { store, fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.mocked(KeyCloakService.GetUserId).mockReset();
});

describe("generated control-plane client", () => {
  it("isolates a late organization prompt mutation and refetches only that organization's cache", async () => {
    const { store, fetch } = setup({});
    let finishSave!: (response: Response) => void;
    const reads: string[] = [];
    fetch.mockImplementation(async (request: Request) => {
      if (request.method === "PUT")
        return new Promise<Response>((resolve) => {
          finishSave = resolve;
        });
      reads.push(request.url);
      return new Response(JSON.stringify({ text: request.url.includes("org-a") ? "A" : "B", defaults: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const a = store.dispatch(api.endpoints.getCommonPromptSettings.initiate({ organizationId: "org-a" }));
    await a.unwrap();
    const save = store.dispatch(
      api.endpoints.putCommonPromptSettings.initiate({ organizationId: "org-a", setCommonPrompt: { text: "changed" } }),
    );
    const b = store.dispatch(api.endpoints.getCommonPromptSettings.initiate({ organizationId: "org-b" }));
    await b.unwrap();
    finishSave(new Response(null, { status: 204 }));
    await save.unwrap();
    await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
    expect(reads.filter((url) => url.includes("org-a"))).toHaveLength(2);
    expect(reads.filter((url) => url.includes("org-b"))).toHaveLength(1);
    expect(api.endpoints.getCommonPromptSettings.select({ organizationId: "org-b" })(store.getState()).data?.text).toBe(
      "B",
    );
    const request = fetch.mock.calls.find(([request]) => request.method === "PUT")![0];
    expect(request.url).toBe("http://localhost/control-plane/v1/spaces/org-a/prompt-settings/common");
    expect(await request.json()).toEqual({ text: "changed" });
    a.unsubscribe();
    b.unsubscribe();
    store.dispatch(api.util.resetApiState());
  });

  it.each(["PATCH", "DELETE"])("refetches only the creation settings organization after %s", async (method) => {
    const { store, fetch } = setup({});
    fetch.mockImplementation(async (request: Request) =>
      request.method === "GET"
        ? new Response(JSON.stringify({ text: request.url.includes("org-a") ? "A" : "B", defaults: [] }), {
            headers: { "Content-Type": "application/json" },
          })
        : new Response(null, { status: 204 }),
    );
    const a = store.dispatch(
      api.endpoints.getAssistantSettings.initiate({ organizationId: "org-a", assistant: "creation-assistant" }),
    );
    const b = store.dispatch(
      api.endpoints.getAssistantSettings.initiate({ organizationId: "org-b", assistant: "creation-assistant" }),
    );
    await Promise.all([a.unwrap(), b.unwrap()]);
    if (method === "PATCH")
      await store
        .dispatch(
          api.endpoints.patchAssistantSettings.initiate({
            organizationId: "org-a",
            assistant: "creation-assistant",
            patchAssistantSettings: { reasoning: true },
          }),
        )
        .unwrap();
    else
      await store
        .dispatch(
          api.endpoints.resetAssistantPrompt.initiate({ organizationId: "org-a", assistant: "creation-assistant" }),
        )
        .unwrap();
    await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
    expect(fetch.mock.calls.filter(([r]) => r.method === "GET" && r.url.includes("org-a"))).toHaveLength(2);
    expect(fetch.mock.calls.filter(([r]) => r.method === "GET" && r.url.includes("org-b"))).toHaveLength(1);
    const request = fetch.mock.calls.find(([r]) => r.method === method)![0];
    expect(request.url).toBe("http://localhost/control-plane/v1/spaces/org-a/prompt-settings/creation-assistant");
    if (method === "PATCH") expect(await request.json()).toEqual({ reasoning: true });
    a.unsubscribe();
    b.unsubscribe();
    store.dispatch(api.util.resetApiState());
  });

  it("sends drafts only to the selected space and template without creating an instance", async () => {
    const { store, fetch } = setup({ system_prompt: "Draft", capability_ids: [] });
    await store
      .dispatch(
        api.endpoints.draftAgent.initiate({
          spaceId: "space-a",
          templateId: encodeURIComponent("pod:agent"),
          agentDraftRequest: { description: "Help", language: "fr", capabilities: [] },
        }),
      )
      .unwrap();
    expect(fetch).toHaveBeenCalledTimes(1);
    const request = fetch.mock.calls[0][0];
    expect(request.url).toBe(
      "http://localhost/control-plane/v1/spaces/space-a/agent-templates/pod%3Aagent/creation-assistant/draft",
    );
    expect(await request.json()).toEqual({ description: "Help", language: "fr", capabilities: [] });
    store.dispatch(api.util.resetApiState());
  });

  it("sends the binary ZIP as one multipart field with the operator bearer and returns the completed report", async () => {
    const { store, fetch } = setup(report);
    const bytes = new Uint8Array([0x50, 0x4b, 3, 4, 0, 255]);
    const result = await store
      .dispatch(
        api.endpoints.importBlueprint.initiate({
          provisioningUpload: { file: new File([bytes], "demo.zip", { type: "application/zip" }) },
        }),
      )
      .unwrap();
    expect(result).toEqual(report);
    expect(fetch).toHaveBeenCalledTimes(1);
    const request = fetch.mock.calls[0][0];
    expect(request.url).toBe("http://localhost/control-plane/v1/import-export/import");
    expect(request.method).toBe("POST");
    expect(request.headers.get("authorization")).toBe("Bearer operator-token");
    expect(request.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
    const form = await request.formData();
    expect([...form.keys()]).toEqual(["file"]);
    const file = form.get("file") as File;
    expect(file.name).toBe("demo.zip");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    store.dispatch(api.util.resetApiState());
  });

  it("preserves a failed import's safe detail without inventing success or retrying", async () => {
    const { store, fetch } = setup({ detail: "not_yet_supported" }, 422);
    const result = await store.dispatch(
      api.endpoints.importBlueprint.initiate({
        provisioningUpload: { file: new File(["legacy"], "old.zip") },
      }),
    );
    expect(result).toEqual({ error: { status: 422, data: { detail: "not_yet_supported" } } });
    expect(fetch).toHaveBeenCalledTimes(1);
    store.dispatch(api.util.resetApiState());
  });

  it("does not refresh and replay an import that expires after partial effects", async () => {
    const detail =
      "provisioning identities failed: invalid or expired operator bearer; identities_created=2; correct the cause and replay";
    const { store, fetch } = setup({ detail }, 401);
    const result = await store.dispatch(
      api.endpoints.importBlueprint.initiate({
        provisioningUpload: { file: new File(["zip"], "demo.zip") },
      }),
    );
    expect(result).toEqual({ error: { status: 401, data: { detail } } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(KeyCloakService.ensureFreshToken).toHaveBeenCalledExactlyOnceWith(30);
    expect(KeyCloakService.CallLogout).not.toHaveBeenCalled();
    store.dispatch(api.util.resetApiState());
  });

  it("does not replay personal-space creation on 401", async () => {
    const { store, fetch } = setup(null);
    fetch.mockImplementationOnce(async () => new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    const result = await store.dispatch(
      api.endpoints.createPersonalSpace.initiate({ createPersonalSpace: { organization_id: "org" } }),
    );
    expect(result).toEqual({ error: { status: 401, data: { detail: "expired" } } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(KeyCloakService.ensureFreshToken).toHaveBeenCalledExactlyOnceWith(30);
    store.dispatch(api.util.resetApiState());
  });

  it("exposes no document metadata routes or provisional document mutations", () => {
    for (const operation of ["createDocument", "ingestDocument", "getDocument", "listDocuments"]) {
      expect(api.endpoints).not.toHaveProperty(operation);
    }
    expect(managerApi).not.toHaveProperty("useIngestDocumentMutation");
    expect(api.endpoints).toHaveProperty("entries");
  });

  it("retains the standard token retry for ordinary queries", async () => {
    const { store, fetch } = setup({ user_id: "u", username: "U", platform_roles: [] });
    fetch.mockImplementationOnce(async () => new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    const query = store.dispatch(api.endpoints.me.initiate());
    await query.unwrap();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(KeyCloakService.ensureFreshToken).toHaveBeenCalledWith(0);
    query.unsubscribe();
    store.dispatch(api.util.resetApiState());
  });

  it("reads manager authority and flat nullable spaces through generated query contracts", async () => {
    const me: MeApiResponse = { user_id: "alice", username: "Alice", platform_roles: ["platform_admin"] };
    const { store, fetch } = setup(me);
    const actor = store.dispatch(api.endpoints.me.initiate());
    expect(await actor.unwrap()).toEqual(me);
    expect(fetch.mock.calls[0][0].url).toBe("http://localhost/control-plane/v1/me");
    const spaces: MySpacesApiResponse = [
      {
        id: "org-id",
        kind: "organization",
        organization_id: "org",
        name: "Demo",
        parent_id: null,
        description: null,
        personal_owner: null,
        path: ["org-id"],
        roles: ["owner", "analyst"],
        has_process: false,
        selectable: true,
      },
    ];
    fetch.mockImplementationOnce(
      async () =>
        new Response(JSON.stringify(spaces), {
          headers: { "Content-Type": "application/json" },
        }),
    );
    const query = store.dispatch(api.endpoints.mySpaces.initiate());
    expect(await query.unwrap()).toEqual(spaces);
    expect(fetch.mock.calls[1][0].url).toBe("http://localhost/control-plane/v1/me/spaces");
    actor.unsubscribe();
    query.unsubscribe();
    store.dispatch(api.util.resetApiState());
  });
});

it("allows same-account token refresh and refuses a late response after account change", async () => {
  const { store, fetch } = setup({ user_id: "operator", username: "Operator", platform_roles: [] });
  vi.mocked(KeyCloakService.GetUserId).mockReturnValueOnce(null);
  const same = store.dispatch(api.endpoints.me.initiate(undefined, { forceRefetch: true }));
  expect((await same.unwrap()).user_id).toBe("operator");
  same.unsubscribe();
  expect(fetch).toHaveBeenCalledTimes(1);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  fetch.mockImplementationOnce(async () => {
    await held;
    return new Response(JSON.stringify({ user_id: "operator" }));
  });
  const late = store.dispatch(api.endpoints.me.initiate(undefined, { forceRefetch: true }));
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  vi.mocked(KeyCloakService.GetSessionIdentity).mockReturnValue("fixture/other");
  release();
  expect((await late).error).toEqual({ status: "CUSTOM_ERROR", error: "Account changed during request" });
  fetch.mockImplementationOnce(async () => new Response(JSON.stringify({ user_id: "other" })));
  late.unsubscribe();
  const otherQuery = store.dispatch(api.endpoints.me.initiate(undefined, { forceRefetch: true }));
  const other = await otherQuery.unwrap();
  otherQuery.unsubscribe();
  expect(other.user_id).toBe("other");
  expect(fetch).toHaveBeenCalledTimes(3);
  vi.mocked(KeyCloakService.GetSessionIdentity).mockReturnValue("fixture/operator");
  store.dispatch(api.util.resetApiState());
});

it("deletes a document through the generated route and refreshes directory and storage subscriptions", async () => {
  const { store, fetch } = setup({});
  const directory = store.dispatch(api.endpoints.entries.initiate({ id: "space", parentId: "folder" }));
  const storage = store.dispatch(api.endpoints.summary.initiate({ id: "space" }));
  await Promise.all([directory.unwrap(), storage.unwrap()]);
  fetch.mockClear();
  const receipt: import("./controlPlaneOpenApi").Receipt = {
    id: "receipt",
    actor_subject: "operator",
    organization_id: "org",
    target_id: "doc",
    target_kind: "document",
    status: "queued",
    requested_at: "2026-10-24T10:00:00Z",
    due_at: "2026-10-24T10:00:00Z",
    documents_deleted: 0,
    folders_deleted: 0,
    spaces_deleted: 0,
  };
  fetch.mockImplementationOnce(async () => new Response(JSON.stringify(receipt)));
  expect(await store.dispatch(api.endpoints.deleteDocument.initiate({ id: "doc" })).unwrap()).toEqual(receipt);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  expect(fetch.mock.calls.map(([request]) => [request.method, new URL(request.url).pathname])).toEqual(
    expect.arrayContaining([
      ["DELETE", "/control-plane/v1/documents/doc"],
      ["GET", "/control-plane/v1/spaces/space/entries"],
      ["GET", "/control-plane/v1/spaces/space/storage"],
    ]),
  );
  directory.unsubscribe();
  storage.unsubscribe();
  store.dispatch(api.util.resetApiState());
});

it("patches the edited organization into cached registry pages without refetching them", async () => {
  const space = (id: string, name: string) => ({ id, name }) as import("./controlPlaneOpenApi").Space;
  const { store, fetch } = setup({ items: [space("a", "Demo"), space("b", "Other")], next_cursor: null });
  const registry = store.dispatch(api.endpoints.organizationRegistry.initiate({}));
  await registry.unwrap();
  fetch.mockClear();
  const detail = { organization: space("a", "Renamed"), owners: [], admins: [] };
  fetch.mockImplementationOnce(async () => new Response(JSON.stringify(detail)));
  await store
    .dispatch(api.endpoints.updateOrganization.initiate({ id: "a", updateOrganization: { name: "Renamed" } }))
    .unwrap();
  await vi.waitFor(() =>
    expect(
      api.endpoints.organizationRegistry
        .select({})(store.getState())
        .data?.items.map((o) => o.name),
    ).toEqual(["Renamed", "Other"]),
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  registry.unsubscribe();
  store.dispatch(api.util.resetApiState());
});

it("does not refresh and replay a deletion after an uncertain unauthorized response", async () => {
  const { store, fetch } = setup({ detail: "expired" }, 401);
  const result = await store.dispatch(api.endpoints.deleteSpace.initiate({ id: "org" }));
  expect(result).toEqual({ error: { status: 401, data: { detail: "expired" } } });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(KeyCloakService.ensureFreshToken).toHaveBeenCalledExactlyOnceWith(30);
  store.dispatch(api.util.resetApiState());
});

it("refreshes the registry pages and organization choices after accepted deletion", async () => {
  const { store, fetch } = setup({});
  let deleted = false;
  const reads: string[] = [];
  fetch.mockImplementation(async (request: Request) => {
    if (request.method === "DELETE") {
      expect(new URL(request.url).pathname).toBe("/control-plane/v1/spaces/org");
      expect(new URL(request.url).search).toBe("");
      deleted = true;
      return new Response(JSON.stringify({ status: "queued" }), { status: 202 });
    }
    reads.push(request.url);
    const items = deleted ? [] : [{ id: "org", name: "Demo", space_id: "org", kind: "organization" }];
    return new Response(JSON.stringify(request.url.endsWith("/me/spaces") ? items : { items, next_cursor: null }));
  });
  const subscriptions = [
    store.dispatch(api.endpoints.organizationRegistry.initiate({})),
    store.dispatch(api.endpoints.organizationRegistry.initiate({ after: "cursor" })),
    store.dispatch(api.endpoints.mySpaces.initiate()),
    store.dispatch(api.endpoints.marketplaces.initiate({})),
  ];
  await Promise.all(subscriptions.map((subscription) => subscription.unwrap()));
  const initialReads = [...reads];
  reads.length = 0;
  await store.dispatch(api.endpoints.deleteSpace.initiate({ id: "org" })).unwrap();
  await vi.waitFor(() => {
    expect(reads.sort()).toEqual(initialReads.sort());
    expect(api.endpoints.organizationRegistry.select({})(store.getState()).data?.items).toEqual([]);
    expect(api.endpoints.organizationRegistry.select({ after: "cursor" })(store.getState()).data?.items).toEqual([]);
    expect(api.endpoints.mySpaces.select()(store.getState()).data).toEqual([]);
    expect(api.endpoints.marketplaces.select({})(store.getState()).data?.items).toEqual([]);
  });
  subscriptions.forEach((subscription) => subscription.unsubscribe());
  store.dispatch(api.util.resetApiState());
});

describe("Weaver prompt catalog", () => {
  const page = (ids: string[], next_cursor: string | null = null) => ({
    items: ids.map((id) => promptSummaryFixture({ prompt_id: id, logical_name: id })),
    next_cursor,
  });
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("publishes all pages together, including later prompts, and deduplicates repeated identities", async () => {
    const { store, fetch } = setup(page(["a"], "a"));
    let finish!: (value: Response) => void;
    fetch.mockResolvedValueOnce(response(page(["a"], "a"))).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const query = store.dispatch(api.endpoints.listPrompts.initiate({ spaceId: "team" }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(api.endpoints.listPrompts.select({ spaceId: "team" })(store.getState()).data).toBeUndefined();
    expect(new URL(fetch.mock.calls[1][0].url).searchParams.get("after")).toBe("a");
    finish(response(page(["a", "z"])));
    expect((await query.unwrap()).items.map((p) => p.prompt_id)).toEqual(["a", "z"]);
    store.dispatch(api.util.resetApiState());
  });

  it("traverses the generated agent pages before exposing the catalog", async () => {
    const first = { items: [{ ...INSTANCE, agent_instance_id: "a", logical_name: "first" }], next_cursor: "first" };
    const last = { items: [{ ...INSTANCE, agent_instance_id: "z", logical_name: "last" }], next_cursor: null };
    const { store, fetch } = setup(first);
    fetch.mockResolvedValueOnce(response(first)).mockResolvedValueOnce(response(last));
    const result = await store.dispatch(api.endpoints.listAgentInstances.initiate({ spaceId: "team" })).unwrap();
    expect(new URL(fetch.mock.calls[1][0].url).searchParams.get("after")).toBe("first");
    expect(result.items.map((instance) => instance.agent_instance_id)).toEqual(["a", "z"]);
    store.dispatch(api.util.resetApiState());
  });

  it("loads all category pages and sorts names only after the complete traversal", async () => {
    const first = { items: [{ id: "a", space_id: "team", name: "Zulu" }], next_cursor: "a" };
    const last = { items: [{ id: "b", space_id: "team", name: "Alpha" }], next_cursor: null };
    const { store, fetch } = setup(first);
    fetch.mockResolvedValueOnce(response(first)).mockResolvedValueOnce(response(last));
    const result = await store.dispatch(api.endpoints.listPromptCategories.initiate({ spaceId: "team" })).unwrap();
    expect(new URL(fetch.mock.calls[1][0].url).searchParams.get("after")).toBe("a");
    expect(result.items.map((c) => c.name)).toEqual(["Alpha", "Zulu"]);
    store.dispatch(api.util.resetApiState());
  });

  it.each(["http", "same", "backwards", "bound"])(
    "fails explicitly without publishing a partial catalog: %s",
    async (failure) => {
      const { store, fetch } = setup(page(["a"], "b"));
      if (failure === "bound") {
        let n = 0;
        fetch.mockImplementation(async () => response(page([`p${n}`], String(++n).padStart(5, "0"))));
      } else {
        fetch.mockResolvedValueOnce(response(page(["a"], "b")));
        fetch.mockResolvedValueOnce(
          failure === "http"
            ? response({ detail: "unavailable" }, 503)
            : response(page(["c"], failure === "same" ? "b" : "a")),
        );
      }
      const result = await store.dispatch(api.endpoints.listPrompts.initiate({ spaceId: "team" }));
      expect(result.data).toBeUndefined();
      expect(result.error).toMatchObject(
        failure === "http" ? { status: 503 } : { status: "CUSTOM_ERROR", error: "resource_catalog_incomplete" },
      );
      expect(fetch.mock.calls.length).toBeLessThanOrEqual(128);
      store.dispatch(api.util.resetApiState());
    },
  );

  it("shares in-flight work and lets the remaining subscriber finish", async () => {
    const { store, fetch } = setup(page(["a"]));
    let finish!: (value: Response) => void;
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const first = store.dispatch(api.endpoints.listPrompts.initiate({ spaceId: "team" }));
    const second = store.dispatch(api.endpoints.listPrompts.initiate({ spaceId: "team" }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    first.unsubscribe();
    expect(fetch.mock.calls[0][0].signal.aborted).toBe(false);
    finish(response(page(["a"], "a")));
    expect((await second.unwrap()).items.map((p) => p.prompt_id)).toEqual(["a"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    second.unsubscribe();
    store.dispatch(api.util.resetApiState());
  });

  it("aborts remaining work when its last subscriber leaves", async () => {
    const { store, fetch } = setup(page([]));
    fetch.mockImplementationOnce(
      (request) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
            once: true,
          });
        }),
    );
    const query = store.dispatch(api.endpoints.listPrompts.initiate({ spaceId: "team" }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    query.unsubscribe();
    await vi.waitFor(() => expect(fetch.mock.calls[0][0].signal.aborted).toBe(true));
    expect((await query).data).toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
    store.dispatch(api.util.resetApiState());
  });

  it.each(["space", "account"])("isolates a late catalog after changing %s", async (change) => {
    const { store, fetch } = setup(page(["new"]));
    let finish!: (value: Response) => void;
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const old = store.dispatch(api.endpoints.listPrompts.initiate({ spaceId: "team" }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    if (change === "account") vi.mocked(KeyCloakService.GetSessionIdentity).mockReturnValue("fixture/new-account");
    const args = { spaceId: change === "space" ? "other-team" : "team" };
    const current = store.dispatch(api.endpoints.listPrompts.initiate(args));
    expect((await current.unwrap()).items.map((p) => p.prompt_id)).toEqual(["new"]);
    finish(response(page(["old"])));
    await old;
    expect(
      api.endpoints.listPrompts
        .select(args)(store.getState())
        .data?.items.map((p) => p.prompt_id),
    ).toEqual(["new"]);
    vi.mocked(KeyCloakService.GetSessionIdentity).mockReturnValue("fixture/operator");
    store.dispatch(api.util.resetApiState());
  });

  it.each(["create", "update", "delete", "favorite", "unfavorite", "failed"])(
    "invalidates only the affected space and prompt after %s",
    async (mutation) => {
      const { store, fetch } = setup(page(["a"]));
      fetch.mockImplementation(async (request) =>
        response(
          new URL(request.url).pathname.endsWith("/prompts")
            ? page(["a"])
            : promptFixture({ prompt_id: request.url.split("/").pop() }),
        ),
      );
      await Promise.all([
        store.dispatch(api.endpoints.listPrompts.initiate({ spaceId: "team" })).unwrap(),
        store.dispatch(api.endpoints.listPrompts.initiate({ spaceId: "other" })).unwrap(),
        ...["a", "b"].map((promptId) =>
          store.dispatch(api.endpoints.getPrompt.initiate({ spaceId: "team", promptId })).unwrap(),
        ),
      ]);
      fetch.mockClear();
      fetch.mockImplementation(async (request) => {
        if (mutation === "failed" && request.method !== "GET")
          return response({ code: "prompt_name_conflict", detail: "taken" }, 409);
        if (request.method === "DELETE") return new Response(null, { status: 204 });
        return response(
          request.method === "GET" && new URL(request.url).pathname.endsWith("/prompts")
            ? page(["a"])
            : promptFixture(),
        );
      });
      const args = { spaceId: "team", promptId: "a" };
      if (mutation === "create")
        await store.dispatch(
          api.endpoints.createPrompt.initiate({
            spaceId: "team",
            createPromptRequest: { logical_name: "new", display_name: "New", text: "body" },
          }),
        );
      else if (mutation === "favorite") await store.dispatch(api.endpoints.addPromptFavorite.initiate(args));
      else if (mutation === "unfavorite") await store.dispatch(api.endpoints.removePromptFavorite.initiate(args));
      else if (mutation === "delete") await store.dispatch(api.endpoints.deletePrompt.initiate(args));
      else
        await store.dispatch(api.endpoints.updatePrompt.initiate({ ...args, updatePromptRequest: { text: "edited" } }));
      const running = store.dispatch(api.util.getRunningQueriesThunk());
      await Promise.all(running);
      const urls = fetch.mock.calls.filter(([r]) => r.method === "GET").map(([r]) => new URL(r.url).pathname);
      expect(urls.sort()).toEqual(
        mutation === "failed"
          ? []
          : mutation === "create"
            ? ["/control-plane/v1/spaces/team/prompts"]
            : ["/control-plane/v1/spaces/team/prompts", "/control-plane/v1/spaces/team/prompts/a"],
      );
      store.dispatch(api.util.resetApiState());
    },
  );

  it.each(["none", "http", "refresh"])(
    "enforces the total deadline including an unauthorized retry: %s",
    async (retry) => {
      vi.useFakeTimers();
      const { store, fetch } = setup(page([]));
      let finishRefresh: ((value: boolean) => void) | undefined;
      if (retry === "refresh")
        vi.mocked(KeyCloakService.ensureFreshToken).mockImplementation((minValidity) =>
          minValidity === 0
            ? new Promise((resolve) => {
                finishRefresh = resolve;
              })
            : Promise.resolve(true),
        );
      let n = 0;
      fetch.mockImplementation(
        (request) =>
          new Promise((resolve, reject) => {
            const attempt = ++n;
            const timer = setTimeout(
              () =>
                resolve(
                  response(
                    attempt <= 4
                      ? page([`p${attempt}`], String(attempt))
                      : retry !== "none" && attempt === 5
                        ? { detail: "expired" }
                        : page(["last"]),
                    retry !== "none" && attempt === 5 ? 401 : 200,
                  ),
                ),
              attempt <= 4 ? 14_000 : retry !== "none" ? 3_000 : 5_000,
            );
            request.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(request.signal.reason);
              },
              { once: true },
            );
          }),
      );
      try {
        const query = store.dispatch(api.endpoints.listPrompts.initiate({ spaceId: "team" }));
        await vi.advanceTimersByTimeAsync(60_001);
        const result = api.endpoints.listPrompts.select({ spaceId: "team" })(store.getState());
        expect(result.status).toBe("rejected");
        expect(result.error).toMatchObject({ status: "TIMEOUT_ERROR" });
        expect(result.data).toBeUndefined();
        await query;
        expect(fetch.mock.calls.slice(-1)[0]?.[0].signal.aborted).toBe(true);
      } finally {
        finishRefresh?.(true);
        vi.mocked(KeyCloakService.ensureFreshToken).mockResolvedValue(true);
        store.dispatch(api.util.resetApiState());
        vi.useRealTimers();
      }
    },
  );
});

it.each([false, true])(
  "resolves a slash beyond page one only from a complete HTTP catalog (page failure: %s)",
  async (failed) => {
    const { store, fetch } = setup(null);
    fetch.mockImplementation(async (request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/me/spaces")) return new Response("[]");
      const body = url.pathname.endsWith("/prompts/z")
        ? promptFixture({ space_id: "team", prompt_id: "z", logical_name: "z", text: "  Full text beyond page one\n" })
        : {
            items: [
              promptSummaryFixture({
                space_id: "team",
                prompt_id: url.searchParams.has("after") ? "z" : "a",
                logical_name: url.searchParams.has("after") ? "z" : "a",
              }),
            ],
            next_cursor: url.searchParams.has("after") ? null : "a",
          };
      return new Response(JSON.stringify(body), { status: failed && url.searchParams.has("after") ? 503 : 200 });
    });
    const onRunCommand = vi.fn();
    const onSend = vi.fn();
    const onResolveError = vi.fn();
    const setInput = vi.fn();
    let submit!: () => void;
    function Composer() {
      submit = useComposerCommands({
        teamId: "team",
        skillsEnabled: false,
        input: "/z notes",
        setInput,
        onRunCommand,
        onSend,
        onResolveError,
      }).submit;
      return null;
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(createElement(Provider, { store, children: createElement(Composer) })));
      await act(async () => {
        await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
      });
      await act(async () => submit());
      await act(async () => {
        await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
      });
      if (failed) {
        expect(onRunCommand).not.toHaveBeenCalled();
        expect(onResolveError).toHaveBeenCalledExactlyOnceWith("unreadable", "z");
        expect(fetch.mock.calls.some(([request]) => request.url.endsWith("/prompts/z"))).toBe(false);
      } else {
        expect(onRunCommand).toHaveBeenCalledWith(
          expect.objectContaining({
            text: "  Full text beyond page one\n\n\nnotes",
            command: expect.objectContaining({ prompt_id: "z" }),
          }),
        );
        expect(onResolveError).not.toHaveBeenCalled();
      }
      expect(onSend).not.toHaveBeenCalled();
      expect(setInput).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
      store.dispatch(api.util.resetApiState());
    }
  },
);

it("keeps MCP caches separate and refreshes dependent catalogs after publication", async () => {
  const { store, fetch } = setup([]);
  await Promise.all([
    store.dispatch(api.endpoints.mcpConnections.initiate({ spaceId: "org-a" })),
    store.dispatch(api.endpoints.mcpConnections.initiate({ spaceId: "org-b" })),
    store.dispatch(api.endpoints.organizationAgents.initiate({ organizationId: "org-a" })),
    store.dispatch(api.endpoints.organizationAgents.initiate({ organizationId: "org-b" })),
    store.dispatch(api.endpoints.organizationCapabilities.initiate({ organizationId: "org-a" })),
    store.dispatch(api.endpoints.spaceAgentTemplates.initiate({ spaceId: "team-a" })),
    store.dispatch(api.endpoints.spaceCapabilityPolicies.initiate({ spaceId: "team-a" })),
  ]);
  fetch.mockClear();
  await store.dispatch(
    api.endpoints.publishMcpConnection.initiate({
      spaceId: "org-a",
      id: "connection-a",
      mcpPublication: { expected_revision: 1, expected_checked_at: "2026-11-11T10:00:00Z" },
    }),
  );
  await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
  const paths = fetch.mock.calls.map(([request]) => new URL(request.url).pathname);
  expect(paths).toEqual(
    expect.arrayContaining([
      "/control-plane/v1/spaces/org-a/mcp-connections/connection-a/publish",
      "/control-plane/v1/spaces/org-a/mcp-connections",
      "/control-plane/v1/organizations/org-a/agents",
      "/control-plane/v1/organizations/org-a/capabilities",
      "/control-plane/v1/spaces/team-a/agent-templates",
      "/control-plane/v1/spaces/team-a/capability-policies",
    ]),
  );
  expect(paths.some((path) => path.includes("org-b"))).toBe(false);
  expect(api.endpoints.mcpConnections.select({ spaceId: "org-b" })(store.getState()).data).toEqual([]);
  store.dispatch(api.util.resetApiState());
});

it("caches analytics by session and period, refreshes explicitly and isolates late responses", async () => {
  const { sessionQueryArgs } = await import("./controlPlaneApi");
  const { personalQueries } = await import("../../rework/components/pages/TeamUsagePage/personalUsage");
  const reply = { calculation: "exact", collection_completeness: "unknown", results: {} };
  const { store, fetch } = setup(reply);
  const period = { since: "2026-01-01T00:00:00Z", until: "2026-01-03T00:00:00Z" };
  const args = sessionQueryArgs({ analyticsRequest: { queries: personalQueries(period, "Acme", false) } });
  const first = store.dispatch(api.endpoints.queryAnalytics.initiate(args));
  await first.unwrap();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0].method).toBe("POST");
  expect(fetch.mock.calls[0][0].url).toBe("http://localhost/control-plane/v1/analytics/query");
  expect(await fetch.mock.calls[0][0].clone().json()).toEqual(args.analyticsRequest);
  const same = store.dispatch(
    api.endpoints.queryAnalytics.initiate(
      sessionQueryArgs({ analyticsRequest: { queries: personalQueries(period, "Acme", false) } }),
    ),
  );
  await same.unwrap();
  expect(fetch).toHaveBeenCalledTimes(1);
  await first.refetch().unwrap();
  expect(fetch).toHaveBeenCalledTimes(2);
  let release!: () => void;
  fetch.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return new Response(JSON.stringify(reply));
  });
  const laterArgs = sessionQueryArgs({
    analyticsRequest: { queries: personalQueries({ ...period, until: "2026-01-04T00:00:00Z" }, "Acme", false) },
  });
  const pending = store.dispatch(api.endpoints.queryAnalytics.initiate(laterArgs));
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  expect(api.endpoints.queryAnalytics.select(laterArgs)(store.getState()).data).toBeUndefined();
  vi.mocked(KeyCloakService.GetSessionIdentity).mockReturnValue("fixture/bob");
  const bobArgs = sessionQueryArgs({ analyticsRequest: args.analyticsRequest });
  expect(api.endpoints.queryAnalytics.select(bobArgs)(store.getState()).data).toBeUndefined();
  const bob = store.dispatch(api.endpoints.queryAnalytics.initiate(bobArgs));
  await bob.unwrap();
  expect(fetch).toHaveBeenCalledTimes(4);
  release();
  expect((await pending).error).toEqual({ status: "CUSTOM_ERROR", error: "Account changed during request" });
  expect(api.endpoints.queryAnalytics.select(bobArgs)(store.getState()).data).toEqual(reply);
  [first, same, pending, bob].forEach((read) => read.unsubscribe());
  vi.mocked(KeyCloakService.GetSessionIdentity).mockReturnValue("fixture/operator");
  store.dispatch(api.util.resetApiState());
});

it("keeps Globex currentData after a late Acme reply for the same user", async () => {
  const { sessionQueryArgs } = await import("./controlPlaneApi");
  const { personalQueries } = await import("../../rework/components/pages/TeamUsagePage/personalUsage");
  const { useQueryAnalyticsQuery } = await import("./controlPlaneOpenApi");
  const { store, fetch } = setup({});
  const period = { since: "2026-01-01T00:00:00Z", until: "2026-01-03T00:00:00Z" };
  let release!: () => void;
  fetch.mockImplementation(async (request: Request) => {
    const body = await request.clone().json();
    const org = body.queries[0].scope.organization_id;
    if (org === "Acme")
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return new Response(
      JSON.stringify({
        calculation: "exact",
        collection_completeness: "unknown",
        results: {
          total: {
            ...period,
            timezone: "UTC",
            measures: [],
            truncated: false,
            rows: [{ dimensions: { kind: "total" }, values: { "usage.total_tokens": org === "Acme" ? "130" : "330" } }],
          },
        },
      }),
    );
  });
  function Probe({ organizationId }: { organizationId: string }) {
    const query = useQueryAnalyticsQuery(
      sessionQueryArgs({ analyticsRequest: { queries: personalQueries(period, organizationId, false) } }),
    );
    return createElement("p", null, query.currentData?.results.total.rows[0].values["usage.total_tokens"] ?? "pending");
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (organizationId: string) =>
    root.render(createElement(Provider, { store, children: createElement(Probe, { organizationId }) }));
  await act(async () => {
    render("Acme");
  });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(container.textContent).toBe("pending");
  await act(async () => {
    render("Globex");
  });
  await act(async () => {
    await vi.waitFor(() => expect(container.textContent).toBe("330"));
  });
  await act(async () => {
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  expect(container.textContent).toBe("330");
  await act(async () => {
    render("Globex");
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
  store.dispatch(api.util.resetApiState());
});

it("shares the authenticated access stream across consumers and rechecks spaces on a hint", async () => {
  const { store, fetch } = setup([]);
  const spaces = store.dispatch(api.endpoints.mySpaces.initiate());
  await spaces.unwrap();
  fetch.mockClear();
  fetch.mockImplementationOnce(
    async () => new Response("data: true\n\n", { headers: { "content-type": "text/event-stream" } }),
  );
  const first = store.dispatch(api.endpoints.accessEvents.initiate());
  const second = store.dispatch(api.endpoints.accessEvents.initiate());
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(fetch.mock.calls[0][0]).toBe("/control-plane/v1/me/access-events");
  expect(fetch.mock.calls[1][0].url).toBe("http://localhost/control-plane/v1/me/spaces");
  first.unsubscribe();
  second.unsubscribe();
  store.dispatch(api.util.resetApiState());
});

it("refreshes only affected rosters for a colleague and rechecks memberships for self or a refusal", async () => {
  const { store, fetch } = setup([]);
  const spaces = store.dispatch(api.endpoints.mySpaces.initiate());
  const members = store.dispatch(api.endpoints.spaceMembers.initiate({ id: "team" }));
  const other = store.dispatch(api.endpoints.spaceMembers.initiate({ id: "other" }));
  await Promise.all([spaces.unwrap(), members.unwrap(), other.unwrap()]);
  const paths = () =>
    fetch.mock.calls.map(([request]) => new URL(request.url).pathname.replace("/control-plane/v1", ""));
  fetch.mockClear();
  const first = { id: "team", user: "colleague", role: "editor" as const, deferRoster: true };
  await store.dispatch(api.endpoints.grant.initiate(first)).unwrap();
  expect(paths()).toHaveLength(1);
  expect(fetch.mock.calls[0][0].url).not.toContain("deferRoster");
  await store.dispatch(api.endpoints.grant.initiate({ id: "team", user: "colleague", role: "analyst" })).unwrap();
  await vi.waitFor(() => expect(paths().slice(2)).toEqual(["/spaces/team/members"]));
  fetch.mockClear();
  await store.dispatch(api.endpoints.revoke.initiate({ id: "team", user: "operator", role: "editor" })).unwrap();
  await vi.waitFor(() => expect(paths()).toContain("/me/spaces"));
  fetch.mockClear();
  fetch.mockImplementationOnce(async () => new Response("{}", { status: 403 }));
  await store.dispatch(api.endpoints.grant.initiate({ id: "team", user: "colleague", role: "analyst" }));
  await vi.waitFor(() => expect(paths()).toContain("/me/spaces"));
  store.dispatch(api.util.resetApiState());
});

it("saves team purpose through Weaver and refreshes subscribed memberships", async () => {
  const { store, fetch } = setup([]);
  const context = store.dispatch(api.endpoints.mySpaces.initiate());
  await context.unwrap();
  fetch.mockClear();
  const team = { id: "team", description: "Research into safer AI systems." };
  fetch.mockImplementation(async (request) => new Response(JSON.stringify(request.method === "PATCH" ? team : [team])));
  await store
    .dispatch(
      api.endpoints.updateTeamParameters.initiate({ id: "team", teamParameters: { description: team.description } }),
    )
    .unwrap();
  await vi.waitFor(() => expect(api.endpoints.mySpaces.select()(store.getState()).data).toEqual([team]));
  expect(fetch.mock.calls.map(([request]) => [request.method, new URL(request.url).pathname])).toEqual([
    ["PATCH", "/control-plane/v1/spaces/team"],
    ["GET", "/control-plane/v1/me/spaces"],
  ]);
  expect(await fetch.mock.calls[0][0].clone().json()).toEqual({ description: team.description });
  context.unsubscribe();
  store.dispatch(api.util.resetApiState());
});

it("sends team avatars as authenticated multipart and removal as one request", async () => {
  const { store, fetch } = setup(null);
  fetch.mockImplementation(async () => new Response(null, { status: 204 }));
  await store
    .dispatch(
      api.endpoints.putTeamAvatar.initiate({
        id: "team",
        fileUpload: { file: new File(["image"], "avatar.png", { type: "image/png" }) },
      }),
    )
    .unwrap();
  const upload = fetch.mock.calls[0][0];
  expect(upload.url).toBe("http://localhost/control-plane/v1/spaces/team/avatar");
  expect(upload.headers.get("authorization")).toBe("Bearer operator-token");
  expect([...(await upload.formData()).keys()]).toEqual(["file"]);
  await store.dispatch(api.endpoints.removeSpaceMember.initiate({ id: "team", user: "member" })).unwrap();
  expect(fetch.mock.calls[1][0].url).toBe("http://localhost/control-plane/v1/spaces/team/members/member");
  expect(fetch.mock.calls[1][0].method).toBe("DELETE");
  store.dispatch(api.util.resetApiState());
});

it("never replays team link creation after an uncertain unauthorized response", async () => {
  const { store, fetch } = setup({ detail: "expired" }, 401);
  await store.dispatch(api.endpoints.createTeamJoinLink.initiate({ id: "team" }));
  expect(fetch).toHaveBeenCalledTimes(1);
  store.dispatch(api.util.resetApiState());
});

it.each(["organization", "space"] as const)(
  "refreshes an open application catalog after %s authorization changes",
  async (scope) => {
    const { store, fetch } = setup([]);
    await store.dispatch(api.endpoints.spaceApplications.initiate({ spaceId: "team-a" })).unwrap();
    const catalogUrl = "http://localhost/control-plane/v1/spaces/team-a/applications";
    expect(fetch.mock.calls[0][0].url).toBe(catalogUrl);
    if (scope === "organization") {
      await store
        .dispatch(
          api.endpoints.replaceResourceActivation.initiate({
            organizationId: "org",
            replaceResourceActivation: {
              target: { kind: "capability", source_id: "$applications", resource_id: "application:uuid" },
              expected_revision: 1,
              enabled: false,
              team_scope: "selected",
              team_ids: [],
              personal_enabled: false,
            },
          }),
        )
        .unwrap();
    } else {
      await store
        .dispatch(
          api.endpoints.replaceSpaceCapabilityPolicy.initiate({
            spaceId: "team-a",
            sourceId: "$applications",
            replaceSpaceCapabilityPolicy: { expected_revision: 2, restricted: true, permitted_ids: [] },
          }),
        )
        .unwrap();
    }
    await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
    expect(fetch.mock.calls.filter(([request]) => request.url === catalogUrl)).toHaveLength(2);
    store.dispatch(api.util.resetApiState());
  },
);

it.each(["policy", "refresh", "failed refresh"])("refreshes agent choices and readiness after %s", async (change) => {
  const { store, fetch } = setup([]);
  fetch.mockImplementation(
    async (request: Request) =>
      new Response(
        JSON.stringify(
          request.url.endsWith("/agent-templates")
            ? []
            : request.url.endsWith("/agent-instances/agent")
              ? INSTANCE
              : { items: [], next_cursor: null },
        ),
        {
          status: request.method === "POST" && change === "failed refresh" ? 503 : 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
  );
  await Promise.all([
    store.dispatch(api.endpoints.spaceAgentTemplates.initiate({ spaceId: "team" })).unwrap(),
    store.dispatch(api.endpoints.getAgentInstance.initiate({ spaceId: "team", agentInstanceId: "agent" })).unwrap(),
    store.dispatch(api.endpoints.listAgentInstances.initiate({ spaceId: "team" })).unwrap(),
    store.dispatch(api.endpoints.organizationHome.initiate({ organizationId: "org" })).unwrap(),
  ]);
  const readUrls = fetch.mock.calls.map(([request]) => request.url);
  if (change === "policy") {
    await store
      .dispatch(
        api.endpoints.replaceResourceActivation.initiate({
          organizationId: "org",
          replaceResourceActivation: {
            target: { kind: "capability", source_id: "pod", resource_id: "documents" },
            expected_revision: 1,
            enabled: true,
            team_scope: "all",
            team_ids: [],
            personal_enabled: false,
          },
        }),
      )
      .unwrap();
  } else {
    await store.dispatch(
      api.endpoints.refreshOrganizationCapabilities.initiate({ organizationId: "org", sourceId: "pod" }),
    );
  }
  await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
  for (const url of readUrls) expect(fetch.mock.calls.filter(([request]) => request.url === url)).toHaveLength(2);
  store.dispatch(api.util.resetApiState());
});

it("routes personal MCP OAuth through Control Plane and refreshes the account state on disconnect", async () => {
  const { store, fetch } = setup([]);
  await store.dispatch(api.endpoints.listMcpOauthConnections.initiate({ spaceId: "org-a" }));
  const first = fetch.mock.calls[0][0];
  expect(new URL(first.url).pathname).toBe("/control-plane/v1/spaces/org-a/mcp-oauth/connections");
  expect(new URL(first.url).search).toBe("");
  await store.dispatch(
    api.endpoints.startMcpOauthConnection.initiate({
      spaceId: "org-a",
      connectionId: "connection-a",
      agentInstanceId: "agent-a",
      mcpOAuthStart: { return_path: "/team/a/chat#mcp-oauth-complete" },
    }),
  );
  const start = fetch.mock.calls.find(([request]) => request.method === "POST")![0];
  expect(new URL(start.url).pathname).toBe("/control-plane/v1/spaces/org-a/mcp-oauth/connections/connection-a");
  expect(new URL(start.url).searchParams.get("agent_instance_id")).toBe("agent-a");
  expect(await start.json()).toEqual({ return_path: "/team/a/chat#mcp-oauth-complete" });
  await store.dispatch(
    api.endpoints.disconnectMcpOauthConnection.initiate({ spaceId: "org-a", connectionId: "connection-a" }),
  );
  await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
  expect(fetch.mock.calls.filter(([request]) => request.method === "GET")).toHaveLength(2);
  const disconnect = new URL(fetch.mock.calls.find(([request]) => request.method === "DELETE")![0].url);
  expect(disconnect.pathname).toBe("/control-plane/v1/spaces/org-a/mcp-oauth/connections/connection-a");
  expect(disconnect.search).toBe("");
  store.dispatch(api.util.resetApiState());
});

it.each([
  ["document.copy", "/control-plane/v1/spaces/team/document-uploads"],
  ["folder.delete", "/control-plane/v1/spaces/team/knowledge-bases"],
])("refreshes what the person's own %s refreshes once its card is accepted", async (kind, refetched) => {
  const { store, fetch } = setup([]);
  await store.dispatch(api.endpoints.receipts.initiate({ id: "team" })).unwrap();
  await store.dispatch(api.endpoints.spaceKnowledgeBases.initiate({ spaceId: "team" })).unwrap();
  fetch.mockClear();
  fetch.mockImplementation(
    async (request) =>
      new Response(JSON.stringify(request.method === "POST" ? { id: "a", kind } : []), { status: 200 }),
  );
  await store.dispatch(api.endpoints.acceptAgentAction.initiate({ id: "a" })).unwrap();
  await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
  const refetches = fetch.mock.calls.filter(([request]) => request.method === "GET");
  expect(refetches.map(([request]) => new URL(request.url).pathname)).toEqual([refetched]);
  store.dispatch(api.util.resetApiState());
});

it.each(["operator", "other-owner"])(
  "refreshes the team directory and memberships after creation for %s",
  async (owner) => {
    const { store, fetch } = setup([]);
    const team: Space = {
      id: "new-team",
      kind: "team",
      name: "New team",
      parent_id: "org-a",
      path: ["org-a", "new-team"],
      description: "Automate the drafting of our reports.",
      personal_owner: null,
    };
    const ownTeam = owner === "operator";
    const memberships: MySpacesApiResponse = [
      { ...team, organization_id: "org-a", roles: ["member", "owner"], has_process: false, selectable: true },
    ];
    const directory: TeamDirectoryPage = {
      items: [
        {
          id: team.id,
          name: team.name,
          description: team.description,
          is_member: ownTeam,
          can_join: false,
          joining_mode: "invite_only",
          visibility: "visible",
          member_count: 1,
          owner_count: 1,
          owners: [{ id: owner, display_name: owner }],
        },
      ],
      total: 1,
    };
    let created = false;
    const teamsPath = "/control-plane/v1/organizations/org-a/teams";
    const spacesPath = "/control-plane/v1/me/spaces";
    fetch.mockImplementation(async (request: Request) => {
      const path = new URL(request.url).pathname;
      let body: unknown;
      if (path === "/control-plane/v1/spaces" && request.method === "POST") {
        created = true;
        body = team;
      } else if (path === teamsPath) {
        body = created ? directory : { items: [], total: 0 };
      } else {
        body = created && ownTeam ? memberships : [];
      }
      return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    });
    const teams = store.dispatch(api.endpoints.organizationTeams.initiate({ organizationId: "org-a" }));
    const spaces = store.dispatch(api.endpoints.mySpaces.initiate());
    const callsTo = (path: string) =>
      fetch.mock.calls.filter(([request]) => new URL(request.url).pathname === path).length;
    try {
      await Promise.all([teams.unwrap(), spaces.unwrap()]);
      const createSpace = {
        kind: "team" as const,
        parent_id: "org-a",
        name: team.name,
        description: team.description,
        members: [{ user: owner, roles: ["owner" as const] }],
      };
      await store.dispatch(api.endpoints.createSpace.initiate({ createSpace })).unwrap();
      await vi.waitFor(() => {
        expect(callsTo(teamsPath)).toBe(2);
        expect(callsTo(spacesPath)).toBe(2);
        expect(api.endpoints.organizationTeams.select({ organizationId: "org-a" })(store.getState()).data).toEqual(
          directory,
        );
        // A creator choosing someone else must not acquire implicit membership from the cache refresh.
        expect(api.endpoints.mySpaces.select()(store.getState()).data).toEqual(ownTeam ? memberships : []);
      });
      const request = fetch.mock.calls.find(([request]) => request.method === "POST")![0];
      expect(await request.json()).toEqual(createSpace);
      expect(callsTo("/control-plane/v1/teams")).toBe(0);
    } finally {
      teams.unsubscribe();
      spaces.unsubscribe();
      store.dispatch(api.util.resetApiState());
    }
  },
);

it("loads the complete activation catalog and isolates organization caches", async () => {
  const activation = (id: string) => ({
    target: { kind: "model", source_id: "catalog", resource_id: id },
    revision: 1,
    enabled: true,
    team_scope: "selected",
    team_ids: [],
    personal_enabled: false,
    personal_supported: true,
  });
  const { store, fetch } = setup({ items: [], next_cursor: null });
  fetch.mockImplementation(async (request: Request) => {
    const url = new URL(request.url);
    const first = !url.searchParams.has("after");
    const other = url.pathname.includes("/other/");
    return new Response(
      JSON.stringify({
        items: [activation(other ? "other" : first ? "a" : "b")],
        next_cursor: !other && first ? "a" : null,
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  });
  const result = await store
    .dispatch(api.endpoints.listResourceActivations.initiate({ organizationId: "org" }))
    .unwrap();
  expect(result.items.map((item) => item.target.resource_id)).toEqual(["a", "b"]);
  expect(new URL(fetch.mock.calls[1][0].url).searchParams.get("after")).toBe("a");
  const other = await store
    .dispatch(api.endpoints.listResourceActivations.initiate({ organizationId: "other" }))
    .unwrap();
  expect(other.items.map((item) => item.target.resource_id)).toEqual(["other"]);
  store.dispatch(api.util.resetApiState());
});

it("loads the maximum organization activation catalog across 123 pages", async () => {
  const decisions = ["capability", "model", "agent"].flatMap((kind) =>
    Array.from({ length: 4096 }, (_, index) => ({
      target: { kind, source_id: "source", resource_id: String(index) },
      revision: 1,
      enabled: false,
      team_scope: "selected",
      team_ids: [],
      personal_enabled: false,
      personal_supported: true,
    })),
  );
  const { store, fetch } = setup({ items: [], next_cursor: null });
  fetch.mockImplementation(async (request: Request) => {
    const offset = Number(new URL(request.url).searchParams.get("after") ?? "0");
    const items = decisions.slice(offset, offset + 100);
    const next = offset + items.length;
    return new Response(
      JSON.stringify({ items, next_cursor: next < decisions.length ? String(next).padStart(5, "0") : null }),
      { headers: { "Content-Type": "application/json" } },
    );
  });
  try {
    const result = await store
      .dispatch(api.endpoints.listResourceActivations.initiate({ organizationId: "org" }))
      .unwrap();
    expect(result.items).toEqual(decisions);
    expect(result.next_cursor).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(123);
  } finally {
    store.dispatch(api.util.resetApiState());
  }
});

it.each(["grantPlatformRole", "revokePlatformRole"] as const)(
  "rechecks the platform guard and admission after the role editor's %s",
  async (endpoint) => {
    const { store, fetch } = setup({});
    const subscriptions = [
      store.dispatch(api.endpoints.me.initiate()),
      store.dispatch(api.endpoints.onboardingStatus.initiate()),
      store.dispatch(api.endpoints.listPlatformRoles.initiate()),
    ];
    await Promise.all(subscriptions.map((request) => request.unwrap()));
    fetch.mockClear();
    await store.dispatch(api.endpoints[endpoint].initiate({ user: "operator", role: "platform_admin" })).unwrap();
    await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
    expect(
      fetch.mock.calls
        .filter(([request]) => request.method === "GET")
        .map(([request]) => new URL(request.url).pathname)
        .sort(),
    ).toEqual(["/control-plane/v1/me", "/control-plane/v1/me/onboarding", "/control-plane/v1/users/platform-roles"]);
    subscriptions.forEach((request) => request.unsubscribe());
    store.dispatch(api.util.resetApiState());
  },
);

it.each([200, 503])(
  "reconciles an access hint received during a membership GET ending with HTTP %s",
  async (status) => {
    const { store, fetch } = setup([]);
    let release!: () => void;
    let reads = 0;
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const invalidated = vi.spyOn(api.util, "invalidateTags");
    fetch.mockImplementation(async (request: Request) => {
      if (typeof request === "string")
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
              controller.enqueue(new TextEncoder().encode("data: true\n\n"));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      expect(new URL(request.url).pathname).toBe("/control-plane/v1/me/spaces");
      reads += 1;
      if (reads === 1) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return new Response(JSON.stringify([{ id: "org", roles: ["owner"], permissions: ["manage"] }]), {
          status,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("[]", { headers: { "content-type": "application/json" } });
    });
    const memberships = store.dispatch(api.endpoints.mySpaces.initiate());
    await vi.waitFor(() => expect(release).toBeDefined());
    const events = store.dispatch(api.endpoints.accessEvents.initiate());
    await vi.waitFor(() => expect(invalidated).toHaveBeenCalled());
    release();
    await memberships;
    await vi.waitFor(() => expect(reads).toBe(2));
    await vi.waitFor(() => expect(api.endpoints.mySpaces.select()(store.getState()).data).toEqual([]));
    invalidated.mockRestore();
    stream.close();
    events.unsubscribe();
    memberships.unsubscribe();
    store.dispatch(api.util.resetApiState());
  },
);
